'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { extract } = require('../server/extract');

function cut(text, field) {
  return field.span ? text.slice(field.span[0], field.span[1]) : null;
}

test('deadline in working days from the order', () => {
  const text = 'The Defendant shall file and serve the Defence within 5 working days of this order.';
  const r = extract(text, '2026-12-04');
  assert.equal(r.type, 'deadline');
  assert.equal(r.fields.event.value, 'Defence due');
  assert.equal(r.fields.party.value, 'Defendant');
  assert.deepEqual(r.fields.period.value, { amount: 5, unit: 'working_days' });
  assert.deepEqual(r.fields.from.value, { kind: 'document_date' });
  assert.equal(cut(text, r.fields.period), '5 working days');
  assert.equal(cut(text, r.fields.party), 'Defendant');
  assert.equal(cut(text, r.fields.event), 'file and serve the Defence');
  assert.equal(cut(text, r.fields.from), 'this order');
});

test('deadline that runs from service', () => {
  const text = 'The Respondent shall file an affidavit in reply within 14 days after service of this order.';
  const r = extract(text, '2026-12-03');
  assert.equal(r.type, 'deadline');
  assert.equal(r.fields.event.value, 'Affidavit in reply due');
  assert.equal(r.fields.party.value, 'Respondent');
  assert.deepEqual(r.fields.period.value, { amount: 14, unit: 'days' });
  assert.equal(r.fields.from.value.kind, 'service');
  assert.equal(cut(text, r.fields.from), 'service of this order');
});

test('hearing fixed in a transcript, with a time', () => {
  const text = 'Court: The pre-trial conference is fixed for 9 December 2026 at 2.30 pm. Parties to attend.';
  const r = extract(text, '2026-12-07');
  assert.equal(r.type, 'hearing');
  assert.equal(r.fields.event.value, 'Pre-trial conference');
  assert.equal(r.fields.date.value, '2026-12-09');
  assert.equal(r.fields.time.value, '14:30');
  assert.equal(cut(text, r.fields.date), '9 December 2026');
  assert.equal(cut(text, r.fields.time), '2.30 pm');
});

test('hearing with no year takes the document year', () => {
  const r = extract('Mention fixed for 16 December at 9.30 am.', '2026-12-07');
  assert.equal(r.fields.date.value, '2026-12-16');
  assert.equal(r.fields.time.value, '09:30');
  assert.equal(r.fields.event.value, 'Mention');
});

test('hearing moved to a new date', () => {
  const text = 'The case conference fixed for 12 January 2027 is refixed to 14 January 2027 at 10 am.';
  const r = extract(text, '2026-12-07');
  assert.equal(r.type, 'refix');
  assert.equal(r.fields.event.value, 'Case conference');
  assert.equal(r.fields.oldDate.value, '2027-01-12');
  assert.equal(r.fields.date.value, '2027-01-14');
  assert.equal(r.fields.time.value, '10:00');
  assert.equal(cut(text, r.fields.oldDate), '12 January 2027');
  assert.equal(cut(text, r.fields.date), '14 January 2027');
  assert.equal(cut(text, r.fields.time), '10 am');
});

test('text with no direction gives unknown', () => {
  assert.equal(extract('Counsel for the Claimant addressed the court on costs.', '2026-12-07').type, 'unknown');
});

test('same text always gives the same fields', () => {
  const text = 'The Defendant shall file and serve the Defence within 5 working days of this order.';
  assert.deepEqual(extract(text, '2026-12-04'), extract(text, '2026-12-04'));
});

const { extractAll } = require('../server/extract');

test('a number written as a word is read', () => {
  const r = extract('The Claimant shall file its reply within seven days of this order.', '2026-12-04');
  assert.deepEqual(r.fields.period.value, { amount: 7, unit: 'days' });
  assert.equal(r.fields.event.value, 'Reply due');
  assert.equal(r.fields.party.value, 'Claimant');
});

test('a step due by a fixed date needs no counting', () => {
  const text = 'The Claimant is to file and serve its list of documents by 18 December 2026.';
  const r = extract(text, '2026-12-07');
  assert.equal(r.type, 'deadline_fixed');
  assert.equal(r.fields.event.value, 'List of documents due');
  assert.equal(r.fields.party.value, 'Claimant');
  assert.equal(r.fields.date.value, '2026-12-18');
  assert.equal(cut(text, r.fields.date), '18 December 2026');
});

test('a hearing that is vacated', () => {
  const text = 'The mention fixed for 16 December 2026 is vacated.';
  const r = extract(text, '2026-12-07');
  assert.equal(r.type, 'vacate');
  assert.equal(r.fields.event.value, 'Mention');
  assert.equal(r.fields.oldDate.value, '2026-12-16');
});

