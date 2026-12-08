import snmp from 'net-snmp';

/**
 * Minimal read-only SNMP adapter: system info, interface discovery and a
 * single poll of the counters we need. Everything is promisified.
 */

export const OID = {
  sysDescr: '1.3.6.1.2.1.1.1.0',
  sysUpTime: '1.3.6.1.2.1.1.3.0',
  sysName: '1.3.6.1.2.1.1.5.0',
  ifDescr: '1.3.6.1.2.1.2.2.1.2',
  ifType: '1.3.6.1.2.1.2.2.1.3',
  ifSpeed: '1.3.6.1.2.1.2.2.1.5',
  ifOperStatus: '1.3.6.1.2.1.2.2.1.8',
  ifInOctets: '1.3.6.1.2.1.2.2.1.10',
  ifInErrors: '1.3.6.1.2.1.2.2.1.14',
  ifOutOctets: '1.3.6.1.2.1.2.2.1.16',
  ifOutErrors: '1.3.6.1.2.1.2.2.1.20',
  ifHCInOctets: '1.3.6.1.2.1.31.1.1.1.6',
  ifHCOutOctets: '1.3.6.1.2.1.31.1.1.1.10',
  ifHighSpeed: '1.3.6.1.2.1.31.1.1.1.15',
  ifAlias: '1.3.6.1.2.1.31.1.1.1.18',
};

const TYPE_NAMES = {
  1: 'other',
  6: 'ethernet',
  24: 'loopback',
  53: 'virtual',
  131: 'tunnel',
  135: 'l2vlan',
  136: 'l3vlan',
  161: 'lag',
  150: 'mpls',
};

const RECOMMENDED_RE = /(uplink|up-?link|pon|olt|lag|trunk|aggreg|core|wan|backbone|peer|sfp|xe-|ge-|te-)/i;

function createSession(device) {
  return snmp.createSession(device.host, device.community, {
    version: device.version === '1' ? snmp.Version1 : snmp.Version2c,
    port: device.port,
    timeout: Math.max(500, Number(process.env.SNMP_TIMEOUT_MS) || 2500),
    retries: 1,
  });
}

function closeSession(session) {
  try {
    session.close();
  } catch {
    // ignore: the socket may already be gone
  }
}

function getVarbinds(session, oids) {
  return new Promise((resolve, reject) => {
    session.get(oids, (error, varbinds) => {
      if (error) reject(error);
      else resolve(varbinds || []);
    });
  });
}

function walk(session, baseOid) {
  return new Promise((resolve, reject) => {
    const result = new Map();
    session.subtree(
      baseOid,
      24,
      (varbinds) => {
        for (const varbind of varbinds || []) {
          if (!varbind || typeof varbind.oid !== 'string') continue;
          const index = Number(varbind.oid.slice(baseOid.length + 1));
          if (Number.isInteger(index) && index >= 0) result.set(index, varbind);
        }
      },
      (error) => {
        if (error) reject(error);
        else resolve(result);
      },
    );
  });
}

function isMissing(varbind) {
  if (!varbind) return true;
  return (
    varbind.type === snmp.ObjectType.NoSuchObject ||
    varbind.type === snmp.ObjectType.NoSuchInstance ||
    varbind.type === snmp.ObjectType.EndOfMibView
  );
}

function decodeText(varbind) {
  if (isMissing(varbind)) return '';
  const value = varbind.value;
  if (value === null || value === undefined) return '';
  if (Buffer.isBuffer(value)) return value.toString('utf8').replace(/\u0000+$/g, '').trim();
  return String(value).replace(/\u0000+$/g, '').trim();
}

