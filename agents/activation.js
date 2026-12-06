// Station 6 — ACTIVATION AGENT
// Single job: when a prospect is WON (Station 5's handoff: stage
// 'activation', agreed price + agreement id on the record), (a) verify the
// client's ACH has POSTED, (b) onboard the client, (c) provision his
// client-side front-office crew (Answer -> Qualify -> Book -> Dispatch ->
// Follow-Up -> Review -> Rebook). Nothing else. This agent never sells,
// never demos, never closes — and it starts NO work before the money is
// verified in the bank.
//
// *** ENGINE + RECORDS ONLY — NOTHING IS SENT, NO BANK IS TOUCHED ***
// Same discipline as Stations 3–5: LIVE_SENDS_ENABLED is hard-coded false in
// agents/outreach.js and there is no live path anywhere in this build.
// There is NO real bank access and NO real payment details anywhere in this
// module: payment verification runs through an ADAPTER interface
// (paymentVerifier) whose only implementation here is a TEST DOUBLE that
// evaluates a verification RECORD handed to the API. A real Lili/Plaid read
// plugs in behind the same interface later, without the gate logic changing.
//
// THE GATE (James, stamped — not negotiable in code):
//   No work begins until the ACH is verified POSTED in Lili. The client's
//   word is NOT verification. A screenshot is NOT verification. Only a
//   posted-deposit record counts — status POSTED, in the exact amount
//   agreed at closing (Station 5 handoff: setup + first month due at
//   signing). CLAIMED and PENDING records are logged as attempts and
//   unlock NOTHING. A POSTED record for the wrong amount is a
//   PAYMENT_MISMATCH and unlocks NOTHING. The gate is applied literally:
//   onboarding (work) is also refused while the gate is locked.
//   The 48-hour go-live clock starts at verified posting (postedAt).
'use strict';

const outreach = require('./outreach');

// ---------------------------------------------------------------------------
// CONFIG — readable, changeable without touching logic.
// ---------------------------------------------------------------------------

// The go-live promise: the client's crew is live within 48 hours of the
// verified posting. The clock starts at posting, never at signing.
const GO_LIVE_HOURS = 48;

// Onboarding checklist — every item is required; activation cannot complete
// with an open required item. The VALUE stored per item is what the
// provisioning step derives the client's crew settings from.
const ONBOARDING_CHECKLIST = [
  { key: 'businessDetails', label: 'Business details confirmed (legal name, trade, owner contact)', required: true },
  { key: 'serviceArea', label: 'Service area confirmed (cities / radius the client serves)', required: true },
  { key: 'hours', label: 'Hours confirmed (business hours + what counts as an emergency)', required: true },
  { key: 'jobTypes', label: 'Job types confirmed (offered / not offered)', required: true },
  { key: 'bookingRules', label: 'Booking rules confirmed (arrival windows, durations, buffers)', required: true },
  { key: 'reviewLinks', label: 'Review links collected (Google / Yelp)', required: true },
  { key: 'ownerNotifications', label: 'Owner notification preferences set (channel + what triggers a ping)', required: true },
];

// The client-side front-office chain this agent provisions (blueprint §2).
// One station, one job — the settings for each are derived from the
// onboarding answers in buildCrewConfig below.
const CLIENT_STATIONS = ['Answer', 'Qualify', 'Book', 'Dispatch', 'Follow-Up', 'Review', 'Rebook'];

// ---------------------------------------------------------------------------
// PAYMENT VERIFIER — adapter interface + test double.
// Interface: evaluate(record, expected) -> { result, unlocked, detail }
//   record   = { status: 'POSTED' | 'PENDING' | 'CLAIMED', amount, reference }
//   expected = { amount } — the agreed due-at-signing figure from Station 5.
// A real verifier (Lili statement read / Plaid) implements the same shape:
// it would LOOK UP the deposit and return the record it found. This test
// double simply evaluates the record it is handed — it has no bank access
// and invents nothing.
// ---------------------------------------------------------------------------

