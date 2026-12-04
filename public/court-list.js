'use strict';
// One courtroom's list for today, run from the bench: call the next matter,
// stand one down, mark it done. Counsel who are in another courtroom say so
// from their app, and the list shows it as it happens.

(() => {
  const { esc, getJson, postJson } = CD;
  const main = document.getElementById('main');
  const params = new URLSearchParams(location.search);
  const ROOMS = ['7B', '4C'];
  let room = ROOMS.includes(params.get('room')) ? params.get('room') : ROOMS[0];
  let view = null;
  let error = '';
  let busy = false;
  let today = null;

  const clock = (t) => {
    if (!t) return '';
    const h = Number(t.slice(0, 2));
    return (h % 12 || 12) + ':' + t.slice(3, 5);
  };
  const clockAmPm = (t) => (t ? clock(t) + (Number(t.slice(0, 2)) < 12 ? ' AM' : ' PM') : '');
  const hearing = (type) => String(type || '').replace(/^[A-Za-z]+ - /, '');
  const who = (id) => (id === 'party' ? 'Party in person' : 'Lawyer ' + String(id).toUpperCase());

  function status(item) {
    if (item.status === 'now') return '<span class="chip now">Now</span>';
    if (item.status === 'done') {
      const done = view.log.find((entry) => entry.number === item.number && entry.text === 'Done');
      return '<span class="chip">Done' + (done ? ' ' + esc(clock(done.time)) : '') + '</span>';
    }
    if (item.status === 'stood down') {
      const note = item.counsel[item.counsel.length - 1];
      if (note && note.startsWith('Counsel free')) return '<span class="chip free">' + esc(note) + '</span>';
      return '<span class="chip down">Stood down' + (note ? ' · ' + esc(note.replace(/^Counsel in Court /, 'counsel in ').replace(/^Counsel/, 'counsel')) : '') + '</span>';
    }
    return '<span class="chip">Waiting</span>';
  }

  function row(item, canCall) {
    const name = item.caseName ? esc(item.caseName) + ' · ' + esc(item.caseNumber) : esc(item.caseNumber);
    const call = item.status === 'stood down' && canCall
      ? '<button class="fbtn small" type="button" data-call="' + item.number + '">Call</button>' : '';
    return '<tr class="' + (item.status === 'now' ? 'is-now' : item.status === 'done' ? 'is-done' : item.status === 'stood down' ? 'is-down' : '') + '">' +
      '<td class="no">' + item.number + '</td>' +
      '<td>' + name + (item.selfRepresented ? '<small>Self-represented</small>' : '') + '</td>' +
      '<td>' + esc(hearing(item.hearingType)) + '</td>' +
      '<td class="est">' + (item.status === 'stood down' || !item.estimate ? '—' : esc(clock(item.estimate))) + '</td>' +
      '<td><span class="status-cell">' + status(item) + call + '</span></td></tr>';
  }

  function render() {
    const items = view.items;
    const current = items.find((item) => item.status === 'now');
    const waiting = items.some((item) => item.status === 'waiting');
    const left = items.filter((item) => item.status !== 'done').length;
    const last = items.filter((item) => item.status === 'waiting' && item.estimate).map((item) => item.estimate).sort().pop();
    const started = view.log.filter((entry) => entry.who === 'Court').map((entry) => entry.time).pop() || null;
    const counsel = view.log.filter((entry) => entry.who !== 'Court');
    const disabled = (off) => (off || busy ? ' disabled' : '');
    main.innerHTML =
      '<header class="list-head"><div><h1>Court ' + esc(view.id) + '</h1><p class="list-cap">' +
      esc([today, view.judicialOfficer, 'List from 9:30 AM'].filter(Boolean).join(' · ')) + '</p></div>' +
      '<nav class="pivot" aria-label="Courtroom">' + ROOMS.map((id) => '<a href="?room=' + id + '"' +
        (id === room ? ' aria-current="page"' : '') + '>Court ' + id + '</a>').join('') + '</nav></header>' +
      '<div class="list-cmd"><button class="fbtn accent" type="button" data-act="call-next"' + disabled(current || !waiting) + '>Call next</button>' +
      '<button class="fbtn" type="button" data-act="stand-down"' + disabled(!current) + '>Stand down</button>' +
      '<button class="fbtn" type="button" data-act="done"' + disabled(!current) + '>Done</button>' +
      '<span class="list-demo" role="group" aria-label="Demo controls">Demo<i></i>' +
      '<button class="fbtn sub" type="button" data-act="late"' + disabled(view.started) + '>Start 15 min late</button>' +
      '<button class="fbtn sub" type="button" data-act="overrun"' + disabled(!current) + '>Runs on +10 min</button></span></div>' +
      (error ? '<p class="list-error" role="alert">' + esc(error) + '</p>' : '') +
      '<div class="list-two"><div class="fcard list-table"><table><colgroup><col class="c-no"><col class="c-case"><col class="c-hearing"><col class="c-est"><col></colgroup>' +
      '<thead><tr><th>No.</th><th>Case</th><th>Hearing</th><th>Est.</th><th>Status</th></tr></thead><tbody>' +
      items.map((item) => row(item, !current && !busy)).join('') + '</tbody></table></div>' +
      '<aside><div class="fcard list-side"><p class="list-cap">Court time</p><p class="list-big">' + esc(clockAmPm(view.now)) + '</p>' +
      '<dl class="list-kv"><dt>Started</dt><dd>' + (started ? esc(clockAmPm(started)) : 'Not yet') + '</dd>' +
      '<dt>Matters left</dt><dd>' + left + ' of ' + items.length + '</dd>' +
      '<dt>Last matter est.</dt><dd>' + (last ? esc(clockAmPm(last)) : '—') + '</dd></dl></div>' +
      '<div class="fcard list-side"><h2>Engaged elsewhere</h2>' + (counsel.length
        ? '<div class="list-log">' + counsel.map((entry) => '<span>' + esc(clock(entry.time)) + '</span><span>' + esc(entry.who) + ': ' +
          esc(entry.text.replace(/^Counsel /, '')) + ' (No. ' + entry.number + ')</span>').join('') + '</div>'
        : '<p class="list-muted">No one yet.</p>') + '</div>' +
      '<div class="fcard list-side"><h2>Texts sent</h2>' + (view.alerts.length
        ? '<p class="list-muted small">To people without the app.</p>' +
          '<div class="list-log">' + view.alerts.map((note) => '<span>' + esc(who(note.recipient)) + '</span><a href="' + esc(note.appUrl) +
          '" target="_blank" rel="noopener">Est. ' + esc(clockAmPm(note.estimate)) + '</a>').join('') + '</div>'
        : '<p class="list-muted">None yet.</p>') + '</div></aside></div>';
  }

  async function load() {
    try {
      view = await getJson('/judge/rooms/' + room);
      error = '';
    } catch (e) {
      main.innerHTML = '<p class="list-error">' + (e.status === 403 ? 'Open the judge’s desk first.' : 'Could not load the list.') + '</p>';
      return;
    }
    render();
  }

  async function act(body) {
    if (busy) return;
    busy = true;
    error = '';
    const focused = document.activeElement?.dataset?.act;
    try { view = await postJson('/judge/rooms/' + room, body); } catch (e) { error = e.message; }
    busy = false;
    render();
    (main.querySelector('[data-act="' + focused + '"]:not(:disabled)') || main.querySelector('[data-act="call-next"]:not(:disabled), [data-act="done"]:not(:disabled)'))?.focus();
  }

  main.addEventListener('click', (ev) => {
    const t = ev.target.closest('button');
    if (!t) return;
    if (t.dataset.act) act({ action: t.dataset.act });
    else if (t.dataset.call) act({ action: 'call', number: Number(t.dataset.call) });
  });

  // Counsel in another courtroom, and other courtrooms' changes, arrive here.
  let stream = null;
  function connect() {
    if (stream || !('EventSource' in window)) return;
    stream = new EventSource(CD.api + '/court-stream');
    stream.addEventListener('court', (ev) => {
      if (JSON.parse(ev.data).kind !== 'ready' && !busy) load();
    });
  }
  // Browsers allow only a few open streams per site, so a hidden tab lets go of its one.
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) { stream?.close(); stream = null; } else { connect(); load(); }
  });
  connect();

  getJson('/judge').then((judge) => { today = judge.demoTodayLong; if (view) render(); }).catch(() => {});
  document.title = 'Court ' + room + ' list · Court Dates demo';
  load();
})();
