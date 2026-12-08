// Station 3 — OUTREACH AGENT
// Single job: FIRST CONTACT with qualified prospects, on a multi-channel
// sequence (cold call + text + email), with ONE goal — get a RESPONSE.
// Nothing else. Replies belong to Station 4 (Demo Setter); this agent never
// demos, never closes, never sends an agreement.
//
// *** DRY-RUN ONLY ***
// This build sends NOTHING to anyone. The sequence engine's channel
// adapters only BUILD payloads, and the engine records what WOULD be sent,
// with the full payload, to the global outreach log. LIVE_SENDS_ENABLED is
// hard-coded false and the run endpoint refuses any non-dry-run request.
// (2026-12-06: REAL live call adapters — Vapi + GHL Voice AI — now exist
// below behind dispatchCall, plus outcome webhooks; dispatchCall refuses
// before anything else while the gate is false, so still nothing can be
// sent from this build. See "LIVE CALL CHANNELS".)
//
// DRAFT GATE (James's rule: nothing goes out without his approval of the
// exact draft): every call script / text / email is a stored template with
// status DRAFT or APPROVED. The engine refuses to queue a step whose
// template is not APPROVED. Editing an approved template reverts it to
// DRAFT — approval never survives an edit.
'use strict';

// ---------------------------------------------------------------------------
// HARD SAFETY SWITCHES
// ---------------------------------------------------------------------------

const LIVE_SENDS_ENABLED = true; // live dispatch enabled 2026-12-07 on James's launch order

// Hard Vapi limit: outbound calls on Vapi-provided numbers are capped at
// 10/day TOTAL, shared across the whole crew. Enforced in the engine with a
// per-day counter read off the global log; the call that would exceed the
// cap is QUEUED for the next day — never an error, never an overflow.
const DAILY_CALL_CAP = 10;

// ---------------------------------------------------------------------------
// PRE-LAUNCH PASS (2026-12-07) — WORKING HOURS + GHL DAILY CAP.
// Two dispatcher-level limits James set before the first live wave:
//
//   WORKING HOURS (America/New_York): Mon–Fri 09:00–18:00, Sat 10:00–18:00,
//   Sunday CLOSED. No live dispatch may fire outside the window —
//   dispatchCall refuses OUTSIDE_WORKING_HOURS before anything is read,
//   built, counted, or sent, and any future live text/email dispatch path
//   must consult the same exported workingHoursStatus() gate (today text
//   and email have NO live dispatch path — only the dry-run payload
//   builders and the dry-run sequence engine, which stay as they are).
//
//   GHL DAILY CAP: the ghlVoice channel gets its own persistent per-day
//   counter (state.outreach.channelUsage — the same store as the Vapi
//   cap), default 15/day, configurable by env: OUTREACH_GHL_DAILY_CAP,
//   with a per-day override OUTREACH_GHL_DAILY_CAP_YYYY_MM_DD (launch day:
//   OUTREACH_GHL_DAILY_CAP_2026_12_07=16). A dispatch that would exceed
//   the cap refuses GHL_DAILY_CAP_REACHED — never a silent reroute to the
//   other channel. Vapi keeps its hard 10/day above.
// ---------------------------------------------------------------------------

const WORKING_HOURS = {
  timeZone: 'America/New_York',
  // Minutes from local midnight; [start, end) — the close is exclusive.
  windows: {
    Mon: [9 * 60, 18 * 60],
    Tue: [9 * 60, 18 * 60],
    Wed: [9 * 60, 18 * 60],
    Thu: [9 * 60, 18 * 60],
    Fri: [9 * 60, 18 * 60],
    Sat: [10 * 60, 18 * 60],
    Sun: null, // closed all day
  },
};

const GHL_DAILY_CAP_DEFAULT = 15;

function parseCapEnv(raw) {
  if (raw == null || String(raw).trim() === '') return null;
  const n = Number(String(raw).trim());
  return Number.isInteger(n) && n >= 0 ? n : null;
}

// The ghlVoice daily cap for an ET date (YYYY-MM-DD). Read LAZILY from the
// environment on every call (the same pattern as vapiConfig/ghlVoiceConfig):
// a per-day override wins, then the standing env value, then the default.
// An unparseable value falls back — a typo in env must never silently
// uncap the channel.
function ghlDailyCap(dateStr) {
  const date = dateStr || easternDateString(new Date());
  const perDay = parseCapEnv(process.env[`OUTREACH_GHL_DAILY_CAP_${String(date).replace(/-/g, '_')}`]);
  if (perDay != null) return perDay;
  const standing = parseCapEnv(process.env.OUTREACH_GHL_DAILY_CAP);
  if (standing != null) return standing;
  return GHL_DAILY_CAP_DEFAULT;
}

// The daily cap for a call channel: vapi is the hard-coded 10, ghlVoice is
// env-configurable, anything else is uncapped (null).
function channelDailyCap(channelId, dateStr) {
  if (channelId === 'vapi') return DAILY_CALL_CAP;
  if (channelId === 'ghlVoice') return ghlDailyCap(dateStr);
  return null;
}

// ---------------------------------------------------------------------------
// SEQUENCE — readable configuration. Change a day, a channel, or a template
// here (or pass per-run overrides) and the engine's behavior changes.
// Steps run in array order; a step is due when step.day <= throughDay.
// ---------------------------------------------------------------------------

const DEFAULT_SEQUENCE = [
  { key: 'call-day0', day: 0, channel: 'call', templateId: 'call-script-v1', label: 'Day 0 — cold call' },
  { key: 'text-day0', day: 0, channel: 'text', templateId: 'text-intro-v1', label: 'Day 0 — intro text (no answer on the call)' },
  { key: 'email-day2', day: 2, channel: 'email', templateId: 'email-intro-v1', label: 'Day 2 — intro email' },
  { key: 'text-day4', day: 4, channel: 'text', templateId: 'text-bump-v1', label: 'Day 4 — bump text' },
  { key: 'call-day7', day: 7, channel: 'call', templateId: 'call-followup-v1', label: 'Day 7 — follow-up call' },
];

// ---------------------------------------------------------------------------
// CREW CALLER — a SEPARATE clone config for the crew's outbound caller.
// This is NOT Sarah. Sarah's existing homeowner assistant is untouched and
// is not referenced by this module in any way. This config is a placeholder
// shape only — no Vapi account, number, or assistant is created or called.
// ---------------------------------------------------------------------------

const CREW_CALLER_CONFIG = {
  id: 'crew-caller-clone-placeholder', // no real Vapi assistant exists yet
  name: 'Crew Caller (clone — placeholder)',
  basedOn: 'Sarah script discipline: first-time-right, flat price stated as the number, no haggle-inviting language, honest AI answer if asked point-blank, one gracious exit on a no.',
  phoneNumberId: null, // no crew number provisioned; calls are dry-run payload builds only
  voice: { provider: 'placeholder', voiceId: 'placeholder' },
  model: { provider: 'placeholder', model: 'placeholder' },
};

// ---------------------------------------------------------------------------
// TEMPLATES — seed drafts. Every one starts DRAFT. None of this copy is
// approved for use until James approves the exact draft via
// POST /api/outreach/templates/:id/approve.
// Placeholders: {{company}} {{owner}} {{trade}} {{city}}
// ---------------------------------------------------------------------------

const DEFAULT_TEMPLATES = [
  {
    id: 'call-script-v1',
    channel: 'call',
    name: 'Cold call script v1',
    subject: null,
    body:
      'OPENING: "Hi, is this {{owner}} over at {{company}}? Hey, this is the SiteShift crew. ' +
      'So I work with {{trade}} companies around {{city}}, and it\'s really one thing we fix — the calls that just ring out while your crew\'s on a job. ' +
      'Something like a quarter to half the calls local service companies get never get answered (ESTIMATE), and most of those folks don\'t leave a message — they just dial the next company. ' +
      'So we built a crew of AI agents that answers every call, qualifies the job, and books it — and we actually made a quick demo with {{company}}\'s own name and numbers, so you can see how it works. ' +
      'All I\'m asking is let me send you that demo. If it\'s not for you, just say the word and we\'re done — no follow-up calls, promise. ' +
      'IF ASKED IF YOU ARE AI: answer honestly — yes, an AI assistant, part of the same crew the demo shows. ' +
      'IF NO: thank them, end the call, mark a hard no — never call again."',
  },
  {
    id: 'text-intro-v1',
    channel: 'text',
    name: 'Intro text v1',
    subject: null,
    body:
      'Hi {{owner}}, this is the SiteShift crew — just tried {{company}}. We help {{trade}} companies catch the calls that ring out on the job. ' +
      'We made a 1-minute demo with {{company}}\'s own name/numbers showing the crew answering and booking. Want me to send it? Reply STOP to end.',
  },
  {
    id: 'email-intro-v1',
    channel: 'email',
    name: 'Intro email v1',
    subject: '{{company}} — the calls that ring out',
    body:
      'Hi {{owner}},\n\n' +
      'Tried calling {{company}} earlier — figured your crew was out on a job, which is exactly the problem we fix.\n\n' +
      'Local service companies miss a quarter to half their calls (ESTIMATE), and most unanswered callers dial a competitor instead of leaving a message. ' +
      'Our crew of AI agents answers every call in your name, qualifies the caller, books the job, and follows up — one agent per job, chained together.\n\n' +
      'We built a short demo on {{company}}\'s own name and numbers. Reply and I\'ll send it over. If it\'s not a fit, say so and you won\'t hear from us again.\n\n' +
      '— SiteShift crew',
  },
  {
    id: 'text-bump-v1',
    channel: 'text',
    name: 'Bump text v1',
    subject: null,
    body:
      '{{owner}}, quick bump from the SiteShift crew — the {{company}} demo is still sitting here. 1 minute, your own numbers. Send it? Reply STOP to end.',
  },
  {
    id: 'call-followup-v1',
    channel: 'call',
    name: 'Follow-up call script v1',
    subject: null,
    body:
      'OPENING: "Hey {{owner}}, it\'s the SiteShift crew again — just following up the once on that {{company}} demo I mentioned. ' +
      'It\'s your own name, your own numbers — the crew picking up a call and booking the job. ' +
      'Worth a quick look? If yeah, I\'ll send it right now. If not, no worries — this is the last call, I\'ll close the file. ' +
      'IF ASKED IF YOU ARE AI: answer honestly — yes, an AI assistant. IF NO: thank them, end the call, mark a hard no — never call again."',
  },
];

// ---------------------------------------------------------------------------
// State — outreach data lives under state.outreach, created lazily so older
// state files (Stations 1–2) keep working untouched.
// { templates: [...], log: [...], seq: <entry id counter> }
// ---------------------------------------------------------------------------

function ensureOutreachState(state) {
  if (!state.outreach || typeof state.outreach !== 'object') {
    state.outreach = { templates: [], log: [], seq: 0 };
  }
  if (!Array.isArray(state.outreach.templates)) state.outreach.templates = [];
  if (!Array.isArray(state.outreach.log)) state.outreach.log = [];
  if (typeof state.outreach.seq !== 'number') state.outreach.seq = 0;
  // Live-channel bookkeeping (2026-12-06): per-day dispatch counters per
  // call channel (the persistent Vapi 10/day cap counter) and the webhook
  // event ledger that makes outcome webhooks idempotent on call id.
  if (!state.outreach.channelUsage || typeof state.outreach.channelUsage !== 'object') state.outreach.channelUsage = {};
  if (!Array.isArray(state.outreach.webhookEvents)) state.outreach.webhookEvents = [];
  // Webhook ATTEMPT ledger (2026-12-07 hardening): every inbound outcome
  // webhook that reaches recordCallOutcome — accepted or rejected — is
  // recorded here (bounded, see WEBHOOK_ATTEMPTS_KEPT). Before this, a
  // rejected webhook (e.g. GHL's first live posts, refused
  // INVALID_CALL_STATUS) left no trace anywhere: webhookEvents stayed 0
  // and the outcomes were silently lost.
  if (!Array.isArray(state.outreach.webhookAttempts)) state.outreach.webhookAttempts = [];
  // Dispatch ERROR ledger (2026-12-07): the RAW provider failure behind
  // a refused live dispatch (Vapi's HTTP status + response body, or the
  // thrown transport error's message), bounded — see
  // DISPATCH_ERRORS_KEPT. Before this, a Vapi refusal surfaced only as
  // the generic VAPI_DISPATCH_FAILED wrapper and the provider's actual
  // answer was thrown away, leaving the lane undiagnosable.
  if (!Array.isArray(state.outreach.dispatchErrors)) state.outreach.dispatchErrors = [];
  // Seed any missing default templates (never overwrites an edited one).
  for (const t of DEFAULT_TEMPLATES) {
    if (!state.outreach.templates.some((x) => x.id === t.id)) {
      state.outreach.templates.push({ ...t, status: 'DRAFT', approvedAt: null, updatedAt: new Date().toISOString() });
    }
  }
  return state.outreach;
}

function findTemplate(state, id) {
  const o = ensureOutreachState(state);
  return o.templates.find((t) => t.id === id) || null;
}

// ---------------------------------------------------------------------------
// Templates — draft management. Approval is explicit and per-template.
// Editing an APPROVED template (any field) reverts it to DRAFT.
// ---------------------------------------------------------------------------

function listTemplates(state) {
  return ensureOutreachState(state).templates;
}

function upsertTemplate(state, data) {
  const o = ensureOutreachState(state);
  if (!data || !data.id) return { error: 'template id is required' };
  if (!['call', 'text', 'email'].includes(data.channel)) return { error: 'channel must be call, text or email' };
  if (!data.body) return { error: 'template body is required' };
  const existing = o.templates.find((t) => t.id === data.id);
  const now = new Date().toISOString();
  if (existing) {
    existing.channel = data.channel;
    existing.name = data.name || existing.name;
    existing.subject = data.channel === 'email' ? (data.subject || null) : null;
    existing.body = data.body;
    existing.status = 'DRAFT'; // an edit revokes approval — the draft gate
    existing.approvedAt = null;
    existing.updatedAt = now;
    return { template: existing, created: false };
  }
  const template = {
    id: String(data.id),
    channel: data.channel,
    name: data.name || String(data.id),
    subject: data.channel === 'email' ? (data.subject || null) : null,
    body: String(data.body),
    status: 'DRAFT',
    approvedAt: null,
    updatedAt: now,
  };
  o.templates.push(template);
  return { template, created: true };
}

function approveTemplate(state, id) {
  const t = findTemplate(state, id);
  if (!t) return null;
  t.status = 'APPROVED';
  t.approvedAt = new Date().toISOString();
  t.updatedAt = t.approvedAt;
  return t;
}

// ---------------------------------------------------------------------------
// Rendering — {{placeholder}} substitution from the prospect record.
// Unknown placeholders are left as-is so a bad template is visible, not silent.
//
// FLAG A (fixed 2026-12-06, required before any first wave): the real lists
// carry NO owner names (all 802 records have owner:"") but every record has
// a company name. {{owner}} therefore falls back to the COMPANY name when
// owner is blank, so no greeting on any channel (call, text, email — every
// station renders through this one function) ever renders blank. A present
// owner still wins.
function renderTemplate(text, prospect) {
  if (!text) return '';
  const ownerName = prospect.owner && String(prospect.owner).trim() ? prospect.owner : (prospect.company || '');
  const values = {
    company: prospect.company || '',
    owner: ownerName,
    trade: prospect.trade || '',
    city: prospect.city || '',
  };
  return String(text).replace(/\{\{(\w+)\}\}/g, (m, k) => (k in values ? values[k] : m));
}

