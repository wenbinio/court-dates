'use strict';
// Calendar feed (.ics) for one lawyer, so the dates can sit in Google, Outlook
// or Apple Calendar. Those apps refresh a subscribed feed on their own
// schedule, often hours apart, so the lawyer page stays the live copy.

const { addDays, short, year } = require('./dates');

// One entry stamped with this collection's time, two days ahead. Each
// collection moves it on, so it reaches today only if updates stop.
const CHECK_AHEAD_DAYS = 2;

function esc(s) {
  return String(s).replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r\n?|\n/g, '\\n');
}

function compact(iso) {
  return iso.replace(/-/g, '');
}

// Singapore is UTC+8 all year. Convert a local date and time to a UTC stamp.
function utcStamp(date, time) {
  const [h, m] = time.split(':').map(Number);
  const d = new Date(Date.UTC(+date.slice(0, 4), +date.slice(5, 7) - 1, +date.slice(8, 10), h - 8, m));
  return d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
}

// A UTC instant as a Singapore date and time.
function sgt(ms) {
  const iso = new Date(ms + 8 * 3600 * 1000).toISOString();
  return { date: iso.slice(0, 10), time: iso.slice(11, 16) };
}

function clock(time) {
  const [h, m] = time.split(':').map(Number);
  return (h % 12 || 12) + ':' + String(m).padStart(2, '0') + (h < 12 ? ' am' : ' pm');
}

function checkEntry(code, stampMs, stamp) {
  const at = sgt(stampMs);
  const when = short(at.date, year(at.date)) + ', ' + clock(at.time);
  const day = addDays(at.date, CHECK_AHEAD_DAYS);
  return [
    'BEGIN:VEVENT',
    'UID:check-' + code + '@court-dates.demo',
    'DTSTAMP:' + stamp,
    'LAST-MODIFIED:' + stamp,
    'SEQUENCE:' + Math.floor(stampMs / 60000),
    'DTSTART;VALUE=DATE:' + compact(day),
    'DTEND;VALUE=DATE:' + compact(addDays(day, 1)),
    'TRANSP:TRANSPARENT',
    'SUMMARY:' + esc('Court dates as of ' + when),
    'BEGIN:VALARM', 'ACTION:DISPLAY', 'TRIGGER:PT9H',
    'DESCRIPTION:' + esc('Court dates not updated since ' + when + '.'),
    'END:VALARM',
    'END:VEVENT',
  ];
}

function fold(line) {
  const out = [];
  let chunk = '';
  let bytes = 0;
  for (const char of line) {
    const width = Buffer.byteLength(char);
    if (bytes + width > 75) {
      out.push(chunk);
      chunk = ' ';
      bytes = 1;
    }
    chunk += char;
    bytes += width;
  }
  out.push(chunk);
  return out.join('\r\n');
}

function feed(view, code, stampMs, sequence) {
  const stamp = new Date(stampMs).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
  const lines = [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Court Dates demo//EN', 'CALSCALE:GREGORIAN',
    'X-WR-CALNAME:Court Dates',
    'X-PUBLISHED-TTL:PT15M', 'REFRESH-INTERVAL;VALUE=DURATION:PT15M',
  ];
  for (const e of view.events) {
    if (!e.date) continue;
    lines.push('BEGIN:VEVENT');
    lines.push('UID:' + e.id + '-' + code + '@court-dates.demo');
    lines.push('DTSTAMP:' + stamp);
    lines.push('SEQUENCE:' + sequence);
    if (e.start) {
      lines.push('DTSTART:' + utcStamp(e.date, e.start));
      const endDate = e.end && e.end < e.start ? addDays(e.date, 1) : e.date;
      lines.push('DTEND:' + utcStamp(endDate, e.end || e.start));
    } else {
      lines.push('DTSTART;VALUE=DATE:' + compact(e.date));
      lines.push('DTEND;VALUE=DATE:' + compact(addDays(e.date, 1)));
    }
    const vacated = e.status === 'vacated';
    if (vacated) lines.push('STATUS:CANCELLED');
    lines.push('SUMMARY:' + esc((vacated ? 'Vacated: ' : '') + e.title + ' · ' + e.caseName));
    const about = [e.caseNumber + ' (' + e.areaLabel + '). Demo data, not a real court date.'];
    if (e.kind === 'hearing') {
      if (e.venue) lines.push('LOCATION:' + esc(e.venue));
      if (e.hearingType) about.push(e.hearingType + '.');
      if (e.judicialOfficer) about.push('Judicial officer: ' + e.judicialOfficer + '.');
      if (e.lastUpdated) lines.push('LAST-MODIFIED:' + new Date(e.lastUpdated).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z'));
    }
    if (e.movedFrom) about.push('Moved from ' + e.movedFrom.date + '.');
    if (e.counting) about.push('Counted: ' + e.counting.periodText + '. ' + e.counting.citation);
    lines.push('DESCRIPTION:' + esc(about.join(' ') + (e.notesMarker ? '\n' + e.notesMarker : '')));
    lines.push('END:VEVENT');
  }
  lines.push(...checkEntry(code, stampMs, stamp));
  lines.push('END:VCALENDAR');
  return lines.map(fold).join('\r\n') + '\r\n';
}

module.exports = { feed };
