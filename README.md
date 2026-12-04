# Court Dates (proof of concept)

A demo of one idea: the judicial officer confirms a structured version of each direction, one cited rule computes the date, and every party's calendar updates from that single record, with a plain warning when an update cannot get through.

Everything in it is fictional. It is not a court system and has no connection to eLitigation, ICMS, iFAMS or Singpass.

A 70-second walkthrough: [docs/demo.mp4](docs/demo.mp4).

## Run it on your computer

It needs [Node.js](https://nodejs.org) 20 or newer and nothing else. There is nothing to install.

- **On Windows:** double-click `Start Court Dates.bat`. It starts the demo and opens it in your browser. Close the window to stop it.
- **In a terminal:**

  ```
  npm start
  ```

  Then open http://localhost:3000.

Each visit to that address starts a fresh demo with its own link.

## What to try

The first page is the demo desk: the judge's desk on the left, two lawyers' phones on the right, and the service status below. Five steps along the top tick off as you do them.

1. On the judge's desk, confirm each field of a direction, then press "Publish to parties". Both phones update and show an alert.
2. Tap a date on a phone to see how it was counted, the sentence it came from, and the rule cited.
3. Press "Take the calendar service down". Both phones warn within seconds.
4. Publish another direction while the service is down. The court record accepts it, and the delivery log shows "Not delivered".
5. Press "Restore the calendar service". The phones catch up, and the log shows the real delay.
6. Untick "Connected" under one phone, then publish. After 15 seconds that phone says it has not been updated, while the other shows the new date.

More to explore:

- **Fixing a hearing.** A hearing's Date or Time opens a picker showing when the courtroom, the judicial officer and counsel are busy, never why, and the next time everyone is free. A clash warns but never blocks: the button reads "Publish anyway".
- **Notes for parties.** Up to 1,000 characters, plus filed submissions to tick, sent with the publish. Calendars carry only a marker.
- **Court lists.** Each courtroom's list for the day: call next, stand down, done, live estimates, and counsel engaged in another courtroom.
- **The parties' app.** Today with live estimates, each matter's notes and the judge's free/busy calendar, and "In Court 4C, coming after" for counsel held up elsewhere.
- **Add a direction.** Type or paste your own words, or pick one of six examples. The same patterns read it.
- **Date calculator.** Count any period under the civil or family rule, without touching the court record.
- **Do the calendars match?** The status section compares what each phone shows with the court record, every 5 seconds.
- **Speed test.** Sends 10 updates that change no dates and times each delivery.
- **Month view, matters and alerts** on each phone.
- **Open on a real phone.** A QR code and link for a second device in the same demo.
- **Run report.** One printable page of what happened: accuracy, delivery times, the court record, the audit trail and the rules applied. Print it or save it as a PDF.
- **About this demo.** How the demo maps to the Foundation Note's five tests and to each step of its sequence diagram.

## The four sample directions

| Case | What it shows |
|---|---|
| Tan v Lim Trading (civil) | "within 5 working days of this order": counted to Fri 11 Dec 2026 |
| PP v Ong (criminal) | A transcript where one sentence fixes a hearing: a court-fixed date with no counting. Only Lawyer A is on this case. |
| Tan v Lim Trading (civil) | A transcript where a hearing is moved: "Court date changed." |
| XYA v XYB (family) | "within 14 days after service": the date stays pending until service is recorded |

The demo runs on a fixed date, Monday 7 December 2026, so the examples and screenshots repeat.

## Where the rules come from

- Civil: Rules of Court 2021, O. 3 r. 3 and O. 1 r. 3(1).
- Family: Family Justice (General) Rules 2024, P. 1 r. 6 and P. 1 r. 3(1).
- Criminal: Interpretation Act 1965, s. 50, because the Criminal Procedure Code 2010 and the Criminal Procedure Rules 2018 have no general rule for counting time. Saturdays count; only Sundays and public holidays are skipped. Section 50 is written for periods set by written law, and the app counts periods in court directions the same way. A period in working days is refused, as s. 50 does not define a working day.
- Public holidays for 2026 and 2027: Government Gazette Notifications No. 2258 and No. 3467.

The rules were read on Singapore Statutes Online on 29 Nov 2026 (civil, family) and 3 Dec 2026 (criminal), and are paraphrased in `server/rules.js`. Check them there before relying on any date.

## Put it on an app host

The app is one Node program with no database. It listens on the port given in `PORT`.

**Render** (a `render.yaml` is included):

1. Put this folder in a GitHub repository.
2. In Render, choose New, then Blueprint, and pick the repository.
3. Render reads `render.yaml` and starts the service. The link it gives you is the demo.

**Railway, Fly or any container host:** create a Node service from the repository, or build the included `Dockerfile`. The start command is `npm start` and the health check path is `/healthz`.

Three things to know about hosting:

- **Free plans sleep.** After a quiet spell the first visit can take up to a minute. Open the link yourself shortly before your professor does, or use a paid plan for the week.
- **A sleep or restart clears the demo.** Old links still open, with the sample cases back at the start.
- **Run one copy only.** Demos live in the program's memory, so two copies would not share them.

Settings, all optional:

| Variable | Meaning | Default |
|---|---|---|
| `PORT` | Port to listen on | 3000 |
| `RATE_MAX` | Requests allowed per address per minute | 6000 |
| `TRUST_PROXY` | Set to `1` on an app host, so the request limit counts each visitor separately. `render.yaml` sets it. Leave it unset on your own computer. | unset |

## How it was tested

```
npm test
```

runs the automated tests: the counting engine against worked examples and the gazetted holiday weekdays, the pattern rules, every route of the server, live push, the outage, the accuracy check, the limits, and the QR code maker (read back by a separate decoder).

```
node scripts/soak.js 30
```

runs a soak test for 30 minutes: three demos with twelve simulated lawyer pages, publishing, moving and vacating dates and taking the service down and up, while checking that every page ends up matching the court record.

The pages were also run by hand in a browser at desktop, tablet and phone sizes.

## Limits

- The outage is simulated inside one program. A real service would host the status page separately from the calendar service.
- Delivery time is measured from publishing to the lawyer's page confirming it shows the update. It includes the page's round trip to the server. On one computer that is a few milliseconds; over the internet expect more.
- The calendar feed link is a standard feed, but Google, Outlook and Apple refresh a subscribed feed every few hours. The lawyer page is the live copy. The feed carries one entry, "Court dates as of …", two days ahead; each refresh moves it on, so it reaches today, with an alert, only if the calendar stops updating. Not yet tried in a real calendar app.
- There is no real sign-in. The role picker stands in for Singpass.
- A real home-screen widget or live wallpaper needs an installed phone app. The lawyer page can be added to a phone's home screen as an icon and opens without a network.

## Layout

```
server/index.js      web server, routes, live push, limits
server/store.js      court record, publishing, delivery log, audit trail
server/extract.js    pattern rules that read a direction
server/counting.js   the counting engine
server/rules.js      counting rules with citations
server/holidays.js   gazetted public holidays
server/ics.js        calendar feed
server/seed.js       the fictional cases
public/              the pages, styles, icons, QR code maker, offline support
scripts/soak.js      soak test
scripts/make-icons.js  draws the app icon
test/                automated tests
docs/demo.mp4        the walkthrough video
CHANGELOG.md         what was built, in order
```
