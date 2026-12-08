const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];

let snapshot = null;
let lastUpdate = 0;
let toastTimer = null;
let sparkSeq = 0;
let probed = null;
let probedFor = '';

const dom = {
  kpis: $('#kpis'),
  map: $('#map'),
  cards: $('#cards'),
  empty: $('#empty'),
  linksSummary: $('#linksSummary'),
  pollHint: $('#pollHint'),
  updatedAt: $('#updatedAt'),
  livePill: $('#livePill'),
  liveText: $('#liveText'),
  modePill: $('#modePill'),
  footMode: $('#footMode'),
  refreshBtn: $('#refreshBtn'),
  addBtn: $('#addBtn'),
  emptyAddBtn: $('#emptyAddBtn'),
  dialog: $('#addDialog'),
  form: $('#addForm'),
  closeDialog: $('#closeDialog'),
  cancelBtn: $('#cancelBtn'),
  probeBtn: $('#probeBtn'),
  probeStatus: $('#probeStatus'),
  ifaceBox: $('#ifaceBox'),
  ifaceList: $('#ifaceList'),
  ifaceCount: $('#ifaceCount'),
  saveBtn: $('#saveBtn'),
  selectRecommended: $('#selectRecommended'),
  clearSelection: $('#clearSelection'),
  toast: $('#toast'),
};

/* ---------- formatting ---------- */

const esc = (value) =>
  String(value ?? '').replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  }[ch]));

const UNITS = ['бит/с', 'Кбит/с', 'Мбит/с', 'Гбит/с', 'Тбит/с'];

function rateParts(bps) {
  if (!Number.isFinite(bps) || bps < 0) return { value: '—', unit: '' };
  let n = bps;
  let i = 0;
  while (n >= 1000 && i < UNITS.length - 1) {
    n /= 1000;
    i += 1;
  }
  const value = i === 0
    ? String(Math.round(n))
    : n >= 100
      ? String(Math.round(n))
      : n >= 10
        ? n.toFixed(1)
        : n.toFixed(2);
  return { value, unit: UNITS[i] };
}

function compactRate(bps) {
  if (!Number.isFinite(bps) || bps < 0) return '—';
  if (bps >= 1e9) return `${(bps / 1e9).toFixed(bps >= 1e10 ? 1 : 2)}G`;
  if (bps >= 1e6) return `${Math.round(bps / 1e6)}M`;
  if (bps >= 1e3) return `${Math.round(bps / 1e3)}K`;
  return `${Math.round(bps)}`;
}

function speedLabel(bps) {
  if (!Number.isFinite(bps) || bps <= 0) return '—';
  if (bps >= 1e9) {
    const g = bps / 1e9;
    return `${Number.isInteger(g) ? g : g.toFixed(1)}G`;
  }
  if (bps >= 1e6) {
    const m = bps / 1e6;
    return `${Number.isInteger(m) ? m : m.toFixed(1)}M`;
  }
  return `${Math.round(bps / 1e3)}K`;
}

function uptimeLabel(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return '—';
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor((seconds % 86400) / 3600);
  if (days > 0) return `${days}д ${hours}ч`;
  if (hours > 0) return `${hours}ч`;
  return `${Math.max(1, Math.floor(seconds / 60))}м`;
}

function truncate(text, max) {
  const value = String(text ?? '');
  return value.length > max ? `${value.slice(0, max - 1)}…` : value;
}

function pct(value) {
  if (!Number.isFinite(value)) return '—';
  return value >= 10 ? String(Math.round(value)) : value.toFixed(1);
}

/* ---------- state helpers ---------- */

function linkState(device, link) {
  if (device.status === 'pending') return 'pending';
  if (device.status === 'down') return 'down';
  if (link.operStatus === 2) return 'down';
  if (link.operStatus === null || link.operStatus === undefined) return 'pending';
  return link.operStatus === 1 ? 'up' : 'down';
}

function deviceState(device) {
  if (device.status === 'pending') return 'pending';
  if (device.status === 'down') return 'down';
  return device.links.some((link) => link.operStatus === 1) ? 'up' : 'down';
}

function allLinks() {
  if (!snapshot) return [];
  return snapshot.devices.flatMap((device) => device.links.map((link) => ({ device, link })));
}

/* ---------- render ---------- */

