'use strict';
// The lawyer's calendar. It keeps a live connection to the calendar service,
// checks in every 5 seconds, and says so plainly when it stops hearing back.

(() => {
  const { esc, short, long, year, time12, clock, plural, getJson, postJson } = CD;
  const who = CD.parts[3];
  const base = '/lawyer/' + who;
  const params = new URLSearchParams(location.search);
  const inFrame = params.get('frame') === '1';

  const PING_MS = 5000;
  const STALE_MS = 15000;
  const TOAST_MS = 8000;
  const CACHE_KEY = 'court-dates:' + CD.code + ':' + who;

  const $ = (id) => document.getElementById(id);
  const clientId = Math.random().toString(36).slice(2, 12);
  const label = inFrame ? 'Demo desk phone' : 'Own device';

  let state = null;
  let lastOk = 0;          // last time the calendar service answered
  let savedAt = 0;         // when the dates on screen were saved, if they came from this device's copy
  let serviceDown = false; // the service itself said it is down
  let online = true;       // false while the demo desk has "disconnected" this phone
  let stream = null;
  let view = 'list';
  let monthShown = null;   // 'YYYY-MM'
  let daySelected = null;
  const hidden = new Set(); // practice areas switched off under Calendars
  let seen = {};           // event id -> signature, to flash rows that changed
  let knownNotices = null; // notice ids already seen, to announce only new ones
  let sheetKind = null;
  let sheetEventId = null;
  let sheetMatterId = null;
  let toastTimer = null;

  // Skin: red on Apple devices, blue elsewhere. ?skin=apple|google overrides.
  const skin = params.get('skin') || (/iPhone|iPad|iPod|Macintosh/.test(navigator.userAgent) ? 'apple' : 'google');
  const isApple = skin === 'apple';
  document.body.dataset.skin = skin;
  // On the demo desk the phones stay light so screenshots print. A real phone follows its own setting.
  if (inFrame) document.body.classList.add('light');

  function signature(e) {
    return [e.date, e.start, e.end, e.title, e.status, e.venue, e.hearingType, e.judicialOfficer].join('|');
  }

  function daysLeft(e) {
    if (e.workingDaysLeft === undefined) return '';
    if (e.date === state.demoToday) return 'today';
    // Set only when the date is not a working day: count plain days instead.
    if (e.daysLeft !== undefined) return 'in ' + plural(e.daysLeft, 'day');
    if (e.workingDaysLeft === 0) return 'next working day';
    return 'in ' + plural(e.workingDaysLeft, 'working day');
  }

  function eventNote(e, refYear) {
    if (e.status === 'vacated') return e.venueShort ? 'vacated · ' + e.venueShort : 'vacated';
    if (e.venueShort) return e.venueShort;
    if (e.counting) return e.counting.periodText + ' from ' + short(e.counting.steps[0].date, refYear).replace(/^\w+ /, '');
    if (e.movedFrom && e.movedFrom.date !== e.date) return 'moved from ' + short(e.movedFrom.date, year(e.date));
    return e.areaLabel;
  }

  function scheduleTime(e) {
    if (!e.date) return 'pending';
    if (!e.start) return 'all-day';
    const start = time12(e.start).replace(/^(\d+) /, '$1:00 ');
    if (!e.end) return start;
    const end = time12(e.end).replace(/^(\d+) /, '$1:00 ');
    return (start.slice(-2) === end.slice(-2) ? start.slice(0, -3) : start) + ' – ' + end;
  }

  function row(e, refYear, flash) {
    const cls = 'ev area-' + esc(e.area) + (flash ? ' flash' : '') + (e.status === 'vacated' ? ' vacated' : '');
    const note = eventNote(e, refYear);
    const button = '<button type="button" class="' + cls + '" data-event="' + esc(e.id) + '">';
    if (!isApple) {
      return button + '<span class="txt"><b>' + esc(e.title + ' · ' + e.caseName) + '</b><small><span class="event-time">' +
        esc(scheduleTime(e)) + '</span> · ' + esc(note) + '</small></span></button>';
    }
    let t;
    if (!e.date) t = '<span>pending</span>';
    else if (e.start) t = '<span>' + esc(e.start) + '</span>' + (e.end ? '<span class="end">' + esc(e.end) + '</span>' : '');
    else t = '<span>all-day</span>';
    return button + '<span class="t">' + t + '</span><span class="bar"></span>' +
      '<span class="txt"><b>' + esc(e.title) + '</b><small>' + esc(e.caseName + ' · ' + note) + '</small></span></button>';
  }

  function holidayRow(name) {
    if (!isApple) return '<p class="ev holiday"><span class="txt"><b>' + esc(name) + ' · not a working day</b></span></p>';
    return '<p class="ev holiday"><span class="t"><span>all-day</span></span><span class="bar"></span>' +
      '<span class="txt"><b>' + esc(name) + '</b><small>Not a working day</small></span></p>';
  }

  function weekStart(date) {
    return CD.addDays(date, -((CD.dow(date) + 6) % 7));
  }

  function weekRange(start, refYear) {
    const end = CD.addDays(start, 6);
    const first = start.slice(0, 7) === end.slice(0, 7)
      ? CD.dayNum(start) : short(start, refYear).split(' ').slice(1).join(' ');
    return first + ' – ' + short(end, refYear).split(' ').slice(1).join(' ');
  }

  function scheduleDay(date) {
    return '<span class="weekday">' + esc(CD.DOW[CD.dow(date)]) + '</span><span class="dnum">' + CD.dayNum(date) + '</span>';
  }

  function visibleEvents() {
    return state.events.filter((e) => !hidden.has(e.area));
  }

  function byTime(x, y) {
    return (x.date + (x.start || '00:00')).localeCompare(y.date + (y.start || '00:00'));
  }

  function renderList(today, refYear, firstPaint) {
    const events = visibleEvents();
    const dated = events.filter((e) => e.date && e.date >= today).sort(byTime);
    const pending = events.filter((e) => !e.date);

    // The Apple list keeps the seven-day strip. The Google schedule uses a marker in the list.
    if (isApple) renderWeek(today, dated);

    // Public holidays up to a little past the last date, so the days that do not count are in view.
    const last = dated.length ? dated[dated.length - 1].date : today;
    const horizon = [last, CD.addDays(today, 30)].sort()[1];
    const holidays = state.holidays.filter((h) => h.date >= today && h.date <= horizon);
    const dates = [...new Set(dated.map((e) => e.date).concat(holidays.map((h) => h.date)))].sort();

    let html = '';
    if (!isApple) {
      html += '<h2 class="schedule-heading">' + esc(weekRange(weekStart(today), refYear)) + '</h2>' +
        '<div class="schedule-now"><time datetime="' + today + '" aria-label="' + esc(state.demoTodayLong) + '">' +
        scheduleDay(today) + '</time><span class="now-line" aria-hidden="true"></span></div>';
    }
    let lastWeek = weekStart(today);
    let lastMonth = today.slice(0, 7);
    for (const date of dates) {
      if (isApple) {
        html += '<section class="day"><h2 class="day-h">' + esc(long(date, refYear)) + '</h2><div class="evs">';
      } else {
        const week = weekStart(date);
        const month = date.slice(0, 7);
        if (month !== lastMonth || week !== lastWeek) {
          const heading = month !== lastMonth ? CD.MON_LONG[+date.slice(5, 7) - 1] + ' ' + year(date) : weekRange(week, refYear);
          html += '<h2 class="schedule-heading">' + esc(heading) + '</h2>';
          lastMonth = month;
          lastWeek = week;
        }
        html += '<section class="day"><h3 class="day-h" aria-label="' + esc(long(date)) + '">' +
          scheduleDay(date) + '</h3><div class="evs">';
      }
      const hol = holidays.find((h) => h.date === date);
      if (hol) html += holidayRow(hol.name);
      for (const e of dated.filter((x) => x.date === date)) {
        html += row(e, refYear, !firstPaint && seen[e.id] !== signature(e));
      }
      html += '</div></section>';
    }
    if (pending.length) {
      html += isApple
        ? '<section class="day"><h2 class="day-h">Date pending</h2><div class="evs">'
        : '<h2 class="schedule-heading">Date pending</h2><section class="day"><div class="evs">';
      for (const e of pending) html += row(e, refYear, !firstPaint && seen[e.id] !== signature(e));
      html += '</div></section>';
    }
    if (!dated.length && !pending.length) html += '<p class="empty">No court dates.</p>';
    $('list').innerHTML = html;
  }

  function renderWeek(today, dated) {
    const monday = weekStart(today);
    let week = '';
    for (const l of ['M', 'T', 'W', 'T', 'F', 'S', 'S']) week += '<span class="wd">' + l + '</span>';
    const days = [0, 1, 2, 3, 4, 5, 6].map((i) => CD.addDays(monday, i));
    for (const day of days) {
      const cls = day === today ? ' today' : (CD.dow(day) === 0 || CD.dow(day) === 6) ? ' off' : '';
      week += '<span class="num' + cls + '">' + CD.dayNum(day) + '</span>';
    }
    for (const day of days) week += '<span class="dot' + (dated.some((e) => e.date === day && e.status !== 'vacated') ? ' on' : '') + '"></span>';
    $('week').innerHTML = week;
  }

  function renderMonth(today, refYear) {
    const events = visibleEvents().filter((e) => e.date && e.status !== 'vacated');
    const y = +monthShown.slice(0, 4);
    const m = +monthShown.slice(5, 7);
    const first = monthShown + '-01';
    const start = CD.addDays(first, -((CD.dow(first) + 6) % 7));
    let html = '';
    for (let i = 0; i < 42; i += 1) {
      const date = CD.addDays(start, i);
      if (i === 35 && date.slice(0, 7) !== monthShown) break;
      const inMonth = date.slice(0, 7) === monthShown;
      const hol = state.holidays.find((h) => h.date === date);
      const off = CD.dow(date) === 0 || CD.dow(date) === 6 || hol;
      const mine = events.filter((e) => e.date === date);
      const cls = 'cell' + (inMonth ? '' : ' out') + (off ? ' off' : '') + (date === today ? ' today' : '') + (date === daySelected ? ' sel' : '');
      const name = long(date) + (hol ? ', ' + hol.name : '') + (mine.length ? ', ' + plural(mine.length, 'court date') : '');
      html += '<button type="button" class="' + cls + '" data-day="' + date + '" aria-label="' + esc(name) + '"' + (date === daySelected ? ' aria-current="date"' : '') + '>' +
        '<span class="n">' + CD.dayNum(date) + '</span><span class="dots">' +
        mine.slice(0, 3).map((e) => '<i class="area-' + esc(e.area) + '"></i>').join('') + (hol ? '<i class="hol"></i>' : '') + '</span></button>';
    }
    $('grid').innerHTML = html;
    $('month').textContent = CD.MON_LONG[m - 1] + (y !== refYear ? ' ' + y : '');

    const hol = state.holidays.find((h) => h.date === daySelected);
    const mine = visibleEvents().filter((e) => e.date === daySelected).sort(byTime);
    // Say so when the month shown is in a year whose holidays are not loaded.
    const loaded = (state.holidayYears || []).includes(String(y));
    $('monthNote').hidden = loaded;
    if (!loaded) $('monthNote').textContent = 'Public holidays for ' + y + ' are not loaded, so only weekends are marked.';
    $('dayHead').textContent = long(daySelected, refYear);
    $('dayList').innerHTML = (hol ? holidayRow(hol.name) : '') + mine.map((e) => row(e, refYear, false)).join('') ||
      '<p class="empty">No court dates.</p>';
  }

  function render() {
    const today = state.demoToday;
    const refYear = year(today);
    const firstPaint = Object.keys(seen).length === 0;
    if (!monthShown) { monthShown = today.slice(0, 7); daySelected = today; }

    $('todayLine').textContent = state.demoTodayLong;
    const isMonth = view === 'month';
    $('viewList').setAttribute('aria-pressed', String(!isMonth));
    $('viewMonth').setAttribute('aria-pressed', String(isMonth));
    $('monthView').hidden = !isMonth;
    $('list').hidden = isMonth;
    $('week').hidden = isMonth || !isApple;
    $('todayLine').hidden = isMonth || !isApple;
    $('prevMonth').hidden = !isMonth;
    $('nextMonth').hidden = !isMonth;
    if (!isMonth) $('month').textContent = CD.MON_LONG[+today.slice(5, 7) - 1];

    const next = state.nextDeadline;
    $('next').hidden = !next || hidden.size > 0;
    if (next) {
      $('next').dataset.event = next.id;
      $('next').innerHTML = '<span>Next deadline</span><b>' + esc(next.title) + ' ' + esc(next.dateShort) + '</b><span>' +
        esc(next.daysLeft !== undefined ? (next.daysLeft === 0 ? 'Today' : plural(next.daysLeft, 'day'))
          : next.workingDaysLeft === 0 ? 'Today' : plural(next.workingDaysLeft, 'working day')) + '</span>';
    }

    renderList(today, refYear, firstPaint);
    if (isMonth) renderMonth(today, refYear);

    seen = {};
    for (const e of state.events) seen[e.id] = signature(e);

    const unread = state.notices.filter((n) => !n.read).length;
    $('btnInbox').textContent = unread ? 'Inbox (' + unread + ')' : 'Inbox';

    if ($('sheet').open) {
      if (sheetKind === 'event') openEvent(sheetEventId);
      if (sheetKind === 'inbox') fillInbox();
      if (sheetKind === 'matter') openMatter(sheetMatterId);
    }
  }

  // ---------- New notices ----------
  function announce() {
    const ids = state.notices.map((n) => n.id);
    if (knownNotices === null) { knownNotices = new Set(ids); return; }
    const fresh = state.notices.filter((n) => !knownNotices.has(n.id));
    for (const id of ids) knownNotices.add(id);
    if (!fresh.length) return;
    const n = fresh[0];
    const toast = $('toast');
    toast.innerHTML = '<button type="button" data-event="' + esc(n.eventId || '') + '">' +
      '<span class="toast-app">Court Dates</span><b>' + esc(n.heading) + '</b><span>' + esc(n.body) +
      (fresh.length > 1 ? ' And ' + (fresh.length - 1) + ' more.' : '') + '</span></button>';
    toast.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { toast.hidden = true; }, TOAST_MS);
    if (!inFrame && document.hidden && 'Notification' in window && Notification.permission === 'granted') {
      try { new Notification(n.heading, { body: n.body, tag: 'court-dates-' + n.id }); } catch (e) { /* not supported here */ }
    }
  }

  // ---------- Sheets ----------
  function openSheet(kind, title, html) {
    sheetKind = kind;
    $('sheetTitle').textContent = title;
    $('sheetBody').innerHTML = html;
    if (!$('sheet').open) $('sheet').showModal();
  }

  function openEvent(id) {
    const e = state.events.find((x) => x.id === id);
    if (!e) { if ($('sheet').open) $('sheet').close(); return; }
    sheetEventId = id;
    const refYear = year(state.demoToday);
    const vacated = e.status === 'vacated';
    let when;
    if (!e.date) when = 'Date pending. Runs ' + esc(e.awaiting.periodText) + ' after service.';
    else when = esc(e.dateLong) + (e.start ? ', ' + esc(time12(e.start)) + (e.end ? ' to ' + esc(time12(e.end)) : '') : '');
    const left = !vacated && daysLeft(e) ? ' <span class="muted">(' + esc(daysLeft(e)) + ')</span>' : '';
    let html = '<div><p class="detail-title' + (vacated ? ' struck' : '') + '">' + esc(e.title) + '</p>' +
      (vacated ? '<p class="pill down">Vacated</p>' : '') + '<p' + (vacated ? ' class="struck"' : '') + '>' + when + left + '</p>' +
      '<p class="muted small">' + esc(e.caseName) + ' · ' + esc(e.caseNumber) + ' · ' + esc(e.areaLabel) + '. You act for the ' + esc(e.role) + '.</p></div>';
    if (e.kind === 'hearing' && e.hearingType) {
      const details = [['Hearing type', e.hearingType], ['Venue', e.venue], ['Judicial officer', e.judicialOfficer]];
      if (e.lastUpdated) {
        const whenUpdated = new Intl.DateTimeFormat('en-SG', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Singapore' })
          .format(new Date(e.lastUpdated));
        details.push(['Last updated', whenUpdated + ' SGT']);
      }
      html += '<dl class="hearing-details">' + details.map(([label, value]) =>
        '<div><dt>' + esc(label) + '</dt><dd>' + esc(value) + '</dd></div>').join('') + '</dl>';
      if (e.officerId) {
        const url = CD.pageUrl('freebusy', { lawyer: who, officer: e.officerId, day: e.date, skin, frame: params.get('frame'), event: id });
        html += '<a class="calendar-cell officer-cell" href="' + esc(url) + '">' +
          '<svg class="calendar-person" viewBox="0 0 24 24" fill="none" stroke="currentColor" aria-hidden="true">' +
          '<circle cx="12" cy="7" r="3.5"/><path d="M4 21v-2a8 6 0 0 1 16 0v2"/></svg>' +
          esc(e.judicialOfficer + "'s calendar") + '<span class="calendar-chevron" aria-hidden="true">›</span></a>';
      }
    } else if (e.counting) {
      const c = e.counting;
      html += '<div><h3>How it was counted</h3>' + CD.tiles(c) +
        '<p class="small muted gap">' + esc(c.periodText) + ' from ' + esc(short(c.steps[0].date, refYear)) + '. ' + esc(CD.skippedText(c)) + '</p>' +
        '<ul class="small muted basis">' + c.basis.map((b) => '<li>' + esc(b) + '</li>').join('') + '</ul>' +
        (c.warnings || []).map((w) => '<p class="small error">' + esc(w) + '</p>').join('') +
        '<p class="small gap"><a href="' + esc(c.sourceUrl) + '" target="_blank" rel="noopener">' + esc(c.citation) + '</a></p></div>';
    } else if (e.date && !vacated) {
      html += '<div><h3>How it was set</h3><p class="small muted">Fixed by the court. No counting applies.</p></div>';
    }
    const matterUrl = CD.pageUrl('app', { lawyer: who, case: e.caseId, event: id, tab: 'matter', skin, frame: params.get('frame') });
    html += '<a class="calendar-cell" href="' + esc(matterUrl) + '"><span>Open in Court Dates' +
      (e.notesMarker ? '<span class="calendar-cell-note">' + esc(e.notesMarker.replace(/ in Court Dates$/, '')) + '</span>' : '') +
      '</span><span class="calendar-chevron" aria-hidden="true">›</span></a>';
    if (e.source) {
      html += '<div><h3>From the ' + esc(e.source.docTitle.toLowerCase()) + ' of ' + esc(e.source.docDateShort) + '</h3>' +
        '<p class="quote">' + CD.marked(e.source.text, e.source.spans) + '</p></div>';
    }
    html += '<div><h3>History</h3><div class="rows small">' +
      e.history.map((h) => '<p>' + esc(short(h.on)) + ': ' + esc(h.text) + '</p>').join('') + '</div></div>';
    html += '<p class="small muted">' + (lastOk ? 'Checked against the court record at ' + clock(lastOk, true) + '.' : 'Not checked against the court record since this page opened.') + '</p>';
    openSheet('event', 'Court Dates', html);
  }

  function fillInbox() {
    const html = state.notices.length
      ? '<div class="rows">' + state.notices.map((n) =>
        '<button type="button" class="notice' + (n.read ? '' : ' unread') + '" data-event="' + esc(n.eventId || '') + '"><b>' + esc(n.heading) + '</b>' + esc(n.body) + '</button>').join('') + '</div>'
      : '<p class="muted">Nothing new from the court.</p>';
    openSheet('inbox', 'Inbox', html);
  }

  function openCalendars() {
    const areas = [];
    for (const c of state.cases) if (!areas.some((a) => a.area === c.area)) areas.push(c);
    const feed = location.origin + CD.api + base + '/feed.ics';
    let alerts = '';
    if (!inFrame && 'Notification' in window) {
      alerts = '<div><h3>Alerts</h3>' + (Notification.permission === 'granted'
        ? '<p class="small muted">Alerts are on for this device while this page is open in the background.</p>'
        : Notification.permission === 'denied'
          ? '<p class="small muted">Alerts are blocked in this browser\'s settings.</p>'
          : '<button class="btn" id="alertsOn" type="button">Turn on alerts</button>') + '</div>';
    }
    const html = '<div><h3>Court Dates</h3>' + areas.map((a) =>
      '<label class="check area-' + esc(a.area) + '"><input type="checkbox" data-area="' + esc(a.area) + '"' + (hidden.has(a.area) ? '' : ' checked') + '>' +
      '<span class="swatch"></span>' + esc(a.areaLabel) + '</label>').join('') + '</div>' +
      '<div><h3>My matters</h3><div class="rows">' + state.cases.map((c) => {
        const n = state.events.filter((e) => e.caseId === c.id && e.status !== 'vacated').length;
        return '<button type="button" class="notice" data-matter="' + esc(c.id) + '"><b>' + esc(c.name) + '</b>' +
          '<span class="small muted">' + esc(c.number) + ' · ' + esc(c.areaLabel) + ' · for the ' + esc(c.role) + ' · ' + plural(n, 'date') + '</span></button>';
      }).join('') + '</div></div>' + alerts +
      '<div><h3>Calendar subscription fallback</h3><div class="feed"><input id="feedUrl" readonly aria-label="Calendar feed link" value="' + esc(feed) + '">' +
      '<button class="btn" id="feedCopy" type="button">Copy</button></div></div>' +
      '<p class="small muted">Signed in as ' + esc(state.lawyer.name) + ', ' + esc(state.lawyer.firm) + '. Demo data.</p>';
    openSheet('calendars', 'Calendars', html);
  }

  // Every date in one matter, pending and vacated included.
  function openMatter(caseId) {
    const c = state.cases.find((x) => x.id === caseId);
    if (!c) return;
    sheetMatterId = caseId;
    const refYear = year(state.demoToday);
    const mine = state.events.filter((e) => e.caseId === caseId)
      .sort((x, y) => (x.date || '9999').localeCompare(y.date || '9999') || (x.start || '').localeCompare(y.start || ''));
    let html = '<div><p class="detail-title">' + esc(c.name) + '</p>' +
      '<p class="muted small">' + esc(c.number) + ' · ' + esc(c.areaLabel) + '. You act for the ' + esc(c.role) + '.</p></div>';
    html += '<div class="matter">' + (mine.length ? mine.map((e) => {
      const when = e.date ? short(e.date, refYear) + (e.start ? ', ' + time12(e.start) : '') : 'Date pending';
      return '<button type="button" class="notice' + (e.status === 'vacated' ? ' struck' : '') + '" data-event="' + esc(e.id) + '"><b>' + esc(when) + '</b>' +
        esc(e.title + (e.venueShort ? ' · ' + e.venueShort : '')) + (e.status === 'vacated' ? ' (vacated)' : '') + '</button>';
    }).join('') : '<p class="muted">No court dates.</p>') + '</div>';
    openSheet('matter', 'Matter', html);
  }

  document.addEventListener('click', (ev) => {
    const m = ev.target.closest('[data-matter]');
    if (m) { openMatter(m.dataset.matter); return; }
    const b = ev.target.closest('[data-event]');
    if (b && b.dataset.event) { $('toast').hidden = true; openEvent(b.dataset.event); }
  });
  $('grid').addEventListener('click', (ev) => {
    const cell = ev.target.closest('[data-day]');
    if (!cell) return;
    daySelected = cell.dataset.day;
    if (daySelected.slice(0, 7) !== monthShown) monthShown = daySelected.slice(0, 7);
    render();
    const again = $('grid').querySelector('[data-day="' + daySelected + '"]');
    if (again) again.focus();
  });
  function shiftMonth(by) {
    const y = +monthShown.slice(0, 4);
    const m = +monthShown.slice(5, 7) - 1 + by;
    const d = new Date(Date.UTC(y, m, 1));
    monthShown = d.toISOString().slice(0, 7);
    daySelected = monthShown === state.demoToday.slice(0, 7) ? state.demoToday : monthShown + '-01';
    render();
  }
  $('prevMonth').addEventListener('click', () => shiftMonth(-1));
  $('nextMonth').addEventListener('click', () => shiftMonth(1));
  $('viewList').addEventListener('click', () => { view = 'list'; render(); });
  $('viewMonth').addEventListener('click', () => { view = 'month'; render(); });
  $('btnInbox').addEventListener('click', () => {
    fillInbox();
    if (online && !serviceDown && state.notices.some((n) => !n.read)) {
      postJson(base + '/read').then(() => { state.notices.forEach((n) => { n.read = true; }); $('btnInbox').textContent = 'Inbox'; }).catch(() => {});
    }
  });
  $('btnCalendars').addEventListener('click', openCalendars);
  $('btnToday').addEventListener('click', () => {
    monthShown = state.demoToday.slice(0, 7);
    daySelected = state.demoToday;
    render();
    window.scrollTo({ top: 0 });
  });
  $('sheetClose').addEventListener('click', () => $('sheet').close());
  $('sheet').addEventListener('close', () => { sheetKind = null; });
  $('sheetBody').addEventListener('change', (ev) => {
    const a = ev.target.dataset.area;
    if (!a) return;
    if (ev.target.checked) hidden.delete(a); else hidden.add(a);
    render();
  });
  $('sheetBody').addEventListener('click', (ev) => {
    if (ev.target.id === 'alertsOn') {
      Notification.requestPermission().then(openCalendars);
      return;
    }
    if (ev.target.id !== 'feedCopy') return;
    const input = $('feedUrl');
    input.select();
    const done = () => { ev.target.textContent = 'Copied'; };
    if (navigator.clipboard) navigator.clipboard.writeText(input.value).then(done, () => document.execCommand('copy') && done());
    else if (document.execCommand('copy')) done();
  });

  // ---------- Staying in step ----------
  function report() {
    return 'client=' + clientId + (state ? '&have=' + state.version + '&digest=' + CD.digestOf(state.events) : '') + '&label=' + encodeURIComponent(label);
  }

  function save() {
    try { localStorage.setItem(CACHE_KEY, JSON.stringify({ at: Date.now(), state })); } catch (e) { /* storage full or blocked */ }
  }

  function loadSaved() {
    try {
      const saved = JSON.parse(localStorage.getItem(CACHE_KEY) || 'null');
      if (saved && saved.state && saved.state.events) { state = saved.state; savedAt = saved.at; knownNotices = null; render(); announce(); }
    } catch (e) { /* nothing saved */ }
  }

  async function refresh() {
    const first = !state;
    const next = await getJson(base + '/state?' + report());
    state = next;
    serviceDown = false;
    lastOk = Date.now();
    savedAt = 0;
    render();
    if (first && params.has('event')) openEvent(params.get('event'));
    announce();
    save();
    postJson(base + '/ack', { client: clientId, version: state.version, label, digest: CD.digestOf(state.events) }).catch(() => {});
  }

  function failed(err) {
    if (err && err.status === 503) serviceDown = true;
    if (!state) loadSaved();
  }

  // Whether what is on screen differs from what the service says it should be.
  // The version number alone is not enough: after the demo is reset it starts
  // again from 1, so the fingerprint of the dates is compared as well.
  function behind(msg) {
    return !state || savedAt || msg.version !== state.version || (msg.digest && msg.digest !== CD.digestOf(state.events));
  }

  let lastConnect = 0;
  function connect() {
    if (!online || stream) return;
    // Never retry the stream faster than every 3 seconds, whatever asks.
    if (Date.now() - lastConnect < 3000) return;
    lastConnect = Date.now();
    const es = new EventSource(CD.api + base + '/stream?' + report());
    stream = es;
    const onMsg = (ev) => {
      lastOk = Date.now();
      serviceDown = false;
      if (behind(JSON.parse(ev.data))) refresh().catch(failed);
    };
    es.addEventListener('hello', onMsg);
    es.addEventListener('update', onMsg);
    es.onerror = () => {
      es.close();
      if (stream === es) stream = null;
      // Find out straight away whether the service is down. This check does
      // not reopen the stream; the regular 5-second check does that.
      ping(false);
    };
  }

  async function ping(reconnect) {
    if (!online) return;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 4000);
    try {
      const r = await fetch(CD.api + base + '/ping?' + report(), { cache: 'no-store', signal: ctrl.signal });
      if (r.status === 503) { serviceDown = true; if (!state) loadSaved(); return; }
      if (!r.ok) return;
      const msg = await r.json();
      serviceDown = false;
      lastOk = Date.now();
      if (behind(msg)) await refresh();
      if (reconnect !== false) connect();
    } catch (e) {
      // No answer at all: the stale timer below does the talking.
      if (!state) loadSaved();
    } finally {
      clearTimeout(timer);
      tick();
    }
  }

  function tick() {
    const banner = $('banner');
    const age = Date.now() - lastOk;
    let text = '';
    if (serviceDown) text = 'Calendar service is down. Dates may be out of date.';
    else if (savedAt) text = 'Not connected. Showing dates saved at ' + clock(savedAt) + '.';
    else if (lastOk && age > STALE_MS) text = 'Not updated since ' + clock(lastOk) + '. Check the court record.';
    else if (!lastOk && performance.now() > STALE_MS) text = 'Cannot reach the calendar service. Check the court record.';
    banner.hidden = !text;
    if (text && banner.textContent !== text) banner.textContent = text;

    const sync = $('sync');
    const name = state ? state.lawyer.name + ' · ' : '';
    let line;
    if (text) line = lastOk ? 'Last updated ' + clock(lastOk) : savedAt ? 'Saved ' + clock(savedAt) : 'Not connected';
    else if (!lastOk) line = 'Connecting';
    else if (age < 10000) line = 'Updated just now';
    else line = 'Updated ' + Math.round(age / 1000) + 's ago';
    sync.textContent = name + line + ' · Demo data';
  }

  // The demo desk can cut this phone off to show what a lawyer then sees.
  window.addEventListener('message', (ev) => {
    if (ev.origin !== location.origin || !ev.data) return;
    // The desk is about to reload this phone: stop checking in and say goodbye first.
    if (ev.data.type === 'cd-bye') {
      online = false;
      if (stream) { stream.close(); stream = null; }
      bye();
      return;
    }
    if (ev.data.type !== 'cd-net') return;
    online = !!ev.data.online;
    if (!online && stream) { stream.close(); stream = null; }
    if (online) ping();
    tick();
  });

  // Back from the background or from no signal: check at once.
  document.addEventListener('visibilitychange', () => { if (!document.hidden) ping(); });
  window.addEventListener('online', () => ping());

  // Closing or reloading: tell the service, so this page is not left listed as silent.
  function bye() {
    try {
      fetch(CD.api + base + '/bye', {
        method: 'POST', keepalive: true, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ client: clientId }),
      }).catch(() => {});
    } catch (e) { /* the page is going away regardless */ }
  }
  window.addEventListener('pagehide', bye);

  if ('serviceWorker' in navigator && !inFrame) navigator.serviceWorker.register('/sw.js').catch(() => {});

  refresh().catch(failed).finally(() => { connect(); tick(); });
  setInterval(() => ping(), PING_MS);
  setInterval(tick, 1000);
})();
