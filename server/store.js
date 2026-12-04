'use strict';
// The court record and calendar service for one sandbox, held in memory.
// Nothing here touches HTTP; index.js wires these functions to routes.

const { randomBytes } = require('node:crypto');
const { extractAll, PATTERN } = require('./extract');
const { compute, cannotCount, isWorkingDay, nonWorkingReason, MAX_DAYS } = require('./counting');
const { RULES } = require('./rules');
const { HOLIDAYS, COVERED_YEARS, SOURCE: HOLIDAY_SOURCE } = require('./holidays');
const { short, long, isIso, year, addDays, parse } = require('./dates');
const { hearingTypes, hearingType, roomOf, fullVenue, endTime, officerId } = require('./hearings');
const { availability, dateRange, ownsCase, scheduleRows, scheduleDays, scheduleWarnings, busyCounsel, COURT_HOURS } = require('./availability');
const seed = require('./seed');
const live = require('./live');

const { DEMO_TODAY, LAWYERS } = seed;
const DEMO_YEAR = year(DEMO_TODAY);

const UNIT_LABEL = { working_days: 'working days', days: 'days', weeks: 'weeks' };
const MAX_PENDING = 30;
const MAX_EVENTS = 150;   // dates on one demo's court record
const MAX_NOTICES = 200;
const MAX_HISTORY = 50;   // lines of history kept per date
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

// Look a key up in a fixed table without ever reaching inherited names such as "constructor".
function own(table, key) {
  return typeof key === 'string' && Object.hasOwn(table, key) ? table[key] : undefined;
}
const MAX_TEXT = 600;
const PAGE_SILENT_MS = 12000;   // a page that has not checked in for this long is "silent"
const PAGE_FORGET_MS = 5 * 60 * 1000;

class UserError extends Error {}

function clone(x) {
  return JSON.parse(JSON.stringify(x));
}

function periodText(p) {
  const label = UNIT_LABEL[p.unit];
  return p.amount + ' ' + (p.amount === 1 ? label.replace(/s$/, '') : label);
}

function time12(t) {
  if (!t) return '';
  const [h, m] = t.split(':').map(Number);
  const ap = h < 12 ? 'am' : 'pm';
  const hour = h % 12 === 0 ? 12 : h % 12;
  return hour + (m ? ':' + String(m).padStart(2, '0') : '') + ' ' + ap;
}

const HEARING_FIELDS = [['event', 'Hearing'], ['date', 'Date'], ['time', 'Time'], ['venue', 'Venue']];
const FIELDS = {
  deadline: [['event', 'Event'], ['party', 'Party'], ['period', 'Period'], ['from', 'Runs from']],
  deadline_fixed: [['event', 'Event'], ['party', 'Party'], ['date', 'Due date']],
  hearing: HEARING_FIELDS,
  refix: HEARING_FIELDS,
  vacate: [['event', 'Event'], ['oldDate', 'Was']],
};

function fixesHearing(type) {
  return type === 'hearing' || type === 'refix';
}

// Turn an extraction into the ordered fields the judicial officer confirms.
function fieldsFor(extraction) {
  return (own(FIELDS, extraction.type) || []).map(([key, label]) => {
    const src = extraction.fields[key] || { value: '', span: null };
    return { key, label, value: src.value, span: src.span, confirmed: false, edited: false };
  });
}

function docWord(direction) {
  return direction.docTitle === 'Written order' ? 'order' : 'hearing';
}

function fieldDisplay(direction, field) {
  const v = field.value;
  if (field.key === 'period') return v && v.amount ? periodText(v) : '';
  if (field.key === 'from') {
    if (!v) return '';
    if (v.kind === 'service') return v.label + ' (date not yet recorded)';
    if (v.kind === 'date') return short(v.date);
    return 'This ' + docWord(direction) + ', ' + long(direction.docDate);
  }
  if (field.key === 'date' || field.key === 'oldDate') return isIso(v) ? long(v) : '';
  if (field.key === 'time') return v ? time12(v).replace(/^(\d+) /, '$1:00 ').toUpperCase() : '';
  if (field.key === 'event' && v && fixesHearing(direction.extraction.type)) {
    return v === 'Pre-trial conference' ? 'Pre-Trial Conference' : v;
  }
  return v || '';
}

function audit(sb, actor, action, detail, parties) {
  sb.audit.push({ at: Date.now(), actor, action, detail, parties });
  if (sb.audit.length > 400) sb.audit.shift();
}

function makeDirection(sb, base, extraction) {
  const c = caseOf(sb, base.caseId);
  const d = Object.assign({ status: 'pending' }, base, { extraction, fields: fieldsFor(extraction) });
  if (fixesHearing(extraction.type)) {
    d.oldDate = extraction.fields.oldDate?.value;
    const original = extraction.type === 'refix' ? findHearing(sb, c.id, fieldValue(d, 'event'), d.oldDate) : null;
    const venue = getField(d, 'venue');
    venue.value = venue.value ? fullVenue(c.venue, venue.value) : original?.venue || c.venue;
    if (!getField(d, 'time').span && original?.start) getField(d, 'time').value = original.start;
    const attendee = /\b(parties|counsel|the accused)\s+(?:are|is)\s+to attend\b/i.exec(base.text)?.[1];
    if (attendee) d.attending = attendee[0].toUpperCase() + attendee.slice(1).toLowerCase();
  }
  audit(sb, 'System', 'Read a direction',
    c.name + ': ' + (extraction.pattern ? 'matched "' + extraction.pattern + '"' : 'nothing recognised, fields left blank'));
  return d;
}

function createSandbox(code) {
  const sb = {
    code,
    createdAt: Date.now(),
    touchedAt: Date.now(),
    down: false,
    everDown: false,
    logCount: 0,
    versions: { a: 1, b: 1 },
    cases: clone(seed.CASES),
    events: clone(seed.EVENTS).map((e) => Object.assign({ status: 'published', allDay: false }, e)),
    directions: [],
    notices: [],
    log: [],
    audit: [],
    clients: new Map(),
    courtClients: new Set(),
    partyToken: randomBytes(18).toString('hex'),
    deskToken: randomBytes(18).toString('hex'),
    pages: new Map(),
    gone: new Set(),
    speedTest: null,
    nextId: 1,
  };
  sb.live = live.createLive(sb.events);
  for (const d of clone(seed.DIRECTIONS)) {
    const found = extractAll(d.text, d.docDate);
    for (const [i, extraction] of found.entries()) {
      sb.directions.push(makeDirection(sb, Object.assign({}, d, { id: i ? d.id + '-' + (i + 1) : d.id }), extraction));
    }
  }
  return sb;
}

