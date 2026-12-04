'use strict';
// The per-address request limit, tested on its own server so it cannot slow the other tests.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createServer } = require('../server/index');

test('an address that floods the server is told to wait, and the health check still answers', async () => {
  const server = createServer({ rateMax: 5 });
  await new Promise((r) => server.listen(0, r));
  const base = 'http://127.0.0.1:' + server.address().port;
  try {
    const seen = [];
    for (let i = 0; i < 8; i += 1) seen.push((await fetch(base + '/api/s/limit001/status')).status);
    assert.deepEqual(seen, [200, 200, 200, 200, 200, 429, 429, 429]);
    const refused = await fetch(base + '/api/s/limit001/status');
    assert.equal(refused.headers.get('retry-after'), '60');
    assert.equal((await fetch(base + '/healthz')).status, 200);
  } finally {
    createServer({ rateMax: 6000 }).close();
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
  }
});

test('when every demo slot is in use, a new demo is refused and live ones are untouched', async () => {
  const server = createServer({ rateMax: 100000 });
  await new Promise((r) => server.listen(0, r));
  const base = 'http://127.0.0.1:' + server.address().port;
  try {
    // Change one demo, then fill every slot with fresh ones.
    const changed = await fetch(base + '/api/s/keeper01/judge/events/e1/change', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ date: '2027-01-13', time: '10:00' }),
    });
    assert.equal(changed.status, 200);
    for (let i = 0; i < 299; i += 1) assert.equal((await fetch(base + '/api/s/filler' + String(i).padStart(4, '0') + '/status')).status, 200);
    const refused = await fetch(base + '/api/s/onemore001/status');
    assert.equal(refused.status, 503);
    assert.equal(refused.headers.get('retry-after'), '120');
    const kept = await (await fetch(base + '/api/s/keeper01/judge')).json();
    assert.equal(kept.events.find((e) => e.id === 'e1').date, '2027-01-13');
  } finally {
    createServer({ rateMax: 6000 }).close();
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
  }
});

test('a demo refuses more open pages than its limit', async () => {
  const server = createServer({ rateMax: 6000 });
  await new Promise((r) => server.listen(0, r));
  const base = 'http://127.0.0.1:' + server.address().port;
  const ctrl = new AbortController();
  try {
    const open = [];
    for (let i = 0; i < 30; i += 1) {
      const r = await fetch(base + '/api/s/pages001/lawyer/a/stream?client=p' + i, { signal: ctrl.signal });
      open.push(r.status);
    }
    assert.ok(open.every((s) => s === 200));
    const extra = await fetch(base + '/api/s/pages001/lawyer/a/stream?client=p30', { signal: ctrl.signal });
    assert.equal(extra.status, 429);
    // A page that reconnects under its own id is let back in.
    const again = await fetch(base + '/api/s/pages001/lawyer/a/stream?client=p3', { signal: ctrl.signal });
    assert.equal(again.status, 200);
  } finally {
    ctrl.abort();
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
  }
});
