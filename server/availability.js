'use strict';

const { addDays, dow, isIso, parse } = require('./dates');
const { endTime, minutes, officerId, roomOf, timeOf, typicalMinutes } = require('./hearings');
const seed = require('./seed');

function ownsCase(c, who) {
  return !!c && (who === 'party' ? c.selfRepresented === true : Object.hasOwn(c.lawyers, who));
}

function dateRange(from, to) {
  return isIso(from) && isIso(to) && from >= '2000-01-01' && from <= to && to < '9999-12-31' &&
    (parse(to) - parse(from)) / 86400000 < 62;
}

function span(date, start, end, kind = 'busy') {
  const endDate = end <= start ? addDays(date, 1) : date;
  return { start: date + 'T' + start + ':00+08:00', end: endDate + 'T' + end + ':00+08:00', kind };
}

function booked(e) {
  return span(e.date, e.start || '00:00', e.end || (e.start ? endTime(e.start) : '00:00'));
}

function roomBlocks(predicate) {
  return seed.ROOM_LISTS.filter(predicate).flatMap((room) => {
    let at = minutes(room.start);
    return room.fixtures.flatMap((fixture) => {
      const event = seed.EVENTS.find((e) => e.id === fixture);
      const start = timeOf(at);
      at += typicalMinutes(event?.hearingType || fixture);
      return event ? [] : [span(seed.DEMO_TODAY, start, timeOf(at))];
    });
  });
}

function listedBlocks(predicate) {
  return seed.COURT_LIST.filter(predicate)
    .map((slot) => span(slot.date, slot.start, timeOf(minutes(slot.start) + typicalMinutes(slot.hearingType))));
}

function subtract(slots, cut) {
  return slots.flatMap((slot) => {
    if (slot.end <= cut.start || slot.start >= cut.end) return [slot];
    const remainder = [];
    if (slot.start < cut.start) remainder.push({ ...slot, end: cut.start });
    if (slot.end > cut.end) remainder.push({ ...slot, start: cut.end });
    return remainder;
  });
}

function mergeBusy(slots) {
  const result = [];
  for (const slot of slots.sort((a, b) => a.start.localeCompare(b.start))) {
    const last = result.at(-1);
    if (last && slot.start <= last.end) last.end = slot.end > last.end ? slot.end : last.end;
    else result.push({ ...slot });
  }
  return result;
}

function rangeSlots(busy, unavailable, from, to, excluded = []) {
  const blackout = [...new Set(unavailable)].filter((date) => from <= date && date <= to)
    .map((date) => span(date, '00:00', '00:00', 'unavailable'));
  const window = { start: from + 'T00:00:00+08:00', end: addDays(to, 1) + 'T00:00:00+08:00' };
  let blocks = busy.filter((slot) => slot.end > window.start && slot.start < window.end)
    .map((slot) => ({
      start: slot.start < window.start ? window.start : slot.start,
      end: slot.end > window.end ? window.end : slot.end,
      kind: 'busy',
    }));
  for (const cut of [...blackout, ...excluded]) blocks = subtract(blocks, cut);
  return [...mergeBusy(blocks), ...blackout].sort((a, b) => a.start.localeCompare(b.start));
}

function officerBlocks(officer) {
  const plan = seed.OFFICER_AVAILABILITY[officer];
  const hasOfficer = (record) => record.judicialOfficer === officer;
  return [
    ...(plan?.days || []).flatMap((date) => plan.windows.map(([start, end]) => span(date, start, end))),
    ...listedBlocks(hasOfficer), ...roomBlocks(hasOfficer),
  ];
}

function recordHearings(sb) {
  return sb.events.filter((e) => e.kind === 'hearing' && e.status === 'published');
}

function availability(sb, who, id, from, to, viewEvent) {
  const cases = new Set(sb.cases.filter((c) => ownsCase(c, who)).map((c) => c.id));
  const record = recordHearings(sb);
  const canSee = sb.cases.some((c) => cases.has(c.id) && officerId(c.judicialOfficer) === id) ||
    record.some((e) => cases.has(e.caseId) && officerId(e.judicialOfficer) === id);
  if (!canSee) return null;
  const officer = Object.keys(seed.OFFICER_AVAILABILITY).find((name) => officerId(name) === id);
  const occupied = record.filter((e) => officerId(e.judicialOfficer) === id && e.date >= addDays(from, -1) && e.date <= to);
  const own = occupied.filter((e) => cases.has(e.caseId) && booked(e).end > from + 'T00:00:00+08:00');
  const busy = [...officerBlocks(officer), ...occupied.filter((e) => !cases.has(e.caseId)).map(booked)];
  return {
    slots: rangeSlots(busy, seed.OFFICER_AVAILABILITY[officer]?.unavailable || [], from, to, own.map(booked)),
    hearings: own.map(viewEvent),
  };
}

