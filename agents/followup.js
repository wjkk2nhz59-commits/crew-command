// Station 7 — FOLLOW-UP AGENT
// Single job: own every prospect who didn't move — the non-responses, the
// demo no-shows, the VIEWED_NO_BOOKs, and Closing's NOT_YETs — and re-touch
// them on schedule until they move, book, or say a hard no. Then stop,
// gracefully, forever. Nothing else. This agent never demos, never closes,
// never activates anyone.
//
// *** ENGINE + RECORDS ONLY — NOTHING IS SENT ***
// Same discipline as Stations 3–6: LIVE_SENDS_ENABLED is hard-coded false in
// agents/outreach.js and there is no live send path anywhere in this build.
// This module deliberately builds NO second sender: every touch is built by
// Station 3's channel adapters, gated by Station 3's template draft gate
// (an unapproved template blocks the touch — counted, never logged as
// sent), recorded into Station 3's GLOBAL LOG (the dedupe source of truth),
// and call touches count against the same DAILY_CALL_CAP read off that log.
//
// PERMANENT EXIT (Closing's LOST stamp): the record gets exactly ONE
// gracious exit touch (its own DRAFT template behind the same gate) and is
// then EXCLUDED from every queue and every run, forever. Repeated runs show
// it as EXITED with zero further touches.
'use strict';

const outreach = require('./outreach');
const demo = require('./demo');
const closing = require('./closing');

// ---------------------------------------------------------------------------
// CADENCE — readable configuration. Per reason: the anchor the offsets are
// measured from, the day offsets of each touch, and the channel + template
// for each touch (parallel to offsetsDays). Change a day, a channel, or a
// template here and the engine's behavior changes. When the last offset is
// used, the cadence is EXHAUSTED: the prospect goes DORMANT and a final
// long-cycle re-check date (DORMANT_RECHECK_DAYS out) is stored — nothing
// more is ever scheduled by this agent.
// ---------------------------------------------------------------------------

const DORMANT_RECHECK_DAYS = 90;

const CADENCE = {
  NO_RESPONSE: {
    label: 'Outreach sequence completed, no reply',
    anchor: 'date the Station 3 sequence completed (last sequence step in the global log)',
    offsetsDays: [3, 7, 14, 30],
    touches: [
      { channel: 'text', templateId: 'followup-noresponse-text-v1' },
      { channel: 'email', templateId: 'followup-noresponse-email-v1' },
      { channel: 'text', templateId: 'followup-noresponse-text2-v1' },
      { channel: 'call', templateId: 'followup-noresponse-call-v1' },
    ],
  },
  VIEWED_NO_BOOK: {
    label: 'Saw the demo, did not book',
    anchor: 'date the demo was viewed',
    offsetsDays: [1, 3, 7],
    touches: [
      { channel: 'text', templateId: 'followup-viewed-text-v1' },
      { channel: 'email', templateId: 'followup-viewed-email-v1' },
      { channel: 'call', templateId: 'followup-viewed-call-v1' },
    ],
  },
  NOT_YET: {
    label: 'Closing Agent NOT_YET — re-touch on the stored date, never before',
    anchor: 'the re-touch date stored by the Closing Agent (prospect.closing.notYet.retouchDate)',
    offsetsDays: [0, 14, 30],
    touches: [
      { channel: 'text', templateId: 'followup-notyet-text-v1' },
      { channel: 'email', templateId: 'followup-notyet-email-v1' },
      { channel: 'call', templateId: 'followup-notyet-call-v1' },
    ],
  },
  NO_SHOW: {
    label: 'Booked closing call, session never started',
    anchor: 'date of the booked slot',
    offsetsDays: [1, 3, 7],
    touches: [
      { channel: 'text', templateId: 'followup-noshow-text-v1' },
      { channel: 'email', templateId: 'followup-noshow-email-v1' },
      { channel: 'call', templateId: 'followup-noshow-call-v1' },
    ],
  },
};

// The ONE gracious exit touch for a permanent exit (Closing LOST). Its own
// template, behind the same draft gate. After it is recorded the record is
// EXITED and no queue or run ever touches it again.
const EXIT_TOUCH = { channel: 'text', templateId: 'followup-exit-text-v1', stepKey: 'followup-exit' };

