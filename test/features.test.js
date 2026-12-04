'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { harness } = require('./helpers');
const { digestOf } = require('../server/store');

const h = harness(test);
const { get, post, confirmAll, listen } = {
  get: (...a) => h.get(...a), post: (...a) => h.post(...a),
  confirmAll: (...a) => h.confirmAll(...a), listen: (...a) => h.listen(...a),
};

// ---------- Directions typed in on the desk ----------

test('a typed-in direction is read and can be published', async () => {
  const code = 'type001';
  const r = await post('/api/s/' + code + '/judge/directions', {
    caseId: 'civil', docTitle: 'Written order', docDate: '2026-12-07',
    text: 'The Claimant is to file and serve its list of documents by 18 December 2026.',
  });
  assert.equal(r.status, 200);
  assert.equal(r.body.added, 1);
  const d = r.body.directions.find((x) => x.added);
  assert.equal(d.type, 'deadline_fixed');
  assert.equal(d.pattern, 'A step to take by a named date');
  assert.equal(d.preview.due, '2026-12-18');
  await post('/api/s/' + code + '/judge/directions/' + d.id + '/confirm-all');
  assert.equal((await post('/api/s/' + code + '/judge/directions/' + d.id + '/publish')).status, 200);
  const s = (await get('/api/s/' + code + '/lawyer/b/state')).body;
  const e = s.events.find((x) => x.title === 'List of documents due');
  assert.equal(e.date, '2026-12-18');
  assert.equal(e.counting, undefined);
  assert.equal(e.workingDaysLeft, 9);
});

test('one document can hold several directions', async () => {
  const r = await post('/api/s/multi001/judge/directions', {
    caseId: 'family', docTitle: 'Hearing transcript', docDate: '2026-12-07',
    text: 'Court: The hearing is fixed for 20 January 2027 at 10 am. The Applicant shall file a reply affidavit within 7 days of this order.',
  });
  assert.equal(r.body.added, 2);
  const added = r.body.directions.filter((x) => x.added);
  assert.deepEqual(added.map((x) => x.type), ['hearing', 'deadline']);
  // 7 days from Mon 7 Dec is Mon 14 Dec: more than 6 days, so every day counts.
  assert.equal(added[1].preview.due, '2026-12-14');
});

test('text with nothing recognised becomes a blank form to fill in', async () => {
  const code = 'blank001';
  const r = await post('/api/s/' + code + '/judge/directions', { caseId: 'civil', text: 'Parties are to sort this out soon.' });
  assert.equal(r.body.added, 1);
  const d = r.body.directions.find((x) => x.added);
  assert.equal(d.pattern, null);
  assert.equal(d.type, 'deadline');
  assert.equal(d.preview.ok, false);
  assert.equal((await post('/api/s/' + code + '/judge/directions/' + d.id + '/publish')).status, 400);
  await post('/api/s/' + code + '/judge/directions/' + d.id + '/field', { key: 'event', value: 'Joint letter due' });
  await post('/api/s/' + code + '/judge/directions/' + d.id + '/field', { key: 'party', value: 'Claimant' });
  const after = await post('/api/s/' + code + '/judge/directions/' + d.id + '/field', { key: 'period', value: { amount: 3, unit: 'days' } });
  const filled = after.body.directions.find((x) => x.id === d.id);
  // 3 days from Mon 7 Dec, a period of 6 days or less: Thu 10 Dec.
  assert.equal(filled.preview.due, '2026-12-10');
  await post('/api/s/' + code + '/judge/directions/' + d.id + '/confirm-all');
  assert.equal((await post('/api/s/' + code + '/judge/directions/' + d.id + '/publish')).status, 200);
});

test('bad typed-in directions are refused', async () => {
  assert.equal((await post('/api/s/bad0001/judge/directions', { caseId: 'nope', text: 'x' })).status, 400);
  assert.equal((await post('/api/s/bad0001/judge/directions', { caseId: 'civil', text: '   ' })).status, 400);
  assert.equal((await post('/api/s/bad0001/judge/directions', { caseId: 'civil', text: 'x'.repeat(601) })).status, 400);
});

