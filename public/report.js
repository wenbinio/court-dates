'use strict';
// Run report: one printable page of what happened in this demo, for the record.

(() => {
  const { esc, short, year, time12, clock, delay, plural, getJson } = CD;
  const main = document.getElementById('report');

  const STATE = { match: 'Matches', behind: 'Behind the court record', silent: 'Not checking in', unknown: 'Unknown (calendar service down)' };

  function stamp(ms) {
    const d = new Date(ms);
    const p = (n) => String(n).padStart(2, '0');
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
  }

  function table(head, rows) {
    return '<div class="scroll"><table><thead><tr>' + head.map((h) => '<th>' + esc(h) + '</th>').join('') + '</tr></thead><tbody>' +
      (rows.length ? rows.map((r) => '<tr>' + r.map((c) => '<td>' + c + '</td>').join('') + '</tr>').join('') :
        '<tr><td class="muted" colspan="' + head.length + '">None.</td></tr>') + '</tbody></table></div>';
  }

  function howSet(e) {
    if (e.status === 'vacated') return 'Vacated';
    if (e.awaiting) return 'Pending: ' + esc(e.awaiting.periodText) + ' after service';
    if (e.counting) return 'Counted: ' + esc(e.counting.periodText) + ' from ' + esc(short(e.counting.steps[0].date)) + '. ' + esc(e.counting.citation);
    if (e.movedFrom && e.movedFrom.date !== e.date) return 'Fixed by the court. Moved from ' + esc(short(e.movedFrom.date)) + '.';
    return 'Fixed by the court';
  }

  function render(judge, status, ref) {
    const refYear = year(judge.demoToday);
    const s = status.stats;
    const real = status.log.filter((e) => !e.test);
    const tests = status.log.filter((e) => e.test);
    let open = 0;
    let matching = 0;
    for (const c of status.calendars) for (const p of c.pages) { open += 1; if (p.state === 'match') matching += 1; }
    const matchLine = status.down ? 'Unknown: the calendar service was down when this report was made.'
      : !open ? 'No lawyer page was open when this report was made.'
        : matching === open ? 'All ' + plural(open, 'open calendar') + ' matched the court record.'
          : (open - matching) + ' of ' + plural(open, 'open calendar') + ' ' + (open - matching === 1 ? 'was' : 'were') + ' behind the court record or not checking in. The table below says which.';

    const events = judge.events.slice().sort((x, y) => (x.date || '9999').localeCompare(y.date || '9999'));

    main.innerHTML =
      '<section><p class="lead">Court Dates demo, run ' + esc(CD.code) + '.</p>' +
      '<p>Report made ' + esc(stamp(Date.now())) + ' (this device\'s clock). Demo date: ' + esc(judge.demoTodayLong) + '.</p>' +
      '<p class="muted">Demo data. Every case is fictional and nothing here is a court record.</p></section>' +

      '<section><h2>Summary</h2><ul>' +
      '<li><b>Accuracy.</b> ' + esc(matchLine) + '</li>' +
      '<li><b>Speed.</b> ' + (s.count ? plural(s.count, 'timed delivery').replace('deliverys', 'deliveries') + ': median ' + delay(s.medianMs) + ', fastest ' + delay(s.fastestMs) + ', slowest ' + delay(s.slowestMs) + '. ' + s.under1s + ' arrived in under a second.' : 'No deliveries were timed.') + '</li>' +
      '<li><b>Failures.</b> ' + (s.notDelivered ? plural(s.notDelivered, 'update') + ' had not reached a lawyer when this report was made.' : 'No update was left undelivered.') +
      (real.some((e) => e.heldByOutage) ? ' ' + plural(real.filter((e) => e.heldByOutage).length, 'update') + ' ' + (real.filter((e) => e.heldByOutage).length === 1 ? 'was' : 'were') + ' published while the calendar service was down.' : '') + '</li>' +
      '<li><b>Court record.</b> ' + plural(events.length, 'date') + ', ' + plural(judge.directions.length, 'direction') + ' still to confirm.</li>' +
      '</ul></section>' +

      '<section><h2>Do the calendars match the court record?</h2>' +
      table(['Lawyer', 'Page', 'Last check-in', 'Compared with the court record'],
        status.calendars.flatMap((c) => c.pages.length
          ? c.pages.map((p) => [esc(c.name), esc(p.label), clock(p.lastSeen, true), STATE[p.state] + (p.state === 'match' ? ' (' + plural(c.dates, 'date') + ')' : '')])
          : [[esc(c.name), '<span class="muted">No page open</span>', '', '']])) +
      '<p class="small muted">Each lawyer page sends a fingerprint of the dates on its screen every 5 seconds. The court record makes the same fingerprint; if they are equal, the dates are equal.</p></section>' +

      '<section><h2>Delivery log</h2>' +
      '<p class="small muted">Time from publishing on the court record to a lawyer\'s page confirming it shows the update. Only pages already open when the update was published are timed.</p>' +
      table(['No.', 'Update', 'Published', 'Lawyer A', 'Lawyer B'],
        real.slice().reverse().map((e) => {
          const cell = (who) => (!e.per[who] ? '<span class="muted">Not on this case</span>' : e.per[who].delayMs === null ? 'Not delivered' : delay(e.per[who].delayMs));
          return [e.n, esc(e.summary) + (e.heldByOutage ? ' <span class="muted">(during the outage)</span>' : ''), clock(e.publishedAt, true), cell('a'), cell('b')];
        })) +
      (tests.length ? '<p class="small">Speed test: ' + plural(tests.length, 'update') + ' that changed no dates' +
        (status.speedTest && status.speedTest.stats.count ? ', median ' + delay(status.speedTest.stats.medianMs) + ', slowest ' + delay(status.speedTest.stats.slowestMs) : '') + '.</p>' : '') +
      '<p class="small noprint"><a href="' + esc(CD.api) + '/log.csv">Download the full log (CSV)</a></p></section>' +

      '<section><h2>On the court record</h2>' +
      table(['Date', 'Time', 'Event', 'Case', 'How the date was set'],
        events.map((e) => [e.date ? esc(short(e.date, refYear)) : 'Pending', e.start ? esc(time12(e.start)) : (e.date ? 'All day' : ''),
          esc(e.title) + (e.venue ? '<br><span class="small muted">' + esc(e.venue) + '</span>' : ''),
          esc(e.caseName) + ' <span class="muted">· ' + esc(e.areaLabel) + '</span>', howSet(e)])) + '</section>' +

      '<section><h2>Audit trail</h2>' +
      table(['Time', 'Who', 'Action', 'Detail'], judge.audit.slice().reverse().map((a) => [clock(a.at, true), esc(a.actor), esc(a.action), esc(a.detail)])) +
      '<p class="small noprint"><a href="' + esc(CD.api) + '/audit.csv">Download the audit trail (CSV)</a></p></section>' +

      '<section><h2>Rules applied</h2>' +
      ref.rules.map((r) => '<h3>' + esc(r.areaLabel) + (r.name ? ': ' + esc(r.name) : '') + '</h3><ul>' + r.points.map((p) => '<li>' + esc(p) + '</li>').join('') + '</ul>' +
        (r.sourceUrl ? '<p class="small"><a href="' + esc(r.sourceUrl) + '" target="_blank" rel="noopener">' + esc(r.citation) + '</a></p>' : '')).join('') +
      '<h3>Public holidays</h3><p>' + esc(ref.holidays.source) + '.</p>' +
      '<p class="small muted">' + ref.holidays.list.map((h) => esc(h.dateShort) + ' ' + esc(h.name)).join('; ') + '.</p></section>' +

      '<section><h2>Limits of this demo</h2><ul>' +
      '<li>The court record, the transcripts and the sign-in are stand-ins. The outage is a switch inside one program.</li>' +
      '<li>Delivery is timed to a web page. Calendar apps refresh a subscribed feed every few hours.</li>' +
      '<li>The rules are paraphrased from Singapore Statutes Online as read on 29 November 2026. Check the source before relying on any date.</li>' +
      '</ul></section>';
  }

  async function load() {
    try {
      const [judge, status, ref] = await Promise.all([getJson('/judge'), getJson('/status'), getJson('/reference')]);
      render(judge, status, ref);
    } catch (e) {
      main.innerHTML = '<p class="error">Could not load the report.</p>';
    }
  }

  document.getElementById('print').addEventListener('click', () => window.print());
  document.getElementById('refresh').addEventListener('click', load);
  load();
})();
