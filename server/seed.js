'use strict';
// Sample data. Every case, party and case number here is fictional.

// The demo runs on a fixed date so counting examples and screenshots repeat.
const DEMO_TODAY = '2026-12-07';

const LAWYERS = {
  a: { id: 'a', name: 'Lawyer A', firm: 'Firm A' },
  b: { id: 'b', name: 'Lawyer B', firm: 'Firm B' },
};
const DPP = { id: 'dpp-a', name: 'DPP A', firm: 'Prosecution' };
const COUNSEL = { ...LAWYERS, [DPP.id]: DPP };
const COURT_7B = 'State Courts, State Court Towers, Court 7B';
const COURT_4C = 'State Courts, State Court Towers, Court 4C';
const MENTION = 'Criminal - Mention';
const PLEA = 'Criminal - Mention (Plead Guilty)';
const PTC = 'Criminal - Pre-Trial Conference';

// lawyers: which lawyer acts for which party. A lawyer sees only their own cases.
const CASES = [
  { id: 'civil', area: 'civil', areaLabel: 'Civil', name: 'Tan v Lim Trading', number: 'HC/OC 000/2026',
    court: 'Supreme Court', venue: 'Supreme Court, Chamber 3-1', judicialOfficer: 'Assistant Registrar B',
    parties: [{ role: 'Claimant', name: 'Tan', representation: 'Firm A' },
      { role: 'Defendant', name: 'Lim Trading', representation: 'Firm B' }],
    lawyers: { a: 'Claimant', b: 'Defendant' },
    submissions: [
      { id: 'civil-claim', title: 'Claimant’s written submissions', filedOn: '2026-12-01' },
      { id: 'civil-reply', title: 'Defendant’s submissions in reply', filedOn: '2026-12-03' },
    ] },
  { id: 'criminal', area: 'criminal', areaLabel: 'Criminal', name: 'PP v Ong', number: 'SC-000000-2026',
    court: 'State Courts', venue: 'State Courts, State Court Towers, Court 4C', judicialOfficer: 'District Judge A',
    chargeNumber: 'DAC-900000-2026', offence: 'Cheating, Penal Code 1871 s 420',
    parties: [{ role: 'Prosecution', name: 'PP', representation: 'Public Prosecutor' },
      { role: 'Accused', name: 'Ong', representation: 'Firm A' }],
    lawyers: { a: 'Accused' }, prosecutor: DPP.id,
    submissions: [
      { id: 'ong-prosecution', title: 'Prosecution’s written submissions', filedOn: '2026-12-02' },
      { id: 'ong-defence', title: 'Defence mitigation plea', filedOn: '2026-12-04' },
    ] },
  { id: 'family', area: 'family', areaLabel: 'Family', name: 'XYA v XYB', number: 'FC/D 000/2026',
    court: 'Family Justice Courts', venue: 'Family Justice Courts, Mediation Room 2', judicialOfficer: 'District Judge C',
    parties: [{ role: 'Applicant', name: 'XYA', representation: 'Firm A' },
      { role: 'Respondent', name: 'XYB', representation: 'Firm B' }],
    lawyers: { a: 'Applicant', b: 'Respondent' },
    submissions: [
      { id: 'family-applicant', title: 'Applicant’s mediation summary', filedOn: '2026-12-01' },
      { id: 'family-respondent', title: 'Respondent’s position for mediation', filedOn: '2026-12-03' },
    ] },
  { id: 'koh', area: 'criminal', areaLabel: 'Criminal', name: 'PP v Koh', number: 'SC-000001-2026',
    court: 'State Courts', venue: COURT_4C, judicialOfficer: 'District Judge D',
    chargeNumber: 'DAC-900001-2026', offence: 'Cheating, Penal Code 1871 s 420',
    parties: [{ role: 'Prosecution', name: 'PP', representation: 'Public Prosecutor' },
      { role: 'Accused', name: 'Koh', representation: 'Firm A' }],
    lawyers: { a: 'Accused' }, prosecutor: DPP.id,
    submissions: [{ id: 'koh-prosecution', title: 'Prosecution’s written submissions', filedOn: '2026-12-03' }] },
  { id: 'neo', area: 'criminal', areaLabel: 'Criminal', name: 'PP v Neo', number: 'SC-000002-2026',
    court: 'State Courts', venue: COURT_7B, judicialOfficer: 'District Judge A',
    parties: [{ role: 'Prosecution', name: 'PP', representation: 'Public Prosecutor' },
      { role: 'Accused', name: 'Neo', representation: 'Self-Representation' }],
    selfRepresented: true, lawyers: {}, prosecutor: DPP.id, submissions: [] },
];