function caseOf(sb, id) {
  return sb.cases.find((c) => c.id === id);
}

function lawyersOn(sb, caseId) {
  return caseId ? Object.keys(caseOf(sb, caseId).lawyers) : Object.keys(LAWYERS);
}

function getField(direction, key) {
  return direction.fields.find((f) => f.key === key);
}

function fieldValue(direction, key) {
  const f = getField(direction, key);
  return f ? f.value : undefined;
}

function startLabelFor(direction) {
  return direction.docTitle === 'Written order' ? 'Order' : 'Hearing';
}

function findHearing(sb, caseId, title, date) {
  const type = hearingType(caseOf(sb, caseId).area, title);
  return sb.events.find((e) => e.caseId === caseId && e.kind === 'hearing' && e.status === 'published' &&
    e.date === date && (e.title.toLowerCase() === String(title).toLowerCase() || (type && e.hearingType === type)));
}

function hearingPreview(sb, direction, c, date, original) {
  const title = fieldValue(direction, 'event');
  const start = fieldValue(direction, 'time');
  const venue = fieldValue(direction, 'venue');
  const courtList = [...seed.COURT_LIST, ...sb.events.filter((e) => e !== original && e.kind === 'hearing' && e.status === 'published')];
  const roomSchedule = courtList.filter((e) => e.date === date && e.venue?.toLowerCase() === venue.toLowerCase() && e.start)
    .map((e) => ({ start: e.start, hearingType: e.hearingType }))
    .sort((a, b) => a.start.localeCompare(b.start));
  const judicialOfficer = original?.judicialOfficer || c.judicialOfficer;
  const end = endTime(start, original?.start, original?.end);
  const clashes = live.hearingClashes(sb, c, date, start, venue, original);
  const to = end && end < start ? addDays(date, 1) : date;
  const rows = start && dateRange(date, to) ? scheduleRows(sb, c, venue, judicialOfficer, original, date, to) : [];
  const busy = scheduleWarnings(rows, date, start, end);
  const busyNames = busyCounsel(rows, date, start, end).map((id) => seed.COUNSEL[id].name);
  return {
    hearingType: original?.hearingType || (title && (hearingType(c.area, title) || 'Hearing')),
    venue,
    venueShort: roomOf(venue),
    judicialOfficer,
    start,
    end,
    roomSchedule,
    clashes,
    warnings: [...new Set([...clashes.map((clash) => clash.message), ...busy])],
    busyCounsel: [...new Set([...clashes.map((clash) => clash.lawyer), ...busyNames])],
    attending: direction.attending || original?.attending,
  };
}

// What publishing this direction would put on the record.
function preview(sb, direction) {
  const type = direction.extraction.type;
  const c = caseOf(sb, direction.caseId);
  if (type === 'deadline') {
    const period = fieldValue(direction, 'period');
    const from = fieldValue(direction, 'from');
    if (!period || !period.amount) return { ok: false, reason: 'No period.' };
    if (!from || !from.kind) return { ok: false, reason: 'Say what the period runs from.' };
    // Checked before the service branch, so a deadline that could never be counted is not left pending.
    const refused = cannotCount(RULES[c.area], period.unit);
    if (refused) return { ok: false, reason: refused };
    if (from && from.kind === 'service') {
      return { ok: true, pending: true, text: 'It runs from service, so the date is set when service is recorded.' };
    }
    const start = from && from.kind === 'date' ? from.date : direction.docDate;
    const result = compute({ start, amount: period.amount, unit: period.unit, rule: RULES[c.area] });
    if (!result.ok) return result;
    const startLabel = from && from.kind === 'date' ? 'Start' : startLabelFor(direction);
    return Object.assign({ pending: false, dueLong: long(result.due), startLabel }, result);
  }
  if (fixesHearing(type) || type === 'deadline_fixed') {
    const date = fieldValue(direction, 'date');
    if (!isIso(date)) return { ok: false, reason: 'No date.' };
    const out = { ok: true, pending: false, due: date, dueLong: long(date), fixed: true };
    const why = nonWorkingReason(date);
    if (why) out.note = 'This date is not a working day (' + why + ').';
    if (fixesHearing(type)) {
      const title = fieldValue(direction, 'event');
      let original;
      if (type === 'refix') {
        if (!isIso(direction.oldDate)) return { ok: false, reason: 'Enter the original hearing date.' };
        original = findHearing(sb, direction.caseId, title, direction.oldDate);
        if (title && !original) {
          return { ok: false, reason: 'No ' + String(title).toLowerCase() + ' is on the record for ' + short(direction.oldDate) + '.' };
        }
      }
      out.hearing = hearingPreview(sb, direction, c, date, original);
      if (!title || !out.hearing.start) {
        out.ok = false;
        out.reason = title ? 'Enter a hearing time.' : 'Enter a hearing type.';
      }
    }
    return out;
  }
  if (type === 'vacate') {
    const oldDate = fieldValue(direction, 'oldDate');
    const title = fieldValue(direction, 'event');
    if (!isIso(oldDate)) return { ok: false, reason: 'No date.' };
    if (!title) return { ok: false, reason: 'No event.' };
    if (!findHearing(sb, direction.caseId, title, oldDate)) {
      return { ok: false, reason: 'No ' + String(title).toLowerCase() + ' is on the record for ' + short(oldDate) + '.' };
    }
    return { ok: true, pending: false, vacate: true, due: oldDate, dueLong: long(oldDate) };
  }
  return { ok: false, reason: 'No direction was recognised in this text.' };
}

function directionView(sb, d, includePrivate) {
  const c = caseOf(sb, d.caseId);
  const fields = d.fields.map((f) => Object.assign({}, f, { display: fieldDisplay(d, f), canConfirm: canConfirm(d, f) }));
  return {
    id: d.id, status: d.status, caseId: d.caseId, caseName: c.name, caseNumber: c.number, area: c.area,
    areaLabel: c.areaLabel, docTitle: d.docTitle, docDate: d.docDate, docDateShort: short(d.docDate),
    text: d.text, type: d.extraction.type, pattern: d.extraction.pattern, added: !!d.added, oldDate: d.oldDate,
    fields, spans: [...fields.filter((f) => f.span).map((f) => f.span), ...originalDateSpans(d)],
    ...(fixesHearing(d.extraction.type) ? {
      hearingTypes: hearingTypes(c.area), parties: c.parties, chargeNumber: c.chargeNumber, offence: c.offence,
    } : {}),
    ...(includePrivate ? { ...directionNotes(sb, d), availableSubmissions: c.submissions } : {}),
    preview: preview(sb, d),
    allConfirmed: d.fields.length > 0 && d.fields.every((f) => f.confirmed),
  };
}

