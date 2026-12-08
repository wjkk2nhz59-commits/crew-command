// Crew Command — Agent Crew Platform
// One crew of 7 single-job agents, in order, fully hands-off for the owner:
// 1 Prospector -> 2 Qualifier -> 3 Outreach -> 4 Demo Setter -> 5 Closer -> 6 Activation -> 7 Follow-Up
// No external dependencies. Runs on Railway with `npm start`.
const http = require('http');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const PORT = process.env.PORT || 3000;
// CREW_DATA_FILE lets local tests run against a throwaway state file so
// testing never touches the production state. Default is unchanged.
const DATA_FILE = process.env.CREW_DATA_FILE || path.join(__dirname, 'data', 'state.json');
const PUBLIC_DIR = path.join(__dirname, 'public');

const prospector = require('./agents/prospector');
const qualifier = require('./agents/qualifier');
const outreach = require('./agents/outreach');
const demo = require('./agents/demo');
const closing = require('./agents/closing');
const activation = require('./agents/activation');
const followup = require('./agents/followup');

const AGENTS = [
  { id: 'prospector', order: 1, name: 'Prospector', job: 'Build the list of trade companies in the territory.', inputs: ['Trade', 'Territory'], outputs: ['Company list: owner, phone, published email, reviews, website'], channels: ['Web / public records'] },
  { id: 'qualifier', order: 2, name: 'Qualifier', job: 'Filter the list to real potential buyers.', inputs: ['Company list'], outputs: ['Qualified list with fit score and reason'], channels: ['Rules engine'] },
  { id: 'outreach', order: 3, name: 'Outreach Agent', job: 'First contact, multi-channel, until a reply. Only job: get a response.', inputs: ['Qualified list', 'Approved call script', 'Approved text', 'Approved email'], outputs: ['Replies / conversations started'], channels: ['Cold call (Vapi)', 'Text', 'Email'] },
  { id: 'demo', order: 4, name: 'Demo Agent', job: 'Get the interested owner to SEE his personal demo — his business name, his numbers — and book the closing conversation.', inputs: ['Reply', 'Owner business profile'], outputs: ['Demo viewed + closing call booked'], channels: ['Call', 'Text', 'Demo page'] },
  { id: 'closer', order: 5, name: 'Closing Agent', job: 'Present the flat price, answer objections with approved answers only, send the agreement + ACH instructions, close. No haggle language.', inputs: ['Demo viewed', 'Closing call'], outputs: ['Signed agreement + ACH instructions sent'], channels: ['Call', 'Email'] },
  { id: 'activation', order: 6, name: 'Activation Agent', job: 'Verify the ACH has POSTED in Lili (posted deposit only), then onboard the client and launch his front-office crew.', inputs: ['Signed agreement', 'Posted ACH confirmation'], outputs: ['Live client crew: Answer -> Qualify -> Book -> Dispatch -> Follow-Up -> Review -> Rebook'], channels: ['Hub / CRM'] },
  { id: 'followup', order: 7, name: 'Follow-Up Agent', job: 'Own every non-response, no-show and not-yet across the whole chain. Re-touch on schedule, deduped against the send/call log. One gracious permanent exit on a hard no.', inputs: ['Every stalled record in the pipeline'], outputs: ['Re-engaged prospects / clean exits'], channels: ['Call', 'Text', 'Email'] },
];

const CLIENT_STATIONS = ['Answer', 'Qualify', 'Book', 'Dispatch', 'Follow-Up', 'Review', 'Rebook'];

function seedState() {
  return {
    createdAt: new Date().toISOString(),
    prospects: [
      { id: 'p1', company: 'Example Roofing Co', trade: 'Roofing', city: 'Tampa, FL', owner: 'Owner (sample)', phone: '', email: '', stage: 'prospector', fit: null, log: [{ at: new Date().toISOString(), agent: 'prospector', note: 'Sample record — replaced by live prospecting runs.' }] },
    ],
    stats: { emailsLandedBaseline: 23, emailRepliesBaseline: 0, note: 'Baseline that killed email-only outreach: 25 sent, 23 landed, 0 replies (PRINT, SiteShift send log, Dec 2026).' },
  };
}

