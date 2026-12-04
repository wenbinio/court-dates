'use strict';
// Status page: the two services, whether the calendars agree with the court
// record, the outage switch and the delivery log.
// It stays reachable while the calendar service is down.

(() => {
  const { esc, clock, delay, plural, getJson, postJson } = CD;
  const $ = (id) => document.getElementById(id);
  const embedded = new URLSearchParams(location.search).get('frame') === '1';
  if (embedded) $('top').hidden = true;
  $('csv').href = CD.api + '/log.csv';

  let status = null;

  function cell(entry, who) {
    const p = entry.per[who];
    if (!p) return '<td class="muted">Not on this case</td>';
    if (p.delayMs === null) return '<td class="pill down">Not delivered</td>';
    return '<td>' + delay(p.delayMs) + '</td>';
  }

  // A speed test is many updates; show each run as one row.
  function grouped(log) {
    const out = [];
    for (const e of log) {
      const last = out[out.length - 1];
      if (e.test && last && last.group && last.group[0].test === e.test) last.group.push(e);
      else if (e.test) out.push({ group: [e] });
      else out.push(e);
    }
    return out;
  }

  function medianOf(group, who) {
    const got = group.map((e) => e.per[who] && e.per[who].delayMs).filter((d) => d !== null && d !== undefined).sort((x, y) => x - y);
    if (!got.length) return '<td class="pill down">Not delivered</td>';
    const mid = Math.floor(got.length / 2);
    const median = got.length % 2 ? got[mid] : Math.round((got[mid - 1] + got[mid]) / 2);
    return '<td>median ' + delay(median) + (got.length < group.length ? ' <span class="muted">(' + got.length + '/' + group.length + ')</span>' : '') + '</td>';
  }

  function testRow(group) {
    const first = group[group.length - 1];
    const last = group[0];
    return '<tr class="muted"><td>' + first.n + '–' + last.n + '</td><td>Speed test: ' + plural(group.length, 'update') + ' (no date changes)</td><td>' +
      clock(first.publishedAt, true) + '</td>' + medianOf(group, 'a') + medianOf(group, 'b') + '</tr>';
  }

  const STATE = {
    match: ['working', 'Matches'],
    behind: ['down', 'Behind court record'],
    silent: ['down', 'Not checking in'],
    unknown: ['muted', 'Unknown (service down)'],
  };

  function calendars() {
    const rows = [];
    for (const c of status.calendars) {
      if (!c.pages.length) {
        rows.push('<tr><td>' + esc(c.name) + '</td><td class="muted" colspan="3">No page open</td></tr>');
        continue;
      }
      c.pages.forEach((p, i) => {
        const [cls, text] = STATE[p.state];
        rows.push('<tr><td>' + (i === 0 ? esc(c.name) : '') + '</td><td>' + esc(p.label) + '</td><td>' + clock(p.lastSeen, true) + '</td>' +
          '<td class="pill ' + cls + '">' + text + (p.state === 'match' ? ' (' + plural(c.dates, 'date') + ')' : '') + '</td></tr>');
      });
    }
    $('calendars').innerHTML = rows.join('');
    const line = $('matchLine');
    const summary = CD.matchSummary(status.calendars, status.down);
    if (line.textContent !== summary.text) line.textContent = summary.text;
    line.className = 'headline' + (summary.tone ? ' ' + summary.tone : '');
  }

  function render() {
    const set = (id, state) => { $(id).textContent = state === 'working' ? 'Working' : 'Down'; $(id).className = 'pill ' + state; };
    set('court', status.courtRecord);
    set('calendar', status.calendarService);
    $('outage').textContent = status.down ? 'Restore calendar service' : 'Stop calendar service';
    calendars();

    const s = status.stats;
    const deliveries = (n) => n + ' delivered';
    const fastest = delay(s.fastestMs);
    const sameUnit = s.slowestMs < 1000 || (s.fastestMs >= 1000 && s.slowestMs < 60000);
    const range = (sameUnit ? fastest.split(' ')[0] : fastest) + '–' + delay(s.slowestMs);
    $('statsLine').hidden = !(s.count || s.notDelivered);
    $('statsLine').textContent = deliveries(s.count) + (s.count ? ': median ' + delay(s.medianMs) + ', range ' + range : '') +
      (s.notDelivered ? '. ' + s.notDelivered + ' not delivered.' : '.');

    $('log').innerHTML = status.log.length
      ? grouped(status.log).map((e) => e.group ? testRow(e.group) : '<tr><td>' + e.n + '</td><td>' + esc(e.summary) +
        (e.heldByOutage ? ' <span class="muted">(during outage)</span>' : '') + '</td><td>' + clock(e.publishedAt, true) + '</td>' +
        cell(e, 'a') + cell(e, 'b') + '</tr>').join('')
      : '<tr><td colspan="5" class="muted">Nothing published yet.</td></tr>';

    const t = status.speedTest;
    $('speed').disabled = !!(t && t.running) || status.down;
    let line = '';
    if (t && t.running) line = 'Speed test: ' + t.done + '/' + t.total + ' sent.';
    else if (t && t.stats.count) line = 'Speed test: ' + deliveries(t.stats.count) + ', median ' + delay(t.stats.medianMs) + ', slowest ' + delay(t.stats.slowestMs) + '.';
    else if (t) line = 'Speed test: ' + t.total + ' sent; no open page received them.';
    if ($('speedLine').textContent !== line) $('speedLine').textContent = line;
  }

  async function poll() {
    try { status = await getJson('/status'); $('error').hidden = true; render(); }
    catch (e) { $('error').hidden = false; $('error').textContent = 'Status service unreachable.'; }
  }

  async function act(fn) {
    try { status = await fn(); $('error').hidden = true; render(); }
    catch (e) { $('error').hidden = false; $('error').textContent = e.message; }
  }

  $('outage').addEventListener('click', () => act(() => postJson('/outage', { down: !(status && status.down) })));
  $('speed').addEventListener('click', () => act(() => postJson('/speedtest', { n: 10 })));
  $('reset').addEventListener('click', async () => {
    try { await postJson('/reset'); if (CD.channel) CD.channel.postMessage('reset'); } finally { poll(); }
  });

  poll();
  setInterval(poll, 1500);
})();