function originalDateSpans(d) {
  const span = d.extraction.fields.oldDate?.span;
  return d.extraction.type === 'refix' && span && d.oldDate === d.extraction.fields.oldDate.value ? [span] : [];
}

// Working days after `from` up to and including `to`.
function workingDaysBetween(from, to) {
  let n = 0;
  for (let day = addDays(from, 1); day <= to; day = addDays(day, 1)) {
    if (isWorkingDay(day)) n += 1;
    if (n > 400) break;
  }
  return n;
}

function eventView(sb, e, includeNotes = false) {
  const c = caseOf(sb, e.caseId);
  const { partyDetails, ...record } = e;
  const out = Object.assign(record, {
    caseName: c.name, caseNumber: c.number, area: c.area, areaLabel: c.areaLabel,
    dateShort: e.date ? short(e.date) : null, dateLong: e.date ? long(e.date) : null,
  });
  const marker = notesMarker(partyDetails);
  if (marker) {
    out.notesMarker = marker;
    if (includeNotes) Object.assign(out, noteView(c, partyDetails));
  }
  if (e.kind === 'hearing') {
    Object.assign(out, { court: c.court, venueShort: roomOf(e.venue), parties: c.parties,
      chargeNumber: c.chargeNumber, offence: c.offence, officerId: officerId(e.judicialOfficer) });
  }
  if (e.date && e.date >= DEMO_TODAY && e.status === 'published') {
    out.workingDaysLeft = workingDaysBetween(DEMO_TODAY, e.date);
    // A date that is not a working day (a criminal deadline can fall on a
    // Saturday) is counted down in plain days, so it never reads "next working day".
    if (!isWorkingDay(e.date)) out.daysLeft = (parse(e.date) - parse(DEMO_TODAY)) / 86400000;
  }
  return out;
}

function officerCalendar(sb, who, id, from, to) {
  if (!dateRange(from, to)) throw new UserError('Choose a range of up to 62 days.');
  return availability(sb, who, id, from, to, (event) => eventView(sb, event));
}

function schedulingView(sb, id, from, to) {
  const d = requireDirection(sb, id);
  if (!fixesHearing(d.extraction.type)) throw new UserError('Choose a hearing direction.');
  if (!dateRange(from, to)) throw new UserError('Choose a range of up to 62 days.');
  const c = caseOf(sb, d.caseId);
  const original = d.extraction.type === 'refix' ? findHearing(sb, c.id, fieldValue(d, 'event'), d.oldDate) : null;
  const date = fieldValue(d, 'date') || null;
  const start = fieldValue(d, 'time') || null;
  const end = endTime(start, original?.start, original?.end);
  const venue = fieldValue(d, 'venue');
  const judicialOfficer = original?.judicialOfficer || c.judicialOfficer;
  const rows = scheduleRows(sb, c, venue, judicialOfficer, original, from, to);
  return { current: { date, start, end, venue, judicialOfficer }, courtHours: COURT_HOURS,
    days: scheduleDays(rows, from, to), rows,
    warnings: date ? hearingPreview(sb, d, c, date, original).warnings : [] };
}

function chooseHearingSlot(sb, id, date, time) {
  const d = requireDirection(sb, id);
  if (!fixesHearing(d.extraction.type)) throw new UserError('Choose a hearing direction.');
  if (typeof date !== 'string' || !dateRange(date, date)) throw new UserError('Enter a date.');
  if (typeof time !== 'string' || !TIME_RE.test(time)) throw new UserError('Enter a time.');
  for (const [key, value] of [['date', date], ['time', time]]) {
    Object.assign(getField(d, key), { value, edited: true, confirmed: false, span: null });
  }
  audit(sb, 'Judicial officer', 'Proposed a hearing slot', caseOf(sb, d.caseId).name + ': ' + short(date) + ', ' + time12(time));
}

function judgeView(sb, includePrivate = true) {
  return {
    demoToday: DEMO_TODAY, demoTodayLong: long(DEMO_TODAY),
    cases: sb.cases.map(({ submissions, ...c }) => includePrivate ? { ...c, submissions } : c),
    directions: sb.directions.filter((d) => d.status === 'pending').map((d) => directionView(sb, d, includePrivate)),
    events: sb.events.map((e) => eventView(sb, e, includePrivate)),
    audit: sb.audit.slice(-150).reverse().map(({ parties, ...entry }) => includePrivate && parties ? { ...entry, parties } : entry),
    down: sb.down,
  };
}

// Every loaded holiday, so the month view marks them in any month it shows.
const ALL_HOLIDAYS = Object.keys(HOLIDAYS).sort().map((d) => ({ date: d, name: HOLIDAYS[d] }));

function lawyerEvents(sb, who) {
  const ids = new Set(sb.cases.filter((c) => ownsCase(c, who)).map((c) => c.id));
  return sb.events.filter((e) => ids.has(e.caseId));
}

// A short fingerprint of the dates a lawyer should be showing. The lawyer's
// page computes the same thing from what it displays; if the two match, the
// calendar agrees with the court record.
function digestOf(events) {
  const text = events.map((e) => JSON.stringify([e.id, e.date || 'pending', e.start || '', e.status || 'published',
    e.end || '', e.venue || '', e.hearingType || '', e.judicialOfficer || ''])).sort().join('|');
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return ('0000000' + h.toString(16)).slice(-8);
}

function lawyerView(sb, who) {
  const mine = sb.cases.filter((c) => c.lawyers[who]);
  const events = lawyerEvents(sb, who).map((e) => Object.assign(eventView(sb, e), { role: caseOf(sb, e.caseId).lawyers[who] }));
  const next = events.filter((e) => e.kind === 'deadline' && e.date && e.date >= DEMO_TODAY && e.status === 'published')
    .sort((x, y) => x.date.localeCompare(y.date))[0];
  return {
    demoToday: DEMO_TODAY, demoTodayLong: long(DEMO_TODAY),
    lawyer: LAWYERS[who],
    version: sb.versions[who],
    cases: mine.map((c) => ({ id: c.id, area: c.area, areaLabel: c.areaLabel, name: c.name, number: c.number, role: c.lawyers[who] })),
    events,
    nextDeadline: next ? { id: next.id, title: next.title, dateShort: short(next.date, DEMO_YEAR), workingDaysLeft: next.workingDaysLeft, daysLeft: next.daysLeft } : null,
    holidays: ALL_HOLIDAYS,
    holidayYears: COVERED_YEARS,
    notices: sb.notices.filter((n) => n.lawyers.includes(who))
      .map((n) => ({ id: n.id, heading: n.heading, body: n.body, eventId: n.eventId, read: n.readBy.includes(who) }))
      .reverse(),
  };
}

