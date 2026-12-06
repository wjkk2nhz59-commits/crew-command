// Station 1 — PROSPECTOR
// Single job: turn an imported list of trade companies into clean pipeline
// records at stage 'prospector'. Records come ONLY from the imported list —
// this module never invents or scrapes data. It validates, normalizes and
// dedupes (by company + phone), and flags missing fields instead of hiding them.
'use strict';

// ---------------------------------------------------------------------------
// Normalization helpers
// ---------------------------------------------------------------------------

function cleanStr(v) {
  return v === undefined || v === null ? '' : String(v).trim();
}

// Returns { phone: '(813) 555-0101' style, digits: '8135550101', valid: bool }
function normalizePhone(raw) {
  let digits = cleanStr(raw).replace(/\D/g, '');
  if (digits.length === 11 && digits[0] === '1') digits = digits.slice(1);
  if (digits.length === 10) {
    return {
      phone: `(${digits.slice(0, 3)}) ${digits.slice(3, 6)}-${digits.slice(6)}`,
      digits,
      valid: true,
    };
  }
  return { phone: cleanStr(raw), digits, valid: false };
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// Accepts: {count, rating} object | "142" | "142 (4.7)" | separate fields
// reviewCount / review_count / rating / review_rating on the raw record.
function normalizeReviews(raw) {
  let count = null;
  let rating = null;
  const r = raw.reviews;
  if (r && typeof r === 'object') {
    if (r.count !== undefined && r.count !== null && r.count !== '') count = parseInt(r.count, 10);
    if (r.rating !== undefined && r.rating !== null && r.rating !== '') rating = parseFloat(r.rating);
  } else if (typeof r === 'string' && r.trim() !== '') {
    const nums = r.replace(/,/g, '').match(/\d+(?:\.\d+)?/g) || [];
    if (nums.length >= 1) count = parseInt(nums[0], 10);
    if (nums.length >= 2) rating = parseFloat(nums[1]);
  } else if (typeof r === 'number') {
    count = r;
  }
  const altCount = raw.reviewCount !== undefined ? raw.reviewCount : raw.review_count;
  const altRating = raw.reviewRating !== undefined ? raw.reviewRating : raw.review_rating;
  if (count === null && altCount !== undefined && altCount !== null && altCount !== '') count = parseInt(altCount, 10);
  if ((rating === null || Number.isNaN(rating)) && altRating !== undefined && altRating !== null && altRating !== '') rating = parseFloat(altRating);
  if (Number.isNaN(count)) count = null;
  if (Number.isNaN(rating)) rating = null;
  return { count, rating };
}

// Normalize one raw imported record into the pipeline record shape.
// Returns null (with a reason via `reject`) when there is no company name —
// a record we cannot even identify is not a record.
function normalizeRecord(raw, context = {}) {
  const company = cleanStr(raw.company || raw.name || raw.business);
  if (!company) return { record: null, reject: 'MISSING_COMPANY' };

  const phoneInfo = normalizePhone(raw.phone || raw.phoneNumber || raw.telephone);
  const email = cleanStr(raw.email).toLowerCase();
  const reviews = normalizeReviews(raw);

  const flags = [];
  if (!phoneInfo.digits) flags.push('MISSING_PHONE');
  else if (!phoneInfo.valid) flags.push('INVALID_PHONE');
  if (!email) flags.push('MISSING_EMAIL');
  else if (!EMAIL_RE.test(email)) flags.push('INVALID_EMAIL');
  if (!cleanStr(raw.owner)) flags.push('MISSING_OWNER');
  if (!cleanStr(raw.website)) flags.push('MISSING_WEBSITE');
  if (!cleanStr(raw.city)) flags.push('MISSING_CITY');
  if (!cleanStr(raw.trade || context.trade)) flags.push('MISSING_TRADE');
  if (reviews.count === null && reviews.rating === null) flags.push('MISSING_REVIEWS');

  const record = {
    company,
    trade: cleanStr(raw.trade || context.trade),
    city: cleanStr(raw.city),
    owner: cleanStr(raw.owner),
    phone: phoneInfo.phone,
    phoneDigits: phoneInfo.digits,
    email,
    website: cleanStr(raw.website),
    reviews,
    flags,
    source: 'import',
  };
  return { record, reject: null };
}

// Dedupe key: company + phone, per spec. A record with no phone dedupes on
// company + city so the same phoneless company cannot be imported twice.
function dedupeKey(rec) {
  const company = String(rec.company || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const phone = String(rec.phoneDigits || String(rec.phone || '').replace(/\D/g, '')).replace(/\D/g, '');
  if (phone) return `${company}|${phone}`;
  const city = String(rec.city || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  return `${company}|no-phone|${city}`;
}

// ---------------------------------------------------------------------------
// Minimal CSV parser (quoted fields, commas and newlines inside quotes)
// ---------------------------------------------------------------------------

function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;
  const s = String(text || '');
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (inQuotes) {
      if (c === '"') {
        if (s[i + 1] === '"') { field += '"'; i++; }
        else inQuotes = false;
      } else field += c;
    } else if (c === '"') {
      inQuotes = true;
    } else if (c === ',') {
      row.push(field); field = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && s[i + 1] === '\n') i++;
      row.push(field); field = '';
      if (row.some((f) => String(f).trim() !== '')) rows.push(row);
      row = [];
    } else field += c;
  }
  row.push(field);
  if (row.some((f) => String(f).trim() !== '')) rows.push(row);
  if (rows.length < 2) return [];
  const headers = rows[0].map((h) => String(h).trim());
  return rows.slice(1).map((cells) => {
    const obj = {};
    headers.forEach((h, idx) => { obj[h] = cells[idx] !== undefined ? String(cells[idx]).trim() : ''; });
    return obj;
  });
}

