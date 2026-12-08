import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store, ValidationError, normalizeDeviceInput } from '../src/store.js';

function tempFile(name = 'devices.json') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ponlink-test-'));
  return path.join(dir, name);
}

const base = {
  name: 'OLT-01',
  host: '10.10.0.11',
  community: 'public',
  port: 161,
  version: '2c',
  interval: 10,
};

test('normalizeDeviceInput: значения по умолчанию и нормализация', () => {
  const out = normalizeDeviceInput({
    host: ' 10.10.0.11 ',
    community: ' public ',
    ifIndexes: [1, 1, 2],
  });
  assert.equal(out.host, '10.10.0.11');
  assert.equal(out.community, 'public');
  assert.equal(out.port, 161);
  assert.equal(out.version, '2c');
  assert.equal(out.interval, 10);
  assert.deepEqual(out.ifIndexes, [1, 2]);
  assert.equal(out.name, '10.10.0.11');
});

test('normalizeDeviceInput: отвергает плохие данные', () => {
  assert.throws(() => normalizeDeviceInput({}), ValidationError);
  assert.throws(() => normalizeDeviceInput({ host: 'bad host', community: 'x' }), ValidationError);
  assert.throws(() => normalizeDeviceInput({ host: '10.0.0.1', community: '' }), ValidationError);
  assert.throws(() => normalizeDeviceInput({ ...base, port: 70000 }), ValidationError);
  assert.throws(() => normalizeDeviceInput({ ...base, version: '3' }), ValidationError);
  assert.throws(() => normalizeDeviceInput({ ...base, interval: 1 }), ValidationError);
  assert.throws(() => normalizeDeviceInput({ ...base, ifIndexes: ['x'] }), ValidationError);
});

test('Store: добавление, поиск и сохранение на диск', () => {
  const file = tempFile();
  const store = new Store(file);
  const device = store.add({
    ...base,
    links: [{ ifIndex: 1, name: 'uplink', alias: 'UPLINK', descr: '10GE', speedBps: 10_000_000_000 }],
  });

  assert.ok(device.id);
  assert.equal(device.links.length, 1);
  assert.equal(store.find(device.id).host, '10.10.0.11');
  assert.ok(fs.existsSync(file));

  const reloaded = new Store(file);
  assert.equal(reloaded.list().length, 1);
  assert.equal(reloaded.list()[0].links[0].speedBps, 10_000_000_000);
  if (process.platform !== 'win32') {
    assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  }
});

test('Store: дубликат host и лимиты', () => {
  const store = new Store(null, { seed: [] });
  store.add(base);
  assert.throws(() => store.add({ ...base, host: '10.10.0.11' }), /уже добавлено/);
});

test('Store: update и remove', () => {
  const file = tempFile();
  const store = new Store(file);
  const device = store.add(base);

  const updated = store.update(device.id, { name: 'OLT-01 · Север', interval: 30 });
  assert.equal(updated.name, 'OLT-01 · Север');
  assert.equal(updated.interval, 30);
  assert.equal(new Store(file).list()[0].name, 'OLT-01 · Север');

  assert.equal(store.remove(device.id), true);
  assert.equal(store.remove(device.id), false);
  assert.equal(new Store(file).list().length, 0);
});

test('Store: seed не пишется на диск', () => {
  const file = tempFile();
  const store = new Store(file, { seed: [base] });
  assert.equal(store.list().length, 1);
  assert.equal(fs.existsSync(file), false);
});
