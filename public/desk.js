'use strict';
// The demo desk: the judge's desk, two lawyers' phones and the service status
// on one screen, with a short list of things to try.

(() => {
  const root = '/s/' + CD.code;
  const $ = (id) => document.getElementById(id);
  const skin = $('skin');
  skin.value = /iPhone|iPad|iPod|Macintosh/.test(navigator.userAgent) ? 'apple' : 'google';
  let everDisconnected = false;

  function setPhones() {
    $('phoneA').src = root + '/lawyer/a?frame=1&skin=' + skin.value;
    $('phoneB').src = root + '/lawyer/b?frame=1&skin=' + skin.value;
    document.querySelectorAll('[data-phone]').forEach((box) => { box.checked = true; });
  }

  // Reloading a phone gives it a new identity, so the old one says goodbye
  // first; otherwise the status would list it as a page that stopped checking in.
  function loadPhones() {
    let loaded = false;
    for (const id of ['phoneA', 'phoneB']) {
      if ($(id).getAttribute('src')) {
        loaded = true;
        try { $(id).contentWindow.postMessage({ type: 'cd-bye' }, location.origin); } catch (e) { /* not loaded */ }
      }
    }
    if (loaded) setTimeout(setPhones, 250); else setPhones();
  }

  $('judge').src = root + '/judge?frame=1';
  $('status').src = root + '/status?frame=1';
  $('aboutLink').href = root + '/about';
  $('listLink').href = root + '/court-list';
  $('reportLink').href = root + '/report';
  loadPhones();
  skin.addEventListener('change', loadPhones);

  // "Connected" off cuts that phone's link to the calendar service.
  document.addEventListener('change', (ev) => {
    const id = ev.target.dataset && ev.target.dataset.phone;
    if (!id) return;
    if (!ev.target.checked) everDisconnected = true;
    $(id).contentWindow.postMessage({ type: 'cd-net', online: ev.target.checked }, location.origin);
  });

  // After "Reset demo" the phones reload with the sample cases.
  if (CD.channel) {
    CD.channel.addEventListener('message', (ev) => {
      if (ev.data === 'reset') { everDisconnected = false; loadPhones(); }
    });
  }

  // The service bar above the phones, and a tick on each thing to try once it has happened.
  let down = false;
  function show(status) {
    down = status.down;
    const state = $('svcState');
    state.textContent = down ? 'Down' : 'Working';
    state.className = 'pill ' + (down ? 'down' : 'working');
    $('svcToggle').textContent = down ? 'Restore calendar service' : 'Stop calendar service';

    const match = $('svcMatch');
    const summary = CD.matchSummary(status.calendars, down);
    const text = down ? 'Cannot tell whether calendars match.' : summary.text;
    if (match.textContent !== text) match.textContent = text;
    match.className = summary.tone;

    const p = status.progress;
    if (everDisconnected) p.disrupted = true;
    document.querySelectorAll('#steps [data-step]').forEach((li) => {
      const done = !!p[li.dataset.step];
      li.classList.toggle('done', done);
      if (done) li.setAttribute('aria-label', li.textContent + ' Done.'); else li.removeAttribute('aria-label');
    });
  }
  async function poll() {
    try { show(await CD.getJson('/status')); } catch (e) { /* the status strip below reports trouble */ }
  }
  poll();
  setInterval(poll, 1500);
  $('svcToggle').addEventListener('click', async () => {
    try { show(await CD.postJson('/outage', { down: !down })); } catch (e) { poll(); }
  });

  // Fit the embedded pages to their content so the whole desk has one scroll bar.
  function fit() {
    for (const [id, least] of [['judge', 400], ['status', 320]]) {
      try {
        const doc = $(id).contentDocument;
        if (!doc || !doc.body) continue;
        const want = Math.max(least, doc.body.scrollHeight) + 'px';
        if ($(id).style.height !== want) $(id).style.height = want;
      } catch (e) { /* not loaded yet */ }
    }
  }
  setInterval(fit, 400);

  // Link and QR code for a second device in the same demo.
  const phoneUrl = location.origin + root + '/phone';
  $('phoneBtn').addEventListener('click', () => {
    $('phoneLink').href = phoneUrl;
    $('phoneLink').textContent = phoneUrl;
    $('qr').innerHTML = typeof QR !== 'undefined' ? QR.svg(phoneUrl) : '';
    const local = /^(localhost|127\.|\[::1\])/.test(location.hostname);
    $('phoneNote').textContent = local
      ? 'This address only works on this computer. Once the demo is hosted, the code will work from any phone.'
      : '';
    $('phoneDialog').showModal();
  });
  $('phoneClose').addEventListener('click', () => $('phoneDialog').close());
})();
