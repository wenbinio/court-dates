'use strict';
// Counting rules, one per practice area. Each was read on Singapore Statutes
// Online (civil and family as at 29 Nov 2026, criminal as at 3 Dec 2026) and is
// paraphrased here with its citation. A practice area with no verified rule is
// null: the app then accepts court-fixed dates for it and refuses to count.
//
// Fields used by counting.js:
//   startExcluded     why the day the period runs from is not counted
//   saturdayExcluded  false if Saturdays count (they do not under the court rules)
//   workingDays       what a working day is, or null if the rule does not say
//   noWorkingDays     the refusal shown for a period in working days when it does not
//   shortPeriodMax    periods of this many days or fewer skip excluded days
//   shortPeriod       the sentence shown when that applies
//   rollForward       the sentence shown when the last day is moved forward
//   scope             a sentence shown with every count, if the rule needs one

const civil = {
  id: 'roc2021',
  name: 'Rules of Court 2021',
  citation: 'Rules of Court 2021, O. 3 r. 3 and O. 1 r. 3(1)',
  sourceUrl: 'https://sso.agc.gov.sg/SL/SCJA1969-S914-2021',
  startExcluded: 'The period begins immediately after the date it runs from (O. 3 r. 3(3)).',
  workingDays: 'A working day is any day other than a Saturday, Sunday or public holiday (O. 1 r. 3(1)).',
  shortPeriodMax: 6,
  shortPeriod: 'The period is 6 days or less, so non-court days are excluded (O. 3 r. 3(6)).',
  rollForward: 'The last day is a non-court day, so the act is in time on the next day that is not one (O. 3 r. 3(7)).',
};

const family = {
  id: 'fjgr2024',
  name: 'Family Justice (General) Rules 2024',
  citation: 'Family Justice (General) Rules 2024, P. 1 r. 6 and P. 1 r. 3(1)',
  sourceUrl: 'https://sso.agc.gov.sg/SL/FJA2014-S720-2024',
  startExcluded: 'The period begins immediately after the date it runs from (P. 1 r. 6(3)).',
  workingDays: 'A working day is any day other than a Saturday, Sunday or public holiday (P. 1 r. 3(1)).',
  shortPeriodMax: 6,
  shortPeriod: 'The period is 6 days or less, so non-court days are excluded (P. 1 r. 6(6)).',
  rollForward: 'The last day is a non-court day, so the act is in time on the next working day (P. 1 r. 6(7)).',
};

// Neither the Criminal Procedure Code 2010 nor the Criminal Procedure Rules 2018
// has a general rule for counting time (both read 3 Dec 2026), so the one in the
// Interpretation Act applies. It differs from the court rules above in two ways:
// Saturdays count, and it speaks of periods set by written law. Periods in court
// directions are counted the same way, and the judge confirms each date.
const criminal = {
  id: 'ia1965',
  name: 'Interpretation Act 1965',
  citation: 'Interpretation Act 1965, s. 50',
  sourceUrl: 'https://sso.agc.gov.sg/Act/IA1965?ProvIds=pr50-',
  startExcluded: 'The day the period runs from is not counted (s. 50(a)).',
  saturdayExcluded: false,
  workingDays: null,
  noWorkingDays: 'Section 50 does not define a working day, so a period in working days is not counted. The judge enters the date instead.',
  shortPeriodMax: 6,
  shortPeriod: 'The period is 6 days or less, so Sundays and public holidays are not counted. Saturdays are (s. 50(d)).',
  rollForward: 'The last day is a Sunday or public holiday, so the period runs to the next day that is neither (s. 50(b)).',
  scope: 'Section 50 covers periods set by written law. Periods in court directions are counted the same way here.',
};

const RULES = { civil, family, criminal };

module.exports = { RULES };