function loadState() {
  // Durable-state migration: when DATA_FILE points outside the bundle
  // (CREW_DATA_FILE set, e.g. a Railway volume at /data) and no file exists
  // there yet, seed that location from the bundled state so the board
  // survives the first boot. After that the file there is the record and
  // is never overwritten. Any copy failure falls through to the read/seed
  // path below, unchanged.
  const bundledFile = path.join(__dirname, 'data', 'state.json');
  if (DATA_FILE !== bundledFile && !fs.existsSync(DATA_FILE) && fs.existsSync(bundledFile)) {
    try { fs.mkdirSync(path.dirname(DATA_FILE), { recursive: true }); fs.copyFileSync(bundledFile, DATA_FILE); } catch { /* fall through */ }
  }
  try { return JSON.parse(fs.readFileSync(DATA_FILE, 'utf8')); } catch { const s = seedState(); saveState(s); return s; }
}
function saveState(s) { fs.mkdirSync(path.dirname(DATA_FILE), { recursive: true }); fs.writeFileSync(DATA_FILE, JSON.stringify(s, null, 2)); }

let state = loadState();
const stageOrder = AGENTS.map(a => a.id);

function advance(prospect, note) {
  const i = stageOrder.indexOf(prospect.stage);
  if (i < 0 || i >= stageOrder.length - 1) return prospect;
  const from = AGENTS[i], to = AGENTS[i + 1];
  prospect.stage = to.id;
  prospect.log.push({ at: new Date().toISOString(), agent: to.id, note: note || `Handoff: ${from.name} -> ${to.name}` });
  return prospect;
}

function sendJson(res, code, obj) { const body = JSON.stringify(obj); res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(body); }
function readBody(req) { return new Promise(r => { let b = ''; req.on('data', c => b += c); req.on('end', () => { try { r(JSON.parse(b || '{}')); } catch { r({}); } }); }); }
function readRawBody(req) { return new Promise(r => { let b = ''; req.on('data', c => b += c); req.on('end', () => r(b)); }); }
let idCounter = 0;
function makeId() { idCounter += 1; return 'p' + Date.now() + '-' + idCounter; }