const paymentVerifier = {
  id: 'test-double',
  name: 'Payment verifier — TEST DOUBLE (evaluates a submitted verification record; no bank access)',
  evaluate(record, expected) {
    const status = String(record.status || '').toUpperCase();
    const amount = typeof record.amount === 'number' ? record.amount : Number(record.amount);
    if (status === 'POSTED') {
      if (Number.isFinite(amount) && amount === expected.amount) {
        return { result: 'VERIFIED', unlocked: true, detail: `Posted deposit of $${amount} matches the agreed $${expected.amount} due at signing.` };
      }
      return { result: 'PAYMENT_MISMATCH', unlocked: false, detail: `POSTED amount $${Number.isFinite(amount) ? amount : 'n/a'} does not match the agreed $${expected.amount} due at signing. Gate stays locked.` };
    }
    if (status === 'PENDING') {
      return { result: 'PENDING_NOT_POSTED', unlocked: false, detail: 'Payment is PENDING — not a posted deposit. Gate stays locked.' };
    }
    if (status === 'CLAIMED') {
      return { result: 'CLAIMED_NOT_VERIFICATION', unlocked: false, detail: 'Client CLAIMS the ACH was sent (word / screenshot). That is not verification — only a posted deposit counts. Gate stays locked.' };
    }
    return { result: 'INVALID_STATUS', unlocked: false, detail: `Unknown verification status '${record.status}'. Expected POSTED, PENDING or CLAIMED.` };
  },
};

// ---------------------------------------------------------------------------
// PROVISIONERS — adapter interface. The provisioning TARGET is pluggable:
//   - ownHub:      the working default. Writes the client's crew config
//                  into Crew Command's own store.
//   - goHighLevel: a documented STUB. The hub decision (blueprint §3:
//                  GHL-first vs own-stack-first) is NOT stamped by James,
//                  so this provisioner is presentable:false and refuses
//                  every call. Nothing is signed up for, purchased, or
//                  called. When/if James stamps GHL, the implementation
//                  follows the snapshot plan in the comment on the stub.
// ---------------------------------------------------------------------------

const provisioners = {
  ownHub: {
    id: 'ownHub',
    name: 'Crew Command own hub',
    presentable: true,
    available: true,
    stamp: 'Working default — our own store, no platform rent, hub-neutral records (blueprint §3).',
    provision(state, prospect) {
      const pa = prospectActivation(state, prospect);
      const crewConfig = buildCrewConfig(state, prospect);
      pa.crewConfig = crewConfig;
      pa.provisioner = 'ownHub';
      return { crewConfig };
    },
  },
  goHighLevel: {
    id: 'goHighLevel',
    name: 'GoHighLevel sub-account (snapshot provisioning)',
    presentable: false,
    available: false,
    stamp: 'UNSTAMPED — the hub decision (blueprint §3) has not been stamped by James. Do NOT sign up, purchase, or call GoHighLevel.',
    // SNAPSHOT PROVISIONING PLAN (for the day James stamps GHL-first):
    //   1. Agency account on the Unlimited tier; one sub-account per client,
    //      created from a saved SNAPSHOT (the "crew snapshot") so every
    //      client starts from the identical, tested configuration.
    //   2. The snapshot carries: the client pipeline (Answer -> Qualify ->
    //      Book -> Dispatch -> Follow-Up -> Review -> Rebook stages), the
    //      calendar + booking rules from onboarding, review-request
    //      workflow pointed at the client's review links, missed-call
    //      text-back, and the owner-notification workflow.
    //   3. Per-client values injected at provision time come from the SAME
    //      crewConfig record buildCrewConfig produces here (business name,
    //      trade, service area, hours, job types, booking rules, review
    //      links, notification preferences) — the config is hub-neutral by
    //      design, so this stub's replacement consumes it unchanged.
    //   4. Voice stays on Vapi (Sarah's stack) wired into the sub-account;
    //      GHL does not replace Vapi (blueprint §3).
    //   5. Usage (LC-Phone etc.) is rebilled to the client per GHL's terms;
    //      pricing must be verified PRINT before any signup.
    provision() {
      return {
        error: 'PROVISIONER_NOT_AVAILABLE',
        status: 400,
        message: 'GoHighLevel provisioning is a stub: the hub decision is UNSTAMPED (blueprint §3). Nothing has been signed up for, purchased, or called. Use provisioners.ownHub.',
      };
    },
  },
};