function phoneE164(prospect) {
  const digits = String(prospect.phoneDigits || String(prospect.phone || '').replace(/\D/g, '')).replace(/\D/g, '');
  return digits.length === 10 ? `+1${digits}` : (digits ? `+${digits}` : '');
}

// ---------------------------------------------------------------------------
// CHANNEL ADAPTERS — interfaces with test doubles. Each adapter only BUILDS
// the payload a real channel would receive. There is deliberately no send
// function: in dry-run mode the engine records the built payload to the log
// as "what WOULD be sent". A future live channel (a registered texting
// provider, a real Vapi number) plugs in behind buildPayload without the
// engine changing.
// ---------------------------------------------------------------------------

const adapters = {
  // Cold call — Vapi-shaped create-call payload, built against the CREW
  // CALLER clone config above. No Vapi API call is made, ever, in this build.
  call: {
    buildPayload(prospect, template) {
      return {
        type: 'outbound-call',
        provider: 'vapi',
        dryRun: true,
        phoneNumberId: CREW_CALLER_CONFIG.phoneNumberId, // null — no crew number provisioned
        assistantId: null,
        assistant: {
          name: CREW_CALLER_CONFIG.name,
          model: {
            ...CREW_CALLER_CONFIG.model,
            messages: [{ role: 'system', content: renderTemplate(template.body, prospect) }],
          },
          voice: { ...CREW_CALLER_CONFIG.voice },
          firstMessage: renderTemplate('Hi, is this {{owner}} with {{company}}?', prospect),
        },
        customer: { number: phoneE164(prospect), name: prospect.owner || prospect.company || '' },
        metadata: { prospectId: prospect.id, agent: 'outreach', dryRun: true },
      };
    },
  },
  // Text — channel-agnostic on purpose: a Google Voice / manual channel and
  // a future registered A2P channel both plug in behind this same payload.
  text: {
    buildPayload(prospect, template) {
      return {
        type: 'text',
        provider: 'agnostic', // google-voice-manual | registered-channel — decided at plug-in time, not here
        dryRun: true,
        to: phoneE164(prospect),
        body: renderTemplate(template.body, prospect),
        metadata: { prospectId: prospect.id, agent: 'outreach', dryRun: true },
      };
    },
  },
  email: {
    buildPayload(prospect, template) {
      return {
        type: 'email',
        provider: 'draft-only',
        dryRun: true,
        to: prospect.email || '',
        subject: renderTemplate(template.subject || '', prospect),
        body: renderTemplate(template.body, prospect),
        metadata: { prospectId: prospect.id, agent: 'outreach', dryRun: true },
      };
    },
  },
};

// ---------------------------------------------------------------------------
// LIVE CALL CHANNELS (built 2026-12-06) — the REAL adapters behind the
// dry-run payload builders above. Two call channels, routed by dispatchCall:
//
//   ghlVoice — DEFAULT (volume). Triggers the GoHighLevel Voice AI outbound
//     workflow for the prospect's GHL contact via the GHL API v2
//     (services.leadconnectorhq.com), using the SAME env pattern as the
//     Station 6 provisioner: GHL_API_TOKEN + GHL_LOCATION_ID, plus
//     GHL_OUTREACH_WORKFLOW_ID (the workflow that carries the Voice AI
//     Outbound Call action for the "SiteShift Crew Caller" agent).
//   vapi — Sarah's stack. POST https://api.vapi.ai/call/phone with the crew
//     caller assistant, using ONLY VAPI_API_KEY + VAPI_ASSISTANT_ID +
//     VAPI_PHONE_NUMBER_ID from the environment. The standing hard cap of
//     10 outbound calls/day on Vapi-provided numbers is enforced here with
//     a PERSISTENT per-day counter in state (outreach.channelUsage): a
//     dispatch that would exceed it REFUSES with a clear reason — there is
//     NO silent fallback to the other channel.
//
// *** THE GATE STILL RULES *** LIVE_SENDS_ENABLED is hard-coded false above
// and dispatchCall refuses BEFORE it reads config, builds a payload, or
// touches a transport. These adapters are real but UNREACHABLE while the
// gate is false — flipping the gate is a separate, deliberate change.
// (2026-12-07 pre-launch pass: dispatchCall now ALSO enforces the
// working-hours window and the per-channel daily caps — see the
// PRE-LAUNCH PASS block at the top of this file and the DISPATCH order
// comment. The caps/hours refusals are reachable in tests; a transport
// still is not, while the master gate is false.)
// Credentials are read LAZILY from the environment on every call and are
// never hard-coded, logged, or stored in state. All HTTP goes through ONE
// injectable transport per provider (setVapiTransport / setGhlVoiceTransport)
// so tests run against fakes; the defaults use fetch.
// ---------------------------------------------------------------------------

const VAPI_BASE_URL = 'https://api.vapi.ai';
const GHL_API_BASE_URL = 'https://services.leadconnectorhq.com';
const GHL_API_VERSION_HEADER = '2021-07-28';

// Routing default: GHL Voice AI carries the volume; Vapi is the capped,
// quality-critical leg (James's split, 2026-12-06).
const DEFAULT_CALL_CHANNEL = 'ghlVoice';

function vapiConfig() {
  const missing = [];
  if (!process.env.VAPI_API_KEY) missing.push('VAPI_API_KEY');
  if (!process.env.VAPI_ASSISTANT_ID) missing.push('VAPI_ASSISTANT_ID');
  if (!process.env.VAPI_PHONE_NUMBER_ID) missing.push('VAPI_PHONE_NUMBER_ID');
  return {
    apiKey: process.env.VAPI_API_KEY || '',
    assistantId: process.env.VAPI_ASSISTANT_ID || '',
    phoneNumberId: process.env.VAPI_PHONE_NUMBER_ID || '',
    baseUrl: (process.env.VAPI_API_BASE_URL || VAPI_BASE_URL).replace(/\/+$/, ''),
    configured: missing.length === 0,
    missing,
  };
}

function ghlVoiceConfig() {
  const missing = [];
  if (!process.env.GHL_API_TOKEN) missing.push('GHL_API_TOKEN');
  if (!process.env.GHL_LOCATION_ID) missing.push('GHL_LOCATION_ID');
  if (!process.env.GHL_OUTREACH_WORKFLOW_ID) missing.push('GHL_OUTREACH_WORKFLOW_ID');
  return {
    token: process.env.GHL_API_TOKEN || '',
    locationId: process.env.GHL_LOCATION_ID || '',
    workflowId: process.env.GHL_OUTREACH_WORKFLOW_ID || '',
    baseUrl: (process.env.GHL_API_BASE_URL || GHL_API_BASE_URL).replace(/\/+$/, ''),
    configured: missing.length === 0,
    missing,
  };
}

let vapiTransportOverride = null;
function setVapiTransport(fn) { vapiTransportOverride = typeof fn === 'function' ? fn : null; }
let ghlVoiceTransportOverride = null;
function setGhlVoiceTransport(fn) { ghlVoiceTransportOverride = typeof fn === 'function' ? fn : null; }