test('each match names the pattern that produced it', () => {
  assert.equal(extract('Mention fixed for 16 December at 9.30 am.', '2026-12-07').pattern, 'A hearing fixed for a date');
  assert.equal(extract('The Defendant shall file the Defence within 5 working days of this order.', '2026-12-04').pattern, 'A step to take within a period');
});

test('a document with several directions gives one result each, with spans into the whole text', () => {
  const text = 'Court: The pre-trial conference is fixed for 9 December 2026 at 2.30 pm. ' +
    'The Defendant shall file the Defence within 14 days of this order. Costs reserved.';
  const all = extractAll(text, '2026-12-07');
  assert.equal(all.length, 2);
  assert.equal(all[0].type, 'hearing');
  assert.equal(all[1].type, 'deadline');
  assert.equal(cut(text, all[0].fields.date), '9 December 2026');
  assert.equal(cut(text, all[1].fields.period), '14 days');
  assert.equal(cut(text, all[1].fields.party), 'Defendant');
});

test('a time such as 2.30 pm does not split a sentence', () => {
  const all = extractAll('The hearing is fixed for 9 December 2026 at 2.30 pm. Parties to attend.', '2026-12-07');
  assert.equal(all.length, 1);
  assert.equal(all[0].fields.time.value, '14:30');
});

test('a hearing reads the time and named courtroom, in either order', () => {
  for (const suffix of ['at 2.30 pm in Court 4C', 'in Court 4C at 2.30 pm']) {
    const text = 'The pre-trial conference is fixed for 9 December 2026 ' + suffix + '.';
    const [hearing] = extractAll(text, '2026-12-07');
    assert.equal(hearing.fields.time.value, '14:30');
    assert.equal(cut(text, hearing.fields.time), '2.30 pm');
    assert.equal(hearing.fields.venue.value, 'Court 4C');
    assert.equal(cut(text, hearing.fields.venue), 'Court 4C');
  }
});

test('a refix reads the destination time and chamber after a dotted meridiem', () => {
  const text = 'The case conference fixed for 12 January 2027 at 9 am in Chambers 3-1 ' +
    'is refixed to 14 January 2027 at 10.00 a.m. in Chambers 2-6.';
  const [hearing] = extractAll(text, '2026-12-07');
  assert.equal(hearing.type, 'refix');
  assert.equal(hearing.fields.time.value, '10:00');
  assert.equal(cut(text, hearing.fields.time), '10.00 a.m.');
  assert.equal(hearing.fields.venue.value, 'Chamber 2-6');
  assert.equal(cut(text, hearing.fields.venue), 'Chambers 2-6');
});

test('an invalid hearing time is left blank', () => {
  const hearing = extract('Mention fixed for 16 December at 2.75 pm in Court 4C.', '2026-12-07');
  assert.equal(hearing.fields.time.value, '');
  assert.equal(hearing.fields.venue.value, 'Court 4C');
});

test('a transcript with talk around the direction yields only the direction', () => {
  const text = 'Court: Are parties ready to take trial dates?\n' +
    'DPP: Not yet, Your Honour. We are finalising our witness list.\n' +
    'Court: Very well. The pre-trial conference is fixed for 9 December 2026 at 2.30 pm. Parties are to attend.';
  const all = extractAll(text, '2026-12-07');
  assert.equal(all.length, 1);
  assert.equal(all[0].type, 'hearing');
  assert.equal(all[0].fields.event.value, 'Pre-trial conference');
  assert.equal(cut(text, all[0].fields.event), 'pre-trial conference');
  assert.equal(cut(text, all[0].fields.date), '9 December 2026');
  assert.equal(cut(text, all[0].fields.time), '2.30 pm');
});

test('a date mentioned in passing is not taken for a direction', () => {
  const text = 'Claimant\'s counsel: Your Honour, I am before another court on the morning of 12 January.\n' +
    'Court: Any objection to a short adjournment?\n' +
    'Defendant\'s counsel: None, Your Honour.\n' +
    'Court: The case conference fixed for 12 January 2027 is refixed to 14 January 2027 at 10 am.';
  const all = extractAll(text, '2026-12-07');
  assert.equal(all.length, 1);
  assert.equal(all[0].type, 'refix');
  assert.equal(all[0].fields.oldDate.value, '2027-01-12');
  assert.equal(all[0].fields.date.value, '2027-01-14');
  assert.equal(cut(text, all[0].fields.date), '14 January 2027');
});

test('a document with no direction gives nothing', () => {
  assert.deepEqual(extractAll('Counsel addressed the court on costs. Judgment reserved.', '2026-12-07'), []);
});