test('a criminal step with a period is counted under the Interpretation Act', async () => {
  const r = await post('/api/s/crim002/judge/directions', {
    caseId: 'criminal', text: 'The Prosecution shall file its list of witnesses within 14 days of this order.',
  });
  const d = r.body.directions.find((x) => x.added);
  assert.equal(d.preview.ok, true);
  assert.equal(d.preview.due, '2026-12-21');
  assert.equal(d.preview.citation, 'Interpretation Act 1965, s. 50');
});

test('a direction can be dismissed', async () => {
  const r = await post('/api/s/dism001/judge/directions/d2/dismiss');
  assert.equal(r.body.directions.length, 4);
  assert.ok(r.body.audit.some((a) => a.action === 'Dismissed a direction'));
});

test('a vacated hearing stays on the record and the lawyer is told', async () => {
  const code = 'vac0001';
  const r = await post('/api/s/' + code + '/judge/directions', {
    caseId: 'criminal', docTitle: 'Hearing transcript', text: 'Court: The mention fixed for 16 December 2026 is vacated.',
  });
  const d = r.body.directions.find((x) => x.added);
  assert.equal(d.type, 'vacate');
  await post('/api/s/' + code + '/judge/directions/' + d.id + '/confirm-all');
  await post('/api/s/' + code + '/judge/directions/' + d.id + '/publish');
  const s = (await get('/api/s/' + code + '/lawyer/a/state')).body;
  assert.equal(s.events.find((x) => x.id === 'e2').status, 'vacated');
  assert.equal(s.notices[0].heading, 'Court date vacated.');
  assert.equal(s.notices[0].body, 'Mention on Wed 16 Dec 2026 is vacated.');
  const feed = (await get('/api/s/' + code + '/lawyer/a/feed.ics')).body;
  assert.match(feed, /STATUS:CANCELLED/);
});

test('a refix that matches nothing on the record is caught before publishing', async () => {
  const r = await post('/api/s/refx001/judge/directions', {
    caseId: 'civil', text: 'The mention fixed for 3 March 2027 is refixed to 5 March 2027.',
  });
  const d = r.body.directions.find((x) => x.added);
  assert.equal(d.preview.ok, false);
  assert.match(d.preview.reason, /No mention is on the record for Wed 3 Mar 2027/);
});

test('a fixed date on a non-working day is pointed out', async () => {
  const r = await post('/api/s/note001/judge/directions', { caseId: 'civil', text: 'The hearing is fixed for 25 December 2026.' });
  const d = r.body.directions.find((x) => x.added);
  assert.equal(d.preview.note, 'This date is not a working day (Christmas Day).');
});

test('the audit trail records who did what', async () => {
  const code = 'audit01';
  await post('/api/s/' + code + '/judge/directions/d1/field', { key: 'period', value: { amount: 7, unit: 'days' } });
  await confirmAll(code, 'd1');
  await post('/api/s/' + code + '/judge/directions/d1/publish');
  const j = (await get('/api/s/' + code + '/judge')).body;
  const actions = j.audit.map((a) => a.action);
  assert.ok(actions.includes('Read a direction'));
  assert.ok(actions.includes('Edited a field'));
  assert.ok(actions.includes('Confirmed a field'));
  assert.equal(actions[0], 'Published');
  assert.match(j.audit.find((a) => a.action === 'Edited a field').detail, /Period from "5 working days" to "7 days"/);
  assert.match((await get('/api/s/' + code + '/audit.csv')).body, /"Judicial officer","Published"/);
});

// ---------- Accuracy check ----------

