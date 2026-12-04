'use strict';
// Helpers shared by every page.

const CD = (() => {
  const parts = location.pathname.split('/').filter(Boolean); // ['s', code, ...]
  const code = parts[1];
  const api = '/api/s/' + code;
  const root = '/s/' + code;

  function pageUrl(page, params = {}) {
    const query = new URLSearchParams(Object.entries(params).filter(([, value]) => value));
    return root + '/' + page + (query.size ? '?' + query : '');
  }

  const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const DOW_LONG = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const MON_LONG = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August',
    'September', 'October', 'November', 'December'];

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  // Dates are 'YYYY-MM-DD' strings, read in UTC so they never shift.
  function d(iso) { return new Date(iso + 'T00:00:00Z'); }
  function addDays(iso, n) { const x = d(iso); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); }
  function dow(iso) { return d(iso).getUTCDay(); }
  function dayNum(iso) { return d(iso).getUTCDate(); }
  function short(iso, refYear) {
    const x = d(iso);
    const base = DOW[x.getUTCDay()] + ' ' + x.getUTCDate() + ' ' + MON[x.getUTCMonth()];
    return refYear && x.getUTCFullYear() === refYear ? base : base + ' ' + x.getUTCFullYear();
  }
  function long(iso, refYear) {
    const x = d(iso);
    const base = DOW_LONG[x.getUTCDay()] + ' ' + x.getUTCDate() + ' ' + MON[x.getUTCMonth()];
    return refYear && x.getUTCFullYear() === refYear ? base : base + ' ' + x.getUTCFullYear();
  }
  function year(iso) { return d(iso).getUTCFullYear(); }

  function time12(t) {
    if (!t) return '';
    const h = +t.slice(0, 2);
    const m = t.slice(3);
    return (h % 12 === 0 ? 12 : h % 12) + (m === '00' ? '' : ':' + m) + (h < 12 ? ' am' : ' pm');
  }

  function clock(ms, withSeconds) {
    const x = new Date(ms);
    const p = (n) => String(n).padStart(2, '0');
    return p(x.getHours()) + ':' + p(x.getMinutes()) + (withSeconds ? ':' + p(x.getSeconds()) : '');
  }

  // How long a delivery took, in plain units.
  function delay(ms) {
    if (ms === null || ms === undefined) return '';
    if (ms < 1000) return ms + ' ms';
    if (ms < 60000) return (ms / 1000).toFixed(1) + ' s';
    return Math.floor(ms / 60000) + ' min ' + Math.round((ms % 60000) / 1000) + ' s';
  }

  function plural(n, word) {
    return n + ' ' + word + (n === 1 ? '' : 's');
  }

  // Source text with the matched spans marked.
  function marked(text, spans) {
    const sorted = (spans || []).slice().sort((x, y) => x[0] - y[0]);
    let out = '';
    let at = 0;
    for (const [s, e] of sorted) {
      if (s < at) continue;
      out += esc(text.slice(at, s)) + '<mark>' + esc(text.slice(s, e)) + '</mark>';
      at = e;
    }
    return out + esc(text.slice(at));
  }

  // One tile per day of a count.
  function tiles(counting) {
    const steps = counting.steps;
    return '<div class="tiles">' + steps.map((s, i) => {
      const last = i === steps.length - 1;
      let label;
      if (s.kind === 'start') label = counting.startLabel || 'Start';
      else if (s.kind === 'skipped') label = 'Skip';
      else if (s.kind === 'rolled') label = 'Due';
      else label = last ? 'Due' : 'Day ' + s.n;
      const cls = s.kind === 'skipped' ? ' skipped' : last ? ' due' : '';
      const title = s.kind === 'skipped' ? ' title="' + esc(s.reason) + '"' : '';
      return '<div class="tile' + cls + '"' + title + '><span>' + DOW[dow(s.date)] + '</span><b>' + dayNum(s.date) +
        '</b><span>' + label + '</span></div>';
    }).join('') + '</div>';
  }

  function skippedText(counting) {
    const skipped = counting.steps.filter((s) => s.kind === 'skipped');
    if (!skipped.length) return '';
    return 'Skipped: ' + skipped.map((s) => short(s.date, year(counting.steps[0].date)) + ' (' + s.reason + ')').join(', ') + '.';
  }

  // A short fingerprint of the dates a calendar is showing. The server makes
  // the same one from the court record; equal fingerprints mean equal dates.
  function digestOf(events) {
    const text = events.map((e) => JSON.stringify([e.id, e.date || 'pending', e.start || '', e.status || 'published',
      e.end || '', e.venue || '', e.hearingType || '', e.judicialOfficer || ''])).sort().join('|');
    let h = 0x811c9dc5;
    for (let i = 0; i < text.length; i += 1) {
      h ^= text.charCodeAt(i);
      h = Math.imul(h, 0x01000193) >>> 0;
    }
    return ('0000000' + h.toString(16)).slice(-8);
  }

  async function getJson(path) {
    const r = await fetch(api + path, { cache: 'no-store' });
    if (!r.ok) { const e = new Error('HTTP ' + r.status); e.status = r.status; throw e; }
    return r.json();
  }

  async function postJson(path, body) {
    const r = await fetch(api + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) { const e = new Error(data.error || 'Something went wrong.'); e.status = r.status; throw e; }
    return data;
  }

  // One sentence on whether the open lawyer pages agree with the court record.
  // calendars: the list from the status service. Returns { text, tone }.
  function matchSummary(calendars, down) {
    let open = 0;
    let behind = 0;
    let silent = 0;
    for (const c of calendars) {
      for (const p of c.pages) {
        open += 1;
        if (p.state === 'behind') behind += 1;
        if (p.state === 'silent') silent += 1;
      }
    }
    if (down) return { text: 'Unknown. Calendar service down; pages cannot check in.', tone: '' };
    if (!open) return { text: 'No lawyer page is open.', tone: '' };
    if (!behind && !silent) {
      return { text: (open === 1 ? 'The open calendar matches' : 'All ' + open + ' open calendars match') + ' the court record.', tone: 'good' };
    }
    if (open === 1) return { text: '1 open calendar: ' + (behind ? 'behind court record' : 'not checking in') + '.', tone: 'bad' };
    const parts = [];
    if (behind) parts.push(behind + ' behind court record');
    if (silent) parts.push(silent + ' not checking in');
    return { text: 'Of ' + open + ' open calendars: ' + parts.join(', ') + '.', tone: 'bad' };
  }

  // Pages inside the demo desk talk to each other on this channel.
  const channel = 'BroadcastChannel' in window && code ? new BroadcastChannel('court-dates-' + code) : null;

  return { code, api, parts, pageUrl, esc, addDays, dow, dayNum, short, long, year, time12, clock, delay, plural, marked, tiles,
    skippedText, digestOf, matchSummary, getJson, postJson, channel, DOW, DOW_LONG, MON, MON_LONG };
})();
