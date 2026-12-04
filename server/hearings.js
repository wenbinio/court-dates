'use strict';

// The demo's hearing types, paired with the shorter names used on calendars.
const TYPES = {
  civil: [
    ['Case conference', 'Case Conference (OC)'],
    ['Case management conference', 'Case Management Conference'],
    ['Trial', 'Trial'],
  ],
  criminal: [
    ['Pre-trial conference', 'Criminal - Pre-Trial Conference'],
    ['Mention (plead guilty)', 'Criminal - Mention (Plead Guilty)'],
    ['Mention', 'Criminal - Mention'],
    ['Trial', 'Criminal - Trial'],
  ],
  family: [
    ['Mediation', 'FDR (CFRC) Mediation'],
    ['Case conference', 'Case Conference'],
  ],
};

function hearingTypes(area) {
  return [...TYPES[area], ['Hearing', 'Hearing']];
}

function hearingType(area, title) {
  const name = String(title).toLowerCase();
  return hearingTypes(area).find(([short, full]) => [short, full].some((label) => label.toLowerCase() === name))?.[1];
}

function roomOf(venue) {
  return venue?.split(',').at(-1).trim();
}

function fullVenue(usual, venue) {
  const parts = venue.split(',').map((part) => part.trim()).filter(Boolean);
  if (parts.length > 1) return parts.join(', ');
  const separator = /^asynchronous hearing$/i.test(parts[0]) ? usual.indexOf(',') : usual.lastIndexOf(',');
  return usual.slice(0, separator + 1) + ' ' + parts[0];
}

function minutes(time) {
  const [h, m] = time.split(':').map(Number);
  return h * 60 + m;
}

function timeOf(minute) {
  return String(Math.floor(minute / 60)).padStart(2, '0') + ':' + String(minute % 60).padStart(2, '0');
}

function endTime(start, previousStart, previousEnd) {
  if (!start) return null;
  const duration = previousStart && previousEnd ? (minutes(previousEnd) - minutes(previousStart) + 1440) % 1440 : 0;
  const end = (minutes(start) + (duration || 30)) % 1440;
  return timeOf(end);
}

function typicalMinutes(type) {
  if (/plead guilty/i.test(type)) return 15;
  if (/mention/i.test(type)) return 5;
  if (/pre-trial conference/i.test(type)) return 10;
  if (/mediation/i.test(type)) return 60;
  return 30;
}

function officerId(name) {
  return name?.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}

module.exports = { hearingTypes, hearingType, roomOf, fullVenue, endTime, minutes, timeOf, typicalMinutes, officerId };
