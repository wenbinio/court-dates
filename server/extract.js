'use strict';
// Capture: fixed pattern rules that pull structured fields out of an order or a
// transcript excerpt. No model is involved; the same text always gives the same
// fields. Every field keeps the span of source text it came from, so the
// judicial officer can see why the system proposed it.
//
// A field the patterns cannot read is left blank for a person to fill in.
//
// Patterns, tried on each sentence:
//   refix           a hearing moved from one date to another
//   vacate          a hearing taken out of the list
//   deadline        a step to take within a period
//   deadline_fixed  a step to take by a named date
//   hearing         a hearing fixed for a date
// A refix or a vacate is the whole sentence. Otherwise a sentence may hold
// both a hearing and a step.

const { MON_LONG, isIso } = require('./dates');

const MONTHS = MON_LONG.map((m) => m.toLowerCase());
const MONTH_RE = MON_LONG.join('|');
// Groups: day, month, year?
const DATE_RE = '(\\d{1,2})(?:st|nd|rd|th)?\\s+(' + MONTH_RE + ')(?:,?\\s+(\\d{4}))?';
// Groups: hour, minute?, am/pm.
const CLOCK_RE = '(\\d{1,2})(?:[.:](\\d{2}))?\\s*(am\\b|pm\\b|a\\.m\\.|p\\.m\\.)';
// The same, optional, after a date.
const TIME_RE = '(?:\\s*,?\\s*(?:at\\s+)?' + CLOCK_RE + ')?';
const VENUE_RE = /\bin\s+((?:Court|Chambers?|Mediation Room)\s+\d+[A-Z]?(?:-\d+[A-Z]?)?)(?![\w-])/id;

const WORDS = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18,
  nineteen: 19, twenty: 20, 'twenty-one': 21, 'twenty-eight': 28, thirty: 30,
};
const WORD_RE = Object.keys(WORDS).sort((a, b) => b.length - a.length).join('|');

const ARTICLE_RE = '(?:(?:the|an?|his|her|its|their)\\s+)?';
const ACT_RE = '(?:file and serve|file|serve|exchange)';
const PARTY_RE = /\b(Claimant|Defendant|Applicant|Respondent|Prosecution|Accused|Appellant)s?\b/gid;

const HEARINGS = [
  [/pre[- ]?trial conference|\bPTC\b/gid, 'Pre-trial conference'],
  [/case management conference|\bCMC\b/gid, 'Case management conference'],
  [/\bcase conference\b/gid, 'Case conference'],
  [/\bmediation\b/gid, 'Mediation'],
  [/\bmention\s*\(plead guilty\)/gid, 'Mention (plead guilty)'],
  [/\bmention\b/gid, 'Mention'],
  [/\btrial\b/gid, 'Trial'],
  [/\bhearing\b/gid, 'Hearing'],
];

const PATTERN = {
  refix: 'A hearing moved to a new date',
  vacate: 'A hearing vacated',
  deadline: 'A step to take within a period',
  deadline_fixed: 'A step to take by a named date',
  hearing: 'A hearing fixed for a date',
};

function empty() {
  return { value: '', span: null };
}

function addYear(iso) {
  return (+iso.slice(0, 4) + 1) + iso.slice(4);
}

// notBefore: a date given without a year is taken as the next one on or after this.
function toIso(day, monthName, yr, fallbackYear, notBefore) {
  const month = MONTHS.indexOf(String(monthName).toLowerCase()) + 1;
  let iso = (yr ? +yr : fallbackYear) + '-' + String(month).padStart(2, '0') + '-' + String(+day).padStart(2, '0');
  if (!yr && notBefore && iso < notBefore) iso = addYear(iso);
  return isIso(iso) ? iso : '';
}

function toTime(h, min, ap) {
  if (+h < 1 || +h > 12 || +min > 59) return '';
  let hour = +h % 12;
  if (/^p/i.test(ap)) hour += 12;
  return String(hour).padStart(2, '0') + ':' + (min || '00');
}

