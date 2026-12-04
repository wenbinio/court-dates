'use strict';
// One test per bug found by the independent code review of 29 Nov 2026.
const test = require('node:test');
const assert = require('node:assert/strict');
const { extract, extractAll } = require('../server/extract');
const { compute } = require('../server/counting');
const { RULES } = require('../server/rules');
const { harness } = require('./helpers');

const h = harness(test);
const get = (...a) => h.get(...a);
const post = (...a) => h.post(...a);

function cut(text, field) {
  return field.span ? text.slice(field.span[0], field.span[1]) : null;
}

// ---------- 1. Old date with a dotted time ----------

test('a refix whose old date has a dotted time is still a refix', () => {
  for (const text of [
    'The case conference fixed for 12 January 2027 at 10.30 am is refixed to 14 January 2027 at 10 am.',
    'The case conference fixed for 12 January 2027 at 10 a.m. is refixed to 14 January 2027 at 10 am.',
  ]) {
    const all = extractAll(text, '2026-12-07');
    assert.equal(all.length, 1, text);
    assert.equal(all[0].type, 'refix');
    assert.equal(all[0].fields.oldDate.value, '2027-01-12');
    assert.equal(all[0].fields.date.value, '2027-01-14');
    assert.equal(all[0].fields.time.value, '10:00');
  }
});

test('a vacated hearing whose date has a dotted time is still a vacate', () => {
  const all = extractAll('The mention fixed for 16 December 2026 at 9.30 am is vacated.', '2026-12-07');
  assert.equal(all.length, 1);
  assert.equal(all[0].type, 'vacate');
  assert.equal(all[0].fields.oldDate.value, '2026-12-16');
});

// ---------- 2. Period size ----------

test('a period longer than two years is refused, on every path', async () => {
  assert.equal(compute({ start: '2026-12-07', amount: 3660, unit: 'weeks', rule: RULES.civil }).ok, false);
  assert.equal(compute({ start: '2026-12-07', amount: 731, unit: 'days', rule: RULES.civil }).ok, false);
  assert.equal(compute({ start: '2026-12-07', amount: 105, unit: 'weeks', rule: RULES.civil }).ok, false);
  assert.equal(compute({ start: '2026-12-07', amount: 104, unit: 'weeks', rule: RULES.civil }).ok, true);
  assert.equal(compute({ start: '9999-12-20', amount: 30, unit: 'days', rule: RULES.civil }).ok, false);
  assert.equal(compute({ start: '1850-01-01', amount: 30, unit: 'days', rule: RULES.civil }).ok, false);
  const calc = await get('/api/s/big0001/count?area=civil&start=2026-12-07&amount=3660&unit=weeks');
  assert.equal(calc.status, 400);
  const typed = await post('/api/s/big0001/judge/directions', { caseId: 'civil', text: 'The Defendant shall file a thing within 3660 weeks of this order.' });
  const d = typed.body.directions.find((x) => x.added);
  assert.equal(d.preview.ok, false);
  assert.equal((await post('/api/s/big0001/judge/directions/d1/field', { key: 'period', value: { amount: 365, unit: 'weeks' } })).status, 400);
});

// ---------- 4. What the period runs from ----------

test('a trigger the patterns do not know is left blank, not guessed', () => {
  for (const text of [
    'The Defendant shall file the Defence within 7 days of the hearing on 20 January 2027.',
    'The Defendant shall file the Defence within 14 days after the close of pleadings.',
  ]) {
    const r = extract(text, '2026-12-07');
    assert.equal(r.type, 'deadline', text);
    assert.equal(r.fields.from.value, '', text);
  }
});

test('service is recognised in its common wordings', () => {
  for (const text of [
    'The Respondent shall file an affidavit within 14 days after service.',
    'The Respondent shall file an affidavit within 14 days after being served with this order.',
    'The Respondent shall file an affidavit within 14 days of service of the application.',
  ]) {
    const r = extract(text, '2026-12-07');
    assert.equal(r.fields.from.value.kind, 'service', text);
  }
});

