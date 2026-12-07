// Station 5 — CLOSING AGENT
// Single job: run the closing conversation for prospects BOOKED at the
// closer stage (Station 4 booked the call) and CLOSE them. This agent
// replaces James in the closing seat — James does not close in this model.
// Nothing else. This agent never prospects, never demos, never activates
// anyone (Station 6 verifies the posted ACH and onboards).
//
// *** ENGINE + RECORDS ONLY — NOTHING IS SENT ***
// Same discipline as Stations 3–4: LIVE_SENDS_ENABLED is hard-coded false in
// agents/outreach.js and there is no live send path anywhere in this build.
// A "session" is a record, an "agreement sent" is a generated payload logged
// on the record — nothing is transmitted to any person, ever, in this build.
//
// DISCIPLINE (James's stamped record — not negotiable in code):
//   - The price is presented as ONE FLAT NUMBER SET — the number, not an
//     opening bid. The data model carries NO negotiation fields: no
//     discount, no counter-offer, no floor, no range. Nothing to haggle
//     with exists in the payload, so the agent cannot haggle.
//   - The ceiling is used once and framed as final (in the approved price
//     objection answer — the only place it appears).
//   - Assignment is disclosed UP FRONT: the offer payload and the agreement
//     payload both carry the disclosure that the agreement may be assigned,
//     with the client's price and terms unchanged.
//   - If asked directly whether it is AI/a robot, the answer is honest —
//     and that answer lives in the objection library like every other one.
//   - Objections are answered ONLY from the approved library. The library
//     lives in Station 3's template store behind the SAME draft gate: an
//     answer that is not APPROVED cannot be used. The session records
//     OBJECTION_UNANSWERED and the prospect routes to NOT_YET (Follow-Up
//     Agent's queue) — the agent NEVER improvises an answer.
'use strict';

const outreach = require('./outreach');
const demo = require('./demo');

// ---------------------------------------------------------------------------
// PRICING — readable config at the top of the module.
// ONE price only: James's STAMPED SiteShift ticket (PRINT — his record).
// The unstamped crew-bundle proposal ($2,499 + $999/mo) was REMOVED from
// this system entirely at James's order (2026-12-06): it lives only in the
// blueprint document. If James stamps a crew price, it is added here as a
// new line by hand — never carried as a dormant proposal.
// ---------------------------------------------------------------------------

const PRICING = {
  currency: 'USD',
  includeUnstampedProposal: false,
  lines: [
    {
      id: 'siteshift',
      name: 'SiteShift website — setup + first month',
      setup: 1999,
      monthly: 399,
      label: 'PRINT',
      stamp: 'STAMPED — James\'s SiteShift ticket ($1,999 install + $399/mo)',
      presentable: true,
    },
  ],
  terms: {
    paymentMethod: 'ACH bank-to-bank push ONLY. No PayPal, no card, no processor middleman.',
    paymentInstructions: 'ACH instructions for People\'s Choice Properties LLC (Lili account) are provided to the client with the agreement package. Account and routing numbers are NOT stored in this system and never appear in any payload.',
    workBegins: 'Work begins only when the ACH payment is verified POSTED in Lili — the client\'s word or a screenshot is not verification.',
    goLiveClock: 'The 48-hour go-live clock starts at verified posting, not at signing.',
    assignmentDisclosure: 'Disclosed up front: this agreement may be assigned to a partner/investor in our group. The client\'s price and terms do not change if it is assigned.',
  },
};

// ---------------------------------------------------------------------------
// SESSION STATES — OPEN -> PRESENTED -> OBJECTIONS -> AGREEMENT_SENT ->
// WON / LOST / NOT_YET. Every transition is logged on the session AND on the
// prospect record.
// ---------------------------------------------------------------------------

const SESSION_STATES = ['OPEN', 'PRESENTED', 'OBJECTIONS', 'AGREEMENT_SENT', 'WON', 'LOST', 'NOT_YET'];
const TERMINAL_STATES = ['WON', 'LOST', 'NOT_YET'];

// NOT_YET default re-touch: days from the outcome until the Follow-Up Agent
// may re-touch. Config, not code.
const NOT_YET_RETOUCH_DAYS = 3;

