'use strict';
// One Node program: serves the pages, holds each visitor's sandbox in memory,
// and pushes court-record changes to open lawyer pages.

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const store = require('./store');
const ics = require('./ics');
const live = require('./live');

const PUBLIC = path.join(__dirname, '..', 'public');
const MAX_SANDBOXES = 300;
const MAX_STREAMS_PER_SANDBOX = 30;
const SANDBOX_TTL_MS = 24 * 60 * 60 * 1000;
const IDLE_BEFORE_EVICT_MS = 2 * 60 * 1000;
const KEEPALIVE_MS = 20000;
const RATE_WINDOW_MS = 60 * 1000;
// Requests allowed per address per minute. One open demo desk makes about 110
// a minute, and a class may share one address, so the default is generous.
let rateMax = Number(process.env.RATE_MAX) || 6000;
// App hosts put a proxy in front of the program and pass the caller's address
// in X-Forwarded-For. Set TRUST_PROXY=1 there; leave it unset when run directly.
const TRUST_PROXY = process.env.TRUST_PROXY === '1';
const SPEED_TEST_GAP_MS = 400;

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml', '.ico': 'image/x-icon',
  '.png': 'image/png', '.webmanifest': 'application/manifest+json; charset=utf-8',
};

const PAGES = { '': 'desk.html', judge: 'judge.html', status: 'status.html', phone: 'phone.html', about: 'about.html',
  report: 'report.html', freebusy: 'freebusy.html', app: 'app.html', 'court-list': 'court-list.html' };

// Files served from the site root rather than /assets.
const ROOT_FILES = { '/sw.js': 'sw.js', '/favicon.ico': 'icon-32.png', '/manifest.webmanifest': 'manifest.webmanifest' };

const SECURITY = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'SAMEORIGIN',
};
const CSP = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; " +
  "connect-src 'self'; frame-src 'self'; frame-ancestors 'self'; base-uri 'none'; form-action 'self'";

const sandboxes = new Map();
const rate = new Map();

function newCode() {
  return crypto.randomBytes(5).toString('hex');
}

// Any well-formed code works, so a link still opens after the host restarts.
// When the server is full, room is made only by dropping a demo nobody has
// open and nobody has touched for a while. If every demo is in use, a new one
// is refused (null) so that a flood of new links cannot wipe a live demo.
function sandbox(code) {
  let sb = sandboxes.get(code);
  if (!sb) {
    if (sandboxes.size >= MAX_SANDBOXES) {
      const cutoff = Date.now() - IDLE_BEFORE_EVICT_MS;
      const idle = [...sandboxes.values()].filter((x) => x.clients.size === 0 && x.courtClients.size === 0 && x.touchedAt < cutoff)
        .sort((x, y) => x.touchedAt - y.touchedAt)[0];
      if (!idle) return null;
      sandboxes.delete(idle.code);
    }
    sb = store.createSandbox(code);
    sandboxes.set(code, sb);
  }
  sb.touchedAt = Date.now();
  return sb;
}

function closeStreams(sb) {
  for (const c of sb.clients.values()) c.res.end();
  sb.clients.clear();
}

function closeCourtStreams(sb) {
  for (const c of sb.courtClients) c.res.end();
  sb.courtClients.clear();
}

function send(req, res, status, body, headers) {
  const data = typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body).replace(/[<>&\u2028\u2029]/g,
    (char) => '\\u' + char.charCodeAt(0).toString(16).padStart(4, '0'));
  res.writeHead(status, Object.assign({
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  }, SECURITY, headers));
  res.end(req.method === 'HEAD' ? undefined : data);
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > 10000) { reject(new store.UserError('Request too large.')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try {
        const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        resolve(parsed && typeof parsed === 'object' ? parsed : {});
      } catch (e) { reject(new store.UserError('Bad request.')); }
    });
    req.on('error', reject);
  });
}

