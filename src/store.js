import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

export class ValidationError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ValidationError';
    this.status = 400;
  }
}

const HOST_RE = /^[a-zA-Z0-9._:[\]-]+$/;
const MAX_LINKS = 64;
const MAX_DEVICES = 100;

function asInt(value, field, min, max) {
  const n = Number(value);
  if (!Number.isInteger(n) || n < min || n > max) {
    throw new ValidationError(`${field}: ожидается целое число от ${min} до ${max}`);
  }
  return n;
}

function asText(value, field, max, { required = false } = {}) {
  if (value === undefined || value === null) {
    if (required) throw new ValidationError(`${field}: обязательное поле`);
    return '';
  }
  if (typeof value !== 'string') throw new ValidationError(`${field}: ожидается строка`);
  const text = value.trim();
  if (required && !text) throw new ValidationError(`${field}: обязательное поле`);
  if (text.length > max) throw new ValidationError(`${field}: не длиннее ${max} символов`);
  if (/[\u0000-\u001f\u007f]/.test(text)) {
    throw new ValidationError(`${field}: содержит недопустимые символы`);
  }
  return text;
}

/**
 * Validate and normalize user-supplied device fields. `partial` is used for
 * PATCH requests: only present keys are checked, everything else is left out.
 *
 * @param {Record<string, unknown>} input
 * @param {{ partial?: boolean }} [options]
 */
export function normalizeDeviceInput(input, { partial = false } = {}) {
  if (!input || typeof input !== 'object') throw new ValidationError('ожидается JSON-объект');
  const out = {};

  if (!partial || input.host !== undefined) {
    out.host = asText(input.host, 'host', 253, { required: true });
    if (!HOST_RE.test(out.host)) {
      throw new ValidationError('host: допустимы буквы, цифры, точка, двоеточие, дефис и подчёркивание');
    }
  }

  if (!partial || input.name !== undefined) {
    out.name = asText(input.name, 'name', 64);
  }

  if (!partial || input.community !== undefined) {
    out.community = asText(input.community, 'community', 128, { required: true });
  }

  if (!partial || input.port !== undefined) {
    out.port = input.port === undefined || input.port === '' ? 161 : asInt(input.port, 'port', 1, 65535);
  }

  if (!partial || input.version !== undefined) {
    const version = input.version === undefined ? '2c' : String(input.version);
    if (version !== '1' && version !== '2c') {
      throw new ValidationError('version: поддерживаются 1 и 2c');
    }
    out.version = version;
  }

  if (!partial || input.interval !== undefined) {
    out.interval = input.interval === undefined || input.interval === ''
      ? 10
      : asInt(input.interval, 'interval', 5, 300);
  }

  if (!partial || input.ifIndexes !== undefined) {
    const raw = input.ifIndexes === undefined ? [] : input.ifIndexes;
    if (!Array.isArray(raw)) throw new ValidationError('ifIndexes: ожидается массив');
    const indexes = [...new Set(raw.map((v) => asInt(v, 'ifIndexes', 1, 2 ** 31 - 1)))];
    if (indexes.length > MAX_LINKS) {
      throw new ValidationError(`ifIndexes: не больше ${MAX_LINKS} интерфейсов на устройство`);
    }
    out.ifIndexes = indexes;
  }

  if (out.name !== undefined && !out.name) out.name = out.host;
  return out;
}

function normalizeLink(link) {
  if (!link || typeof link !== 'object') throw new ValidationError('link: ожидается объект');
  const ifIndex = asInt(link.ifIndex, 'link.ifIndex', 1, 2 ** 31 - 1);
  const speed = Number(link.speedBps);
  return {
    ifIndex,
    name: asText(link.name, 'link.name', 64) || `if${ifIndex}`,
    alias: asText(link.alias, 'link.alias', 128),
    descr: asText(link.descr, 'link.descr', 128),
    speedBps: Number.isFinite(speed) && speed > 0 ? Math.round(speed) : null,
  };
}

function sanitizeDevice(device) {
  const clean = {
    id: device.id,
    name: asText(device.name, 'name', 64) || device.host,
    host: device.host,
    community: device.community,
    port: device.port,
    version: device.version,
    interval: device.interval,
    links: (device.links || []).map(normalizeLink).slice(0, MAX_LINKS),
    createdAt: device.createdAt || new Date().toISOString(),
  };
  return clean;
}

/**
 * Tiny JSON-backed device store. Only configuration is persisted; traffic
 * history lives in memory inside the poller.
 */
export class Store {
  /**
   * @param {string|null} file path to devices.json, or null for memory-only
   * @param {{ seed?: Array<Record<string, unknown>> }} [options]
   */
  constructor(file, { seed } = {}) {
    this.file = file;
    this.devices = [];
    if (seed) {
      this.devices = seed.map((d) => sanitizeDevice({
        id: randomUUID(),
        createdAt: new Date().toISOString(),
        ...d,
      }));
    } else if (file) {
      this.load();
    }
  }

  load() {
    if (!this.file || !fs.existsSync(this.file)) return;
    let parsed;
    try {
      parsed = JSON.parse(fs.readFileSync(this.file, 'utf8'));
    } catch (error) {
      throw new Error(`не удалось прочитать ${this.file}: ${error.message}`);
    }
    const list = Array.isArray(parsed) ? parsed : parsed.devices;
    if (!Array.isArray(list)) throw new Error(`${this.file}: ожидается массив devices`);
    this.devices = list
      .filter((d) => d && typeof d === 'object' && d.host && d.community)
      .map((d) => sanitizeDevice(d))
      .slice(0, MAX_DEVICES);
  }

  save() {
    if (!this.file) return;
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, `${JSON.stringify({ version: 1, devices: this.devices }, null, 2)}\n`, {
      mode: 0o600,
    });
    fs.renameSync(tmp, this.file);
  }

  list() {
    return structuredClone(this.devices);
  }

  find(id) {
    const device = this.devices.find((d) => d.id === id);
    return device ? structuredClone(device) : null;
  }

  add(input) {
    if (this.devices.length >= MAX_DEVICES) {
      throw new ValidationError(`достигнут лимит ${MAX_DEVICES} устройств`);
    }
    const normalized = normalizeDeviceInput(input);
    if (this.devices.some((d) => d.host.toLowerCase() === normalized.host.toLowerCase())) {
      throw new ValidationError(`устройство ${normalized.host} уже добавлено`);
    }
    const device = sanitizeDevice({
      ...normalized,
      id: randomUUID(),
      links: input.links || [],
      createdAt: new Date().toISOString(),
    });
    this.devices.push(device);
    this.save();
    return structuredClone(device);
  }

  update(id, patch) {
    const index = this.devices.findIndex((d) => d.id === id);
    if (index === -1) return null;
    const normalized = normalizeDeviceInput(patch, { partial: true });
    const next = { ...this.devices[index], ...normalized };
    if (!next.name) next.name = next.host;
    this.devices[index] = sanitizeDevice(next);
    this.save();
    return structuredClone(this.devices[index]);
  }

  remove(id) {
    const index = this.devices.findIndex((d) => d.id === id);
    if (index === -1) return false;
    this.devices.splice(index, 1);
    this.save();
    return true;
  }
}