test('a period that runs from a named date uses that date', async () => {
  const text = 'The Defendant shall file the Defence within 14 days from 1 December 2026.';
  const r = extract(text, '2026-12-07');
  assert.deepEqual(r.fields.from.value, { kind: 'date', date: '2026-12-01' });
  assert.equal(cut(text, r.fields.from), '1 December 2026');
  const typed = await post('/api/s/from001/judge/directions', { caseId: 'civil', text });
  assert.equal(typed.body.directions.find((x) => x.added).preview.due, '2026-12-15');
});

test('a blank "runs from" blocks the count until it is filled in', async () => {
  const code = 'from002';
  const typed = await post('/api/s/' + code + '/judge/directions', { caseId: 'civil', text: 'The Defendant shall file the Defence within 14 days after the close of pleadings.' });
  const d = typed.body.directions.find((x) => x.added);
  assert.equal(d.preview.ok, false);
  assert.equal(d.preview.reason, 'Say what the period runs from.');
  await post('/api/s/' + code + '/judge/directions/' + d.id + '/confirm-all');
  assert.equal((await post('/api/s/' + code + '/judge/directions/' + d.id + '/publish')).status, 400);
  const fixed = await post('/api/s/' + code + '/judge/directions/' + d.id + '/field', { key: 'from', value: { kind: 'date', date: '2026-12-10' } });
  assert.equal(fixed.body.directions.find((x) => x.id === d.id).preview.due, '2026-12-24');
});

// ---------- 5. A date with no year ----------

test('a date with no year that has already passed is taken as next year', () => {
  assert.equal(extract('The hearing is fixed for 12 January at 10 am.', '2026-12-07').fields.date.value, '2027-01-12');
  assert.equal(extract('The Claimant is to file its reply by 15 January.', '2026-12-07').fields.date.value, '2027-01-15');
  const refix = extract('The hearing fixed for 28 December 2026 is refixed to 4 January.', '2026-12-07');
  assert.equal(refix.fields.date.value, '2027-01-04');
  // A date later in the same year stays in that year.
  assert.equal(extract('Mention fixed for 16 December at 9.30 am.', '2026-12-07').fields.date.value, '2026-12-16');
});

test('a date that does not exist is left blank', async () => {
  const r = extract('The hearing is fixed for 31 February 2027.', '2026-12-07');
  assert.equal(r.fields.date.value, '');
  const typed = await post('/api/s/nodate1/judge/directions', { caseId: 'civil', text: 'The mention fixed for 31 February 2027 is refixed to 3 March 2027.' });
  const d = typed.body.directions.find((x) => x.added);
  assert.equal(d.oldDate, '');
  assert.equal(d.fields.find((f) => f.key === 'date').canConfirm, false);
  await post('/api/s/nodate1/judge/directions/' + d.id + '/confirm-all');
  assert.equal((await post('/api/s/nodate1/judge/directions/' + d.id + '/publish')).status, 400);
});

// ---------- 6. Which party, which hearing ----------

test('the party is the one told to act, not one mentioned earlier', () => {
  const text = 'Upon the Claimant\'s application, the Defendant shall file and serve the Defence within 14 days of this order.';
  const r = extract(text, '2026-12-07');
  assert.equal(r.fields.party.value, 'Defendant');
  assert.equal(cut(text, r.fields.party), 'Defendant');
});

test('the hearing is the one named nearest before the date', () => {
  assert.equal(extract('At today\'s mention, the trial is fixed for 3 February 2027.', '2026-12-07').fields.event.value, 'Trial');
  assert.equal(extract('As mentioned, the trial is fixed for 3 February 2027.', '2026-12-07').fields.event.value, 'Trial');
  assert.equal(extract('The pre trial conference is fixed for 3 February 2027.', '2026-12-07').fields.event.value, 'Pre-trial conference');
  assert.equal(extract('The pre-trial conference is fixed for 3 February 2027.', '2026-12-07').fields.event.value, 'Pre-trial conference');
});