function serveFile(req, res, file, extraHeaders) {
  const full = path.join(PUBLIC, file);
  if (!full.startsWith(PUBLIC + path.sep)) return send(req, res, 404, { error: 'Not found.' });
  fs.readFile(full, (err, data) => {
    if (err) return send(req, res, 404, { error: 'Not found.' });
    const ext = path.extname(full);
    const headers = { 'Content-Type': TYPES[ext] || 'application/octet-stream', 'Cache-Control': 'no-cache', ...extraHeaders };
    if (ext === '.html') headers['Content-Security-Policy'] = CSP;
    if (file === 'sw.js') headers['Service-Worker-Allowed'] = '/';
    send(req, res, 200, data, headers);
  });
}

// The caller's address for the request limit. Behind a host's proxy the real
// address is the last entry of X-Forwarded-For, which the proxy itself adds;
// earlier entries are whatever the caller chose to send, so they are ignored.
function addressOf(req) {
  const fwd = req.headers['x-forwarded-for'];
  const last = typeof fwd === 'string' ? fwd.split(',').pop().trim() : '';
  const direct = req.socket.remoteAddress || 'unknown';
  // Only a proxy on this machine or a private network is believed.
  const viaProxy = /^(::ffff:)?(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)|^::1$|^f[cd]/i.test(direct);
  return viaProxy && TRUST_PROXY && last ? last : direct;
}

function overLimit(req) {
  const key = addressOf(req);
  const now = Date.now();
  let slot = rate.get(key);
  if (!slot || slot.resetAt <= now) {
    slot = { count: 0, resetAt: now + RATE_WINDOW_MS };
    rate.set(key, slot);
  }
  slot.count += 1;
  return slot.count > rateMax;
}

// Tell the affected lawyers' open pages that the record changed.
function broadcast(sb, result) {
  if (result.entry.caseId) notifyCourt(sb, 'record');
  if (sb.down) return;
  for (const c of sb.clients.values()) {
    if (result.lawyers.includes(c.lawyer) && !c.res.writableEnded) {
      c.res.write('event: update\ndata: ' + JSON.stringify({ version: sb.versions[c.lawyer], digest: store.digestFor(sb, c.lawyer) }) + '\n\n');
    }
  }
}

function writeEvent(client, name, payload) {
  client.res.write('event: ' + name + '\ndata: ' + JSON.stringify(payload) + '\n\n');
}

function notifyCourt(sb, kind = 'room') {
  for (const client of [...sb.courtClients, ...sb.clients.values()]) {
    if (client.res.writableEnded) continue;
    writeEvent(client, 'court', { kind });
    for (const note of sb.live.alerts) {
      if (note.serial <= client.estimateCursor || note.who !== client.actor) continue;
      const { id, caseId, caseName, eventId, room, previous, estimate } = note;
      writeEvent(client, 'estimate', { id, sender: 'Court Dates', caseId, caseName, eventId, room, previous, estimate });
    }
    client.estimateCursor = sb.live.serial;
  }
}

function openCourtStream(req, res, sb, actor) {
  if (sb.courtClients.size >= MAX_STREAMS_PER_SANDBOX) return send(req, res, 429, { error: 'Too many court pages are open.' });
  res.writeHead(200, Object.assign({
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-store, no-transform',
    'X-Accel-Buffering': 'no',
  }, SECURITY));
  res.write('retry: 3000\n\n');
  const client = { actor, res, estimateCursor: sb.live.serial };
  writeEvent(client, 'court', { kind: 'ready' });
  sb.courtClients.add(client);
  const timer = setInterval(() => {
    if (!res.writableEnded) res.write(': keep-alive\n\n');
  }, KEEPALIVE_MS);
  timer.unref();
  req.on('close', () => { clearInterval(timer); sb.courtClients.delete(client); });
}