const DEFAULT_PROVISIONER = 'ownHub';

// ---------------------------------------------------------------------------
// State — activation data lives under state.activation, created lazily so
// older state files (Stations 1–5) keep working untouched.
// { seq: <entry id counter>, verifications: [every attempt, all prospects] }
// Per-client activation state lives on prospect.activation.
// ---------------------------------------------------------------------------

function ensureActivationState(state) {
  if (!state.activation || typeof state.activation !== 'object') {
    state.activation = { seq: 0, verifications: [] };
  }
  const a = state.activation;
  if (!Array.isArray(a.verifications)) a.verifications = [];
  if (typeof a.seq !== 'number') a.seq = 0;
  return a;
}

function nextId(state, prefix) {
  const a = ensureActivationState(state);
  a.seq += 1;
  return `${prefix}-${a.seq}`;
}

function prospectActivation(state, prospect) {
  if (!prospect.activation || typeof prospect.activation !== 'object') {
    const agreed = (prospect.closing && prospect.closing.agreedPrice) || null;
    prospect.activation = {
      status: 'AWAITING_PAYMENT', // AWAITING_PAYMENT -> PAYMENT_VERIFIED -> ACTIVE
      gate: 'LOCKED', // LOCKED -> VERIFIED (POSTED + exact amount only)
      expectedAmount: agreed ? agreed.dueAtSigning : null,
      agreementId: (prospect.closing && prospect.closing.agreementId) || null,
      verificationAttempts: [],
      payment: null, // { status:'POSTED', amount, reference, postedAt, verifiedAt, goLiveDeadline }
      onboarding: { items: {}, complete: false, completedAt: null },
      crewConfig: null,
      provisioner: null,
      activatedAt: null,
    };
  }
  const pa = prospect.activation;
  if (!pa.onboarding || typeof pa.onboarding !== 'object') pa.onboarding = { items: {}, complete: false, completedAt: null };
  if (!pa.onboarding.items || typeof pa.onboarding.items !== 'object') pa.onboarding.items = {};
  if (!Array.isArray(pa.verificationAttempts)) pa.verificationAttempts = [];
  return pa;
}

function noteProspect(prospect, note) {
  if (!Array.isArray(prospect.log)) prospect.log = [];
  prospect.log.push({ at: new Date().toISOString(), agent: 'activation', note });
}

// The Station 5 WON handoff is the entry ticket: stage 'activation' AND an
// agreed price + agreement id stamped by the Closing Agent.
function wonHandoff(prospect) {
  const c = prospect.closing || {};
  return !!(prospect.stage === 'activation' && c.agreedPrice && c.agreementId);
}

function requireWon(prospect) {
  if (!prospect) return { error: 'PROSPECT_NOT_FOUND', status: 404 };
  if (!wonHandoff(prospect)) {
    return {
      error: 'ACTIVATION_REQUIRES_WON_HANDOFF', status: 400,
      message: `Prospect is at stage '${prospect.stage}'${prospect.closing && prospect.closing.agreedPrice ? '' : ' with no agreed price on the record'}; Station 6 takes only a Station 5 WON handoff (stage 'activation' + agreed price + agreement id).`,
    };
  }
  return null;
}

// ---------------------------------------------------------------------------
// PAYMENT VERIFICATION GATE — the heart of this station.
// POST /api/activation/verify-payment hands a verification RECORD to the
// paymentVerifier adapter. EVERY attempt is logged (prospect record, the
// prospect's attempt list, and the global verification log). Only a POSTED
// record for the EXACT agreed amount unlocks the gate: the payment is
// stamped, postedAt recorded, and the 48-hour go-live deadline computed.
// CLAIMED / PENDING / mismatched POSTED are recorded and unlock NOTHING.
// ---------------------------------------------------------------------------