// ---------------------------------------------------------------------------
// OBJECTION LIBRARY — approved answers ONLY. Stored in Station 3's template
// store (one store, one draft gate), all starting DRAFT. An answer is usable
// in a session only after it is APPROVED via the Station 3 approve endpoint
// (POST /api/outreach/templates/:id/approve). Editing one reverts it to
// DRAFT (Station 3's rule) and it becomes unusable again until re-approved.
// Copy discipline: flat price stated as the number, no haggle-inviting
// language, the ceiling framed once as final, honest AI answer.
// Placeholders: {{company}} {{owner}} {{trade}} {{city}}
// ---------------------------------------------------------------------------

const OBJECTION_LIBRARY = [
  {
    key: 'price',
    id: 'objection-price-v1',
    channel: 'call',
    name: 'Objection answer — price (Closing Agent)',
    triggers: ['too expensive', 'price', 'cost', 'cheaper', 'discount', 'lower'],
    body:
      'ANSWER (price): "It\'s nineteen ninety-nine to set it up, and three ninety-nine a month after that. And that\'s the number — it\'s not a starting point, there\'s no haggling built into it, and it\'s the same flat price every company your size pays. ' +
      'It\'s not going up, and I can\'t bring it down — that\'s the final figure. ' +
      'And honestly, what it\'s got to beat isn\'t somebody else\'s quote — it\'s the calls {{company}} is missing right now, which your own demo already priced out on your own numbers. ' +
      'If it doesn\'t work for you, just say so — I\'ll close the file, no hard feelings, no follow-up calls."',
  },
  {
    key: 'think',
    id: 'objection-think-v1',
    channel: 'call',
    name: 'Objection answer — "need to think about it" (Closing Agent)',
    triggers: ['think about it', 'think it over', 'sleep on it', 'not sure'],
    body:
      'ANSWER (think about it): "Yeah, take your time — really. The demo\'s staying up, and it\'s your own numbers on it, so start there. ' +
      'Two quick things while you\'re thinking it over: the price is flat, it\'s not changing either way, and nothing starts until your ACH actually posts — so thinking it over costs you nothing and commits you to nothing. ' +
      'I\'ll check back just the once, on whatever day we agree on right now. And if it\'s a no then, it\'s a no — one gracious close and we\'re done."',
  },
  {
    key: 'send-info',
    id: 'objection-send-info-v1',
    channel: 'call',
    name: 'Objection answer — "send me info" (Closing Agent)',
    triggers: ['send me info', 'send information', 'email me', 'send me something'],
    body:
      'ANSWER (send me info): "Honestly? The demo kinda is the info — it\'s a minute long, it\'s {{company}}\'s own name and numbers, and you\'ve already seen it. ' +
      'A brochure would just be our numbers about somebody else\'s business. Everything else lives in the agreement itself — the flat price, the terms, the ACH instructions. ' +
      'If you want, I\'ll walk the agreement with you line by line right now — that\'s the real info. If not, no problem — I\'ll mark it a not-yet and check back the once."',
  },
  {
    key: 'robot',
    id: 'objection-robot-v1',
    channel: 'call',
    name: 'Objection answer — "are you a robot / AI?" (Closing Agent)',
    triggers: ['robot', 'are you ai', 'are you a computer', 'real person', 'bot'],
    body:
      'ANSWER (are you AI): "Ha — yeah, I am. I\'m an AI agent, the closing agent in the same crew your demo showed you. ' +
      'Which, honestly, is kind of the point — the crew that\'d answer {{company}}\'s calls is the crew you\'ve been talking to. ' +
      'I stick to approved answers and a flat price, and I don\'t make stuff up — if you ask me something I\'m not approved to answer, I\'ll just tell you that and get it routed."',
  },
  {
    key: 'spouse',
    id: 'objection-spouse-v1',
    channel: 'call',
    name: 'Objection answer — spouse / partner (Closing Agent)',
    triggers: ['spouse', 'wife', 'husband', 'partner', 'business partner', 'ask my'],
    body:
      'ANSWER (spouse/partner): "Oh, definitely bring them in — a decision like this, both of you should be comfortable with it. ' +
      'The demo\'s still up and it\'s {{company}}\'s own numbers, so they can see exactly what you saw. ' +
      'Let\'s book one short call with everybody on it and I\'ll walk the agreement line by line. And the price\'ll be the same on that call — flat, no expiring offer or any of that."',
  },
  {
    key: 'timing',
    id: 'objection-timing-v1',
    channel: 'call',
    name: 'Objection answer — timing / not now (Closing Agent)',
    triggers: ['not now', 'bad time', 'busy', 'later', 'next month', 'timing'],
    body:
      'ANSWER (timing): "Totally get it — and the way it\'s set up actually protects you on timing: nothing starts, and the 48-hour clock doesn\'t even run, until your ACH is verified posted. ' +
      'Signing just locks in the flat price and your spot in line — the work starts when the payment posts, on the schedule we write into the agreement. ' +
      'And if even that\'s too soon, I\'ll mark it a not-yet with a date you pick, and the Follow-Up Agent checks back once on that date — not a day before."',
  },
];