function openStream(req, res, sb, who, clientId) {
  if (sb.clients.size >= MAX_STREAMS_PER_SANDBOX && !sb.clients.has(clientId)) {
    return send(req, res, 429, { error: 'Too many pages are open on this demo.' });
  }
  res.writeHead(200, Object.assign({
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-store, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  }, SECURITY));
  res.write('retry: 3000\n\n');
  res.write('event: hello\ndata: ' + JSON.stringify({ version: sb.versions[who], digest: store.digestFor(sb, who) }) + '\n\n');
  const old = sb.clients.get(clientId);
  if (old) old.res.end();
  const client = { lawyer: who, actor: who, res, estimateCursor: sb.live.serial };
  sb.clients.set(clientId, client);
  const timer = setInterval(() => { if (!res.writableEnded) res.write(': keep-alive\n\n'); }, KEEPALIVE_MS);
  timer.unref();
  req.on('close', () => {
    clearInterval(timer);
    if (sb.clients.get(clientId) === client) sb.clients.delete(clientId);
  });
}

// Publish a run of updates that change no dates, to measure delivery time.
function startSpeedTest(sb, n) {
  if (sb.speedTest && sb.speedTest.running) throw new store.UserError('Speed test already running.');
  if (sb.down) throw new store.UserError('Restore calendar service first.');
  const total = Math.min(Math.max(Math.floor(Number(n)) || 10, 1), 30);
  const test = { id: 't' + Date.now(), total, done: 0, running: true };
  sb.speedTest = test;
  store.audit(sb, 'Demo', 'Speed test started', total + ' updates');
  const step = () => {
    if (sandboxes.get(sb.code) !== sb || sb.speedTest !== test) return; // the demo was reset meanwhile
    test.done += 1;
    broadcast(sb, store.publishTest(sb, test.id, test.done, total));
    if (test.done < total) setTimeout(step, SPEED_TEST_GAP_MS).unref();
    else test.running = false;
  };
  setTimeout(step, 50).unref();
}

const DOWN = { error: 'calendar_service_down', message: 'Calendar service is down.' };

function hasDeskAccess(req, sb) {
  return (req.headers.cookie || '').split(';').some((cookie) => cookie.trim() === 'cd_desk=' + sb.deskToken);
}

function roomForDesk(sb, room) {
  const app = '/s/' + sb.code + '/app?';
  const partyAppUrl = app + 'party=' + sb.partyToken;
  const alerts = room.alerts.map(({ id, eventId, who, estimate }) => {
    const appUrl = (who === 'party' ? partyAppUrl : app + 'lawyer=' + who) + '&event=' + encodeURIComponent(eventId) + '&tab=matter';
    return { id, eventId, recipient: who, estimate, appUrl, message: 'Court Dates. Est. ' + store.time12(estimate).toUpperCase() + '. ' + appUrl };
  });
  return { ...room, alerts, partyAppUrl };
}

