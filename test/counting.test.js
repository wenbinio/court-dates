'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { compute, nonWorkingReason } = require('../server/counting');
const { RULES } = require('../server/rules');
const { dow } = require('../server/dates');
const { HOLIDAYS } = require('../server/holidays');

const civil = RULES.civil;
const kinds = (r) => r.steps.map((s) => s.date.slice(8) + ':' + s.kind).join(' ');

test('5 working days from Fri 4 Dec 2026 is Fri 11 Dec', () => {
  const r = compute({ start: '2026-12-04', amount: 5, unit: 'working_days', rule: civil });
  assert.equal(r.ok, true);
  assert.equal(r.due, '2026-12-11');
  assert.equal(kinds(r), '04:start 05:skipped 06:skipped 07:counted 08:counted 09:counted 10:counted 11:counted');
  assert.equal(r.steps[1].reason, 'Saturday');
});

test('working days skip a public holiday', () => {
  // Thu 24 Dec 2026 + 2 working days: Fri 25 is Christmas, then the weekend.
  const r = compute({ start: '2026-12-24', amount: 2, unit: 'working_days', rule: civil });
  assert.equal(r.due, '2026-12-29');
  assert.equal(r.steps.find((s) => s.date === '2026-12-25').reason, 'Christmas Day');
});

test('a period of 6 days or less excludes non-court days', () => {
  // 5 days from Fri 4 Dec counts like working days: O. 3 r. 3(6).
  const r = compute({ start: '2026-12-04', amount: 5, unit: 'days', rule: civil });
  assert.equal(r.due, '2026-12-11');
  assert.ok(r.basis.some((b) => b.includes('6 days or less')));
});

test('6 days is still a short period, 7 days is not', () => {
  const six = compute({ start: '2026-12-04', amount: 6, unit: 'days', rule: civil });
  assert.equal(six.due, '2026-12-14');
  const seven = compute({ start: '2026-12-04', amount: 7, unit: 'days', rule: civil });
  assert.equal(seven.due, '2026-12-11');
  assert.ok(!seven.basis.some((b) => b.includes('6 days or less')));
});

test('one week is 7 days, so it is not a short period', () => {
  const r = compute({ start: '2026-12-04', amount: 1, unit: 'weeks', rule: civil });
  assert.equal(r.due, '2026-12-11');
});

test('a longer period counts every day', () => {
  // 14 days from Mon 7 Dec 2026 ends Mon 21 Dec, a working day.
  const r = compute({ start: '2026-12-07', amount: 14, unit: 'days', rule: RULES.family });
  assert.equal(r.due, '2026-12-21');
  assert.equal(r.steps.filter((s) => s.kind === 'counted').length, 14);
  assert.equal(r.steps.filter((s) => s.kind === 'skipped').length, 0);
});

test('a last day on a non-court day moves to the next working day', () => {
  // 14 days from Fri 11 Dec 2026 ends Fri 25 Dec (Christmas), then Sat, Sun, so Mon 28 Dec.
  const r = compute({ start: '2026-12-11', amount: 14, unit: 'days', rule: civil });
  assert.equal(r.due, '2026-12-28');
  assert.equal(r.steps[r.steps.length - 1].kind, 'rolled');
  assert.equal(r.steps.find((s) => s.date === '2026-12-25').kind, 'skipped');
  assert.ok(r.basis.some((b) => b.includes('O. 3 r. 3(7)')));
});

test('a holiday on a Sunday makes the Monday a non-court day', () => {
  assert.equal(nonWorkingReason('2027-02-08'), 'Chinese New Year (observed)');
  // 14 days from Mon 25 Jan 2027 ends Mon 8 Feb, which is observed, so Tue 9 Feb.
  const r = compute({ start: '2027-01-25', amount: 14, unit: 'days', rule: civil });
  assert.equal(r.due, '2027-02-09');
});

test('no verified rule means no counting', () => {
  const r = compute({ start: '2026-12-04', amount: 5, unit: 'days', rule: null });
  assert.equal(r.ok, false);
});

// ---------- Criminal: Interpretation Act 1965, s 50 ----------

const criminal = RULES.criminal;