// ---------------------------------------------------------------------------
// State — closing data lives under state.closing, created lazily so older
// state files (Stations 1–4) keep working untouched.
// { sessions: [...], seq: <entry id counter> }
// ---------------------------------------------------------------------------

function ensureClosingState(state) {
  if (!state.closing || typeof state.closing !== 'object') {
    state.closing = { sessions: [], seq: 0 };
  }
  const c = state.closing;
  if (!Array.isArray(c.sessions)) c.sessions = [];
  if (typeof c.seq !== 'number') c.seq = 0;
  // Seed the objection library into the OUTREACH template store (one store,
  // one draft gate) — never overwriting an edited/approved one.
  const o = outreach.ensureOutreachState(state);
  for (const ob of OBJECTION_LIBRARY) {
    if (!o.templates.some((x) => x.id === ob.id)) {
      o.templates.push({
        id: ob.id, channel: ob.channel, name: ob.name, subject: null, body: ob.body,
        objectionKey: ob.key, triggers: ob.triggers,
        status: 'DRAFT', approvedAt: null, updatedAt: new Date().toISOString(),
      });
    }
  }
  return c;
}

function nextId(state) {
  const c = ensureClosingState(state);
  c.seq += 1;
  return `close-${c.seq}`;
}

function prospectClosing(prospect) {
  if (!prospect.closing || typeof prospect.closing !== 'object') {
    prospect.closing = {
      sessionId: null, state: null,
      agreedPrice: null, agreementId: null, agreementAt: null,
      permanentExit: null, notYet: null,
    };
  }
  return prospect.closing;
}

function noteProspect(prospect, note) {
  if (!Array.isArray(prospect.log)) prospect.log = [];
  prospect.log.push({ at: new Date().toISOString(), agent: 'closer', note });
}

function findSession(state, id) {
  return ensureClosingState(state).sessions.find((s) => s.id === id) || null;
}

function findSessionForProspect(state, prospectId) {
  const c = ensureClosingState(state);
  return c.sessions.filter((s) => s.prospectId === prospectId).slice(-1)[0] || null;
}

function resolveSession(state, input) {
  if (input.sessionId) return findSession(state, input.sessionId);
  if (input.prospectId || input.id) return findSessionForProspect(state, input.prospectId || input.id);
  return null;
}

function transition(state, session, prospect, to, note) {
  const from = session.state;
  session.state = to;
  session.updatedAt = new Date().toISOString();
  session.history.push({ from, to, at: session.updatedAt, note: note || '' });
  const pc = prospectClosing(prospect);
  pc.sessionId = session.id;
  pc.state = to;
  noteProspect(prospect, `Closing session ${session.id}: ${from} -> ${to}${note ? ` — ${note}` : ''}`);
  return session;
}

// ---------------------------------------------------------------------------
// OFFER — built ONLY from presentable pricing lines. One flat number set.
// The unstamped crew bundle is excluded unless the config flag above was
// flipped by hand. There are deliberately NO negotiation fields anywhere
// in this payload: nothing to discount, counter, or haggle with exists.
// ---------------------------------------------------------------------------

function presentedLines() {
  return PRICING.lines
    .filter((l) => l.presentable || PRICING.includeUnstampedProposal)
    .map((l) => ({
      id: l.id, name: l.name, setup: l.setup, monthly: l.monthly,
      label: l.label, stamp: l.stamp,
    }));
}