async function api(req, res, parts, query) {
  // parts: ['api', 's', code, ...rest]
  const code = parts[2];
  if (parts[1] !== 's' || !/^[a-z0-9]{6,16}$/.test(code || '')) return send(req, res, 404, { error: 'Not found.' });
  const sb = sandbox(code);
  if (!sb) return send(req, res, 503, { error: 'Demo full. Try again in a few minutes.' }, { 'Retry-After': '120' });
  const rest = parts.slice(3);
  const method = req.method;
  const desk = hasDeskAccess(req, sb);
  const view = () => send(req, res, 200, store.judgeView(sb, desk));
  const requireDesk = () => send(req, res, 403, { error: 'Open the judge’s desk first.' });

  if (method === 'GET' && rest[0] === 'court-stream') {
    const actor = query.get('party') === sb.partyToken ? 'party' : store.own(store.LAWYERS, query.get('lawyer'))?.id;
    return openCourtStream(req, res, sb, actor);
  }
  const actor = rest[0] === 'lawyer' ? store.own(store.LAWYERS, rest[1])?.id
    : rest[0] === 'party' && rest[1] === sb.partyToken ? 'party' : null;
  if (rest[0] === 'party' && !actor) return send(req, res, 403, { error: 'Link unavailable.' });
  if (actor) {
    if (method === 'GET' && rest[2] === 'officer' && rest.length === 4) {
      const calendar = store.officerCalendar(sb, actor, rest[3], query.get('from'), query.get('to'));
      return calendar ? send(req, res, 200, calendar) : send(req, res, 403, { error: 'Calendar unavailable.' });
    }
    if (method === 'GET' && rest[2] === 'app' && rest.length === 3) return send(req, res, 200, store.courtAppView(sb, actor));
    if (method === 'POST' && rest[2] === 'engaged' && rest.length === 3) {
      const body = await readJson(req);
      if (typeof body.target !== 'string' || typeof body.source !== 'string') throw new live.CourtListError('Choose two matters.');
      live.engageElsewhere(sb, actor, body.target, body.source);
      notifyCourt(sb);
      return send(req, res, 200, store.courtAppView(sb, actor));
    }
  }

  // The lawyer's side: everything here stops when the calendar service is down.
  if (rest[0] === 'lawyer' && store.own(store.LAWYERS, rest[1])) {
    const who = rest[1];
    const clientId = String(query.get('client') || '').slice(0, 40);
    // A page that is closing says so; this works even during an outage.
    if (method === 'POST' && rest[2] === 'bye') {
      const body = await readJson(req);
      store.removePage(sb, String(body.client || '').slice(0, 40));
      return send(req, res, 200, { ok: true });
    }
    // A page counts as open from its first request, even one refused by an outage.
    store.touchPage(sb, who, clientId, { have: query.get('have'), digest: query.get('digest'), label: query.get('label') });
    if (sb.down) return send(req, res, 503, DOWN);
    if (method === 'GET' && rest[2] === 'state') return send(req, res, 200, store.lawyerView(sb, who));
    if (method === 'GET' && rest[2] === 'ping') return send(req, res, 200, { version: sb.versions[who], digest: store.digestFor(sb, who) });
    if (method === 'GET' && rest[2] === 'stream') return openStream(req, res, sb, who, clientId || newCode());
    if (method === 'GET' && rest[2] === 'feed.ics') {
      return send(req, res, 200, ics.feed(store.lawyerView(sb, who), code, Date.now(), sb.versions[who]), {
        'Content-Type': 'text/calendar; charset=utf-8',
        'Content-Disposition': 'inline; filename="court-dates-demo.ics"',
      });
    }
    if (method === 'POST' && rest[2] === 'ack') {
      const body = await readJson(req);
      store.ack(sb, who, String(body.client || '').slice(0, 40), Number(body.version) || 0,
        String(body.label || '').slice(0, 40), String(body.digest || '').slice(0, 16));
      return send(req, res, 200, { ok: true });
    }
    if (method === 'POST' && rest[2] === 'read') {
      store.markRead(sb, who);
      return send(req, res, 200, { ok: true });
    }
    return send(req, res, 404, { error: 'Not found.' });
  }

  // The court's side and the status page stay up during a calendar outage.
  if (method === 'GET' || method === 'HEAD') {
    if (rest[0] === 'judge' && rest.length === 1) return view();
    if (rest[0] === 'judge' && rest[1] === 'rooms' && rest.length === 3) {
      if (!desk) return requireDesk();
      const room = live.roomView(sb, rest[2]);
      return room ? send(req, res, 200, roomForDesk(sb, room))
        : send(req, res, 404, { error: 'No such room.' });
    }
    if (rest[0] === 'judge' && rest[1] === 'directions' && rest[3] === 'scheduling' && rest.length === 4) {
      if (!desk) return requireDesk();
      return send(req, res, 200, store.schedulingView(sb, rest[2], query.get('from'), query.get('to')));
    }
    if (rest[0] === 'status') return send(req, res, 200, store.statusView(sb));
    if (rest[0] === 'reference') return send(req, res, 200, store.referenceView());
    if (rest[0] === 'count') return send(req, res, 200, store.countView(Object.fromEntries(query)));
    if (rest[0] === 'log.csv') {
      return send(req, res, 200, store.logCsv(sb), {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': 'attachment; filename="court-dates-delivery-log.csv"',
      });
    }
    if (rest[0] === 'audit.csv') {
      return send(req, res, 200, store.auditCsv(sb, desk), {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': 'attachment; filename="court-dates-audit-trail.csv"',
      });
    }
  }

  if (method === 'POST') {
    const body = await readJson(req);
    if (rest[0] === 'judge' && rest[1] === 'rooms' && rest.length === 3) {
      if (!desk) return requireDesk();
      if (!live.controlRoom(sb, rest[2], body.action, body.number, body.absent === true)) {
        return send(req, res, 404, { error: 'No such room.' });
      }
      notifyCourt(sb);
      return send(req, res, 200, roomForDesk(sb, live.roomView(sb, rest[2])));
    }
    if (rest[0] === 'judge' && rest[1] === 'directions') {
      if (rest.length === 2) {
        const added = store.addDirection(sb, body);
        return send(req, res, 200, Object.assign(store.judgeView(sb, desk), { added }));
      }
      const id = rest[2];
      if (rest[3] === 'confirm') { store.confirmField(sb, id, body.key, body.confirmed !== false); return view(); }
      if (rest[3] === 'confirm-all') { store.confirmAll(sb, id); return view(); }
      if (rest[3] === 'field') { store.editField(sb, id, body.key, body.value); return view(); }
      if (rest[3] === 'dismiss') { store.dismissDirection(sb, id); return view(); }
      if (rest[3] === 'schedule' && rest.length === 4) {
        if (!desk) return requireDesk();
        store.chooseHearingSlot(sb, id, body.date, body.time);
        return view();
      }
      if (rest[3] === 'notes' && rest.length === 4) {
        if (!desk) return requireDesk();
        store.saveDirectionNotes(sb, id, body);
        return view();
      }
      if (rest[3] === 'publish') {
        const inlineNotes = Object.hasOwn(body, 'notes') || Object.hasOwn(body, 'submissionIds');
        if (inlineNotes && !desk) return requireDesk();
        broadcast(sb, store.publishDirection(sb, id, inlineNotes ? body : undefined));
        return view();
      }
    }
    if (rest[0] === 'judge' && rest[1] === 'events') {
      const id = rest[2];
      if (rest[3] === 'change') { broadcast(sb, store.changeEvent(sb, id, body.date, body.time)); return view(); }
      if (rest[3] === 'vacate') { broadcast(sb, store.vacate(sb, id)); return view(); }
      if (rest[3] === 'trigger') { broadcast(sb, store.recordTrigger(sb, id, body.date)); return view(); }
      if (rest[3] === 'notes' && rest.length === 4) {
        if (!desk) return requireDesk();
        const result = store.editEventNotes(sb, id, body);
        if (result) broadcast(sb, result);
        return view();
      }
    }
    if (rest[0] === 'outage') {
      store.setOutage(sb, body.down);
      if (sb.down) closeStreams(sb);
      return send(req, res, 200, store.statusView(sb));
    }
    if (rest[0] === 'speedtest') {
      startSpeedTest(sb, body.n);
      return send(req, res, 200, store.statusView(sb));
    }
    if (rest[0] === 'reset') {
      closeStreams(sb);
      closeCourtStreams(sb);
      const fresh = store.createSandbox(code);
      fresh.deskToken = sb.deskToken;
      sandboxes.set(code, fresh);
      return send(req, res, 200, { ok: true });
    }
  }
  return send(req, res, 404, { error: 'Not found.' });
}

