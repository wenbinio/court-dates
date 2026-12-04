'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createServer } = require('../server/index');

let server;
let base;

test.before(async () => {
  server = createServer();
  await new Promise((r) => server.listen(0, r));
  base = 'http://127.0.0.1:' + server.address().port;
});

test.after(async () => {
  server.closeAllConnections();
  await new Promise((r) => server.close(r));
});

async function get(path) {
  const r = await fetch(base + path);
  return { status: r.status, body: r.headers.get('content-type').includes('json') ? await r.json() : await r.text() };
}

async function post(path, body) {
  const r = await fetch(base + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });
  return { status: r.status, body: await r.json() };
}

async function confirmAll(code, id) {
  const { body } = await get('/api/s/' + code + '/judge');
  const d = body.directions.find((x) => x.id === id);
  for (const f of d.fields) await post('/api/s/' + code + '/judge/directions/' + id + '/confirm', { key: f.key });
}

// Read server-sent events until `want` events of type `type` have arrived.
function listen(path, type, want) {
  const ctrl = new AbortController();
  const got = [];
  const done = (async () => {
    const r = await fetch(base + path, { signal: ctrl.signal });
    assert.equal(r.status, 200);
    const reader = r.body.getReader();
    const dec = new TextDecoder();
    let buf = '';
    while (got.length < want) {
      const { value, done: end } = await reader.read();
      if (end) break;
      buf += dec.decode(value, { stream: true });
      let i;
      while ((i = buf.indexOf('\n\n')) >= 0) {
        const block = buf.slice(0, i);
        buf = buf.slice(i + 2);
        const ev = /^event: (.+)$/m.exec(block);
        const data = /^data: (.+)$/m.exec(block);
        if (ev && ev[1] === type) got.push(JSON.parse(data[1]));
      }
    }
    ctrl.abort();
    return got;
  })().catch((e) => { if (e.name !== 'AbortError') throw e; return got; });
  return { done, stop: () => ctrl.abort() };
}

test('the home page sends each visitor to a new sandbox', async () => {
  const r = await fetch(base + '/', { redirect: 'manual' });
  assert.equal(r.status, 302);
  assert.match(r.headers.get('location'), /^\/s\/[a-z0-9]{10}$/);
});

test('a lawyer sees only their own cases', async () => {
  const a = (await get('/api/s/walls01/lawyer/a/state')).body;
  const b = (await get('/api/s/walls01/lawyer/b/state')).body;
  assert.deepEqual(a.cases.map((c) => c.id), ['civil', 'criminal', 'family', 'koh']);
  assert.deepEqual(b.cases.map((c) => c.id), ['civil', 'family']);
  assert.ok(!b.events.some((e) => e.caseId === 'criminal'));
});

test('publishing needs every field confirmed', async () => {
  const r = await post('/api/s/gate001/judge/directions/d1/publish');
  assert.equal(r.status, 400);
  assert.equal(r.body.error, 'Confirm every field first.');
});

test('confirm, compute and publish puts the same date on both calendars', async () => {
  const code = 'same001';
  const before = (await get('/api/s/' + code + '/judge')).body.directions.find((d) => d.id === 'd1');
  assert.equal(before.preview.due, '2026-12-11');
  assert.equal(before.allConfirmed, false);
  await confirmAll(code, 'd1');
  const r = await post('/api/s/' + code + '/judge/directions/d1/publish');
  assert.equal(r.status, 200);
  assert.ok(!r.body.directions.some((d) => d.id === 'd1'));
  for (const who of ['a', 'b']) {
    const s = (await get('/api/s/' + code + '/lawyer/' + who + '/state')).body;
    const e = s.events.find((x) => x.title === 'Defence due');
    assert.equal(e.date, '2026-12-11');
    assert.equal(e.counting.citation, 'Rules of Court 2021, O. 3 r. 3 and O. 1 r. 3(1)');
    assert.equal(s.version, 2);
    assert.equal(s.notices[0].heading, 'New court date.');
  }
});