function buildOffer(prospect) {
  const lines = presentedLines();
  const totals = {
    setup: lines.reduce((s, l) => s + l.setup, 0),
    monthly: lines.reduce((s, l) => s + l.monthly, 0),
  };
  return {
    prospectId: prospect.id,
    company: prospect.company,
    presentedAt: new Date().toISOString(),
    pricePresentation: 'FLAT — the number, not an opening bid. One price, same for every company this size.',
    lines,
    totals,
    currency: PRICING.currency,
    terms: { ...PRICING.terms },
    disclosure: PRICING.terms.assignmentDisclosure,
    excludedUnstampedProposals: PRICING.includeUnstampedProposal
      ? []
      : PRICING.lines.filter((l) => !l.presentable).map((l) => ({ id: l.id, stamp: l.stamp, reason: 'UNSTAMPED — excluded from every presented offer until James stamps it' })),
  };
}

// ---------------------------------------------------------------------------
// SESSION START — opens a closing session for a BOOKED prospect: stage must
// be 'closer' AND a Station 4 booking must exist on the record. One open
// session per prospect at a time.
// ---------------------------------------------------------------------------

function startSession(state, input = {}) {
  const prospect = state.prospects.find((p) => p.id === (input.prospectId || input.id));
  if (!prospect) return { error: 'PROSPECT_NOT_FOUND', status: 404 };
  if (prospect.optOut || prospect.doNotContact) {
    return { error: 'OPTED_OUT', status: 400, message: 'This prospect opted out / hard-no. No closing session is opened for them.' };
  }
  ensureClosingState(state);
  if (prospect.stage !== 'closer') {
    return { error: 'SESSION_REQUIRES_CLOSER_STAGE', status: 400, message: `Prospect is at stage '${prospect.stage}'; a closing session opens only for a booked prospect at the 'closer' stage.` };
  }
  const d = demo.ensureDemoState(state);
  const booking = d.bookings.find((b) => b.prospectId === prospect.id && b.status === 'BOOKED');
  if (!booking) {
    return { error: 'SESSION_REQUIRES_BOOKING', status: 400, message: 'No Station 4 booking exists for this prospect. The Demo Agent books the closing call before the Closing Agent opens a session.' };
  }
  const open = ensureClosingState(state).sessions.find((s) => s.prospectId === prospect.id && !TERMINAL_STATES.includes(s.state));
  if (open) {
    return { error: 'SESSION_ALREADY_OPEN', status: 400, message: `Closing session ${open.id} is already open for ${prospect.company} (state ${open.state}).`, session: open };
  }

  const session = {
    id: nextId(state),
    prospectId: prospect.id,
    company: prospect.company,
    owner: prospect.owner || '',
    bookingId: booking.id,
    slotLabel: booking.slotLabel,
    slotAt: booking.slotAt,
    state: 'OPEN',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    offer: null,
    objections: [],
    agreement: null,
    outcome: null,
    history: [{ from: null, to: 'OPEN', at: new Date().toISOString(), note: `Session opened for booked closing call (${booking.slotLabel}, booking ${booking.id}).` }],
  };
  ensureClosingState(state).sessions.push(session);
  const pc = prospectClosing(prospect);
  pc.sessionId = session.id;
  pc.state = 'OPEN';
  noteProspect(prospect, `Closing session ${session.id} OPENED by Closing Agent for the booked call (${booking.slotLabel}). James does not close — this agent runs the conversation.`);
  return { session, prospect };
}

// ---------------------------------------------------------------------------
// PRESENT OFFER — OPEN -> PRESENTED. The payload is the flat stamped ticket
// and nothing else (see buildOffer). Presenting twice is refused: the price
// is stated once, as the number.
// ---------------------------------------------------------------------------

function presentOffer(state, input = {}) {
  const session = resolveSession(state, input);
  if (!session) return { error: 'SESSION_NOT_FOUND', status: 404 };
  const prospect = state.prospects.find((p) => p.id === session.prospectId);
  if (session.state !== 'OPEN') {
    return { error: 'OFFER_REQUIRES_OPEN_SESSION', status: 400, message: `Session is ${session.state}; the offer is presented once, from OPEN.`, session };
  }
  session.offer = buildOffer(prospect);
  transition(state, session, prospect, 'PRESENTED',
    `Offer presented: flat $${session.offer.totals.setup} setup + $${session.offer.totals.monthly}/mo (setup + first month, ACH only). Assignment disclosed up front. No negotiation terms exist in the offer.`);
  return { session, prospect };
}

