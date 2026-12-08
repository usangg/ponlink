/**
 * Demo adapter: no SNMP, no network. Synthetic devices with smooth traffic
 * curves and pre-filled history so the UI is useful on the first screen.
 */

const DEMO_INTERFACES = [
  {
    ifIndex: 1,
    name: 'xe-0/0/0',
    alias: 'UPLINK → CORE',
    descr: '10GE uplink',
    speedBps: 10_000_000_000,
    type: 6,
    recommended: true,
    down: false,
  },
  {
    ifIndex: 2,
    name: 'gpon-0/1',
    alias: 'PON 0/1 · абоненты',
    descr: 'GPON port 1',
    speedBps: 2_500_000_000,
    type: 6,
    recommended: true,
    down: false,
  },
  {
    ifIndex: 3,
    name: 'gpon-0/2',
    alias: 'PON 0/2 · абоненты',
    descr: 'GPON port 2',
    speedBps: 2_500_000_000,
    type: 6,
    recommended: true,
    down: false,
  },
  {
    ifIndex: 4,
    name: 'gpon-0/3',
    alias: 'PON 0/3 · резерв',
    descr: 'GPON port 3',
    speedBps: 1_000_000_000,
    type: 6,
    recommended: true,
    down: true,
  },
];

const DEMO_DEVICES = [
  {
    name: 'OLT-01 · Север',
    host: '10.10.0.11',
    links: [0, 1, 2].map((i) => DEMO_INTERFACES[i]),
  },
  {
    name: 'OLT-02 · Центр',
    host: '10.10.0.12',
    links: [0, 1, 3].map((i) => DEMO_INTERFACES[i]),
  },
  {
    name: 'AGG-01 · Шасси',
    host: '10.10.0.1',
    links: [
      { ...DEMO_INTERFACES[0], ifIndex: 1, name: 'et-0/0/0', alias: 'UPLINK → CORE', speedBps: 40_000_000_000 },
      { ...DEMO_INTERFACES[1], ifIndex: 2, name: 'ae0', alias: 'LAG → OLT-01', speedBps: 20_000_000_000 },
      { ...DEMO_INTERFACES[2], ifIndex: 3, name: 'ae1', alias: 'LAG → OLT-02', speedBps: 20_000_000_000 },
    ],
  },
];

function hashString(text) {
  let hash = 2166136261;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return Math.abs(hash);
}

function isDown(link) {
  return link.down === true || /резерв|down|backup/i.test(link.alias || '');
}

function profile(link, time) {
  if (isDown(link)) return { inBps: 0, outBps: 0 };
  const seed = hashString(`${link.name}:${link.alias}:${link.ifIndex}`) % 997;
  const base = 0.1 + (seed % 46) / 100;
  const slow = 0.7 + 0.3 * Math.sin(time / 41_000 + seed);
  const fast = 0.9 + 0.1 * Math.sin(time / 9_000 + seed * 0.7);
  const inBps = link.speedBps * base * slow * fast;
  const outBps = inBps * 0.22 * (0.7 + 0.3 * Math.sin(time / 13_000 + seed));
  return { inBps: Math.max(0, inBps), outBps: Math.max(0, outBps) };
}

export function demoDevices() {
  return DEMO_DEVICES.map((device) => ({
    name: device.name,
    host: device.host,
    community: 'demo',
    port: 161,
    version: '2c',
    interval: 10,
    links: device.links.map((link) => ({
      ifIndex: link.ifIndex,
      name: link.name,
      alias: link.alias,
      descr: link.descr,
      speedBps: link.speedBps,
    })),
  }));
}

export function createDemoAdapter({ historyPoints = 120 } = {}) {
  const counters = new Map();
  const errors = new Map();
  let uptime = 864_000;

  const key = (device, ifIndex) => `${device.id}:${ifIndex}`;

  function linkFor(device, ifIndex) {
    return device.links.find((l) => l.ifIndex === ifIndex) || DEMO_INTERFACES[0];
  }

  return {
    kind: 'demo',

    async probe(device) {
      const known = DEMO_DEVICES.find((d) => d.host === device.host);
      const interfaces = (known ? known.links : DEMO_INTERFACES).map((link) => ({
        ifIndex: link.ifIndex,
        name: link.alias || link.name,
        descr: link.descr,
        alias: link.alias,
        type: link.type,
        typeName: 'ethernet',
        speedBps: link.speedBps,
        operStatus: link.down ? 2 : 1,
        recommended: true,
      }));
      return {
        sysName: known ? known.name : `DEMO · ${device.host}`,
        sysDescr: 'ponlink demo device (no real SNMP traffic)',
        sysUpTimeSec: uptime,
        interfaces,
      };
    },

    seed(device) {
      const now = Date.now();
      const step = device.interval * 1000;
      const links = device.links.map((link) => {
        const history = [];
        for (let i = historyPoints - 1; i >= 0; i -= 1) {
          const time = now - i * step;
          const rate = profile(link, time);
          history.push({ t: time, in: Math.round(rate.inBps), out: Math.round(rate.outBps) });
        }
        const last = history[history.length - 1];
        const counter = {
          in: 1_000_000_000_000 + Math.random() * 500_000_000_000,
          out: 100_000_000_000 + Math.random() * 80_000_000_000,
          ts: now,
        };
        counters.set(key(device, link.ifIndex), counter);
        return {
          ifIndex: link.ifIndex,
          inOctets: counter.in,
          outOctets: counter.out,
          inBps: last.in,
          outBps: last.out,
          operStatus: isDown(link) ? 2 : 1,
          speedBps: link.speedBps,
          inErrors: 0,
          outErrors: 0,
          history,
        };
      });
      return { links };
    },

    async read(device, ifIndexes) {
      const now = Date.now();
      uptime += 10;
      const links = {};
      for (const ifIndex of ifIndexes) {
        const link = linkFor(device, ifIndex);
        const k = key(device, ifIndex);
        let counter = counters.get(k);
        if (!counter) {
          counter = {
            in: 1_000_000_000_000 + Math.random() * 500_000_000_000,
            out: 100_000_000_000 + Math.random() * 80_000_000_000,
            ts: now - device.interval * 1000,
          };
          counters.set(k, counter);
        }
        const elapsed = Math.max(0.5, (now - counter.ts) / 1000);
        const rate = profile(link, now);
        const spike = isDown(link) ? 1 : Math.random() < 0.015 ? 1.35 : 1;
        counter.in += (rate.inBps * spike * elapsed) / 8;
        counter.out += (rate.outBps * spike * elapsed) / 8;
        counter.ts = now;

        let errorCount = errors.get(k) || 0;
        if (!isDown(link) && Math.random() < 0.004) errorCount += 1;
        errors.set(k, errorCount);

        links[ifIndex] = {
          inOctets: Math.round(counter.in),
          outOctets: Math.round(counter.out),
          inBits: 64,
          outBits: 64,
          operStatus: isDown(link) ? 2 : 1,
          speedBps: link.speedBps,
          inErrors: errorCount,
          outErrors: 0,
        };
      }
      return { sysUpTimeSec: uptime, links };
    },
  };
}