function render() {
  if (!snapshot) return;
  renderMode();
  renderKpis();
  renderMap();
  renderCards();
  renderUpdated();
}

function renderMode() {
  const demo = Boolean(snapshot.demo);
  dom.modePill.textContent = demo ? 'демо · snmp' : 'snmp v2c';
  dom.modePill.classList.toggle('demo', demo);
  dom.footMode.textContent = demo ? 'demo mode' : 'SNMP v1/v2c';
}

function renderKpis() {
  const devices = snapshot.devices;
  const links = allLinks();
  const online = devices.filter((d) => d.status === 'ok').length;
  const up = links.filter(({ device, link }) => linkState(device, link) === 'up').length;
  const down = links.filter(({ device, link }) => linkState(device, link) === 'down').length;
  const inBps = links.reduce((sum, { link }) => sum + (link.inBps || 0), 0);
  const outBps = links.reduce((sum, { link }) => sum + (link.outBps || 0), 0);
  const errors = links.reduce(
    (sum, { link }) => sum + (link.inErrors || 0) + (link.outErrors || 0),
    0,
  );
  const inRate = rateParts(inBps);
  const outRate = rateParts(outBps);

  dom.kpis.innerHTML = `
    <article class="kpi">
      <span class="kpi-label">устройства</span>
      <div class="kpi-value"><b>${online}</b><em>/ ${devices.length}</em></div>
      <span class="kpi-sub"><i class="dot ${online === devices.length && devices.length ? 'mint' : 'gray'}"></i>онлайн</span>
    </article>
    <article class="kpi ${down ? 'alarm' : ''}">
      <span class="kpi-label">линки</span>
      <div class="kpi-value"><b>${up}</b><em>/ ${links.length}</em></div>
      <span class="kpi-sub"><i class="dot ${down ? 'red' : 'mint'}"></i>${down ? `${down} down` : 'все в норме'}${errors ? ` · ${errors} ошибок` : ''}</span>
    </article>
    <article class="kpi">
      <span class="kpi-label">входящий</span>
      <div class="kpi-value"><b>${inRate.value}</b><span class="unit">${inRate.unit} ↓</span></div>
      <span class="kpi-sub"><i class="dot mint"></i>суммарно по линкам</span>
    </article>
    <article class="kpi">
      <span class="kpi-label">исходящий</span>
      <div class="kpi-value"><b>${outRate.value}</b><span class="unit">${outRate.unit} ↑</span></div>
      <span class="kpi-sub"><i class="dot blue"></i>суммарно по линкам</span>
    </article>`;
}