function titleCase(s) {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

// The hearing named nearest before position `before`: "At today's mention, the
// trial is fixed for…" is a trial. A name inside a longer name ("trial" in
// "pre-trial conference") does not count on its own.
function hearingName(text, before) {
  const found = [];
  for (const [re, name] of HEARINGS) {
    for (const m of text.matchAll(re)) found.push({ start: m.indices[0][0], end: m.indices[0][1], name });
  }
  const whole = found.filter((a) => !found.some((b) => b !== a && b.start <= a.start && b.end >= a.end && (b.end - b.start) > (a.end - a.start)));
  whole.sort((a, b) => a.start - b.start);
  const prior = whole.filter((x) => x.end <= before);
  const pick = prior.length ? prior[prior.length - 1] : whole[0];
  return pick ? { value: pick.name, span: [pick.start, pick.end] } : empty();
}

// The party told to act: the last one named before the verb.
function partyField(text, before) {
  const all = [...text.matchAll(PARTY_RE)];
  if (!all.length) return empty();
  const prior = all.filter((m) => m.indices[0][1] <= before);
  const m = prior.length ? prior[prior.length - 1] : all[0];
  return { value: titleCase(m[1].toLowerCase()), span: m.indices[0] };
}

// Field for the date whose day/month/year groups start at group g. A date that
// does not exist (31 February) is left blank.
function dateField(m, g, fallbackYear, notBefore, offset) {
  const end = (m.indices[g + 2] || m.indices[g + 1])[1];
  const off = offset || 0;
  return { value: toIso(m[g], m[g + 1], m[g + 2], fallbackYear, notBefore), span: [m.indices[g][0] + off, end + off] };
}

// Field for the time whose hour/minute/ampm groups start at group g, or null.
function timeField(m, g, offset = 0) {
  if (m[g] === undefined) return null;
  return { value: toTime(m[g], m[g + 1], m[g + 2]), span: [offset + m.indices[g][0], offset + m.indices[g + 2][1]] };
}

function venueField(text, after, before) {
  const tail = /^\s*,?\s*/.exec(text.slice(after))[0].length;
  let offset = after + tail;
  let match = VENUE_RE.exec(text.slice(offset));
  if (!match || match.index !== 0) {
    if (before === undefined) return null;
    match = [...text.slice(0, before).matchAll(new RegExp(VENUE_RE, 'gid'))].at(-1);
    if (!match) return null;
    offset = 0;
  }
  const [start, end] = match.indices[1];
  const room = match[1].replace(/\s+/g, ' ').toLowerCase().replace(/\b\w/g, (letter) => letter.toUpperCase());
  return { value: room.replace(/^Chambers /, 'Chamber ').replace(/(\d)[a-z]/gi, (part) => part.toUpperCase()),
    span: [offset + start, offset + end] };
}

function addHearingDetails(fields, text, m, timeGroup, before) {
  const after = m.indices[0][1];
  const venue = venueField(text, after, before);
  let time = timeField(m, timeGroup);
  if (!time && venue?.span[0] >= after) {
    const offset = venue.span[1];
    const next = new RegExp('^\\s*,?\\s+at\\s+' + CLOCK_RE, 'id').exec(text.slice(offset));
    if (next) time = timeField(next, 1, offset);
  }
  if (time) fields.time = time;
  if (venue) fields.venue = venue;
}

// A hearing moved from one date to another.
function matchRefix(text, docDate) {
  const docYear = +docDate.slice(0, 4);
  const re = new RegExp(
    '\\b(?:fixed|listed)\\s+(?:for|on)\\s+' + DATE_RE +
    '.*?\\b(?:re-?fixed|moved|adjourned)\\s+to\\s+' + DATE_RE + TIME_RE, 'ids');
  const m = re.exec(text);
  if (!m) return null;
  const oldDate = dateField(m, 1, docYear, docDate);
  const oldYear = oldDate.value ? +oldDate.value.slice(0, 4) : docYear;
  const fields = {
    event: hearingName(text, m.indices[1][0]),
    oldDate,
    date: dateField(m, 4, oldYear, docDate),
  };
  addHearingDetails(fields, text, m, 7);
  return { type: 'refix', fields };
}

// A hearing taken out of the list.
function matchVacate(text, docDate) {
  const re = new RegExp('\\b(?:fixed|listed)\\s+(?:for|on)\\s+' + DATE_RE + '.*?\\bvacated\\b', 'ids');
  const m = re.exec(text);
  if (!m) return null;
  return { type: 'vacate', fields: { event: hearingName(text, m.indices[1][0]), oldDate: dateField(m, 1, +docDate.slice(0, 4), docDate) } };
}

// What a period runs from, read from the words after it.
function fromField(text, tailStart, docDate) {
  const tail = text.slice(tailStart);
  const lead = /^\s+(?:of|from|after)\s+/i.exec(tail);
  // "within 14 days." with nothing after it runs from the document.
  if (!lead) return { value: { kind: 'document_date' }, span: null };
  const at = tailStart + lead[0].length;
  const rest = text.slice(at);

  const doc = /^(?:the date of this order|this order|today|the date hereof|the date of this hearing|this hearing)\b/i.exec(rest);
  if (doc) return { value: { kind: 'document_date' }, span: [at, at + doc[0].length] };

  const served = /^(?:service(?: of [^.,;]+)?|being served(?: with [^.,;]+)?)/i.exec(rest);
  if (served) return { value: { kind: 'service', label: titleCase(served[0]) }, span: [at, at + served[0].length] };

  const named = new RegExp('^' + DATE_RE, 'id').exec(rest);
  if (named) {
    const f = dateField(named, 1, +docDate.slice(0, 4), null, at);
    if (f.value) return { value: { kind: 'date', date: f.value }, span: f.span };
  }
  // Some other trigger: leave it for a person.
  return empty();
}

// A step a party must take within a period.
function matchDeadline(text, docDate) {
  const period = new RegExp(
    '\\bwithin\\s+(?:(\\d{1,4})|(' + WORD_RE + '))(?:\\s*\\(\\d+\\))?\\s+(working days?|days?|weeks?)\\b', 'id').exec(text);
  if (!period) return null;
  const fields = {};

  const act = new RegExp('\\b' + ACT_RE + '\\s+' + ARTICLE_RE + '(.+?)\\s+within\\b', 'ids').exec(text);
  fields.event = act
    ? { value: titleCase(act[1].replace(/\s+/g, ' ')) + ' due', span: [act.indices[0][0], act.indices[1][1]] }
    : empty();
  fields.party = partyField(text, act ? act.indices[0][0] : period.indices[0][0]);

  const amount = period[1] !== undefined ? +period[1] : WORDS[period[2].toLowerCase()];
  const unitRaw = period[3].toLowerCase();
  const unit = unitRaw.startsWith('working') ? 'working_days' : unitRaw.startsWith('week') ? 'weeks' : 'days';
  fields.period = {
    value: { amount, unit },
    span: [(period.indices[1] || period.indices[2])[0], period.indices[3][1]],
  };
  fields.from = fromField(text, period.indices[0][1], docDate);
  return { type: 'deadline', fields };
}

// A step a party must take by a named date. Nothing is counted.
function matchDeadlineBy(text, docDate) {
  const re = new RegExp(
    '\\b' + ACT_RE + '\\s+' + ARTICLE_RE + '(.+?)\\s+by\\s+(?:' + CLOCK_RE + '\\s+on\\s+)?' + DATE_RE, 'ids');
  const m = re.exec(text);
  if (!m) return null;
  const fields = {
    event: { value: titleCase(m[1].replace(/\s+/g, ' ')) + ' due', span: [m.indices[0][0], m.indices[1][1]] },
    party: partyField(text, m.indices[0][0]),
    date: dateField(m, 5, +docDate.slice(0, 4), docDate),
  };
  return { type: 'deadline_fixed', fields };
}

// A hearing fixed for a date. "Adjourned to" and "refixed to" without the old
// date are not read: they change a hearing already on the record, and which
// one is for a person to say.
function matchHearing(text, docDate) {
  const re = new RegExp('\\b(?:fixed|listed)\\s+(?:for|on)\\s+' + DATE_RE + TIME_RE, 'id');
  const m = re.exec(text);
  if (!m) return null;
  const fields = { event: hearingName(text, m.indices[1][0]), date: dateField(m, 1, +docDate.slice(0, 4), docDate) };
  addHearingDetails(fields, text, m, 4, m.index);
  return { type: 'hearing', fields };
}

function firstSpan(r) {
  const starts = Object.values(r.fields).filter((f) => f.span).map((f) => f.span[0]);
  return starts.length ? Math.min(...starts) : 0;
}

// Every direction in one sentence.
function extractSentence(text, docDate) {
  const date = String(docDate);
  const whole = matchRefix(text, date) || matchVacate(text, date);
  const found = whole ? [whole] : [matchHearing(text, date), matchDeadline(text, date), matchDeadlineBy(text, date)].filter(Boolean);
  for (const r of found) r.pattern = PATTERN[r.type];
  return found.sort((a, b) => firstSpan(a) - firstSpan(b));
}

// The first direction in one sentence. docDate: 'YYYY-MM-DD' of the document.
function extract(text, docDate) {
  return extractSentence(text, docDate)[0] || { type: 'unknown', pattern: null, fields: {} };
}

// Sentence boundaries: a semicolon anywhere, or a full stop, question mark or
// exclamation mark followed by a capital letter or the end. The full stop
// inside "2.30 pm" is followed by a digit, so it stays.
function sentences(text) {
  const out = [];
  const re = /;|[.?!](?=\s+[A-Z(]|\s*$)/g;
  let start = 0;
  let m;
  while ((m = re.exec(text)) !== null) {
    if (/[ap]\.m\.$/i.test(text.slice(m.index - 3, m.index + 1)) &&
        /^\s+(?:in|is|was|re-?fixed|moved|adjourned|vacated)\b/i.test(text.slice(m.index + 1))) continue;
    out.push([start, m.index + 1]);
    start = m.index + 1;
  }
  if (text.slice(start).trim()) out.push([start, text.length]);
  return out;
}

// Every direction in a document, each with spans into the whole text.
function extractAll(text, docDate) {
  const found = [];
  for (const [start, end] of sentences(text)) {
    for (const r of extractSentence(text.slice(start, end), docDate)) {
      for (const f of Object.values(r.fields)) {
        if (f.span) f.span = [f.span[0] + start, f.span[1] + start];
      }
      found.push(r);
    }
  }
  return found;
}

module.exports = { extract, extractAll, PATTERN };