function courtAppView(sb, who) {
  const cases = sb.cases.filter((c) => ownsCase(c, who)).map((c) => ({
    id: c.id, name: c.name, number: c.number, judicialOfficer: c.judicialOfficer, officerId: officerId(c.judicialOfficer),
  }));
  const notices = sb.notices.filter((n) => n.lawyers.includes(who))
    .map((n) => ({ id: 'date-' + n.id, eventId: n.eventId, heading: n.heading, body: n.body }));
  const estimates = sb.live.alerts.filter((n) => n.who === who).map((n) => ({
    id: n.id, eventId: n.eventId, heading: n.caseName,
    body: 'Est. ' + time12(n.estimate).toUpperCase() + ' · was ' + time12(n.previous).toUpperCase(),
  }));
  const matters = live.appItems(sb, who);
  const queued = matters.filter((item) => item.estimate && item.status !== 'done');
  return {
    demoToday: DEMO_TODAY, demoTodayLong: long(DEMO_TODAY), cases, live: matters,
    suggestedFirst: new Set(queued.map((item) => item.room)).size > 1
      ? { room: queued[0].room, eventId: queued[0].eventId, estimate: queued[0].estimate } : null,
    events: lawyerEvents(sb, who).map((e) => eventView(sb, e, true)), notices: [...notices, ...estimates],
  };
}

// Record a change to the court record and hand it to the calendar service.
// caseId null means every lawyer (used by the speed test).
function publish(sb, caseId, summary, extra) {
  if (caseId) live.syncRoomLists(sb);
  const lawyers = lawyersOn(sb, caseId);
  const versions = {};
  for (const who of lawyers) {
    sb.versions[who] += 1;
    versions[who] = sb.versions[who];
  }
  sb.logCount += 1;
  const entry = Object.assign({
    n: sb.logCount, summary, caseId, publishedAt: Date.now(), heldByOutage: sb.down,
    versions, deliveries: [],
  }, extra);
  sb.log.push(entry);
  if (sb.log.length > 500) sb.log.shift();
  return { entry, lawyers };
}

function addNotice(sb, caseId, heading, body, eventId) {
  const lawyers = lawyersOn(sb, caseId);
  if (caseOf(sb, caseId)?.selfRepresented) lawyers.push('party');
  sb.notices.push({ id: 'n' + (sb.nextId++), lawyers, heading, body, eventId, readBy: [] });
  if (sb.notices.length > MAX_NOTICES) sb.notices.shift();
}

function historyLine(text) {
  return { on: DEMO_TODAY, text };
}

// Add to a date's history, keeping the first line (how it began) and the most recent ones.
function addHistory(event, text) {
  event.history.push(historyLine(text));
  if (event.history.length > MAX_HISTORY) event.history.splice(1, event.history.length - MAX_HISTORY);
}

function removeDirection(sb, d) {
  const i = sb.directions.indexOf(d);
  if (i >= 0) sb.directions.splice(i, 1);
}

function requireDirection(sb, id) {
  const d = sb.directions.find((x) => x.id === id && x.status === 'pending');
  if (!d) throw new UserError('That direction is no longer waiting.');
  return d;
}

function confirmField(sb, id, key, confirmed = true) {
  const d = requireDirection(sb, id);
  const f = getField(d, key);
  if (!f) throw new UserError('No such field.');
  if (confirmed && !canConfirm(d, f)) throw new UserError('Fill this in before confirming.');
  if (f.confirmed === confirmed) return;
  f.confirmed = confirmed;
  audit(sb, 'Judicial officer', confirmed ? 'Confirmed a field' : 'Cleared a confirmation',
    caseOf(sb, d.caseId).name + ': ' + f.label + ' "' + fieldDisplay(d, f) + '"');
}

function canConfirm(d, f) {
  if (f.key === 'time') return TIME_RE.test(f.value);
  if (f.key === 'date' && d.extraction.type === 'refix') return isIso(d.oldDate) && isIso(f.value);
  if (f.key === 'date' || f.key === 'oldDate') return isIso(f.value);
  if (f.key === 'period') return !!(f.value && f.value.amount);
  if (f.key === 'from') return !!(f.value && f.value.kind);
  return typeof f.value === 'string' && f.value !== '';
}

function confirmAll(sb, id) {
  const d = requireDirection(sb, id);
  for (const f of d.fields) {
    if (!f.confirmed && canConfirm(d, f)) confirmField(sb, id, f.key);
  }
}

function editField(sb, id, key, value) {
  const d = requireDirection(sb, id);
  const f = getField(d, key);
  if (!f) throw new UserError('No such field.');
  const before = fieldDisplay(d, f) || 'blank';
  if (key === 'event' || key === 'party') {
    if (typeof value !== 'string' || !value.trim() || value.length > 80) throw new UserError('Enter a short name.');
    f.value = value.trim();
  } else if (key === 'period') {
    const amount = Number(value && value.amount);
    const unit = value && value.unit;
    if (!Number.isInteger(amount) || amount < 1 || !own(UNIT_LABEL, unit)) throw new UserError('Enter a period.');
    if ((unit === 'weeks' ? amount * 7 : amount) > MAX_DAYS) throw new UserError('Enter a period of 2 years or less.');
    f.value = { amount, unit };
  } else if (key === 'from') {
    if (value && value.kind === 'service') f.value = { kind: 'service', label: 'Service of this order' };
    else if (value && value.kind === 'date') {
      if (typeof value.date !== 'string' || !isIso(value.date)) throw new UserError('Enter the date it runs from.');
      f.value = { kind: 'date', date: value.date };
    } else f.value = { kind: 'document_date' };
  } else if (key === 'date' || key === 'oldDate') {
    if (key === 'date' && d.extraction.type === 'refix' && value && typeof value === 'object') {
      if (typeof value.oldDate !== 'string' || !isIso(value.oldDate) || typeof value.date !== 'string' || !isIso(value.date)) {
        throw new UserError('Enter both hearing dates.');
      }
      d.oldDate = value.oldDate;
      value = value.date;
    }
    if (typeof value !== 'string' || !isIso(value)) throw new UserError('Enter a date.');
    f.value = value;
  } else if (key === 'time') {
    if (typeof value !== 'string' || !TIME_RE.test(value)) throw new UserError('Enter a time.');
    f.value = value;
  } else if (key === 'venue') {
    if (typeof value !== 'string' || !/[\p{L}\p{N}]/u.test(value) || value.length > 120) throw new UserError('Enter a venue.');
    f.value = fullVenue(caseOf(sb, d.caseId).venue, value.trim());
  }
  f.edited = true;
  f.confirmed = canConfirm(d, f);
  f.span = null;
  audit(sb, 'Judicial officer', 'Edited a field', caseOf(sb, d.caseId).name + ': ' + f.label + ' from "' + before + '" to "' + fieldDisplay(d, f) + '"');
}