// Dates already on the court record when the demo starts.
const EVENTS = [
  { id: 'e1', caseId: 'civil', kind: 'hearing', title: 'Case conference', date: '2027-01-12', start: '10:00', end: '10:30',
    hearingType: 'Case Conference (OC)', venue: CASES[0].venue, judicialOfficer: CASES[0].judicialOfficer,
    lastUpdated: '2026-11-20T02:00:00Z',
    history: [{ on: '2026-11-20', text: 'Fixed by the court.' }] },
  { id: 'e2', caseId: 'criminal', kind: 'hearing', title: 'Mention', date: '2026-12-16', start: '09:30', end: '10:00',
    hearingType: 'Criminal - Mention (Plead Guilty)', venue: 'State Courts, State Court Towers, Court 7B',
    judicialOfficer: CASES[1].judicialOfficer, lastUpdated: '2026-11-25T01:30:00Z',
    history: [{ on: '2026-11-25', text: 'Fixed by the court.' }] },
  { id: 'e3', caseId: 'family', kind: 'hearing', title: 'Mediation', date: '2026-12-21', start: '10:00', end: '11:00',
    hearingType: 'FDR (CFRC) Mediation', venue: CASES[2].venue, judicialOfficer: CASES[2].judicialOfficer,
    lastUpdated: '2026-11-27T02:00:00Z',
    history: [{ on: '2026-11-27', text: 'Fixed by the court.' }] },
  ...[
    ['today-ong', 'criminal', COURT_7B, 'District Judge A'],
    ['today-koh', 'koh', COURT_4C, 'District Judge D'],
    ['today-neo', 'neo', COURT_7B, 'District Judge A'],
  ].map(([id, caseId, venue, judicialOfficer]) => ({
    id, caseId, venue, judicialOfficer, kind: 'hearing', title: 'Mention', hearingType: MENTION,
    date: DEMO_TODAY, start: '09:30', end: '09:35', lastUpdated: '2026-11-27T02:00:00Z',
    source: { docTitle: 'Hearing notice', docDate: '2026-11-27', docDateShort: 'Fri 27 Nov 2026',
      text: 'The mention is fixed for Monday 7 December 2026 at 9.30 am in ' + venue.split(', ').at(-1) + '.', spans: [] },
    history: [{ on: '2026-11-27', text: 'Fixed by the court.' }],
  })),
];

// Other listings in the same room, with no case identifiers or party names.
const COURT_LIST = [
  { venue: CASES[1].venue, judicialOfficer: CASES[1].judicialOfficer, date: '2026-12-09', start: '14:00', hearingType: PLEA },
  { venue: CASES[1].venue, judicialOfficer: CASES[1].judicialOfficer, date: '2026-12-09', start: '15:00', hearingType: MENTION },
  { venue: CASES[0].venue, judicialOfficer: CASES[0].judicialOfficer, date: '2027-01-14', start: '10:30', hearingType: 'Case Conference (OC)' },
  { venue: CASES[2].venue, judicialOfficer: CASES[2].judicialOfficer, date: '2026-12-21', start: '11:00', hearingType: 'FDR (CFRC) Mediation' },
];

// Ordinary fixtures live only in the courtroom list. Linked fixtures also live on the court record.
const ROOM_LISTS = [
  { id: '7B', venue: COURT_7B, judicialOfficer: 'District Judge A', start: '09:30', caseBase: 100,
    fixtures: [MENTION, PTC, PLEA, MENTION, MENTION, 'today-ong', PLEA, MENTION, 'today-neo', PTC, MENTION, MENTION, PLEA, MENTION] },
  { id: '4C', venue: COURT_4C, judicialOfficer: 'District Judge D', start: '09:30', caseBase: 200,
    fixtures: [PLEA, MENTION, 'today-koh', PTC, MENTION, PLEA, MENTION, PTC, MENTION, MENTION, PLEA, MENTION, PTC, MENTION] },
];

// Each row gives fixed dates with ordinary morning and afternoon commitments, then days blocked out in full.
const OFFICER_AVAILABILITY = {
  'District Judge A': {
    days: ['2026-12-08', '2026-12-10', '2026-12-14', '2026-12-16', '2026-12-21', '2027-01-05', '2027-01-08', '2027-01-12', '2027-01-19', '2027-01-26'],
    windows: [['08:45', '09:15'], ['10:15', '11:25'], ['14:00', '15:15']],
    unavailable: ['2026-12-17', '2026-12-25', '2027-01-01', '2027-01-15'],
  },
  'Assistant Registrar B': {
    days: ['2026-12-07', '2026-12-09', '2026-12-15', '2026-12-22', '2027-01-06', '2027-01-12', '2027-01-19', '2027-01-27'],
    windows: [['09:00', '09:45'], ['11:00', '11:45'], ['14:30', '15:30']],
    unavailable: ['2026-12-23', '2026-12-25', '2027-01-01', '2027-01-20'],
  },
  'District Judge C': {
    days: ['2026-12-08', '2026-12-15', '2026-12-21', '2026-12-29', '2027-01-04', '2027-01-11', '2027-01-18', '2027-01-25'],
    windows: [['09:00', '09:45'], ['11:30', '12:00'], ['14:00', '15:30']],
    unavailable: ['2026-12-24', '2026-12-25', '2027-01-01', '2027-01-08'],
  },
  'District Judge D': {
    days: ['2026-12-09', '2026-12-11', '2026-12-16', '2026-12-22', '2027-01-05', '2027-01-13', '2027-01-21', '2027-01-27'],
    windows: [['09:30', '10:15'], ['11:00', '11:30'], ['14:00', '15:00']],
    unavailable: ['2026-12-18', '2026-12-25', '2027-01-01', '2027-01-22'],
  },
};