function verifyPayment(state, input = {}) {
  const prospect = state.prospects.find((p) => p.id === (input.prospectId || input.id));
  if (!prospect) return { error: 'PROSPECT_NOT_FOUND', status: 404 };
  const wonErr = requireWon(prospect);
  if (wonErr) return wonErr;

  const pa = prospectActivation(state, prospect);
  if (pa.gate === 'VERIFIED' && pa.payment) {
    return { error: 'PAYMENT_ALREADY_VERIFIED', status: 400, message: `Payment already verified POSTED ($${pa.payment.amount}, ref ${pa.payment.reference || 'n/a'}) at ${pa.payment.verifiedAt}. The gate does not re-open.`, payment: pa.payment };
  }

  const record = {
    status: input.status,
    amount: input.amount,
    reference: input.reference !== undefined && input.reference !== null ? String(input.reference) : null,
  };
  const verdict = paymentVerifier.evaluate(record, { amount: pa.expectedAmount });
  if (verdict.result === 'INVALID_STATUS') {
    return { error: 'INVALID_VERIFICATION_STATUS', status: 400, message: verdict.detail };
  }

  const at = new Date().toISOString();
  const attempt = {
    id: nextId(state, 'ver'),
    prospectId: prospect.id,
    company: prospect.company,
    verifier: paymentVerifier.id,
    submittedStatus: String(record.status).toUpperCase(),
    amount: typeof record.amount === 'number' ? record.amount : Number(record.amount),
    reference: record.reference,
    expectedAmount: pa.expectedAmount,
    result: verdict.result, // VERIFIED | PAYMENT_MISMATCH | PENDING_NOT_POSTED | CLAIMED_NOT_VERIFICATION
    unlocked: verdict.unlocked,
    detail: verdict.detail,
    at,
  };
  pa.verificationAttempts.push(attempt);
  ensureActivationState(state).verifications.push(attempt);

  if (verdict.unlocked) {
    const postedAt = input.postedAt || at;
    const deadline = new Date(new Date(postedAt).getTime() + GO_LIVE_HOURS * 60 * 60 * 1000).toISOString();
    pa.payment = {
      status: 'POSTED',
      amount: attempt.amount,
      reference: attempt.reference,
      postedAt,
      verifiedAt: at,
      goLiveDeadline: deadline,
      verifier: paymentVerifier.id,
    };
    pa.gate = 'VERIFIED';
    pa.status = 'PAYMENT_VERIFIED';
    noteProspect(prospect, `ACH VERIFIED POSTED by Activation Agent — $${attempt.amount} posted (ref ${attempt.reference || 'n/a'}), exact match to the agreed $${pa.expectedAmount} due at signing (agreement ${pa.agreementId}). Gate UNLOCKED. 48-hour go-live clock started at posting: deadline ${deadline}.`);
  } else {
    noteProspect(prospect, `Payment verification attempt ${attempt.id}: ${attempt.submittedStatus} $${Number.isFinite(attempt.amount) ? attempt.amount : 'n/a'} -> ${attempt.result}. Gate stays LOCKED — no work begins. ${verdict.detail}`);
  }
  return { verification: attempt, gate: gateState(state, prospect), prospect };
}

function gateState(state, prospect) {
  const pa = prospectActivation(state, prospect);
  return {
    gate: pa.gate,
    status: pa.status,
    expectedAmount: pa.expectedAmount,
    agreementId: pa.agreementId,
    attempts: pa.verificationAttempts.length,
    lastResult: pa.verificationAttempts.length ? pa.verificationAttempts[pa.verificationAttempts.length - 1].result : null,
    payment: pa.payment,
  };
}

// ---------------------------------------------------------------------------
// ONBOARDING — checklist engine. Items are updated one at a time or in a
// batch; each stores { done, value, at }. The stamped rule applies
// literally: onboarding IS work, so updates are refused while the payment
// gate is locked. Activation cannot complete with an open required item.
// ---------------------------------------------------------------------------