// A direction typed or pasted in on the judge's desk.
function addDirection(sb, input) {
  const c = caseOf(sb, input && input.caseId);
  if (!c) throw new UserError('Choose a case.');
  const text = String((input && input.text) || '').replace(/\r\n?/g, '\n').trim();
  if (!text) throw new UserError('Enter the words of the direction.');
  if (text.length > MAX_TEXT) throw new UserError('Keep it under ' + MAX_TEXT + ' characters.');
  const docTitle = input.docTitle === 'Hearing transcript' ? 'Hearing transcript' : 'Written order';
  const docDate = isIso(input.docDate) ? input.docDate : DEMO_TODAY;
  let found = extractAll(text, docDate);
  if (!found.length) {
    const type = own(FIELDS, input.manualType) ? input.manualType : 'deadline';
    const fields = type === 'deadline' ? { from: { value: { kind: 'document_date' }, span: null } } : {};
    found = [{ type, pattern: null, fields }];
  }
  if (sb.directions.filter((d) => d.status === 'pending').length + found.length > MAX_PENDING) {
    throw new UserError('Too many directions are waiting. Publish or dismiss some first.');
  }
  for (const extraction of found) {
    const base = { id: 'd' + (sb.nextId++) + 'x', caseId: c.id, docTitle, docDate, text, added: true };
    sb.directions.push(makeDirection(sb, base, extraction));
  }
  return found.length;
}

function dismissDirection(sb, id) {
  const d = requireDirection(sb, id);
  d.status = 'dismissed';
  removeDirection(sb, d);
  audit(sb, 'Judicial officer', 'Dismissed a direction', caseOf(sb, d.caseId).name + ': not published');
}

function sourceOf(d) {
  return {
    docTitle: d.docTitle, docDate: d.docDate, docDateShort: short(d.docDate), text: d.text,
    spans: [...d.fields.filter((f) => f.span).map((f) => f.span), ...originalDateSpans(d)],
  };
}

const EMPTY_NOTES = { notes: '', submissionIds: [] };

function validatedNotes(c, input) {
  const notes = input.notes === undefined ? '' : input.notes;
  const ids = input.submissionIds === undefined ? [] : input.submissionIds;
  if (typeof notes !== 'string' || [...notes].length > 1000 || /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/.test(notes)) {
    throw new UserError('Enter up to 1,000 characters of plain text.');
  }
  if (!Array.isArray(ids) || ids.some((id) => !c.submissions.some((doc) => doc.id === id))) {
    throw new UserError('Choose submissions filed in this case.');
  }
  const clean = notes.replace(/\r\n?/g, '\n');
  return { notes: clean.trim() ? clean : '', submissionIds: c.submissions.filter((doc) => ids.includes(doc.id)).map((doc) => doc.id) };
}

function noteView(c, details) {
  return { notes: details.notes, submissions: c.submissions.filter((doc) => details.submissionIds.includes(doc.id)) };
}

function notesMarker(details) {
  if (!details) return '';
  const count = details.submissionIds.length;
  const submissions = count ? count + (count === 1 ? ' submission' : ' submissions') : '';
  const text = [details.notes && 'Notes', submissions].filter(Boolean).join(' and ');
  return text ? text + ' in Court Dates' : '';
}

function directionNotes(sb, d) {
  if (d.partyDetails) return d.partyDetails;
  const type = d.extraction.type;
  const oldDate = type === 'refix' ? d.oldDate : type === 'vacate' ? fieldValue(d, 'oldDate') : null;
  return (oldDate && findHearing(sb, d.caseId, fieldValue(d, 'event'), oldDate)?.partyDetails) || EMPTY_NOTES;
}

function saveDirectionNotes(sb, id, input) {
  const d = requireDirection(sb, id);
  d.partyDetails = validatedNotes(caseOf(sb, d.caseId), input);
}

function applyEventNotes(sb, event, details, action) {
  const previous = event.partyDetails || EMPTY_NOTES;
  if (previous.notes === details.notes && previous.submissionIds.join('|') === details.submissionIds.join('|')) return false;
  if (notesMarker(details)) event.partyDetails = details;
  else delete event.partyDetails;
  if (event.kind === 'hearing') event.lastUpdated = new Date().toISOString();
  const c = caseOf(sb, event.caseId);
  addHistory(event, action + '.');
  audit(sb, 'Judicial officer', action, c.name + ': ' + event.title, { eventId: event.id, ...noteView(c, details) });
  return true;
}

function editEventNotes(sb, id, input) {
  const event = sb.events.find((e) => e.id === id);
  if (!event) throw new UserError('No such date on record.');
  const details = validatedNotes(caseOf(sb, event.caseId), input);
  if (!applyEventNotes(sb, event, details, 'Party notes and submissions updated')) return null;
  const marker = notesMarker(details);
  addNotice(sb, event.caseId, 'Court date details updated.', event.title + '. ' +
    (marker ? marker + '.' : 'Notes and submissions removed.'), event.id);
  return publish(sb, event.caseId, event.title + ' · Notes and submissions updated');
}