function counselFor(c) {
  return [...Object.keys(c.lawyers), ...(c.prosecutor ? [c.prosecutor] : [])];
}

function scheduleRows(sb, c, venue, officer, original, from, to) {
  const records = recordHearings(sb).filter((e) => e !== original && e.date >= addDays(from, -1) && e.date <= to);
  const inRoom = (record) => record.venue?.toLowerCase() === venue.toLowerCase();
  const closed = [...seed.COURT_CLOSURES];
  for (let date = from; date <= to; date = addDays(date, 1)) {
    if (dow(date) === 0 || dow(date) === 6) closed.push(date);
  }
  const counsel = new Map(sb.cases.map((other) => [other.id, counselFor(other)]));
  const room = [...records.filter(inRoom).map(booked), ...listedBlocks(inRoom), ...roomBlocks(inRoom)];
  const officerBusy = [...records.filter((e) => e.judicialOfficer === officer).map(booked), ...officerBlocks(officer)];
  return [
    { kind: 'room', label: roomOf(venue), slots: rangeSlots(room, closed, from, to) },
    { kind: 'officer', id: officerId(officer), label: officer, slots: rangeSlots(officerBusy, seed.OFFICER_AVAILABILITY[officer]?.unavailable || [], from, to) },
    ...counselFor(c).map((id) => {
      const person = seed.COUNSEL[id];
      const plan = seed.COUNSEL_AVAILABILITY[id];
      const busy = [...plan.fixtures.map(([date, start, end]) => span(date, start, end)),
        ...records.filter((e) => counsel.get(e.caseId)?.includes(id)).map(booked)];
      return { kind: 'counsel', id, label: person.name + ' · ' + person.firm, slots: rangeSlots(busy, plan.unavailable, from, to) };
    }),
  ];
}

// Which counsel on a case are busy (or unavailable) in the proposed slot. Names no commitment.
function busyCounsel(rows, date, start, end) {
  if (!start) return [];
  const current = span(date, start, end || endTime(start));
  return rows.filter((row) => row.kind === 'counsel' && row.slots.some((slot) => slot.start < current.end && slot.end > current.start))
    .map((row) => row.id);
}

const COURT_HOURS = [['08:30', '12:30'], ['14:00', '17:00']];
const MOSTLY_BOOKED = 0.75;

function scheduleDays(rows, from, to) {
  const days = [];
  const courtMinutes = COURT_HOURS.reduce((sum, [start, end]) => sum + minutes(end) - minutes(start), 0);
  const slots = rows.flatMap((row) => row.slots);
  for (let date = from; date <= to; date = addDays(date, 1)) {
    const unavailable = slots.some((slot) => slot.kind === 'unavailable' && slot.start.slice(0, 10) === date);
    let occupied = 0;
    for (const [start, end] of COURT_HOURS) {
      const open = span(date, start, end);
      const busy = slots.filter((slot) => slot.kind === 'busy' && slot.start < open.end && slot.end > open.start)
        .map((slot) => ({
          start: slot.start > open.start ? slot.start : open.start,
          end: slot.end < open.end ? slot.end : open.end,
          kind: 'busy',
        }));
      occupied += mergeBusy(busy).reduce((sum, slot) =>
        sum + minutes(slot.end.slice(11, 16)) - minutes(slot.start.slice(11, 16)), 0);
    }
    days.push({ date, unavailable, mostlyBooked: !unavailable && occupied / courtMinutes >= MOSTLY_BOOKED });
  }
  return days;
}

function scheduleWarnings(rows, date, start, end) {
  if (!start || !end) return [];
  const current = span(date, start, end);
  return rows.filter((row) => row.slots.some((slot) => slot.start < current.end && slot.end > current.start))
    .map((row) => (row.kind === 'room' ? 'The courtroom' : row.kind === 'counsel' ? seed.COUNSEL[row.id].name : row.label) + ' is busy at this time');
}

module.exports = { availability, dateRange, ownsCase, counselFor, scheduleRows, scheduleDays, scheduleWarnings, busyCounsel, COURT_HOURS };