function decodeCounter(varbind) {
  if (isMissing(varbind)) return null;
  const value = varbind.value;
  if (value === null || value === undefined) return null;
  if (Buffer.isBuffer(value)) {
    try {
      if (value.length === 8) return Number(value.readBigUInt64BE());
      if (value.length === 4) return value.readUInt32BE();
    } catch {
      return null;
    }
    return null;
  }
  if (typeof value === 'bigint') return Number(value);
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

function decodeInt(varbind) {
  if (isMissing(varbind)) return null;
  const n = Number(varbind.value);
  return Number.isFinite(n) ? n : null;
}

function chunk(list, size) {
  const out = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

function cleanName(value, fallback) {
  const name = String(value || '').replace(/\s+/g, ' ').trim().slice(0, 64);
  return name || fallback;
}

function speedBps(highSpeed, speed) {
  if (Number.isFinite(highSpeed) && highSpeed > 0) return Math.round(highSpeed * 1_000_000);
  if (Number.isFinite(speed) && speed > 0) return Math.round(speed);
  return null;
}

/**
 * Read sysName/sysDescr/sysUpTime and the interface table.
 *
 * @param {import('./types.js').DeviceConfig} device
 */
export async function probeDevice(device) {
  const session = createSession(device);
  try {
    const system = await getVarbinds(session, [OID.sysName, OID.sysDescr, OID.sysUpTime]);
    const [nameVb, descrVb, uptimeVb] = system;

    const tables = await Promise.all(
      ['ifDescr', 'ifAlias', 'ifType', 'ifHighSpeed', 'ifSpeed', 'ifOperStatus'].map(async (key) => {
        try {
          return [key, await walk(session, OID[key])];
        } catch {
          return [key, new Map()];
        }
      }),
    );
    const table = Object.fromEntries(tables);
    const descr = table.ifDescr;
    if (!descr || descr.size === 0) {
      throw new Error('устройство не отдало ifDescr — проверь community и доступ по SNMP');
    }

    const interfaces = [...descr.keys()]
      .map((ifIndex) => {
        const alias = decodeText(table.ifAlias.get(ifIndex));
        const ifDescr = decodeText(descr.get(ifIndex));
        const type = decodeInt(table.ifType.get(ifIndex)) ?? 0;
        const operStatus = decodeInt(table.ifOperStatus.get(ifIndex));
        const highSpeed = decodeInt(table.ifHighSpeed.get(ifIndex));
        const speed = decodeInt(table.ifSpeed.get(ifIndex));
        const label = alias || ifDescr || `if${ifIndex}`;
        return {
          ifIndex,
          name: label.slice(0, 64),
          descr: ifDescr.slice(0, 128),
          alias: alias.slice(0, 128),
          type,
          typeName: TYPE_NAMES[type] || `type ${type}`,
          speedBps: speedBps(highSpeed, speed),
          operStatus,
          recommended: type === 6 || type === 161 || type === 135 || RECOMMENDED_RE.test(label),
        };
      })
      .sort((a, b) => Number(b.recommended) - Number(a.recommended) || a.ifIndex - b.ifIndex)
      .slice(0, 200);

    const uptimeRaw = decodeInt(uptimeVb);
    return {
      sysName: cleanName(decodeText(nameVb), device.name || device.host),
      sysDescr: decodeText(descrVb).slice(0, 256),
      sysUpTimeSec: uptimeRaw === null ? null : Math.max(0, Math.round(uptimeRaw / 100)),
      interfaces,
    };
  } finally {
    closeSession(session);
  }
}

/**
 * Read counters + status for the selected interfaces.
 *
 * @param {import('./types.js').DeviceConfig} device
 * @param {number[]} ifIndexes
 */
export async function readDevice(device, ifIndexes) {
  if (!ifIndexes.length) return { sysUpTimeSec: null, links: {} };
  const session = createSession(device);
  try {
    const specs = [];
    for (const ifIndex of ifIndexes) {
      const add = (field, base) => specs.push({ ifIndex, field, oid: `${base}.${ifIndex}` });
      add('hcIn', OID.ifHCInOctets);
      add('hcOut', OID.ifHCOutOctets);
      add('in', OID.ifInOctets);
      add('out', OID.ifOutOctets);
      add('oper', OID.ifOperStatus);
      add('inErrors', OID.ifInErrors);
      add('outErrors', OID.ifOutErrors);
      add('highSpeed', OID.ifHighSpeed);
      add('speed', OID.ifSpeed);
    }
    const uptimeOid = OID.sysUpTime;
    const values = new Map();

    for (const part of chunk(specs, 20)) {
      const varbinds = await getVarbinds(session, part.map((s) => s.oid));
      part.forEach((spec, i) => values.set(spec.oid, varbinds[i]));
    }
    const uptimeVb = (await getVarbinds(session, [uptimeOid]))[0];

    const fields = {
      hcIn: OID.ifHCInOctets,
      hcOut: OID.ifHCOutOctets,
      in: OID.ifInOctets,
      out: OID.ifOutOctets,
      oper: OID.ifOperStatus,
      inErrors: OID.ifInErrors,
      outErrors: OID.ifOutErrors,
      highSpeed: OID.ifHighSpeed,
      speed: OID.ifSpeed,
    };

    const links = {};
    for (const ifIndex of ifIndexes) {
      const at = (field) => values.get(`${fields[field]}.${ifIndex}`);

      const hcIn = decodeCounter(at('hcIn'));
      const hcOut = decodeCounter(at('hcOut'));
      const inOctets = hcIn ?? decodeCounter(at('in'));
      const outOctets = hcOut ?? decodeCounter(at('out'));
      links[ifIndex] = {
        inOctets,
        outOctets,
        inBits: hcIn !== null ? 64 : 32,
        outBits: hcOut !== null ? 64 : 32,
        operStatus: decodeInt(at('oper')),
        speedBps: speedBps(decodeInt(at('highSpeed')), decodeInt(at('speed'))),
        inErrors: decodeCounter(at('inErrors')),
        outErrors: decodeCounter(at('outErrors')),
      };
    }

    const uptimeRaw = decodeInt(uptimeVb);
    return {
      sysUpTimeSec: uptimeRaw === null ? null : Math.max(0, Math.round(uptimeRaw / 100)),
      links,
    };
  } finally {
    closeSession(session);
  }
}

export const liveAdapter = {
  kind: 'snmp',
  probe: probeDevice,
  read: readDevice,
};