// ---------- 7. More than one direction in a sentence ----------

test('a hearing and a deadline in one sentence are both read', () => {
  const text = 'The trial is fixed for 20 January 2027 and the Defendant shall file its bundle within 14 days of this order.';
  const all = extractAll(text, '2026-12-07');
  assert.deepEqual(all.map((x) => x.type).sort(), ['deadline', 'hearing']);
  const semi = extractAll('The hearing is fixed for 20 January 2027; parties are to file submissions by 13 January 2027.', '2026-12-07');
  assert.deepEqual(semi.map((x) => x.type).sort(), ['deadline_fixed', 'hearing']);
});

test('"adjourned to" is not read as a new hearing', () => {
  assert.deepEqual(extractAll('The case conference is adjourned to 20 January 2027.', '2026-12-07'), []);
  assert.deepEqual(extractAll('The case conference is re-fixed to 20 January 2027.', '2026-12-07'), []);
});

// ---------- 8. Limits that could be sidestepped ----------

test('a made-up forwarded address does not sidestep the request limit', async () => {
  const { createServer } = require('../server/index');
  const server = createServer({ rateMax: 5 });
  await new Promise((r) => server.listen(0, r));
  const base = 'http://127.0.0.1:' + server.address().port;
  try {
    const seen = [];
    for (let i = 0; i < 9; i += 1) {
      seen.push((await fetch(base + '/api/s/spoof01/status', { headers: { 'X-Forwarded-For': '10.0.0.' + i } })).status);
    }
    assert.ok(seen.includes(429), seen.join(','));
  } finally {
    createServer({ rateMax: 6000 }).close();
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
  }
});

// ---------- 9. Things that grew without limit ----------

test('published and dismissed directions leave the record, and history is capped', async () => {
  const { createSandbox, addDirection, dismissDirection, changeEvent } = require('../server/store');
  const sb = createSandbox('grow001');
  const before = sb.directions.length;
  for (let i = 0; i < 40; i += 1) {
    addDirection(sb, { caseId: 'civil', text: 'Parties are to write in shortly.' });
    dismissDirection(sb, sb.directions[sb.directions.length - 1].id);
  }
  assert.equal(sb.directions.length, before);
  for (let i = 0; i < 80; i += 1) changeEvent(sb, 'e1', '2027-0' + (1 + (i % 6)) + '-' + String(10 + (i % 15)), '10:00');
  assert.ok(sb.events.find((e) => e.id === 'e1').history.length <= 50);
});

// ---------- 10. A page that has gone ----------

test('a page that says goodbye is no longer counted as not matching', async () => {
  const code = 'bye0001';
  await get('/api/s/' + code + '/lawyer/a/ping?client=old1&have=1&digest=abc');
  let cal = (await get('/api/s/' + code + '/status')).body.calendars.find((c) => c.lawyer === 'a');
  assert.equal(cal.pages.length, 1);
  assert.equal((await post('/api/s/' + code + '/lawyer/a/bye', { client: 'old1' })).status, 200);
  cal = (await get('/api/s/' + code + '/status')).body.calendars.find((c) => c.lawyer === 'a');
  assert.equal(cal.pages.length, 0);
  // A last request from that page, still in flight when it said goodbye, does not bring it back.
  await get('/api/s/' + code + '/lawyer/a/ping?client=old1&have=1&digest=abc');
  cal = (await get('/api/s/' + code + '/status')).body.calendars.find((c) => c.lawyer === 'a');
  assert.equal(cal.pages.length, 0);
});

// ---------- 11. The "who misses it" step ----------

