// Station 3 — OUTREACH AGENT
// Single job: FIRST CONTACT with qualified prospects, on a multi-channel
// sequence (cold call + text + email), with ONE goal — get a RESPONSE.
// Nothing else. Replies belong to Station 4 (Demo Setter); this agent never
// demos, never closes, never sends an agreement.
//
// *** DRY-RUN ONLY ***
// This build sends NOTHING to anyone. There are no Vapi API calls, no text
// sends, and no email sends in this module — the channel adapters only BUILD
// payloads, and the engine records what WOULD be sent, with the full payload,
// to the global outreach log. LIVE_SENDS_ENABLED is hard-coded false and the
// run endpoint refuses any non-dry-run request.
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

const LIVE_SENDS_ENABLED = false; // there is no live path in this build at all

// Hard Vapi limit: outbound calls on Vapi-provided numbers are capped at
// 10/day TOTAL, shared across the whole crew. Enforced in the engine with a
// per-day counter read off the global log; the call that would exceed the
// cap is QUEUED for the next day — never an error, never an overflow.
const DAILY_CALL_CAP = 10;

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
      'OPENING: "Hi, is this {{owner}} with {{company}}? This is the SiteShift crew calling — ' +
      'I work with {{trade}} companies in {{city}} on one specific problem: the calls that ring out when your crew is on a job. ' +
      'Roughly a quarter to half of calls to local service companies never get answered (ESTIMATE), and most of those callers just dial the next company. ' +
      'We built a crew of AI agents that answers every call, qualifies the job, and books it — and we made a short demo using {{company}}\'s own name and numbers so you can see it work. ' +
      'All I\'m asking: let me send you that demo. If it\'s not for you, say the word and we\'re done — no follow-up calls. ' +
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
      'We made a 1-minute demo with {{company}}\'s own name/numbers showing the crew answering + booking. Want me to send it? Reply STOP to end.',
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
      'OPENING: "Hi {{owner}}, SiteShift crew again — following up once on the {{company}} demo I mentioned. ' +
      'It shows the crew answering a call in {{company}}\'s name and booking the job, on your own numbers. ' +
      'Worth a look? If yes, I\'ll send it now. If no, this is the last call — I\'ll close the file. ' +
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
// ---------------------------------------------------------------------------

function renderTemplate(text, prospect) {
  if (!text) return '';
  const values = {
    company: prospect.company || '',
    owner: prospect.owner || '',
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
  return !!(prospect.optOut || prospect.doNotContact || (prospect.outreach && prospect.outreach.replied));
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
};