// Accepts: an array of raw records, OR a CSV string, OR {records:[...]},
// OR {csv: "..."} — with optional {trade, territory} context on the payload.
function extractImport(payload) {
  if (Array.isArray(payload)) return { rawList: payload, context: {} };
  if (typeof payload === 'string') return { rawList: parseCsv(payload), context: {} };
  if (payload && typeof payload === 'object') {
    const context = { trade: payload.trade || '', territory: payload.territory || '' };
    if (Array.isArray(payload.records)) return { rawList: payload.records, context };
    if (typeof payload.csv === 'string') return { rawList: parseCsv(payload.csv), context };
  }
  return { rawList: [], context: {} };
}

// ---------------------------------------------------------------------------
// Import: validate + normalize + dedupe, append new records to state at
// stage 'prospector'. Mutates `state.prospects`; caller persists.
// Returns { imported: [prospect...], skipped: [{company, reason}...] }
// ---------------------------------------------------------------------------

function importRecords(state, payload, makeId) {
  const { rawList, context } = extractImport(payload);
  const seen = new Set(state.prospects.map((p) => dedupeKey(p)));
  const imported = [];
  const skipped = [];
  let seq = 0;

  for (const raw of rawList) {
    const { record, reject } = normalizeRecord(raw || {}, context);
    if (!record) {
      skipped.push({ company: cleanStr((raw && (raw.company || raw.name)) || ''), reason: reject });
      continue;
    }
    const key = dedupeKey(record);
    if (seen.has(key)) {
      skipped.push({ company: record.company, reason: 'DUPLICATE' });
      continue;
    }
    seen.add(key);
    seq += 1;
    const prospect = {
      id: makeId(seq),
      ...record,
      stage: 'prospector',
      fit: null,
      qualification: null,
      log: [{
        at: new Date().toISOString(),
        agent: 'prospector',
        note: `Imported by Prospector (source: list import). Flags: ${record.flags.length ? record.flags.join(', ') : 'none'}.`,
      }],
    };
    state.prospects.push(prospect);
    imported.push(prospect);
  }
  return { imported, skipped, received: rawList.length };
}

module.exports = {
  normalizePhone,
  normalizeReviews,
  normalizeRecord,
  dedupeKey,
  parseCsv,
  extractImport,
  importRecords,
};