function onboardingState(state, prospect) {
  const pa = prospectActivation(state, prospect);
  const items = ONBOARDING_CHECKLIST.map((c) => {
    const rec = pa.onboarding.items[c.key] || null;
    return {
      key: c.key, label: c.label, required: c.required,
      done: !!(rec && rec.done),
      value: rec ? rec.value : null,
      at: rec ? rec.at : null,
    };
  });
  const openRequired = items.filter((i) => i.required && !i.done).map((i) => i.key);
  return { items, openRequired, complete: openRequired.length === 0 };
}

function updateOnboarding(state, prospect, input = {}) {
  if (!prospect) return { error: 'PROSPECT_NOT_FOUND', status: 404 };
  const wonErr = requireWon(prospect);
  if (wonErr) return wonErr;
  const pa = prospectActivation(state, prospect);
  if (pa.gate !== 'VERIFIED') {
    return { error: 'PAYMENT_NOT_VERIFIED', status: 400, message: 'Onboarding is work, and no work begins until the ACH is verified POSTED. The gate is LOCKED.', gate: gateState(state, prospect) };
  }
  if (pa.status === 'ACTIVE') {
    return { error: 'ALREADY_ACTIVE', status: 400, message: `${prospect.company} is already ACTIVE (activated ${pa.activatedAt}). Onboarding is closed.` };
  }

  // Accept {key, done, value} for one item or {items:{key:{done,value}}}.
  const updates = {};
  if (input.key) updates[input.key] = { done: input.done, value: input.value };
  if (input.items && typeof input.items === 'object') {
    for (const [k, v] of Object.entries(input.items)) updates[k] = v || {};
  }
  const keys = Object.keys(updates);
  if (keys.length === 0) return { error: 'NO_ITEMS', status: 400, message: 'Provide {key, done, value} or {items:{...}}.' };
  for (const k of keys) {
    if (!ONBOARDING_CHECKLIST.some((c) => c.key === k)) {
      return { error: 'UNKNOWN_CHECKLIST_ITEM', status: 400, message: `'${k}' is not an onboarding checklist item. Items: ${ONBOARDING_CHECKLIST.map((c) => c.key).join(', ')}.` };
    }
  }

  const at = new Date().toISOString();
  for (const k of keys) {
    const u = updates[k];
    pa.onboarding.items[k] = {
      done: u.done !== undefined ? !!u.done : true,
      value: u.value !== undefined ? u.value : (pa.onboarding.items[k] ? pa.onboarding.items[k].value : null),
      at,
    };
  }
  const ob = onboardingState(state, prospect);
  pa.onboarding.complete = ob.complete;
  pa.onboarding.completedAt = ob.complete ? (pa.onboarding.completedAt || at) : null;
  noteProspect(prospect, `Onboarding updated by Activation Agent (${keys.join(', ')}) — ${ob.openRequired.length} required item(s) still open${ob.openRequired.length ? `: ${ob.openRequired.join(', ')}` : ' — checklist COMPLETE'}.`);
  return { onboarding: ob, prospect };
}

// ---------------------------------------------------------------------------
// CREW CONFIG — the client's front-office crew, built from the onboarding
// answers. Hub-neutral by design (blueprint §3): the same record feeds
// ownHub today and the GHL snapshot plan tomorrow.
// ---------------------------------------------------------------------------