test('a refixed hearing produces the short change notice', async () => {
  const code = 'move001';
  await confirmAll(code, 'd3');
  await post('/api/s/' + code + '/judge/directions/d3/publish');
  const s = (await get('/api/s/' + code + '/lawyer/b/state')).body;
  const e = s.events.find((x) => x.title === 'Case conference');
  assert.equal(e.date, '2027-01-14');
  assert.equal(e.start, '10:00');
  assert.equal(e.end, '10:30');
  assert.equal(e.venue, 'Supreme Court, Chamber 3-1');
  assert.equal(e.hearingType, 'Case Conference (OC)');
  assert.equal(s.notices[0].heading, 'Court date changed.');
  assert.equal(s.notices[0].body, 'Case conference moved to Thu 14 Jan 2027 from Tue 12 Jan.');
});

test('a hearing has four fields and requires confirmation of the prefilled venue', async () => {
  const code = 'hfields';
  const path = '/api/s/' + code + '/judge/directions/d2';
  const d = (await get('/api/s/' + code + '/judge')).body.directions.find((x) => x.id === 'd2');
  assert.deepEqual(d.fields.map((f) => f.label), ['Hearing', 'Date', 'Time', 'Venue']);
  const venue = d.fields[3];
  assert.equal(venue.value, 'State Courts, State Court Towers, Court 4C');
  assert.equal(venue.span, null);
  assert.equal(venue.confirmed, false);
  assert.equal(d.preview.hearing.hearingType, 'Criminal - Pre-Trial Conference');
  assert.deepEqual(d.preview.hearing.roomSchedule, [
    { start: '14:00', hearingType: 'Criminal - Mention (Plead Guilty)' },
    { start: '15:00', hearingType: 'Criminal - Mention' },
  ]);
  for (const { key } of d.fields.slice(0, 3)) await post(path + '/confirm', { key });
  assert.equal((await post(path + '/publish')).status, 400);
  const updated = (await post(path + '/confirm', { key: 'venue' })).body.directions.find((x) => x.id === d.id);
  assert.equal(updated.allConfirmed, true);
  await post(path + '/confirm', { key: 'venue', confirmed: false });
  assert.equal((await post(path + '/publish')).status, 400);
  await post(path + '/confirm', { key: 'venue' });
  assert.equal((await post(path + '/publish')).status, 200);
});

test('a refix can change just the room and preserves the hearing duration', async () => {
  const code = 'room001';
  const root = '/api/s/' + code;
  const result = await post(root + '/judge/directions', {
    caseId: 'civil',
    text: 'The case conference fixed for 12 January 2027 is refixed to 12 January 2027 at 10 am in Chambers 2-6.',
  });
  const d = result.body.directions.find((x) => x.added);
  assert.deepEqual(d.fields.map((f) => f.label), ['Hearing', 'Date', 'Time', 'Venue']);
  assert.equal(d.fields[3].value, 'Supreme Court, Chamber 2-6');
  assert.equal(d.text.slice(...d.fields[3].span), 'Chambers 2-6');
  await confirmAll(code, d.id);
  assert.equal((await post(root + '/judge/directions/' + d.id + '/publish')).status, 200);
  const { events, notices } = (await get(root + '/lawyer/a/state')).body;
  const hearing = events.find((e) => e.id === 'e1');
  assert.equal(hearing.venue, 'Supreme Court, Chamber 2-6');
  assert.equal(hearing.judicialOfficer, 'Assistant Registrar B');
  assert.equal(hearing.end, '10:30');
  assert.equal(notices[0].body, 'Case conference on Tue 12 Jan 2027 moved to Chamber 2-6.');
});