function publishDirection(sb, id, input) {
  const d = requireDirection(sb, id);
  if (!d.fields.length || !d.fields.every((f) => f.confirmed)) throw new UserError('Confirm every field first.');
  const p = preview(sb, d);
  if (!p.ok) throw new UserError(p.reason);
  const type = d.extraction.type;
  const title = fieldValue(d, 'event');
  const details = input ? validatedNotes(caseOf(sb, d.caseId), input) : directionNotes(sb, d);
  if (type !== 'refix' && type !== 'vacate' && sb.events.length >= MAX_EVENTS) {
    throw new UserError('This demo\'s court record is full. Reset the demo to carry on.');
  }
  let summary;
  let event;

  if (type === 'deadline' || type === 'deadline_fixed') {
    event = {
      id: 'e' + (sb.nextId++) + 'x', caseId: d.caseId, kind: 'deadline', title, allDay: true,
      responsible: fieldValue(d, 'party'), source: sourceOf(d), status: 'published', history: [],
    };
    if (p.pending) {
      const period = fieldValue(d, 'period');
      const from = fieldValue(d, 'from');
      event.date = null;
      event.awaiting = { kind: 'service', label: from.label, amount: period.amount, unit: period.unit, periodText: periodText(period) };
      event.history.push(historyLine('Confirmed by the judicial officer. Date pending service.'));
      addNotice(sb, d.caseId, 'New court deadline.', title + ' ' + periodText(period) + ' after service. Date pending.', event.id);
      summary = title + ' (date pending service)';
    } else {
      event.date = p.due;
      if (type === 'deadline') {
        const period = fieldValue(d, 'period');
        event.counting = { steps: p.steps, basis: p.basis, citation: p.citation, sourceUrl: p.sourceUrl, warnings: p.warnings, periodText: periodText(period), startLabel: p.startLabel };
      }
      event.history.push(historyLine('Confirmed by the judicial officer and published.'));
      addNotice(sb, d.caseId, 'New court date.', title + ' ' + short(p.due, DEMO_YEAR) + '.', event.id);
      summary = title + ' ' + short(p.due, DEMO_YEAR);
    }
    sb.events.push(event);
  } else if (type === 'hearing') {
    const { start, end, hearingType, venue, judicialOfficer, attending } = p.hearing;
    event = {
      id: 'e' + (sb.nextId++) + 'x', caseId: d.caseId, kind: 'hearing', title, date: p.due,
      start, end, hearingType, venue, judicialOfficer, attending, lastUpdated: new Date().toISOString(),
      allDay: false, source: sourceOf(d), status: 'published',
      history: [historyLine('Confirmed by the judicial officer and published.')],
    };
    sb.events.push(event);
    addNotice(sb, d.caseId, 'New court date.', title + ' ' + short(p.due, DEMO_YEAR) + (start ? ', ' + time12(start) : '') + '.', event.id);
    summary = title + ' ' + short(p.due, DEMO_YEAR);
  } else if (type === 'refix') {
    event = findHearing(sb, d.caseId, title, d.oldDate);
    summary = moveEvent(sb, event, p.due, p.hearing.start, sourceOf(d), p.hearing.venue);
  } else if (type === 'vacate') {
    event = findHearing(sb, d.caseId, title, fieldValue(d, 'oldDate'));
    summary = vacateEvent(sb, event, sourceOf(d));
  } else {
    throw new UserError('No direction was recognised in this text.');
  }

  applyEventNotes(sb, event, details, 'Party notes and submissions published');
  d.status = 'published';
  removeDirection(sb, d);
  audit(sb, 'Judicial officer', 'Published', caseOf(sb, d.caseId).name + ': ' + summary);
  // A busy counsel never blocks a fixing. The audit line names them and nothing about what they are doing.
  const busy = fixesHearing(type) && p.hearing.busyCounsel;
  if (busy && busy.length) {
    audit(sb, 'Judicial officer', 'Fixed while ' + busy.join(' and ') + ' busy',
      caseOf(sb, d.caseId).name + ': ' + title + ' ' + short(p.due, DEMO_YEAR) + ', ' + time12(p.hearing.start));
  }
  return publish(sb, d.caseId, summary);
}

// Change the date of something already published. Returns the log summary.
function moveEvent(sb, event, date, start, source, venue = event.venue) {
  const oldDate = event.date;
  const oldStart = event.start;
  const sameTime = (oldStart || null) === (start || null);
  const newVenue = venue !== event.venue;
  if (oldDate === date && sameTime && !newVenue) throw new UserError('That is already the date on record.');
  const sameYear = year(oldDate) === year(date);
  let body;
  if (oldDate !== date) {
    body = event.title + ' moved to ' + short(date) + ' from ' + short(oldDate, sameYear ? year(date) : null) + '.';
  } else if (sameTime && newVenue) {
    body = event.title + ' on ' + short(date) + ' moved to ' + roomOf(venue) + '.';
  } else if (!start) {
    body = event.title + ' on ' + short(date) + ' no longer has a time. It was ' + time12(oldStart) + '.';
  } else if (!oldStart) {
    body = event.title + ' on ' + short(date) + ' is now at ' + time12(start) + '.';
  } else {
    body = event.title + ' on ' + short(date) + ' moved to ' + time12(start) + ' from ' + time12(oldStart) + '.';
  }
  if (event.kind === 'hearing') {
    event.end = endTime(start, oldStart, event.end);
    event.venue = venue;
    event.lastUpdated = new Date().toISOString();
    if (newVenue && (oldDate !== date || !sameTime)) body += ' Venue: ' + roomOf(venue) + '.';
  }
  event.movedFrom = { date: oldDate, start: oldStart || null };
  event.date = date;
  event.start = start || null;
  event.allDay = !event.start;
  if (source) event.source = source;
  if (event.counting) delete event.counting;
  addHistory(event, body);
  addNotice(sb, event.caseId, 'Court date changed.', body, event.id);
  return body.replace(/\.$/, '');
}

// Take a hearing out of the list. It stays on the record, marked vacated.
function vacateEvent(sb, event, source) {
  const body = event.title + ' on ' + short(event.date) + ' is vacated.';
  event.status = 'vacated';
  if (event.kind === 'hearing') event.lastUpdated = new Date().toISOString();
  if (source) event.source = source;
  addHistory(event, body);
  addNotice(sb, event.caseId, 'Court date vacated.', body, event.id);
  return body.replace(/\.$/, '');
}

function changeEvent(sb, eventId, date, start) {
  const event = sb.events.find((e) => e.id === eventId);
  if (!event || !event.date || event.status !== 'published') throw new UserError('No such date on record.');
  if (typeof date !== 'string' || !isIso(date)) throw new UserError('Enter a date.');
  if (start !== undefined && start !== null && start !== '' && (typeof start !== 'string' || !TIME_RE.test(start))) throw new UserError('Enter a time.');
  const summary = moveEvent(sb, event, date, event.kind === 'hearing' ? (start || null) : null, null);
  audit(sb, 'Judicial officer', 'Changed a date', caseOf(sb, event.caseId).name + ': ' + summary);
  return publish(sb, event.caseId, summary);
}