test('an update that a lawyer has not received after 3 seconds counts as missed', async () => {
  const { createSandbox, changeEvent, statusView, touchPage, ack } = require('../server/store');
  const sb = createSandbox('miss001');
  touchPage(sb, 'a', 'pa', { have: 1 });
  touchPage(sb, 'b', 'pb', { have: 1 });
  const { entry } = changeEvent(sb, 'e1', '2027-01-13', '10:00');
  ack(sb, 'a', 'pa', sb.versions.a, 'A', '');
  assert.equal(statusView(sb).progress.missed, false);
  entry.publishedAt -= 4000; // four seconds ago
  assert.equal(statusView(sb).progress.missed, true);
});

// ---------- 12. A pending deadline that could never resolve ----------

test('a criminal deadline that runs from service waits, then counts under s. 50', async () => {
  const code = 'crim003';
  const typed = await post('/api/s/' + code + '/judge/directions', { caseId: 'criminal', text: 'The Accused shall file a notice within 14 days after service of this order.' });
  const d = typed.body.directions.find((x) => x.added);
  assert.equal(d.preview.ok, true);
  assert.equal(d.preview.pending, true);
  await post('/api/s/' + code + '/judge/directions/' + d.id + '/confirm-all');
  assert.equal((await post('/api/s/' + code + '/judge/directions/' + d.id + '/publish')).status, 200);
  let e = (await get('/api/s/' + code + '/lawyer/a/state')).body.events.find((x) => x.awaiting);
  // Served Fri 11 Dec: 14 days ends on Christmas Day, and Saturday counts, so Sat 26 Dec.
  assert.equal((await post('/api/s/' + code + '/judge/events/' + e.id + '/trigger', { date: '2026-12-11' })).status, 200);
  const s = (await get('/api/s/' + code + '/lawyer/a/state')).body;
  e = s.events.find((x) => x.id === e.id);
  assert.equal(e.date, '2026-12-26');
  assert.match(s.notices[0].body, /Sat 26 Dec, 14 days after service on Fri 11 Dec/);
  // A Saturday is not a working day, so the countdown is in plain days (Mon 7 Dec to Sat 26 Dec).
  assert.equal(e.daysLeft, 19);
  assert.equal(s.nextDeadline.daysLeft, 19);
});

test('a criminal deadline in working days is refused up front, even from service', async () => {
  const typed = await post('/api/s/crim004/judge/directions', { caseId: 'criminal', text: 'The Accused shall file a notice within 5 working days after service of this order.' });
  const d = typed.body.directions.find((x) => x.added);
  assert.equal(d.preview.ok, false);
  assert.match(d.preview.reason, /working day/);
});

// ---------- 13. Spreadsheet formulas in downloads ----------

