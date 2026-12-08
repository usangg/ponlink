import test from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../src/store.js';
import { Poller } from '../src/poller.js';
import { createApp } from '../src/app.js';
import { createDemoAdapter, demoDevices } from '../src/demo.js';

async function boot({ auth = null, demo = demoDevices() } = {}) {
  const store = new Store(null, { seed: demo });
  const adapter = createDemoAdapter({ historyPoints: 20 });
  const poller = new Poller(store, { adapter, historyPoints: 20 });
  poller.start();
  const app = createApp({ store, poller, adapter, demo: true, auth });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const close = () =>
    new Promise((resolve) => {
      poller.stop();
      server.close(() => resolve());
    });
  return { base, close, store, poller };
}

test('GET /healthz и /api/state отдают демо-снимок', async () => {
  const ctx = await boot();
  try {
    const health = await fetch(`${ctx.base}/healthz`);
    assert.equal(health.status, 200);
    const healthBody = await health.json();
    assert.equal(healthBody.ok, true);
    assert.equal(healthBody.demo, true);
    assert.equal(healthBody.devices, 3);

    const state = await fetch(`${ctx.base}/api/state`);
    assert.equal(state.status, 200);
    const body = await state.json();
    assert.equal(body.devices.length, 3);
    assert.equal(body.devices.flatMap((d) => d.links).length, 9);
  } finally {
    await ctx.close();
  }
});

test('GET / отдаёт HTML-дашборд с security-заголовками', async () => {
  const ctx = await boot();
  try {
    const res = await fetch(`${ctx.base}/`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type'), /text\/html/);
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.match(res.headers.get('content-security-policy'), /default-src 'self'/);
    const html = await res.text();
    assert.match(html, /ponlink/);
  } finally {
    await ctx.close();
  }
});

test('POST /api/probe возвращает интерфейсы демо-устройства', async () => {
  const ctx = await boot();
  try {
    const res = await fetch(`${ctx.base}/api/probe`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ host: '10.10.0.11', community: 'demo' }),
    });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.interfaces.length, 3);
    assert.ok(body.interfaces.every((item) => item.ifIndex > 0));
  } finally {
    await ctx.close();
  }
});

test('POST /api/devices валидирует ввод и добавляет устройство', async () => {
  const ctx = await boot();
  try {
    const bad = await fetch(`${ctx.base}/api/devices`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ host: '10.10.0.11', community: 'demo', ifIndexes: [] }),
    });
    assert.equal(bad.status, 400);

    const created = await fetch(`${ctx.base}/api/devices`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: 'OLT-03',
        host: '10.10.0.13',
        community: 'demo',
        port: 161,
        version: '2c',
        interval: 10,
        ifIndexes: [1, 2],
      }),
    });
    assert.equal(created.status, 201);
    const { device } = await created.json();
    assert.equal(device.name, 'OLT-03');
    assert.equal(device.links.length, 2);
    assert.equal(device.community, undefined, 'community не должна уходить клиенту');
    assert.equal(ctx.store.list().length, 4);

    const deleted = await fetch(`${ctx.base}/api/devices/${device.id}`, { method: 'DELETE' });
    assert.equal(deleted.status, 204);
    assert.equal(ctx.store.list().length, 3);
  } finally {
    await ctx.close();
  }
});

test('basic auth защищает API, но не /healthz', async () => {
  const ctx = await boot({ auth: { username: 'admin', password: 's3cret' } });
  try {
    const health = await fetch(`${ctx.base}/healthz`);
    assert.equal(health.status, 200);

    const anonymous = await fetch(`${ctx.base}/api/state`);
    assert.equal(anonymous.status, 401);
    assert.match(anonymous.headers.get('www-authenticate'), /Basic/);

    const basic = Buffer.from('admin:s3cret').toString('base64');
    const authorized = await fetch(`${ctx.base}/api/state`, {
      headers: { authorization: `Basic ${basic}` },
    });
    assert.equal(authorized.status, 200);

    const wrong = Buffer.from('admin:nope').toString('base64');
    const denied = await fetch(`${ctx.base}/api/state`, {
      headers: { authorization: `Basic ${wrong}` },
    });
    assert.equal(denied.status, 401);
  } finally {
    await ctx.close();
  }
});

test('SSE /api/events отдаёт кадр со снимком', async () => {
  const ctx = await boot();
  try {
    const controller = new AbortController();
    const res = await fetch(`${ctx.base}/api/events`, { signal: controller.signal });
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type'), /text\/event-stream/);
    const reader = res.body.getReader();
    const { value } = await reader.read();
    const chunk = new TextDecoder().decode(value);
    assert.match(chunk, /data: /);
    assert.match(chunk, /"devices"/);
    controller.abort();
  } finally {
    await ctx.close();
  }
});
