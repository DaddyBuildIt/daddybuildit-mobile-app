// Pure math for the shop calculators. No DOM. Money is whole cents.
// Rounding happens once per line total, half up (plan: "The pricing engine").
export const LIMITS = { maxDollars: 1e9, maxHours: 1e6 };

// Half up, with a tiny nudge so 1.005 * 100 style float noise lands on the half.
export function roundHalfUp(x) {
  if (!Number.isFinite(x)) return NaN;
  const r = x < 0 ? -Math.floor(-x + 0.5 + 1e-9) : Math.floor(x + 0.5 + 1e-9);
  return r === 0 ? 0 : r; // never negative zero
}

// Text to a plain number. Blank, junk, negative or huge gives null.
export function parseNumber(text, max = Infinity) {
  if (typeof text === 'number') text = String(text);
  if (typeof text !== 'string') return null;
  const t = text.replace(/[$,\s%]/g, '');
  if (t === '') return null;
  if (!/^\d*\.?\d*$/.test(t) || t === '.') return null;
  const n = Number(t);
  if (!Number.isFinite(n) || n < 0 || n > max) return null;
  return n;
}

// Text to whole cents. Blank gives null.
export function parseMoney(text) {
  const n = parseNumber(text, LIMITS.maxDollars);
  return n === null ? null : roundHalfUp(n * 100);
}

export function formatMoney(cents) {
  if (cents === null || cents === undefined || !Number.isFinite(cents)) return '-';
  const c = roundHalfUp(cents);
  const abs = Math.abs(c);
  const dollars = Math.floor(abs / 100);
  const rem = String(abs % 100).padStart(2, '0');
  const body = '$' + dollars.toLocaleString('en-US') + '.' + rem;
  return c < 0 ? '-' + body : body;
}

export function formatPercent(p, digits = 1) {
  if (p === null || p === undefined || !Number.isFinite(p)) return '-';
  let s = (Math.round((p + Number.EPSILON) * 10 ** digits) / 10 ** digits).toFixed(digits);
  if (Number(s) === 0) s = (0).toFixed(digits);
  return s + '%';
}

export function formatNumber(n, digits = 1) {
  if (n === null || n === undefined || !Number.isFinite(n)) return '-';
  let s = n.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: digits });
  if (s === '-0') s = '0';
  return s;
}

// 1. Your true shop rate.
// rate = (yearly overhead + pay you want) / billable hours in a year
export function shopRate({ overheadMonthlyCents = [], payYearCents, weeks, hoursPerWeek, billablePct }) {
  const monthly = overheadMonthlyCents.reduce((a, c) => a + (c || 0), 0);
  const yearlyOverheadCents = monthly * 12;
  const pay = payYearCents || 0;
  const out = { monthlyOverheadCents: monthly, yearlyOverheadCents, payYearCents: pay, ok: false };
  if (weeks === null || weeks === undefined || hoursPerWeek === null || hoursPerWeek === undefined ||
      billablePct === null || billablePct === undefined) { out.reason = 'missing'; return out; }
  if (weeks > 52 || hoursPerWeek > 168 || billablePct > 100) { out.reason = 'range'; return out; }
  const billableHours = weeks * hoursPerWeek * billablePct / 100;
  out.billableHours = billableHours;
  if (!(billableHours > 0)) { out.reason = 'nohours'; return out; }
  out.rateCents = roundHalfUp((yearlyOverheadCents + pay) / billableHours);
  out.overheadPerHourCents = roundHalfUp(yearlyOverheadCents / billableHours);
  out.payPerHourCents = out.rateCents - out.overheadPerHourCents; // splits always add to the rate
  out.ok = true;
  return out;
}

// 2. What a finished job really paid per hour.
// paid/hr = (price - fees - materials - other costs - overhead for those hours) / hours
export function jobCheck({ priceCents, materialsCents, otherCents, feePct, hours, overheadPerHourCents, wantedPayPerHourCents }) {
  const price = priceCents || 0, mat = materialsCents || 0, other = otherCents || 0;
  const fp = feePct || 0;
  const out = { ok: false };
  if (priceCents === null || priceCents === undefined) { out.reason = 'noprice'; return out; }
  if (!(hours > 0)) { out.reason = 'nohours'; return out; }
  if (fp > 100) { out.reason = 'range'; return out; }
  const ovh = overheadPerHourCents || 0;
  const feesCents = roundHalfUp(price * fp / 100);
  const overheadCents = roundHalfUp(ovh * hours);
  const netCents = price - feesCents - mat - other - overheadCents;
  Object.assign(out, { priceCents: price, feesCents, materialsCents: mat, otherCents: other, overheadCents, netCents, hours });
  out.paidPerHourCents = roundHalfUp(netCents / hours);
  // Plan's "profit per hour": (price - materials - extras) / hours. Fees counted as an extra, overhead not.
  out.beforeOverheadPerHourCents = roundHalfUp((price - feesCents - mat - other) / hours);
  if (wantedPayPerHourCents !== null && wantedPayPerHourCents !== undefined && wantedPayPerHourCents > 0) {
    out.wantedPayPerHourCents = wantedPayPerHourCents;
    out.gapPerHourCents = out.paidPerHourCents - wantedPayPerHourCents;
    // price P where P - P*fee - mat - other - overhead = wanted * hours
    if (fp < 100) {
      const wantedTotal = roundHalfUp(wantedPayPerHourCents * hours);
      out.wantedTotalCents = wantedTotal;
      out.priceToHitCents = roundHalfUp((wantedTotal + mat + other + overheadCents) / (1 - fp / 100));
    } else out.priceToHitCents = null;
  }
  out.ok = true;
  return out;
}

// 3. Margin against markup. Give cost and ONE of markup, margin, price.
// price = cost x (1 + markup)   price = cost / (1 - margin)   margin = profit / price   markup = profit / cost
export function marginMarkup({ costCents, known, value }) {
  const out = { ok: false, known };
  if (costCents === null || costCents === undefined) { out.reason = 'nocost'; return out; }
  if (value === null || value === undefined) { out.reason = 'novalue'; return out; }
  let price;
  if (known === 'markup') {
    price = roundHalfUp(costCents * (1 + value / 100));
  } else if (known === 'margin') {
    if (value >= 100) { out.reason = 'margin100'; return out; }
    price = roundHalfUp(costCents / (1 - value / 100));
  } else if (known === 'price') {
    price = value; // cents
  } else { out.reason = 'badknown'; return out; }
  const profit = price - costCents;
  out.costCents = costCents; out.priceCents = price; out.profitCents = profit;
  out.markupPct = costCents > 0 ? profit / costCents * 100 : null;
  out.marginPct = price > 0 ? profit / price * 100 : null;
  if (known === 'markup') out.markupPct = value;
  if (known === 'margin') out.marginPct = value;
  if (out.markupPct === null && out.marginPct === null) { out.reason = 'zero'; return out; }
  out.ok = true;
  return out;
}

// Margin that goes with a markup, for the one-line mix-up note.
export function marginFromMarkup(markupPct) {
  if (!Number.isFinite(markupPct) || markupPct < 0) return null;
  return markupPct / (100 + markupPct) * 100;
}
