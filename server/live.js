'use strict';

const { DEMO_TODAY, ROOM_LISTS, LAWYERS, COUNSEL } = require('./seed');
const { minutes, timeOf, typicalMinutes } = require('./hearings');
const { ownsCase, counselFor } = require('./availability');

class CourtListError extends Error {}

const MAX_LOG = 80;
const MAX_ALERTS = 80;
const CLASH_MINUTES = 60;
const ALERT_MINUTES = 10;

function hearingClashes(sb, subject, date, start, venue, original) {
  if (!start || !venue) return [];
  const counsel = counselFor(subject);
  const conflicts = sb.events.filter((e) => e !== original && e.kind === 'hearing' && e.status === 'published' &&
    e.date === date && e.start && e.venue && e.venue.toLowerCase() !== venue.toLowerCase() &&
    Math.abs(minutes(e.start) - minutes(start)) <= CLASH_MINUTES)
    .flatMap((e) => {
      const other = sb.cases.find((c) => c.id === e.caseId);
      return other ? counselFor(other) : [];
    });
  return counsel.filter((who) => conflicts.includes(who)).map((who) => ({
    lawyer: COUNSEL[who].name, message: COUNSEL[who].name + ' is busy at this time',
  }));
}

function itemFor(room, number, event, hearingType, caseNumber) {
  return {
    number, eventId: event?.id, hearingType, caseNumber, fixed: event?.start || room.start,
    status: 'waiting', engagements: [],
  };
}

function createLive(events) {
  const rooms = ROOM_LISTS.map(({ fixtures, caseBase, ...room }) => ({
    ...room, clock: minutes(room.start), log: [],
    items: fixtures.map((fixture, index) => {
      const event = events.find((e) => e.id === fixture);
      const caseNumber = event ? undefined : 'SC-' + String(caseBase + index + 1).padStart(6, '0') + '-2026';
      return itemFor(room, index + 1, event, event?.hearingType || fixture, caseNumber);
    }),
  }));
  for (const room of rooms) for (const [item, estimate] of estimates(room)) item.alertBaseline = estimate;
  return { rooms, alerts: [], serial: 0 };
}

function estimates(room) {
  const current = room.items.find((item) => item.status === 'now');
  let next = current ? Math.max(room.clock, current.expectedEnd) : room.clock;
  const result = new Map();
  for (const item of room.items) {
    if (item.status === 'waiting') {
      next = Math.max(next, minutes(item.fixed));
      result.set(item, next);
      next += typicalMinutes(item.hearingType);
    } else if (item.calledAt !== undefined && item.status !== 'stood down') result.set(item, item.calledAt);
  }
  return result;
}

function estimateMoved(previous, next) {
  return Number.isFinite(previous) && Number.isFinite(next) && Math.abs(previous - next) >= ALERT_MINUTES;
}

function linkedCase(sb, item) {
  const event = sb.events.find((e) => e.id === item.eventId);
  return sb.cases.find((c) => c.id === event?.caseId);
}

function publicTime(minute) {
  return Number.isFinite(minute) ? timeOf(minute % 1440) : null;
}

function log(room, item, who, text, at = room.clock) {
  room.log.push({ number: item.number, who, text, time: publicTime(at), at: Date.now() });
  if (room.log.length > MAX_LOG) room.log.shift();
}

function notifyEstimates(sb) {
  for (const room of sb.live.rooms) for (const [item, estimate] of estimates(room)) {
    if (!item.eventId || item.status !== 'waiting') continue;
    if (!Number.isFinite(item.alertBaseline)) { item.alertBaseline = estimate; continue; }
    if (!estimateMoved(item.alertBaseline, estimate)) continue;
    const c = linkedCase(sb, item);
    if (!c) continue;
    const people = [...Object.keys(c.lawyers), ...(c.selfRepresented ? ['party'] : [])];
    for (const who of people) {
      const appOpen = [...sb.courtClients].some((client) => client.actor === who);
      const serial = ++sb.live.serial;
      sb.live.alerts.push({
        serial, id: sb.createdAt + '-' + serial, caseId: c.id, eventId: item.eventId, who, caseName: c.name,
        room: room.id, previous: publicTime(item.alertBaseline), estimate: publicTime(estimate), sms: !appOpen,
      });
    }
    item.alertBaseline = estimate;
  }
  if (sb.live.alerts.length > MAX_ALERTS) sb.live.alerts.splice(0, sb.live.alerts.length - MAX_ALERTS);
}

function findItem(sb, eventId) {
  for (const room of sb.live.rooms) {
    const item = room.items.find((entry) => entry.eventId === eventId);
    if (item) return { room, item };
  }
  return null;
}

function releaseCounsel(sb, source, at) {
  if (!source.eventId) return;
  for (const room of sb.live.rooms) for (const item of room.items) {
    for (const engagement of item.engagements) {
      if (engagement.eventId !== source.eventId || engagement.freeAt) continue;
      engagement.freeAt = publicTime(at);
      log(room, item, engagement.name, 'Counsel free from ' + engagement.room + ', ' + engagement.freeAt, at);
    }
  }
}