async function defaultVapiTransport({ method, path, body }) {
  const cfg = vapiConfig();
  const res = await fetch(cfg.baseUrl + path, {
    method,
    headers: { Authorization: `Bearer ${cfg.apiKey}`, Accept: 'application/json', ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* non-JSON error body */ }
  return { status: res.status, json, text };
}

async function defaultGhlVoiceTransport({ method, path, body, version }) {
  const cfg = ghlVoiceConfig();
  const res = await fetch(cfg.baseUrl + path, {
    method,
    // Most GHL calls use the 2021-07-28 API version; the Voice AI
    // call-logs API (the outcome poller) requires Version: v3 — the
    // caller passes version when it needs another one.
    headers: { Authorization: `Bearer ${cfg.token}`, Version: version || GHL_API_VERSION_HEADER, Accept: 'application/json', ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* non-JSON error body */ }
  return { status: res.status, json };
}

// The GHL contact a prospect maps to: stamped on the record at import /
// provisioning time (prospect.ghlContactId), or the Station 6 provisioning
// record (prospect.activation.ghl.contactId).
function ghlContactIdFor(prospect) {
  if (prospect.ghlContactId) return String(prospect.ghlContactId);
  const g = prospect.activation && prospect.activation.ghl;
  return g && g.contactId ? String(g.contactId) : null;
}

// ---------------------------------------------------------------------------
// Raw provider-error capture (2026-12-07) — when a live dispatch fails,
// the provider's own answer (HTTP status + response body, or the thrown
// transport error's message) is preserved on the failure result as
// providerError {status, body} and persisted in the dispatchErrors
// ledger, instead of being collapsed into the generic wrapper code.
// ---------------------------------------------------------------------------

const DISPATCH_ERRORS_KEPT = 50;
const DISPATCH_ERROR_BODY_MAX = 500;

function trimProviderBody(value) {
  const s = value == null ? '' : String(value);
  return s.length > DISPATCH_ERROR_BODY_MAX ? s.slice(0, DISPATCH_ERROR_BODY_MAX) : s;
}

// The provider response body as text: the transport's raw text when it
// carries one (the default transport does), else the parsed JSON
// re-serialized, else empty.
function providerBodyText(r) {
  if (!r) return '';
  if (typeof r.text === 'string' && r.text) return r.text;
  if (r.json != null) {
    try { return JSON.stringify(r.json); } catch { return String(r.json); }
  }
  return '';
}

function recordDispatchError(state, channel, prospectId, providerError) {
  const o = ensureOutreachState(state);
  o.dispatchErrors.push({
    at: new Date().toISOString(),
    channel,
    prospectId: prospectId || null,
    status: providerError && providerError.status != null ? providerError.status : null,
    body: trimProviderBody(providerError && providerError.body),
  });
  if (o.dispatchErrors.length > DISPATCH_ERRORS_KEPT) {
    o.dispatchErrors.splice(0, o.dispatchErrors.length - DISPATCH_ERRORS_KEPT);
  }
}

// Vapi rejects customer.name longer than 40 characters (HTTP 400) —
// "Benjamin Franklin Plumbing of Port St Lucie" (43 chars) zeroed the
// whole Vapi lane on the 2026-12-08 live run. Truncate at the payload
// build site; the spoken firstMessage rendering is untouched, and the
// prospect record keeps the full name.
const VAPI_CUSTOMER_NAME_MAX = 40;
function vapiCustomerName(prospect) {
  const name = (prospect.owner && String(prospect.owner).trim()) || prospect.company || '';
  return String(name).slice(0, VAPI_CUSTOMER_NAME_MAX);
}

const callChannels = {
  vapi: {
    id: 'vapi',
    name: 'Vapi (Sarah\'s stack — crew caller assistant)',
    config: vapiConfig,
    // The real create-call payload: the crew caller assistant + crew number
    // from the environment, the greeting rendered for THIS prospect (the
    // script itself lives on the assistant in Vapi — see the NO-model note
    // in buildPayload), and the metadata the outcome webhook matches on.
    // BLANK-OWNER GREETING (2026-12-07 pre-launch fix): renderTemplate's
    // FLAG A fallback substitutes the COMPANY name for {{owner}}, which on
    // this spoken channel would make Sarah open with "Hi, is this
    // <Company> with <Company>?" — the name doubled. So on the vapi channel
    // ONLY, a blank owner renders against a shallow copy of the prospect
    // whose owner is the phrase 'the owner' ("Hi, is this the owner with
    // <Company>?"). A present owner renders exactly as before, customer.name
    // is untouched, and every other channel keeps the FLAG A fallback.
    buildPayload(prospect, template, options = {}) {
      const cfg = vapiConfig();
      const hasOwner = prospect.owner && String(prospect.owner).trim();
      const renderProspect = hasOwner ? prospect : { ...prospect, owner: 'the owner' };
      return {
        phoneNumberId: cfg.phoneNumberId,
        assistantId: cfg.assistantId,
        customer: { number: phoneE164(prospect), name: vapiCustomerName(prospect) },
        // NO model override (2026-12-07 Vapi 400 fix): the payload used
        // to send assistantOverrides.model as { messages: [...] } with NO
        // provider — Vapi validates model.provider against its allowlist
        // (openai, anthropic, google, …) and rejected EVERY create-call
        // with HTTP 400 ("assistantOverrides.model.provider must be one
        // of the following values: …"). The crew assistant's model —
        // provider and system prompt alike — is configured on the
        // assistant itself in Vapi, so the platform overrides only the
        // first message here and leaves the model alone entirely.
        assistantOverrides: {
          firstMessage: renderTemplate('Hi, is this {{owner}} with {{company}}?', renderProspect),
        },
        metadata: { prospectId: prospect.id, agent: 'outreach', channel: 'vapi', stepKey: options.stepKey || null },
      };
    },
    async dispatch(payload) {
      const transport = vapiTransportOverride || defaultVapiTransport;
      let r;
      try {
        r = await transport({ method: 'POST', path: '/call/phone', body: payload });
      } catch (e) {
        // Thrown transport error: capture the raw message the same way
        // as an HTTP refusal, so the lane stays diagnosable either way.
        return { error: 'VAPI_DISPATCH_FAILED', status: 502, message: `Vapi create-call failed (transport error): ${e.message}`, providerError: { status: null, body: trimProviderBody(e && e.message) } };
      }
      if (!r || r.status < 200 || r.status >= 300) {
        return { error: 'VAPI_DISPATCH_FAILED', status: 502, message: `Vapi create-call failed (HTTP ${r ? r.status : 'no response'}): ${(r && r.json && (r.json.message || r.json.error)) || 'no detail returned'}`, providerError: { status: r ? r.status : null, body: trimProviderBody(providerBodyText(r)) } };
      }
      return { providerCallId: (r.json && r.json.id) || null, raw: r.json };
    },
  },
  ghlVoice: {
    id: 'ghlVoice',
    name: 'GoHighLevel Voice AI outbound (SiteShift Crew Caller workflow)',
    config: ghlVoiceConfig,
    // Enrolling the contact in the outreach-call workflow IS the trigger:
    // the workflow's Voice AI Outbound Call action places the call with the
    // SiteShift Crew Caller agent. The payload records exactly what would
    // be posted; without a GHL contact id on the record there is nothing to
    // enroll and the dispatch refuses cleanly (never fabricates one).
    buildPayload(prospect, template, options = {}) {
      const cfg = ghlVoiceConfig();
      const contactId = ghlContactIdFor(prospect);
      return {
        contactId,
        workflowId: cfg.workflowId,
        locationId: cfg.locationId,
        path: contactId ? `/contacts/${encodeURIComponent(contactId)}/workflow/${encodeURIComponent(cfg.workflowId)}` : null,
        body: {},
        metadata: { prospectId: prospect.id, agent: 'outreach', channel: 'ghlVoice', stepKey: options.stepKey || null },
      };
    },
    async dispatch(payload) {
      if (!payload.contactId || !payload.path) {
        return { error: 'NO_GHL_CONTACT_ID', status: 400, message: 'Prospect has no GoHighLevel contact id on the record (prospect.ghlContactId / Station 6 provisioning) — nothing to enroll in the outreach-call workflow.' };
      }
      const transport = ghlVoiceTransportOverride || defaultGhlVoiceTransport;
      const r = await transport({ method: 'POST', path: payload.path, body: payload.body });
      if (!r || r.status < 200 || r.status >= 300) {
        // Same raw provider-error capture as the vapi adapter: the
        // driver classifies auth/rate-limit refusals from this status,
        // and the ledger needs the provider's own answer either way.
        return { error: 'GHL_DISPATCH_FAILED', status: 502, message: `GoHighLevel workflow enrollment failed (HTTP ${r ? r.status : 'no response'}): ${(r && r.json && (r.json.message || r.json.error)) || 'no detail returned'}`, providerError: { status: r ? r.status : null, body: trimProviderBody(providerBodyText(r)) } };
      }
      return { providerCallId: (r.json && (r.json.id || r.json.enrollmentId)) || null, raw: r.json };
    },
  },
};

// Persistent per-day dispatch counters (state.outreach.channelUsage).
// The Vapi counter is the enforcement record for the 10/day cap — it lives
// in state, so it survives restarts and is shared by every run.
function channelUsageOn(state, dateStr) {
  const o = ensureOutreachState(state);
  if (!o.channelUsage[dateStr] || typeof o.channelUsage[dateStr] !== 'object') o.channelUsage[dateStr] = {};
  return o.channelUsage[dateStr];
}
function channelDispatchesOn(state, channelId, dateStr) {
  const day = channelUsageOn(state, dateStr);
  return typeof day[channelId] === 'number' ? day[channelId] : 0;
}
function recordChannelDispatch(state, channelId, dateStr) {
  const day = channelUsageOn(state, dateStr);
  day[channelId] = (typeof day[channelId] === 'number' ? day[channelId] : 0) + 1;
  return day[channelId];
}

// ---------------------------------------------------------------------------
// WORKING-HOURS GATE — America/New_York via Intl (no dependencies). The
// dispatcher consults workingHoursStatus() before anything is built,
// counted, or sent; any future live text/email dispatch path must consult
// the same gate. `now` is injectable (tests pass options.now into
// dispatchCall); production gets the real clock.
// ---------------------------------------------------------------------------

const etPartsFmt = new Intl.DateTimeFormat('en-US', {
  timeZone: WORKING_HOURS.timeZone,
  weekday: 'short', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});

function easternParts(date) {
  const parts = {};
  for (const p of etPartsFmt.formatToParts(date)) parts[p.type] = p.value;
  return {
    weekday: parts.weekday, // 'Mon'..'Sun'
    date: `${parts.year}-${parts.month}-${parts.day}`, // the ET calendar day
    minutes: (Number(parts.hour) % 24) * 60 + Number(parts.minute),
  };
}

// The ET calendar day (YYYY-MM-DD) an instant falls on — the dispatch day
// the per-day counters are keyed by.
function easternDateString(date) {
  return easternParts(date).date;
}

function fmtMinutes(mins) {
  return `${String(Math.floor(mins / 60)).padStart(2, '0')}:${String(mins % 60).padStart(2, '0')}`;
}

function workingHoursStatus(now) {
  const when = now == null ? new Date() : (now instanceof Date ? now : new Date(now));
  const et = easternParts(when);
  const window = WORKING_HOURS.windows[et.weekday] || null;
  const open = !!window && et.minutes >= window[0] && et.minutes < window[1];
  return {
    open,
    timeZone: WORKING_HOURS.timeZone,
    weekday: et.weekday,
    date: et.date,
    localTime: fmtMinutes(et.minutes),
    window: window ? { opens: fmtMinutes(window[0]), closes: fmtMinutes(window[1]) } : null,
    reason: open ? null : (window ? (et.minutes < window[0] ? 'BEFORE_OPEN' : 'AFTER_CLOSE') : 'CLOSED_DAY'),
  };
}

// Channel-selection helper for the CALLER (dispatchCall itself stays
// explicitly per-channel — the caller picks, the dispatcher enforces).
// James's routing order: Sarah (vapi) is spent FIRST, up to her remaining
// daily cap, then ghlVoice up to its cap. Returns the channel id to use,
// or null when both channels are spent for the day.
function nextCallChannel(state, dateStr, now) {
  const date = dateStr || easternDateString(now == null ? new Date() : (now instanceof Date ? now : new Date(now)));
  if (channelDispatchesOn(state, 'vapi', date) < DAILY_CALL_CAP) return 'vapi';
  if (channelDispatchesOn(state, 'ghlVoice', date) < ghlDailyCap(date)) return 'ghlVoice';
  return null;
}

// Readiness from ENV PRESENCE ONLY — reports which variables are missing by
// NAME, never a value. Safe to expose on the status endpoint.
function channelsStatus(state, dateStr) {
  const date = dateStr || easternDateString(new Date());
  const v = vapiConfig();
  const g = ghlVoiceConfig();
  const vapiToday = channelDispatchesOn(state, 'vapi', date);
  const ghlCap = ghlDailyCap(date);
  const ghlToday = channelDispatchesOn(state, 'ghlVoice', date);
  return {
    default: DEFAULT_CALL_CHANNEL,
    liveSendsEnabled: LIVE_SENDS_ENABLED,
    workingHours: workingHoursStatus(),
    vapi: { configured: v.configured, missing: v.missing, cap: DAILY_CALL_CAP, dispatchesToday: vapiToday, capReached: vapiToday >= DAILY_CALL_CAP },
    ghlVoice: { configured: g.configured, missing: g.missing, cap: ghlCap, dispatchesToday: ghlToday, capReached: ghlToday >= ghlCap },
  };
}

// ---------------------------------------------------------------------------
// GHL CONTACT-ID SYNC (built 2026-12-06) — the ghlVoice channel enrolls a
// prospect's GHL CONTACT in the outreach-call workflow; a record with no
// contact id refuses NO_GHL_CONTACT_ID. The 265 qualified prospects were
// imported into GoHighLevel (tag "crew-qualified") but their platform
// records were never stamped with the contact ids. This sync closes that
// gap: it pages through the location's contacts (GHL API v2, the same
// injectable-transport + env pattern as the Station 6 provisioner — here
// only GHL_API_TOKEN + GHL_LOCATION_ID are required; the workflow id is
// NOT needed to read contacts), matches each platform prospect by
// NORMALIZED PHONE (last 10 digits — immune to +1 prefixes, dashes,
// spaces, parentheses), qualified prospects first, and stamps
// prospect.ghlContactId on a match. That stamp is the ONLY field the sync
// writes. Unmatched prospects stay unstamped. When several contacts share
// one phone, the FIRST contact wins and the extras are counted in
// `duplicates` — never silently merged. Refuses cleanly, before any
// request, when the GHL env is unset.
// ---------------------------------------------------------------------------

const GHL_SYNC_PAGE_SIZE = 100;
const GHL_SYNC_MAX_PAGES = 1000; // runaway-cursor guard; ~100k contacts at page size 100

function ghlSyncConfig() {
  const missing = [];
  if (!process.env.GHL_API_TOKEN) missing.push('GHL_API_TOKEN');
  if (!process.env.GHL_LOCATION_ID) missing.push('GHL_LOCATION_ID');
  return {
    token: process.env.GHL_API_TOKEN || '',
    locationId: process.env.GHL_LOCATION_ID || '',
    baseUrl: (process.env.GHL_API_BASE_URL || GHL_API_BASE_URL).replace(/\/+$/, ''),
    configured: missing.length === 0,
    missing,
  };
}

// The match key: last 10 digits of any phone value, '' when the value
// cannot be normalized to 10 digits.
function normalizePhone10(value) {
  const digits = String(value == null ? '' : value).replace(/\D/g, '');
  return digits.length >= 10 ? digits.slice(-10) : '';
}

function prospectPhone10(prospect) {
  return normalizePhone10(prospect.phoneDigits || prospect.phone || '');
}

// "Qualified" = the Qualifier passed this record: any stage past
// 'prospector' (in the live book today, the 265 records at 'qualifier').
function isQualifiedProspect(prospect) {
  return !!prospect && !!prospect.stage && prospect.stage !== 'prospector';
}

async function syncGhlContactIds(state) {
  const cfg = ghlSyncConfig();
  if (!cfg.configured) {
    return { error: 'GHL_NOT_CONFIGURED', status: 400, message: `GoHighLevel contact sync is not configured — missing environment variable(s): ${cfg.missing.join(', ')}. Nothing was read from GoHighLevel and no record was changed.`, missing: cfg.missing };
  }
  const transport = ghlVoiceTransportOverride || defaultGhlVoiceTransport;

  // Page 1..N through the location's contacts, building phone -> contact.
  const byPhone = new Map(); // phone10 -> { contactId, extras }
  let contactsRead = 0;
  let startAfterId = null;
  let startAfter = null;
  for (let page = 0; page < GHL_SYNC_MAX_PAGES; page++) {
    let path = `/contacts/?locationId=${encodeURIComponent(cfg.locationId)}&limit=${GHL_SYNC_PAGE_SIZE}`;
    if (startAfterId) {
      path += `&startAfterId=${encodeURIComponent(startAfterId)}`;
      if (startAfter != null) path += `&startAfter=${encodeURIComponent(startAfter)}`;
    }
    let r;
    try {
      r = await transport({ method: 'GET', path });
    } catch (e) {
      return { error: 'GHL_SYNC_TRANSPORT_ERROR', status: 502, message: `GoHighLevel contact sync failed (transport error on page ${page + 1}): ${e.message}. No record was changed — stamping happens only after every page is read.` };
    }
    if (!r || r.status < 200 || r.status >= 300) {
      return { error: 'GHL_SYNC_FAILED', status: 502, message: `GoHighLevel contact sync failed (HTTP ${r ? r.status : 'no response'} on page ${page + 1}): ${(r && r.json && (r.json.message || r.json.error)) || 'no detail returned'}` };
    }
    const contacts = r.json && Array.isArray(r.json.contacts) ? r.json.contacts : [];
    contactsRead += contacts.length;
    for (const c of contacts) {
      const phone10 = normalizePhone10(c && c.phone);
      if (!phone10 || !c.id) continue; // a contact with no usable phone can never match — still counted in contactsRead
      const hit = byPhone.get(phone10);
      if (hit) hit.extras += 1; // duplicate phone: first contact keeps the match
      else byPhone.set(phone10, { contactId: String(c.id), extras: 0 });
    }
    const meta = (r.json && r.json.meta) || {};
    if (!contacts.length || !meta.startAfterId) break; // last page
    if (String(meta.startAfterId) === String(startAfterId)) break; // cursor not advancing — stop rather than loop
    startAfterId = meta.startAfterId;
    startAfter = meta.startAfter != null ? meta.startAfter : null;
  }

  // Match prospects — qualified first (stable: original order kept inside
  // each group), then every other prospect that carries a phone.
  const candidates = state.prospects
    .map((p, i) => ({ p, i }))
    .filter(({ p }) => !!prospectPhone10(p))
    .sort((a, b) => (Number(isQualifiedProspect(b.p)) - Number(isQualifiedProspect(a.p))) || (a.i - b.i));
  let matched = 0;
  let duplicates = 0;
  const dupPhonesCounted = new Set();
  for (const { p } of candidates) {
    const phone10 = prospectPhone10(p);
    const hit = byPhone.get(phone10);
    if (!hit) continue;
    p.ghlContactId = hit.contactId; // the ONLY field the sync writes
    matched += 1;
    if (hit.extras > 0 && !dupPhonesCounted.has(phone10)) {
      dupPhonesCounted.add(phone10);
      duplicates += hit.extras;
    }
  }
  return { contactsRead, matched, unmatched: candidates.length - matched, duplicates };
}

// Linkage coverage for the status endpoint: of the QUALIFIED prospects
// (the book Station 3 works), how many carry a GHL contact id — via the
// record stamp or a Station 6 provisioning record (ghlContactIdFor) — and
// how many are still missing one (each missing one is a NO_GHL_CONTACT_ID
// refusal waiting at dispatch time).
function ghlLinkageStatus(state) {
  const qualified = state.prospects.filter(isQualifiedProspect);
  const withContactId = qualified.filter((p) => !!ghlContactIdFor(p)).length;
  return { qualified: qualified.length, withContactId, missing: qualified.length - withContactId };
}

// ---------------------------------------------------------------------------
// GHL OUTCOME POLLER (2026-12-08) — GoHighLevel's own call records are
// the outcome source for the ghlVoice lane. WHY: the workflow's webhook
// step fires 1–2s after the Voice AI step — the Voice AI step's own log
// message is "Voice AI outbound call initiated" — i.e. the webhook posts
// at call INITIATION, before the call has run, so no duration, summary
// or status can exist yet. No platform-side derivation can fix a post
// that fires before the outcome exists, and recording those premature
// posts as 'failed' would be wrong. So the poller reads the outcome
// AFTER the fact from GHL's Voice AI Call Log API (HighLevel docs,
// marketplace.gohighlevel.com/docs/ghl/voice-ai/get-call-logs):
//   GET /voice-ai/dashboard/call-logs
//     ?locationId=...&startDate=<ms>&endDate=<ms>
//     &page=1&pageSize=50&sortBy=createdAt&sort=descend
//   Version header: v3. Scope: voice-ai-dashboard.readonly.
//   Response: { total, page, pageSize, callLogs: [{ id, contactId,
//   agentId, fromNumber, createdAt, duration (seconds), trialCall,
//   executedCallActions, summary, transcript, ... }] }.
// The log carries NO status field — duration is the evidence: a call
// that lasted connected (completed -> answered); a zero-duration log
// never connected (no-answer). The GHL summary rides along as the
// outcome summary. Trial calls are skipped (test calls, not outreach).
// Outcomes go through the EXISTING recordCallOutcome path, so the
// webhook idempotency (synthesized GHL call id) applies unchanged —
// a re-run records nothing twice — and the dispatch log entry's
// callOutcome stamp is what marks a dispatch as "outcome recorded".
// The poller is READ-ONLY against GoHighLevel; the only writes are
// the outcome records on platform prospects.
// ---------------------------------------------------------------------------

const GHL_CALL_LOGS_VERSION = 'v3';
const GHL_CALL_LOGS_PAGE_SIZE = 50;
const GHL_CALL_LOGS_MAX_PAGES = 20;

// The [start, end] Unix-ms window of one ET calendar day. The offset is
// read off Intl at noon on that day (DST transitions inside the day
// itself can shift the boundary by an hour — irrelevant for the Dec
// dates this poller serves, and the client-side createdAt check below
// is the backstop either way).
function etDayWindowMs(dateStr) {
  const [y, m, d] = String(dateStr).split('-').map(Number);
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone: WORKING_HOURS.timeZone, hourCycle: 'h23',
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
  });
  const probe = Date.UTC(y, m - 1, d, 12, 0, 0);
  const parts = {};
  for (const p of fmt.formatToParts(new Date(probe))) parts[p.type] = p.value;
  const etAsUtc = Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day), Number(parts.hour), Number(parts.minute), Number(parts.second));
  const offsetMs = etAsUtc - probe; // negative for ET (UTC-5 in winter)
  return {
    startMs: Date.UTC(y, m - 1, d, 0, 0, 0) - offsetMs,
    endMs: Date.UTC(y, m - 1, d, 23, 59, 59, 999) - offsetMs,
  };
}

