'use strict';

(() => {
  const { esc, addDays, short, time12, pageUrl } = CD;
  const params = new URLSearchParams(location.search);
  const officer = params.get('officer') || '';
  const who = params.get('lawyer') === 'b' ? 'b' : 'a';
  const party = params.get('party');
  const skin = params.get('skin') || (/iPhone|iPad|iPod|Macintosh/.test(navigator.userAgent) ? 'apple' : 'google');
  const apple = skin === 'apple';
  const frame = params.get('frame');
  const root = document.getElementById('availability');
  const initial = params.get('day') || '';
  let day = /^\d{4}-\d{2}-\d{2}$/.test(initial) && Number.isFinite(Date.parse(initial)) ? initial : '2026-12-07';
  const firstDay = day < '2026-12-01' ? day.slice(0, 7) + '-01' : '2026-12-01';
  const lastMonth = day > '2027-01-31' ? day.slice(0, 7) : '2027-01';
  let loadedMonth;
  let data;
  let request = 0;

  document.body.dataset.skin = skin;
  if (frame === '1') document.body.classList.add('light');
  document.getElementById('officer').textContent = officer.split('-')
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1)).join(' ');
  const returnParams = { skin, frame, event: params.get('event') };
  document.getElementById('availabilityBack').href = params.get('from') === 'app'
    ? pageUrl('app', { ...returnParams, lawyer: party ? '' : who, party, case: params.get('case'), tab: 'matter' })
    : pageUrl('lawyer/' + who, returnParams);

  function monthEnd(month) {
    return addDays(addDays(month + '-01', 32).slice(0, 7) + '-01', -1);
  }

  function hours(time) {
    const formatted = time12(time).replace(/^(\d+) /, '$1:00 ');
    return formatted.toUpperCase();
  }

  function onDay(date) {
    const until = addDays(date, 1);
    const slots = data.slots.filter((slot) => slot.start.slice(0, 10) < until && slot.end > date + 'T00:00:00+08:00')
      .map((slot) => ({
        title: slot.kind === 'busy' ? 'Busy' : 'Unavailable', kind: slot.kind,
        start: slot.start.slice(0, 10) === date ? slot.start.slice(11, 16) : '00:00',
        end: slot.end.slice(0, 10) === date ? slot.end.slice(11, 16) : '24:00',
      }));
    const own = data.hearings.filter((event) => event.date === date).map((event) => ({
      title: event.title, caseName: event.caseName, area: event.area, kind: 'own',
      start: event.start, end: event.end,
    }));
    return [...slots, ...own].sort((a, b) => (a.start || '').localeCompare(b.start || ''));
  }

  function navigation(label, month) {
    const previous = apple ? day.slice(0, 7) > firstDay.slice(0, 7) : day > firstDay;
    const next = apple ? day.slice(0, 7) < lastMonth : day < monthEnd(lastMonth);
    const left = month ? 'Previous month' : 'Previous day';
    const right = month ? 'Next month' : 'Next day';
    return '<div class="availability-nav"><h2>' + esc(label) + '</h2><div>' +
      '<button type="button" data-shift="-1" aria-label="' + left + '"' + (previous ? '' : ' disabled') + '>‹</button>' +
      '<button type="button" data-shift="1" aria-label="' + right + '"' + (next ? '' : ' disabled') + '>›</button></div></div>';
  }

  function appleView() {
    const month = day.slice(0, 7);
    const first = month + '-01';
    const offset = (CD.dow(first) + 6) % 7;
    const dates = Array.from({ length: CD.dayNum(monthEnd(month)) }, (_, i) => addDays(first, i));
    const week = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
    const grid = dates.map((date) => {
      const items = onDay(date);
      const unavailable = items.some((item) => item.kind === 'unavailable');
      const status = unavailable ? 'Unavailable' : items.length ? 'Busy' : 'Free';
      return '<button type="button" data-date="' + date + '" aria-label="' + esc(short(date) + ', ' + status) +
        '" aria-pressed="' + (date === day) + '"' + (unavailable ? ' class="unavailable"' : '') +
        '><span>' + CD.dayNum(date) + '</span>' + (items.length ? '<i aria-hidden="true"></i>' : '') + '</button>';
    });
    const selected = onDay(day);
    const rows = selected.map((item) => {
      const time = item.start && item.kind !== 'unavailable'
        ? hours(item.start) + (item.end ? ' – ' + (item.end === '24:00' ? 'MIDNIGHT' : hours(item.end)) : '') : 'All day';
      return '<div class="availability-row' + (item.area ? ' area-' + esc(item.area) : '') + '"><span>' + esc(time) +
        '</span><p><b>' + esc(item.title) + '</b>' + (item.caseName ? '<small>' + esc(item.caseName) + '</small>' : '') + '</p></div>';
    });
    return navigation(CD.MON_LONG[+month.slice(5) - 1] + ' ' + month.slice(0, 4), true) +
      '<div class="availability-grid">' + week.map((name) => '<b>' + name + '</b>').join('') +
      '<span></span>'.repeat(offset) + grid.join('') + '</div>' +
      '<h3 class="availability-date">' + esc(short(day)) + '</h3>' +
      (rows.length ? rows.join('') : '<p class="availability-empty">No busy times</p>');
  }

  function googleView() {
    const items = onDay(day);
    const timed = items.filter((item) => item.kind !== 'unavailable' && item.start);
    const allDay = items.filter((item) => item.kind === 'unavailable' || !item.start);
    const min = (time) => +time.slice(0, 2) * 60 + +time.slice(3);
    const first = Math.min(8, ...timed.map((item) => Math.floor(min(item.start) / 60)));
    const last = Math.max(17, ...timed.map((item) => Math.ceil(min(item.end || item.start) / 60)));
    const units = 56;
    const blocks = timed.map((item) => {
      const top = (min(item.start) / 60 - first) * units;
      const height = Math.max(23, (min(item.end || item.start) - min(item.start)) / 60 * units - 2);
      return '<div class="availability-block' + (item.area ? ' area-' + esc(item.area) : '') + '" style="top:' + top +
        'px;height:' + height + 'px"><b>' + esc(item.title + (item.caseName ? ' · ' + item.caseName : '')) +
        '</b><span>' + esc(hours(item.start) + (item.end ? ' – ' + (item.end === '24:00' ? 'MIDNIGHT' : hours(item.end)) : '')) + '</span></div>';
    });
    return navigation(short(day), false) + (allDay.length ? '<div class="availability-allday"><span>All day</span>' +
      allDay.map((item) => '<b class="' + (item.area ? 'area-' + esc(item.area) : '') + '">' + esc(item.title) + '</b>').join('') + '</div>' : '') +
      '<div class="availability-timeline">' + Array.from({ length: last - first }, (_, i) =>
        '<div class="availability-hour"><span>' + esc(time12(String(first + i).padStart(2, '0') + ':00')) + '</span></div>'
      ).join('') + '<div class="availability-track">' + blocks.join('') + '</div></div>';
  }

  function render() {
    root.innerHTML = apple ? appleView() : googleView();
    root.setAttribute('aria-busy', 'false');
  }

  async function load(focus) {
    const month = day.slice(0, 7);
    const version = ++request;
    if (month !== loadedMonth) {
      root.setAttribute('aria-busy', 'true');
      const actor = party ? '/party/' + encodeURIComponent(party) : '/lawyer/' + who;
      try {
        const next = await CD.getJson(actor + '/officer/' + encodeURIComponent(officer) + '?from=' + month + '-01&to=' + monthEnd(month));
        if (version !== request) return;
        data = next;
        loadedMonth = month;
      } catch {
        if (version !== request) return;
        root.setAttribute('aria-busy', 'false');
        root.innerHTML = '<p class="empty" role="alert">Calendar unavailable.</p>';
        return;
      }
    }
    render();
    if (focus) (root.querySelector(focus + ':enabled') || root.querySelector('[data-date][aria-pressed=true], [data-shift]:enabled'))?.focus();
  }

  root.addEventListener('click', (event) => {
    const button = event.target.closest('[data-shift], [data-date]');
    if (!button) return;
    const shift = Number(button.dataset.shift);
    if (button.dataset.date) day = button.dataset.date;
    else if (apple) day = addDays(day.slice(0, 7) + '-01', shift < 0 ? -1 : 32).slice(0, 7) + '-01';
    else day = addDays(day, shift);
    load(button.dataset.date ? '[data-date="' + day + '"]' : '[data-shift="' + shift + '"]');
  });
  load();
})();