// ---------------------------------------------------------------------------
// FOLLOW-UP TEMPLATES — seed drafts, stored in the OUTREACH template store
// (one store, one draft gate), all starting DRAFT. None of this copy is
// usable until James approves the exact draft via the Station 3 approve
// endpoint. Copy discipline (inherited): gracious, no pressure, an easy
// permanent out in every touch, honest AI answer if asked.
// Placeholders: {{company}} {{owner}} {{trade}} {{city}}
// ---------------------------------------------------------------------------

const FOLLOWUP_TEMPLATES = [
  {
    id: 'followup-noresponse-text-v1', channel: 'text', name: 'Follow-up text v1 — no response (day 3)',
    subject: null,
    body: 'Hi {{owner}} — SiteShift crew, one quiet follow-up. The 1-minute {{company}} demo (your own name and numbers, the crew answering + booking) is still here if you want it. Reply YES and I\'ll send it; reply STOP and we\'re done for good.',
  },
  {
    id: 'followup-noresponse-email-v1', channel: 'email', name: 'Follow-up email v1 — no response (day 7)',
    subject: '{{company}} — still holding your demo',
    body: 'Hi {{owner}},\n\nNo pressure at all — just closing the loop properly. We built a short demo on {{company}}\'s own name and numbers: our crew of AI agents answering a call in your name, qualifying the job, and booking it.\n\nSay the word and I\'ll send it. Say no and I\'ll close the file — no more touches either way.\n\n— SiteShift crew',
  },
  {
    id: 'followup-noresponse-text2-v1', channel: 'text', name: 'Follow-up text v2 — no response (day 14)',
    subject: null,
    body: '{{owner}}, last-but-one from the SiteShift crew. If missed calls at {{company}} aren\'t a problem, ignore this and we\'ll fade out. If they are, the demo takes 1 minute. Reply STOP to end.',
  },
  {
    id: 'followup-noresponse-call-v1', channel: 'call', name: 'Follow-up call script v1 — no response (day 30)',
    subject: null,
    body: 'OPENING: "Hi {{owner}}, SiteShift crew — this is our last scheduled call about the {{company}} demo. It\'s one minute, your own numbers, the crew answering in your name and booking a job. Worth sending? If yes, it\'s on its way. If no, I\'ll close the file today and you won\'t hear from us again. IF ASKED IF YOU ARE AI: answer honestly — yes, an AI assistant. IF NO: thank them, end the call, mark a hard no."',
  },
  {
    id: 'followup-viewed-text-v1', channel: 'text', name: 'Follow-up text v1 — viewed, no book (day 1)',
    subject: null,
    body: 'Hi {{owner}} — saw you took a look at the {{company}} demo. The next step is one short closing call where we walk the agreement line by line. Want me to hold a time? Reply STOP to end.',
  },
  {
    id: 'followup-viewed-email-v1', channel: 'email', name: 'Follow-up email v1 — viewed, no book (day 3)',
    subject: '{{company}} — the demo you watched, and the one step after it',
    body: 'Hi {{owner}},\n\nYou watched the {{company}} demo — so you\'ve seen the crew answer in your name and book the job on your own numbers. What\'s left is a short closing call: the flat price, the terms, the agreement walked through line by line, nothing else.\n\nReply with a time that suits you and I\'ll hold it. Not for you? Say so and I\'ll close the file graciously.\n\n— SiteShift crew',
  },
  {
    id: 'followup-viewed-call-v1', channel: 'call', name: 'Follow-up call script v1 — viewed, no book (day 7)',
    subject: null,
    body: 'OPENING: "Hi {{owner}}, SiteShift crew — you watched the {{company}} demo last week, so I\'m checking in once. The closing call is short: flat price, terms, the agreement line by line. Shall we book it? If it\'s a no, say so plainly and I\'ll close the file with no hard feelings. IF ASKED IF YOU ARE AI: answer honestly — yes, an AI assistant, part of the crew the demo showed."',
  },
  {
    id: 'followup-notyet-text-v1', channel: 'text', name: 'Follow-up text v1 — not yet (on the agreed re-touch date)',
    subject: null,
    body: 'Hi {{owner}} — SiteShift crew, checking back on the day we agreed, as promised. The {{company}} demo is still up and the flat price hasn\'t moved. Ready for the short closing call, or should we set a new date? Reply STOP to end.',
  },
  {
    id: 'followup-notyet-email-v1', channel: 'email', name: 'Follow-up email v1 — not yet (+14 days)',
    subject: '{{company}} — checking back, as agreed',
    body: 'Hi {{owner}},\n\nAs promised on our closing call, I\'m checking back once. Nothing has changed on our side: the same flat price, the same terms, and nothing starts until an ACH is verified posted.\n\nIf the timing works now, reply and we\'ll book the short call. If not, tell me a better date — or tell me no, and I\'ll close the file.\n\n— SiteShift crew',
  },
  {
    id: 'followup-notyet-call-v1', channel: 'call', name: 'Follow-up call script v1 — not yet (+30 days)',
    subject: null,
    body: 'OPENING: "Hi {{owner}}, SiteShift crew — the check-back we agreed on. The {{company}} demo is still your own numbers, and the price is the same flat number as before. Is now the time for the short closing call? If yes, we book it. If no, I\'ll close the file today — no hard feelings, no more calls. IF ASKED IF YOU ARE AI: answer honestly — yes, an AI assistant."',
  },
  {
    id: 'followup-noshow-text-v1', channel: 'text', name: 'Follow-up text v1 — no-show (day 1)',
    subject: null,
    body: 'Hi {{owner}} — we had a closing call booked for {{company}} and missed each other. No harm done. Want me to hold a new time? Reply with a better one, or STOP to end.',
  },
  {
    id: 'followup-noshow-email-v1', channel: 'email', name: 'Follow-up email v1 — no-show (day 3)',
    subject: '{{company}} — rebooking the closing call',
    body: 'Hi {{owner}},\n\nWe missed the closing call we had booked — these things happen on a job site. The offer stands exactly as it was: flat price, agreement walked through line by line, nothing starts until an ACH posts.\n\nReply with a time that suits you better and I\'ll rebook it. If you\'ve decided against it, just say so and I\'ll close the file.\n\n— SiteShift crew',
  },
  {
    id: 'followup-noshow-call-v1', channel: 'call', name: 'Follow-up call script v1 — no-show (day 7)',
    subject: null,
    body: 'OPENING: "Hi {{owner}}, SiteShift crew — we missed our closing call, so I\'m doing the polite thing and asking once: shall we rebook it? Same short call, same flat price. If yes, I\'ll hold a time now. If no, I\'ll close the {{company}} file today. IF ASKED IF YOU ARE AI: answer honestly — yes, an AI assistant."',
  },
  {
    id: 'followup-exit-text-v1', channel: 'text', name: 'Follow-up EXIT text v1 — the one gracious exit (permanent)',
    subject: null,
    body: 'Hi {{owner}} — SiteShift crew, closing the {{company}} file as promised. Thank you for your time; we won\'t contact you again. If missed calls ever become a problem down the road, you know where to find us. All the best.',
  },
];