function syncRoomLists(sb) {
  const active = sb.events.filter((e) => e.kind === 'hearing' && e.date === DEMO_TODAY && e.status === 'published');
  for (const room of sb.live.rooms) {
    const records = active.filter((e) => e.venue === room.venue);
    for (const item of room.items) {
      if (!item.eventId || records.some((e) => e.id === item.eventId) || item.status === 'done') continue;
      releaseCounsel(sb, item, room.clock);
    }
    room.items = room.items.filter((item) => !item.eventId || item.status === 'done' || records.some((e) => e.id === item.eventId));
    for (const event of records) {
      const item = room.items.find((entry) => entry.eventId === event.id);
      if (item) {
        item.fixed = event.start || room.start;
        item.hearingType = event.hearingType;
      } else {
        const number = Math.max(0, ...room.items.map((entry) => entry.number), ...room.log.map((entry) => entry.number)) + 1;
        room.items.push(itemFor(room, number, event, event.hearingType));
      }
    }
  }
  notifyEstimates(sb);
}

function engageElsewhere(sb, who, targetId, sourceId) {
  const target = findItem(sb, targetId);
  const source = findItem(sb, sourceId);
  if (!LAWYERS[who] || !target || !source || target.room === source.room ||
      ['done', 'now'].includes(target.item.status) || source.item.status === 'done' ||
      !ownsCase(linkedCase(sb, target.item), who) || !ownsCase(linkedCase(sb, source.item), who)) {
    throw new CourtListError('Choose another matter today in a different courtroom.');
  }
  if (target.item.engagements.some((entry) => entry.who === who && !entry.freeAt)) {
    throw new CourtListError('Counsel is already marked as engaged.');
  }
  const name = LAWYERS[who].name;
  target.item.engagements = target.item.engagements.filter((entry) => entry.who !== who);
  target.item.engagements.push({ who, name, room: source.room.id, eventId: sourceId });
  target.item.status = 'stood down';
  log(target.room, target.item, name, 'Counsel in Court ' + source.room.id, Math.max(target.room.clock, source.room.clock));
  notifyEstimates(sb);
}

function controlRoom(sb, id, action, number, absent = false) {
  const room = sb.live.rooms.find((list) => list.id === id);
  if (!room) return false;
  const current = room.items.find((item) => item.status === 'now');
  const chosen = room.items.find((item) => item.number === number);
  const next = room.items.find((item) => item.status === 'waiting');
  const call = (item) => {
    if (!item) throw new CourtListError('No waiting matter.');
    if (!['waiting', 'stood down'].includes(item.status)) throw new CourtListError('That matter cannot be called.');
    room.clock = Math.max(room.clock, minutes(item.fixed));
    item.calledAt = room.clock;
    item.expectedEnd = room.clock + typicalMinutes(item.hearingType);
    item.status = absent ? 'stood down' : 'now';
    log(room, item, 'Court', absent ? 'Counsel absent · stood down' : 'Called');
  };
  const done = () => {
    if (!current) throw new CourtListError('Call a matter first.');
    room.clock = Math.max(room.clock, current.expectedEnd);
    current.status = 'done';
    current.finishedAt = room.clock;
    log(room, current, 'Court', 'Done');
    releaseCounsel(sb, current, room.clock);
  };
  switch (action) {
    case 'call-next':
    case 'call':
      if (current) throw new CourtListError('Finish or stand down the current matter first.');
      call(action === 'call' ? chosen : next);
      break;
    case 'stand-down':
      if (!current) throw new CourtListError('Call a matter first.');
      current.status = 'stood down';
      log(room, current, 'Court', 'Counsel absent · stood down');
      break;
    case 'done':
      done();
      break;
    case 'late':
      if (room.log.length) throw new CourtListError('The list has started.');
      room.clock = minutes(room.start) + 15;
      break;
    case 'overrun':
      if (!current) throw new CourtListError('Call a matter first.');
      current.expectedEnd += 10;
      room.clock = current.expectedEnd;
      log(room, current, 'Court', 'Matter runs on +10 min');
      break;
    case 'next':
      if (current) done();
      if (next) call(next);
      break;
    default:
      throw new CourtListError('Unknown list action.');
  }
  notifyEstimates(sb);
  return true;
}

function liveItem(room, item, estimated) {
  return {
    number: item.number, total: room.items.length, status: item.status, estimate: publicTime(estimated.get(item)),
    counsel: item.engagements.map((entry) => entry.freeAt
      ? 'Counsel free from ' + entry.room + ', ' + entry.freeAt : 'Counsel in Court ' + entry.room),
  };
}

function roomView(sb, id) {
  const room = sb.live.rooms.find((list) => list.id === id);
  if (!room) return null;
  const estimated = estimates(room);
  const items = room.items.map((item) => {
    const c = linkedCase(sb, item);
    return {
      ...liveItem(room, item, estimated), caseNumber: c?.number || item.caseNumber,
      caseName: c?.selfRepresented ? undefined : c?.name,
      selfRepresented: !!c?.selfRepresented, hearingType: item.hearingType,
    };
  });
  return {
    id, judicialOfficer: room.judicialOfficer, now: publicTime(room.clock), started: !!room.log.length,
    items, log: [...room.log].reverse(),
    alerts: sb.live.alerts.filter((note) => note.sms && note.room === id).slice(-6).reverse(),
  };
}

function appItems(sb, who) {
  const items = [];
  for (const room of sb.live.rooms) {
    const estimated = estimates(room);
    for (const item of room.items) {
      if (item.status === 'done' && sb.events.find((e) => e.id === item.eventId)?.venue !== room.venue) continue;
      if (ownsCase(linkedCase(sb, item), who)) {
        items.push({ ...liveItem(room, item, estimated), eventId: item.eventId, room: room.id });
      }
    }
  }
  return items.sort((a, b) => (a.estimate || '99:99').localeCompare(b.estimate || '99:99'));
}

module.exports = {
  CourtListError, hearingClashes, createLive, estimateMoved, syncRoomLists, engageElsewhere,
  controlRoom, roomView, appItems,
};
