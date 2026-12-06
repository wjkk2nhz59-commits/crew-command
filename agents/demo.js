// Station 4 — DEMO AGENT (SETTER)
// Single job: when a prospect RESPONDS to Station 3 outreach (any channel),
// get the owner to SEE his personal demo — built from HIS OWN record: his
// business name, his trade, his review numbers, and a missed-call leak
// calculated on stated assumptions — and BOOK the closing conversation.
// Nothing else. This agent never closes (Station 5), never sends an
// agreement, and never activates anyone.
//
// *** NOTHING IS SENT ***
// Same discipline as Station 3: LIVE_SENDS_ENABLED is hard-coded false in
// agents/outreach.js and there is no live send path anywhere in this build.
// Responses are RECORDED (inbound data), demos are GENERATED (payloads), and
// setter nudges are QUEUED through Station 3's own machinery — the outreach
// templates (draft gate), the outreach global log (dedupe), the outreach
// channel adapters (payload builders), and the outreach daily call cap.
// This module deliberately builds NO second sender.
//
// DEMO RULE (James, hard): the owner must see the crew working on HIS OWN
// business's numbers inside the first minute, or the demo failed. The demo
// payload's firstScreen therefore leads with the prospect's own company
// name, owner, and review figures (PRINT — from his record) and the leak
// figure built from them — never a generic trade demo.
//
// FIGURE LABELS (James, hard): the prospect's own record data is PRINT.
// Every assumption (calls/day, missed %, job value, close rate) and every
// figure derived from them is ESTIMATE. Nothing in the payload is unlabeled.
'use strict';

const outreach = require('./outreach');

// ---------------------------------------------------------------------------
// CONFIG — readable, changeable without touching logic.
// ---------------------------------------------------------------------------

// Leak assumptions. These are ESTIMATEs, stated on the demo itself so the
// owner can argue with them — that argument is the demo working.
const DEFAULT_ASSUMPTIONS = {
  callsPerDay: 20, // ESTIMATE — inbound calls a busy trade company fields daily
  missedPct: 35, // ESTIMATE — share of calls that ring out (industry range 25–50%)
  closeRatePct: 25, // ESTIMATE — share of answered calls that become jobs
  daysPerMonth: 30,
  // ESTIMATE — average job value by trade; 'default' applies to any other trade.
  avgJobValueByTrade: {
    default: 1200,
    Roofing: 1500,
    Plumbing: 450,
    HVAC: 600,
    Electrical: 550,
    Locksmith: 180,
  },
};

// Closing-call availability — the slots the Demo Agent may offer. Config,
// not code: replace at runtime via POST /api/demo/availability.
const DEFAULT_AVAILABILITY = [
  { id: 'slot-1', at: '2026-12-08T15:00:00.000Z', label: 'Dec 8 — 10:00 AM ET' },
  { id: 'slot-2', at: '2026-12-08T20:00:00.000Z', label: 'Dec 8 — 3:00 PM ET' },
  { id: 'slot-3', at: '2026-12-09T15:00:00.000Z', label: 'Dec 9 — 10:00 AM ET' },
  { id: 'slot-4', at: '2026-12-09T20:00:00.000Z', label: 'Dec 9 — 3:00 PM ET' },
];

// Setter nudge sequence — for prospects who RESPONDED but have not viewed
// or not booked yet. Steps run through Station 3's template/draft gate and
// global log (stepKeys are namespaced 'setter-' so they can never collide
// with Station 3's own sequence steps). A step is due when day <= throughDay.
const DEFAULT_NUDGE_SEQUENCE = [
  { key: 'setter-nudge-text', day: 0, channel: 'text', templateId: 'setter-nudge-text-v1', label: 'Day 0 — text: your demo is ready' },
  { key: 'setter-nudge-email', day: 1, channel: 'email', templateId: 'setter-nudge-email-v1', label: 'Day 1 — email: demo link + booking ask' },
  { key: 'setter-nudge-call', day: 3, channel: 'call', templateId: 'setter-nudge-call-v1', label: 'Day 3 — call: walk him to the demo' },
];

