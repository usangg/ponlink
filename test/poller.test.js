import test from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../src/store.js';
import { Poller } from '../src/poller.js';
import { createDemoAdapter, demoDevices } from '../src/demo.js';

test('demo: snapshot содержит устройства, линки и историю', () => {
  const store = new Store(null, { seed: demoDevices() });
  const poller = new Poller(store, { adapter: createDemoAdapter({ historyPoints: 30 }), historyPoints: 30 });
  poller.start();

  try {
    const snapshot = poller.snapshot();
    assert.equal(snapshot.demo, true);
    assert.equal(snapshot.devices.length, 3);
    assert.equal(snapshot.devices.flatMap((d) => d.links).length, 9);
    assert.ok(snapshot.devices.every((d) => d.status === 'ok'));

    const down = snapshot.devices
      .flatMap((d) => d.links)
      .filter((link) => link.operStatus === 2);
    assert.equal(down.length, 1);
    assert.equal(down[0].alias, 'PON 0/3 · резерв');
    assert.equal(down[0].inBps, 0);

    const first = snapshot.devices[0].links[0];
    assert.ok(first.history.length > 1);
    assert.ok(first.history.length <= 30);
    assert.ok(Number.isFinite(first.inBps));
  } finally {
    poller.stop();
  }
});

test('poller: ошибка опроса помечает устройство down и не роняет историю', async () => {
  const store = new Store(null, { seed: [demoDevices()[0]] });
  const adapter = {
    kind: 'test',
    async read() {
      throw new Error('Request timed out');
    },
  };
  const poller = new Poller(store, { adapter, historyPoints: 20 });
  const id = store.list()[0].id;
  poller.startDevice(store.list()[0]);

  try {
    await poller.poll(id);
    const device = poller.snapshot().devices[0];
    assert.equal(device.status, 'down');
    assert.match(device.error, /таймаут/i);
    assert.equal(device.links[0].history.at(-1).in, 0);
  } finally {
    poller.stop();
  }
});

test('poller: история ограничена historyPoints', async () => {
  const store = new Store(null, { seed: [demoDevices()[0]] });
  let octets = 0;
  const adapter = {
    kind: 'test',
    async read(device, ifIndexes) {
      octets += 1_000_000;
      const links = {};
      for (const ifIndex of ifIndexes) {
        links[ifIndex] = {
          inOctets: octets,
          outOctets: octets,
          inBits: 64,
          outBits: 64,
          operStatus: 1,
          speedBps: 1_000_000_000,
        };
      }
      return { sysUpTimeSec: 100, links };
    },
  };
  const poller = new Poller(store, { adapter, historyPoints: 20 });
  const device = store.list()[0];
  poller.startDevice(device);

  try {
    for (let i = 0; i < 30; i += 1) await poller.poll(device.id);
    const link = poller.snapshot().devices[0].links[0];
    assert.equal(link.history.length, 20);
    assert.ok(link.inBps >= 0);
  } finally {
    poller.stop();
  }
});