function buildCrewConfig(state, prospect) {
  const pa = prospectActivation(state, prospect);
  const v = (key) => {
    const rec = pa.onboarding.items[key];
    return rec ? rec.value : null;
  };
  const businessDetails = v('businessDetails') || {};
  const company = businessDetails.legalName || prospect.company;
  const trade = businessDetails.trade || prospect.trade || '';
  const serviceArea = v('serviceArea');
  const hours = v('hours');
  const jobTypes = v('jobTypes');
  const bookingRules = v('bookingRules');
  const reviewLinks = v('reviewLinks');
  const ownerNotifications = v('ownerNotifications');

  const station = (order, id, name, job, settings) => ({ order, id, name, job, settings });
  return {
    clientId: prospect.id,
    company,
    trade,
    provisioner: pa.provisioner || DEFAULT_PROVISIONER,
    provisionedAt: new Date().toISOString(),
    source: 'Onboarding answers (client-confirmed) + prospect record (PRINT)',
    goLive: {
      postedAt: pa.payment ? pa.payment.postedAt : null,
      deadline: pa.payment ? pa.payment.goLiveDeadline : null,
      hours: GO_LIVE_HOURS,
    },
    stations: [
      station(1, 'answer', 'Answer', 'Answer every inbound call in the client\'s name, 24/7, and hold the caller for qualification.',
        { businessName: company, trade, hours, greetingName: company, ownerNotifications }),
      station(2, 'qualify', 'Qualify', 'Decide, on the client\'s own rules, whether the caller is a bookable job — and what kind.',
        { serviceArea, jobTypes, hours }),
      station(3, 'book', 'Book', 'Put a qualified job on the client\'s calendar at a real time the client can serve.',
        { bookingRules, hours, serviceArea }),
      station(4, 'dispatch', 'Dispatch', 'Get the booked job to the right tech/crew with everything they need.',
        { serviceArea, jobTypes, ownerNotifications }),
      station(5, 'follow-up', 'Follow-Up', 'Close the loop on every job: happened, satisfied, open estimate or balance nudged.',
        { ownerNotifications, reviewLinks }),
      station(6, 'review', 'Review', 'Ask satisfied customers for a review — one ask sequence, direct link.',
        { reviewLinks }),
      station(7, 'rebook', 'Rebook', 'Bring past customers back on schedule: maintenance, renewals, reactivation.',
        { jobTypes, serviceArea, ownerNotifications }),
    ],
  };
}

// ---------------------------------------------------------------------------
// PROVISIONING — the final step of activation. Order of gates, in code:
//   1. Station 5 WON handoff on the record.
//   2. Payment gate VERIFIED (POSTED + exact amount) — else blocked.
//   3. Provisioner available (goHighLevel stub refuses — UNSTAMPED).
//   4. Onboarding checklist COMPLETE — else blocked with the open items.
// Passing all four: the provisioner writes the crew config, the client is
// marked ACTIVE, and the full handoff is logged (payment, deadline, crew).
// ---------------------------------------------------------------------------

function provisionClient(state, input = {}) {
  const prospect = state.prospects.find((p) => p.id === (input.prospectId || input.id));
  if (!prospect) return { error: 'PROSPECT_NOT_FOUND', status: 404 };
  const wonErr = requireWon(prospect);
  if (wonErr) return wonErr;
  const pa = prospectActivation(state, prospect);
  if (pa.status === 'ACTIVE') {
    return { error: 'ALREADY_ACTIVE', status: 400, message: `${prospect.company} is already ACTIVE (provisioner ${pa.provisioner}, activated ${pa.activatedAt}). Provisioning does not run twice.`, crewConfig: pa.crewConfig };
  }
  if (pa.gate !== 'VERIFIED' || !pa.payment) {
    noteProspect(prospect, 'Provisioning attempt BLOCKED by Activation Agent — payment gate is LOCKED (no verified POSTED deposit). No work begins.');
    return { error: 'PAYMENT_NOT_VERIFIED', status: 400, message: 'Provisioning is blocked: the ACH has not been verified POSTED in the exact agreed amount. CLAIMED and PENDING records unlock nothing.', gate: gateState(state, prospect) };
  }
  const provisionerId = input.provisioner || DEFAULT_PROVISIONER;
  const provisioner = provisioners[provisionerId];
  if (!provisioner) {
    return { error: 'UNKNOWN_PROVISIONER', status: 400, message: `Unknown provisioner '${provisionerId}'. Available: ${Object.keys(provisioners).join(', ')}.` };
  }
  if (!provisioner.available) {
    noteProspect(prospect, `Provisioning attempt via '${provisionerId}' BLOCKED — that provisioner is an UNSTAMPED stub (hub decision, blueprint §3). No signup, no purchase, no call was made.`);
    return { ...provisioner.provision(state, prospect), provisioner: { id: provisioner.id, presentable: provisioner.presentable, stamp: provisioner.stamp } };
  }
  const ob = onboardingState(state, prospect);
  if (!ob.complete) {
    noteProspect(prospect, `Provisioning attempt BLOCKED by Activation Agent — onboarding incomplete. Open required items: ${ob.openRequired.join(', ')}.`);
    return { error: 'ONBOARDING_INCOMPLETE', status: 400, message: `Onboarding checklist is not complete. Open required items: ${ob.openRequired.join(', ')}.`, openRequired: ob.openRequired, onboarding: ob };
  }

  pa.provisioner = provisionerId;
  const result = provisioner.provision(state, prospect);
  pa.status = 'ACTIVE';
  pa.activatedAt = new Date().toISOString();
  noteProspect(prospect, `CLIENT ACTIVE — front-office crew provisioned via ${provisionerId}: ${pa.crewConfig.stations.map((s) => s.name).join(' -> ')}. Payment: $${pa.payment.amount} POSTED (ref ${pa.payment.reference || 'n/a'}), posted ${pa.payment.postedAt}; 48-hour go-live deadline ${pa.payment.goLiveDeadline}. Activation complete — handoff logged in full.`);
  return { crewConfig: result.crewConfig, prospect, payment: pa.payment };
}