// Nudge template seed drafts — stored in the OUTREACH template store (one
// store, one draft gate), all starting DRAFT. None of this copy is usable
// until James approves the exact draft via the Station 3 approve endpoint.
const NUDGE_TEMPLATES = [
  {
    id: 'setter-nudge-text-v1',
    channel: 'text',
    name: 'Setter nudge text v1 (demo ready)',
    subject: null,
    body:
      'Hi {{owner}} — your {{company}} demo is ready. 1 minute, your own numbers: the crew answering in {{company}}\'s name and booking the job. ' +
      'Take a look, then grab a time on the page and we\'ll walk through it together. Reply STOP to end.',
  },
  {
    id: 'setter-nudge-email-v1',
    channel: 'email',
    name: 'Setter nudge email v1 (demo + booking)',
    subject: '{{company}} — your demo is waiting',
    body:
      'Hi {{owner}},\n\n' +
      'You asked to see it, so here it is: a 1-minute demo built on {{company}}\'s own name and numbers — the crew answering a call in your name, qualifying the job, and booking it where you can watch the handoff happen.\n\n' +
      'Every figure in it that comes from an assumption is labeled ESTIMATE, and the numbers from your own record are labeled PRINT. Argue with the assumptions all you like — that\'s what they\'re there for.\n\n' +
      'When you\'ve seen it, pick a closing-call time right on the demo page and we\'ll talk it through.\n\n' +
      '— SiteShift crew',
  },
  {
    id: 'setter-nudge-call-v1',
    channel: 'call',
    name: 'Setter nudge call script v1',
    subject: null,
    body:
      'OPENING: "Hi {{owner}}, SiteShift crew — you replied about the {{company}} demo, so I\'m just walking it over to you. ' +
      'It\'s one minute, built on {{company}}\'s own name and numbers: our crew answering in your name and booking a job, with the handoff on screen. ' +
      'Can I send it to this number right now? And while you look, let\'s grab a short closing call — I\'ll hold a time for you. ' +
      'IF ASKED IF YOU ARE AI: answer honestly — yes, an AI assistant, part of the same crew the demo shows. ' +
      'IF NO: thank them, end the call — the Follow-Up Agent owns any later touch, not this agent."',
  },
];

// ---------------------------------------------------------------------------
// State — demo data lives under state.demo, created lazily so older state
// files (Stations 1–3) keep working untouched.
// { responses: [...], views: [...], bookings: [...], availability: [...],
//   seq: <entry id counter> }
// ---------------------------------------------------------------------------

function ensureDemoState(state) {
  if (!state.demo || typeof state.demo !== 'object') {
    state.demo = { responses: [], views: [], bookings: [], availability: [], seq: 0 };
  }
  const d = state.demo;
  if (!Array.isArray(d.responses)) d.responses = [];
  if (!Array.isArray(d.views)) d.views = [];
  if (!Array.isArray(d.bookings)) d.bookings = [];
  if (!Array.isArray(d.availability) || d.availability.length === 0) {
    d.availability = DEFAULT_AVAILABILITY.map((s) => ({ ...s }));
  }
  if (typeof d.seq !== 'number') d.seq = 0;
  // Seed the setter nudge templates into the OUTREACH template store (one
  // store, one draft gate) — never overwriting an edited/approved one.
  const o = outreach.ensureOutreachState(state);
  for (const t of NUDGE_TEMPLATES) {
    if (!o.templates.some((x) => x.id === t.id)) {
      o.templates.push({ ...t, status: 'DRAFT', approvedAt: null, updatedAt: new Date().toISOString() });
    }
  }
  return d;
}

function nextId(state, prefix) {
  const d = ensureDemoState(state);
  d.seq += 1;
  return `${prefix}-${d.seq}`;
}

function prospectDemo(prospect) {
  if (!prospect.demo || typeof prospect.demo !== 'object') {
    prospect.demo = {
      responded: false, respondedAt: null, responseChannel: null, responseIds: [],
      viewed: false, viewedAt: null, viewCount: 0,
      flags: [], booked: false, bookingId: null,
    };
  }
  if (!Array.isArray(prospect.demo.flags)) prospect.demo.flags = [];
  if (!Array.isArray(prospect.demo.responseIds)) prospect.demo.responseIds = [];
  return prospect.demo;
}

