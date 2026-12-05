import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as c from './calc-core.mjs';

test('roundHalfUp: half goes up, no negative zero', () => {
  assert.equal(c.roundHalfUp(0.5), 1);
  assert.equal(c.roundHalfUp(2.5), 3);
  assert.equal(c.roundHalfUp(1.005 * 100), 101);
  assert.equal(c.roundHalfUp(-0.2), 0);
  assert.ok(Object.is(c.roundHalfUp(-0.2), 0));
  assert.ok(Number.isNaN(c.roundHalfUp(Infinity)));
});

test('parse: money, blanks, junk, negatives, huge', () => {
  assert.equal(c.parseMoney('$1,234.56'), 123456);
  assert.equal(c.parseMoney('1.005'), 101);
  assert.equal(c.parseMoney(''), null);
  assert.equal(c.parseMoney('abc'), null);
  assert.equal(c.parseMoney('-5'), null);
  assert.equal(c.parseMoney('.'), null);
  assert.equal(c.parseMoney('1e9999'), null);
  assert.equal(c.parseMoney('2000000000'), null);
  assert.equal(c.parseNumber('30%'), 30);
});

test('formatMoney', () => {
  assert.equal(c.formatMoney(123456), '$1,234.56');
  assert.equal(c.formatMoney(5), '$0.05');
  assert.equal(c.formatMoney(0), '$0.00');
  assert.equal(c.formatMoney(-0), '$0.00');
  assert.equal(c.formatMoney(-250), '-$2.50');
  assert.equal(c.formatMoney(100000000000), '$1,000,000,000.00');
  assert.equal(c.formatMoney(NaN), '-');
  assert.equal(c.formatMoney(Infinity), '-');
  assert.equal(c.formatMoney(null), '-');
});

test('formatPercent: no negative zero', () => {
  assert.equal(c.formatPercent(23.0769), '23.1%');
  assert.equal(c.formatPercent(-0.01), '0.0%');
  assert.equal(c.formatPercent(NaN), '-');
});

// Hand worked: overhead 600 + 150 per month = 750 x 12 = 9,000. Pay 60,000.
// Billable hours = 48 x 40 x 50% = 960. Rate = 69,000 / 960 = 71.875 -> $71.88.
// Overhead/hr = 9,000 / 960 = 9.375 -> $9.38. Pay/hr = 71.88 - 9.38 = 62.50.
test('shopRate worked example', () => {
  const r = c.shopRate({ overheadMonthlyCents: [60000, 15000], payYearCents: 6000000, weeks: 48, hoursPerWeek: 40, billablePct: 50 });
  assert.equal(r.ok, true);
  assert.equal(r.yearlyOverheadCents, 900000);
  assert.equal(r.billableHours, 960);
  assert.equal(r.rateCents, 7188);
  assert.equal(r.overheadPerHourCents, 938);
  assert.equal(r.payPerHourCents, 6250);
  assert.equal(r.overheadPerHourCents + r.payPerHourCents, r.rateCents);
});

test('shopRate edge cases', () => {
  const base = { overheadMonthlyCents: [100000], payYearCents: 5000000, weeks: 50, hoursPerWeek: 40, billablePct: 50 };
  assert.equal(c.shopRate({ ...base, hoursPerWeek: 0 }).ok, false);
  assert.equal(c.shopRate({ ...base, hoursPerWeek: 0 }).reason, 'nohours');
  assert.equal(c.shopRate({ ...base, billablePct: 0 }).reason, 'nohours');
  assert.equal(c.shopRate({ ...base, weeks: 0 }).reason, 'nohours');
  assert.equal(c.shopRate({ ...base, weeks: null }).reason, 'missing');
  assert.equal(c.shopRate({ ...base, billablePct: 101 }).reason, 'range');
  assert.equal(c.shopRate({ ...base, weeks: 53 }).reason, 'range');
  const blank = c.shopRate({ ...base, overheadMonthlyCents: [], payYearCents: null });
  assert.equal(blank.ok, true);
  assert.equal(blank.rateCents, 0);
  const big = c.shopRate({ overheadMonthlyCents: [1e11], payYearCents: 1e11, weeks: 52, hoursPerWeek: 168, billablePct: 100 });
  assert.equal(big.ok, true);
  assert.ok(Number.isFinite(big.rateCents));
});

// Hand worked: price 2,000.00, fee 3% = 60.00, materials 400, other 100,
// overhead 9.38 x 30 h = 281.40. Net = 2000 - 60 - 400 - 100 - 281.40 = 1158.60. /30 = 38.62/hr.
// Wanted 62.50 -> gap -23.88. Price to hit: (62.50x30 = 1875 + 400 + 100 + 281.40) / 0.97 = 2656.40/0.97 = 2738.56...
test('jobCheck worked example', () => {
  const r = c.jobCheck({ priceCents: 200000, materialsCents: 40000, otherCents: 10000, feePct: 3, hours: 30, overheadPerHourCents: 938, wantedPayPerHourCents: 6250 });
  assert.equal(r.ok, true);
  assert.equal(r.feesCents, 6000);
  assert.equal(r.overheadCents, 28140);
  assert.equal(r.netCents, 115860);
  assert.equal(r.paidPerHourCents, 3862);
  assert.equal(r.gapPerHourCents, 3862 - 6250);
  assert.equal(r.wantedTotalCents, 187500);
  assert.equal(r.priceToHitCents, Math.round(265640 / 0.97));
  assert.equal(r.priceToHitCents, 273856);
  // plan's profit per hour: (2000 - 60 - 400 - 100) / 30 = 48.00
  assert.equal(r.beforeOverheadPerHourCents, 4800);
  // charging that price really does hit the wanted rate
  const again = c.jobCheck({ priceCents: r.priceToHitCents, materialsCents: 40000, otherCents: 10000, feePct: 3, hours: 30, overheadPerHourCents: 938, wantedPayPerHourCents: 6250 });
  assert.ok(Math.abs(again.paidPerHourCents - 6250) <= 1);
});