// ---------------------------------------------------------------------------
// State — follow-up bookkeeping lives under state.followup (counters only;
// the touches themselves live in the outreach global log) and per-prospect
// under prospect.followup, created lazily so older state files keep working.
// ---------------------------------------------------------------------------

function ensureFollowupState(state) {
  if (!state.followup || typeof state.followup !== 'object') {
    state.followup = { seq: 0 };
  }
  if (typeof state.followup.seq !== 'number') state.followup.seq = 0;
  // Seed the follow-up templates into the OUTREACH template store (one
  // store, one draft gate) — never overwriting an edited/approved one.
  const o = outreach.ensureOutreachState(state);
  for (const t of FOLLOWUP_TEMPLATES) {
    if (!o.templates.some((x) => x.id === t.id)) {
      o.templates.push({ ...t, status: 'DRAFT', approvedAt: null, updatedAt: new Date().toISOString() });
    }
  }
  return state.followup;
}

function prospectFollowup(prospect) {
  if (!prospect.followup || typeof prospect.followup !== 'object') {
    prospect.followup = {
      reason: null, touchCount: 0, touches: [],
      lastTouchAt: null, nextTouchDue: null,
      status: 'QUEUED', // QUEUED | DORMANT | EXITED
      dormantAt: null, recheckDate: null,
      exitedAt: null, exitTouchLogId: null,
    };
  }
  const pf = prospect.followup;
  if (!Array.isArray(pf.touches)) pf.touches = [];
  if (typeof pf.touchCount !== 'number') pf.touchCount = pf.touches.length;
  return pf;
}