function setFlag(prospect, flag, on) {
  const pd = prospectDemo(prospect);
  const has = pd.flags.includes(flag);
  if (on && !has) pd.flags.push(flag);
  if (!on && has) pd.flags = pd.flags.filter((f) => f !== flag);
}

function noteProspect(prospect, note) {
  if (!Array.isArray(prospect.log)) prospect.log = [];
  prospect.log.push({ at: new Date().toISOString(), agent: 'demo', note });
}

// ---------------------------------------------------------------------------
// PERSONAL DEMO GENERATOR — built ONLY from the prospect's own record plus
// the stated assumptions. Own record data = PRINT. Assumptions and every
// derived figure = ESTIMATE. The firstScreen is what the owner sees in the
// first minute: his name, his company, his numbers — in that order.
// ---------------------------------------------------------------------------

function mergeAssumptions(overrides) {
  if (!overrides || typeof overrides !== 'object') {
    return { ...DEFAULT_ASSUMPTIONS, avgJobValueByTrade: { ...DEFAULT_ASSUMPTIONS.avgJobValueByTrade } };
  }
  return {
    ...DEFAULT_ASSUMPTIONS,
    ...overrides,
    avgJobValueByTrade: { ...DEFAULT_ASSUMPTIONS.avgJobValueByTrade, ...(overrides.avgJobValueByTrade || {}) },
  };
}

function buildDemoPayload(prospect, assumptionOverrides) {
  const a = mergeAssumptions(assumptionOverrides);
  const trade = prospect.trade || '';
  const avgJobValue = a.avgJobValueByTrade[trade] !== undefined ? a.avgJobValueByTrade[trade] : a.avgJobValueByTrade.default;

  const callsPerMonth = a.callsPerDay * a.daysPerMonth;
  const missedCallsPerMonth = Math.round((callsPerMonth * a.missedPct) / 100);
  const jobsLostPerMonth = Math.round((missedCallsPerMonth * a.closeRatePct) / 100);
  const leakMonthly = jobsLostPerMonth * avgJobValue;
  const leakAnnual = leakMonthly * 12;

  const est = (value) => ({ value, label: 'ESTIMATE' });
  const pd = prospectDemo(prospect);
  const reviews = prospect.reviews || { count: null, rating: null };

  return {
    prospectId: prospect.id,
    generatedAt: new Date().toISOString(),
    // FIRST SCREEN — the Demo Rule: his own name and numbers, first.
    firstScreen: {
      headline: `${prospect.company} — your crew, already at work`,
      ownerLine: prospect.owner ? `Built for ${prospect.owner} · ${prospect.company} · ${prospect.city || ''}`.trim() : `Built for ${prospect.company}`,
      business: {
        company: prospect.company, trade, city: prospect.city || '', owner: prospect.owner || '',
        label: 'PRINT', source: 'prospect record (Prospector import)',
      },
      reviews: { count: reviews.count, rating: reviews.rating, label: 'PRINT', source: 'prospect record (Prospector import)' },
      leakAnnual: est(leakAnnual),
      leakMonthly: est(leakMonthly),
      crewChain: ['Answer', 'Qualify', 'Book', 'Dispatch', 'Follow-Up', 'Review', 'Rebook'],
      pitch: 'One crew of AI agents — each with one job — answering every call in your name, qualifying the job, booking it, and following up. Watch a job move down the line.',
    },
    assumptions: {
      callsPerDay: est(a.callsPerDay),
      missedPct: est(a.missedPct),
      closeRatePct: est(a.closeRatePct),
      daysPerMonth: est(a.daysPerMonth),
      avgJobValue: { value: avgJobValue, label: 'ESTIMATE', trade: trade || 'default' },
    },
    leak: {
      callsPerMonth: est(callsPerMonth),
      missedCallsPerMonth: est(missedCallsPerMonth),
      jobsLostPerMonth: est(jobsLostPerMonth),
      monthly: est(leakMonthly),
      annual: est(leakAnnual),
      formula: 'calls/day × days/month × missed % × close rate % × avg job value (all ESTIMATE except the business identity and reviews above, which are PRINT from the record)',
    },
    status: {
      stage: prospect.stage,
      responded: pd.responded,
      viewed: pd.viewed,
      viewCount: pd.viewCount,
      flags: [...pd.flags],
      booked: pd.booked,
      bookingId: pd.bookingId,
    },
  };
}