test('jobCheck edge cases', () => {
  const b = { priceCents: 100000, materialsCents: 10000, otherCents: 0, feePct: 0, hours: 10, overheadPerHourCents: 0 };
  assert.equal(c.jobCheck(b).paidPerHourCents, 9000);
  assert.equal(c.jobCheck({ ...b, hours: 0 }).reason, 'nohours');
  assert.equal(c.jobCheck({ ...b, hours: null }).ok, false);
  assert.equal(c.jobCheck({ ...b, priceCents: null }).reason, 'noprice');
  assert.equal(c.jobCheck({ ...b, feePct: 101 }).reason, 'range');
  const f100 = c.jobCheck({ ...b, feePct: 100, wantedPayPerHourCents: 5000 });
  assert.equal(f100.ok, true);
  assert.equal(f100.feesCents, 100000);
  assert.equal(f100.priceToHitCents, null);
  assert.equal(c.jobCheck({ ...b, priceCents: 0, materialsCents: 0 }).paidPerHourCents, 0);
  // half cent: 10 cents x 5% = 0.5 cent -> 1 cent
  assert.equal(c.jobCheck({ ...b, priceCents: 10, materialsCents: 0, feePct: 5, hours: 1 }).feesCents, 1);
  const loss = c.jobCheck({ ...b, materialsCents: 200000 });
  assert.equal(loss.paidPerHourCents, -10000);
  const huge = c.jobCheck({ ...b, priceCents: 1e11, hours: 1e6 });
  assert.ok(Number.isFinite(huge.paidPerHourCents));
});

// Hand worked: cost 100.00. 30% markup -> 130.00, profit 30.00, margin 23.0769% (23.1).
// 30% margin -> 100 / 0.7 = 142.857 -> 142.86, markup 42.86%... from value, margin kept at 30.
test('marginMarkup worked examples', () => {
  const a = c.marginMarkup({ costCents: 10000, known: 'markup', value: 30 });
  assert.equal(a.priceCents, 13000);
  assert.equal(a.profitCents, 3000);
  assert.equal(a.marginPct.toFixed(1), '23.1');
  assert.equal(a.markupPct, 30);
  const b = c.marginMarkup({ costCents: 10000, known: 'margin', value: 30 });
  assert.equal(b.priceCents, 14286);
  assert.equal(b.profitCents, 4286);
  assert.equal(b.markupPct.toFixed(2), '42.86');
  const p = c.marginMarkup({ costCents: 10000, known: 'price', value: 20000 });
  assert.equal(p.markupPct, 100);
  assert.equal(p.marginPct, 50);
  assert.equal(p.profitCents, 10000);
  assert.equal(c.marginFromMarkup(30).toFixed(1), '23.1');
  assert.equal(c.marginFromMarkup(100), 50);
});

test('marginMarkup edge cases', () => {
  assert.equal(c.marginMarkup({ costCents: 10000, known: 'margin', value: 100 }).reason, 'margin100');
  assert.equal(c.marginMarkup({ costCents: 10000, known: 'margin', value: 250 }).reason, 'margin100');
  assert.equal(c.marginMarkup({ costCents: 10000, known: 'margin', value: 99.9 }).ok, true);
  assert.equal(c.marginMarkup({ costCents: null, known: 'markup', value: 30 }).reason, 'nocost');
  assert.equal(c.marginMarkup({ costCents: 10000, known: 'markup', value: null }).reason, 'novalue');
  // zero cost: markup undefined, margin 100 when price > 0
  const z = c.marginMarkup({ costCents: 0, known: 'price', value: 5000 });
  assert.equal(z.ok, true);
  assert.equal(z.markupPct, null);
  assert.equal(z.marginPct, 100);
  assert.equal(c.marginMarkup({ costCents: 0, known: 'price', value: 0 }).ok, false);
  // price below cost: negative profit, never negative zero
  const loss = c.marginMarkup({ costCents: 10000, known: 'price', value: 8000 });
  assert.equal(loss.profitCents, -2000);
  assert.equal(loss.marginPct, -25);
  const even = c.marginMarkup({ costCents: 10000, known: 'price', value: 10000 });
  assert.equal(even.profitCents, 0);
  assert.ok(Object.is(even.profitCents, 0));
  // 0% markup
  assert.equal(c.marginMarkup({ costCents: 10000, known: 'markup', value: 0 }).priceCents, 10000);
  // half cent: cost 5 cents x 110% = 5.5 -> 6
  assert.equal(c.marginMarkup({ costCents: 5, known: 'markup', value: 10 }).priceCents, 6);
  // very large
  const big = c.marginMarkup({ costCents: 1e11, known: 'markup', value: 1e6 });
  assert.ok(Number.isFinite(big.priceCents));
});