const MIME = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.json': 'application/json', '.svg': 'image/svg+xml' };

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  const p = url.pathname;

  if (p === '/health') return sendJson(res, 200, { ok: true, service: 'agent-crew-platform', agents: AGENTS.length, at: new Date().toISOString() });
  if (p === '/api/agents') return sendJson(res, 200, { agents: AGENTS, clientStations: CLIENT_STATIONS });
  if (p === '/api/state') return sendJson(res, 200, state);

  if (p === '/api/prospects' && req.method === 'POST') {
    const b = await readBody(req);
    if (!b.company) return sendJson(res, 400, { error: 'company is required' });
    // `source` tags where the lead came from (e.g. 'door' = the public front
    // door page at /door). Absent source keeps the original behavior.
    const source = b.source ? String(b.source) : '';
    const prospect = { id: 'p' + Date.now(), company: String(b.company), trade: b.trade || '', city: b.city || '', owner: b.owner || '', phone: b.phone || '', email: b.email || '', website: b.website || '', reviews: b.reviews || { count: null, rating: null }, flags: [], source, stage: 'prospector', fit: null, qualification: null, log: [{ at: new Date().toISOString(), agent: 'prospector', note: source ? `Added to pipeline via ${source}.` : 'Added to pipeline.' }] };
    state.prospects.push(prospect); saveState(state);
    return sendJson(res, 201, prospect);
  }

  // --- Station 1: Prospector import -------------------------------------
  // Body: {trade, territory, records:[...]} | {trade, territory, csv:"..."}
  //       | a raw JSON array | a raw text/csv body.
  if (p === '/api/prospector/import' && req.method === 'POST') {
    let payload;
    if ((req.headers['content-type'] || '').includes('text/csv')) payload = await readRawBody(req);
    else payload = await readBody(req);
    const result = prospector.importRecords(state, payload, makeId);
    saveState(state);
    return sendJson(res, 201, {
      received: result.received,
      imported: result.imported.length,
      skipped: result.skipped,
      records: result.imported,
    });
  }

  // --- Station 2: Qualifier ---------------------------------------------
  if (p === '/api/qualifier/rules' && req.method === 'GET') {
    return sendJson(res, 200, { rules: qualifier.DEFAULT_RULES });
  }
  // Body: {trade, territory, rules:{...overrides}, recheck:false}
  if (p === '/api/qualifier/run' && req.method === 'POST') {
    const b = await readBody(req);
    const result = qualifier.runQualifier(state, {
      trade: b.trade || '',
      territory: b.territory || '',
      rules: b.rules,
      recheck: !!b.recheck,
    }, (prospect, note) => advance(prospect, note));
    saveState(state);
    return sendJson(res, 200, result);
  }

  // --- Station 3: Outreach (DRY-RUN ONLY — nothing is ever sent) ---------
  if (p === '/api/outreach/templates' && req.method === 'GET') {
    return sendJson(res, 200, { templates: outreach.listTemplates(state) });
  }
  if (p === '/api/outreach/templates' && req.method === 'POST') {
    const b = await readBody(req);
    const result = outreach.upsertTemplate(state, b);
    if (result.error) return sendJson(res, 400, { error: result.error });
    saveState(state);
    return sendJson(res, result.created ? 201 : 200, { template: result.template });
  }
  const tplApprove = p.match(/^\/api\/outreach\/templates\/([^/]+)\/approve$/);
  if (tplApprove && req.method === 'POST') {
    const template = outreach.approveTemplate(state, decodeURIComponent(tplApprove[1]));
    if (!template) return sendJson(res, 404, { error: 'template not found' });
    saveState(state);
    return sendJson(res, 200, { template });
  }
  const tplGet = p.match(/^\/api\/outreach\/templates\/([^/]+)$/);
  if (tplGet && req.method === 'GET') {
    const template = outreach.findTemplate(state, decodeURIComponent(tplGet[1]));
    if (!template) return sendJson(res, 404, { error: 'template not found' });
    return sendJson(res, 200, { template });
  }
  // Body: {dryRun:true (default), throughDay:n, date:'YYYY-MM-DD'}
  // A non-dry-run request is refused: there is no live send path in this build.
  if (p === '/api/outreach/run' && req.method === 'POST') {
    const b = await readBody(req);
    if (b.dryRun === false) return sendJson(res, 400, { error: 'LIVE_SENDS_DISABLED', message: 'Station 3 is dry-run only. Nothing is sent to anyone.' });
    const result = outreach.runOutreach(state, {
      dryRun: true,
      throughDay: typeof b.throughDay === 'number' ? b.throughDay : undefined,
      date: b.date || undefined,
    }, (prospect, note) => advance(prospect, note));
    if (result.error) return sendJson(res, 400, result);
    saveState(state);
    return sendJson(res, 200, result);
  }
  // LIVE call dispatch — the trigger the dry-run run above does not have.
  // Body: {limit?: number, date?: 'YYYY-MM-DD', now?: ISO instant}
  // Drives outreach.dispatchCalls: best-fit eligible prospects (stage
  // qualifier/outreach, not excluded, phone on record, call-day0 not yet
  // logged) get their Day-0 call through dispatchCall — Sarah (vapi)
  // first until her cap, then ghlVoice — under the working-hours gate and
  // the per-channel daily caps. `now` pins the dispatch clock (the same
  // injection dispatchCall accepts in tests); production omits it.
  // While LIVE_SENDS_ENABLED is false, dispatchCall's refusal governs:
  // the result reports it (stoppedReason LIVE_SENDS_DISABLED), zero calls
  // are placed, and the endpoint still answers 200 with the summary.
  // Returns {date, limit, attempted, dispatched:[{prospectId, company,
  // channel, providerCallId, logId}], refused:[{prospectId, company,
  // channel, error}], stoppedReason}.
  if (p === '/api/outreach/dispatch-calls' && req.method === 'POST') {
    const b = await readBody(req);
    const result = await outreach.dispatchCalls(state, {
      limit: typeof b.limit === 'number' ? b.limit : undefined,
      date: b.date || undefined,
      now: b.now || undefined,
    }, (prospect, note) => advance(prospect, note));
    if (result.error) return sendJson(res, result.status || 400, result);
    saveState(state);
    return sendJson(res, 200, result);
  }
  if (p === '/api/outreach/log' && req.method === 'GET') {
    const o = outreach.ensureOutreachState(state);
    return sendJson(res, 200, { entries: o.log, count: o.log.length });
  }
  if (p === '/api/outreach/status' && req.method === 'GET') {
    return sendJson(res, 200, outreach.getStatus(state, url.searchParams.get('date') || undefined));
  }
  // GHL contact-ID sync — pages the location's GoHighLevel contacts and
  // stamps ghlContactId onto platform prospects matched by normalized
  // phone (qualified first), so the ghlVoice channel has a contact to
  // enroll. The stamp is the only field written. Refuses with a clear
  // error when the GHL env (GHL_API_TOKEN / GHL_LOCATION_ID) is unset.
  // Body: none. Returns {contactsRead, matched, unmatched, duplicates}.
  if (p === '/api/outreach/ghl-sync' && req.method === 'POST') {
    const result = await outreach.syncGhlContactIds(state);
    if (result.error) return sendJson(res, result.status || 400, result);
    saveState(state);
    return sendJson(res, 200, result);
  }
  // GHL outcome poller — reads GoHighLevel's own Voice AI call logs
  // for a date and records outcomes for ghlVoice dispatches that have
  // none yet. The workflow webhook fires at call initiation, before
  // any outcome exists, so it cannot carry outcomes — this is the
  // outcome path. Body: {date?} (YYYY-MM-DD, ET; default today).
  // Same no-auth pattern as the other outreach endpoints; read-only
  // against GoHighLevel, writes only the outcome records. Returns
  // {date, dispatched, alreadyRecorded, logsRead, recorded, noLog,
  // skipped, errors, results}.
  if (p === '/api/outreach/ghl-outcomes' && req.method === 'POST') {
    const b = await readBody(req);
    const result = await outreach.pollGhlOutcomes(state, { date: typeof b.date === 'string' && b.date ? b.date : undefined });
    if (result.error) return sendJson(res, result.status || 400, result);
    saveState(state);
    return sendJson(res, 200, result);
  }
  if (p === '/api/outreach/optout' && req.method === 'POST') {
    const b = await readBody(req);
    const prospect = state.prospects.find((x) => x.id === (b.id || b.prospectId));
    if (!prospect) return sendJson(res, 404, { error: 'prospect not found' });
    outreach.markOptOut(state, prospect, b.reason);
    saveState(state);
    return sendJson(res, 200, { prospect });
  }
  // Call-outcome webhooks — Vapi / GoHighLevel report a finished call and
  // the outcome lands on the prospect's outreach state (idempotent on call
  // id; answered stops outreach, hard no opts out permanently, no-answer /
  // busy / voicemail / failed advance the cadence). Recording an outcome
  // sends nothing to anyone.
  // AUTH: when the OUTREACH_WEBHOOK_SECRET environment variable is set, the
  // request must carry a matching `x-outreach-webhook-secret` header or it
  // is rejected 401 BEFORE any state is read or written. When the variable
  // is UNSET the endpoints accept unauthenticated posts — acceptable only
  // for local development; set the secret before any live hookup.
  const webhookMatch = p.match(/^\/api\/outreach\/webhooks\/(vapi|ghl)$/);
  if (webhookMatch && req.method === 'POST') {
    const secret = process.env.OUTREACH_WEBHOOK_SECRET || '';
    if (secret) {
      const given = req.headers['x-outreach-webhook-secret'] || '';
      const a = Buffer.from(String(given));
      const b2 = Buffer.from(secret);
      if (a.length !== b2.length || !crypto.timingSafeEqual(a, b2)) {
        return sendJson(res, 401, { error: 'WEBHOOK_UNAUTHORIZED', message: 'Missing or wrong x-outreach-webhook-secret header.' });
      }
    }
    const b = await readBody(req);
    const result = outreach.recordCallOutcome(state, webhookMatch[1], b);
    if (result.ignored) return sendJson(res, 200, result);
    if (result.error) return sendJson(res, result.status || 400, result);
    saveState(state);
    return sendJson(res, result.duplicate ? 200 : 201, { event: result.event, duplicate: !!result.duplicate, prospect: result.prospect });
  }

  // --- Station 4: Demo Agent / Setter (records + generates; sends NOTHING)
  // Response intake: an inbound response (any channel) for a prospect in the
  // outreach stage. Recorded, never auto-answered. Moves outreach -> demo.
  if (p === '/api/demo/response' && req.method === 'POST') {
    const b = await readBody(req);
    const prospect = state.prospects.find((x) => x.id === (b.prospectId || b.id));
    if (!prospect) return sendJson(res, 404, { error: 'PROSPECT_NOT_FOUND' });
    const result = demo.recordResponse(state, prospect, b, (pr, note) => advance(pr, note));
    if (result.error) return sendJson(res, result.status || 400, result);
    saveState(state);
    return sendJson(res, 201, { response: result.response, prospect: result.prospect });
  }
  if (p === '/api/demo/status' && req.method === 'GET') {
    return sendJson(res, 200, demo.getStatus(state));
  }
  if (p === '/api/demo/queue' && req.method === 'GET') {
    return sendJson(res, 200, { queue: demo.setterQueue(state) });
  }
  if (p === '/api/demo/bookings' && req.method === 'GET') {
    return sendJson(res, 200, { bookings: demo.listBookings(state) });
  }
  if (p === '/api/demo/availability' && req.method === 'GET') {
    return sendJson(res, 200, { availability: demo.listAvailability(state) });
  }
  if (p === '/api/demo/availability' && req.method === 'POST') {
    const b = await readBody(req);
    const result = demo.setAvailability(state, b.slots);
    if (result.error) return sendJson(res, 400, result);
    saveState(state);
    return sendJson(res, 200, result);
  }
  // Book the closing conversation. Body: {prospectId, slotId} | {prospectId, slot}
  if (p === '/api/demo/book' && req.method === 'POST') {
    const b = await readBody(req);
    const result = demo.bookClosing(state, b, (pr, note) => advance(pr, note));
    if (result.error) return sendJson(res, result.status || 400, result);
    saveState(state);
    return sendJson(res, 201, { booking: result.booking, prospect: result.prospect });
  }
  // Setter nudges — queued through Station 3's template gate + global log.
  // Body: {dryRun:true (default), throughDay:n, date:'YYYY-MM-DD'}
  if (p === '/api/demo/nudges' && req.method === 'POST') {
    const b = await readBody(req);
    if (b.dryRun === false) return sendJson(res, 400, { error: 'LIVE_SENDS_DISABLED', message: 'Station 4 setter nudges are dry-run only. Nothing is sent to anyone.' });
    const result = demo.queueSetterNudges(state, { dryRun: true, throughDay: typeof b.throughDay === 'number' ? b.throughDay : undefined, date: b.date || undefined });
    if (result.error) return sendJson(res, 400, result);
    saveState(state);
    return sendJson(res, 200, result);
  }
  const demoViewed = p.match(/^\/api\/demo\/([^/]+)\/viewed$/);
  if (demoViewed && req.method === 'POST') {
    const b = await readBody(req);
    const prospect = state.prospects.find((x) => x.id === decodeURIComponent(demoViewed[1]));
    if (!prospect) return sendJson(res, 404, { error: 'PROSPECT_NOT_FOUND' });
    const result = demo.recordView(state, prospect, b);
    if (result.error) return sendJson(res, result.status || 400, result);
    saveState(state);
    return sendJson(res, 201, { view: result.view, prospect: result.prospect });
  }
  const demoGet = p.match(/^\/api\/demo\/([^/]+)$/);
  if (demoGet && req.method === 'GET') {
    const prospect = state.prospects.find((x) => x.id === decodeURIComponent(demoGet[1]));
    if (!prospect) return sendJson(res, 404, { error: 'PROSPECT_NOT_FOUND' });
    return sendJson(res, 200, { demo: demo.buildDemoPayload(prospect) });
  }

  // --- Station 5: Closing Agent (engine + records; sends NOTHING) --------
  // James does NOT close — this agent replaces him in the closing seat.
  // Flat stamped price only, objections answered only from the APPROVED
  // library (Station 3 template store / draft gate), agreement package is
  // a generated payload logged on the record — nothing is transmitted.
  if (p === '/api/closing/status' && req.method === 'GET') {
    return sendJson(res, 200, closing.getStatus(state));
  }
  if (p === '/api/closing/pricing' && req.method === 'GET') {
    return sendJson(res, 200, { lines: closing.presentedLines(), pricing: closing.PRICING });
  }
  if (p === '/api/closing/sessions' && req.method === 'GET') {
    return sendJson(res, 200, { sessions: closing.listSessions(state) });
  }
  // Body: {prospectId} — opens a session for a BOOKED prospect at 'closer'.
  if (p === '/api/closing/start' && req.method === 'POST') {
    const b = await readBody(req);
    const result = closing.startSession(state, b);
    if (result.error) return sendJson(res, result.status || 400, result);
    saveState(state);
    return sendJson(res, 201, { session: result.session, prospect: result.prospect });
  }
  // Body: {sessionId} | {prospectId} — presents the flat stamped offer once.
  if (p === '/api/closing/present' && req.method === 'POST') {
    const b = await readBody(req);
    const result = closing.presentOffer(state, b);
    if (result.error) return sendJson(res, result.status || 400, result);
    saveState(state);
    return sendJson(res, 200, { session: result.session, prospect: result.prospect });
  }
  // Body: {sessionId|prospectId, objection} — library-only answers. An
  // unapproved/out-of-library objection records OBJECTION_UNANSWERED and
  // routes the prospect to NOT_YET (Follow-Up queue). Never improvised.
  if (p === '/api/closing/objection' && req.method === 'POST') {
    const b = await readBody(req);
    const result = closing.handleObjection(state, b);
    if (result.error) return sendJson(res, result.status || 400, result);
    saveState(state);
    return sendJson(res, 200, { session: result.session, prospect: result.prospect, objection: result.objection, unanswered: result.unanswered });
  }
  // Body: {sessionId} | {prospectId} — generates the agreement payload
  // (client details, flat price, ACH-only/posting/48-hour terms) and marks
  // the session AGREEMENT_SENT. Payload is logged; nothing is transmitted.
  if (p === '/api/closing/send-agreement' && req.method === 'POST') {
    const b = await readBody(req);
    const result = closing.sendAgreement(state, b);
    if (result.error) return sendJson(res, result.status || 400, result);
    saveState(state);
    return sendJson(res, 200, { session: result.session, prospect: result.prospect, agreement: result.agreement });
  }
  // Body: {sessionId|prospectId, outcome:'WON'|'LOST'|'NOT_YET', reason, retouchDays}
  if (p === '/api/closing/outcome' && req.method === 'POST') {
    const b = await readBody(req);
    const result = closing.recordOutcome(state, b, (pr, note) => advance(pr, note));
    if (result.error) return sendJson(res, result.status || 400, result);
    saveState(state);
    return sendJson(res, 200, { session: result.session, prospect: result.prospect });
  }

  // --- Station 6: Activation Agent (engine + records; sends NOTHING) ----
  // Takes ONLY a Station 5 WON handoff. The gate is James's stamped rule:
  // no work begins until the ACH is verified POSTED — a CLAIMED record
  // (client's word / screenshot) or a PENDING record unlocks NOTHING, and a
  // POSTED record for the wrong amount is a PAYMENT_MISMATCH. Verification
  // runs through a test-double adapter; there is no real bank access and
  // no real payment details anywhere in this build.
  if (p === '/api/activation/status' && req.method === 'GET') {
    return sendJson(res, 200, activation.getStatus(state));
  }
  // GoHighLevel connection check: validates the Private Integration token
  // (env GHL_API_TOKEN + GHL_LOCATION_ID only — never hard-coded) against
  // the live GHL API and reports our location + contacts count. When the
  // env vars are unset it reports connected:false with the reason.
  if (p === '/api/activation/ghl-status' && req.method === 'GET') {
    return sendJson(res, 200, await activation.getGhlStatus());
  }
  // Body: {prospectId, status:'POSTED'|'PENDING'|'CLAIMED', amount, reference, postedAt?}
  // Every attempt is logged. Only POSTED + exact agreed amount unlocks.
  if (p === '/api/activation/verify-payment' && req.method === 'POST') {
    const b = await readBody(req);
    const result = activation.verifyPayment(state, b);
    if (result.error) return sendJson(res, result.status || 400, result);
    saveState(state);
    return sendJson(res, 200, { verification: result.verification, gate: result.gate, prospect: result.prospect });
  }
  // Body: {prospectId, provisioner?} — gates in order: WON handoff ->
  // payment VERIFIED -> provisioner available -> onboarding complete.
  if (p === '/api/activation/provision' && req.method === 'POST') {
    const b = await readBody(req);
    const result = await activation.provisionClient(state, b);
    if (result.error) return sendJson(res, result.status || 400, result);
    saveState(state);
    return sendJson(res, 201, { crewConfig: result.crewConfig, prospect: result.prospect, payment: result.payment });
  }
  const actOnboarding = p.match(/^\/api\/activation\/onboarding\/([^/]+)$/);
  if (actOnboarding && req.method === 'POST') {
    const b = await readBody(req);
    const prospect = state.prospects.find((x) => x.id === decodeURIComponent(actOnboarding[1]));
    if (!prospect) return sendJson(res, 404, { error: 'PROSPECT_NOT_FOUND' });
    const result = activation.updateOnboarding(state, prospect, b);
    if (result.error) return sendJson(res, result.status || 400, result);
    saveState(state);
    return sendJson(res, 200, { onboarding: result.onboarding, prospect: result.prospect });
  }
  const actStatus = p.match(/^\/api\/activation\/status\/([^/]+)$/);
  if (actStatus && req.method === 'GET') {
    const prospect = state.prospects.find((x) => x.id === decodeURIComponent(actStatus[1]));
    if (!prospect) return sendJson(res, 404, { error: 'PROSPECT_NOT_FOUND' });
    return sendJson(res, 200, activation.getProspectStatus(state, prospect));
  }

  // --- Station 7: Follow-Up Agent (engine + records; sends NOTHING) ----
  // Owns every prospect who didn't move: NO_RESPONSE (Station 3 sequence
  // completed, no reply), VIEWED_NO_BOOK (Station 4 flag), NOT_YET (Station
  // 5's stored re-touch date — never touched before it), NO_SHOW (booked
  // closing call, session never started). Re-touches run on the CADENCE
  // config through Station 3's template gate + global log + call cap —
  // there is no second sender. Closing's permanent exits (LOST) get exactly
  // ONE gracious exit touch and are then EXITED forever.
  if (p === '/api/followup/queue' && req.method === 'GET') {
    const { queue, exitPending } = followup.buildQueue(state, url.searchParams.get('date') || undefined);
    saveState(state);
    return sendJson(res, 200, { queue, exitPending });
  }
  if (p === '/api/followup/status' && req.method === 'GET') {
    const status = followup.getStatus(state, url.searchParams.get('date') || undefined);
    saveState(state);
    return sendJson(res, 200, status);
  }
  // Body: {dryRun:true (default), date:'YYYY-MM-DD'}
  // A non-dry-run request is refused: there is no live send path in this build.
  if (p === '/api/followup/run' && req.method === 'POST') {
    const b = await readBody(req);
    if (b.dryRun === false) return sendJson(res, 400, { error: 'LIVE_SENDS_DISABLED', message: 'Station 7 is dry-run only. Nothing is sent to anyone.' });
    const result = followup.runFollowup(state, { dryRun: true, date: b.date || undefined });
    if (result.error) return sendJson(res, 400, result);
    saveState(state);
    return sendJson(res, 200, result);
  }

  const adv = p.match(/^\/api\/prospects\/([^/]+)\/advance$/);
  if (adv && req.method === 'POST') {
    const b = await readBody(req);
    const prospect = state.prospects.find(x => x.id === adv[1]);
    if (!prospect) return sendJson(res, 404, { error: 'not found' });
    advance(prospect, b.note); saveState(state);
    return sendJson(res, 200, prospect);
  }

  // Public front door page (public/door.html) — the owner's first screen:
  // his own leak numbers, the value stack, and the interest form that lands
  // in the Prospector pipeline via POST /api/prospects with source=door.
  if (p === '/door' && req.method === 'GET') {
    const doorFile = path.join(PUBLIC_DIR, 'door.html');
    res.writeHead(200, { 'Content-Type': 'text/html' });
    return fs.createReadStream(doorFile).pipe(res);
  }

  // A2P compliance pages (built 2026-12-06 for the GHL Trust Center campaign):
  // public SMS opt-in form, privacy policy, terms — all carrying the legal
  // business name and contact details the carrier checklist requires.
  const compliancePages = { '/opt-in': 'opt-in.html', '/privacy-policy': 'privacy-policy.html', '/terms': 'terms.html' };
  if (compliancePages[p] && req.method === 'GET') {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    return fs.createReadStream(path.join(PUBLIC_DIR, compliancePages[p])).pipe(res);
  }

  // Static files
  let file = p === '/' ? 'index.html' : p.slice(1);
  const fp = path.join(PUBLIC_DIR, file);
  if (!fp.startsWith(PUBLIC_DIR) || !fs.existsSync(fp) || fs.statSync(fp).isDirectory()) { res.writeHead(404, { 'Content-Type': 'text/plain' }); return res.end('Not found'); }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(fp)] || 'application/octet-stream' });
  fs.createReadStream(fp).pipe(res);
});

server.listen(PORT, () => console.log(`Agent Crew platform listening on :${PORT}`));