// ---------------------------------------------------------------------------
// RESPONSE INTAKE — records an inbound response for a prospect in the
// outreach stage, marks them RESPONDED, stops Station 3 from touching them
// again (outreach.replied — Station 3's own exclusion), and advances them
// exactly one stage (outreach -> demo) via the caller's advanceFn.
// A response is inbound data — recording it sends nothing to anyone.
// Opted-out records are refused: an opt-out gets nothing, not even a stage
// move out of this station.
// ---------------------------------------------------------------------------

function recordResponse(state, prospect, input = {}, advanceFn) {
  if (!prospect) return { error: 'PROSPECT_NOT_FOUND', status: 404 };
  if (prospect.optOut || prospect.doNotContact) {
    return { error: 'OPTED_OUT', status: 400, message: 'This prospect opted out / hard-no. Nothing is recorded or queued for them.' };
  }
  if (prospect.stage !== 'outreach') {
    return { error: 'RESPONSE_REQUIRES_OUTREACH_STAGE', status: 400, message: `Prospect is at stage '${prospect.stage}'; a response can only be recorded while Station 3 outreach is live (stage 'outreach').` };
  }
  const d = ensureDemoState(state);
  const at = input.at || new Date().toISOString();
  const response = {
    id: nextId(state, 'resp'),
    prospectId: prospect.id,
    company: prospect.company,
    channel: input.channel || 'unknown',
    body: input.body !== undefined && input.body !== null ? String(input.body) : '',
    at,
  };
  d.responses.push(response);

  const pd = prospectDemo(prospect);
  pd.responded = true;
  pd.respondedAt = at;
  pd.responseChannel = response.channel;
  pd.responseIds.push(response.id);
  setFlag(prospect, 'RESPONDED_NO_VIEW', true);

  // Station 3 stops here: its exclusion check reads outreach.replied.
  if (!prospect.outreach || typeof prospect.outreach !== 'object') prospect.outreach = {};
  prospect.outreach.replied = true;
  prospect.outreach.repliedAt = at;
  prospect.outreach.status = 'REPLIED';

  noteProspect(prospect, `Response recorded by Demo Agent via ${response.channel} — marked RESPONDED. Station 3 outreach stops for this prospect.`);
  if (typeof advanceFn === 'function') {
    advanceFn(prospect, `Response received (${response.channel}) — Demo Agent takes the record: personal demo + closing-call booking. Handoff: Outreach -> Demo.`);
  }
  return { response, prospect };
}

// ---------------------------------------------------------------------------
// DEMO-VIEW TRACKING — records that the owner actually saw the demo.
// Viewed but not booked = VIEWED_NO_BOOK, the setter queue's priority flag.
// ---------------------------------------------------------------------------

function recordView(state, prospect, input = {}) {
  if (!prospect) return { error: 'PROSPECT_NOT_FOUND', status: 404 };
  if (prospect.optOut || prospect.doNotContact) {
    return { error: 'OPTED_OUT', status: 400, message: 'This prospect opted out / hard-no. Nothing is recorded or queued for them.' };
  }
  const d = ensureDemoState(state);
  const at = input.at || new Date().toISOString();
  const view = {
    id: nextId(state, 'view'),
    prospectId: prospect.id,
    company: prospect.company,
    at,
    source: input.source || 'demo-page',
  };
  d.views.push(view);

  const pd = prospectDemo(prospect);
  const firstView = !pd.viewed;
  pd.viewed = true;
  pd.viewedAt = at;
  pd.viewCount += 1;
  setFlag(prospect, 'RESPONDED_NO_VIEW', false);
  if (!pd.booked) setFlag(prospect, 'VIEWED_NO_BOOK', true);
  noteProspect(prospect, `Demo viewed (${view.source}) — view #${pd.viewCount}${pd.booked ? '' : '. Flagged VIEWED_NO_BOOK for the setter queue'}.`);
  return { view, prospect, firstView };
}