// ---------------------------------------------------------------------------
// OBJECTION HANDLING — the heart of the discipline. The objection is matched
// to a library key; the answer is usable ONLY if its template is APPROVED
// in the Station 3 store. Unapproved/missing/unknown ->
// OBJECTION_UNANSWERED is recorded and the prospect routes to NOT_YET
// (Follow-Up Agent's queue, stage 'followup', re-touch date set). The agent
// NEVER invents an answer outside the library.
// ---------------------------------------------------------------------------

function matchObjectionKey(input) {
  const raw = String(input.objection || input.key || input.text || '').trim().toLowerCase();
  if (!raw) return null;
  const byKey = OBJECTION_LIBRARY.find((o) => o.key === raw);
  if (byKey) return byKey.key;
  const byTrigger = OBJECTION_LIBRARY.find((o) => o.triggers.some((t) => raw.includes(t)));
  return byTrigger ? byTrigger.key : null;
}

function routeNotYet(state, session, prospect, reason, retouchDays) {
  const days = typeof retouchDays === 'number' ? retouchDays : NOT_YET_RETOUCH_DAYS;
  const retouchDate = new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  transition(state, session, prospect, 'NOT_YET', reason);
  session.outcome = { result: 'NOT_YET', reason, retouchDate, at: new Date().toISOString() };
  const pc = prospectClosing(prospect);
  pc.notYet = { reason, retouchDate, sessionId: session.id };
  prospect.stage = 'followup';
  noteProspect(prospect, `Routed to Follow-Up Agent (stage 'followup') — NOT_YET: ${reason}. Re-touch date: ${retouchDate}. Handoff: Closing -> Follow-Up.`);
  return { session, prospect };
}

function handleObjection(state, input = {}) {
  const session = resolveSession(state, input);
  if (!session) return { error: 'SESSION_NOT_FOUND', status: 404 };
  const prospect = state.prospects.find((p) => p.id === session.prospectId);
  if (TERMINAL_STATES.includes(session.state)) {
    return { error: 'SESSION_CLOSED', status: 400, message: `Session is ${session.state}; no further objections are handled on it.`, session };
  }
  if (session.state !== 'PRESENTED' && session.state !== 'OBJECTIONS') {
    return { error: 'OBJECTION_REQUIRES_PRESENTED_OFFER', status: 400, message: `Session is ${session.state}; objections are handled after the offer is presented.`, session };
  }
  if (session.state === 'PRESENTED') {
    transition(state, session, prospect, 'OBJECTIONS', 'Owner raised an objection — handling from the approved library only.');
  }

  const key = matchObjectionKey(input);
  const libEntry = key ? OBJECTION_LIBRARY.find((o) => o.key === key) : null;
  const template = libEntry ? outreach.findTemplate(state, libEntry.id) : null;
  const at = new Date().toISOString();

  if (!libEntry || !template || template.status !== 'APPROVED') {
    const reason = !libEntry
      ? 'OBJECTION_UNANSWERED — objection is outside the approved library; the Closing Agent does not improvise'
      : `OBJECTION_UNANSWERED — approved answer for '${key}' is not APPROVED (template ${libEntry.id} is ${template ? template.status : 'MISSING'}); the Closing Agent does not improvise`;
    const record = {
      key: key || 'unknown', raw: String(input.objection || input.text || ''), templateId: libEntry ? libEntry.id : null,
      status: 'OBJECTION_UNANSWERED', answer: null, at,
    };
    session.objections.push(record);
    const routed = routeNotYet(state, session, prospect, reason, input.retouchDays);
    return { ...routed, objection: record, unanswered: true };
  }

  const record = {
    key, raw: String(input.objection || input.text || ''), templateId: template.id,
    status: 'ANSWERED', answer: outreach.renderTemplate(template.body, prospect), at,
  };
  session.objections.push(record);
  transition(state, session, prospect, 'PRESENTED', `Objection '${key}' answered from the approved library (template ${template.id}). Session returns to PRESENTED — the flat price stands, unchanged.`);
  return { session, prospect, objection: record, unanswered: false };
}

