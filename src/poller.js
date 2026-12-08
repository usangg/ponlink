import { EventEmitter } from 'node:events';
import { computeRate, utilization } from './rates.js';

function friendlyError(error) {
  const message = String(error?.message || error || 'неизвестная ошибка');
  if (/timed?\s*out|timeout/i.test(message)) return 'SNMP не ответил (таймаут)';
  if (/NoSuchName/i.test(message)) return 'SNMP: нет такого OID (проверь community и версию)';
  if (/RequestFailed/i.test(message)) return 'SNMP: устройство отклонило запрос';
  if (/ECONNREFUSED|EHOSTUNREACH|ENETUNREACH/i.test(message)) return 'устройство недоступно по сети';
  return message.slice(0, 200);
}

function createRuntime(device) {
  const links = new Map();
  for (const link of device.links) {
    links.set(link.ifIndex, {
      ifIndex: link.ifIndex,
      name: link.name,
      alias: link.alias,
      descr: link.descr,
      speedBps: link.speedBps,
      operStatus: null,
      inBps: null,
      outBps: null,
      inErrors: null,
      outErrors: null,
      inBits: 64,
      outBits: 64,
      prevIn: null,
      prevOut: null,
      prevTs: null,
      history: [],
    });
  }
  return {
    status: 'pending',
    error: null,
    lastPoll: null,
    sysUpTimeSec: null,
    inFlight: false,
    links,
  };
}

/**
 * Polls every configured device on its own interval and keeps a short
 * in-memory history per link. Emits `update` with the device id after each
 * poll so the HTTP layer can push fresh snapshots over SSE.
 */
export class Poller extends EventEmitter {
  /**
   * @param {import('./store.js').Store} store
   * @param {{ adapter: {kind: string, probe: Function, read: Function, seed?: Function},
   *           historyPoints?: number }} options
   */
  constructor(store, { adapter, historyPoints = 120 }) {
    super();
    if (!adapter || typeof adapter.read !== 'function') {
      throw new Error('Poller: adapter с методом read обязателен');
    }
    this.store = store;
    this.adapter = adapter;
    this.historyPoints = Math.max(20, Math.min(600, historyPoints));
    this.runtime = new Map();
    this.timers = new Map();
  }

  get demo() {
    return this.adapter.kind === 'demo';
  }

  start() {
    for (const device of this.store.list()) this.startDevice(device);
  }

  startDevice(device) {
    this.stopDevice(device.id);
    const runtime = createRuntime(device);
    this.runtime.set(device.id, runtime);

    if (typeof this.adapter.seed === 'function') {
      try {
        const seed = this.adapter.seed(device);
        const now = Date.now();
        for (const item of seed?.links || []) {
          const link = runtime.links.get(item.ifIndex);
          if (!link) continue;
          link.history = item.history || [];
          link.inBps = item.inBps ?? null;
          link.outBps = item.outBps ?? null;
          link.operStatus = item.operStatus ?? null;
          link.speedBps = item.speedBps ?? link.speedBps;
          link.inErrors = item.inErrors ?? null;
          link.outErrors = item.outErrors ?? null;
          link.prevIn = item.inOctets ?? null;
          link.prevOut = item.outOctets ?? null;
          link.prevTs = now - device.interval * 1000;
        }
        if ((seed?.links || []).length) {
          runtime.status = 'ok';
          runtime.lastPoll = now;
        }
      } catch {
        // demo seed is best-effort; the first real poll still works
      }
    }

    const intervalMs = device.interval * 1000;
    const timer = setInterval(() => {
      void this.poll(device.id);
    }, intervalMs);
    timer.unref?.();
    this.timers.set(device.id, timer);
    setTimeout(() => void this.poll(device.id), 120).unref?.();
    this.emit('update', device.id);
  }

  stopDevice(id) {
    const timer = this.timers.get(id);
    if (timer) clearInterval(timer);
    this.timers.delete(id);
    this.runtime.delete(id);
  }

  stop() {
    for (const timer of this.timers.values()) clearInterval(timer);
    this.timers.clear();
    this.runtime.clear();
  }

