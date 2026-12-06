// Station 2 — QUALIFIER
// Single job: score every record sitting at stage 'prospector' against the
// written rules below and stamp a verdict. QUALIFIED records advance exactly
// one stage (to 'qualifier'); NOT-A-FIT records stay at 'prospector' with
// their reason codes on the record. The rules are CONFIG, not buried logic —
// read them here, override them per-run via the API, and they are also
// served at GET /api/qualifier/rules.
'use strict';

// ---------------------------------------------------------------------------
// RULES — readable configuration. Change a number here (or pass overrides to
// POST /api/qualifier/run) and the Qualifier's behavior changes. Nothing else
// in this file hard-codes a threshold.
// ---------------------------------------------------------------------------

const DEFAULT_RULES = {
  // Hard gates — failing any one of these = NOT-A-FIT, no matter the score.
  requirePhone: true, // a company we cannot call is not a prospect (cold call + text are core channels)
  minReviewCount: 10, // fewer reviews than this = too little proof of a real, operating business
  minRating: 4.0, // below this average rating = NOT-A-FIT
  requireReviewData: true, // no review data at all = NOT-A-FIT (cannot verify the business is real/active)

  // Score — a record must also reach minScore with no hard-gate failures.
  minScore: 60,
  points: {
    phone: 40, // reachable decision-maker channel (required above, worth the most)
    email: 20, // published email on file
    website: 10, // has a website (the SiteShift demo needs something to twist)
    reviewCount: 15, // review count at or above minReviewCount
    rating: 15, // rating at or above minRating
  },

  // Territory matching. 'Tampa Bay' as a territory means any city in this
  // list. Edit the list to change the territory — it is data, not code.
  tampaBayCities: [
    'tampa', 'st. petersburg', 'st petersburg', 'saint petersburg',
    'clearwater', 'brandon', 'largo', 'riverview', 'wesley chapel',
    'new port richey', 'palm harbor', 'dunedin', 'safety harbor',
    'tarpon springs', 'pinellas park', 'seminole', 'oldsmar', 'temple terrace',
  ],
};

function mergeRules(overrides) {
  if (!overrides || typeof overrides !== 'object') return { ...DEFAULT_RULES, points: { ...DEFAULT_RULES.points } };
  const merged = { ...DEFAULT_RULES, ...overrides, points: { ...DEFAULT_RULES.points, ...(overrides.points || {}) } };
  return merged;
}

// ---------------------------------------------------------------------------
// Matching helpers
// ---------------------------------------------------------------------------

function normText(v) {
  return String(v || '').toLowerCase().trim();
}

function cityName(cityField) {
  return normText(String(cityField || '').split(',')[0]);
}

function stateName(cityField) {
  const parts = String(cityField || '').split(',');
  return parts.length > 1 ? normText(parts[1]) : '';
}

// Trade match: exact after normalization, or one side contains the other
// ("Roofing" matches "Roofing Contractor"). No target trade = any trade with
// a trade value on the record passes; a record with NO trade fails.
function tradeMatches(recordTrade, targetTrade) {
  const rec = normText(recordTrade);
  if (!rec) return false;
  const target = normText(targetTrade);
  if (!target) return true;
  return rec === target || rec.includes(target) || target.includes(rec);
}

function parseTerritory(territory) {
  const s = normText(territory);
  if (!s) return { type: 'none' };
  if (s.includes('tampa bay')) return { type: 'region', region: 'tampaBay' };
  const parts = s.split(',').map((x) => x.trim()).filter(Boolean);
  if (parts.length === 2) return { type: 'cityState', city: parts[0], state: parts[1] };
  if (/^[a-z]{2}$/.test(s)) return { type: 'state', state: s };
  return { type: 'city', city: s };
}

function territoryMatches(recordCity, territory, rules) {
  const t = parseTerritory(territory);
  if (t.type === 'none') return true;
  const city = cityName(recordCity);
  if (!city) return false; // cannot verify territory without a city
  if (t.type === 'region') return rules.tampaBayCities.includes(city);
  if (t.type === 'cityState') return city === t.city;
  if (t.type === 'city') return city === t.city;
  if (t.type === 'state') return stateName(recordCity) === t.state;
  return false;
}