test('a download cell never starts with a formula character', async () => {
  const code = 'csv0001';
  const typed = await post('/api/s/' + code + '/judge/directions', { caseId: 'civil', text: 'Parties are to write in shortly.' });
  const d = typed.body.directions.find((x) => x.added);
  await post('/api/s/' + code + '/judge/directions/' + d.id + '/field', { key: 'event', value: '=HYPERLINK("http://x","click")' });
  await post('/api/s/' + code + '/judge/directions/' + d.id + '/field', { key: 'party', value: '@Claimant' });
  await post('/api/s/' + code + '/judge/directions/' + d.id + '/field', { key: 'period', value: { amount: 3, unit: 'days' } });
  await get('/api/s/' + code + '/lawyer/a/ping?client=pg1');
  await post('/api/s/' + code + '/judge/directions/' + d.id + '/confirm-all');
  assert.equal((await post('/api/s/' + code + '/judge/directions/' + d.id + '/publish')).status, 200);
  await post('/api/s/' + code + '/lawyer/a/ack', { client: 'pg1', version: 2, label: '=cmd|\' /C calc\'!A0' });
  const log = (await get('/api/s/' + code + '/log.csv')).body;
  const audit = (await get('/api/s/' + code + '/audit.csv')).body;
  for (const csv of [log, audit]) {
    for (const cell of csv.split(/\r\n|,/)) assert.ok(!/^"?[=+\-@\t\r]/.test(cell) || /^"?-?\d/.test(cell), 'unsafe cell: ' + cell);
  }
  assert.match(log, /"'=HYPERLINK/);
  assert.match(log, /"'=cmd/);
});

// ---------- 14. Loose input ----------

test('odd input is refused cleanly and never breaks the desk', async () => {
  const code = 'odd0001';
  assert.equal((await post('/api/s/' + code + '/judge/directions/d2/field', { key: 'time', value: ['10:00'] })).status, 400);
  assert.equal((await post('/api/s/' + code + '/judge/events/e2/change', { date: '2026-12-17', time: ['10:00'] })).status, 400);
  assert.equal((await get('/api/s/' + code + '/judge')).status, 200);
  assert.equal((await get('/api/s/' + code + '/lawyer/a/feed.ics')).status, 200);
  assert.equal((await fetch(h.base + '/s/' + code + '/constructor')).status, 404);
  assert.equal((await fetch(h.base + '/s/' + code + '/__proto__')).status, 404);
  assert.equal((await get('/api/s/' + code + '/lawyer/constructor/state')).status, 404);
  assert.equal((await get('/api/s/' + code + '/count?area=constructor&start=2026-12-11&amount=14&unit=days')).status, 400);
  assert.equal((await get('/api/s/' + code + '/count?area=civil&start=2026-12-11&amount=14&unit=constructor')).status, 400);
  const manual = await post('/api/s/' + code + '/judge/directions', { caseId: 'civil', text: 'Parties are to write in shortly.', manualType: 'constructor' });
  assert.equal(manual.status, 200);
  assert.equal(manual.body.directions.find((x) => x.added).type, 'deadline');
  assert.equal((await post('/api/s/' + code + '/judge/directions', { caseId: 'constructor', text: 'x' })).status, 400);
});

// ---------- 15. Same version number, different dates ----------

test('ping and the stream greeting carry the court record\'s fingerprint', async () => {
  const { digestOf } = require('../server/store');
  const code = 'same002';
  const state = (await get('/api/s/' + code + '/lawyer/a/state')).body;
  const ping = (await get('/api/s/' + code + '/lawyer/a/ping')).body;
  assert.equal(ping.digest, digestOf(state.events));
  const hello = await h.listen('/api/s/' + code + '/lawyer/a/stream?client=x1', 'hello', 1).done;
  assert.equal(hello[0].digest, digestOf(state.events));
});

// ---------- Smaller things ----------

test('update numbers keep counting past the log window', () => {
  const { createSandbox, publishTest, statusView } = require('../server/store');
  const sb = createSandbox('count01');
  for (let i = 1; i <= 520; i += 1) publishTest(sb, 't', i, 520);
  assert.equal(statusView(sb).log[0].n, 520);
});

test('taking the time off a hearing reads sensibly', async () => {
  const code = 'notime1';
  await post('/api/s/' + code + '/judge/events/e2/change', { date: '2026-12-16', time: '' });
  const s = (await get('/api/s/' + code + '/lawyer/a/state')).body;
  assert.equal(s.notices[0].body, 'Mention on Wed 16 Dec 2026 no longer has a time. It was 9:30 am.');
  assert.equal(s.events.find((e) => e.id === 'e2').end, null);
});

test('calendars with equal dates match even while version numbers differ', async () => {
  const { createSandbox, publishTest, statusView, touchPage, digestOf, lawyerView } = require('../server/store');
  const sb = createSandbox('flick01');
  touchPage(sb, 'a', 'pa', { have: 1, digest: digestOf(lawyerView(sb, 'a').events) });
  publishTest(sb, 't', 1, 1);
  assert.equal(statusView(sb).calendars.find((c) => c.lawyer === 'a').pages[0].state, 'match');
});

test('the lawyer view carries every loaded holiday and the years covered', async () => {
  const s = (await get('/api/s/hol0001/lawyer/a/state')).body;
  assert.equal(s.holidays.length, 26);
  assert.deepEqual(s.holidayYears, ['2026', '2027']);
});
