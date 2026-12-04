'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { feed } = require('../server/ics');

const view = { lawyer: { name: 'Test' }, events: [] };
const unfold = (s) => s.replace(/\r\n /g, '');
// 2:05 pm on Mon 7 Dec 2026 in Singapore is 6:05 am UTC.
const MON_205PM = Date.UTC(2026, 11, 7, 6, 5);
const DAY = 24 * 3600 * 1000;

test('the feed carries one entry saying when the calendar last collected it', () => {
  const ics = unfold(feed(view, 'abc', MON_205PM, 1));
  assert.equal(ics.match(/UID:check-/g).length, 1);
  assert.match(ics, /UID:check-abc@court-dates\.demo/);
  assert.match(ics, /SUMMARY:Court dates as of Mon 7 Dec\\, 2:05 pm/);
  assert.match(ics, /DTSTART;VALUE=DATE:20261209\r\nDTEND;VALUE=DATE:20261210/);
  assert.match(ics, /BEGIN:VALARM\r\nACTION:DISPLAY\r\nTRIGGER:PT9H/);
});

test('the check entry uses the Singapore date, not the UTC one', () => {
  // 12:30 am on Tue 8 Dec in Singapore is still 7 Dec in UTC.
  const ics = unfold(feed(view, 'abc', Date.UTC(2026, 11, 7, 16, 30), 1));
  assert.match(ics, /as of Tue 8 Dec\\, 12:30 am/);
  assert.match(ics, /DTSTART;VALUE=DATE:20261210/);
});

test('each collection moves the check entry on, under the same UID', () => {
  assert.equal(feed(view, 'abc', MON_205PM, 1), feed(view, 'abc', MON_205PM, 1));
  const next = unfold(feed(view, 'abc', MON_205PM + DAY, 1));
  assert.match(next, /UID:check-abc@court-dates\.demo/);
  assert.match(next, /SUMMARY:Court dates as of Tue 8 Dec\\, 2:05 pm/);
  assert.match(next, /DTSTART;VALUE=DATE:20261210/);
});

test('a hearing carries its full venue, hearing type and judicial officer', () => {
  const { createSandbox, lawyerView } = require('../server/store');
  const ics = unfold(feed(lawyerView(createSandbox('abc'), 'a'), 'abc', MON_205PM, 1));
  const mention = ics.split('BEGIN:VEVENT\r\n').find((entry) => entry.startsWith('UID:e2-'));
  assert.match(mention, /DTSTART:20261216T013000Z\r\nDTEND:20261216T020000Z/);
  assert.match(mention, /^LOCATION:State Courts\\, State Court Towers\\, Court 7B\r$/m);
  assert.match(mention, /^DESCRIPTION:.*Criminal - Mention \(Plead Guilty\)\. Judicial officer: District Judge A\.\r$/m);
});

test('a hearing ending after midnight has its end on the next day', () => {
  const event = { id: 'late', kind: 'hearing', date: '2026-12-09', start: '23:45', end: '00:15' };
  const ics = feed({ ...view, events: [event] }, 'abc', MON_205PM, 1);
  assert.match(ics, /DTSTART:20261209T154500Z\r\nDTEND:20261209T161500Z/);
});