// ---------------------------------------------------------------------------
// BOOKING — the closing conversation. Given a prospect (must be at the demo
// stage: responded, demo in hand) and a slot from the availability list,
// creates the booking, marks the slot taken, and advances the prospect
// exactly one stage (demo -> closer) with the handoff entry for the
// Closing Agent. Double-booking the same prospect OR the same slot is
// blocked — the bookings list is the source of truth.
// ---------------------------------------------------------------------------

function listAvailability(state) {
  const d = ensureDemoState(state);
  const taken = new Set(d.bookings.filter((b) => b.status === 'BOOKED').map((b) => b.slotId));
  return d.availability.map((s) => ({ ...s, taken: taken.has(s.id) }));
}

function setAvailability(state, slots) {
  const d = ensureDemoState(state);
  if (!Array.isArray(slots) || slots.length === 0) return { error: 'slots must be a non-empty array of {id, at, label}' };
  for (const s of slots) {
    if (!s || !s.id || !s.at) return { error: 'each slot needs an id and an at (ISO datetime)' };
  }
  d.availability = slots.map((s) => ({ id: String(s.id), at: String(s.at), label: s.label || String(s.at) }));
  return { availability: listAvailability(state) };
}

function listBookings(state) {
  return ensureDemoState(state).bookings;
}

function bookClosing(state, input = {}, advanceFn) {
  const prospect = state.prospects.find((p) => p.id === (input.prospectId || input.id));
  if (!prospect) return { error: 'PROSPECT_NOT_FOUND', status: 404 };
  if (prospect.optOut || prospect.doNotContact) {
    return { error: 'OPTED_OUT', status: 400, message: 'This prospect opted out / hard-no. No booking is created for them.' };
  }
  const d = ensureDemoState(state);
  const pd = prospectDemo(prospect);

  const existing = d.bookings.find((b) => b.prospectId === prospect.id && b.status === 'BOOKED');
  if (existing || pd.booked) {
    return { error: 'ALREADY_BOOKED', status: 400, message: `${prospect.company} already has a closing call booked (${(existing && existing.slotLabel) || pd.bookingId}). Double-booking is blocked.`, booking: existing || null };
  }
  if (prospect.stage !== 'demo') {
    return { error: 'BOOKING_REQUIRES_DEMO_STAGE', status: 400, message: `Prospect is at stage '${prospect.stage}'; the closing call is booked from the demo stage (after a response).` };
  }

  const slotId = input.slotId || null;
  const slotAt = input.slot || input.at || null;
  const slot = d.availability.find((s) => (slotId && s.id === slotId) || (slotAt && s.at === slotAt));
  if (!slot) return { error: 'SLOT_NOT_FOUND', status: 400, message: 'Choose a slot from GET /api/demo/availability (slotId or slot datetime).' };
  const slotTaken = d.bookings.find((b) => b.slotId === slot.id && b.status === 'BOOKED');
  if (slotTaken) {
    return { error: 'SLOT_TAKEN', status: 400, message: `Slot ${slot.label} is already booked by ${slotTaken.company}. Pick another slot.`, booking: slotTaken };
  }

  const booking = {
    id: nextId(state, 'book'),
    prospectId: prospect.id,
    company: prospect.company,
    owner: prospect.owner || '',
    slotId: slot.id,
    slotAt: slot.at,
    slotLabel: slot.label,
    status: 'BOOKED',
    createdAt: new Date().toISOString(),
    handoffTo: 'closer',
  };
  d.bookings.push(booking);

  pd.booked = true;
  pd.bookingId = booking.id;
  setFlag(prospect, 'VIEWED_NO_BOOK', false);
  setFlag(prospect, 'RESPONDED_NO_VIEW', false);

  noteProspect(prospect, `Closing call booked by Demo Agent — ${slot.label} (${slot.at}). Booking ${booking.id}.`);
  if (typeof advanceFn === 'function') {
    advanceFn(prospect, `Demo done, closing call booked for ${slot.label} — Closing Agent takes the record with booking ${booking.id}. Handoff: Demo -> Closing.`);
  }
  return { booking, prospect };
}