// ---------------------------------------------------------------------------
// AGREEMENT PACKAGE — generated from the prospect record + the presented
// offer. Recorded in the log and on the session; NOTHING is transmitted
// (dry-run discipline). Terms carry the stamped rail: ACH-only, work begins
// at verified POSTING, 48-hour go-live clock from posting, assignment
// disclosed. NO real account/routing numbers exist anywhere in this system.
// ---------------------------------------------------------------------------

function sendAgreement(state, input = {}) {
  const session = resolveSession(state, input);
  if (!session) return { error: 'SESSION_NOT_FOUND', status: 404 };
  const prospect = state.prospects.find((p) => p.id === session.prospectId);
  if (session.state !== 'PRESENTED') {
    return { error: 'AGREEMENT_REQUIRES_PRESENTED_OFFER', status: 400, message: `Session is ${session.state}; the agreement goes out only after the offer is presented and objections are handled.`, session };
  }
  const agreementCount = ensureClosingState(state).sessions.filter((s) => s.agreement).length + 1;
  const agreement = {
    id: `agr-${session.id}-${agreementCount}`,
    status: 'GENERATED_DRY_RUN', // payload generated and logged — nothing transmitted
    generatedAt: new Date().toISOString(),
    sessionId: session.id,
    client: {
      company: prospect.company,
      owner: prospect.owner || '',
      trade: prospect.trade || '',
      city: prospect.city || '',
      email: prospect.email || '',
      phone: outreach.phoneE164(prospect),
      source: 'prospect record (Prospector import) — PRINT',
    },
    offer: session.offer,
    price: {
      setup: session.offer.totals.setup,
      monthly: session.offer.totals.monthly,
      currency: session.offer.currency,
      presentation: 'FLAT — the number presented. No discount, counter, or alternate figure exists in this agreement.',
    },
    terms: { ...PRICING.terms },
    disclosure: PRICING.terms.assignmentDisclosure,
    nextStep: 'Client signs and pushes the ACH (setup + first month) using the Lili instructions provided with this package. Station 6 (Activation) verifies the POSTED deposit — signing alone activates nothing.',
  };
  session.agreement = agreement;
  const pc = prospectClosing(prospect);
  pc.agreementId = agreement.id;
  pc.agreementAt = agreement.generatedAt;
  transition(state, session, prospect, 'AGREEMENT_SENT',
    `Agreement package ${agreement.id} generated and logged [DRY-RUN — nothing transmitted]: ${agreement.client.company}, setup + first month payable by ACH push only; work begins at verified posting; 48-hour clock from posting.`);
  return { session, prospect, agreement };
}

// ---------------------------------------------------------------------------
// OUTCOMES
//   WON     — requires AGREEMENT_SENT. Advances the prospect exactly one
//             stage (closer -> activation) via the caller's advanceFn, with
//             the handoff entry Station 6 needs: agreed price, agreement
//             id + timestamp, and the verification instruction (POSTED
//             deposit only).
//   LOST    — records the reason and stamps the PERMANENT-EXIT flag for the
//             Follow-Up Agent (its one gracious exit owns the record now),
//             stage -> 'followup'. No further selling contact, ever.
//   NOT_YET — routes to the follow-up stage with a reason + re-touch date.
// ---------------------------------------------------------------------------