async function handle(req, res) {
  const url = new URL(req.url, 'http://localhost');
  const parts = url.pathname.split('/').filter(Boolean);

  if (url.pathname === '/healthz') return send(req, res, 200, { ok: true });
  if (overLimit(req)) return send(req, res, 429, { error: 'Too many requests. Wait a minute.' }, { 'Retry-After': '60' });
  if (parts[0] === 'api') return api(req, res, parts, url.searchParams);
  if (req.method !== 'GET' && req.method !== 'HEAD') return send(req, res, 405, { error: 'Method not allowed.' });

  if (parts.length === 0) {
    res.writeHead(302, Object.assign({ Location: '/s/' + newCode(), 'Cache-Control': 'no-store' }, SECURITY));
    return res.end();
  }
  const rootFile = store.own(ROOT_FILES, url.pathname);
  if (rootFile) return serveFile(req, res, rootFile);
  if (parts[0] === 'assets' && parts.length === 2) return serveFile(req, res, parts[1]);
  if (parts[0] === 's' && /^[a-z0-9]{6,16}$/.test(parts[1] || '')) {
    if (parts.length === 4 && parts[2] === 'lawyer' && store.own(store.LAWYERS, parts[3])) return serveFile(req, res, 'lawyer.html');
    const page = store.own(PAGES, parts[2] || '');
    if (page && parts.length <= 3) {
      if (['desk.html', 'judge.html', 'court-list.html', 'report.html'].includes(page)) {
        const sb = sandbox(parts[1]);
        if (!sb) return send(req, res, 503, { error: 'Demo full. Try again in a few minutes.' }, { 'Retry-After': '120' });
        const cookie = 'cd_desk=' + sb.deskToken + '; Path=/api/s/' + parts[1] + '; HttpOnly; SameSite=Strict';
        return serveFile(req, res, page, { 'Set-Cookie': cookie, 'Cache-Control': 'no-store' });
      }
      return serveFile(req, res, page);
    }
  }
  return notFound(req, res);
}