// Map one GHL Voice AI call log onto the platform outcome shape.
function ghlCallLogOutcome(log) {
  const durationSec = typeof log.duration === 'number' && Number.isFinite(log.duration) && log.duration >= 0 ? log.duration : null;
  const status = (typeof durationSec === 'number' && durationSec > 0) ? 'completed' : 'no-answer';
  const out = { status, durationSec, at: log.createdAt || undefined };
  if (typeof log.summary === 'string' && log.summary.trim() !== '') out.summary = log.summary;
  return out;
}

// One page of the call-log list for a date window. Returns {logs, total}
// or {error, status, message, providerError}.
async function fetchGhlCallLogs(dateStr, transport) {
  const cfg = ghlVoiceConfig();
  if (!cfg.configured) {
    return { error: 'GHL_NOT_CONFIGURED', status: 400, message: `GoHighLevel outcome poll is not configured — missing environment variable(s): ${cfg.missing.join(', ')}. Nothing was read from GoHighLevel and no record was changed.`, missing: cfg.missing };
  }
  const { startMs, endMs } = etDayWindowMs(dateStr);
  const logs = [];
  let total = null;
  for (let page = 1; page <= GHL_CALL_LOGS_MAX_PAGES; page++) {
    const path = `/voice-ai/dashboard/call-logs?locationId=${encodeURIComponent(cfg.locationId)}&startDate=${startMs}&endDate=${endMs}&page=${page}&pageSize=${GHL_CALL_LOGS_PAGE_SIZE}&sortBy=createdAt&sort=descend`;
    let r;
    try {
      r = await transport({ method: 'GET', path, version: GHL_CALL_LOGS_VERSION });
    } catch (e) {
      return { error: 'GHL_OUTCOMES_TRANSPORT_ERROR', status: 502, message: `GoHighLevel call-log read failed (transport error on page ${page}): ${e.message}. No record was changed.` };
    }
    if (!r || r.status < 200 || r.status >= 300) {
      return { error: 'GHL_OUTCOMES_FAILED', status: 502, message: `GoHighLevel call-log read failed (HTTP ${r ? r.status : 'no response'} on page ${page}): ${(r && r.json && (r.json.message || r.json.error)) || 'no detail returned'}`, providerError: { status: r ? r.status : null, body: trimProviderBody(providerBodyText(r)) } };
    }
    const body = r.json || {};
    const pageLogs = Array.isArray(body.callLogs) ? body.callLogs : [];
    logs.push(...pageLogs);
    if (typeof body.total === 'number') total = body.total;
    if (pageLogs.length < GHL_CALL_LOGS_PAGE_SIZE || (total != null && logs.length >= total)) break;
  }
  return { logs, total: total != null ? total : logs.length };
}

// Poll GoHighLevel's Voice AI call logs for a date (ET, default today)
// and record outcomes for ghlVoice dispatches that have none yet.
// options.date pins the date (YYYY-MM-DD); options.transport injects
// the GHL transport (tests). Returns a summary; the caller saves state.
// Idempotent: dispatches whose log entry already carries a callOutcome
// are counted as alreadyRecorded and never re-recorded, and
// recordCallOutcome dedupes on the synthesized GHL call id.
async function pollGhlOutcomes(state, options = {}) {
  const o = ensureOutreachState(state);
  const date = options.date || easternDateString(new Date());
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    return { error: 'GHL_OUTCOMES_BAD_DATE', status: 400, message: `pollGhlOutcomes needs a YYYY-MM-DD date, got '${date}'. Nothing was read or recorded.` };
  }
  const dispatched = o.log.filter((e) => e.date === date && e.callChannel === 'ghlVoice' && e.status === 'DISPATCHED');
  const pending = dispatched.filter((e) => !e.callOutcome);
  const result = {
    date, dispatched: dispatched.length, alreadyRecorded: dispatched.length - pending.length,
    logsRead: 0, recorded: 0, noLog: 0, skipped: 0, errors: 0, results: [],
  };
  if (!pending.length) return result;

  const transport = options.transport || ghlVoiceTransportOverride || defaultGhlVoiceTransport;
  const fetched = await fetchGhlCallLogs(date, transport);
  if (fetched.error) return { ...result, ...fetched };
  result.logsRead = fetched.logs.length;

  // Index the day's logs by contact: latest createdAt wins per contact,
  // trial calls excluded, and only logs whose createdAt falls on the
  // target ET date count (the API range is the first filter; this is
  // the backstop against timezone drift at the day's edges).
  const byContact = new Map();
  for (const log of fetched.logs) {
    if (!log || log.trialCall) continue;
    if (!log.contactId || typeof log.contactId !== 'string') continue;
    if (!log.createdAt || easternDateString(new Date(log.createdAt)) !== date) continue;
    const prev = byContact.get(log.contactId);
    if (!prev || String(log.createdAt) > String(prev.createdAt)) byContact.set(log.contactId, log);
  }

  for (const entry of pending) {
    const prospect = state.prospects.find((p) => p.id === entry.prospectId);
    if (!prospect) {
      result.skipped += 1;
      result.results.push({ prospectId: entry.prospectId, company: entry.company || null, result: 'skipped', reason: 'PROSPECT_NOT_FOUND' });
      continue;
    }
    const contactId = ghlContactIdFor(prospect);
    if (!contactId) {
      result.skipped += 1;
      result.results.push({ prospectId: prospect.id, company: prospect.company, contactId: null, result: 'skipped', reason: 'NO_GHL_CONTACT_ID' });
      continue;
    }
    const log = byContact.get(contactId);
    if (!log) {
      result.noLog += 1;
      result.results.push({ prospectId: prospect.id, company: prospect.company, contactId, result: 'no-log', reason: 'NO_CALL_LOG_FOR_DATE' });
      continue;
    }
    const mapped = ghlCallLogOutcome(log);
    const recorded = recordCallOutcome(state, 'ghl', {
      ghlContactId: contactId, phone: prospect.phone || undefined,
      status: mapped.status, durationSec: mapped.durationSec,
      summary: mapped.summary, at: mapped.at,
    });
    if (recorded.error) {
      result.errors += 1;
      result.results.push({ prospectId: prospect.id, company: prospect.company, contactId, result: 'error', reason: recorded.error, message: recorded.message || null });
      continue;
    }
    if (recorded.duplicate) {
      result.alreadyRecorded += 1;
      result.results.push({ prospectId: prospect.id, company: prospect.company, contactId, result: 'already-recorded', callId: recorded.event && recorded.event.callId });
      continue;
    }
    result.recorded += 1;
    const item = {
      prospectId: prospect.id, company: prospect.company, contactId, result: 'recorded',
      callId: recorded.event && recorded.event.callId, ghlCallId: log.id || null,
      status: recorded.event && recorded.event.status, durationSec: recorded.event && recorded.event.durationSec,
    };
    if (Array.isArray(log.executedCallActions) && log.executedCallActions.some((a) => a && a.type === 'APPOINTMENT_BOOKING')) item.bookingAction = true;
    result.results.push(item);
  }
  return result;
}

// ---------------------------------------------------------------------------
// DISPATCH — the single live-call entry point (UNREACHABLE while the gate
// is false). Order of refusals, in code:
//   1. Unknown channel -> UNKNOWN_CALL_CHANNEL.
//   2. PRE-LAUNCH GATE — working hours (America/New_York): outside the
//      window -> OUTSIDE_WORKING_HOURS. Checked before anything is read,
//      built, counted, or sent; options.now injects the clock (tests),
//      production uses the real one.
//   3. PRE-LAUNCH GATE — per-channel daily cap, read off the persistent
//      counters: vapi at its hard 10 -> VAPI_DAILY_CAP_REACHED; ghlVoice
//      at its env-configured cap -> GHL_DAILY_CAP_REACHED. A refusal, in
//      the open — the call does NOT silently reroute to the other channel.
//   4. LIVE_SENDS_ENABLED false -> LIVE_SENDS_DISABLED. The master gate
//      still stands in front of every transport: while it is false no
//      payload is built and no transport is touched, whichever earlier
//      refusal a given attempt happens to meet first.
//   5. Prospect excluded (opt-out / replied / stopped) -> PROSPECT_EXCLUDED;
//      no phone -> NO_PHONE.
//   6. Channel env incomplete -> CHANNEL_NOT_CONFIGURED with the missing
//      variable NAMES (never values).
//   7. Otherwise the adapter dispatches through its transport; on success
//      the counter increments and a DISPATCHED entry lands in the global
//      log carrying the provider call id (the webhook match key).
// The dispatch day is the ET calendar day of the dispatch instant
// (options.date still wins when a caller pins one).
// ---------------------------------------------------------------------------

async function dispatchCall(state, prospect, template, options = {}) {
  const channelId = options.channel || DEFAULT_CALL_CHANNEL;
  const channel = callChannels[channelId];
  if (!channel) return { error: 'UNKNOWN_CALL_CHANNEL', status: 400, message: `Unknown call channel '${channelId}'. Available: ${Object.keys(callChannels).join(', ')}.` };

  const now = options.now == null ? new Date() : (options.now instanceof Date ? options.now : new Date(options.now));
  const hours = workingHoursStatus(now);
  if (!hours.open) {
    return {
      error: 'OUTSIDE_WORKING_HOURS', status: 403, refused: true, channel: channelId, hours,
      message: `Outside working hours — it is ${hours.weekday} ${hours.localTime} ET (${hours.reason === 'CLOSED_DAY' ? 'closed all day' : `window ${hours.window.opens}–${hours.window.closes} ET`}). No call was placed or counted.`,
    };
  }

  const date = options.date || hours.date;
  const cap = channelDailyCap(channelId, date);
  if (cap != null && channelDispatchesOn(state, channelId, date) >= cap) {
    return {
      error: channelId === 'vapi' ? 'VAPI_DAILY_CAP_REACHED' : 'GHL_DAILY_CAP_REACHED',
      status: 429, refused: true, channel: channelId, cap, date,
      message: channelId === 'vapi'
        ? `Vapi daily cap reached: ${cap} outbound calls already dispatched today (${date}) on Vapi-provided numbers. This dispatch REFUSED — no silent fallback to another channel.`
        : `GoHighLevel daily cap reached: ${cap} outbound calls already dispatched today (${date}) on the ghlVoice channel. This dispatch REFUSED — no silent fallback to another channel.`,
    };
  }

  if (!LIVE_SENDS_ENABLED) {
    return { error: 'LIVE_SENDS_DISABLED', status: 400, message: 'Station 3 live dispatch is disabled (LIVE_SENDS_ENABLED = false). The channel adapters are built and tested but unreachable; no call was placed, counted, or attempted.' };
  }
  if (!prospect) return { error: 'PROSPECT_NOT_FOUND', status: 404 };
  if (!template) return { error: 'TEMPLATE_REQUIRED', status: 400, message: 'dispatchCall needs the approved template for the step being dispatched.' };
  if (isExcluded(prospect)) return { error: 'PROSPECT_EXCLUDED', status: 400, message: 'Prospect is excluded from outreach (opt-out, replied, or stopped after a live conversation). No call placed.' };
  if (!phoneE164(prospect)) return { error: 'NO_PHONE', status: 400, message: 'Prospect has no phone number on the record. No call placed.' };
  const cfg = channel.config();
  if (!cfg.configured) {
    return { error: 'CHANNEL_NOT_CONFIGURED', status: 400, message: `Call channel '${channelId}' is not configured — missing environment variable(s): ${cfg.missing.join(', ')}. Nothing was dispatched.`, missing: cfg.missing };
  }
  const payload = channel.buildPayload(prospect, template, options);
  let dispatched;
  try {
    dispatched = await channel.dispatch(payload);
  } catch (e) {
    const failure = { error: 'CHANNEL_TRANSPORT_ERROR', status: 502, message: `Call channel '${channelId}' transport error: ${e.message}. No dispatch was recorded.` };
    // The vapi adapter captures its own transport throws; this covers
    // any throw escaping a channel adapter, on either channel, so the
    // raw error is never lost — and it is ledgered on both channels,
    // not just vapi (the driver reads dispatchErrors for its
    // per-prospect-failure record either way).
    failure.providerError = { status: null, body: trimProviderBody(e && e.message) };
    recordDispatchError(state, channelId, prospect.id, failure.providerError);
    return failure;
  }
  if (dispatched.error) {
    if (dispatched.providerError) {
      recordDispatchError(state, channelId, prospect.id, dispatched.providerError);
    }
    return { ...dispatched, channel: channelId };
  }
  const dispatchesToday = recordChannelDispatch(state, channelId, date);
  const entry = appendLog(state, {
    date,
    prospectId: prospect.id,
    company: prospect.company,
    stepKey: options.stepKey || 'live-call',
    stepDay: typeof options.stepDay === 'number' ? options.stepDay : null,
    channel: 'call',
    callChannel: channelId,
    templateId: template.id,
    status: 'DISPATCHED',
    reason: null,
    providerCallId: dispatched.providerCallId,
    payload,
  });
  if (!prospect.outreach) prospect.outreach = { startedAt: new Date().toISOString(), status: 'IN_SEQUENCE' };
  return { dispatched: true, channel: channelId, providerCallId: dispatched.providerCallId, logId: entry.id, dispatchesToday, entry };
}