test('a criminal date reaches only the lawyer on that case', async () => {
  const code = 'crim001';
  await confirmAll(code, 'd2');
  await post('/api/s/' + code + '/judge/directions/d2/publish');
  const a = (await get('/api/s/' + code + '/lawyer/a/state')).body;
  const b = (await get('/api/s/' + code + '/lawyer/b/state')).body;
  const ptc = a.events.find((x) => x.title === 'Pre-trial conference');
  assert.equal(ptc.date, '2026-12-09');
  assert.equal(ptc.start, '14:30');
  assert.equal(ptc.end, '15:00');
  assert.equal(ptc.hearingType, 'Criminal - Pre-Trial Conference');
  assert.equal(ptc.venue, 'State Courts, State Court Towers, Court 4C');
  assert.equal(ptc.judicialOfficer, 'District Judge A');
  assert.equal(ptc.chargeNumber, 'DAC-900000-2026');
  assert.deepEqual(ptc.parties.find((party) => party.role === 'Accused'), { role: 'Accused', name: 'Ong', representation: 'Firm A' });
  assert.ok(Number.isFinite(Date.parse(ptc.lastUpdated)));
  assert.equal(a.version, 2);
  assert.equal(b.version, 1);
  assert.equal(b.notices.length, 0);
});

test('a deadline that runs from service stays pending until service is recorded', async () => {
  const code = 'serv001';
  await confirmAll(code, 'd4');
  await post('/api/s/' + code + '/judge/directions/d4/publish');
  let s = (await get('/api/s/' + code + '/lawyer/b/state')).body;
  let e = s.events.find((x) => x.title === 'Affidavit in reply due');
  assert.equal(e.date, null);
  assert.equal(e.awaiting.periodText, '14 days');
  const r = await post('/api/s/' + code + '/judge/events/' + e.id + '/trigger', { date: '2026-12-07' });
  assert.equal(r.status, 200);
  s = (await get('/api/s/' + code + '/lawyer/b/state')).body;
  e = s.events.find((x) => x.title === 'Affidavit in reply due');
  assert.equal(e.date, '2026-12-21');
  assert.equal(s.notices[0].heading, 'Court date set.');
  assert.equal(s.notices[0].body, 'Affidavit in reply due Mon 21 Dec, 14 days after service on Mon 7 Dec.');
});

test('a published hearing can be changed by hand', async () => {
  const code = 'chng001';
  const r = await post('/api/s/' + code + '/judge/events/e2/change', { date: '2026-12-17', time: '14:00' });
  assert.equal(r.status, 200);
  const s = (await get('/api/s/' + code + '/lawyer/a/state')).body;
  const e = s.events.find((x) => x.id === 'e2');
  assert.equal(e.date, '2026-12-17');
  assert.equal(e.start, '14:00');
  assert.equal(e.end, '14:30');
  assert.equal(s.notices[0].body, 'Mention moved to Thu 17 Dec 2026 from Wed 16 Dec.');
  const same = await post('/api/s/' + code + '/judge/events/e2/change', { date: '2026-12-17', time: '14:00' });
  assert.equal(same.status, 400);
  const bad = await post('/api/s/' + code + '/judge/events/e2/change', { date: 'soon' });
  assert.equal(bad.status, 400);
});

test('an edited field is used for the date', async () => {
  const code = 'edit001';
  const r = await post('/api/s/' + code + '/judge/directions/d1/field', { key: 'period', value: { amount: 14, unit: 'days' } });
  const d = r.body.directions.find((x) => x.id === 'd1');
  assert.equal(d.preview.due, '2026-12-18');
  assert.equal(d.fields.find((f) => f.key === 'period').display, '14 days');
  assert.equal(d.fields.find((f) => f.key === 'period').confirmed, true);
});

test('a publish is pushed to open pages and the delay is logged', async () => {
  const code = 'push001';
  const stream = listen('/api/s/' + code + '/lawyer/a/stream?client=pageA', 'update', 1);
  await new Promise((r) => setTimeout(r, 100));
  await confirmAll(code, 'd1');
  await post('/api/s/' + code + '/judge/directions/d1/publish');
  const got = await stream.done;
  assert.equal(got.length, 1);
  assert.equal(got[0].version, 2);
  await post('/api/s/' + code + '/lawyer/a/ack', { client: 'pageA', version: 2, label: 'Test page' });
  const status = (await get('/api/s/' + code + '/status')).body;
  assert.equal(status.log[0].summary, 'Defence due Fri 11 Dec');
  assert.equal(typeof status.log[0].per.a.delayMs, 'number');
  assert.equal(status.log[0].per.b.delayMs, null);
  const csv = (await get('/api/s/' + code + '/log.csv')).body;
  assert.match(csv, /Lawyer A,"Test page"/);
  assert.match(csv, /Lawyer B,,,,no/);
});

