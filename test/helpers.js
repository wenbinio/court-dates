'use strict';
// Shared by the tests that talk to a running server.

const assert = require('node:assert/strict');
const { createServer } = require('../server/index');

function harness(test) {
  const h = { base: '' };
  let server;

  test.before(async () => {
    server = createServer();
    await new Promise((r) => server.listen(0, r));
    h.base = 'http://127.0.0.1:' + server.address().port;
  });

  test.after(async () => {
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
  });

  h.get = async (path) => {
    const r = await fetch(h.base + path);
    const type = r.headers.get('content-type') || '';
    return { status: r.status, headers: r.headers, body: type.includes('json') ? await r.json() : await r.text() };
  };

  h.post = async (path, body) => {
    const r = await fetch(h.base + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });
    return { status: r.status, body: await r.json() };
  };

  // Confirm every field of a waiting direction, one at a time.
  h.confirmAll = async (code, id) => {
    const { body } = await h.get('/api/s/' + code + '/judge');
    const d = body.directions.find((x) => x.id === id);
    for (const f of d.fields) await h.post('/api/s/' + code + '/judge/directions/' + id + '/confirm', { key: f.key });
  };

  // Read server-sent events until `want` events of type `type` have arrived.
  h.listen = (path, type, want) => {
    const ctrl = new AbortController();
    const got = [];
    const done = (async () => {
      const r = await fetch(h.base + path, { signal: ctrl.signal });
      assert.equal(r.status, 200);
      const reader = r.body.getReader();
      const dec = new TextDecoder();
      let buf = '';
      while (got.length < want) {
        const { value, done: end } = await reader.read();
        if (end) break;
        buf += dec.decode(value, { stream: true });
        let i;
        while ((i = buf.indexOf('\n\n')) >= 0) {
          const block = buf.slice(0, i);
          buf = buf.slice(i + 2);
          const ev = /^event: (.+)$/m.exec(block);
          const data = /^data: (.+)$/m.exec(block);
          if (ev && ev[1] === type) got.push(JSON.parse(data[1]));
        }
      }
      ctrl.abort();
      return got;
    })().catch((e) => { if (e.name !== 'AbortError') throw e; return got; });
    return { done, stop: () => ctrl.abort() };
  };

  return h;
}

module.exports = { harness };
