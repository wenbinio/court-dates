# Changelog

Court Dates proof of concept. All work was done on 29 November 2026, except the two dated entries below.

## 4 December 2026

- Added hearing times, venues and judicial officers to the court record, phone calendars and calendar feed, with a new judge confirmation card for hearings and deadlines.

- Back end for judges' free/busy calendars, counsel busy times for scheduling, live court lists with estimates, "engaged elsewhere", 10-minute estimate alerts, notes and submissions (calendars carry only a marker), and an audit line when a hearing is fixed while counsel is busy; sample data now includes PP v Koh and PP v Neo, so three tests changed counts. No lobby screen.
- Front end for the above. Judge's desk (`public/judge.js`): a notes card on every direction (up to 1,000 characters, plus filed submissions to tick), saved as typed and sent with the publish; a busy warning on hearing cards, with "Publish anyway" in place of "Publish to parties" (a clash never blocks); and a date picker opened from a hearing's Date or Time, showing the month and the day for the courtroom, the judicial officer and counsel as busy or free, never why, with the next time everyone is free. New pages: `court-list` (one courtroom's list: call next, stand down, done, estimates, counsel engaged elsewhere, texts sent to people without the app; linked from the desk header) and `app` (the parties' app: Today with live estimates and push banners, Dates, and each matter with notes, submissions, the officer's free/busy calendar and "In Court 4C, coming after"). The lawyer calendar's "Open in Court Dates" row shows the notes marker. Styles in `public/styles.css` and `public/court.css`. 144 tests pass.

- Restyled in the SG Courts palette (`public/styles.css`): maroon buttons, navy headings and square navy tags, warm greys, smaller corners; warnings are maroon-edged panels. No court marks are used. The lawyer page keeps its iOS and Google calendar looks.
- Shortened the status page wording (`public/status.html`, `public/status.js`, `public/common.js`, three error messages in `server/index.js`); the judge desk's outage button now matches ("Stop calendar service", `public/desk.html`, `public/desk.js`). No logic changed; 109 tests pass.

## 3 December 2026

- The calendar feed carries a check entry, "Court dates as of Mon 7 Dec, 2:05 pm", two days ahead. Each refresh moves it on; if refreshes stop it reaches today and its alert says "Court dates not updated since …". Three tests added; 100 pass.
- Criminal periods are now counted under the Interpretation Act 1965, s. 50, read on Singapore Statutes Online that day. Saturdays count; Sundays and public holidays are skipped. A period in working days is still refused. A deadline on a day that is not a working day (now possible: a Saturday) counts down in days on the lawyer's page, not working days. Five tests that expected criminal counting to be refused were changed, and nine added; 109 pass.

## Where this stands (11:50)

The folder is complete and its 97 automated tests pass. Round 1 finished at 04:15. Rounds 2 and 3 ran from 04:15 to 05:20, when the usage limit was reached. Work resumed at 11:35 for a final pass, so the hours between were not spent improving it; only the 60-minute soak test ran through them.

**Final pass, 11:35 to 11:50**

- All 97 tests run again on the final code.
- `TRUST_PROXY=1` added to `render.yaml` and explained in the README, so the request limit counts each visitor separately on an app host.
- The demo desk checked once more in the browser: confirm, publish, both phones alerted in 4 to 5 ms, steps ticked, calendars matched.
- Every page, script, icon and download fetched once from the running server: all 32 served, and every link on every page resolves.
- Both phone styles looked at once more at phone size.
- A memory check: one demo run through 30,000 rounds of use stayed flat at 6 MB.
- A short soak test on the final code (result under "Soak tests" below).
- Reconnecting a phone, checked for the first time: untick "Connected", publish, tick it again. The phone caught up, the log showed its delivery 5.0 s late, and all five steps ticked.
- Month view to January 2028 and back, the run report, and both phone styles in dark mode, each opened once.
- "Run report" and "About this demo" now open in a new tab, so the desk and its phones stay live while you read them.
- Starting a second copy on a busy port now says so plainly.

## Changed on the lawyer screen you approved

You approved the stock-calendar list. Since then the lawyer page gained things you have not seen: a bold month title in the accent colour, a List/Month switch, a "Next deadline" line, an on-screen alert, public-holiday rows, and a per-matter view. Say if any should go.

## Round 3: independent code review (05:05 to 05:20)

A separate reviewer read all the code and found 15 problems. All 15 are fixed. Thirteen have an automated test in `test/review.test.js`. Two are browser-side and were checked by hand instead:

- **The request loop on the lawyer page.** Reproduced at 11:43 with all 30 connection slots of a demo held open: the page made 1 connection attempt and 3 check-ins in 10 seconds, where the reviewer had counted about 3,000 of each, and it still showed "Updated just now".
- **The fingerprint comparison in the page.** The server side is tested; the page's side was read, not exercised by a reset in the browser.

- **Reading directions.** A moved or vacated hearing whose old date carried a time such as "10.30 am" was read as a new hearing; fixed. A date with no year that has already passed is taken as next year. A date that does not exist is left blank. The party is the one told to act, and the hearing is the one named nearest the date. A hearing and a step in one sentence are both read. "Adjourned to" without the old date is no longer guessed at.
- **What a period runs from.** Service is recognised in its common wordings, a named start date is used, and any other trigger is left blank for a person, with "Another date" added to the editor.
- **Counting.** Periods over two years and out-of-range start dates are refused. A criminal deadline that runs from service is refused up front.
- **Lawyer page.** A tight request loop when the live connection was refused is gone. A page now also compares fingerprints, so a reset cannot leave it showing old dates under a matching version number.
- **Status.** A reloaded phone says goodbye, so it is not listed as silent. The status line now says "behind" or "not checking in" as the case is. The "see who misses it" step ticks when a phone is disconnected.
- **Hosting.** A made-up forwarded address no longer sidesteps the request limit. A flood of new links cannot wipe a live demo. Old directions and long histories no longer pile up in memory. Downloads are safe to open in a spreadsheet. Odd input is refused cleanly.
- **Judge's desk by keyboard.** After Save or Escape, focus returns to that field's Edit button.

Checked by hand in the browser this round: Edit and Save, "Another date", Dismiss, Change, Vacate, the service-bar switch, "Connected", the phone-style switch, Reset demo, and a keyboard-only run of confirm and edit.

**Soak tests.** A 30-minute run before these fixes made 2,540 actions, 1,894 publications and 158 outages across 12 simulated pages, with 297 consistency checks, 0 mismatches and 0 errors. A 60-minute run on the review-fixed code finished at 06:14: 5,096 actions, 3,824 publications and 315 outages, with 591 consistency checks, 0 mismatches and 0 errors. Memory held by the program rose from 67 MB to 239 MB over the hour (live data 12 MB to 48 MB), which is fine for a demo but has not been looked into. That run started before the last small fix (remembering pages that said goodbye), so it does not cover it. Two short runs on the final code at 11:36 do: 4 minutes and 2 minutes, together 428 publications and 28 outages, with 63 consistency checks, 0 mismatches and 0 errors.

## Round 2: made thorough (from 04:15)

### The judge's desk

- **Type in any direction.** "Add a direction" takes a case, a document type, a date and the words. The same pattern rules read it. Six worked examples are offered in a menu.
- **Several directions in one document.** A transcript with two directions becomes two items to confirm, each highlighted in the full text.
- **Three more patterns.** A step due by a named date (no counting), a hearing vacated, and numbers written as words ("seven days").
- **Nothing recognised.** Text the patterns cannot read becomes a blank form to fill in by hand; it is never guessed.
- **The pattern is named.** Each direction says which pattern matched it.
- **Confirm all and Dismiss.** Confirm every found field at once, or throw a direction away.
- **Caught before publishing.** Moving or vacating a hearing that is not on the record is refused with the reason. A fixed date that falls on a non-working day is pointed out.
- **Vacate.** A hearing can be vacated from the record table. It stays on the record, struck through.
- **Audit trail.** Every reading, confirmation, edit, publication and outage is listed with the time and who did it, and downloads as CSV.

- **Realistic transcripts.** The sample transcripts now carry the talk around the direction, and the patterns pick out the one sentence that fixes a date.
- **Date calculator.** Count any period under the civil or family rule without touching the court record.

### The lawyer's calendar

- **Matters.** Each matter lists all its dates, pending and vacated included.
- **Month view.** A month grid with a dot per court date, public holidays marked, and the chosen day's dates below.
- **Next deadline line.** "Next deadline: Defence due Fri 11 Dec, 4 working days", counted with the same holiday list.
- **Public holidays in the list**, so the days that do not count are in view.
- **On-screen alert** when the court adds, moves, sets or vacates a date. Tapping it opens the date.
- **Browser alerts** can be turned on under Calendars on a real device.
- **Works with no connection.** The page keeps a copy of the last dates on the device, opens without a network, and says "Not connected. Showing dates saved at 10:42."
- **Checks at once** when the phone wakes or the network returns.
- **Each date shows when it was last checked** against the court record, and how many working days are left.
- **Vacated hearings** show struck through.
- **Install to the home screen** with its own icon.

### Evidence for the paper

- **Accuracy check.** Every 5 seconds each lawyer page sends a fingerprint of the dates on its screen. The status page compares it with the court record and says "All 2 open calendars match the court record", or which page is behind or silent.
- **Speed test.** One button sends 10 updates that change no dates and times each delivery.
- **Statistics.** The delivery log shows the count, median, fastest and slowest delivery, and how many were not delivered.
- **Honest timing.** A page is timed only against updates published while it was already open, so a reload is not logged as a slow delivery.

- **Run report.** One printable page of a run: accuracy, delivery times, the court record, the audit trail and the rules applied. Save it as a PDF for an appendix.

### The demo desk

- **One page, one scroll bar.** The judge's desk scrolls with the page while the phones stay pinned beside it.
- **Service bar above the phones** with the outage switch and the "calendars match" line, so the switch and the phones are on screen together.
- **Steps tick off** as each is done.
- **QR code** for opening the lawyer page on a real phone in the same demo.
- **About page** that maps the demo to the Foundation Note's five tests and to each step of its sequence diagram, and lists what is real and what is a stand-in.
- **Phones stay light** on the desk so screenshots print; a real phone follows its own light or dark setting.

### Under the hood

- **Security headers** on every page, including a content policy that allows no inline script.
- **Limits** on requests per address, open pages per demo, waiting directions and text length.
- **Clean shutdown** when the host stops the program.
- **A proper "page not found" page.**
- **Double-click start on Windows** (`Start Court Dates.bat`) and a `Dockerfile` for container hosts.
- **Tests:** 71 automated tests, up from 34. The QR code maker is checked by a separate reader that decodes every size it can produce.
- **Soak test** (`scripts/soak.js`): simulated lawyer pages under steady use, checking that every page ends up matching the court record.

## Round 1: first working version (to 04:15)

- **Judge's desk.** Four sample directions with the matched words highlighted, fields to confirm or edit, and the counted date with its working.
- **Counting engine.** Rules of Court 2021 O. 3 r. 3 for civil and Family Justice (General) Rules 2024 P. 1 r. 6 for family, each with its citation. Public holidays for 2026 and 2027 from the Gazette. Criminal cases take court-fixed dates only.
- **Lawyer's calendar.** Stock-calendar look in Apple and Google styles, with the date detail, source sentence, rule and history.
- **Live push** to every lawyer on the case, and only to them.
- **Failure signals.** "Calendar service is down" within 5 seconds, and "Not updated since" after 15 seconds of silence.
- **Outage switch and delivery log**, with CSV download.
- **Pending deadlines** that run from service.
- **Calendar feed link** for Google, Outlook and Apple.
- **Demo desk** with both phones, the status strip and five things to try.
- **Deploy files** for an app host.

## Not done or not checked

- Not deployed. Hosting needs your own account.
- `render.yaml` has not been tried against Render.
- The calendar feed has not been opened in a real calendar app.
- Nothing has been tried on a real phone, including the QR code and home-screen install.
- `Start Court Dates.bat` and the `Dockerfile` have not been run.
- The run report's printed layout and browser alerts have not been checked.
- Whether `TRUST_PROXY=1` reads the right address behind Render's proxy. If it does not, the request limit acts as one shared cap of 6,000 a minute, which a demo will not reach.
- Exactly why memory rose from 67 MB to 239 MB during the hour-long soak test. A separate check ran one demo through 30,000 rounds of use and its memory stayed flat at 6 MB, with every list at its cap, so the court record itself does not grow without limit. The soak test runs the server and its twelve simulated pages in one program, so the rise includes the test's own pages. A 2-minute run already reached 195 MB, so the memory climbs early and levels off; it does not grow with the hour. I did not separate the server's share from the test's.
- The last few edits (keyboard focus on the judge's desk, the status wording) were checked in the browser but have no automated test.
- The rule citations and holiday list were read from the official sources by a research agent, not by me. Check them before submission.