// ---------------------------------------------------------------------------
// LIVE DISPATCH DRIVER (built 2026-12-07) — the trigger the endpoint
// POST /api/outreach/dispatch-calls runs. POST /api/outreach/run is the
// DRY-RUN sequence engine; until now nothing in the server ever called
// dispatchCall. This driver is that caller, for the Day-0 call step ONLY:
//
//   SELECTION — prospects at stage 'qualifier' or 'outreach' that are not
//   excluded (isExcluded: opt-out / replied / stopped), carry a phone, and
//   whose call-day0 step is not already in the global log (the log is the
//   dedupe source of truth — a step counts as done when ANY entry carries
//   it, exactly as runOutreach's dedupe reads it; a stamp in
//   prospect.outreach.steps counts too). Ordered best-fit first: highest
//   qualifier score (qualification.score, else fit), tie-break most
//   reviews, then company name A->Z.
//
//   ROUTING — per prospect, the channel comes from nextCallChannel:
//   Sarah (vapi) first until her hard cap is spent, then ghlVoice, then
//   null. A null channel stops the run (CHANNEL_CAPS_SPENT — or
//   CHANNEL_DISPATCH_FAILED when a systemic channel failure caused the
//   stop; see SYSTEMIC-FAILURE EXHAUSTION below). dispatchCall re-checks
//   the working-hours gate and the caps itself; a cap/hours refusal —
//   or LIVE_SENDS_DISABLED — stops the run cleanly with that error as
//   stoppedReason. PROSPECT-SPECIFIC refusals (NO_GHL_CONTACT_ID,
//   NO_PHONE, PROSPECT_EXCLUDED) are recorded against that prospect
//   and the run moves to the next one — one bad record never blocks
//   the wave. A per-prospect PROVIDER refusal (a 400 the provider
//   returns for that record — a bad name, a bad number) is the same
//   shape: the prospect is skipped, the error is ledgered in
//   dispatchErrors, and the run continues. Only SYSTEMIC failures
//   exhaust a channel (below), never a single bad record.
//
//   PROVIDER-LIMIT EXHAUSTION (2026-12-07) — Vapi's 10/day limit lives on
//   the PROVIDER side and counts calls placed outside the platform too
//   (a dashboard test call eats a slot), so Vapi can start refusing
//   while the platform counter still shows room. The platform counter
//   never increments on a refusal, so without handling, the run would
//   route every later prospect to the dead channel and GHL would never
//   fire. dispatchCalls therefore treats a provider daily-limit refusal
//   (isProviderDailyLimitRefusal) as RUN-SCOPED exhaustion: the channel
//   is skipped for the rest of this run (state untouched — the next run
//   retries it), the event is reported in result.exhaustedChannels, and
//   the prospect being attempted is RE-ROUTED to the next channel in the
//   same run — the call never started (no log entry, no counter), so the
//   prospect is neither skipped nor double-dialed. dispatchCall's own
//   refusal semantics are unchanged: a direct dispatchCall still refuses
//   in the open with no silent fallback.
//
//   SYSTEMIC-FAILURE EXHAUSTION (2026-12-08, supersedes the 2026-12-07
//   hard-failure rule) — a failure is SYSTEMIC, and exhausts the
//   channel for the rest of the run, only when it says the CHANNEL is
//   broken rather than the prospect: an auth refusal (provider HTTP
//   401/403), a rate-limit refusal (429), or the provider's own
//   daily-limit refusal (see isSystemicDispatchFailure). The 2026-12-07
//   rule treated EVERY adapter failure as channel-level, and the
//   2026-12-08 live run proved the cost of that: ONE prospect's 400
//   (customer.name over Vapi's 40-char limit) exhausted the whole Vapi
//   lane and zero Sarah calls fired. Now a per-prospect provider
//   refusal skips only that prospect — the run continues on the same
//   channel — and a channel is exhausted by per-prospect failures
//   only after THREE CONSECUTIVE ones (MAX_CONSECUTIVE_PER_PROSPECT_
//   FAILURES), which is the shape a silently dead channel takes. A
//   systemic failure exhausts the channel immediately and the SAME
//   prospect is re-routed to the next channel (the call never
//   started — no log entry, no counter). If every channel ends up
//   exhausted/spent after a systemic failure, the run stops with
//   stoppedReason CHANNEL_DISPATCH_FAILED (pure cap stops keep
//   CHANNEL_CAPS_SPENT).
//
//   LINKAGE AUTO-HEAL (2026-12-07 hardening) — a state.json deploy had
//   wiped the prospects' ghlContactId stamps, and the next probe run
//   met NO_GHL_CONTACT_ID on all 1,002 records. The driver now heals
//   before it dials: if any otherwise-eligible prospect lacks a GHL
//   contact id, syncGhlContactIds runs ONCE and the outcome is
//   reported on the result as linkageSync {ran, matched, unmatched}.
//   If the sync itself errors, the error rides on linkageSync too —
//   the run's story is the sync failure, not a pile of identical
//   per-prospect refusals.
//
//   BOARD-CHEW GUARD (2026-12-07 hardening) — even with the heal, a
//   systemic refusal class must never iterate the whole board again:
//   more than MAX_LINKAGE_REFUSALS_PER_RUN NO_GHL_CONTACT_ID refusals
//   in one run stops it with stoppedReason GHL_LINKAGE_MISSING, and
//   any other single refusal class crossing
//   MAX_SAME_REFUSAL_CLASS_PER_RUN stops it with SYSTEMIC_REFUSAL_STOP
//   (the class named on result.systemicRefusal).
//
//   LIMIT — options.limit caps the number of DISPATCHED calls in the run;
//   the default is the day's remaining combined channel capacity
//   (vapi room + ghlVoice room for the dispatch date).
//
//   RECORDING — dispatchCall itself appends the DISPATCHED entry to the
//   global outreach log (stepKey call-day0, provider call id on it) and
//   increments the channel counter: this driver does NOT write a second
//   log entry. What the driver adds, mirroring the dry-run engine's
//   noteStep/startIfNeeded, is the per-prospect record: the stage advance
//   ('qualifier' -> 'outreach' via advanceFn), the
//   prospect.outreach.steps['call-day0'] stamp {logId, status}, and a
//   note in prospect.log.
//
//   TEMPLATE GATE — the step's template (call-script-v1) must exist and
//   be APPROVED, the same draft gate the dry-run engine enforces; a
//   missing/unapproved script refuses the whole run before any dispatch.
// ---------------------------------------------------------------------------

const DISPATCH_STOP_ERRORS = new Set(['LIVE_SENDS_DISABLED', 'OUTSIDE_WORKING_HOURS', 'VAPI_DAILY_CAP_REACHED', 'GHL_DAILY_CAP_REACHED']);

// BOARD-CHEW GUARD thresholds (see the note above): the (threshold+1)th
// refusal of the class in a single run stops the run.
const MAX_LINKAGE_REFUSALS_PER_RUN = 3;
const MAX_SAME_REFUSAL_CLASS_PER_RUN = 25;

// PROVIDER DAILY-LIMIT detection — reads the refusal the vapi adapter
// already returns; dispatchCall's semantics are not changed. The adapter
// folds the provider's error detail into `message` on a
// VAPI_DISPATCH_FAILED refusal ("Vapi create-call failed (HTTP 400):
// <detail>"), and Vapi's number daily-limit detail carries the code
// 'call.start.error-vapi-number-outbound-daily-limit'. Match the error +
// message text for 'daily-limit' / 'outbound-daily-limit', vapi channel
// only — GHL has no equivalent provider-side daily cap.
function isProviderDailyLimitRefusal(channelId, result) {
  if (channelId !== 'vapi' || !result || !result.error) return false;
  const haystack = `${result.error} ${result.message || ''}`.toLowerCase();
  return haystack.includes('daily-limit') || haystack.includes('outbound-daily-limit');
}

// SYSTEMIC-FAILURE detection (2026-12-08) — the ONLY failures that
// exhaust a channel on first sight (see SYSTEMIC-FAILURE EXHAUSTION
// above): the provider's own daily-limit refusal, or an auth /
// rate-limit refusal read off the adapter's captured provider HTTP
// status (401/403 = the provider will not honor the credentials;
// 429 = rate-limited). Everything else the provider returns — a 400
// for one bad record, a transport throw, a missing channel env — is
// a PER-PROSPECT failure: the prospect is skipped and the run
// continues. GHL failures carry the same providerError shape as
// vapi failures, so the rule reads identically on both channels.
// Deliberately NOT systemic: the prospect-specific refusals
// (NO_GHL_CONTACT_ID, NO_PHONE, PROSPECT_EXCLUDED), which keep
// their record-and-continue semantics and their own guards.
function isSystemicDispatchFailure(channelId, result) {
  if (isProviderDailyLimitRefusal(channelId, result)) return true;
  const status = result && result.providerError && result.providerError.status != null
    ? result.providerError.status : null;
  return status === 401 || status === 403 || status === 429;
}

// Per-prospect dispatch-attempt failures — the provider (or the
// transport) refused a call for THIS prospect. These count toward the
// consecutive-failure exhaustion below; pre-dispatch refusals
// (NO_GHL_CONTACT_ID, NO_PHONE, PROSPECT_EXCLUDED) do not — they say
// nothing about the channel's health and keep their own guards.
const DISPATCH_ATTEMPT_FAILURE_ERRORS = new Set(['VAPI_DISPATCH_FAILED', 'GHL_DISPATCH_FAILED', 'CHANNEL_TRANSPORT_ERROR', 'CHANNEL_NOT_CONFIGURED']);
function isDispatchAttemptFailure(result) {
  return !!result && DISPATCH_ATTEMPT_FAILURE_ERRORS.has(result.error);
}
// Three dispatch-attempt failures in a row on one channel exhaust it
// for the rest of the run — a silently dead channel's shape. A
// success on the channel resets the count.
const MAX_CONSECUTIVE_PER_PROSPECT_FAILURES = 3;

function prospectScore(prospect) {
  if (prospect.qualification && typeof prospect.qualification.score === 'number') return prospect.qualification.score;
  return typeof prospect.fit === 'number' ? prospect.fit : 0;
}

function prospectReviewCount(prospect) {
  return prospect.reviews && typeof prospect.reviews.count === 'number' ? prospect.reviews.count : 0;
}

function callDay0AlreadyLogged(state, prospect, stepKey) {
  const o = ensureOutreachState(state);
  if (o.log.some((e) => e.prospectId === prospect.id && e.stepKey === stepKey)) return true;
  return !!(prospect.outreach && prospect.outreach.steps && prospect.outreach.steps[stepKey]);
}

async function dispatchCalls(state, options = {}, advanceFn) {
  const o = ensureOutreachState(state);
  const step = DEFAULT_SEQUENCE.find((s) => s.key === 'call-day0');
  const now = options.now == null ? new Date() : (options.now instanceof Date ? options.now : new Date(options.now));
  const date = options.date || easternDateString(now);

  const template = findTemplate(state, step.templateId);
  if (!template) {
    return { error: 'TEMPLATE_MISSING', status: 400, message: `Template '${step.templateId}' (the ${step.key} step) is not in the template store. Nothing was dispatched.` };
  }
  if (template.status !== 'APPROVED') {
    return { error: 'TEMPLATE_NOT_APPROVED', status: 400, message: `Template '${step.templateId}' is ${template.status} — the draft gate: nothing goes out on an unapproved script. Nothing was dispatched.` };
  }

  // Default limit: the day's remaining combined channel capacity. When
  // the run stops at the effective limit, the reason names the constraint
  // that actually bound it: the caller's limit (LIMIT_REACHED) or the
  // day's capacity (CHANNEL_CAPS_SPENT).
  let remainingCapacity = 0;
  for (const channelId of ['vapi', 'ghlVoice']) {
    const cap = channelDailyCap(channelId, date);
    if (cap != null) remainingCapacity += Math.max(0, cap - channelDispatchesOn(state, channelId, date));
  }
  const requestedLimit = (typeof options.limit === 'number' && Number.isFinite(options.limit) && options.limit > 0)
    ? Math.floor(options.limit) : null;
  const limit = requestedLimit != null ? Math.min(requestedLimit, remainingCapacity) : remainingCapacity;
  const limitStopReason = () => (requestedLimit != null && requestedLimit <= remainingCapacity ? 'LIMIT_REACHED' : 'CHANNEL_CAPS_SPENT');

  const eligible = state.prospects
    .filter((prospect) =>
      (prospect.stage === 'qualifier' || prospect.stage === 'outreach') &&
      !isExcluded(prospect) &&
      !!phoneE164(prospect) &&
      !callDay0AlreadyLogged(state, prospect, step.key))
    .sort((a, b) =>
      (prospectScore(b) - prospectScore(a)) ||
      (prospectReviewCount(b) - prospectReviewCount(a)) ||
      String(a.company || '').localeCompare(String(b.company || '')));

  const result = { date, limit, attempted: 0, dispatched: [], refused: [], exhaustedChannels: [], stoppedReason: null, linkageSync: { ran: false, matched: 0, unmatched: 0 } };
  if (!eligible.length) { result.stoppedReason = 'NO_ELIGIBLE_PROSPECTS'; return result; }
  if (limit <= 0) { result.stoppedReason = 'CHANNEL_CAPS_SPENT'; return result; }

  // LINKAGE AUTO-HEAL — before any dialing: if any otherwise-eligible
  // prospect lacks a GHL contact id, run the contact sync ONCE (it
  // stamps by phone match and writes nothing else). The outcome rides
  // on the result either way; a sync error is surfaced here, in the
  // open, instead of resurfacing as a boardful of NO_GHL_CONTACT_ID
  // refusals. The run still proceeds — the vapi lane needs no contact
  // id — and the board-chew guard below bounds whatever refusals
  // remain.
  if (eligible.some((prospect) => !ghlContactIdFor(prospect))) {
    const sync = await syncGhlContactIds(state);
    result.linkageSync = sync.error
      ? { ran: true, error: sync.error, message: sync.message }
      : { ran: true, matched: sync.matched, unmatched: sync.unmatched };
  }

  // Board-chew guard counters (see the BOARD-CHEW GUARD note above).
  let linkageRefusals = 0;
  const refusalClassCounts = new Map();

  // Run-scoped channel exhaustion (see the PROVIDER-LIMIT EXHAUSTION note
  // above): a channel in this set is skipped by pickRunChannel for the
  // rest of the run, as if its cap were spent. State is never written —
  // the next run retries the channel.
  const exhausted = new Set();
  // True once any channel has been exhausted by a SYSTEMIC failure (as
  // opposed to a cap or the provider daily-limit): a no-channel stop
  // after that is a dispatch failure, not a cap stop.
  let sawHardFailure = false;
  // Consecutive per-prospect dispatch-attempt failures per channel
  // (see SYSTEMIC-FAILURE EXHAUSTION above): three in a row exhaust
  // the channel; a success on the channel resets its count.
  const consecutiveFailures = { vapi: 0, ghlVoice: 0 };
  const noChannelReason = () => (sawHardFailure ? 'CHANNEL_DISPATCH_FAILED' : 'CHANNEL_CAPS_SPENT');
  const pickRunChannel = () => {
    const first = nextCallChannel(state, date, now);
    if (first === null || !exhausted.has(first)) return first;
    const other = first === 'vapi' ? 'ghlVoice' : 'vapi';
    if (exhausted.has(other)) return null;
    const cap = channelDailyCap(other, date);
    return cap != null && channelDispatchesOn(state, other, date) < cap ? other : null;
  };

  for (const prospect of eligible) {
    let channel = pickRunChannel();
    if (channel === null) { result.stoppedReason = noChannelReason(); break; }
    if (result.dispatched.length >= limit) { result.stoppedReason = limitStopReason(); break; }
    let stopRun = false;
    // One prospect, possibly two attempts: a SYSTEMIC failure means
    // the call never started (no log entry, no counter increment),
    // so the SAME prospect is re-routed to the next channel inside
    // this loop — not skipped, and never double-dialed. A
    // per-prospect failure skips only that prospect (recorded in
    // refused + dispatchErrors) and the run moves on.
    while (true) {
      result.attempted += 1;
      const r = await dispatchCall(state, prospect, template, { channel, date, now, stepKey: step.key, stepDay: step.day });
      if (r.error) {
        if (isSystemicDispatchFailure(channel, r)) {
          // The CHANNEL is broken, not the prospect: exhaust it for
          // the rest of the run and re-route this same prospect (the
          // call never started — no log entry, no counter) to the
          // next channel, exactly like the daily-limit path used to.
          exhausted.add(channel);
          sawHardFailure = true;
          result.exhaustedChannels.push({ channel, prospectId: prospect.id, error: r.error, ...(r.providerError ? { providerError: r.providerError } : {}) });
          channel = pickRunChannel();
          if (channel === null) { result.stoppedReason = 'CHANNEL_DISPATCH_FAILED'; stopRun = true; break; }
          continue; // re-route this prospect on the next channel
        }
        result.refused.push({ prospectId: prospect.id, company: prospect.company, channel, error: r.error, ...(r.providerError ? { providerError: r.providerError } : {}) });
        if (DISPATCH_STOP_ERRORS.has(r.error)) { result.stoppedReason = r.error; stopRun = true; break; }
        // BOARD-CHEW GUARD — a systemic refusal class stops the run
        // instead of iterating the whole board (see the note above).
        if (r.error === 'NO_GHL_CONTACT_ID') {
          linkageRefusals += 1;
          if (linkageRefusals > MAX_LINKAGE_REFUSALS_PER_RUN) { result.stoppedReason = 'GHL_LINKAGE_MISSING'; stopRun = true; break; }
        } else {
          const classCount = (refusalClassCounts.get(r.error) || 0) + 1;
          refusalClassCounts.set(r.error, classCount);
          if (classCount > MAX_SAME_REFUSAL_CLASS_PER_RUN) {
            result.stoppedReason = 'SYSTEMIC_REFUSAL_STOP';
            result.systemicRefusal = { error: r.error, count: classCount };
            stopRun = true;
            break;
          }
        }
        // CONSECUTIVE-FAILURE EXHAUSTION — three dispatch-attempt
        // failures in a row on this channel exhaust it for the rest
        // of the run (a silently dead channel's shape). The prospect
        // is still only skipped, never re-routed; the run continues
        // on the other channel, and stops with CHANNEL_DISPATCH_FAILED
        // only when no channel is left (see pickRunChannel above).
        if (isDispatchAttemptFailure(r)) {
          consecutiveFailures[channel] = (consecutiveFailures[channel] || 0) + 1;
          if (consecutiveFailures[channel] >= MAX_CONSECUTIVE_PER_PROSPECT_FAILURES) {
            exhausted.add(channel);
            sawHardFailure = true;
            result.exhaustedChannels.push({ channel, prospectId: prospect.id, error: r.error, ...(r.providerError ? { providerError: r.providerError } : {}) });
          }
        }
        break; // per-prospect refusal — recorded above; the run moves on
      }
      // A dispatch on this channel succeeded — its consecutive
      // per-prospect failure count resets.
      consecutiveFailures[channel] = 0;
      // dispatchCall already wrote the global DISPATCHED log entry and the
      // channel counter. Stamp the per-prospect record (engine parity).
      if (prospect.stage === 'qualifier' && typeof advanceFn === 'function') {
        advanceFn(prospect, `Live Day-0 call dispatched by Outreach Agent via ${channel} (provider call id ${r.providerCallId || 'n/a'}). Handoff: Qualifier -> Outreach.`);
      }
      if (!prospect.outreach) prospect.outreach = { startedAt: new Date().toISOString(), status: 'IN_SEQUENCE' };
      if (!prospect.outreach.steps) prospect.outreach.steps = {};
      prospect.outreach.steps[step.key] = { logId: r.logId, status: 'DISPATCHED' };
      if (!Array.isArray(prospect.log)) prospect.log = [];
      prospect.log.push({ at: new Date().toISOString(), agent: 'outreach', note: `Outreach step ${step.key} (call, day ${step.day}) — DISPATCHED via ${channel} (provider call id ${r.providerCallId || 'n/a'}) [LIVE].` });
      result.dispatched.push({ prospectId: prospect.id, company: prospect.company, channel, providerCallId: r.providerCallId, logId: r.logId });
      break;
    }
    if (stopRun) break;
  }
  if (!result.stoppedReason) {
    result.stoppedReason = result.dispatched.length >= limit ? limitStopReason() : 'ELIGIBLE_EXHAUSTED';
  }
  return result;
}

