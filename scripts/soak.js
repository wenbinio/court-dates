'use strict';
// Soak test: runs the server under steady use for a set time and checks that
// it stays correct. Run with: node scripts/soak.js [minutes]
//
// It starts its own server, opens several demos, and in each one keeps four
// simulated lawyer pages connected (two per lawyer). It then publishes,
// changes and vacates dates, takes the calendar service down and up, and
// keeps checking two things:
//   - every connected page ends up showing exactly what the court record holds
//   - nothing the server returns is an unexpected error
// At the end it prints delivery times and memory use.

const { createServer } = require('../server/index');
const { digestOf } = require('../server/store');

const MINUTES = Number(process.argv[2]) || 2;
const DEMOS = 3;
const ACTION_EVERY_MS = 400;
const CHECK_EVERY_MS = 15000;

const TEXTS = [
  ['civil', 'The Claimant is to file and serve its list of documents by 18 December 2026.'],
  ['civil', 'The Defendant shall file its reply within 5 days of this order.'],
  ['civil', 'The Claimant shall file its affidavit of evidence-in-chief within 18 days of this order.'],
  ['family', 'Court: The hearing is fixed for 20 January 2027 at 10 am. The Applicant shall file a reply affidavit within 14 days of this order.'],
  ['family', 'The Respondent shall file an affidavit in reply within 14 days after service of this order.'],
  ['criminal', 'Court: The pre-trial conference is fixed for 9 December 2026 at 2.30 pm.'],
  ['criminal', 'The Prosecution shall file its list of witnesses within 14 days of this order.'],
  ['civil', 'Parties are to write in with their positions shortly.'],
];

const stats = { actions: 0, published: 0, refused: 0, errors: [], checks: 0, mismatches: 0, outages: 0, acks: 0 };
let base = '';
let stopping = false;

function rand(n) { return Math.floor(Math.random() * n); }
function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