test('an outage stops the lawyer side, keeps the court side, and delivers late', async () => {
  const code = 'down001';
  // The lawyer's page is open before the outage starts.
  assert.equal((await get('/api/s/' + code + '/lawyer/a/ping?client=pageA')).status, 200);
  assert.equal((await post('/api/s/' + code + '/outage', { down: true })).body.calendarService, 'down');
  assert.equal((await get('/api/s/' + code + '/lawyer/a/ping?client=pageA')).status, 503);
  assert.equal((await get('/api/s/' + code + '/lawyer/a/state')).status, 503);
  assert.equal((await get('/api/s/' + code + '/lawyer/a/feed.ics')).status, 503);
  // The judge can still publish to the court record.
  await confirmAll(code, 'd1');
  assert.equal((await post('/api/s/' + code + '/judge/directions/d1/publish')).status, 200);
  assert.equal((await get('/api/s/' + code + '/status')).body.log[0].heldByOutage, true);
  // Service restored: the page catches up and the late delivery is logged.
  await post('/api/s/' + code + '/outage', { down: false });
  const s = (await get('/api/s/' + code + '/lawyer/a/state')).body;
  assert.equal(s.version, 2);
  await post('/api/s/' + code + '/lawyer/a/ack', { client: 'pageA', version: 2 });
  assert.equal(typeof (await get('/api/s/' + code + '/status')).body.log[0].per.a.delayMs, 'number');
});

test('a page opened after an update is not logged as a slow delivery of it', async () => {
  const code = 'late001';
  await get('/api/s/' + code + '/lawyer/a/ping?client=early');
  await confirmAll(code, 'd1');
  await post('/api/s/' + code + '/judge/directions/d1/publish');
  await post('/api/s/' + code + '/lawyer/a/ack', { client: 'early', version: 2, label: 'Open page' });
  // A reload gives the page a new id; it reports the same version later.
  await new Promise((r) => setTimeout(r, 30));
  await get('/api/s/' + code + '/lawyer/a/state?client=reloaded');
  await post('/api/s/' + code + '/lawyer/a/ack', { client: 'reloaded', version: 2, label: 'Reloaded page' });
  const csv = (await get('/api/s/' + code + '/log.csv')).body;
  assert.match(csv, /"Open page"/);
  assert.doesNotMatch(csv, /"Reloaded page"/);
  assert.equal((await get('/api/s/' + code + '/status')).body.log[0].per.a.pages, 1);
});

test('the calendar feed lists dated events', async () => {
  const ics = (await get('/api/s/feed001/lawyer/a/feed.ics')).body;
  assert.match(ics, /BEGIN:VCALENDAR/);
  assert.match(ics, /SUMMARY:Case conference · Tan v Lim Trading/);
  assert.match(ics, /DTSTART:20270112T020000Z/);
  assert.match(ics, /UID:check-feed001@court-dates\.demo/);
});

test('reset restores the sample cases', async () => {
  const code = 'rset001';
  await confirmAll(code, 'd1');
  await post('/api/s/' + code + '/judge/directions/d1/publish');
  await post('/api/s/' + code + '/reset');
  const j = (await get('/api/s/' + code + '/judge')).body;
  assert.equal(j.directions.length, 5);
});

test('pages and unknown paths', async () => {
  assert.equal((await fetch(base + '/healthz')).status, 200);
  assert.equal((await fetch(base + '/assets/..%2Fserver%2Findex.js')).status, 404);
  assert.equal((await fetch(base + '/s/!!')).status, 404);
});