test('the status page reports whether each open calendar matches the court record', async () => {
  const code = 'match01';
  const s1 = (await get('/api/s/' + code + '/lawyer/a/state?client=p1')).body;
  await post('/api/s/' + code + '/lawyer/a/ack', { client: 'p1', version: s1.version, digest: digestOf(s1.events), label: 'Test page' });
  const cal = async () => (await get('/api/s/' + code + '/status')).body.calendars.find((c) => c.lawyer === 'a');
  assert.equal((await cal()).pages.length, 1);
  assert.equal((await cal()).pages[0].state, 'match');
  // The record changes; until the page catches up it is behind.
  await confirmAll(code, 'd1');
  await post('/api/s/' + code + '/judge/directions/d1/publish');
  assert.equal((await cal()).pages[0].state, 'behind');
  const s2 = (await get('/api/s/' + code + '/lawyer/a/state?client=p1')).body;
  await get('/api/s/' + code + '/lawyer/a/ping?client=p1&have=' + s2.version + '&digest=' + digestOf(s2.events));
  assert.equal((await cal()).pages[0].state, 'match');
  // During an outage the service cannot know.
  await post('/api/s/' + code + '/outage', { down: true });
  assert.equal((await cal()).pages[0].state, 'unknown');
});

test('the digest detects a new date, status or hearing venue regardless of event order', () => {
  const a = [{ id: 'e1', date: '2027-01-12', start: '10:00', status: 'published' }, { id: 'e2', date: null }];
  const b = [{ id: 'e2', date: null }, { id: 'e1', date: '2027-01-12', start: '10:00', status: 'published' }];
  assert.equal(digestOf(a), digestOf(b));
  assert.notEqual(digestOf(a), digestOf([{ id: 'e1', date: '2027-01-14', start: '10:00', status: 'published' }, { id: 'e2', date: null }]));
  assert.notEqual(digestOf(a), digestOf([{ id: 'e1', date: '2027-01-12', start: '10:00', status: 'vacated' }, { id: 'e2', date: null }]));
  assert.notEqual(digestOf([{ ...a[0], venue: 'Supreme Court, Chamber 3-1' }, a[1]]),
    digestOf([{ ...a[0], venue: 'Supreme Court, Chamber 2-6' }, a[1]]));
  assert.match(digestOf(a), /^[0-9a-f]{8}$/);
});

// ---------- Speed test and statistics ----------

test('the speed test publishes updates that change no dates and are timed', async () => {
  const code = 'speed01';
  const stream = listen('/api/s/' + code + '/lawyer/a/stream?client=fast', 'update', 3);
  await new Promise((r) => setTimeout(r, 100));
  const before = (await get('/api/s/' + code + '/lawyer/a/state')).body;
  assert.equal((await post('/api/s/' + code + '/speedtest', { n: 3 })).status, 200);
  assert.equal((await post('/api/s/' + code + '/speedtest', { n: 3 })).status, 400);
  const got = await stream.done;
  assert.equal(got.length, 3);
  await post('/api/s/' + code + '/lawyer/a/ack', { client: 'fast', version: got[2].version });
  const status = (await get('/api/s/' + code + '/status')).body;
  assert.equal(status.speedTest.total, 3);
  assert.equal(status.speedTest.running, false);
  assert.equal(status.speedTest.stats.count, 3);
  assert.equal(status.speedTest.stats.notDelivered, 3); // Lawyer B had no page open
  assert.equal(typeof status.stats.medianMs, 'number');
  assert.equal(status.progress.published, false); // test updates are not real publishes
  const after = (await get('/api/s/' + code + '/lawyer/a/state')).body;
  assert.deepEqual(after.events, before.events);
  assert.equal(after.notices.length, 0);
});

test('progress flags follow what has been tried', async () => {
  const code = 'prog001';
  let p = (await get('/api/s/' + code + '/status')).body.progress;
  assert.deepEqual(p, { published: false, delivered: false, disrupted: false, missed: false, recovered: false });
  await post('/api/s/' + code + '/outage', { down: true });
  await confirmAll(code, 'd2');
  await post('/api/s/' + code + '/judge/directions/d2/publish');
  p = (await get('/api/s/' + code + '/status')).body.progress;
  assert.equal(p.published, true);
  assert.equal(p.disrupted, true);
  assert.equal(p.missed, true);
  assert.equal(p.delivered, false);
});

// ---------- Lawyer view extras ----------

