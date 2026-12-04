'use strict';
// Busy-only calendars, live court lists, scheduling, notes and the audit line for fixing over a busy slot.
const test = require('node:test');
const assert = require('node:assert/strict');
const { harness } = require('./helpers');
const store = require('../server/store');
const live = require('../server/live');
const ics = require('../server/ics');

const h = harness(test);
const cookies = new Map();

// The desk is whoever opened a desk page, which sets a cookie for this demo.
async function deskCookie(code) {
  if (!cookies.has(code)) {
    const r = await fetch(h.base + '/s/' + code + '/judge');
    cookies.set(code, /cd_desk=[a-f0-9]+/.exec(r.headers.get('set-cookie'))[0]);
  }
  return cookies.get(code);
}

async function desk(code, path, body) {
  const r = await fetch(h.base + '/api/s/' + code + path, {
    method: body ? 'POST' : 'GET', headers: { 'Content-Type': 'application/json', Cookie: await deskCookie(code) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const type = r.headers.get('content-type') || '';
  return { status: r.status, body: type.includes('json') ? await r.json() : await r.text() };
}

const item = (room, number) => room.items.find((entry) => entry.number === number);
const byName = (room, name) => room.items.find((entry) => entry.caseName === name);
const OFFICER = '/lawyer/a/officer/district-judge-a?from=2026-12-07&to=2026-12-10';

// ---------------------------------------------------------------- free/busy for parties

test('a lawyer sees an officer on their cases as start, end and kind only, and their own hearing in full', async () => {
  const r = await h.get('/api/s/fb00001' + OFFICER);
  assert.equal(r.status, 200);
  assert.deepEqual(Object.keys(r.body).sort(), ['hearings', 'slots']);
  assert.ok(r.body.slots.length > 3);
  for (const slot of r.body.slots) {
    assert.deepEqual(Object.keys(slot).sort(), ['end', 'kind', 'start']);
    assert.ok(['busy', 'unavailable'].includes(slot.kind));
  }
  assert.deepEqual(r.body.hearings.map((e) => e.id), ['today-ong']);
  assert.equal(r.body.hearings[0].caseName, 'PP v Ong');
  assert.equal(r.body.hearings[0].start, '09:30');
  // The other matters in the room (including a self-represented person's) are only busy time.
  const text = JSON.stringify(r.body.slots);
  assert.ok(!/Neo|Koh|SC-0000|today-/.test(text));
  assert.ok(!r.body.slots.some((s) => s.start === '2026-12-07T09:30:00+08:00'));
});

test('a party or lawyer cannot fetch an officer who is not on their cases', async () => {
  const code = 'fb00002';
  // Lawyer B has no case before District Judge A.
  assert.equal((await h.get('/api/s/' + code + '/lawyer/b/officer/district-judge-a?from=2026-12-07&to=2026-12-10')).status, 403);
  assert.equal((await h.get('/api/s/' + code + '/lawyer/a/officer/district-judge-zz?from=2026-12-07&to=2026-12-10')).status, 403);
  assert.equal((await h.get('/api/s/' + code + '/lawyer/b/officer/assistant-registrar-b?from=2026-12-07&to=2026-12-10')).status, 200);
  assert.equal((await h.get('/api/s/' + code + '/party/wrongtoken/officer/district-judge-a?from=2026-12-07&to=2026-12-10')).status, 403);
  assert.equal((await h.get('/api/s/' + code + '/lawyer/a/officer/district-judge-a?from=2026-12-07&to=2026-12-10')).status, 200);
});

test('a party sees only the officer on their own case', () => {
  const sb = store.createSandbox('fbparty1');
  assert.ok(store.officerCalendar(sb, 'party', 'district-judge-a', '2026-12-07', '2026-12-10'));
  assert.equal(store.officerCalendar(sb, 'party', 'district-judge-d', '2026-12-07', '2026-12-10'), null);
});

test('blackout days come back as unavailable and a range is limited', async () => {
  const r = await h.get('/api/s/fb00003/lawyer/a/officer/district-judge-a?from=2026-12-17&to=2026-12-17');
  assert.deepEqual(r.body.slots, [{ start: '2026-12-17T00:00:00+08:00', end: '2026-12-18T00:00:00+08:00', kind: 'unavailable' }]);
  assert.equal((await h.get('/api/s/fb00003/lawyer/a/officer/district-judge-a?from=2026-12-01&to=2027-03-01')).status, 400);
  assert.equal((await h.get('/api/s/fb00003/lawyer/a/officer/district-judge-a?from=bad&to=worse')).status, 400);
});

test('every officer has December and January busy time inside court hours', () => {
  const sb = store.createSandbox('fbseed01');
  const calendar = (who, id) => store.officerCalendar(sb, who, id, '2026-12-01', '2027-01-31');
  for (const [who, id] of [['b', 'assistant-registrar-b'], ['a', 'district-judge-a'], ['a', 'district-judge-c'], ['a', 'district-judge-d']]) {
    const slots = calendar(who, id).slots;
    assert.ok(slots.some((s) => s.kind === 'busy' && s.start.startsWith('2026-12')), id);
    assert.ok(slots.some((s) => s.kind === 'busy' && s.start.startsWith('2027-01')), id);
    assert.ok(slots.some((s) => s.kind === 'unavailable'), id);
    for (const s of slots.filter((x) => x.kind === 'busy')) {
      assert.ok(s.start.slice(11, 16) >= '08:30' && s.end.slice(11, 16) <= '17:00', s.start + ' ' + s.end);
    }
  }
});

// ---------------------------------------------------------------- clashes

test('a clash is found within 60 minutes at a different venue and names no venue', () => {
  const sb = store.createSandbox('clash001');
  const civil = sb.cases.find((c) => c.id === 'civil');
  const venue7B = 'State Courts, State Court Towers, Court 7B';
  // Lawyer A has a 9:30 mention in 4C on 7 Dec.
  const near = live.hearingClashes(sb, civil, '2026-12-07', '10:30', venue7B);
  assert.deepEqual(near.map((c) => c.lawyer), ['Lawyer A']);
  assert.equal(near[0].message, 'Lawyer A is busy at this time');
  assert.ok(!/Court|4C|7B|PP v/.test(JSON.stringify(near)));
  assert.deepEqual(live.hearingClashes(sb, civil, '2026-12-07', '10:31', venue7B), []);
  assert.deepEqual(live.hearingClashes(sb, civil, '2026-12-08', '10:00', venue7B), []);
  // The same venue is not a clash. Koh's own mention in 4C does not clash with a 4C fixing,
  // but Ong's 7B mention does, for both of Koh's counsel.
  const koh = sb.cases.find((c) => c.id === 'koh');
  assert.deepEqual(live.hearingClashes(sb, koh, '2026-12-07', '10:00', 'State Courts, State Court Towers, Court 4C')
    .map((c) => c.lawyer), ['Lawyer A', 'DPP A']);
});

// ---------------------------------------------------------------- live lists

test('each room list has numbered items and Lawyer A has two 9:30 mentions on 7 Dec', async () => {
  const code = 'list001';
  const a = (await desk(code, '/judge/rooms/7B')).body;
  const b = (await desk(code, '/judge/rooms/4C')).body;
  assert.ok(a.items.length >= 12 && a.items.length <= 14 && b.items.length >= 12 && b.items.length <= 14);
  assert.deepEqual(a.items.map((i) => i.number), a.items.map((_, i) => i + 1));
  assert.equal(item(a, 1).estimate, '09:30');
  const ong = byName(a, 'PP v Ong');
  const koh = byName(b, 'PP v Koh');
  assert.ok(ong && koh);
  // Others show by case number only.
  const others = [...a.items, ...b.items].filter((i) => i !== ong && i !== koh);
  assert.ok(others.every((i) => /^SC-\d{6}-2026$/.test(i.caseNumber)));
  assert.ok(others.filter((i) => !i.selfRepresented).every((i) => i.caseName === undefined));
  const lawyer = (await h.get('/api/s/' + code + '/lawyer/a/app')).body;
  assert.deepEqual(lawyer.live.map((m) => m.room).sort(), ['4C', '7B']);
  assert.equal(lawyer.suggestedFirst.room, '4C');
  assert.ok(!JSON.stringify(lawyer.live).includes('SC-0001'));
});

test('the list needs the desk', async () => {
  const code = 'list002';
  assert.equal((await h.get('/api/s/' + code + '/judge/rooms/7B')).status, 403);
  assert.equal((await h.post('/api/s/' + code + '/judge/rooms/7B', { action: 'late' })).status, 403);
  assert.equal((await h.get('/api/s/' + code + '/room/7B')).status, 404);
  assert.equal((await desk(code, '/judge/rooms/9Z')).status, 404);
  assert.equal((await desk(code, '/judge/rooms/7B', { action: 'nonsense' })).status, 400);
});

test('estimates recompute when the judge starts late and when a matter runs on', async () => {
  const code = 'list003';
  const before = (await desk(code, '/judge/rooms/7B')).body;
  assert.equal(byName(before, 'PP v Ong').estimate, '10:10');
  const late = (await desk(code, '/judge/rooms/7B', { action: 'late' })).body;
  assert.equal(byName(late, 'PP v Ong').estimate, '10:25');
  assert.equal(item(late, 1).estimate, '09:45');
  // A late start is refused once the list has begun.
  await desk(code, '/judge/rooms/7B', { action: 'call-next' });
  assert.equal((await desk(code, '/judge/rooms/7B', { action: 'late' })).status, 400);
  const run = (await desk(code, '/judge/rooms/7B', { action: 'overrun' })).body;
  assert.equal(byName(run, 'PP v Ong').estimate, '10:35');
  assert.equal(item(run, 1).status, 'now');
  const next = (await desk(code, '/judge/rooms/7B', { action: 'next' })).body;
  assert.equal(item(next, 1).status, 'done');
  assert.equal(item(next, 2).status, 'now');
  assert.equal(byName(next, 'PP v Ong').estimate, '10:35');
  assert.ok(next.log.some((l) => l.text === 'Matter runs on +10 min'));
});

test('an estimate that moves 10 minutes or more alerts the lawyer, and a smaller move does not', async () => {
  assert.equal(live.estimateMoved(600, 609), false);
  assert.equal(live.estimateMoved(600, 610), true);
  assert.equal(live.estimateMoved(610, 600), true);
  const code = 'list004';
  const first = (await desk(code, '/judge/rooms/7B', { action: 'late' })).body;
  // Lawyer A for PP v Ong, and the self-represented party in PP v Neo (item 9), whose estimate also moved 15 minutes.
  assert.deepEqual(first.alerts.map((a) => a.recipient).sort(), ['a', 'party']);
  const toA = first.alerts.find((a) => a.recipient === 'a');
  assert.equal(toA.estimate, '10:25');
  assert.match(toA.message, /^Court Dates\. Est\. 10:25 AM\. /);
  assert.match(toA.appUrl, /\/app\?lawyer=a&event=today-ong&tab=matter$/);
  assert.match(first.partyAppUrl, /\/app\?party=[a-f0-9]+$/);
  // Calling matters on time moves nothing, so there is no second alert.
  await desk(code, '/judge/rooms/7B', { action: 'next' });
  const same = (await desk(code, '/judge/rooms/7B', { action: 'next' })).body;
  assert.equal(same.alerts.length, 2);
  const overrun = (await desk(code, '/judge/rooms/7B', { action: 'overrun' })).body;
  assert.equal(overrun.alerts.length, 4);
  assert.equal(overrun.alerts.find((a) => a.recipient === 'a').estimate, '10:35');
});

test('an alert reaches the lawyer over the stream, and no SMS is queued while the app is open', async () => {
  const code = 'list005';
  const stream = h.listen('/api/s/' + code + '/lawyer/a/stream?client=app1', 'estimate', 1);
  const court = h.listen('/api/s/' + code + '/court-stream?lawyer=a', 'estimate', 1);
  await new Promise((r) => setTimeout(r, 200));
  const room = (await desk(code, '/judge/rooms/7B', { action: 'late' })).body;
  const [got] = await stream.done;
  assert.deepEqual(Object.keys(got).sort(), ['caseId', 'caseName', 'estimate', 'eventId', 'id', 'previous', 'room', 'sender']);
  assert.equal(got.sender, 'Court Dates');
  assert.equal(got.estimate, '10:25');
  assert.equal(got.previous, '10:10');
  const [viaApp] = await court.done;
  assert.equal(viaApp.room, '7B');
  assert.equal(room.alerts.some((a) => a.recipient === 'a'), false);
});

test('the court stream announces room changes', async () => {
  const code = 'list006';
  const stream = h.listen('/api/s/' + code + '/court-stream', 'court', 2);
  await new Promise((r) => setTimeout(r, 200));
  await desk(code, '/judge/rooms/4C', { action: 'call-next' });
  assert.deepEqual((await stream.done).map((m) => m.kind), ['ready', 'room']);
});

test('engaged elsewhere stands the matter down, logs it, and is refused when misused', async () => {
  const code = 'list007';
  const r = await h.post('/api/s/' + code + '/lawyer/a/engaged', { target: 'today-ong', source: 'today-koh' });
  assert.equal(r.status, 200);
  assert.ok(r.body.live.some((m) => m.eventId === 'today-ong' && m.status === 'stood down' && m.counsel[0] === 'Counsel in Court 4C'));
  const seven = (await desk(code, '/judge/rooms/7B')).body;
  const ong = byName(seven, 'PP v Ong');
  assert.equal(ong.status, 'stood down');
  assert.deepEqual(ong.counsel, ['Counsel in Court 4C']);
  assert.ok(seven.log.some((l) => l.who === 'Lawyer A' && l.text === 'Counsel in Court 4C'));
  assert.equal((await h.post('/api/s/' + code + '/lawyer/a/engaged', { target: 'today-ong', source: 'today-koh' })).status, 400);
  assert.equal((await h.post('/api/s/' + code + '/lawyer/b/engaged', { target: 'today-ong', source: 'today-koh' })).status, 400);
  assert.equal((await h.post('/api/s/' + code + '/lawyer/a/engaged', { target: 'today-ong' })).status, 400);
  assert.equal((await h.post('/api/s/' + code + '/lawyer/a/engaged', { target: 'today-ong', source: 'today-ong' })).status, 400);
});

test('counsel free from the other court is logged on the desk with its time', async () => {
  const code = 'list008';
  await h.post('/api/s/' + code + '/lawyer/a/engaged', { target: 'today-ong', source: 'today-koh' });
  // Koh is item 3 in 4C. Run the list until it is done.
  for (let n = 0; n < 4; n += 1) await desk(code, '/judge/rooms/4C', { action: 'next' });
  const four = (await desk(code, '/judge/rooms/4C')).body;
  assert.equal(byName(four, 'PP v Koh').status, 'done');
  const seven = (await desk(code, '/judge/rooms/7B')).body;
  const line = seven.log.find((l) => /^Counsel free from 4C, \d\d:\d\d$/.test(l.text));
  assert.ok(line, JSON.stringify(seven.log));
  assert.deepEqual(byName(seven, 'PP v Ong').counsel, [line.text]);
  assert.equal(byName(seven, 'PP v Ong').status, 'stood down');
});

test('absent counsel stands a matter down and does not strike it off', async () => {
  const code = 'list009';
  const before = (await desk(code, '/judge/rooms/7B')).body.items.length;
  const r = (await desk(code, '/judge/rooms/7B', { action: 'call-next', absent: true })).body;
  assert.equal(r.items.length, before);
  assert.equal(item(r, 1).status, 'stood down');
  assert.ok(r.log.some((l) => l.text === 'Counsel absent · stood down'));
  const again = (await desk(code, '/judge/rooms/7B', { action: 'call', number: 1 })).body;
  assert.equal(item(again, 1).status, 'now');
  const down = (await desk(code, '/judge/rooms/7B', { action: 'stand-down' })).body;
  assert.equal(item(down, 1).status, 'stood down');
  assert.equal(down.items.length, before);
});

test('room and estimate changes leave the delivery log untouched', async () => {
  const code = 'list011';
  const before = (await h.get('/api/s/' + code + '/status')).body;
  await desk(code, '/judge/rooms/7B', { action: 'late' });
  await desk(code, '/judge/rooms/7B', { action: 'next' });
  const after = (await h.get('/api/s/' + code + '/status')).body;
  assert.equal(after.log.length, before.log.length);
  assert.equal((await h.get('/api/s/' + code + '/lawyer/a/state')).body.version, 1);
});

test('a hearing published on the day joins the room list', async () => {
  const code = 'list012';
  const before = (await desk(code, '/judge/rooms/4C')).body.items.length;
  const added = (await h.post('/api/s/' + code + '/judge/directions', {
    caseId: 'criminal', docTitle: 'Hearing transcript',
    text: 'Court: The pre-trial conference is fixed for 7 December 2026 at 11 am in Court 4C.',
  })).body.directions.find((d) => d.added);
  assert.equal(added.type, 'hearing');
  await h.post('/api/s/' + code + '/judge/directions/' + added.id + '/confirm-all');
  assert.equal((await h.post('/api/s/' + code + '/judge/directions/' + added.id + '/publish')).status, 200);
  const room = (await desk(code, '/judge/rooms/4C')).body;
  assert.equal(room.items.length, before + 1);
  assert.equal(room.items.at(-1).number, before + 1);
});

// ---------------------------------------------------------------- scheduling

test('only the desk gets the scheduling view, and its rows are busy-only', async () => {
  const code = 'sched01';
  const path = '/judge/directions/d2/scheduling?from=2026-12-09&to=2026-12-09';
  assert.equal((await h.get('/api/s/' + code + path)).status, 403);
  const r = await desk(code, path);
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.rows.map((row) => row.kind), ['room', 'officer', 'counsel', 'counsel']);
  assert.deepEqual(r.body.rows.filter((row) => row.kind === 'counsel').map((row) => row.label), ['Lawyer A · Firm A', 'DPP A · Prosecution']);
  for (const row of r.body.rows) for (const slot of row.slots) assert.deepEqual(Object.keys(slot).sort(), ['end', 'kind', 'start']);
  const a = r.body.rows.find((row) => row.id === 'a');
  assert.ok(a.slots.some((s) => s.start === '2026-12-09T14:00:00+08:00' && s.end === '2026-12-09T15:30:00+08:00'));
  assert.deepEqual(r.body.courtHours, [['08:30', '12:30'], ['14:00', '17:00']]);
  assert.equal(r.body.days[0].date, '2026-12-09');
  assert.deepEqual(r.body.warnings, ['Lawyer A is busy at this time']);
});

test('counsel calendars are never open to a lawyer', async () => {
  const code = 'sched02';
  for (const path of ['/lawyer/a/counsel/b', '/lawyer/b/counsel/a', '/lawyer/a/officer/a', '/lawyer/a/scheduling']) {
    const r = await h.get('/api/s/' + code + path + '?from=2026-12-09&to=2026-12-09');
    assert.ok([403, 404].includes(r.status), path + ' ' + r.status);
  }
  assert.equal((await h.get('/api/s/' + code + '/judge/directions/d2/scheduling?from=2026-12-09&to=2026-12-09')).status, 403);
});

test('choosing a slot sets Date and Time and unticks both, even when counsel is busy', async () => {
  const code = 'sched04';
  const path = '/api/s/' + code + '/judge/directions/d2';
  await h.confirmAll(code, 'd2');
  const done = (await h.get('/api/s/' + code + '/judge')).body.directions.find((d) => d.id === 'd2');
  assert.equal(done.allConfirmed, true);
  const r = await desk(code, '/judge/directions/d2/schedule', { date: '2026-12-09', time: '14:30' });
  assert.equal(r.status, 200);
  const d = r.body.directions.find((x) => x.id === 'd2');
  for (const key of ['date', 'time']) {
    const f = d.fields.find((x) => x.key === key);
    assert.equal(f.confirmed, false);
    assert.equal(f.edited, true);
  }
  assert.equal(d.fields.find((f) => f.key === 'date').value, '2026-12-09');
  assert.equal(d.fields.find((f) => f.key === 'time').value, '14:30');
  assert.equal(d.fields.find((f) => f.key === 'event').confirmed, true);
  assert.deepEqual(d.preview.hearing.warnings, ['Lawyer A is busy at this time']);
  assert.ok(!/Court|4C|7B|PP v/.test(JSON.stringify(d.preview.hearing.warnings)));
  assert.equal((await h.post(path + '/publish')).status, 400);
  assert.equal((await desk(code, '/judge/directions/d2/schedule', { date: 'tomorrow', time: '14:00' })).status, 400);
  assert.equal((await desk(code, '/judge/directions/d2/schedule', { date: '2026-12-09', time: '25:00' })).status, 400);
  assert.equal((await h.post(path + '/schedule', { date: '2026-12-09', time: '14:00' })).status, 403);
  assert.equal((await desk(code, '/judge/directions/d1/schedule', { date: '2026-12-09', time: '14:00' })).status, 400);
});

test('fixing a hearing over a busy slot succeeds and the audit line names the counsel only', async () => {
  const code = 'busy001';
  await h.confirmAll(code, 'd2');
  const r = await h.post('/api/s/' + code + '/judge/directions/d2/publish');
  assert.equal(r.status, 200);
  const line = r.body.audit.find((a) => a.action === 'Fixed while Lawyer A busy');
  assert.ok(line, JSON.stringify(r.body.audit.map((a) => a.action)));
  assert.equal(line.actor, 'Judicial officer');
  assert.ok(!/Court 7B|Koh|Neo|Tan/.test(JSON.stringify(line)));
  const csv = (await h.get('/api/s/' + code + '/audit.csv')).body;
  assert.match(csv, /Fixed while Lawyer A busy/);
  const notice = (await h.get('/api/s/' + code + '/lawyer/a/state')).body.notices[0];
  assert.equal(notice.heading, 'New court date.');
  assert.ok(!/busy/i.test(JSON.stringify(notice)));
});

test('fixing a hearing when counsel is free writes no busy line', async () => {
  const code = 'busy002';
  await h.post('/api/s/' + code + '/judge/directions/d2/field', { key: 'date', value: '2026-12-11' });
  await h.confirmAll(code, 'd2');
  const r = await h.post('/api/s/' + code + '/judge/directions/d2/publish');
  assert.equal(r.status, 200);
  assert.ok(!r.body.audit.some((a) => /Fixed while/.test(a.action)));
});

// ---------------------------------------------------------------- notes and submissions

const NOTE = 'Bring the =SUM(1;2) exhibit, <b>two</b> copies; "plain", per order.\nSecond line \\ here';

async function publishWithNotes(code, body) {
  await h.confirmAll(code, 'd2');
  return desk(code, '/judge/directions/d2/publish', body);
}

test('notes and ticked submissions reach the record and the app in full, and calendars carry only a marker', async () => {
  const code = 'note001';
  const r = await publishWithNotes(code, { notes: NOTE, submissionIds: ['ong-defence'] });
  assert.equal(r.status, 200);
  const event = r.body.events.find((e) => e.hearingType === 'Criminal - Pre-Trial Conference');
  assert.equal(event.notes, NOTE);
  assert.deepEqual(event.submissions.map((s) => s.id), ['ong-defence']);
  assert.equal(event.notesMarker, 'Notes and 1 submission in Court Dates');
  const audit = r.body.audit.find((a) => a.action === 'Party notes and submissions published');
  assert.equal(audit.parties.notes, NOTE);
  assert.equal(audit.parties.submissions[0].title, 'Defence mitigation plea');
  const app = (await h.get('/api/s/' + code + '/lawyer/a/app')).body.events.find((e) => e.id === event.id);
  assert.equal(app.notes, NOTE);
  assert.equal(app.submissions[0].filedOn, '2026-12-04');
  const state = (await h.get('/api/s/' + code + '/lawyer/a/state')).body;
  const mine = state.events.find((e) => e.id === event.id);
  assert.equal(mine.notesMarker, 'Notes and 1 submission in Court Dates');
  assert.ok(!('notes' in mine) && !('submissions' in mine) && !('partyDetails' in mine));
  assert.ok(!JSON.stringify(state).includes('exhibit'));
  const feed = (await h.get('/api/s/' + code + '/lawyer/a/feed.ics')).body;
  assert.match(feed.replace(/\r\n /g, ''), /Notes and 1 submission in Court Dates/);
  assert.ok(!feed.includes('exhibit') && !feed.includes('mitigation'));
  const noDesk = (await h.get('/api/s/' + code + '/judge')).body;
  assert.ok(!JSON.stringify(noDesk).includes('exhibit'));
  assert.ok(!(await h.get('/api/s/' + code + '/audit.csv')).body.includes('exhibit'));
  assert.ok(!JSON.stringify((await h.get('/api/s/' + code + '/lawyer/b/app')).body).includes('exhibit'));
});

test('ICS text is escaped and folded', () => {
  const view = { events: [{ id: 'x', date: '2026-12-09', start: '14:00', end: '14:30', title: 'Mention', caseName: 'A; B, C', caseNumber: 'N', areaLabel: 'X',
    kind: 'hearing', venue: 'Room, 1; two\nthree', notesMarker: 'Notes in Court Dates' }] };
  const text = ics.feed(view, 'c', Date.UTC(2026, 11, 4), 1);
  assert.match(text, /SUMMARY:Mention · A\\; B\\, C/);
  assert.match(text.replace(/\r\n /g, ''), /LOCATION:Room\\, 1\\; two\\nthree/);
  assert.match(text.replace(/\r\n /g, ''), /\\nNotes in Court Dates\r\n/);
  assert.ok(text.split('\r\n').every((line) => Buffer.byteLength(line) <= 75));
});

test('a CSV cell from the notes cannot start with a formula character, and the text box is limited', async () => {
  const starts = ['=1+1', '+1', '-1', '@x', '  =1'];
  for (const [i, start] of starts.entries()) {
    const code = 'note002' + i;
    const r = await publishWithNotes(code, { notes: start + ' note', submissionIds: [] });
    assert.equal(r.status, 200, start);
    const csv = (await desk(code, '/audit.csv')).body;
    assert.ok(csv.includes('"\'' + start + ' note"'), start + '\n' + csv);
  }
  const code = 'note0029';
  assert.equal((await publishWithNotes(code, { notes: 'x'.repeat(1001), submissionIds: [] })).status, 400);
  assert.equal((await desk(code, '/judge/directions/d2/publish', { notes: 'ok', submissionIds: ['civil-claim'] })).status, 400);
  assert.equal((await desk(code, '/judge/directions/d2/publish', { notes: 5 })).status, 400);
  assert.equal((await h.post('/api/s/' + code + '/judge/directions/d2/publish', { notes: 'ok' })).status, 403);
});

test('empty notes change nothing', async () => {
  const code = 'note003';
  const r = await publishWithNotes(code, { notes: '  \n ', submissionIds: [] });
  assert.equal(r.status, 200);
  const event = r.body.events.find((e) => e.hearingType === 'Criminal - Pre-Trial Conference');
  assert.ok(!('notesMarker' in event) && !event.notes);
  assert.ok(!r.body.audit.some((a) => /party notes/i.test(a.action)));
  const before = (await h.get('/api/s/' + code + '/lawyer/a/state')).body;
  assert.equal((await desk(code, '/judge/events/' + event.id + '/notes', { notes: '', submissionIds: [] })).status, 200);
  const after = (await h.get('/api/s/' + code + '/lawyer/a/state')).body;
  assert.equal(after.version, before.version);
  assert.equal(after.notices.length, before.notices.length);
});

test('editing the notes after publishing re-notifies the parties', async () => {
  const code = 'note004';
  const r = await publishWithNotes(code, { notes: 'First', submissionIds: [] });
  const id = r.body.events.find((e) => e.hearingType === 'Criminal - Pre-Trial Conference').id;
  const before = (await h.get('/api/s/' + code + '/lawyer/a/state')).body;
  const stream = h.listen('/api/s/' + code + '/lawyer/a/stream?client=n1', 'update', 1);
  await new Promise((res) => setTimeout(res, 200));
  const edit = await desk(code, '/judge/events/' + id + '/notes', { notes: 'Second', submissionIds: ['ong-prosecution', 'ong-defence'] });
  assert.equal(edit.status, 200);
  const [pushed] = await stream.done;
  assert.equal(pushed.version, before.version + 1);
  const after = (await h.get('/api/s/' + code + '/lawyer/a/state')).body;
  assert.equal(after.notices[0].heading, 'Court date details updated.');
  assert.match(after.notices[0].body, /Notes and 2 submissions in Court Dates/);
  assert.ok(!after.notices[0].body.includes('Second'));
  assert.equal(after.events.find((e) => e.id === id).notesMarker, 'Notes and 2 submissions in Court Dates');
  assert.equal((await desk(code, '/judge/events/' + id + '/notes', { notes: 'Second', submissionIds: ['ong-prosecution', 'ong-defence'] })).status, 200);
  assert.equal((await h.get('/api/s/' + code + '/lawyer/a/state')).body.version, after.version);
  assert.equal((await h.post('/api/s/' + code + '/judge/events/' + id + '/notes', { notes: 'X' })).status, 403);
  await desk(code, '/judge/events/' + id + '/notes', { notes: '', submissionIds: [] });
  const gone = (await h.get('/api/s/' + code + '/lawyer/a/state')).body;
  assert.match(gone.notices[0].body, /Notes and submissions removed\.$/);
  assert.ok(!('notesMarker' in gone.events.find((e) => e.id === id)));
});

test('the confirm card lists the filed submissions for the case and keeps a draft', async () => {
  const code = 'note005';
  const j = (await desk(code, '/judge')).body;
  const d2 = j.directions.find((d) => d.id === 'd2');
  assert.deepEqual(d2.availableSubmissions.map((s) => s.title), ['Prosecution’s written submissions', 'Defence mitigation plea']);
  assert.equal(d2.notes, '');
  assert.deepEqual(d2.submissionIds, []);
  const saved = (await desk(code, '/judge/directions/d2/notes', { notes: 'Draft', submissionIds: ['ong-prosecution'] })).body;
  assert.equal(saved.directions.find((d) => d.id === 'd2').notes, 'Draft');
  const noDesk = (await h.get('/api/s/' + code + '/judge')).body.directions.find((d) => d.id === 'd2');
  assert.ok(!('availableSubmissions' in noDesk) && !('notes' in noDesk));
  for (const id of ['civil', 'family']) assert.ok(j.cases.find((c) => c.id === id).submissions.length >= 2);
});