// ---------------------------------------------------------------------------
// SETTER QUEUE — every prospect who responded but has not booked, minus
// opt-outs and the already-booked. Flags say WHY they are in the queue:
// RESPONDED_NO_VIEW (never saw it) or VIEWED_NO_BOOK (saw it, didn't book).
// ---------------------------------------------------------------------------

function setterQueue(state) {
  ensureDemoState(state);
  return state.prospects
    .filter((p) => p.stage === 'demo' && !p.optOut && !p.doNotContact)
    .map((p) => {
      const pd = prospectDemo(p);
      return {
        prospectId: p.id,
        company: p.company,
        owner: p.owner || '',
        stage: p.stage,
        respondedAt: pd.respondedAt,
        responseChannel: pd.responseChannel,
        viewed: pd.viewed,
        viewCount: pd.viewCount,
        booked: pd.booked,
        flags: [...pd.flags],
      };
    })
    .filter((q) => !q.booked);
}

// ---------------------------------------------------------------------------
// SETTER NUDGES — queued through Station 3's machinery, NOT a second sender:
//   - templates live in the outreach template store, behind the same
//     DRAFT/APPROVED gate (a nudge whose template is not APPROVED is
//     BLOCKED and not written to the log);
//   - payloads are built by the outreach channel adapters (dry-run shapes);
//   - every recorded nudge lands in the outreach GLOBAL LOG under a
//     'setter-' stepKey, so Station 3's dedupe (one touch per prospect per
//     step, enforced by the log) covers nudges too;
//   - call nudges count against the same DAILY_CALL_CAP read off that log;
//   - opted-out / hard-no records are excluded before anything else.
// DRY-RUN ONLY — entries are recorded as DRY_RUN_RECORDED, nothing is sent.
// ---------------------------------------------------------------------------