test('the lawyer view carries the next deadline and coming public holidays', async () => {
  const code = 'next001';
  let s = (await get('/api/s/' + code + '/lawyer/b/state')).body;
  assert.equal(s.nextDeadline, null);
  assert.deepEqual(s.holidays.find((x) => x.date >= s.demoToday), { date: '2026-12-25', name: 'Christmas Day' });
  await confirmAll(code, 'd1');
  await post('/api/s/' + code + '/judge/directions/d1/publish');
  s = (await get('/api/s/' + code + '/lawyer/b/state')).body;
  assert.equal(s.nextDeadline.title, 'Defence due');
  assert.equal(s.nextDeadline.workingDaysLeft, 4);
  assert.equal(s.nextDeadline.daysLeft, undefined);
  assert.equal(s.nextDeadline.dateShort, 'Fri 11 Dec');
});

// ---------- Calculator and reference ----------

test('the date calculator counts under the chosen rule', async () => {
  const civil = await get('/api/s/calc001/count?area=civil&start=2026-12-11&amount=14&unit=days');
  assert.equal(civil.status, 200);
  assert.equal(civil.body.due, '2026-12-28');
  assert.equal(civil.body.dueLong, 'Monday 28 December 2026');
  assert.match(civil.body.citation, /Rules of Court 2021/);
  const family = await get('/api/s/calc001/count?area=family&start=2026-12-04&amount=5&unit=days');
  assert.equal(family.body.due, '2026-12-11');
  assert.match(family.body.citation, /Family Justice/);
  const criminal = await get('/api/s/calc001/count?area=criminal&start=2026-12-04&amount=5&unit=days');
  assert.equal(criminal.body.due, '2026-12-10');
  assert.match(criminal.body.citation, /Interpretation Act/);
  assert.equal((await get('/api/s/calc001/count?area=criminal&start=2026-12-04&amount=5&unit=working_days')).status, 400);
  assert.equal((await get('/api/s/calc001/count?area=civil&start=soon&amount=5&unit=days')).status, 400);
  assert.equal((await get('/api/s/calc001/count?area=civil&start=2026-12-04&amount=5&unit=fortnights')).status, 400);
  assert.equal((await get('/api/s/calc001/count?area=civil&start=2026-12-04&amount=2.5&unit=days')).status, 400);
});

test('the reference lists each rule with its citation and the holiday source', async () => {
  const r = (await get('/api/s/ref0001/reference')).body;
  assert.deepEqual(r.rules.map((x) => x.area), ['civil', 'family', 'criminal']);
  assert.match(r.rules[0].citation, /O\. 3 r\. 3/);
  assert.equal(r.rules[2].name, 'Interpretation Act 1965');
  assert.ok(r.rules[2].points.every((p) => typeof p === 'string' && p.length > 0));
  assert.match(r.holidays.source, /Gazette/);
  assert.equal(r.holidays.list.length, 26);
});

test('the report and about pages are served', async () => {
  assert.equal((await fetch(h.base + '/s/pages02/report')).status, 200);
  assert.equal((await fetch(h.base + '/s/pages02/about')).status, 200);
});

// ---------- Server behaviour ----------

test('pages carry security headers and unknown pages get a 404', async () => {
  const r = await fetch(h.base + '/s/headers1');
  assert.match(r.headers.get('content-security-policy'), /script-src 'self'/);
  assert.equal(r.headers.get('referrer-policy'), 'no-referrer');
  assert.equal(r.headers.get('x-frame-options'), 'SAMEORIGIN');
  assert.equal((await fetch(h.base + '/nothing-here')).status, 404);
  assert.equal((await fetch(h.base + '/healthz', { method: 'HEAD' })).status, 200);
  assert.equal((await fetch(h.base + '/s/headers1/judge', { method: 'POST' })).status, 405);
});

test('no page has inline script, so the content policy holds', async () => {
  for (const page of ['', '/judge', '/status', '/phone', '/about', '/lawyer/a']) {
    const html = await (await fetch(h.base + '/s/inline01' + page)).text();
    assert.ok(!/<script(?![^>]*\ssrc=)[^>]*>/i.test(html), 'inline script in ' + (page || '/'));
    assert.ok(!/\son[a-z]+\s*=/i.test(html), 'inline handler in ' + (page || '/'));
  }
});