const COUNSEL_AVAILABILITY = {
  a: {
    fixtures: [
      ['2026-12-08', '09:30', '12:15'], ['2026-12-09', '14:00', '15:30'], ['2026-12-10', '09:00', '12:30'],
      ['2026-12-10', '14:00', '16:45'], ['2026-12-16', '11:00', '12:00'], ['2026-12-22', '14:30', '16:15'],
      ['2027-01-05', '09:00', '12:00'], ['2027-01-14', '14:00', '16:30'], ['2027-01-19', '09:00', '12:30'],
      ['2027-01-19', '14:00', '16:45'], ['2027-01-27', '14:00', '15:45'],
    ],
    unavailable: ['2026-12-18', '2026-12-25', '2027-01-01', '2027-01-22'],
  },
  b: {
    fixtures: [
      ['2026-12-11', '09:00', '12:00'], ['2026-12-17', '14:00', '16:30'], ['2026-12-28', '09:00', '12:30'],
      ['2026-12-28', '14:00', '16:45'], ['2027-01-07', '09:00', '10:30'], ['2027-01-15', '14:00', '16:30'],
      ['2027-01-26', '09:00', '12:30'], ['2027-01-26', '14:00', '16:30'],
    ],
    unavailable: ['2026-12-25', '2027-01-01', '2027-01-18', '2027-01-19', '2027-01-20', '2027-01-21', '2027-01-22'],
  },
  'dpp-a': {
    fixtures: [
      ['2026-12-08', '08:30', '12:00'], ['2026-12-14', '14:00', '16:30'], ['2026-12-17', '09:00', '12:30'],
      ['2026-12-17', '14:00', '16:30'], ['2026-12-22', '09:00', '11:00'], ['2027-01-08', '14:15', '16:30'],
      ['2027-01-18', '09:00', '12:30'], ['2027-01-18', '14:00', '16:30'], ['2027-01-26', '09:15', '10:45'],
    ],
    unavailable: ['2026-12-25', '2027-01-01', '2027-01-13'],
  },
};

const COURT_CLOSURES = ['2026-12-25', '2027-01-01'];

// Directions given but not yet confirmed by the judicial officer.
const DIRECTIONS = [
  { id: 'd1', caseId: 'civil', docTitle: 'Written order', docDate: '2026-12-04',
    text: 'The Defendant shall file and serve the Defence within 5 working days of this order.' },
  // Transcript excerpts carry the talk around the direction, as a real one would.
  // The patterns pick out the one sentence that fixes a date.
  { id: 'd2', caseId: 'criminal', docTitle: 'Hearing transcript', docDate: '2026-12-07',
    text: 'Court: Are parties ready to take trial dates?\n' +
      'DPP: Not yet, Your Honour. We are finalising our witness list.\n' +
      'Court: Very well. The pre-trial conference is fixed for 9 December 2026 at 2.30 pm. Parties are to attend.' },
  { id: 'd3', caseId: 'civil', docTitle: 'Hearing transcript', docDate: '2026-12-07',
    text: 'Claimant\'s counsel: Your Honour, I am before another court on the morning of 12 January.\n' +
      'Court: Any objection to a short adjournment?\n' +
      'Defendant\'s counsel: None, Your Honour.\n' +
      'Court: The case conference fixed for 12 January 2027 is refixed to 14 January 2027 at 10 am.' },
  { id: 'd4', caseId: 'family', docTitle: 'Written order', docDate: '2026-12-03',
    text: 'The Respondent shall file an affidavit in reply within 14 days after service of this order.' },
  { id: 'd5', caseId: 'koh', docTitle: 'Hearing transcript', docDate: DEMO_TODAY,
    text: 'Court: The mention fixed for 7 December 2026 is refixed to 7 December 2026 at 10 am in Court 4C.' },
];

module.exports = { DEMO_TODAY, LAWYERS, COUNSEL, CASES, EVENTS, DIRECTIONS, COURT_LIST, ROOM_LISTS,
  OFFICER_AVAILABILITY, COUNSEL_AVAILABILITY, COURT_CLOSURES };