function renderMap() {
  const svg = dom.map;
  const devices = snapshot.devices;
  if (!devices.length) {
    svg.setAttribute('viewBox', '0 0 920 190');
    svg.innerHTML = '<text x="460" y="96" text-anchor="middle" class="map-empty">добавь первое устройство — и здесь появится карта</text>';
    return;
  }

  const rowH = 58;
  const gap = 16;
  const top = 26;
  const bottom = 26;
  const height = Math.max(240, top + devices.length * (rowH + gap) - gap + bottom);
  const coreY = Math.round(height / 2);
  const coreX = 40;
  const coreW = 158;
  const coreH = 76;
  const nodeX = 548;
  const nodeW = 332;
  const nodeH = rowH;

  let paths = '';
  let nodes = '';

  devices.forEach((device, index) => {
    const y = top + index * (rowH + gap) + rowH / 2;
    const state = deviceState(device);
    const inBps = device.links.reduce((sum, link) => sum + (link.inBps || 0), 0);
    const outBps = device.links.reduce((sum, link) => sum + (link.outBps || 0), 0);
    const util = Math.max(0, ...device.links.map((link) => link.utilization || 0));
    const duration = (1.6 - (Math.min(util, 100) / 100) * 1.1).toFixed(2);
    const path = `M ${coreX + coreW} ${coreY} C ${coreX + coreW + 130} ${coreY}, ${nodeX - 130} ${y}, ${nodeX} ${y}`;

    paths += `<path class="map-link ${state === 'down' ? 'down' : ''}" d="${path}"/>`;
    paths += `<path class="map-flow ${state === 'up' ? '' : state === 'down' ? 'down' : 'idle'}" d="${path}" style="animation-duration:${duration}s"/>`;

    const rateClass = state === 'down' ? 'node-rate down' : 'node-rate';
    const rateText = state === 'down'
      ? 'нет связи'
      : `↓ ${compactRate(inBps)} · ↑ ${compactRate(outBps)}`;
    nodes += `
      <g class="map-node ${state}" data-device-id="${esc(device.id)}" tabindex="0" role="link" aria-label="${esc(device.name)}, ${esc(device.host)}">
        <rect class="node-shell" x="${nodeX}" y="${y - nodeH / 2}" width="${nodeW}" height="${nodeH}" rx="12"/>
        <circle class="node-dot" cx="${nodeX + 18}" cy="${y}" r="3.5"/>
        <text class="node-title" x="${nodeX + 32}" y="${y - 5}">${esc(truncate(device.name, 23))}</text>
        <text class="node-sub" x="${nodeX + 32}" y="${y + 12}">${esc(device.host)} · ${device.links.length} ${device.links.length === 1 ? 'линк' : 'линка'}</text>
        <text class="${rateClass}" x="${nodeX + nodeW - 14}" y="${y + 4}" text-anchor="end">${esc(rateText)}</text>
      </g>`;
  });

  svg.setAttribute('viewBox', `0 0 920 ${height}`);
  svg.innerHTML = `
    <defs>
      <linearGradient id="mapGrad" x1="0" y1="0" x2="1" y2="0">
        <stop offset="0" stop-color="#6ef2c0"/>
        <stop offset="1" stop-color="#7aa2ff"/>
      </linearGradient>
    </defs>
    <g class="map-core">
      <rect x="${coreX}" y="${coreY - coreH / 2}" width="${coreW}" height="${coreH}" rx="14"/>
      <circle class="core-dot" cx="${coreX + 22}" cy="${coreY - 12}" r="4"/>
      <text class="core-title" x="${coreX + 34}" y="${coreY - 7}">CORE</text>
      <text class="core-sub" x="${coreX + 20}" y="${coreY + 16}">uplink / агрегация</text>
      <text class="core-sub" x="${coreX + 20}" y="${coreY + 30}">${devices.length} ${devices.length === 1 ? 'устройство' : 'устройства'}</text>
    </g>
    ${paths}
    ${nodes}`;
}