function queueSetterNudges(state, options = {}) {
  if (options.dryRun === false || outreach.LIVE_SENDS_ENABLED) {
    return { error: 'LIVE_SENDS_DISABLED', message: 'Station 4 setter nudges are dry-run only in this build. No live sends exist.' };
  }
  ensureDemoState(state);
  const o = outreach.ensureOutreachState(state);
  const sequence = Array.isArray(options.sequence) && options.sequence.length ? options.sequence : DEFAULT_NUDGE_SEQUENCE;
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
    cap: outreach.DAILY_CALL_CAP,
  };

  const logged = new Set(o.log.filter((e) => e.stepKey !== 'optout').map((e) => `${e.prospectId}|${e.stepKey}`));
  let callsToday = outreach.callsRecordedOn(state, date);

  const appendOutreachLog = (entry) => {
    o.seq += 1;
    const full = { id: `out-${o.seq}`, at: new Date().toISOString(), via: 'demo-setter', agent: 'demo', ...entry };
    o.log.push(full);
    return full;
  };

  for (const item of setterQueue(state)) {
    const prospect = state.prospects.find((p) => p.id === item.prospectId);
    for (const step of sequence) {
      if (step.day > throughDay) continue;
      const key = `${prospect.id}|${step.key}`;
      if (logged.has(key)) { result.duplicates.push({ prospectId: prospect.id, stepKey: step.key, reason: 'ALREADY_IN_LOG' }); continue; }

      const template = outreach.findTemplate(state, step.templateId);
      if (!template) { result.blocked.push({ prospectId: prospect.id, stepKey: step.key, reason: 'TEMPLATE_MISSING', templateId: step.templateId }); continue; }
      if (template.status !== 'APPROVED') { result.blocked.push({ prospectId: prospect.id, stepKey: step.key, reason: 'TEMPLATE_NOT_APPROVED', templateId: step.templateId }); continue; }

      if ((step.channel === 'call' || step.channel === 'text') && !outreach.phoneE164(prospect)) {
        const entry = appendOutreachLog({ date, prospectId: prospect.id, company: prospect.company, stepKey: step.key, stepDay: step.day, channel: step.channel, templateId: step.templateId, status: 'SKIPPED', reason: 'NO_PHONE', payload: null });
        logged.add(key);
        result.skipped.push({ prospectId: prospect.id, stepKey: step.key, reason: 'NO_PHONE', logId: entry.id });
        continue;
      }
      if (step.channel === 'email' && !prospect.email) {
        const entry = appendOutreachLog({ date, prospectId: prospect.id, company: prospect.company, stepKey: step.key, stepDay: step.day, channel: step.channel, templateId: step.templateId, status: 'SKIPPED', reason: 'NO_EMAIL', payload: null });
        logged.add(key);
        result.skipped.push({ prospectId: prospect.id, stepKey: step.key, reason: 'NO_EMAIL', logId: entry.id });
        continue;
      }

      if (step.channel === 'call' && callsToday >= outreach.DAILY_CALL_CAP) {
        const entry = appendOutreachLog({ date, prospectId: prospect.id, company: prospect.company, stepKey: step.key, stepDay: step.day, channel: step.channel, templateId: step.templateId, status: 'QUEUED_CAP', reason: `DAILY_CALL_CAP_${outreach.DAILY_CALL_CAP}_REACHED`, payload: outreach.adapters.call.buildPayload(prospect, template) });
        logged.add(key);
        result.queued.push({ prospectId: prospect.id, stepKey: step.key, logId: entry.id, reason: entry.reason });
        continue;
      }

      const payload = outreach.adapters[step.channel].buildPayload(prospect, template);
      const entry = appendOutreachLog({ date, prospectId: prospect.id, company: prospect.company, stepKey: step.key, stepDay: step.day, channel: step.channel, templateId: step.templateId, status: 'DRY_RUN_RECORDED', reason: null, payload });
      logged.add(key);
      if (step.channel === 'call') callsToday += 1;
      noteProspect(prospect, `Setter nudge ${step.key} (${step.channel}, day ${step.day}) queued via Station 3 machinery — ${entry.status} [DRY-RUN — nothing sent].`);
      result.recorded.push(entry.id);
    }
  }

  // Opt-outs are reported as excluded (they are never in setterQueue, so
  // surface them explicitly — silence about an exclusion is how duplicates
  // happen).
  for (const p of state.prospects) {
    if ((p.optOut || p.doNotContact) && prospectDemo(p).responded) {
      result.excluded.push({ prospectId: p.id, company: p.company, reason: p.optOutReason || 'OPTED_OUT' });
    }
  }

  result.callsToday = outreach.callsRecordedOn(state, date);
  result.callsRemaining = Math.max(0, outreach.DAILY_CALL_CAP - result.callsToday);
  return result;
}

// ---------------------------------------------------------------------------
// Status
// ---------------------------------------------------------------------------

function getStatus(state) {
  const d = ensureDemoState(state);
  const queue = setterQueue(state);
  return {
    dryRunOnly: true,
    liveSendsEnabled: outreach.LIVE_SENDS_ENABLED,
    responses: d.responses.length,
    prospectsResponded: state.prospects.filter((p) => prospectDemo(p).responded).length,
    views: d.views.length,
    prospectsViewed: state.prospects.filter((p) => prospectDemo(p).viewed).length,
    bookings: d.bookings.filter((b) => b.status === 'BOOKED').length,
    setterQueue: queue.length,
    viewedNoBook: queue.filter((q) => q.flags.includes('VIEWED_NO_BOOK')).length,
    respondedNoView: queue.filter((q) => q.flags.includes('RESPONDED_NO_VIEW')).length,
    availability: listAvailability(state),
    nudgeSequence: DEFAULT_NUDGE_SEQUENCE,
    assumptions: DEFAULT_ASSUMPTIONS,
  };
}

module.exports = {
  DEFAULT_ASSUMPTIONS,
  DEFAULT_AVAILABILITY,
  DEFAULT_NUDGE_SEQUENCE,
  NUDGE_TEMPLATES,
  ensureDemoState,
  prospectDemo,
  buildDemoPayload,
  recordResponse,
  recordView,
  listAvailability,
  setAvailability,
  listBookings,
  bookClosing,
  setterQueue,
  queueSetterNudges,
  getStatus,
};