function notFound(req, res) {
  fs.readFile(path.join(PUBLIC, 'missing.html'), (err, data) => {
    if (err) return send(req, res, 404, 'Not found.', { 'Content-Type': 'text/plain; charset=utf-8' });
    send(req, res, 404, data, { 'Content-Type': TYPES['.html'], 'Content-Security-Policy': CSP });
  });
}

// options.rateMax overrides the per-address request limit (tests use this).
function createServer(options) {
  if (options && options.rateMax) rateMax = options.rateMax;
  const server = http.createServer((req, res) => {
    handle(req, res).catch((err) => {
      if (err instanceof store.UserError || err instanceof live.CourtListError) return send(req, res, 400, { error: err.message });
      console.error(err);
      if (!res.headersSent) send(req, res, 500, { error: 'Something went wrong.' });
      else res.end();
    });
  });
  const sweep = setInterval(() => {
    const now = Date.now();
    for (const sb of sandboxes.values()) {
      if (sb.touchedAt < now - SANDBOX_TTL_MS) { closeStreams(sb); closeCourtStreams(sb); sandboxes.delete(sb.code); }
    }
    for (const [key, slot] of rate) if (slot.resetAt <= now) rate.delete(key);
  }, 60 * 1000);
  sweep.unref();
  server.on('close', () => {
    clearInterval(sweep);
    for (const sb of sandboxes.values()) { closeStreams(sb); closeCourtStreams(sb); }
    sandboxes.clear();
    rate.clear();
  });
  return server;
}

if (require.main === module) {
  const port = Number(process.env.PORT) || 3000;
  const server = createServer();
  server.on('error', (err) => {
    if (err.code === 'EADDRINUSE') {
      console.error('Port ' + port + ' is already in use. The demo may already be running: try http://localhost:' + port +
        ' in your browser, or close the other copy and start again.');
      process.exit(1);
    }
    throw err;
  });
  server.listen(port, () => console.log('Court Dates demo listening on port ' + port));
  // Hosts send SIGTERM before stopping the program; finish cleanly.
  for (const signal of ['SIGTERM', 'SIGINT']) {
    process.on(signal, () => {
      server.close(() => process.exit(0));
      server.closeAllConnections();
    });
  }
}

module.exports = { createServer };