function sparkline(history) {
  const width = 300;
  const height = 44;
  const pad = 2;
  if (!Array.isArray(history) || history.length < 2) {
    return `<svg class="spark" viewBox="0 0 ${width} ${height}" preserveAspectRatio="none" aria-hidden="true">
      <line class="spark-base" x1="0" y1="${height - pad}" x2="${width}" y2="${height - pad}"/>
      <text class="spark-empty" x="0" y="24">собираю историю…</text>
    </svg>`;
  }
  const points = history.slice(-120);
  const max = Math.max(1000, ...points.map((point) => Math.max(point.in || 0, point.out || 0)));
  const n = points.length;
  const x = (i) => pad + (i / (n - 1)) * (width - pad * 2);
  const y = (value) => height - pad - (Math.min(value, max) / max) * (height - pad * 2);
  const line = (key) => points
    .map((point, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(point[key] || 0).toFixed(1)}`)
    .join(' ');
  const area = `${line('in')} L ${x(n - 1).toFixed(1)},${height - pad} L ${x(0).toFixed(1)},${height - pad} Z`;
  const gradientId = `sparkGrad${++sparkSeq}`;

  return `<svg class="spark" viewBox="0 0 ${width} ${height}" preserveAspectRatio="none" aria-hidden="true">
    <defs>
      <linearGradient id="${gradientId}" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stop-color="rgba(110,242,192,.20)"/>
        <stop offset="1" stop-color="rgba(110,242,192,0)"/>
      </linearGradient>
    </defs>
    <line class="spark-base" x1="0" y1="${height - pad}" x2="${width}" y2="${height - pad}"/>
    <path d="${area}" fill="url(#${gradientId})" stroke="none"/>
    <path class="spark-in" d="${line('in')}"/>
    <path class="spark-out" d="${line('out')}"/>
  </svg>`;
}

function renderCards() {
  const links = allLinks();
  dom.empty.hidden = links.length > 0;

  const up = links.filter(({ device, link }) => linkState(device, link) === 'up').length;
  dom.linksSummary.textContent = links.length
    ? `${up} из ${links.length} активны`
    : 'нет подключений';

  const intervals = snapshot.devices.map((device) => device.interval).filter(Boolean);
  dom.pollHint.textContent = intervals.length ? String(Math.min(...intervals)) : '—';

  dom.cards.innerHTML = links.map(({ device, link }) => {
    const state = linkState(device, link);
    const inRate = rateParts(link.inBps);
    const outRate = rateParts(link.outBps);
    const load = Number.isFinite(link.utilization) ? link.utilization : null;
    const loadClass = load === null ? '' : load >= 80 ? 'hot' : load >= 55 ? 'warm' : '';
    const barWidth = load === null ? 0 : Math.max(load > 0 ? 2 : 0, Math.min(load, 100));
    const errorCount = (link.inErrors || 0) + (link.outErrors || 0);
    const errorLabel = Number.isFinite(link.inErrors) || Number.isFinite(link.outErrors)
      ? `${errorCount} ошибок`
      : 'ошибки —';
    const alias = link.alias || link.descr || 'без описания';
    const deviceError = device.status === 'down' && device.error
      ? `<div class="card-error">${esc(device.error)}</div>`
      : '';

    return `
      <article class="link-card ${state}" data-device="${esc(device.id)}">
        <header class="link-head">
          <div class="link-dev">
            <span class="status-dot ${state}" aria-hidden="true"></span>
            <div class="link-dev-text">
              <b>${esc(device.name)}</b>
              <small>${esc(device.host)} · ${esc(link.name)}</small>
            </div>
          </div>
          <span class="speed-pill">${speedLabel(link.speedBps)}</span>
          <button class="card-del" type="button" data-del="${esc(device.id)}" title="Удалить устройство" aria-label="Удалить устройство ${esc(device.name)}">×</button>
        </header>
        <p class="link-alias" title="${esc(alias)}">${esc(alias)}</p>
        <div class="link-rates">
          <div class="rate ${Number.isFinite(link.inBps) ? '' : 'empty'}">
            <span aria-hidden="true">↓</span><b>${inRate.value}</b><i>${inRate.unit}</i>
          </div>
          <div class="rate out ${Number.isFinite(link.outBps) ? '' : 'empty'}">
            <span aria-hidden="true">↑</span><b>${outRate.value}</b><i>${outRate.unit}</i>
          </div>
        </div>
        <div class="util">
          <div class="util-bar"><span class="${loadClass}" style="width:${barWidth}%"></span></div>
          <div class="util-meta">
            <span>загрузка ${load === null ? '—' : `${pct(load)}%`}</span>
            <span class="err ${errorCount > 0 ? 'hot' : ''}">${errorLabel}</span>
            <span>up ${uptimeLabel(device.sysUpTimeSec)}</span>
          </div>
        </div>
        ${sparkline(link.history)}
        ${deviceError}
      </article>`;
  }).join('');
}

function renderUpdated() {
  if (!lastUpdate) {
    dom.updatedAt.textContent = 'подключение…';
    return;
  }
  const seconds = Math.max(0, Math.round((Date.now() - lastUpdate) / 1000));
  if (seconds < 4) dom.updatedAt.textContent = 'обновлено только что';
  else if (seconds < 60) dom.updatedAt.textContent = `обновлено ${seconds} с назад`;
  else dom.updatedAt.textContent = `обновлено ${Math.round(seconds / 60)} мин назад`;
}

/* ---------- data flow ---------- */

function applyState(next) {
  snapshot = next;
  lastUpdate = Number(next.updatedAt) || Date.now();
  render();
}

async function api(path, options = {}) {
  const response = await fetch(path, {
    headers: { 'Content-Type': 'application/json' },
    ...options,
  });
  if (!response.ok) {
    let message = `HTTP ${response.status}`;
    try {
      const data = await response.json();
      if (data?.error) message = data.error;
    } catch {
      // keep the HTTP status
    }
    throw new Error(message);
  }
  if (response.status === 204) return null;
  return response.json();
}

async function refresh() {
  dom.refreshBtn.classList.add('spin');
  try {
    applyState(await api('/api/state'));
  } catch (error) {
    showToast(`не удалось обновить: ${error.message}`, 'error');
  } finally {
    setTimeout(() => dom.refreshBtn.classList.remove('spin'), 400);
  }
}

function setLive(online) {
  dom.livePill.classList.toggle('offline', !online);
  dom.liveText.textContent = online ? (snapshot?.demo ? 'demo live' : 'live') : 'offline';
}

function connectEvents() {
  // ?static=1 отключает SSE: удобно для скриншотов и проверки в headless-браузере
  if (new URLSearchParams(location.search).has('static')) return;
  const source = new EventSource('/api/events');
  source.onopen = () => setLive(true);
  source.onmessage = (event) => {
    try {
      applyState(JSON.parse(event.data));
      setLive(true);
    } catch {
      // ignore a malformed frame, the next one will arrive shortly
    }
  };
  source.onerror = () => setLive(false);
}

/* ---------- toast ---------- */

function showToast(message, kind = '') {
  dom.toast.textContent = message;
  dom.toast.className = `toast show ${kind}`.trim();
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => dom.toast.classList.remove('show'), 4200);
}

/* ---------- add device dialog ---------- */

function openDialog() {
  dom.dialog.showModal();
  setTimeout(() => dom.form.elements.host?.focus(), 80);
}

function closeDialog() {
  dom.dialog.close();
}

function formSignature() {
  const data = new FormData(dom.form);
  return ['host', 'community', 'port', 'version'].map((key) => String(data.get(key) || '')).join('|');
}

function invalidateProbe() {
  probed = null;
  probedFor = '';
  dom.ifaceBox.hidden = true;
  dom.ifaceList.innerHTML = '';
  dom.ifaceCount.textContent = 'выбрано 0';
  dom.saveBtn.disabled = true;
  dom.probeStatus.textContent = '';
  dom.probeStatus.className = 'probe-status';
}

function updateSelection() {
  const checked = $$('input[type="checkbox"]:checked', dom.ifaceList).length;
  dom.ifaceCount.textContent = `выбрано ${checked}`;
  dom.saveBtn.disabled = checked === 0 || !probed;
}

function renderInterfaces(interfaces) {
  dom.ifaceList.innerHTML = interfaces.map((item) => {
    const name = item.alias || item.name || `if${item.ifIndex}`;
    const sub = item.descr || item.name || '';
    const up = item.operStatus === 1;
    return `
      <label class="iface-row">
        <span class="iface-check">
          <input type="checkbox" value="${item.ifIndex}" data-recommended="${item.recommended ? '1' : '0'}" ${item.recommended ? 'checked' : ''}>
        </span>
        <span class="iface-name">
          <b>${esc(name)}</b>
          <small>${esc(sub)} · ifIndex ${item.ifIndex}</small>
        </span>
        <span class="iface-speed">${speedLabel(item.speedBps)}</span>
        <span class="iface-state ${up ? 'up' : 'down'}">${up ? 'up' : 'down'}</span>
      </label>`;
  }).join('');
  updateSelection();
}

function formFields() {
  const data = new FormData(dom.form);
  return {
    name: String(data.get('name') || '').trim(),
    host: String(data.get('host') || '').trim(),
    community: String(data.get('community') || '').trim(),
    port: Number(data.get('port')) || 161,
    version: String(data.get('version') || '2c'),
    interval: Number(data.get('interval')) || 10,
  };
}

async function probe() {
  const fields = formFields();
  if (!fields.host || !fields.community) {
    dom.probeStatus.textContent = 'нужны IP и SNMP community';
    dom.probeStatus.className = 'probe-status error';
    return;
  }
  probed = null;
  probedFor = '';
  dom.saveBtn.disabled = true;
  dom.ifaceBox.hidden = true;
  dom.probeBtn.disabled = true;
  dom.probeStatus.textContent = 'проверяю устройство…';
  dom.probeStatus.className = 'probe-status';

  try {
    const result = await api('/api/probe', {
      method: 'POST',
      body: JSON.stringify(fields),
    });
    if (!result.interfaces?.length) {
      throw new Error('устройство не вернуло ни одного интерфейса');
    }
    probed = result;
    probedFor = formSignature();
    dom.probeStatus.textContent = `${result.sysName} · ${result.interfaces.length} интерфейсов`;
    dom.probeStatus.className = 'probe-status ok';
    dom.ifaceBox.hidden = false;
    renderInterfaces(result.interfaces);
  } catch (error) {
    dom.probeStatus.textContent = error.message;
    dom.probeStatus.className = 'probe-status error';
    dom.saveBtn.disabled = true;
  } finally {
    dom.probeBtn.disabled = false;
  }
}

async function saveDevice(event) {
  event.preventDefault();
  if (!probed || probedFor !== formSignature()) {
    dom.probeStatus.textContent = 'сначала проверь устройство и выбери интерфейсы';
    dom.probeStatus.className = 'probe-status error';
    return;
  }
  const ifIndexes = $$('input[type="checkbox"]:checked', dom.ifaceList).map((input) => Number(input.value));
  if (!ifIndexes.length) {
    dom.probeStatus.textContent = 'выбери хотя бы один интерфейс';
    dom.probeStatus.className = 'probe-status error';
    return;
  }

  dom.saveBtn.disabled = true;
  dom.saveBtn.textContent = 'добавляю…';
  try {
    await api('/api/devices', {
      method: 'POST',
      body: JSON.stringify({ ...formFields(), ifIndexes }),
    });
    showToast('устройство добавлено — первые данные уже собираются', 'ok');
    closeDialog();
    invalidateProbe();
    dom.form.reset();
    dom.form.elements.community.value = 'public';
    await refresh();
  } catch (error) {
    showToast(error.message, 'error');
    dom.probeStatus.textContent = error.message;
    dom.probeStatus.className = 'probe-status error';
    dom.saveBtn.disabled = false;
  } finally {
    dom.saveBtn.textContent = 'Добавить';
    updateSelection();
  }
}

async function removeDevice(id) {
  const device = snapshot?.devices.find((item) => item.id === id);
  if (!device) return;
  if (!window.confirm(`Удалить ${device.name} (${device.host}) из мониторинга?`)) return;
  try {
    await api(`/api/devices/${encodeURIComponent(id)}`, { method: 'DELETE' });
    showToast(`устройство ${device.host} удалено`);
    await refresh();
  } catch (error) {
    showToast(error.message, 'error');
  }
}

/* ---------- events ---------- */

function bind() {
  dom.refreshBtn.addEventListener('click', refresh);
  dom.addBtn.addEventListener('click', openDialog);
  dom.emptyAddBtn.addEventListener('click', openDialog);
  dom.closeDialog.addEventListener('click', closeDialog);
  dom.cancelBtn.addEventListener('click', closeDialog);
  dom.probeBtn.addEventListener('click', probe);
  dom.form.addEventListener('submit', saveDevice);

  dom.dialog.addEventListener('click', (event) => {
    if (event.target === dom.dialog) closeDialog();
  });

  dom.ifaceList.addEventListener('change', updateSelection);
  dom.selectRecommended.addEventListener('click', () => {
    $$('input[type="checkbox"]', dom.ifaceList).forEach((input) => {
      input.checked = input.dataset.recommended === '1';
    });
    updateSelection();
  });
  dom.clearSelection.addEventListener('click', () => {
    $$('input[type="checkbox"]', dom.ifaceList).forEach((input) => { input.checked = false; });
    updateSelection();
  });

  $$('.field input, .field select', dom.form).forEach((input) => {
    input.addEventListener('input', () => {
      if (probed && formSignature() !== probedFor) invalidateProbe();
    });
  });

  dom.cards.addEventListener('click', (event) => {
    const button = event.target.closest('[data-del]');
    if (button) removeDevice(button.dataset.del);
  });

  const focusCard = (deviceId) => {
    const card = dom.cards.querySelector(`.link-card[data-device="${CSS.escape(deviceId)}"]`);
    if (!card) return;
    card.scrollIntoView({ behavior: 'smooth', block: 'center' });
    card.animate(
      [
        { borderColor: 'rgba(110,242,192,.75)', boxShadow: '0 0 0 3px rgba(110,242,192,.16)' },
        { borderColor: 'rgba(255,255,255,.075)', boxShadow: '0 0 0 0 rgba(110,242,192,0)' },
      ],
      { duration: 1200, easing: 'ease-out' },
    );
  };

  dom.map.addEventListener('click', (event) => {
    const node = event.target.closest('.map-node');
    if (node) focusCard(node.dataset.deviceId);
  });
  dom.map.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    const node = event.target.closest('.map-node');
    if (!node) return;
    event.preventDefault();
    focusCard(node.dataset.deviceId);
  });

  setInterval(renderUpdated, 1000);
}

async function init() {
  bind();
  try {
    applyState(await api('/api/state'));
  } catch (error) {
    showToast(`не удалось загрузить состояние: ${error.message}`, 'error');
  }
  connectEvents();
}

init();