function vacate(sb, eventId) {
  const event = sb.events.find((e) => e.id === eventId);
  if (!event || !event.date || event.status !== 'published') throw new UserError('No such date on record.');
  const summary = vacateEvent(sb, event, null);
  audit(sb, 'Judicial officer', 'Vacated a date', caseOf(sb, event.caseId).name + ': ' + summary);
  return publish(sb, event.caseId, summary);
}

// Record the event a pending deadline was waiting for, which fixes its date.
function recordTrigger(sb, eventId, date) {
  const event = sb.events.find((e) => e.id === eventId);
  if (!event || !event.awaiting) throw new UserError('Nothing is waiting on that.');
  if (typeof date !== 'string' || !isIso(date)) throw new UserError('Enter the date of service.');
  const c = caseOf(sb, event.caseId);
  const result = compute({ start: date, amount: event.awaiting.amount, unit: event.awaiting.unit, rule: RULES[c.area] });
  if (!result.ok) throw new UserError(result.reason);
  event.date = result.due;
  event.counting = {
    steps: result.steps, basis: result.basis, citation: result.citation, sourceUrl: result.sourceUrl,
    warnings: result.warnings, periodText: event.awaiting.periodText, startLabel: 'Served',
  };
  const body = event.title + ' ' + short(result.due, DEMO_YEAR) + ', ' + event.awaiting.periodText +
    ' after service on ' + short(date, DEMO_YEAR) + '.';
  delete event.awaiting;
  addHistory(event, 'Service on ' + short(date) + ' recorded. ' + body);
  addNotice(sb, event.caseId, 'Court date set.', body, event.id);
  audit(sb, 'Registry', 'Recorded service', c.name + ': ' + body);
  return publish(sb, event.caseId, body.replace(/\.$/, ''));
}

function setOutage(sb, down) {
  if (sb.down === !!down) return;
  sb.down = !!down;
  if (sb.down) sb.everDown = true;
  audit(sb, 'Demo', sb.down ? 'Calendar service taken down' : 'Calendar service restored', '');
}

function markRead(sb, who) {
  for (const n of sb.notices) {
    if (n.lawyers.includes(who) && !n.readBy.includes(who)) n.readBy.push(who);
  }
}

// Note that a lawyer page exists. firstSeen decides which updates it can be
// timed against: only ones published while the page was already open.
// `report` is what the page says it is showing; it is ignored while the
// calendar service is down, because a service that is down hears nothing.
function touchPage(sb, who, clientId, report) {
  if (!clientId || sb.gone.has(clientId)) return null;
  let page = sb.pages.get(clientId);
  if (!page) {
    if (sb.pages.size >= 500) sb.pages.delete(sb.pages.keys().next().value);
    page = { lawyer: who, firstSeen: Date.now(), lastSeen: 0, have: null, digest: null, label: '' };
    sb.pages.set(clientId, page);
  }
  if (report && !sb.down) {
    page.lastSeen = Date.now();
    if (report.have) page.have = Number(report.have) || null;
    if (report.digest) page.digest = String(report.digest).slice(0, 16);
    if (report.label) page.label = String(report.label).slice(0, 40);
  }
  return page;
}

// A page that is closing says so, so it is not left listed as "not checking in".
// Its id is remembered, so a last request still in flight cannot list it again.
function removePage(sb, clientId) {
  if (!clientId) return;
  sb.pages.delete(clientId);
  sb.gone.add(clientId);
  if (sb.gone.size > 500) sb.gone.delete(sb.gone.values().next().value);
}

// The fingerprint a lawyer's page should have if it shows the court record.
function digestFor(sb, who) {
  return digestOf(lawyerEvents(sb, who));
}

// A lawyer page confirms it now shows version `version`.
// A page opened or reloaded after an update was published is not a delivery of
// that update, so it is not logged against it.
function ack(sb, who, clientId, version, label, digest) {
  const page = touchPage(sb, who, clientId, { have: version, digest, label });
  if (!page) return;
  const now = Date.now();
  for (const entry of sb.log) {
    const v = entry.versions[who];
    if (v === undefined || v > version) continue;
    if (page.firstSeen > entry.publishedAt) continue;
    if (entry.deliveries.some((x) => x.clientId === clientId)) continue;
    entry.deliveries.push({ clientId, lawyer: who, label: label || 'Page', receivedAt: now, delayMs: now - entry.publishedAt });
  }
}

function median(sorted) {
  if (!sorted.length) return null;
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : Math.round((sorted[mid - 1] + sorted[mid]) / 2);
}

function statsOf(entries) {
  const delays = [];
  let notDelivered = 0;
  for (const entry of entries) {
    for (const who of Object.keys(entry.versions)) {
      const got = entry.deliveries.filter((x) => x.lawyer === who).map((x) => x.delayMs);
      if (got.length) delays.push(Math.min(...got)); else notDelivered += 1;
    }
  }
  delays.sort((x, y) => x - y);
  return {
    count: delays.length, notDelivered,
    medianMs: median(delays),
    fastestMs: delays.length ? delays[0] : null,
    slowestMs: delays.length ? delays[delays.length - 1] : null,
    under1s: delays.filter((d) => d < 1000).length,
  };
}

// Whether each open lawyer page is showing what the court record says.
function calendarsView(sb) {
  const now = Date.now();
  const out = [];
  for (const who of Object.keys(LAWYERS)) {
    const expected = digestOf(lawyerEvents(sb, who));
    const pages = [];
    for (const [id, p] of sb.pages) {
      if (p.lawyer !== who || !p.lastSeen || now - p.lastSeen > PAGE_FORGET_MS) continue;
      let state;
      if (sb.down) state = 'unknown';
      else if (now - p.lastSeen > PAGE_SILENT_MS) state = 'silent';
      // Equal fingerprints mean equal dates, whatever the version numbers say.
      else state = p.digest === expected ? 'match' : 'behind';
      pages.push({ id: id.slice(0, 4), label: p.label || 'Page', state, lastSeen: p.lastSeen, have: p.have });
    }
    pages.sort((x, y) => y.lastSeen - x.lastSeen);
    out.push({ lawyer: who, name: LAWYERS[who].name, version: sb.versions[who], dates: lawyerEvents(sb, who).filter((e) => e.date && e.status === 'published').length, pages });
  }
  return out;
}