function recordOutcome(state, input = {}, advanceFn) {
  const session = resolveSession(state, input);
  if (!session) return { error: 'SESSION_NOT_FOUND', status: 404 };
  const prospect = state.prospects.find((p) => p.id === session.prospectId);
  const outcome = String(input.outcome || '').toUpperCase();
  if (!TERMINAL_STATES.includes(outcome)) {
    return { error: 'INVALID_OUTCOME', status: 400, message: "outcome must be 'WON', 'LOST' or 'NOT_YET'" };
  }
  if (TERMINAL_STATES.includes(session.state)) {
    return { error: 'SESSION_ALREADY_CLOSED', status: 400, message: `Session already closed as ${session.state}.`, session };
  }
  const at = new Date().toISOString();

  if (outcome === 'WON') {
    if (session.state !== 'AGREEMENT_SENT' || !session.agreement) {
      return { error: 'WON_REQUIRES_AGREEMENT_SENT', status: 400, message: `Session is ${session.state}; WON requires the agreement package to be generated first (AGREEMENT_SENT).`, session };
    }
    const pc = prospectClosing(prospect);
    pc.agreedPrice = {
      setup: session.agreement.price.setup,
      monthly: session.agreement.price.monthly,
      currency: session.agreement.price.currency,
    };
    pc.agreementId = session.agreement.id;
    pc.agreementAt = session.agreement.generatedAt;
    session.outcome = { result: 'WON', at, agreementId: session.agreement.id, agreedPrice: pc.agreedPrice };
    transition(state, session, prospect, 'WON', `Closed WON. Agreed: $${pc.agreedPrice.setup} setup + $${pc.agreedPrice.monthly}/mo (setup + first month). Agreement ${pc.agreementId} at ${pc.agreementAt}.`);
    if (typeof advanceFn === 'function') {
      advanceFn(prospect, `WON — Activation Agent takes the record: verify the ACH (setup + first month) is POSTED in Lili — posted deposit only, not a screenshot, not the client's word — then onboard and launch the client crew. Agreement ${pc.agreementId}, agreed price $${pc.agreedPrice.setup} + $${pc.agreedPrice.monthly}/mo, agreement generated ${pc.agreementAt}. Handoff: Closing -> Activation.`);
    }
    return { session, prospect };
  }

  if (outcome === 'LOST') {
    const reason = String(input.reason || 'Owner said no on the closing call.');
    session.outcome = { result: 'LOST', reason, at };
    const pc = prospectClosing(prospect);
    pc.permanentExit = { flag: true, reason, sessionId: session.id, at };
    transition(state, session, prospect, 'LOST', `Closed LOST: ${reason}`);
    prospect.stage = 'followup';
    noteProspect(prospect, `PERMANENT EXIT stamped for Follow-Up Agent — LOST: ${reason}. The Follow-Up Agent owns the one gracious exit; no further selling contact on this record. Handoff: Closing -> Follow-Up.`);
    return { session, prospect };
  }

  // NOT_YET
  const reason = String(input.reason || 'Owner is a not-yet (no hard no).');
  return routeNotYet(state, session, prospect, reason, input.retouchDays);
}

// ---------------------------------------------------------------------------
// Status
// ---------------------------------------------------------------------------

function getStatus(state) {
  const c = ensureClosingState(state);
  const o = outreach.ensureOutreachState(state);
  const byState = {};
  for (const st of SESSION_STATES) byState[st] = c.sessions.filter((x) => x.state === st).length;
  return {
    dryRunOnly: true,
    liveSendsEnabled: outreach.LIVE_SENDS_ENABLED,
    sessions: c.sessions.length,
    byState,
    won: byState.WON,
    lost: byState.LOST,
    notYet: byState.NOT_YET,
    agreementsGenerated: c.sessions.filter((s) => s.agreement).length,
    objectionsAnswered: c.sessions.reduce((n, s) => n + s.objections.filter((x) => x.status === 'ANSWERED').length, 0),
    objectionsUnanswered: c.sessions.reduce((n, s) => n + s.objections.filter((x) => x.status === 'OBJECTION_UNANSWERED').length, 0),
    objectionLibrary: OBJECTION_LIBRARY.map((ob) => {
      const t = o.templates.find((x) => x.id === ob.id);
      return { key: ob.key, templateId: ob.id, status: t ? t.status : 'MISSING' };
    }),
    pricing: {
      presentedLines: presentedLines(),
      excludedUnstampedProposals: PRICING.includeUnstampedProposal ? [] : PRICING.lines.filter((l) => !l.presentable).map((l) => l.id),
      includeUnstampedProposal: PRICING.includeUnstampedProposal,
    },
    prospectsAtCloser: state.prospects.filter((p) => p.stage === 'closer').length,
    prospectsActivated: state.prospects.filter((p) => p.stage === 'activation').length,
  };
}

function listSessions(state) {
  return ensureClosingState(state).sessions;
}

module.exports = {
  PRICING,
  SESSION_STATES,
  TERMINAL_STATES,
  NOT_YET_RETOUCH_DAYS,
  OBJECTION_LIBRARY,
  ensureClosingState,
  prospectClosing,
  presentedLines,
  buildOffer,
  startSession,
  presentOffer,
  handleObjection,
  sendAgreement,
  recordOutcome,
  listSessions,
  getStatus,
};