test('criminal: 14 days from Fri 11 Dec 2026 ends on Christmas, so Sat 26 Dec', () => {
  const r = compute({ start: '2026-12-11', amount: 14, unit: 'days', rule: criminal });
  assert.equal(r.due, '2026-12-26');
  assert.equal(r.steps.find((s) => s.date === '2026-12-25').reason, 'Christmas Day');
  assert.ok(r.basis.some((b) => b.includes('s. 50(b)')));
  // Under the civil rules the Saturday and Sunday are skipped as well.
  assert.equal(compute({ start: '2026-12-11', amount: 14, unit: 'days', rule: civil }).due, '2026-12-28');
});

test('criminal: a period that ends on a Saturday stays there', () => {
  const r = compute({ start: '2026-12-05', amount: 14, unit: 'days', rule: criminal });
  assert.equal(r.due, '2026-12-19');
  assert.equal(r.basis.some((b) => b.includes('s. 50(b)')), false);
  assert.equal(compute({ start: '2026-12-05', amount: 14, unit: 'days', rule: civil }).due, '2026-12-21');
});

test('criminal: a period that ends on a Sunday moves to the Monday', () => {
  const r = compute({ start: '2026-12-06', amount: 14, unit: 'days', rule: criminal });
  assert.equal(r.due, '2026-12-21');
});

test('criminal: a short period skips Sundays and holidays but counts Saturdays', () => {
  const r = compute({ start: '2026-12-04', amount: 5, unit: 'days', rule: criminal });
  assert.equal(r.due, '2026-12-10');
  assert.equal(kinds(r), '04:start 05:counted 06:skipped 07:counted 08:counted 09:counted 10:counted');
  assert.ok(r.basis.some((b) => b.includes('s. 50(d)')));
});

test('criminal: a public holiday on a Saturday is still left out', () => {
  // 14 days from Sat 17 Apr 2027 ends on Sat 1 May, Labour Day; Sun 2 May is out too.
  const r = compute({ start: '2027-04-17', amount: 14, unit: 'days', rule: criminal });
  assert.equal(r.due, '2027-05-03');
});

test('criminal: a period in working days is refused', () => {
  const r = compute({ start: '2026-12-04', amount: 5, unit: 'working_days', rule: criminal });
  assert.equal(r.ok, false);
  assert.match(r.reason, /working day/);
});

test('criminal: every count cites s. 50 and says how far it reaches', () => {
  const r = compute({ start: '2026-12-04', amount: 14, unit: 'days', rule: criminal });
  assert.equal(r.citation, 'Interpretation Act 1965, s. 50');
  assert.match(r.basis[r.basis.length - 1], /written law/);
});

test('criminal: a year without holidays says only Sundays were skipped', () => {
  const r = compute({ start: '2027-12-20', amount: 28, unit: 'days', rule: criminal });
  assert.ok(r.warnings.some((w) => w.includes('2028') && w.includes('only Sundays')));
});

test('a year without a holiday list is flagged', () => {
  const r = compute({ start: '2027-12-20', amount: 28, unit: 'days', rule: civil });
  assert.ok(r.warnings.some((w) => w.includes('2028')));
});

test('bad input is refused', () => {
  assert.equal(compute({ start: 'tomorrow', amount: 5, unit: 'days', rule: civil }).ok, false);
  assert.equal(compute({ start: '2026-12-04', amount: 0, unit: 'days', rule: civil }).ok, false);
});

test('the holiday list matches the gazetted weekdays', () => {
  // Weekdays as printed in Gazette Notifications No. 2258 and No. 3467.
  const printed = {
    '2026-01-01': 4, '2026-02-17': 2, '2026-02-18': 3, '2026-03-21': 6, '2026-04-03': 5, '2026-05-01': 5,
    '2026-05-27': 3, '2026-05-31': 0, '2026-08-09': 0, '2026-11-08': 0, '2026-12-25': 5,
    '2027-01-01': 5, '2027-02-06': 6, '2027-02-07': 0, '2027-03-10': 3, '2027-03-26': 5, '2027-05-01': 6,
    '2027-05-17': 1, '2027-05-20': 4, '2027-08-09': 1, '2027-10-28': 4, '2027-12-25': 6,
  };
  for (const [date, weekday] of Object.entries(printed)) {
    assert.ok(HOLIDAYS[date], date + ' missing');
    assert.equal(dow(date), weekday, date);
  }
  // Every Sunday holiday has its observed Monday.
  for (const date of Object.keys(printed)) {
    if (dow(date) === 0) {
      const d = new Date(date + 'T00:00:00Z');
      d.setUTCDate(d.getUTCDate() + 1);
      assert.ok(HOLIDAYS[d.toISOString().slice(0, 10)], 'observed day after ' + date);
    }
  }
});