function statusView(sb) {
  const connected = { a: 0, b: 0 };
  for (const c of sb.clients.values()) connected[c.lawyer] += 1;
  const real = sb.log.filter((e) => !e.test);
  const now = Date.now();
  const late = (e) => e.deliveries.some((x) => x.delayMs > 3000);
  // Published more than 3 seconds ago and a lawyer on the case still has not received it.
  const overdue = (e) => now - e.publishedAt > 3000 && Object.keys(e.versions).some((who) => !e.deliveries.some((x) => x.lawyer === who));
  return {
    demoToday: DEMO_TODAY,
    courtRecord: 'working',
    calendarService: sb.down ? 'down' : 'working',
    down: sb.down,
    connected,
    calendars: calendarsView(sb),
    stats: statsOf(sb.log),
    speedTest: sb.speedTest ? { done: sb.speedTest.done, total: sb.speedTest.total, running: sb.speedTest.running, stats: statsOf(sb.log.filter((e) => e.test === sb.speedTest.id)) } : null,
    progress: {
      published: real.length > 0,
      delivered: real.some((e) => Object.keys(e.versions).every((who) => e.deliveries.some((x) => x.lawyer === who))),
      disrupted: sb.everDown || real.some(late),
      missed: real.some((e) => e.heldByOutage || late(e) || overdue(e)),
      recovered: real.some(late),
    },
    log: sb.log.slice(-60).map((entry) => {
      const per = {};
      for (const who of Object.keys(entry.versions)) {
        const got = entry.deliveries.filter((x) => x.lawyer === who).sort((x, y) => x.delayMs - y.delayMs);
        per[who] = { name: LAWYERS[who].name, delayMs: got.length ? got[0].delayMs : null, pages: got.length };
      }
      return { n: entry.n, summary: entry.summary, publishedAt: entry.publishedAt, heldByOutage: entry.heldByOutage, test: entry.test || false, per };
    }).reverse(),
  };
}

// One quoted CSV cell. A leading =, +, -, @, tab or return would make a
// spreadsheet treat typed-in text as a formula, so such text gets a leading apostrophe.
function q(s) {
  const text = String(s);
  return '"' + (/^[\t\r\n]|^\s*[=+\-@]/.test(text) ? "'" : '') + text.replace(/"/g, '""') + '"';
}

function logCsv(sb) {
  const rows = [['update', 'what', 'published_at', 'lawyer', 'page', 'received_at', 'delay_ms', 'published_during_outage', 'speed_test']];
  for (const entry of sb.log) {
    const tail = [entry.heldByOutage ? 'yes' : 'no', entry.test ? 'yes' : 'no'];
    for (const who of Object.keys(entry.versions)) {
      const got = entry.deliveries.filter((x) => x.lawyer === who);
      if (!got.length) {
        rows.push([entry.n, q(entry.summary), new Date(entry.publishedAt).toISOString(), LAWYERS[who].name, '', '', ''].concat(tail));
      }
      for (const g of got) {
        rows.push([entry.n, q(entry.summary), new Date(entry.publishedAt).toISOString(), LAWYERS[who].name, q(g.label),
          new Date(g.receivedAt).toISOString(), g.delayMs].concat(tail));
      }
    }
  }
  return rows.map((r) => r.join(',')).join('\r\n') + '\r\n';
}

function auditCsv(sb, includePrivate = true) {
  const rows = [['at', 'who', 'action', 'detail', 'notes', 'submissions']];
  for (const a of sb.audit) {
    const parties = includePrivate ? a.parties : null;
    rows.push([new Date(a.at).toISOString(), q(a.actor), q(a.action), q(a.detail), q(parties?.notes || ''),
      q(parties?.submissions.map((doc) => doc.title + ' (' + doc.filedOn + ')').join('\n') || '')]);
  }
  return rows.map((r) => r.join(',')).join('\r\n') + '\r\n';
}

const AREA_LABEL = { civil: 'Civil', family: 'Family', criminal: 'Criminal' };

// The rules and holiday list this demo counts with, for the report and the calculator.
function referenceView() {
  const SOURCE = HOLIDAY_SOURCE;
  return {
    demoToday: DEMO_TODAY,
    rules: Object.keys(AREA_LABEL).map((area) => {
      const r = RULES[area];
      return r
        ? { area, areaLabel: AREA_LABEL[area], name: r.name, citation: r.citation, sourceUrl: r.sourceUrl,
          points: [r.startExcluded, r.workingDays || r.noWorkingDays, r.shortPeriod, r.rollForward, r.scope].filter(Boolean) }
        : { area, areaLabel: AREA_LABEL[area], name: null, points: ['No counting rule is loaded. Court-fixed dates only.'] };
    }),
    holidays: { source: SOURCE, years: COVERED_YEARS, list: Object.keys(HOLIDAYS).sort().map((d) => ({ date: d, dateShort: short(d), name: HOLIDAYS[d] })) },
  };
}

// The date calculator: count a period from a date under one practice area's rule.
function countView(query) {
  const area = String(query.area || '');
  if (!own(AREA_LABEL, area)) throw new UserError('Choose a practice area.');
  const amount = Number(query.amount);
  const unit = String(query.unit || '');
  if (!own(UNIT_LABEL, unit)) throw new UserError('Choose a unit.');
  if (typeof query.start !== 'string' || !isIso(query.start)) throw new UserError('Enter a start date.');
  const result = compute({ start: query.start, amount, unit, rule: own(RULES, area) });
  if (!result.ok) throw new UserError(result.reason);
  return Object.assign({ dueLong: long(result.due), startLabel: 'Start', periodText: periodText({ amount, unit }) }, result);
}

// One step of the speed test: an update that changes no dates.
function publishTest(sb, id, i, total) {
  return publish(sb, null, 'Speed test ' + i + ' of ' + total, { test: id });
}

module.exports = {
  UserError, createSandbox, judgeView, lawyerView, courtAppView, officerCalendar, schedulingView, chooseHearingSlot, statusView, logCsv, auditCsv,
  confirmField, confirmAll, editField, addDirection, dismissDirection, publishDirection, saveDirectionNotes, editEventNotes, changeEvent, vacate,
  recordTrigger, setOutage, markRead, ack, touchPage, removePage, digestFor, publishTest, digestOf, audit, referenceView, countView, own,
  time12, periodText, LAWYERS, DEMO_TODAY, PATTERN,
};