async function call(method, path, body) {
  const r = await fetch(base + path, body === undefined ? { method } : {
    method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const type = r.headers.get('content-type') || '';
  const data = type.includes('json') ? await r.json() : await r.text();
  if ((r.status >= 500 && r.status !== 503) || r.status === 429) stats.errors.push(method + ' ' + path + ' -> ' + r.status);
  return { status: r.status, body: data };
}

// One simulated lawyer page: holds a stream open, and on each update fetches
// the state and confirms it, as the real page does.
class Page {
  constructor(code, who, n) {
    this.code = code;
    this.who = who;
    this.id = 'soak-' + who + '-' + n + '-' + Math.random().toString(36).slice(2, 8);
    this.state = null;
    this.root = '/api/s/' + code + '/lawyer/' + who;
    this.run();
    this.pinger = setInterval(() => this.ping(), 5000);
  }

  report() {
    return 'client=' + this.id + (this.state ? '&have=' + this.state.version + '&digest=' + digestOf(this.state.events) : '') + '&label=Soak';
  }

  async refresh() {
    const r = await call('GET', this.root + '/state?' + this.report());
    if (r.status !== 200) return;
    this.state = r.body;
    await call('POST', this.root + '/ack', { client: this.id, version: this.state.version, label: 'Soak', digest: digestOf(this.state.events) });
    stats.acks += 1;
  }

  async ping() {
    if (stopping) return;
    try {
      const r = await call('GET', this.root + '/ping?' + this.report());
      if (r.status === 200 && (!this.state || r.body.version !== this.state.version)) await this.refresh();
    } catch (e) { /* the server is closing */ }
  }

  async run() {
    while (!stopping) {
      try {
        const r = await fetch(base + this.root + '/stream?' + this.report());
        if (r.status !== 200) { await r.arrayBuffer(); await sleep(1000); continue; }
        const reader = r.body.getReader();
        const dec = new TextDecoder();
        let buf = '';
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          buf += dec.decode(value, { stream: true });
          let i;
          while ((i = buf.indexOf('\n\n')) >= 0) {
            const block = buf.slice(0, i);
            buf = buf.slice(i + 2);
            if (/^event: (hello|update)$/m.test(block)) {
              const v = JSON.parse(/^data: (.+)$/m.exec(block)[1]).version;
              if (!this.state || v !== this.state.version) await this.refresh();
            }
          }
        }
      } catch (e) {
        if (!stopping) await sleep(500);
      }
    }
  }
}

async function act(code) {
  stats.actions += 1;
  const root = '/api/s/' + code;
  const roll = rand(100);
  const judge = (await call('GET', root + '/judge')).body;

  if (roll < 35) {
    // Read a new direction, confirm what was found, publish if it can be.
    const [caseId, text] = TEXTS[rand(TEXTS.length)];
    const r = await call('POST', root + '/judge/directions', { caseId, text, docTitle: rand(2) ? 'Written order' : 'Hearing transcript' });
    if (r.status !== 200) { stats.refused += 1; return; }
    for (const d of r.body.directions.filter((x) => x.added)) {
      await call('POST', root + '/judge/directions/' + d.id + '/confirm-all');
      const p = await call('POST', root + '/judge/directions/' + d.id + '/publish');
      if (p.status === 200) stats.published += 1;
      else { stats.refused += 1; await call('POST', root + '/judge/directions/' + d.id + '/dismiss'); }
    }
  } else if (roll < 65) {
    // Move a date that is on the record.
    const dated = judge.events.filter((e) => e.date && e.status === 'published');
    if (!dated.length) return;
    const e = dated[rand(dated.length)];
    const day = String(1 + rand(28)).padStart(2, '0');
    const r = await call('POST', root + '/judge/events/' + e.id + '/change', { date: '2027-0' + (1 + rand(6)) + '-' + day, time: e.kind === 'hearing' ? '1' + rand(7) + ':00' : '' });
    if (r.status === 200) stats.published += 1; else stats.refused += 1;
  } else if (roll < 75) {
    // Record service for a pending deadline.
    const waiting = judge.events.filter((e) => e.awaiting);
    if (!waiting.length) return;
    const r = await call('POST', root + '/judge/events/' + waiting[0].id + '/trigger', { date: '2026-12-' + String(7 + rand(20)).padStart(2, '0') });
    if (r.status === 200) stats.published += 1; else stats.refused += 1;
  } else if (roll < 80) {
    // Vacate a hearing.
    const hearings = judge.events.filter((e) => e.kind === 'hearing' && e.status === 'published');
    if (hearings.length < 3) return;
    const r = await call('POST', root + '/judge/events/' + hearings[rand(hearings.length)].id + '/vacate');
    if (r.status === 200) stats.published += 1; else stats.refused += 1;
  } else if (roll < 86) {
    // A short outage, with a publish in the middle of it.
    stats.outages += 1;
    await call('POST', root + '/outage', { down: true });
    await sleep(1500);
    const dated = judge.events.filter((e) => e.date && e.status === 'published');
    if (dated.length) {
      const r = await call('POST', root + '/judge/events/' + dated[0].id + '/change', { date: '2027-07-' + String(1 + rand(28)).padStart(2, '0'), time: dated[0].start || '' });
      if (r.status === 200) stats.published += 1;
    }
    await sleep(1500);
    await call('POST', root + '/outage', { down: false });
  } else if (roll < 90) {
    await call('POST', root + '/speedtest', { n: 5 });
  } else if (roll < 92 && judge.events.length > 120) {
    // The record is nearly full: start this demo again, as a visitor would.
    await call('POST', root + '/reset');
  } else {
    // Read-only traffic.
    await call('GET', root + '/status');
    await call('GET', root + '/log.csv');
    await call('GET', root + '/lawyer/a/feed.ics');
  }
}

// After things settle, every connected page must match the court record.
async function check(codes, pages) {
  await sleep(2500);
  for (const code of codes) {
    const status = (await call('GET', '/api/s/' + code + '/status')).body;
    if (status.down) continue;
    stats.checks += 1;
    for (const who of ['a', 'b']) {
      const truth = (await call('GET', '/api/s/' + code + '/lawyer/' + who + '/state')).body;
      const want = digestOf(truth.events);
      for (const page of pages.filter((p) => p.code === code && p.who === who)) {
        const have = page.state ? digestOf(page.state.events) : 'none';
        if (have !== want) {
          // Give a page that is mid-refresh one more moment before calling it a mismatch.
          await sleep(1500);
          const again = (await call('GET', '/api/s/' + code + '/lawyer/' + who + '/state')).body;
          if (!page.state || digestOf(page.state.events) !== digestOf(again.events)) {
            stats.mismatches += 1;
            stats.errors.push('mismatch in ' + code + ' for lawyer ' + who + ' page ' + page.id);
          }
        }
      }
    }
  }
}

function summary(codes, started, memStart) {
  return Promise.all(codes.map((c) => call('GET', '/api/s/' + c + '/status'))).then((all) => {
    const delays = [];
    let notDelivered = 0;
    let logged = 0;
    for (const s of all) {
      logged += s.body.log.length;
      notDelivered += s.body.stats.notDelivered;
      for (const e of s.body.log) for (const who of Object.keys(e.per)) if (e.per[who].delayMs !== null) delays.push(e.per[who].delayMs);
    }
    delays.sort((x, y) => x - y);
    const pick = (q) => (delays.length ? delays[Math.min(delays.length - 1, Math.floor(delays.length * q))] : null);
    const mem = process.memoryUsage();
    return {
      minutes: Math.round((Date.now() - started) / 6000) / 10,
      demos: codes.length,
      pagesConnected: codes.length * 4,
      actions: stats.actions,
      published: stats.published,
      refusedByRules: stats.refused,
      outages: stats.outages,
      pageConfirmations: stats.acks,
      consistencyChecks: stats.checks,
      mismatches: stats.mismatches,
      unexpectedErrors: stats.errors.length,
      firstErrors: stats.errors.slice(0, 5),
      lastLogWindow: { entries: logged, deliveries: delays.length, notDelivered, medianMs: pick(0.5), p95Ms: pick(0.95), slowestMs: pick(1) },
      memoryMb: { rssStart: Math.round(memStart.rss / 1e6), rssEnd: Math.round(mem.rss / 1e6), heapStart: Math.round(memStart.heapUsed / 1e6), heapEnd: Math.round(mem.heapUsed / 1e6) },
    };
  });
}

async function main() {
  // Every simulated page shares one address, so the per-address limit is lifted for the test.
  const server = createServer({ rateMax: Infinity });
  await new Promise((r) => server.listen(0, r));
  base = 'http://127.0.0.1:' + server.address().port;
  const codes = Array.from({ length: DEMOS }, (_, i) => 'soak' + i + Math.random().toString(36).slice(2, 8));
  const pages = [];
  for (const code of codes) for (const who of ['a', 'b']) for (const n of [1, 2]) pages.push(new Page(code, who, n));
  await sleep(1000);

  const started = Date.now();
  const memStart = process.memoryUsage();
  const end = started + MINUTES * 60000;
  let nextCheck = started + CHECK_EVERY_MS;
  let nextNote = started + 60000;
  console.log('Soak test: ' + MINUTES + ' minutes, ' + DEMOS + ' demos, ' + pages.length + ' pages.');

  while (Date.now() < end) {
    try { await act(codes[rand(codes.length)]); } catch (e) { stats.errors.push('action threw: ' + e.message); }
    if (Date.now() >= nextCheck) {
      try { await check(codes, pages); } catch (e) { stats.errors.push('check threw: ' + e.message); }
      nextCheck = Date.now() + CHECK_EVERY_MS;
    }
    if (Date.now() >= nextNote) {
      console.log(Math.round((Date.now() - started) / 60000) + ' min: ' + stats.actions + ' actions, ' + stats.published + ' published, ' +
        stats.mismatches + ' mismatches, ' + stats.errors.length + ' errors, heap ' + Math.round(process.memoryUsage().heapUsed / 1e6) + ' MB');
      nextNote = Date.now() + 60000;
    }
    await sleep(ACTION_EVERY_MS);
  }

  // Leave every demo up, settle, and take the final reading.
  for (const code of codes) await call('POST', '/api/s/' + code + '/outage', { down: false });
  await check(codes, pages);
  const result = await summary(codes, started, memStart);
  stopping = true;
  for (const p of pages) clearInterval(p.pinger);
  server.closeAllConnections();
  await new Promise((r) => server.close(r));
  console.log(JSON.stringify(result, null, 2));
  process.exit(result.mismatches || result.unexpectedErrors ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