// ---------------------------------------------------------------------------
// Status
// ---------------------------------------------------------------------------

function hoursRemaining(payment, now) {
  if (!payment || !payment.goLiveDeadline) return null;
  const ms = new Date(payment.goLiveDeadline).getTime() - (now ? new Date(now).getTime() : Date.now());
  return Math.round((ms / 3600000) * 10) / 10;
}

function getProspectStatus(state, prospect, now) {
  const pa = prospectActivation(state, prospect);
  const ob = onboardingState(state, prospect);
  return {
    prospectId: prospect.id,
    company: prospect.company,
    stage: prospect.stage,
    wonHandoff: wonHandoff(prospect),
    gate: gateState(state, prospect),
    onboarding: ob,
    crewConfig: pa.crewConfig,
    provisioner: pa.provisioner,
    provisioners: Object.values(provisioners).map((p) => ({ id: p.id, name: p.name, presentable: p.presentable, available: p.available, stamp: p.stamp })),
    goLive: pa.payment
      ? { postedAt: pa.payment.postedAt, deadline: pa.payment.goLiveDeadline, hours: GO_LIVE_HOURS, hoursRemaining: hoursRemaining(pa.payment, now) }
      : { postedAt: null, deadline: null, hours: GO_LIVE_HOURS, hoursRemaining: null },
    active: pa.status === 'ACTIVE',
    activatedAt: pa.activatedAt,
  };
}

function getStatus(state) {
  ensureActivationState(state);
  const won = state.prospects.filter((p) => wonHandoff(p));
  const tally = { awaitingPayment: 0, paymentVerified: 0, active: 0 };
  for (const p of won) {
    const pa = prospectActivation(state, p);
    if (pa.status === 'ACTIVE') tally.active += 1;
    else if (pa.gate === 'VERIFIED') tally.paymentVerified += 1;
    else tally.awaitingPayment += 1;
  }
  return {
    dryRunOnly: true,
    liveSendsEnabled: outreach.LIVE_SENDS_ENABLED,
    verifier: { id: paymentVerifier.id, name: paymentVerifier.name },
    goLiveHours: GO_LIVE_HOURS,
    wonProspects: won.length,
    ...tally,
    verificationAttempts: ensureActivationState(state).verifications.length,
    checklist: ONBOARDING_CHECKLIST,
    clientStations: CLIENT_STATIONS,
    provisioners: Object.values(provisioners).map((p) => ({ id: p.id, name: p.name, presentable: p.presentable, available: p.available, stamp: p.stamp })),
    defaultProvisioner: DEFAULT_PROVISIONER,
  };
}

module.exports = {
  GO_LIVE_HOURS,
  ONBOARDING_CHECKLIST,
  CLIENT_STATIONS,
  paymentVerifier,
  provisioners,
  DEFAULT_PROVISIONER,
  ensureActivationState,
  prospectActivation,
  wonHandoff,
  verifyPayment,
  gateState,
  onboardingState,
  updateOnboarding,
  buildCrewConfig,
  provisionClient,
  getProspectStatus,
  getStatus,
};