// ---------------------------------------------------------------------------
// qualifyRecord — PURE. One record in, one verdict out. No state touched.
// Returns { verdict: 'QUALIFIED'|'NOT-A-FIT', score, reasons: [codes...] }
// Reason codes: NO_PHONE, TRADE_MISMATCH, OUT_OF_TERRITORY,
//               NO_REVIEW_DATA, LOW_REVIEW_COUNT, LOW_RATING, LOW_SCORE
// ---------------------------------------------------------------------------

function qualifyRecord(record, options = {}) {
  const rules = mergeRules(options.rules);
  const reasons = [];
  let score = 0;

  // Phone — hard gate + biggest points.
  const phoneDigits = String(record.phoneDigits || String(record.phone || '').replace(/\D/g, '')).replace(/\D/g, '');
  if (phoneDigits.length >= 10) score += rules.points.phone;
  else if (rules.requirePhone) reasons.push('NO_PHONE');

  // Trade — hard gate.
  if (!tradeMatches(record.trade, options.trade)) reasons.push('TRADE_MISMATCH');

  // Territory — hard gate.
  if (!territoryMatches(record.city, options.territory, rules)) reasons.push('OUT_OF_TERRITORY');

  // Reviews — hard gates + points.
  const reviews = record.reviews || { count: null, rating: null };
  const hasReviewData = reviews.count !== null && reviews.count !== undefined;
  if (!hasReviewData) {
    if (rules.requireReviewData) reasons.push('NO_REVIEW_DATA');
  } else {
    if (reviews.count >= rules.minReviewCount) score += rules.points.reviewCount;
    else reasons.push('LOW_REVIEW_COUNT');
    if (reviews.rating !== null && reviews.rating !== undefined) {
      if (reviews.rating >= rules.minRating) score += rules.points.rating;
      else reasons.push('LOW_RATING');
    }
  }

  // Soft points.
  if (record.email) score += rules.points.email;
  if (record.website) score += rules.points.website;

  if (reasons.length === 0 && score < rules.minScore) reasons.push('LOW_SCORE');

  return {
    verdict: reasons.length === 0 ? 'QUALIFIED' : 'NOT-A-FIT',
    score,
    reasons,
  };
}

// ---------------------------------------------------------------------------
// runQualifier — applies qualifyRecord to every record at stage 'prospector'
// that has not already been evaluated (pass {recheck:true} to re-evaluate
// NOT-A-FIT records). QUALIFIED records are advanced by the caller's
// advanceFn (exactly one stage). Mutates records; caller persists.
// ---------------------------------------------------------------------------

function runQualifier(state, options, advanceFn) {
  const rules = mergeRules(options.rules);
  const evaluated = [];
  const qualified = [];
  const notFit = [];
  let skippedAlreadyEvaluated = 0;

  for (const prospect of state.prospects) {
    if (prospect.stage !== 'prospector') continue;
    if (prospect.qualification && !options.recheck) { skippedAlreadyEvaluated++; continue; }

    const result = qualifyRecord(prospect, { ...options, rules });
    prospect.fit = result.score;
    prospect.qualification = {
      verdict: result.verdict,
      score: result.score,
      reasons: result.reasons,
      targetTrade: options.trade || '',
      targetTerritory: options.territory || '',
      rules: {
        requirePhone: rules.requirePhone,
        minReviewCount: rules.minReviewCount,
        minRating: rules.minRating,
        minScore: rules.minScore,
      },
      at: new Date().toISOString(),
    };

    if (result.verdict === 'QUALIFIED') {
      // advanceFn moves the record exactly one stage and writes the
      // 'qualifier' handoff entry into the record's log.
      if (typeof advanceFn === 'function') advanceFn(prospect, `QUALIFIED by Qualifier — score ${result.score}/100, no rule failures. Handoff: Prospector -> Qualifier.`);
      qualified.push(prospect.id);
    } else {
      prospect.log.push({
        at: new Date().toISOString(),
        agent: 'qualifier',
        note: `NOT-A-FIT by Qualifier — score ${result.score}/100, reasons: ${result.reasons.join(', ')}. Stays at Prospector stage.`,
      });
      notFit.push({ id: prospect.id, company: prospect.company, score: result.score, reasons: result.reasons });
    }
    evaluated.push(prospect.id);
  }

  return { evaluated: evaluated.length, qualified, notFit, skippedAlreadyEvaluated };
}

module.exports = { DEFAULT_RULES, mergeRules, tradeMatches, territoryMatches, qualifyRecord, runQualifier };
