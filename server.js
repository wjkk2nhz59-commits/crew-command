// Crew Command — Agent Crew Platform
// One crew of 7 single-job agents, in order, fully hands-off for the owner:
// 1 Prospector -> 2 Qualifier -> 3 Outreach -> 4 Demo Setter -> 5 Closer -> 6 Activation -> 7 Follow-Up
// No external dependencies. Runs on Railway with `npm start`.
const http = require('http');
const fs = require('fs');
const path = require('path');

const PORT = process.env.PORT || 3000;
const DATA_FILE = path.join(__dirname, 'data', 'state.json');
const PUBLIC_DIR = path.join(__dirname, 'public');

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
    const prospect = { id: 'p' + Date.now(), company: String(b.company), trade: b.trade || '', city: b.city || '', owner: b.owner || '', phone: b.phone || '', email: b.email || '', stage: 'prospector', fit: null, log: [{ at: new Date().toISOString(), agent: 'prospector', note: 'Added to pipeline.' }] };
    state.prospects.push(prospect); saveState(state);
    return sendJson(res, 201, prospect);
  }

  const adv = p.match(/^\/api\/prospects\/([^/]+)\/advance$/);
  if (adv && req.method === 'POST') {
    const b = await readBody(req);
    const prospect = state.prospects.find(x => x.id === adv[1]);
    if (!prospect) return sendJson(res, 404, { error: 'not found' });
    advance(prospect, b.note); saveState(state);
    return sendJson(res, 200, prospect);
  }

  // Static files
  let file = p === '/' ? 'index.html' : p.slice(1);
  const fp = path.join(PUBLIC_DIR, file);
  if (!fp.startsWith(PUBLIC_DIR) || !fs.existsSync(fp) || fs.statSync(fp).isDirectory()) { res.writeHead(404, { 'Content-Type': 'text/plain' }); return res.end('Not found'); }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(fp)] || 'application/octet-stream' });
  fs.createReadStream(fp).pipe(res);
});

server.listen(PORT, () => console.log(`Agent Crew platform listening on :${PORT}`));
