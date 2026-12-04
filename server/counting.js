'use strict';
// Counting engine: turns "within N days of X" into a date, and keeps the
// day-by-day working so anyone can check it.
//
// The engine itself holds no legal rule. Each rule comes from rules.js with its
// citation, and the holiday list comes from holidays.js with its source.

const { addDays, dow, isIso } = require('./dates');
const { HOLIDAYS, COVERED_YEARS } = require('./holidays');

// Bounds. Each counted day is kept as a step, so a period has to stay small
// enough to show; no direction sets one longer than this.
const MAX_DAYS = 730;
const MIN_START = '2000-01-01';
const MAX_START = '2100-12-31';
const UNITS = ['working_days', 'days', 'weeks'];

// Why a day is not a working day, or null if it is one.
function nonWorkingReason(iso) {
  if (HOLIDAYS[iso]) return HOLIDAYS[iso];
  const d = dow(iso);
  if (d === 6) return 'Saturday';
  if (d === 0) return 'Sunday';
  return null;
}

function isWorkingDay(iso) {
  return nonWorkingReason(iso) === null;
}

// Why a day is left out of a count under this rule, or null if it counts.
// Every rule leaves out Sundays and public holidays; Saturdays only where the
// rule says so (the Interpretation Act does not).
function excludedReason(iso, rule) {
  const reason = nonWorkingReason(iso);
  if (reason === 'Saturday' && rule.saturdayExcluded === false) return null;
  return reason;
}

// Why this rule cannot count a period in this unit, or null if it can.
function cannotCount(rule, unit) {
  if (!rule) return 'No verified counting rule for this practice area.';
  if (unit === 'working_days' && !rule.workingDays) return rule.noWorkingDays;
  return null;
}

// Count `amount` days after `start`, skipping the days this rule leaves out.
function countWorkingDays(start, amount, steps, rule) {
  let day = start;
  let n = 0;
  while (n < amount) {
    day = addDays(day, 1);
    const reason = excludedReason(day, rule);
    if (reason) {
      steps.push({ date: day, kind: 'skipped', reason });
    } else {
      n += 1;
      steps.push({ date: day, kind: 'counted', n });
    }
  }
  return day;
}

// start:  'YYYY-MM-DD', the day the period runs from (order date, service date).
// amount: whole number of units.
// unit:   'working_days' | 'days' | 'weeks'.
// rule:   an entry from rules.js, or null when no verified rule applies.
//
// Returns { ok, due, steps, basis, citation, warnings } or { ok: false, reason }.
function compute({ start, amount, unit, rule }) {
  if (!isIso(start)) return { ok: false, reason: 'No start date.' };
  if (start < MIN_START || start > MAX_START) return { ok: false, reason: 'That start date is out of range.' };
  if (!Number.isInteger(amount) || amount < 1 || !UNITS.includes(unit)) return { ok: false, reason: 'No period.' };
  if ((unit === 'weeks' ? amount * 7 : amount) > MAX_DAYS) return { ok: false, reason: 'Periods longer than 2 years are not counted here.' };
  const refused = cannotCount(rule, unit);
  if (refused) return { ok: false, reason: refused };

  const steps = [{ date: start, kind: 'start' }];
  const basis = [];
  let due;

  if (unit === 'working_days') {
    due = countWorkingDays(start, amount, steps, rule);
    basis.push(rule.startExcluded);
    basis.push('The direction counts in working days. ' + rule.workingDays);
  } else {
    const days = unit === 'weeks' ? amount * 7 : amount;
    if (rule.shortPeriodMax !== null && days <= rule.shortPeriodMax) {
      due = countWorkingDays(start, days, steps, rule);
      basis.push(rule.startExcluded);
      basis.push(rule.shortPeriod);
    } else {
      for (let i = 1; i <= days; i += 1) {
        steps.push({ date: addDays(start, i), kind: 'counted', n: i });
      }
      due = addDays(start, days);
      basis.push(rule.startExcluded);
      if (rule.rollForward) {
        let moved = false;
        while (excludedReason(due, rule)) {
          const last = steps[steps.length - 1];
          if (last.date === due) {
            last.kind = 'skipped';
            last.reason = excludedReason(due, rule);
            delete last.n;
          } else {
            steps.push({ date: due, kind: 'skipped', reason: excludedReason(due, rule) });
          }
          due = addDays(due, 1);
          moved = true;
        }
        if (moved) {
          steps.push({ date: due, kind: 'rolled' });
          basis.push(rule.rollForward);
        }
      }
    }
  }

  if (rule.scope) basis.push(rule.scope);

  const warnings = [];
  const years = new Set(steps.map((s) => s.date.slice(0, 4)));
  const skippedDays = rule.saturdayExcluded === false ? 'Sundays' : 'weekends';
  for (const y of years) {
    if (!COVERED_YEARS.includes(y)) {
      warnings.push('Public holidays for ' + y + ' are not loaded, so only ' + skippedDays + ' were skipped in that year.');
    }
  }

  return { ok: true, due, steps, basis, citation: rule.citation, sourceUrl: rule.sourceUrl, warnings };
}

module.exports = { compute, cannotCount, nonWorkingReason, isWorkingDay, MAX_DAYS };
