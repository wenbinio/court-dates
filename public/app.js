'use strict';
// Court Dates, the parties' app. Today: each matter live from its courtroom
// list, with an estimate that moves as the list moves. Dates: every court date.
// A matter: where and when, what the court wants brought, and a way to tell
// one courtroom that counsel is in another.

(() => {
  const { esc, getJson, postJson, pageUrl } = CD;
  const params = new URLSearchParams(location.search);
  const party = params.get('party');
  const who = party ? null : params.get('lawyer') === 'b' ? 'b' : 'a';
  const base = party ? '/party/' + encodeURIComponent(party) : '/lawyer/' + who;
  const frame = params.get('frame');
  const skin = params.get('skin');
  const main = document.getElementById('app');
  const banner = document.getElementById('banner');
  const tabs = document.getElementById('tabs');

  let view = null;
  let tab = ['today', 'dates', 'matter'].includes(params.get('tab')) ? params.get('tab') : 'today';
  let eventId = params.get('event');
  let backTo = 'today';
  let error = '';
  let busy = false;
  let bannerTimer = null;

  const clock = (t) => {
    if (!t) return '';
    const h = Number(t.slice(0, 2));
    return (h % 12 || 12) + ':' + t.slice(3, 5) + (h < 12 ? ' AM' : ' PM');
  };
  const hearingName = (e) => String(e.hearingType || e.title || '').replace(/^[A-Za-z]+ - /, '');
  const place = (venue) => String(venue || '').replace(/^State Courts, /, '');
  const shortDay = (iso) => CD.DOW[CD.dow(iso)] + ' ' + CD.dayNum(iso) + ' ' + CD.MON[+iso.slice(5, 7) - 1];
  const longDay = (iso) => CD.DOW_LONG[CD.dow(iso)] + ' ' + CD.dayNum(iso) + ' ' + CD.MON_LONG[+iso.slice(5, 7) - 1];
  const filed = (iso) => CD.dayNum(iso) + ' ' + CD.MON[+iso.slice(5, 7) - 1] + ' ' + iso.slice(0, 4);
  const event = (id) => view.events.find((e) => e.id === id);
  const liveFor = (id) => view.live.find((item) => item.eventId === id);
  const chevron = '<svg class="app-chev" viewBox="0 0 24 24" aria-hidden="true"><path d="m9 5 7 7-7 7"/></svg>';

  function keepUrl() {
    const next = { lawyer: who, party, tab: tab === 'today' ? '' : tab, event: tab === 'matter' ? eventId : '', skin, frame };
    history.replaceState(null, '', pageUrl('app', next));
  }

  function when(e) {
    if (!e.date) return 'Date pending';
    const day = e.date === view.demoToday ? 'Today' : shortDay(e.date);
    return [day, e.start ? clock(e.start) : '', e.venueShort || ''].filter(Boolean).join(' · ');
  }

  function pill(item) {
    if (item.status === 'now') return '<span class="app-pill now">In hearing</span>';
    if (item.status === 'stood down') return '<span class="app-pill down">Stood down</span>';
    if (item.status === 'done') return '<span class="app-pill">Done</span>';
    return '';
  }

  // What the courtroom has been told about counsel, in the counsel's words.
  function counselNote(item) {
    const note = item.counsel[item.counsel.length - 1];
    if (!note) return '';
    const elsewhere = /^Counsel in Court (\S+)/.exec(note);
    if (elsewhere) return 'Court ' + item.room + ' knows you’re in ' + elsewhere[1];
    return note.replace(/^Counsel free from (\S+), (\S+)$/, (all, room, t) => 'Free from ' + room + ' at ' + clock(t));
  }

  function liveCard(item) {
    const e = event(item.eventId);
    if (!e) return '';
    const note = counselNote(item);
    const est = item.status === 'waiting' && item.estimate ? 'Est. <b>' + esc(clock(item.estimate)) + '</b>'
      : item.status === 'now' && item.estimate ? 'Called ' + esc(clock(item.estimate)) : '';
    return '<button type="button" class="app-card" data-open="' + esc(e.id) + '"><span class="app-row"><span>' +
      '<span class="app-c">' + esc(e.caseName) + '</span><span class="app-m">Court ' + esc(item.room) + ' · ' +
      esc(hearingName(e)) + '</span></span>' + pill(item) + '</span>' +
      (est || note ? '<span class="app-est"><span>' + est + '</span><span class="app-m">' +
        esc(note || 'No. ' + item.number + ' of ' + item.total) + '</span></span>' : '') + '</button>';
  }

  function dateCard(e) {
    const vacated = e.status === 'vacated';
    return '<button type="button" class="app-card' + (vacated ? ' vacated' : '') + '" data-open="' + esc(e.id) + '">' +
      '<span class="app-c">' + esc(e.caseName) + '</span><span class="app-m">' + esc(when(e)) + '</span>' +
      '<span class="app-m">' + esc(e.kind === 'hearing' ? hearingName(e) : e.title) + (vacated ? ' · Vacated' : '') + '</span>' +
      (e.notesMarker ? '<span class="app-tag">' + esc(e.notesMarker.replace(/ in Court Dates$/, '')) + '</span>' : '') + '</button>';
  }

  function upcoming() {
    return view.events.filter((e) => e.date && e.date > view.demoToday && e.status === 'published')
      .sort((x, y) => (x.date + (x.start || '')).localeCompare(y.date + (y.start || '')));
  }

  function header(title, sub) {
    const toCalendar = frame === '1' && who
      ? '<a class="app-back" href="' + esc(pageUrl('lawyer/' + who, { skin, frame })) + '">' + backIcon() + 'Calendar</a>' : '';
    return toCalendar + '<h1 class="app-title">' + esc(title) + '</h1>' + (sub ? '<p class="app-sub">' + esc(sub) + '</p>' : '');
  }

  function backIcon() {
    return '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m15 5-7 7 7 7"/></svg>';
  }

  function todayScreen() {
    const live = view.live.filter((item) => item.status !== 'done');
    const first = view.suggestedFirst && liveFor(view.suggestedFirst.eventId)?.status === 'waiting' ? view.suggestedFirst : null;
    const next = upcoming().slice(0, 5);
    return header('Today', longDay(view.demoToday)) +
      (live.length ? '<h2 class="app-sec">Now</h2>' +
        (first ? '<p class="app-hint">Court ' + esc(first.room) + ' first, est. ' + esc(clock(first.estimate)) + '</p>' : '') +
        live.map(liveCard).join('') : '<p class="app-empty">Nothing in court today.</p>') +
      (next.length ? '<h2 class="app-sec">Coming up</h2>' + next.map(dateCard).join('') : '');
  }

  function datesScreen() {
    const all = upcoming();
    const pending = view.events.filter((e) => !e.date && e.status === 'published');
    return header('Dates', '') +
      (all.length ? all.map(dateCard).join('') : '<p class="app-empty">No court dates ahead.</p>') +
      (pending.length ? '<h2 class="app-sec">Date pending</h2>' + pending.map(dateCard).join('') : '');
  }

  function matterScreen() {
    const e = event(eventId);
    const back = '<button type="button" class="app-back" data-tab="' + backTo + '">' + backIcon() +
      (backTo === 'dates' ? 'Dates' : 'Today') + '</button>';
    if (!e) return back + '<p class="app-empty">This date is no longer on the record.</p>';
    const item = liveFor(e.id);
    let html = back + '<h1 class="app-title small">' + esc(e.caseName) + '</h1><p class="app-sub">' +
      esc(e.caseNumber + ' · ' + (e.kind === 'hearing' ? hearingName(e) : e.title)) + '</p>';
    if (item && item.status !== 'done') {
      const big = item.status === 'now' ? 'In hearing' : item.status === 'stood down' ? 'Stood down'
        : 'Est. ' + clock(item.estimate);
      html += '<div class="app-live"><p class="app-k">Court ' + esc(item.room) + ' · ' + esc(e.judicialOfficer) + '</p>' +
        '<p class="app-big">' + esc(big) + '</p><p class="app-k2">No. ' + item.number + ' of ' + item.total + '</p>' +
        (counselNote(item) ? '<p class="app-k2">' + esc(counselNote(item)) + '</p>' : '') + '</div>';
      html += elsewhereAction(e, item);
    }
    if (error) html += '<p class="app-error" role="alert">' + esc(error) + '</p>';
    const docs = e.submissions || [];
    if (e.notes || docs.length) {
      html += '<div class="app-list">' + (e.notes ? '<p class="app-note">' + esc(e.notes).replace(/\n/g, '<br>') + '</p>' : '') +
        docs.map((doc) => '<div class="app-li"><span>' + esc(doc.title) + '<span class="app-s">Filed ' +
          esc(filed(doc.filedOn)) + '</span></span></div>').join('') + '</div>';
    }
    const fixed = e.kind === 'hearing'
      ? [e.date === view.demoToday ? '' : e.date ? longDay(e.date) : 'Date pending', clock(e.start), place(e.venue)].filter(Boolean).join(' · ')
      : e.date ? longDay(e.date) : 'Date pending';
    html += '<div class="app-list"><div class="app-li"><span>' + (e.kind === 'hearing' ? 'Fixed for' : 'Due') +
      '<span class="app-s">' + esc(fixed) + '</span></span></div>';
    if (e.officerId) {
      const url = pageUrl('freebusy', { lawyer: who, party, officer: e.officerId, day: e.date, from: 'app', event: e.id, skin, frame });
      html += '<a class="app-li" href="' + esc(url) + '"><span>' + esc(e.judicialOfficer) + '’s calendar</span>' + chevron + '</a>';
    }
    return html + '</div>';
  }

  // Counsel with matters in two courtrooms tells this one where they are.
  function elsewhereAction(e, item) {
    if (!who || !['waiting', 'stood down'].includes(item.status)) return '';
    const other = view.live.find((x) => x.room !== item.room && x.status !== 'done' && x.eventId !== e.id);
    if (!other || item.counsel.some((note) => note.startsWith('Counsel in Court'))) return '';
    const otherCase = event(other.eventId);
    return '<button type="button" class="app-act" data-engage="' + esc(other.eventId) + '"' + (busy ? ' disabled' : '') + '>' +
      '<span>In Court ' + esc(other.room) + ', coming after<small>' + esc((otherCase ? otherCase.caseName + ' is ' : '') +
      'No. ' + other.number + ' in ' + other.room) + '</small></span>' + chevron + '</button>';
  }

  function render() {
    const screens = { today: todayScreen, dates: datesScreen, matter: matterScreen };
    main.innerHTML = screens[tab]();
    tabs.querySelectorAll('[data-tab]').forEach((b) => {
      const on = b.dataset.tab === (tab === 'matter' ? backTo : tab);
      b.classList.toggle('on', on);
      if (on) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
    });
    keepUrl();
  }

  async function load() {
    try {
      view = await getJson(base + '/app');
    } catch (e) {
      main.innerHTML = '<p class="app-empty">Could not reach Court Dates.</p><button type="button" class="app-retry" data-retry="1">Try again</button>';
      return;
    }
    render();
  }

  function showBanner(text, id) {
    banner.innerHTML = '<span class="app-icon" aria-hidden="true">CD</span><span><span class="app-bh">Court Dates<small>now</small></span>' +
      '<span>' + esc(text) + '</span></span>';
    banner.dataset.open = id || '';
    banner.hidden = false;
    clearTimeout(bannerTimer);
    bannerTimer = setTimeout(() => { banner.hidden = true; }, 8000);
  }

  function open(id) {
    if (tab !== 'matter') backTo = tab;
    tab = 'matter';
    eventId = id;
    error = '';
    render();
    window.scrollTo(0, 0);
  }

  document.addEventListener('click', async (ev) => {
    const t = ev.target.closest('button, #banner');
    if (!t) return;
    if (t === banner) { banner.hidden = true; if (banner.dataset.open) open(banner.dataset.open); return; }
    const ds = t.dataset;
    if (ds.tab) { tab = ds.tab; error = ''; render(); window.scrollTo(0, 0); }
    else if (ds.open) open(ds.open);
    else if (ds.retry) load();
    else if (ds.engage && !busy) {
      busy = true;
      error = '';
      render();
      try {
        view = await postJson(base + '/engaged', { target: eventId, source: ds.engage });
      } catch (e) {
        error = e.message;
      }
      busy = false;
      render();
    }
  });

  // Estimates that move, and changes on the court record, arrive as they happen.
  let stream = null;
  function connect() {
    if (stream || !('EventSource' in window)) return;
    stream = new EventSource(CD.api + '/court-stream?' + (party ? 'party=' + encodeURIComponent(party) : 'lawyer=' + who));
    stream.addEventListener('court', (ev) => {
      if (JSON.parse(ev.data).kind !== 'ready' && !busy) load();
    });
    stream.addEventListener('estimate', (ev) => {
      const note = JSON.parse(ev.data);
      showBanner(note.caseName + ', Court ' + note.room + ': est. ' + clock(note.estimate) +
        (note.previous ? ' (was ' + clock(note.previous) + ')' : '') + '.', note.eventId);
    });
  }
  // Browsers allow only a few open streams per site, so a hidden page lets go of its one.
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) { stream?.close(); stream = null; } else { connect(); load(); }
  });
  connect();

  load();
})();