function noteProspect(prospect, note) {
  if (!Array.isArray(prospect.log)) prospect.log = [];
  prospect.log.push({ at: new Date().toISOString(), agent: 'followup', note });
}

// ---------------------------------------------------------------------------
// Date helpers — all cadence math is on YYYY-MM-DD strings (UTC), the same
// convention Station 3's log dates use.
// ---------------------------------------------------------------------------

function addDays(dateStr, days) {
  const d = new Date(`${dateStr}T00:00:00.000Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function dateOf(iso) { return iso ? String(iso).slice(0, 10) : null; }

// ---------------------------------------------------------------------------
// REASON DETECTION — why a prospect belongs to this agent, read off the
// records the earlier stations left. Movement removes a prospect naturally:
// a recorded response flips outreach.replied and moves the stage, a booking
// clears VIEWED_NO_BOOK and moves the stage, a started closing session
// kills the NO_SHOW, a WON leaves the pipeline entirely.
// ---------------------------------------------------------------------------

function sequenceCompletedDate(state, prospect) {
  const o = outreach.ensureOutreachState(state);
  const keys = new Set(outreach.DEFAULT_SEQUENCE.map((s) => s.key));
  const entries = o.log.filter((e) => e.prospectId === prospect.id && keys.has(e.stepKey) && e.status !== 'QUEUED_CAP');
  if (!entries.length) return null;
  // The completion date is the run date of the final sequence step.
  return entries.map((e) => e.date).sort().slice(-1)[0];
}

function detectReason(state, prospect, today) {
  if (prospect.optOut || prospect.doNotContact) return null;
  const pf = prospectFollowup(prospect);
  if (pf.status === 'EXITED' || pf.status === 'DORMANT') return null;

  const pc = prospect.closing && typeof prospect.closing === 'object' ? prospect.closing : null;

  // NOT_YET — Closing routed the record here with a stored re-touch date.
  if (prospect.stage === 'followup' && pc && pc.notYet && !pc.permanentExit) {
    return { reason: 'NOT_YET', anchorDate: pc.notYet.retouchDate };
  }

  // NO_SHOW — a Station 4 booking exists, its slot time has passed, and no
  // closing session was ever started for the prospect.
  if (prospect.stage === 'closer') {
    const d = demo.ensureDemoState(state);
    const booking = d.bookings.find((b) => b.prospectId === prospect.id && b.status === 'BOOKED');
    const c = closing.ensureClosingState(state);
    const hasSession = c.sessions.some((s) => s.prospectId === prospect.id);
    if (booking && !hasSession && dateOf(booking.slotAt) < today) {
      return { reason: 'NO_SHOW', anchorDate: dateOf(booking.slotAt) };
    }
    return null;
  }

  // VIEWED_NO_BOOK — responded, saw the demo, never booked (Station 4 flag).
  if (prospect.stage === 'demo') {
    const pd = demo.prospectDemo(prospect);
    if (pd.flags.includes('VIEWED_NO_BOOK') && !pd.booked) {
      return { reason: 'VIEWED_NO_BOOK', anchorDate: dateOf(pd.viewedAt) };
    }
    return null;
  }

  // NO_RESPONSE — Station 3's sequence ran to completion and nobody replied.
  if (prospect.stage === 'outreach' && prospect.outreach && prospect.outreach.status === 'SEQUENCE_COMPLETE' && !prospect.outreach.replied) {
    return { reason: 'NO_RESPONSE', anchorDate: sequenceCompletedDate(state, prospect) };
  }

  return null;
}

function isPermanentExit(prospect) {
  const pc = prospect.closing && typeof prospect.closing === 'object' ? prospect.closing : null;
  return !!(pc && pc.permanentExit && pc.permanentExit.flag);
}

// ---------------------------------------------------------------------------
// QUEUE — every prospect needing follow-up, with its reason, anchor, touch
// count, and next due date. Permanent-exit records awaiting their one exit
// touch are reported separately (exitPending); EXITED and DORMANT records
// are never in the queue.
// ---------------------------------------------------------------------------

function buildQueue(state, today) {
  ensureFollowupState(state);
  const date = today || new Date().toISOString().slice(0, 10);
  const queue = [];
  const exitPending = [];

  for (const prospect of state.prospects) {
    const pf = prospectFollowup(prospect);

    if (isPermanentExit(prospect) && !prospect.optOut && !prospect.doNotContact) {
      if (pf.status !== 'EXITED') {
        exitPending.push({
          prospectId: prospect.id, company: prospect.company, owner: prospect.owner || '',
          reason: 'PERMANENT_EXIT', stage: prospect.stage,
          exitReason: prospect.closing.permanentExit.reason || '',
        });
      }
      continue;
    }

    const detected = detectReason(state, prospect, date);
    if (!detected) continue;
    const cadence = CADENCE[detected.reason];
    pf.reason = detected.reason;

    if (pf.touchCount >= cadence.touches.length) {
      // Defensive: cadence already exhausted — dormant, never queued again.
      if (pf.status !== 'DORMANT') {
        pf.status = 'DORMANT';
        pf.dormantAt = pf.dormantAt || date;
        pf.recheckDate = pf.recheckDate || addDays(date, DORMANT_RECHECK_DAYS);
        pf.nextTouchDue = null;
      }
      continue;
    }

    pf.nextTouchDue = addDays(detected.anchorDate, cadence.offsetsDays[pf.touchCount]);
    queue.push({
      prospectId: prospect.id,
      company: prospect.company,
      owner: prospect.owner || '',
      stage: prospect.stage,
      reason: detected.reason,
      anchorDate: detected.anchorDate,
      touchCount: pf.touchCount,
      cadenceTotal: cadence.touches.length,
      nextTouch: { ...cadence.touches[pf.touchCount] },
      nextTouchDue: pf.nextTouchDue,
      due: date >= pf.nextTouchDue,
    });
  }

  return { queue, exitPending };
}

// ---------------------------------------------------------------------------
// LOG — touches are recorded into Station 3's global log (the dedupe source
// of truth) under 'followup-' stepKeys, via Station 3's channel adapters.
// ---------------------------------------------------------------------------

function appendOutreachLog(state, entry) {
  const o = outreach.ensureOutreachState(state);
  o.seq += 1;
  const full = { id: `out-${o.seq}`, at: new Date().toISOString(), via: 'followup', agent: 'followup', ...entry };
  o.log.push(full);
  return full;
}

function findLogEntry(state, prospectId, stepKey) {
  const o = outreach.ensureOutreachState(state);
  return o.log.find((e) => e.prospectId === prospectId && e.stepKey === stepKey) || null;
}

function stepKeyFor(reason, touchIndex) {
  return `followup-${reason.toLowerCase().replace(/_/g, '-')}-${touchIndex + 1}`;
}

// Records one touch outcome on the prospect: advances the cadence, and on
// the final cadence touch stamps DORMANT + the 90-day re-check date.
function settleTouch(state, prospect, entry, cadence, anchorDate, date) {
  const pf = prospectFollowup(prospect);
  pf.touchCount += 1;
  pf.lastTouchAt = date;
  pf.touches.push({ stepKey: entry.stepKey, logId: entry.id, status: entry.status, at: date });
  if (pf.touchCount >= cadence.touches.length) {
    pf.status = 'DORMANT';
    pf.dormantAt = date;
    pf.recheckDate = addDays(date, DORMANT_RECHECK_DAYS);
    pf.nextTouchDue = null;
    noteProspect(prospect, `Follow-Up cadence exhausted (${pf.reason}, ${pf.touchCount} touches) — DORMANT. Final long-cycle re-check date stored: ${pf.recheckDate}. No further touches are scheduled.`);
    return true;
  }
  pf.nextTouchDue = addDays(anchorDate, cadence.offsetsDays[pf.touchCount]);
  return false;
}

// ---------------------------------------------------------------------------
// THE RUN — dry-run only. Order:
//   1. Permanent exits: the ONE gracious exit touch per LOST record (behind
//      the draft gate), then the record is EXITED forever. Already-EXITED
//      records are reported as EXITED with zero touches, every run.
//   2. Due queue entries only (nextTouchDue <= run date): the NEXT cadence
//      touch per prospect — template gate first (blocked = counted, never
//      logged), channel target check (SKIPPED is logged, Station 3 style),
//      call cap (QUEUED_CAP is logged with its payload ready and retried
//      first by a later run), otherwise the payload is built by Station 3's
//      adapter and recorded DRY_RUN_RECORDED.
// A prospect whose response is recorded (Station 4 intake) or who books
// leaves the queue by the detection rules above — permanently.
// ---------------------------------------------------------------------------

function runFollowup(state, options = {}) {
  if (options.dryRun === false || outreach.LIVE_SENDS_ENABLED) {
    return { error: 'LIVE_SENDS_DISABLED', message: 'Station 7 is dry-run only in this build. No live sends exist.' };
  }
  ensureFollowupState(state);
  const date = options.date || new Date().toISOString().slice(0, 10);
  const o = outreach.ensureOutreachState(state);

  const result = {
    dryRun: true,
    date,
    recorded: [],
    queued: [],
    blocked: [],
    skipped: [],
    duplicates: [],
    exited: [],
    dormant: [],
    notDue: 0,
    callsToday: 0,
    cap: outreach.DAILY_CALL_CAP,
  };

  let callsToday = outreach.callsRecordedOn(state, date);

  // --- 1. Permanent exits -------------------------------------------------
  for (const prospect of state.prospects) {
    if (!isPermanentExit(prospect) || prospect.optOut || prospect.doNotContact) continue;
    const pf = prospectFollowup(prospect);
    if (pf.status === 'EXITED') {
      result.exited.push({ prospectId: prospect.id, company: prospect.company, status: 'EXITED', touchesThisRun: 0, note: 'Already exited — zero further touches, forever.' });
      continue;
    }
    const template = outreach.findTemplate(state, EXIT_TOUCH.templateId);
    if (!template) { result.blocked.push({ prospectId: prospect.id, stepKey: EXIT_TOUCH.stepKey, reason: 'TEMPLATE_MISSING', templateId: EXIT_TOUCH.templateId }); continue; }
    if (template.status !== 'APPROVED') { result.blocked.push({ prospectId: prospect.id, stepKey: EXIT_TOUCH.stepKey, reason: 'TEMPLATE_NOT_APPROVED', templateId: EXIT_TOUCH.templateId }); continue; }

    let entry = findLogEntry(state, prospect.id, EXIT_TOUCH.stepKey);
    if (!entry) {
      if (!outreach.phoneE164(prospect)) {
        entry = appendOutreachLog(state, { date, prospectId: prospect.id, company: prospect.company, stepKey: EXIT_TOUCH.stepKey, stepDay: null, channel: EXIT_TOUCH.channel, templateId: EXIT_TOUCH.templateId, status: 'SKIPPED', reason: 'NO_PHONE', payload: null });
        result.skipped.push({ prospectId: prospect.id, stepKey: EXIT_TOUCH.stepKey, reason: 'NO_PHONE', logId: entry.id });
      } else {
        const payload = outreach.adapters[EXIT_TOUCH.channel].buildPayload(prospect, template);
        entry = appendOutreachLog(state, { date, prospectId: prospect.id, company: prospect.company, stepKey: EXIT_TOUCH.stepKey, stepDay: null, channel: EXIT_TOUCH.channel, templateId: EXIT_TOUCH.templateId, status: 'DRY_RUN_RECORDED', reason: null, payload });
        result.recorded.push(entry.id);
      }
    } else {
      result.duplicates.push({ prospectId: prospect.id, stepKey: EXIT_TOUCH.stepKey, reason: 'ALREADY_IN_LOG' });
    }
    pf.status = 'EXITED';
    pf.exitedAt = date;
    pf.exitTouchLogId = entry.id;
    pf.nextTouchDue = null;
    noteProspect(prospect, `Follow-Up Agent: the ONE gracious exit touch recorded (${EXIT_TOUCH.stepKey}, ${entry.status}) [DRY-RUN — nothing sent]. Record is EXITED — excluded from every queue and run, forever.`);
    result.exited.push({ prospectId: prospect.id, company: prospect.company, status: 'EXITED', touchesThisRun: entry.status === 'DRY_RUN_RECORDED' ? 1 : 0, logId: entry.id });
  }

  // --- 2. Due cadence touches ---------------------------------------------
  const { queue } = buildQueue(state, date);
  for (const item of queue) {
    if (!item.due) { result.notDue += 1; continue; }
    const prospect = state.prospects.find((p) => p.id === item.prospectId);
    const cadence = CADENCE[item.reason];
    const touchIndex = item.touchCount;
    const touch = cadence.touches[touchIndex];
    const stepKey = stepKeyFor(item.reason, touchIndex);

    // Dedupe — the global log is the source of truth.
    const existing = findLogEntry(state, prospect.id, stepKey);
    if (existing && (existing.status === 'DRY_RUN_RECORDED' || existing.status === 'SKIPPED')) {
      result.duplicates.push({ prospectId: prospect.id, stepKey, reason: 'ALREADY_IN_LOG' });
      continue;
    }

    const template = outreach.findTemplate(state, touch.templateId);
    if (!template) { result.blocked.push({ prospectId: prospect.id, stepKey, reason: 'TEMPLATE_MISSING', templateId: touch.templateId }); continue; }
    if (template.status !== 'APPROVED') { result.blocked.push({ prospectId: prospect.id, stepKey, reason: 'TEMPLATE_NOT_APPROVED', templateId: touch.templateId }); continue; }

    // A QUEUED_CAP entry from an earlier run is retried first: if the cap
    // has room today, the same entry flips to recorded — never duplicated.
    if (existing && existing.status === 'QUEUED_CAP') {
      if (callsToday >= outreach.DAILY_CALL_CAP) {
        result.queued.push({ prospectId: prospect.id, stepKey, logId: existing.id, reason: existing.reason });
        continue;
      }
      existing.status = 'DRY_RUN_RECORDED';
      existing.date = date;
      existing.note = 'Was QUEUED_CAP (daily call cap reached); recorded on retry by the Follow-Up Agent this run.';
      callsToday += 1;
      result.recorded.push(existing.id);
      noteProspect(prospect, `Follow-up touch ${stepKey} (${item.reason}, ${touch.channel}) — recorded on cap retry [DRY-RUN — nothing sent].`);
      if (settleTouch(state, prospect, existing, cadence, item.anchorDate, date)) result.dormant.push({ prospectId: prospect.id, company: prospect.company, recheckDate: prospectFollowup(prospect).recheckDate });
      continue;
    }

    // Channel target check (SKIPPED is logged — it is also the dedupe
    // marker for this touch, exactly as Station 3 treats it).
    if ((touch.channel === 'call' || touch.channel === 'text') && !outreach.phoneE164(prospect)) {
      const entry = appendOutreachLog(state, { date, prospectId: prospect.id, company: prospect.company, stepKey, stepDay: cadence.offsetsDays[touchIndex], channel: touch.channel, templateId: touch.templateId, status: 'SKIPPED', reason: 'NO_PHONE', payload: null });
      result.skipped.push({ prospectId: prospect.id, stepKey, reason: 'NO_PHONE', logId: entry.id });
      noteProspect(prospect, `Follow-up touch ${stepKey} (${item.reason}, ${touch.channel}) SKIPPED — NO_PHONE.`);
      if (settleTouch(state, prospect, entry, cadence, item.anchorDate, date)) result.dormant.push({ prospectId: prospect.id, company: prospect.company, recheckDate: prospectFollowup(prospect).recheckDate });
      continue;
    }
    if (touch.channel === 'email' && !prospect.email) {
      const entry = appendOutreachLog(state, { date, prospectId: prospect.id, company: prospect.company, stepKey, stepDay: cadence.offsetsDays[touchIndex], channel: touch.channel, templateId: touch.templateId, status: 'SKIPPED', reason: 'NO_EMAIL', payload: null });
      result.skipped.push({ prospectId: prospect.id, stepKey, reason: 'NO_EMAIL', logId: entry.id });
      noteProspect(prospect, `Follow-up touch ${stepKey} (${item.reason}, ${touch.channel}) SKIPPED — NO_EMAIL.`);
      if (settleTouch(state, prospect, entry, cadence, item.anchorDate, date)) result.dormant.push({ prospectId: prospect.id, company: prospect.company, recheckDate: prospectFollowup(prospect).recheckDate });
      continue;
    }

    // Call cap — shared with the whole crew, read off the same log.
    if (touch.channel === 'call' && callsToday >= outreach.DAILY_CALL_CAP) {
      const entry = appendOutreachLog(state, { date, prospectId: prospect.id, company: prospect.company, stepKey, stepDay: cadence.offsetsDays[touchIndex], channel: touch.channel, templateId: touch.templateId, status: 'QUEUED_CAP', reason: `DAILY_CALL_CAP_${outreach.DAILY_CALL_CAP}_REACHED`, payload: outreach.adapters.call.buildPayload(prospect, template) });
      result.queued.push({ prospectId: prospect.id, stepKey, logId: entry.id, reason: entry.reason });
      noteProspect(prospect, `Follow-up touch ${stepKey} (${item.reason}, call) QUEUED_CAP — daily call cap reached; payload ready, retried by the next run.`);
      continue;
    }

    // Record the dry-run touch with its full payload.
    const payload = outreach.adapters[touch.channel].buildPayload(prospect, template);
    const entry = appendOutreachLog(state, { date, prospectId: prospect.id, company: prospect.company, stepKey, stepDay: cadence.offsetsDays[touchIndex], channel: touch.channel, templateId: touch.templateId, status: 'DRY_RUN_RECORDED', reason: null, payload });
    if (touch.channel === 'call') callsToday += 1;
    result.recorded.push(entry.id);
    noteProspect(prospect, `Follow-up touch ${stepKey} (${item.reason}, ${touch.channel}, cadence day ${cadence.offsetsDays[touchIndex]}) recorded [DRY-RUN — nothing sent].`);
    if (settleTouch(state, prospect, entry, cadence, item.anchorDate, date)) {
      result.dormant.push({ prospectId: prospect.id, company: prospect.company, recheckDate: prospectFollowup(prospect).recheckDate });
    }
  }

  result.callsToday = outreach.callsRecordedOn(state, date);
  result.callsRemaining = Math.max(0, outreach.DAILY_CALL_CAP - result.callsToday);
  return result;
}

// ---------------------------------------------------------------------------
// Status
// ---------------------------------------------------------------------------

function getStatus(state, today) {
  ensureFollowupState(state);
  const date = today || new Date().toISOString().slice(0, 10);
  const { queue, exitPending } = buildQueue(state, date);
  const o = outreach.ensureOutreachState(state);
  const byReason = {};
  for (const reason of Object.keys(CADENCE)) byReason[reason] = queue.filter((q) => q.reason === reason).length;
  const followupEntries = o.log.filter((e) => typeof e.stepKey === 'string' && e.stepKey.startsWith('followup-'));
  return {
    dryRunOnly: true,
    liveSendsEnabled: outreach.LIVE_SENDS_ENABLED,
    date,
    queueCount: queue.length,
    queueByReason: byReason,
    dueCount: queue.filter((q) => q.due).length,
    exitPending: exitPending.length,
    touchesRecorded: followupEntries.filter((e) => e.status === 'DRY_RUN_RECORDED').length,
    touchesSkipped: followupEntries.filter((e) => e.status === 'SKIPPED').length,
    touchesQueuedCap: followupEntries.filter((e) => e.status === 'QUEUED_CAP').length,
    dormantCount: state.prospects.filter((p) => prospectFollowup(p).status === 'DORMANT').length,
    exitedCount: state.prospects.filter((p) => prospectFollowup(p).status === 'EXITED').length,
    cadence: CADENCE,
    exitTouch: EXIT_TOUCH,
    dormantRecheckDays: DORMANT_RECHECK_DAYS,
  };
}

module.exports = {
  CADENCE,
  EXIT_TOUCH,
  FOLLOWUP_TEMPLATES,
  DORMANT_RECHECK_DAYS,
  ensureFollowupState,
  prospectFollowup,
  addDays,
  buildQueue,
  runFollowup,
  getStatus,
};