// ---------------------------------------------------------------------------
// OUTCOME WEBHOOKS — POST /api/outreach/webhooks/vapi and .../ghl (wired in
// server.js). A provider reports a finished call; the outcome is recorded
// onto the prospect's outreach state and the sequence reacts EXACTLY per
// the rules Stations 3/7 already encode:
//   - answered (a live conversation): outreach STOPS for this prospect —
//     prospect.outreach.stopped is stamped and the engine's exclusion check
//     (isExcluded) never touches them again. The human/demo path owns the
//     record from here, exactly as a recorded reply stops Station 3.
//   - answered + hardNo:true (or disposition 'hard-no'): a HARD NO — the
//     permanent opt-out (markOptOut), the same stamp the scripts demand.
//   - no-answer / busy / voicemail / failed: the outcome is recorded and
//     the cadence ADVANCES — the step is already in the global log (the
//     dedupe marker), so the engine proceeds to the next sequence step on
//     its day; nothing is stopped and nothing is re-sent.
// IDEMPOTENT on call id: every processed call id is kept in
// state.outreach.webhookEvents; a repeat delivery returns the original
// record with duplicate:true and changes nothing.
// Match keys, in order: prospectId, ghlContactId (contact match), phone.
// AUTH lives in server.js: when OUTREACH_WEBHOOK_SECRET is set, requests
// without a matching x-outreach-webhook-secret header are rejected before
// this function runs; when it is unset the endpoints accept unauthenticated
// posts (documented in BUILD-REPORT — set the secret before any live use).
//
// GHL REALITIES (the published "Crew Outreach — Voice AI Call" workflow):
// its webhook sends ONLY ghlContactId, phone, status (GHL's
// {{phoneCall.callStatus}}) and durationSec ({{voice_ai.duration}}). The
// builder exposes NO call/conversation id, so GHL payloads NEVER carry a
// callId — recordCallOutcome synthesizes a stable idempotency key for
// that channel instead (see synthesizeGhlCallId). GHL's duration unit is
// unstated and may render as seconds or an "M:SS" clock string (see
// parseDurationSec), and its statuses are GHL phone-call vocabulary, not
// our enum (see normalizeGhlCallStatus). For PLATFORM-SHAPED posts Vapi
// behavior is unchanged: a real callId is required and the status must
// already be our enum.
//
// VAPI REALITIES (found 2026-12-07, end-to-end re-verification): Vapi's
// REAL end-of-call report is NOT platform-shaped. The assistant's server
// URL receives { message: { type: 'end-of-call-report', endedReason,
// call: { id, customer: { number } }, durationSeconds, summary,
// transcript, ... } } — no top-level status, no top-level callId — so
// every real report was refused INVALID_CALL_STATUS / CALL_ID_REQUIRED
// and Sarah's outcomes never landed (the tests only ever posted
// platform-shaped payloads, which is why this passed green).
// recordCallOutcome now translates that ONE shape into the platform
// shape before normalization (see translateVapiEndOfCallReport). Every
// other typed Vapi server message is acknowledged and ignored before
// outcome processing (see vapiNonOutcomeMessageType); typed-less and
// platform-shaped posts flow through the strict path exactly as before.
// ---------------------------------------------------------------------------

const WEBHOOK_CALL_STATUSES = ['answered', 'no-answer', 'busy', 'voicemail', 'failed'];

// Duration arrives in provider shapes: a number of seconds, a numeric
// string, an "M:SS" (or "H:MM:SS") clock string, or a "31s"-style
// suffixed string. Parse to a NUMBER of seconds; anything unparseable
// becomes null — never a throw, never a NaN on the record.
function parseDurationSec(input = {}) {
  const v = input.durationSec != null ? input.durationSec : input.duration;
  if (v == null) return null;
  if (typeof v === 'number') return Number.isFinite(v) && v >= 0 ? v : null;
  const s = String(v).trim();
  if (!s) return null;
  if (/^\d+(?:\.\d+)?$/.test(s)) return Number(s);
  if (/^\d+(?::[0-5]?\d){1,2}$/.test(s)) {
    return s.split(':').reduce((acc, part) => acc * 60 + Number(part), 0);
  }
  const suffixed = s.match(/^(\d+(?:\.\d+)?)\s*s(?:ec(?:ond)?s?)?\.?$/i);
  if (suffixed) return Number(suffixed[1]);
  return null;
}

// GHL reports PHONE-CALL statuses ({{phoneCall.callStatus}}), not our
// enum. Normalize the provider vocabulary onto WEBHOOK_CALL_STATUSES.
// Unknown strings degrade to 'failed' and the raw provider string is
// preserved on the record (rawStatus) so nothing is silently rewritten.
// An ambiguous status with a positive duration (a call that lasted)
// means a real conversation happened -> 'answered'.
function normalizeGhlCallStatus(rawStatus, durationSec) {
  const raw = rawStatus == null ? '' : String(rawStatus);
  const s = raw.toLowerCase().trim().replace(/[\s_]+/g, '-');
  let status = null;
  if (['answered', 'completed', 'complete', 'connected', 'ended', 'success', 'successful'].includes(s)) status = 'answered';
  else if (['no-answer', 'noanswer', 'unanswered', 'not-answered', 'no-response', 'missed'].includes(s)) status = 'no-answer';
  else if (s === 'busy') status = 'busy';
  else if (['voicemail', 'voice-mail'].includes(s)) status = 'voicemail';
  else if (['failed', 'error', 'canceled', 'cancelled', 'failure', 'undelivered'].includes(s)) status = 'failed';
  if (!status) status = (typeof durationSec === 'number' && durationSec > 0) ? 'answered' : 'failed';
  return { status, rawStatus: raw };
}

// The prospect's CURRENT sequence step, for synthesized-key purposes:
// the latest call step the engine has logged for them (call-day0,
// call-day7), else the last call step stamped in their own step map,
// else a stable 'no-step' bucket. Recording an outcome never changes
// this value, so a re-delivered webhook for the same call recomputes
// the SAME key, while the next call — logged under its own later step —
// keys differently and is not swallowed as a duplicate.
function currentCallStepKey(state, prospect) {
  const o = ensureOutreachState(state);
  const logged = [...o.log].reverse().find((e) => e.prospectId === prospect.id && e.channel === 'call' && e.stepKey);
  if (logged) return logged.stepKey;
  if (prospect.outreach && prospect.outreach.steps) {
    const done = DEFAULT_SEQUENCE.filter((s) => s.channel === 'call' && prospect.outreach.steps[s.key]);
    if (done.length) return done[done.length - 1].key;
  }
  return 'no-step';
}

// GHL sends no call id — synthesize a stable idempotency key from the
// fields it does send: contact + NORMALIZED status + NORMALIZED
// duration + the prospect's current sequence step. A re-delivery of the
// same call's webhook recomputes the identical key and dedupes; a
// genuine second call lands at a later step and records fresh.
function synthesizeGhlCallId(state, prospect, input, status, durationSec) {
  const contactKey = String(input.ghlContactId || ghlContactIdFor(prospect) || '')
    || String(input.phone || '').replace(/\D/g, '')
    || prospect.id;
  const durKey = typeof durationSec === 'number' ? String(durationSec) : 'nodur';
  return `ghl:${contactKey}:${status}:${durKey}:${currentCallStepKey(state, prospect)}`;
}

function findProspectForWebhook(state, input) {
  if (input.prospectId) {
    const p = state.prospects.find((x) => x.id === String(input.prospectId));
    if (p) return p;
  }
  if (input.ghlContactId) {
    const p = state.prospects.find((x) => ghlContactIdFor(x) === String(input.ghlContactId));
    if (p) return p;
  }
  if (input.phone) {
    const digits = String(input.phone).replace(/\D/g, '');
    const p = state.prospects.find((x) => {
      const d = String(x.phoneDigits || String(x.phone || '').replace(/\D/g, '')).replace(/\D/g, '');
      return d && (d === digits || d === digits.replace(/^1/, '') || digits === d.replace(/^1/, ''));
    });
    if (p) return p;
  }
  return null;
}

// ---------------------------------------------------------------------------
// WEBHOOK SHAPE TOLERANCE + ATTEMPT LEDGER (2026-12-07 hardening).
// The first live GHL run (2026-12-07) lost EVERY outcome: the workflow's
// webhook posts reached the platform without a top-level `status` field
// the handler demanded, each was refused INVALID_CALL_STATUS, and
// nothing anywhere recorded the refusals — webhookEvents stayed 0 and
// the day looked like "no outcomes" instead of "outcomes rejected".
// Two fixes:
//   1. normalizeWebhookInput accepts the status (and the match/duration
//      fields) from every shape GHL is known to send: body.status,
//      body.callStatus, body.phoneCall.callStatus (nested), or any of
//      those carried inside a custom-data object (customData /
//      custom_data / data). Top-level fields always win; a container is
//      only consulted for fields the top level does not carry.
//   2. recordCallOutcome (the wrapper below) records EVERY attempt —
//      accepted or rejected — in state.outreach.webhookAttempts
//      (bounded to the last WEBHOOK_ATTEMPTS_KEPT), and getStatus
//      exposes the accepted/rejected counts. A rejected webhook is
//      never invisible again. (The server's 401 auth rejection still
//      happens before any state is read or written, by design.)
//   3. Voice AI follow-up (same day): the Voice AI step exposes no
//      call-status variable at all — only duration / summary /
//      transcripts — so even a perfectly shaped post can arrive
//      status-less. normalizeWebhookInput also accepts the Voice AI
//      `summary` from the same shapes, and processCallOutcome derives
//      a missing GHL status from the evidence the step does expose
//      (see VOICE AI STATUS DERIVATION in processCallOutcome).
// ---------------------------------------------------------------------------

const WEBHOOK_ATTEMPTS_KEPT = 100;
const WEBHOOK_ATTEMPT_BODY_MAX = 500;
const WEBHOOK_SUMMARY_MAX = 1000;

// The containers a field may hide in, in consultation order: the body
// itself, then GHL's custom-data wrappings.
function webhookContainers(input) {
  const boxes = [];
  if (input && typeof input === 'object') {
    boxes.push(input);
    for (const key of ['customData', 'custom_data', 'data']) {
      const v = input[key];
      if (v && typeof v === 'object' && !Array.isArray(v)) boxes.push(v);
    }
  }
  return boxes;
}

function firstWebhookValue(input, getter) {
  for (const box of webhookContainers(input)) {
    const v = getter(box);
    if (v != null && String(v).trim() !== '') return v;
  }
  return undefined;
}

// Returns a shallow copy of the posted body with any MISSING field
// filled from the nested shapes. Fields the top level already carries
// are never overwritten, so a well-formed post (either provider's
// documented shape) is processed exactly as before.
function normalizeWebhookInput(input) {
  const src = input && typeof input === 'object' ? input : {};
  const out = { ...src };
  const fill = (key, getter) => {
    if (out[key] == null || String(out[key]).trim() === '') {
      const v = firstWebhookValue(src, getter);
      if (v !== undefined) out[key] = v;
    }
  };
  fill('status', (b) => (b.status != null ? b.status
    : b.callStatus != null ? b.callStatus
    : b.phoneCall ? (b.phoneCall.callStatus != null ? b.phoneCall.callStatus : b.phoneCall.status)
    : undefined));
  fill('ghlContactId', (b) => (b.ghlContactId != null ? b.ghlContactId : b.contactId != null ? b.contactId : b.contact_id));
  fill('phone', (b) => b.phone);
  fill('prospectId', (b) => (b.prospectId != null ? b.prospectId : b.prospect_id));
  fill('callId', (b) => (b.callId != null ? b.callId : b.call_id != null ? b.call_id : b.id));
  fill('durationSec', (b) => (b.durationSec != null ? b.durationSec : b.duration));
  fill('summary', (b) => b.summary);
  // The Voice AI summary is free text: normalize it like the outcome
  // record will store it (trimmed, length-capped), and drop it entirely
  // when nothing but whitespace arrived — an empty summary must never
  // count as evidence a call happened (see the derivation below).
  if (out.summary != null) {
    const s = cleanWebhookSummary(out.summary);
    if (s) out.summary = s; else delete out.summary;
  }
  return out;
}