  async poll(id) {
    const device = this.store.find(id);
    if (!device) return;
    const runtime = this.runtime.get(id);
    if (!runtime || runtime.inFlight) return;
    runtime.inFlight = true;
    const startedAt = Date.now();

    try {
      const data = await this.adapter.read(device, device.links.map((link) => link.ifIndex));
      const now = Date.now();
      for (const link of device.links) {
        const state = runtime.links.get(link.ifIndex);
        if (!state) continue;
        const raw = data.links?.[link.ifIndex];
        if (!raw) continue;

        if (Number.isFinite(raw.speedBps) && raw.speedBps > 0) state.speedBps = raw.speedBps;
        if (Number.isFinite(raw.operStatus)) state.operStatus = raw.operStatus;
        if (Number.isFinite(raw.inErrors)) state.inErrors = raw.inErrors;
        if (Number.isFinite(raw.outErrors)) state.outErrors = raw.outErrors;

        const elapsed = state.prevTs ? now - state.prevTs : 0;
        if (raw.inOctets !== null && state.prevIn !== null && elapsed > 0) {
          const rate = computeRate(state.prevIn, raw.inOctets, elapsed, raw.inBits);
          state.inBps = rate === null ? 0 : rate;
        }
        if (raw.outOctets !== null && state.prevOut !== null && elapsed > 0) {
          const rate = computeRate(state.prevOut, raw.outOctets, elapsed, raw.outBits);
          state.outBps = rate === null ? 0 : rate;
        }
        if (raw.inOctets !== null) {
          state.prevIn = raw.inOctets;
          state.inBits = raw.inBits;
        }
        if (raw.outOctets !== null) {
          state.prevOut = raw.outOctets;
          state.outBits = raw.outBits;
        }
        state.prevTs = now;
        state.history.push({ t: now, in: state.inBps ?? 0, out: state.outBps ?? 0 });
        if (state.history.length > this.historyPoints) {
          state.history.splice(0, state.history.length - this.historyPoints);
        }
      }
      runtime.status = 'ok';
      runtime.error = null;
      runtime.lastPoll = now;
      if (data.sysUpTimeSec !== null) runtime.sysUpTimeSec = data.sysUpTimeSec;
    } catch (error) {
      const now = Date.now();
      runtime.status = 'down';
      runtime.error = friendlyError(error);
      runtime.lastPoll = now;
      for (const state of runtime.links.values()) {
        state.history.push({ t: now, in: 0, out: 0 });
        if (state.history.length > this.historyPoints) {
          state.history.splice(0, state.history.length - this.historyPoints);
        }
      }
    } finally {
      runtime.inFlight = false;
      this.emit('update', { id, elapsedMs: Date.now() - startedAt });
    }
  }

  snapshot() {
    return {
      demo: this.demo,
      updatedAt: Date.now(),
      historyPoints: this.historyPoints,
      devices: this.store.list().map((device) => {
        const runtime = this.runtime.get(device.id);
        return {
          id: device.id,
          name: device.name,
          host: device.host,
          port: device.port,
          version: device.version,
          interval: device.interval,
          status: runtime?.status ?? 'pending',
          error: runtime?.error ?? null,
          lastPoll: runtime?.lastPoll ?? null,
          sysUpTimeSec: runtime?.sysUpTimeSec ?? null,
          links: device.links.map((link) => {
            const state = runtime?.links.get(link.ifIndex);
            const inBps = state?.inBps ?? null;
            const outBps = state?.outBps ?? null;
            const speed = state?.speedBps ?? link.speedBps;
            return {
              ifIndex: link.ifIndex,
              name: link.name,
              alias: link.alias,
              descr: link.descr,
              speedBps: speed,
              operStatus: state?.operStatus ?? null,
              inBps,
              outBps,
              utilization: utilization(Math.max(inBps ?? 0, outBps ?? 0), speed),
              inErrors: state?.inErrors ?? null,
              outErrors: state?.outErrors ?? null,
              history: state?.history ?? [],
            };
          }),
        };
      }),
    };
  }
}
