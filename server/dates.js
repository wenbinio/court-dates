'use strict';
// Date helpers. Every date is a plain 'YYYY-MM-DD' string, handled in UTC so the
// host's time zone never shifts a court date.

const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const DOW_LONG = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MON_LONG = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August',
  'September', 'October', 'November', 'December'];

function parse(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso || '');
  if (!m) throw new Error('Bad date: ' + iso);
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  if (d.getUTCMonth() !== +m[2] - 1) throw new Error('Bad date: ' + iso);
  return d;
}

function fmt(d) {
  return d.toISOString().slice(0, 10);
}

function isIso(s) {
  try { parse(s); return true; } catch (e) { return false; }
}

function addDays(iso, n) {
  const d = parse(iso);
  d.setUTCDate(d.getUTCDate() + n);
  return fmt(d);
}

function dow(iso) {
  return parse(iso).getUTCDay();
}

// 'Fri 11 Dec 2026'; the year is dropped when it equals refYear.
function short(iso, refYear) {
  const d = parse(iso);
  const base = DOW[d.getUTCDay()] + ' ' + d.getUTCDate() + ' ' + MON[d.getUTCMonth()];
  return refYear && d.getUTCFullYear() === refYear ? base : base + ' ' + d.getUTCFullYear();
}

function long(iso) {
  const d = parse(iso);
  return DOW_LONG[d.getUTCDay()] + ' ' + d.getUTCDate() + ' ' + MON_LONG[d.getUTCMonth()] + ' ' + d.getUTCFullYear();
}

function year(iso) {
  return parse(iso).getUTCFullYear();
}

module.exports = { parse, fmt, isIso, addDays, dow, short, long, year, DOW, DOW_LONG, MON, MON_LONG };