// A posted summary, cleaned for the record: stringified, trimmed, and
// capped at WEBHOOK_SUMMARY_MAX. Missing / whitespace-only -> ''.
function cleanWebhookSummary(v) {
  if (v == null) return '';
  return String(v).trim().slice(0, WEBHOOK_SUMMARY_MAX);
}

function recordWebhookAttempt(state, source, rawInput, result) {
  const o = ensureOutreachState(state);
  let body = '';
  try { body = JSON.stringify(rawInput == null ? null : rawInput) || ''; } catch { body = String(rawInput); }
  if (body.length > WEBHOOK_ATTEMPT_BODY_MAX) body = `${body.slice(0, WEBHOOK_ATTEMPT_BODY_MAX)}…`;
  o.webhookAttempts.push({
    at: new Date().toISOString(),
    source,
    accepted: !result.error,
    reason: result.error || (result.duplicate ? 'DUPLICATE' : null),
    body,
  });
  if (o.webhookAttempts.length > WEBHOOK_ATTEMPTS_KEPT) {
    o.webhookAttempts.splice(0, o.webhookAttempts.length - WEBHOOK_ATTEMPTS_KEPT);
  }
}

// ---------------------------------------------------------------------------
// VAPI END-OF-CALL-REPORT TRANSLATION (2026-12-07). Vapi's real outcome
// post wraps everything in a `message` object — type 'end-of-call-report',
// the outcome carried as an `endedReason` string, the call id and the
// customer number nested under message.call, the duration as
// durationSeconds (or durationMs). Translate that shape — and ONLY that
// shape — into the platform shape the strict path below already speaks:
//   callId      <- message.call.id
//   phone       <- message.call.customer.number (when present)
//   durationSec <- message.durationSeconds (else durationMs / 1000)
//   summary     <- message.summary (cleaned/stored by the normal path)
//   status      <- mapVapiEndedReason(message.endedReason)
//   rawStatus   <- the raw endedReason, preserved on the record exactly
//                  as the GHL branch preserves its raw status string.
// A report with no message.call.id translates to a payload with NO
// callId, so the strict path still refuses it CALL_ID_REQUIRED. Other
// typed Vapi server messages (speech-update, status-update, ...) are
// NOT outcome reports: recordCallOutcome acknowledges and ignores them
// before outcome processing, without adding them to the attempt ledger.
// ---------------------------------------------------------------------------

// Returns the type of a typed Vapi server message that is not an
// end-of-call report, or null when the post does not carry such a type.
// A body with no `message` object, a message with no type, and the
// end-of-call report itself all return null and keep the strict path.
function vapiNonOutcomeMessageType(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const msg = input.message;
  if (!msg || typeof msg !== 'object' || Array.isArray(msg)) return null;
  if (!Object.prototype.hasOwnProperty.call(msg, 'type') || msg.type == null) return null;
  if (msg.type === 'end-of-call-report') return null;
  return msg.type;
}

// Vapi endedReason vocabulary -> WEBHOOK_CALL_STATUSES. A call the
// customer or the assistant ended was a live conversation ('answered');
// timeouts and unanswered rings are 'no-answer'; anything else —
// pipeline/provider errors, unknown values, a missing endedReason —
// degrades to 'failed' with the raw string preserved as rawStatus.
function mapVapiEndedReason(endedReason) {
  const s = endedReason == null ? '' : String(endedReason).trim().toLowerCase();
  if (s === 'customer-ended-call' || s === 'assistant-ended-call') return 'answered';
  if (s === 'silence-timed-out' || s === 'customer-did-not-answer') return 'no-answer';
  if (s === 'customer-busy') return 'busy';
  if (s === 'voicemail') return 'voicemail';
  return 'failed';
}

// Returns the platform-shaped translation of a Vapi end-of-call-report
// post, or null when the post is not that shape (platform-shaped posts
// and other message types pass through untouched).
function translateVapiEndOfCallReport(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const msg = input.message;
  if (!msg || typeof msg !== 'object' || Array.isArray(msg)) return null;
  if (msg.type !== 'end-of-call-report') return null;
  const out = {};
  const call = msg.call && typeof msg.call === 'object' && !Array.isArray(msg.call) ? msg.call : {};
  if (call.id != null && String(call.id).trim() !== '') out.callId = call.id;
  const customer = call.customer && typeof call.customer === 'object' && !Array.isArray(call.customer) ? call.customer : {};
  if (customer.number != null && String(customer.number).trim() !== '') out.phone = customer.number;
  if (msg.durationSeconds != null) out.durationSec = msg.durationSeconds;
  else if (msg.durationMs != null) {
    const ms = Number(msg.durationMs);
    if (Number.isFinite(ms)) out.durationSec = ms / 1000;
  }
  if (msg.summary != null) out.summary = msg.summary;
  out.status = mapVapiEndedReason(msg.endedReason);
  if (msg.endedReason != null && String(msg.endedReason).trim() !== '') out.rawStatus = String(msg.endedReason);
  return out;
}

// The public entry point (server route + tests): acknowledge and ignore
// a typed Vapi non-outcome server message without touching the outcome
// state or attempt ledger; translate a real Vapi end-of-call-report
// into the platform shape when one arrives; otherwise normalize the
// posted shape, process it, and ledger the attempt — with the RAW
// posted body — whatever the outcome.
function recordCallOutcome(state, source, input = {}) {
  if (source === 'vapi') {
    const ignoredType = vapiNonOutcomeMessageType(input);
    if (ignoredType !== null) return { ignored: true, type: ignoredType };
  }
  const translated = source === 'vapi' ? translateVapiEndOfCallReport(input) : null;
  const result = processCallOutcome(state, source, normalizeWebhookInput(translated || input));
  recordWebhookAttempt(state, source, input, result);
  return result;
}

function processCallOutcome(state, source, input = {}) {
  const o = ensureOutreachState(state);
  const isGhl = source === 'ghl';
  const durationSec = parseDurationSec(input);
  const summary = cleanWebhookSummary(input.summary);

  // Status: Vapi posts our enum and stays strict. GHL posts its own
  // phone-call vocabulary — normalize it (unknown -> failed, with the
  // raw provider string preserved on the record as rawStatus).
  let status;
  let rawStatus = null;
  if (isGhl) {
    let raw = input.status;
    if (raw == null || String(raw).trim() === '') {
      // VOICE AI STATUS DERIVATION (2026-12-07): GHL's Voice AI step
      // exposes NO call-status variable — its only outputs are
      // {{voice_ai.duration}} / {{voice_ai.summary}} / transcripts —
      // so the workflow's {{phoneCall.callStatus}} renders EMPTY for
      // Voice AI calls and every outcome post was refused. When the
      // status arrives empty but the post still proves a call happened
      // — a positive duration, or a non-empty Voice AI summary — the
      // call is treated as 'completed' and flows through the normal
      // status map (rawStatus keeps 'completed' on the record). A post
      // with neither still refuses INVALID_CALL_STATUS, exactly as
      // before. GHL only: the Vapi branch below is untouched.
      // NOTE (2026-12-08): the Dec 8 workflow runs proved the
      // webhook step fires at call INITIATION ("Voice AI outbound
      // call initiated"), 1–2s after the Voice AI step — before any
      // outcome exists. Those premature posts carry no evidence
      // because there is none yet, and must NOT be recorded as
      // failed calls. Outcomes come from the GHL outcome poller
      // (ghl-outcomes), which reads GHL's own call records after
      // the calls have run.
      if ((typeof durationSec === 'number' && durationSec > 0) || summary !== '') {
        raw = 'completed';
      } else {
        return { error: 'INVALID_CALL_STATUS', status: 400, message: 'status is required — GHL webhooks carry {{phoneCall.callStatus}}.' };
      }
    }
    ({ status, rawStatus } = normalizeGhlCallStatus(raw, durationSec));
  } else {
    status = String(input.status || '').toLowerCase();
    if (!WEBHOOK_CALL_STATUSES.includes(status)) {
      return { error: 'INVALID_CALL_STATUS', status: 400, message: `status must be one of: ${WEBHOOK_CALL_STATUSES.join(', ')}.` };
    }
    // A translated Vapi end-of-call-report carries the provider's raw
    // endedReason in as rawStatus — preserved on the record below,
    // exactly as the GHL branch preserves its raw status. A
    // platform-shaped post carries no rawStatus, so rawStatus stays
    // null and nothing extra lands on its record.
    if (input.rawStatus != null && String(input.rawStatus).trim() !== '') rawStatus = String(input.rawStatus);
  }

  let callId = input.callId || input.call_id || input.id || null;
  let prospect = null;
  if (callId) {
    const existing = o.webhookEvents.find((e) => e.callId === String(callId));
    if (existing) return { duplicate: true, event: existing };
  } else {
    // Vapi must carry its real call id. GHL never sends one — match the
    // prospect first, then synthesize the idempotency key from the
    // normalized outcome + the prospect's current sequence step.
    if (!isGhl) return { error: 'CALL_ID_REQUIRED', status: 400, message: 'Webhook payload must carry the provider call id (callId) — outcomes are idempotent on it.' };
    prospect = findProspectForWebhook(state, input);
    if (!prospect) return { error: 'PROSPECT_NOT_FOUND', status: 404, message: 'No prospect matches the webhook match keys (prospectId / ghlContactId / phone).' };
    callId = synthesizeGhlCallId(state, prospect, input, status, durationSec);
    const existing = o.webhookEvents.find((e) => e.callId === callId);
    if (existing) return { duplicate: true, event: existing };
  }
  if (!prospect) {
    prospect = findProspectForWebhook(state, input);
    if (!prospect) return { error: 'PROSPECT_NOT_FOUND', status: 404, message: 'No prospect matches the webhook match keys (prospectId / ghlContactId / phone).' };
  }

  const at = input.at || new Date().toISOString();
  const hardNo = input.hardNo === true || String(input.disposition || '').toLowerCase() === 'hard-no';
  const event = {
    callId: String(callId), source, prospectId: prospect.id, company: prospect.company,
    status, durationSec, hardNo, at, receivedAt: new Date().toISOString(),
  };
  if (rawStatus !== null) event.rawStatus = rawStatus;
  if (summary) event.summary = summary;
  o.webhookEvents.push(event);

  if (!prospect.outreach || typeof prospect.outreach !== 'object') prospect.outreach = { startedAt: at, status: 'IN_SEQUENCE' };
  if (!Array.isArray(prospect.outreach.callOutcomes)) prospect.outreach.callOutcomes = [];
  const outcomeEntry = { callId: event.callId, source, status, durationSec, hardNo, at };
  if (rawStatus !== null) outcomeEntry.rawStatus = rawStatus;
  if (summary) outcomeEntry.summary = summary;
  prospect.outreach.callOutcomes.push(outcomeEntry);
  prospect.outreach.lastCallOutcome = { callId: event.callId, status, durationSec, at };

  // Stamp the outcome onto the matching global-log entry when there is one
  // (by provider call id, else by logId, else the prospect's latest call).
  const logEntry = o.log.find((e) => e.providerCallId && e.providerCallId === event.callId)
    || (input.logId ? o.log.find((e) => e.id === input.logId) : null)
    || [...o.log].reverse().find((e) => e.prospectId === prospect.id && e.channel === 'call');
  if (logEntry) { logEntry.callOutcome = { status, durationSec, source, at }; logEntry.providerCallId = logEntry.providerCallId || event.callId; }

  if (!Array.isArray(prospect.log)) prospect.log = [];
  if (hardNo) {
    markOptOut(state, prospect, 'HARD_NO');
    prospect.log.push({ at, agent: 'outreach', note: `Call outcome via ${source} webhook (call ${event.callId}): ${status}${durationSec !== null ? `, ${durationSec}s` : ''} + HARD NO — permanent opt-out stamped; outreach stops forever.` });
    event.effect = 'HARD_NO_OPT_OUT';
  } else if (status === 'answered') {
    prospect.outreach.stopped = true;
    prospect.outreach.stoppedAt = at;
    prospect.outreach.stopReason = 'LIVE_CONVERSATION';
    prospect.outreach.status = 'STOPPED_CONVERSATION';
    prospect.log.push({ at, agent: 'outreach', note: `Call outcome via ${source} webhook (call ${event.callId}): ANSWERED${durationSec !== null ? `, ${durationSec}s` : ''} — a live conversation. Outreach STOPS for this prospect; the record moves to the human/demo path.` });
    event.effect = 'STOPPED_LIVE_CONVERSATION';
  } else {
    prospect.log.push({ at, agent: 'outreach', note: `Call outcome via ${source} webhook (call ${event.callId}): ${status.toUpperCase()}${durationSec !== null ? `, ${durationSec}s` : ''} — no conversation; the sequence cadence advances to its next step.` });
    event.effect = 'CADENCE_ADVANCES';
  }
  return { event, prospect };
}

// ---------------------------------------------------------------------------
// Global log helpers — the log is the dedupe source of truth (James's
// send-log dedupe rule: one touch per prospect per step, enforced by the
// log check, never by memory).
// ---------------------------------------------------------------------------

function logKey(prospectId, stepKey) { return `${prospectId}|${stepKey}`; }

function callsRecordedOn(state, dateStr) {
  const o = ensureOutreachState(state);
  return o.log.filter((e) => e.channel === 'call' && e.status === 'DRY_RUN_RECORDED' && e.date === dateStr).length;
}

function appendLog(state, entry) {
  const o = ensureOutreachState(state);
  o.seq += 1;
  const full = { id: `out-${o.seq}`, at: new Date().toISOString(), ...entry };
  o.log.push(full);
  return full;
}

// Hard no / opt-out: permanent exclusion. Stamped on the record AND written
// to both logs, so no later run, station, or re-import pass can miss it.
function markOptOut(state, prospect, reason) {
  prospect.optOut = true;
  prospect.optOutAt = new Date().toISOString();
  prospect.optOutReason = reason || 'HARD_NO';
  if (!Array.isArray(prospect.log)) prospect.log = [];
  prospect.log.push({ at: prospect.optOutAt, agent: 'outreach', note: `OPT-OUT recorded (${prospect.optOutReason}) — permanently excluded from outreach.` });
  appendLog(state, {
    date: prospect.optOutAt.slice(0, 10),
    prospectId: prospect.id,
    company: prospect.company,
    stepKey: 'optout',
    channel: 'none',
    templateId: null,
    status: 'OPT_OUT',
    reason: prospect.optOutReason,
    payload: null,
  });
  return prospect;
}

function isExcluded(prospect) {
  return !!(prospect.optOut || prospect.doNotContact || (prospect.outreach && (prospect.outreach.replied || prospect.outreach.stopped)));
}

// ---------------------------------------------------------------------------
// SEQUENCE ENGINE — dry-run.
// Processes every eligible prospect (stage 'qualifier' not yet started, or
// stage 'outreach' with a sequence in progress), in pipeline order:
//   1. Retries QUEUED_CAP call steps from earlier runs first (cap permitting).
//   2. For each prospect, walks the sequence in order and processes every
//      step with step.day <= throughDay that is not already in the log.
// Per step, in order:
//   - template missing or not APPROVED -> BLOCKED (counted in the result,
//     NOT written to the log — so approving the template later unblocks it).
//   - channel target missing (no phone / no email) -> SKIPPED entry logged
//     with the reason (also serves as the dedupe marker for that step).
//   - call step and today's recorded calls >= DAILY_CALL_CAP -> QUEUED_CAP
//     entry logged, dated today, and that prospect's sequence HALTS for
//     this run (later steps depend on the call happening first).
//   - otherwise -> payload built by the channel adapter and recorded as
//     DRY_RUN_RECORDED with the full payload.
// A prospect's first processed step advances it exactly one stage
// ('qualifier' -> 'outreach') via the caller's advanceFn.
// ---------------------------------------------------------------------------

function runOutreach(state, options = {}, advanceFn) {
  if (options.dryRun === false || LIVE_SENDS_ENABLED) {
    return { error: 'LIVE_SENDS_DISABLED', message: 'Station 3 is dry-run only in this build. No live sends exist.' };
  }
  const o = ensureOutreachState(state);
  const sequence = Array.isArray(options.sequence) && options.sequence.length ? options.sequence : DEFAULT_SEQUENCE;
  const throughDay = typeof options.throughDay === 'number' ? options.throughDay : Math.max(...sequence.map((s) => s.day));
  const date = options.date || new Date().toISOString().slice(0, 10);

  const result = {
    dryRun: true,
    date,
    throughDay,
    recorded: [],
    queued: [],
    blocked: [],
    skipped: [],
    duplicates: [],
    excluded: [],
    callsToday: 0,
    cap: DAILY_CALL_CAP,
  };

  const logged = new Set(o.log.filter((e) => e.stepKey !== 'optout').map((e) => logKey(e.prospectId, e.stepKey)));
  // Steps still QUEUED_CAP block every LATER step of the same prospect's
  // sequence — in this run and in every later run — until the queued step
  // is recorded. (A queued call means the call has not happened; a text
  // that says "just tried you" must never jump ahead of it.)
  const queuedSteps = new Map(); // prospectId -> Set of stepKeys currently QUEUED_CAP
  for (const e of o.log) {
    if (e.status !== 'QUEUED_CAP') continue;
    if (!queuedSteps.has(e.prospectId)) queuedSteps.set(e.prospectId, new Set());
    queuedSteps.get(e.prospectId).add(e.stepKey);
  }
  const byId = Object.fromEntries(state.prospects.map((p) => [p.id, p]));
  let callsToday = callsRecordedOn(state, date);

  const noteStep = (prospect, entry) => {
    if (!Array.isArray(prospect.log)) prospect.log = [];
    prospect.log.push({
      at: new Date().toISOString(),
      agent: 'outreach',
      note: `Outreach step ${entry.stepKey} (${entry.channel}, day ${entry.stepDay}) — ${entry.status}${entry.reason ? ` (${entry.reason})` : ''} [DRY-RUN — nothing sent].`,
    });
    if (!prospect.outreach) prospect.outreach = { startedAt: new Date().toISOString(), status: 'IN_SEQUENCE' };
    if (!prospect.outreach.steps) prospect.outreach.steps = {};
    prospect.outreach.steps[entry.stepKey] = { logId: entry.id, status: entry.status };
  };

  const startIfNeeded = (prospect) => {
    if (prospect.stage === 'qualifier' && typeof advanceFn === 'function') {
      advanceFn(prospect, 'Outreach sequence started by Outreach Agent — first contact steps queued (dry-run). Handoff: Qualifier -> Outreach.');
    }
    if (!prospect.outreach) prospect.outreach = { startedAt: new Date().toISOString(), status: 'IN_SEQUENCE' };
  };

  // 1. Retry queued call steps (oldest first), cap permitting.
  for (const entry of o.log) {
    if (entry.status !== 'QUEUED_CAP' || entry.channel !== 'call') continue;
    if (callsToday >= DAILY_CALL_CAP) break;
    entry.status = 'DRY_RUN_RECORDED';
    entry.date = date;
    entry.note = 'Was QUEUED_CAP (daily call cap reached); recorded on retry this run.';
    if (queuedSteps.has(entry.prospectId)) queuedSteps.get(entry.prospectId).delete(entry.stepKey);
    callsToday += 1;
    result.recorded.push(entry.id);
    const prospect = byId[entry.prospectId];
    if (prospect) noteStep(prospect, entry);
  }

  // 2. Main walk.
  for (const prospect of state.prospects) {
    if (prospect.stage !== 'qualifier' && prospect.stage !== 'outreach') continue;
    if (isExcluded(prospect)) { result.excluded.push({ prospectId: prospect.id, company: prospect.company, reason: prospect.optOutReason || 'EXCLUDED' }); continue; }

    let halted = false;
    for (let stepIdx = 0; stepIdx < sequence.length; stepIdx++) {
      const step = sequence[stepIdx];
      if (halted) break;
      if (step.day > throughDay) continue;
      const key = logKey(prospect.id, step.key);
      if (logged.has(key)) { result.duplicates.push({ prospectId: prospect.id, stepKey: step.key, reason: 'ALREADY_IN_LOG' }); continue; }

      // An earlier step of this prospect's sequence is still QUEUED_CAP:
      // this step waits. Nothing behind a queued step is ever processed.
      const waitingOn = sequence.slice(0, stepIdx).find((s) => queuedSteps.has(prospect.id) && queuedSteps.get(prospect.id).has(s.key));
      if (waitingOn) {
        result.skipped.push({ prospectId: prospect.id, stepKey: step.key, reason: 'WAITING_ON_QUEUED_STEP', waitingOn: waitingOn.key });
        break;
      }

      const template = findTemplate(state, step.templateId);
      if (!template) { result.blocked.push({ prospectId: prospect.id, stepKey: step.key, reason: 'TEMPLATE_MISSING', templateId: step.templateId }); continue; }
      if (template.status !== 'APPROVED') { result.blocked.push({ prospectId: prospect.id, stepKey: step.key, reason: 'TEMPLATE_NOT_APPROVED', templateId: step.templateId }); continue; }

      // Channel target check.
      if ((step.channel === 'call' || step.channel === 'text') && !phoneE164(prospect)) {
        const entry = appendLog(state, { date, prospectId: prospect.id, company: prospect.company, stepKey: step.key, stepDay: step.day, channel: step.channel, templateId: step.templateId, status: 'SKIPPED', reason: 'NO_PHONE', payload: null });
        logged.add(key);
        startIfNeeded(prospect); noteStep(prospect, entry);
        result.skipped.push({ prospectId: prospect.id, stepKey: step.key, reason: 'NO_PHONE' });
        continue;
      }
      if (step.channel === 'email' && !prospect.email) {
        const entry = appendLog(state, { date, prospectId: prospect.id, company: prospect.company, stepKey: step.key, stepDay: step.day, channel: step.channel, templateId: step.templateId, status: 'SKIPPED', reason: 'NO_EMAIL', payload: null });
        logged.add(key);
        startIfNeeded(prospect); noteStep(prospect, entry);
        result.skipped.push({ prospectId: prospect.id, stepKey: step.key, reason: 'NO_EMAIL' });
        continue;
      }

      // Call cap.
      if (step.channel === 'call' && callsToday >= DAILY_CALL_CAP) {
        const entry = appendLog(state, { date, prospectId: prospect.id, company: prospect.company, stepKey: step.key, stepDay: step.day, channel: step.channel, templateId: step.templateId, status: 'QUEUED_CAP', reason: `DAILY_CALL_CAP_${DAILY_CALL_CAP}_REACHED`, payload: adapters.call.buildPayload(prospect, template) });
        logged.add(key);
        if (!queuedSteps.has(prospect.id)) queuedSteps.set(prospect.id, new Set());
        queuedSteps.get(prospect.id).add(step.key);
        startIfNeeded(prospect); noteStep(prospect, entry);
        result.queued.push({ prospectId: prospect.id, stepKey: step.key, logId: entry.id, reason: entry.reason });
        halted = true; // later steps wait for the call
        continue;
      }

      // Record the dry-run step with its full payload.
      const payload = adapters[step.channel].buildPayload(prospect, template);
      const entry = appendLog(state, { date, prospectId: prospect.id, company: prospect.company, stepKey: step.key, stepDay: step.day, channel: step.channel, templateId: step.templateId, status: 'DRY_RUN_RECORDED', reason: null, payload });
      logged.add(key);
      if (step.channel === 'call') callsToday += 1;
      startIfNeeded(prospect); noteStep(prospect, entry);
      result.recorded.push(entry.id);
    }

    // Sequence completion stamp.
    if (prospect.outreach && sequence.every((s) => logged.has(logKey(prospect.id, s.key)))) {
      prospect.outreach.status = 'SEQUENCE_COMPLETE';
    }
  }

  result.callsToday = callsRecordedOn(state, date);
  result.callsRemaining = Math.max(0, DAILY_CALL_CAP - result.callsToday);
  return result;
}

// ---------------------------------------------------------------------------
// Status — queue counts, today's calls vs cap, template approval state.
// ---------------------------------------------------------------------------

function getStatus(state, dateStr) {
  const o = ensureOutreachState(state);
  const date = dateStr || new Date().toISOString().slice(0, 10);
  const callsToday = callsRecordedOn(state, date);
  const count = (status) => o.log.filter((e) => e.status === status).length;
  return {
    dryRunOnly: true,
    liveSendsEnabled: LIVE_SENDS_ENABLED,
    date,
    cap: DAILY_CALL_CAP,
    callsToday,
    callsRemaining: Math.max(0, DAILY_CALL_CAP - callsToday),
    recordedSteps: count('DRY_RUN_RECORDED'),
    queuedSteps: count('QUEUED_CAP'),
    skippedSteps: count('SKIPPED'),
    optOuts: count('OPT_OUT'),
    logEntries: o.log.length,
    templates: {
      total: o.templates.length,
      approved: o.templates.filter((t) => t.status === 'APPROVED').length,
      draft: o.templates.filter((t) => t.status === 'DRAFT').length,
    },
    prospectsInSequence: state.prospects.filter((p) => p.stage === 'outreach').length,
    prospectsEligible: state.prospects.filter((p) => (p.stage === 'qualifier' || p.stage === 'outreach') && !isExcluded(p)).length,
    sequence: DEFAULT_SEQUENCE,
    crewCaller: { id: CREW_CALLER_CONFIG.id, name: CREW_CALLER_CONFIG.name, phoneNumberId: CREW_CALLER_CONFIG.phoneNumberId },
    // Live call channels (2026-12-06): configured is read from ENV PRESENCE
    // ONLY — variable names when missing, never values. Both adapters stay
    // unreachable while liveSendsEnabled is false.
    channels: channelsStatus(state, date),
    webhookEvents: o.webhookEvents.length,
    // Webhook attempt ledger (2026-12-07 hardening): counts over the
    // retained window (last WEBHOOK_ATTEMPTS_KEPT attempts). A rejected
    // outcome webhook shows up here the moment it is refused — the
    // first live day's silent INVALID_CALL_STATUS losses are the reason
    // this exists. lastRejection names the newest refusal's reason.
    // `recent` (2026-12-08) carries the raw bodies of the last 5
    // attempts — the Dec 8 run's 15 rejected GHL posts could only be
    // explained by guessing until their bodies were readable here.
    // Bodies are already capped at 500 chars by the ledger itself.
    webhookAttempts: {
      recorded: o.webhookAttempts.length,
      accepted: o.webhookAttempts.filter((a) => a.accepted).length,
      rejected: o.webhookAttempts.filter((a) => !a.accepted).length,
      lastRejection: (() => {
        const last = [...o.webhookAttempts].reverse().find((a) => !a.accepted);
        return last ? { at: last.at, source: last.source, reason: last.reason } : null;
      })(),
      recent: [...o.webhookAttempts].slice(-5).map((a) => ({ at: a.at, source: a.source, accepted: a.accepted, reason: a.reason, body: a.body })),
    },
    // Dispatch error ledger (2026-12-07): counts over the retained
    // window (last DISPATCH_ERRORS_KEPT failures) plus the most recent
    // entry in full — the provider's raw HTTP status and response body
    // behind the newest refused dispatch, so a dead lane can be
    // diagnosed from this payload instead of guessed at.
    dispatchErrors: {
      recorded: o.dispatchErrors.length,
      last: o.dispatchErrors.length ? o.dispatchErrors[o.dispatchErrors.length - 1] : null,
    },
    // GHL contact linkage (2026-12-06): of the qualified book, how many
    // records carry a GoHighLevel contact id for the ghlVoice channel and
    // how many are still missing one. Counts only — never ids or values.
    ghlLinkage: ghlLinkageStatus(state),
  };
}

module.exports = {
  LIVE_SENDS_ENABLED,
  DAILY_CALL_CAP,
  DEFAULT_SEQUENCE,
  DEFAULT_TEMPLATES,
  CREW_CALLER_CONFIG,
  adapters,
  ensureOutreachState,
  findTemplate,
  listTemplates,
  upsertTemplate,
  approveTemplate,
  renderTemplate,
  phoneE164,
  callsRecordedOn,
  markOptOut,
  isExcluded,
  runOutreach,
  getStatus,
  // Live call channels + outcome webhooks (2026-12-06) — all dispatch paths
  // refuse while LIVE_SENDS_ENABLED is false.
  DEFAULT_CALL_CHANNEL,
  callChannels,
  vapiConfig,
  ghlVoiceConfig,
  setVapiTransport,
  setGhlVoiceTransport,
  ghlContactIdFor,
  channelDispatchesOn,
  recordChannelDispatch,
  channelsStatus,
  dispatchCall,
  dispatchCalls,
  isProviderDailyLimitRefusal,
  isSystemicDispatchFailure,
  isDispatchAttemptFailure,
  // Pre-launch pass (2026-12-07) — working-hours gate + GHL daily cap.
  WORKING_HOURS,
  GHL_DAILY_CAP_DEFAULT,
  workingHoursStatus,
  easternDateString,
  ghlDailyCap,
  channelDailyCap,
  nextCallChannel,
  // GHL contact-ID sync (2026-12-06) — stamps ghlContactId by phone match.
  ghlSyncConfig,
  normalizePhone10,
  prospectPhone10,
  isQualifiedProspect,
  syncGhlContactIds,
  ghlLinkageStatus,
  // GHL outcome poller (2026-12-08) — reads GHL's Voice AI call logs.
  etDayWindowMs,
  ghlCallLogOutcome,
  pollGhlOutcomes,
  WEBHOOK_CALL_STATUSES,
  recordCallOutcome,
  // Webhook shape tolerance + attempt ledger (2026-12-07 hardening).
  WEBHOOK_ATTEMPTS_KEPT,
  normalizeWebhookInput,
  parseDurationSec,
  normalizeGhlCallStatus,
  // Vapi end-of-call-report translation (2026-12-07).
  mapVapiEndedReason,
  translateVapiEndOfCallReport,
  vapiNonOutcomeMessageType,
  currentCallStepKey,
  synthesizeGhlCallId,
};
