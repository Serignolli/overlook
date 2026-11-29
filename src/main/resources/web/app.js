// Overlook: frontend sem build. Só fala com a API local em /api.
import uPlot from './vendor/uplot/uPlot.esm.js';

const CSRF = document.querySelector('meta[name="overlook-csrf"]').content;
const DEMO = document.querySelector('meta[name="overlook-demo"]').content === 'true';

// Ordem validada para daltonismo (dataviz validate_palette): violeta, rosa, amarelo, aqua,
// laranja, azul, vermelho, verde. Cada modo tem seus próprios tons; nunca gerar uma 9ª cor.
const PALETTE_LIGHT = ['#7048e8', '#d6398a', '#eda100', '#1baf7a', '#eb6834', '#2a78d6', '#e34948', '#008300'];
const PALETTE_DARK = ['#8a6cf0', '#e0559b', '#c98500', '#199e70', '#d95926', '#3987e5', '#e66767', '#008300'];
const darkQuery = window.matchMedia('(prefers-color-scheme: dark)');
const palette = () => (darkQuery.matches ? PALETTE_DARK : PALETTE_LIGHT);
const OTHERS_COLOR = '#9a92a8';
const DIMENSION_TITLES = {
  pages: ['Páginas mais acessadas', 'Página'],
  referrers: ['Referrers', 'Origem'],
  countries: ['Países', 'País'],
  devices: ['Dispositivos', 'Dispositivo'],
  events: ['Eventos', 'Evento'],
  os: ['Sistemas operacionais', 'Sistema'],
  browsers: ['Navegadores', 'Navegador'],
  hostnames: ['Domínios', 'Domínio'],
  utmSource: ['UTM source', 'Source'],
  utmMedium: ['UTM medium', 'Medium'],
  utmCampaign: ['UTM campaign', 'Campanha'],
};
// carregados logo; os outros só quando o usuário abre "Mais detalhes", para não pesar a tela
const PRIMARY_DIMENSIONS = new Set(['pages', 'referrers', 'countries', 'devices', 'events']);
const PLAN_NAMES = { hobby: 'Hobby', pro: 'Pro', enterprise: 'Enterprise' };
const RANGE_DAYS = { '24h': 1, '7d': 7, '30d': 30, '90d': 90 };
const ANALYTICS_DOCS = 'https://vercel.com/docs/analytics/quickstart';

const nf = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 0 });
const nfCompact = new Intl.NumberFormat('pt-BR', { notation: 'compact', maximumFractionDigits: 1 });
const pf = new Intl.NumberFormat('pt-BR', { style: 'percent', maximumFractionDigits: 1, signDisplay: 'exceptZero' });
const dayFmt = new Intl.DateTimeFormat('pt-BR', { day: '2-digit', month: 'short', timeZone: 'UTC' });
const hourFmt = new Intl.DateTimeFormat('pt-BR', { hour: '2-digit', minute: '2-digit', timeZone: 'UTC' });
const dayHourFmt = new Intl.DateTimeFormat('pt-BR', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'UTC' });
const stampFmt = new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeStyle: 'medium' });

const $ = (sel) => document.querySelector(sel);

// ------------------------------------------------------------------ estado na URL

const state = {
  scope: null,
  range: null,
  since: null,
  until: null,
  env: null,
  projects: new Set(),
  project: null,
};
let settings = null;
let capabilities = null;
let limits = null;
let projectList = [];
let charts = [];
let retryTimer = null;
let refreshTimer = null;
let loadToken = 0;

function readUrl() {
  const p = new URLSearchParams(location.search);
  state.scope = p.get('scope');
  state.range = p.get('range');
  state.since = p.get('since');
  state.until = p.get('until');
  state.env = p.get('env');
  state.projects = new Set((p.get('projects') || '').split(',').filter(Boolean));
  state.project = p.get('project');
}

function writeUrl(push = true) {
  const p = new URLSearchParams();
  if (state.scope) p.set('scope', state.scope);
  if (state.range === 'custom') {
    p.set('range', 'custom');
    if (state.since) p.set('since', state.since);
    if (state.until) p.set('until', state.until);
  } else if (state.range) {
    p.set('range', state.range);
  }
  if (state.env) p.set('env', state.env);
  if (state.projects.size) p.set('projects', [...state.projects].join(','));
  if (state.project) p.set('project', state.project);
  const url = `${location.pathname}?${p}`;
  if (push) history.pushState(null, '', url); else history.replaceState(null, '', url);
}

function queryParams(extra = {}) {
  const p = new URLSearchParams();
  if (state.scope) p.set('scope', state.scope);
  if (state.range === 'custom') {
    if (state.since) p.set('since', state.since);
    if (state.until) p.set('until', state.until);
  } else if (state.range) {
    p.set('range', state.range);
  }
  if (state.env) p.set('env', state.env);
  for (const [k, v] of Object.entries(extra)) if (v != null) p.set(k, v);
  return p.toString();
}

// ------------------------------------------------------------------ API

class ApiError extends Error {
  constructor(status, body) {
    super(body?.error?.message || `Erro ${status}`);
    this.status = status;
    this.code = body?.error?.code || `HTTP_${status}`;
    this.action = body?.error?.action || null;
    this.retryAfterSeconds = body?.error?.retryAfterSeconds || null;
  }
}

async function api(path, { method = 'GET', body } = {}) {
  const headers = { Accept: 'application/json' };
  if (method !== 'GET') {
    headers['X-Overlook-Csrf'] = CSRF;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
  }
  let res;
  try {
    res = await fetch(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  } catch {
    throw new ApiError(0, { error: { code: 'OFFLINE', message: 'O Overlook parou de responder.', action: 'Confira se o processo ainda está rodando.' } });
  }
  if (res.status === 204) return null;
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new ApiError(res.status, data);
  return data;
}

// ------------------------------------------------------------------ helpers de DOM

function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === 'class') node.className = v;
    else if (k === 'text') node.textContent = v;
    else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else node.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) {
    if (c == null || c === false) continue;
    node.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return node;
}

function errorBlock(err, onRetry) {
  const box = el('div', { class: 'block-error', role: 'alert' },
    el('strong', { text: err.message }),
    err.action ? el('span', { class: 'action', text: err.action }) : null);
  if (err.retryAfterSeconds && onRetry) {
    const counter = el('span', { class: 'action' });
    box.append(counter);
    let left = err.retryAfterSeconds;
    const tick = () => {
      counter.textContent = `Nova tentativa em ${left}s…`;
      if (left-- <= 0) { clearInterval(retryTimer); onRetry(); }
    };
    clearInterval(retryTimer);
    retryTimer = setInterval(tick, 1000);
    tick();
  } else if (err.code === 'RETENTION_LIMIT') {
    if (!limits?.historyEnabled) {
      box.append(el('div', {}, el('button', { class: 'link', type: 'button', onclick: openSettings, text: 'Configurar histórico local' })));
    }
  } else if (onRetry) {
    box.append(el('div', {}, el('button', { class: 'link', type: 'button', onclick: onRetry, text: 'Tentar de novo' })));
  }
  return box;
}

function delta(change) {
  if (change == null || !isFinite(change)) return null;
  const cls = Math.abs(change) < 0.005 ? 'flat' : change > 0 ? 'up' : 'down';
  const arrow = cls === 'up' ? '▲' : cls === 'down' ? '▼' : '';
  return el('span', { class: `delta ${cls}`, title: 'Contra o período anterior, só com buckets fechados' },
    `${arrow} ${pf.format(change)}`.trim());
}

function fmt(n) {
  return n == null ? '–' : nf.format(n);
}

function rangeLabel() {
  if (state.range === 'custom') return 'período personalizado';
  return { '24h': 'últimas 24h', '7d': 'últimos 7 dias', '30d': 'últimos 30 dias', '90d': 'últimos 90 dias' }[state.range] || '';
}

// ------------------------------------------------------------------ cabeçalho

function syncControls() {
  for (const b of document.querySelectorAll('#range-group button')) {
    b.setAttribute('aria-checked', String(b.dataset.range === state.range));
  }
  for (const b of document.querySelectorAll('#env-group button')) {
    b.setAttribute('aria-checked', String(b.dataset.env === state.env));
  }
  $('#custom-range').hidden = state.range !== 'custom';
  $('#since-input').value = state.since || '';
  $('#until-input').value = state.until || '';
  $('#scope-select').value = state.scope || '';
  const n = state.projects.size;
  $('#project-picker-label').textContent = n === 0 ? 'Todos os projetos' : n === 1 ? '1 projeto' : `${n} projetos`;
  for (const input of document.querySelectorAll('#picker-list input')) {
    input.checked = state.projects.has(input.value);
  }
  $('#project-picker').hidden = !!state.project;
  applyLimits();
}

function buildPicker() {
  const list = $('#picker-list');
  list.replaceChildren(...projectList.map((p) =>
    el('label', {},
      el('input', { type: 'checkbox', value: p.id, onchange: (e) => {
        if (e.target.checked) state.projects.add(p.id); else state.projects.delete(p.id);
        writeUrl();
        syncControls();
        render();
      } }),
      el('span', { text: p.name }))));
}

function wireControls() {
  for (const b of document.querySelectorAll('#range-group button')) {
    b.addEventListener('click', () => {
      state.range = b.dataset.range;
      if (state.range === 'custom') {
        if (!state.since) {
          const d = new Date(Date.now() - 13 * 86400e3);
          state.since = d.toISOString().slice(0, 10);
          state.until = new Date().toISOString().slice(0, 10);
        }
        syncControls();
        return;
      }
      state.since = state.until = null;
      writeUrl();
      syncControls();
      render();
    });
  }
  $('#apply-custom').addEventListener('click', () => {
    state.since = $('#since-input').value || null;
    state.until = $('#until-input').value || null;
    writeUrl();
    render();
  });
  for (const b of document.querySelectorAll('#env-group button')) {
    b.addEventListener('click', () => {
      state.env = b.dataset.env;
      writeUrl();
      syncControls();
      render();
    });
  }
  $('#scope-select').addEventListener('change', async (e) => {
    state.scope = e.target.value;
    state.projects.clear();
    state.project = null;
    writeUrl();
    await loadScopeData();
    render();
  });
  $('#picker-all').addEventListener('click', () => {
    state.projects.clear();
    writeUrl();
    syncControls();
    render();
  });
  $('#picker-none').addEventListener('click', () => {
    state.projects.clear();
    writeUrl();
    syncControls();
    render();
  });
  document.addEventListener('click', (e) => {
    const picker = $('#project-picker');
    if (picker.open && !picker.contains(e.target)) picker.open = false;
  });
  $('#refresh-btn').addEventListener('click', async () => {
    const btn = $('#refresh-btn');
    btn.classList.add('spinning');
    try {
      await api('/api/refresh', { method: 'POST' });
      await boot(false);
    } finally {
      btn.classList.remove('spinning');
    }
  });
  $('#back-link').addEventListener('click', (e) => {
    e.preventDefault();
    state.project = null;
    writeUrl();
    syncControls();
    render();
  });
  $('#brand-link').addEventListener('click', (e) => {
    e.preventDefault();
    state.project = null;
    state.projects.clear();
    writeUrl();
    syncControls();
    render();
  });
  window.addEventListener('popstate', () => {
    readUrl();
    syncControls();
    render();
  });
  wireSettings();
}

// ------------------------------------------------------------------ saúde da CLI

function showHealthBanner(err, cli) {
  const banner = $('#health-banner');
  const actions = el('div', {},
    el('button', { class: 'btn small', type: 'button', onclick: () => boot(false), text: 'Tentar de novo' }));
  if (err.code === 'CLI_NOT_FOUND') {
    actions.append(' ', el('button', { class: 'btn small', type: 'button', onclick: openSettings, text: 'Informar caminho da CLI' }));
  }
  const detail = [];
  if (err.action) detail.push(err.action);
  if (cli?.version && cli?.minimumVersion && err.code === 'CLI_OUTDATED') {
    detail.push(`Versão atual: ${cli.version}. Mínima: ${cli.minimumVersion}.`);
  }
  banner.replaceChildren(
    el('div', {}, el('strong', { text: err.message }), detail.length ? el('span', { text: detail.join(' ') }) : null),
    actions);
  banner.hidden = false;
}

function hideHealthBanner() {
  $('#health-banner').hidden = true;
}

function showWarnings(list) {
  const box = $('#warnings');
  if (!list || !list.length) {
    box.hidden = true;
    return;
  }
  box.replaceChildren(...list.map((w) => el('p', { text: w })));
  box.hidden = false;
}

// ------------------------------------------------------------------ boot

async function boot(first = true) {
  hideHealthBanner();
  try {
    settings = await api('/api/settings');
    if (!state.range) state.range = settings.config.defaultRange;
    if (!state.env) state.env = settings.config.productionOnly ? 'production' : 'all';
    setupAutoRefresh();

    const health = await api('/api/health');
    $('#demo-badge').hidden = !health.app.demo;
    $('#app-version').textContent = health.app.version;
    const cli = health.cli;
    if (cli.errorCode) {
      showHealthBanner({ code: cli.errorCode, message: cli.errorMessage, action: cli.errorAction }, cli);
      hideViews();
      return;
    }
    const scopes = await api('/api/scopes');
    const select = $('#scope-select');
    select.replaceChildren(...scopes.scopes.map((s) =>
      el('option', { value: s.slug, text: s.name && s.name !== s.slug ? `${s.name} (${s.slug})` : s.slug })));
    if (!state.scope || !scopes.scopes.some((s) => s.slug === state.scope)) state.scope = scopes.defaultScope;
    writeUrl(false);
    await loadScopeData();
    syncControls();
    render();
  } catch (err) {
    showHealthBanner(err);
    hideViews();
  }
  if (first) wireControls();
}

async function loadScopeData() {
  const scope = encodeURIComponent(state.scope);
  const [projects, caps, lim] = await Promise.all([
    api(`/api/projects?scope=${scope}`),
    api(`/api/capabilities?scope=${scope}`),
    api(`/api/limits?scope=${scope}`),
  ]);
  projectList = projects.projects.slice().sort((a, b) => a.name.localeCompare(b.name));
  capabilities = caps;
  limits = lim;
  buildPicker();
  syncControls();
}

async function reloadLimits() {
  try {
    limits = await api(`/api/limits?scope=${encodeURIComponent(state.scope)}`);
  } catch {
    // mantém o que tinha
  }
  syncControls();
}

/** Selo do plano e períodos que o plano não alcança (liberados quando há histórico local). */
function applyLimits() {
  const badge = $('#plan-badge');
  const days = limits?.retentionDays;
  if (limits?.plan || days) {
    const plan = PLAN_NAMES[limits.plan] || limits.plan || 'Plano';
    badge.textContent = days ? `${plan} · ${days} dias` : plan;
    badge.title = (days ? `A Vercel libera os últimos ${days} dias de Web Analytics neste escopo.` : '')
      + (limits.historyEnabled ? ' Histórico local ligado.' : '');
    badge.hidden = false;
  } else {
    badge.hidden = true;
  }
  const blocked = (n) => !limits?.historyEnabled && days && n > days - 1;
  for (const b of document.querySelectorAll('#range-group button')) {
    const n = RANGE_DAYS[b.dataset.range];
    const off = n != null && blocked(n);
    b.disabled = !!off;
    b.title = off ? `O plano libera só os últimos ${days} dias. Ligue o histórico local nas configurações para guardar mais.` : '';
  }
  // no período personalizado, a data mínima é o que a Vercel ou o histórico local alcançam
  const floors = [limits?.availableSince, limits?.historyEnabled ? limits?.historyOldest : null].filter(Boolean);
  const min = floors.length ? floors.sort()[0].slice(0, 10) : '';
  $('#since-input').min = min;
  $('#until-input').min = min;
}

function hideViews() {
  $('#view-overview').hidden = true;
  $('#view-project').hidden = true;
}

function setupAutoRefresh() {
  clearInterval(refreshTimer);
  const ar = settings?.config?.autoRefresh;
  if (ar?.enabled) {
    refreshTimer = setInterval(() => render(), Math.max(15, ar.intervalMinutes) * 60e3);
  }
}

function render() {
  clearInterval(retryTimer);
  destroyCharts();
  if (state.project) renderProject(); else renderOverview();
}

// ------------------------------------------------------------------ tela consolidada

function cardSkeleton() {
  return el('div', { class: 'card' }, el('div', { class: 'skeleton', text: '' }), el('div', { class: 'skeleton value' }));
}

function card({ label, value, previous, change, note, error, available = true }, onRetry) {
  const node = el('div', { class: 'card' }, el('span', { class: 'card-label', text: label }));
  if (error) {
    node.append(errorBlock(error, onRetry));
    return node;
  }
  if (!available) {
    node.append(el('span', { class: 'card-value muted', text: '–' }), note ? el('span', { class: 'card-note', text: note }) : null);
    return node;
  }
  node.append(el('span', { class: 'card-value', text: fmt(value) }));
  const meta = el('div', { class: 'card-meta' });
  const d = delta(change);
  if (d) meta.append(d);
  if (previous != null) meta.append(el('span', { text: `anterior: ${fmt(previous)}` }));
  node.append(meta);
  if (note) node.append(el('span', { class: 'card-note', text: note }));
  return node;
}

async function renderOverview() {
  const token = ++loadToken;
  $('#view-project').hidden = true;
  $('#view-overview').hidden = false;
  $('#cards').replaceChildren(cardSkeleton(), cardSkeleton(), cardSkeleton());
  $('#overview-chart').replaceChildren(el('div', { class: 'skeleton chart' }));
  $('#overview-legend').replaceChildren();
  $('#ranking').replaceChildren(el('div', { class: 'skeleton' }), el('div', { class: 'skeleton' }));
  $('#chart-note').textContent = rangeLabel();
  showWarnings([]);

  let data;
  try {
    data = await api(`/api/overview?${queryParams()}`);
  } catch (err) {
    if (token !== loadToken) return;
    const retry = () => renderOverview();
    $('#cards').replaceChildren(card({ label: 'Page views', error: err }, retry));
    $('#overview-chart').replaceChildren(errorBlock(err));
    $('#ranking').replaceChildren(errorBlock(err));
    return;
  }
  if (token !== loadToken) return;
  $('#fetched-at').textContent = `Dados de ${stampFmt.format(new Date(data.fetchedAt))}${data.stale ? ' (cache)' : ''}`;
  showWarnings(data.warnings);

  const selected = state.projects;
  const rows = selected.size ? data.projects.filter((r) => selected.has(r.id)) : data.projects;
  const { pageViews, events, visitors } = data.cards;
  const retry = () => renderOverview();
  if (selected.size) {
    const pv = rows.reduce((s, r) => s + r.pageViews, 0);
    const vis = rows.reduce((s, r) => s + (r.visitors || 0), 0);
    $('#cards').replaceChildren(
      card({ label: 'Page views', value: pv, note: 'Projetos selecionados. A variação aparece por projeto no ranking.' }),
      card({ ...events, note: 'Todos os projetos do escopo: a CLI não separa eventos por projeto nesta consulta.' }, retry),
      card({ ...visitors, value: visitors.available && !visitors.error ? vis : visitors.value, previous: null, change: null,
        note: visitors.available ? `Soma dos visitantes dos projetos selecionados. ${visitors.note || ''}` : visitors.note }, retry));
  } else {
    $('#cards').replaceChildren(card(pageViews, retry), card(events, retry), card(visitors, retry));
  }

  renderOverviewChart(data, selected);
  renderRanking(rows, data);
}

function renderOverviewChart(data, selected) {
  const container = $('#overview-chart');
  const legend = $('#overview-legend');
  let lines = data.chart.lines;
  if (selected.size) lines = lines.filter((l) => selected.has(l.id));
  if (!lines.length) {
    container.replaceChildren(el('div', { class: 'block-empty', text: 'Nenhum page view no período.' }));
    legend.replaceChildren();
    return;
  }
  const colors = lines.map((l, i) => (l.id === '_others' ? OTHERS_COLOR : palette()[i]));
  container.replaceChildren();
  // horas do mesmo recorte: uma consulta por bloco, com todos os projetos; "Outros" é o resto
  const topIds = new Set(data.chart.lines.map((l) => l.id).filter((id) => id !== '_others'));
  const loadHours = async (since, until) => {
    const res = await api(`/api/overview/chart?${hourParams(since, until)}`);
    const byId = new Map(res.chart.lines.map((l) => [l.id, l.values]));
    const zeros = res.chart.buckets.map(() => 0);
    const others = res.chart.lines.filter((l) => !topIds.has(l.id))
      .reduce((acc, l) => acc.map((v, i) => v + (l.values[i] || 0)), zeros);
    return { buckets: res.chart.buckets, values: lines.map((l) => (l.id === '_others' ? others : byId.get(l.id) || zeros)) };
  };
  drawChart(container, data.chart.buckets, lines.map((l) => ({ name: l.name, values: l.values })), colors,
    data.chart.openBucketIndex, data.range.granularity, false, loadHours);
  legend.replaceChildren(...lines.map((l, i) =>
    el('span', { class: 'legend-item' }, swatch(colors[i]), l.name)));
  if (data.chart.openBucketIndex != null) {
    legend.append(el('span', { class: 'legend-item' }, swatch('var(--open-band)'), 'em andamento'));
  }
  const hiddenSelected = selected.size ? [...selected].filter((id) => !data.chart.lines.some((l) => l.id === id)) : [];
  if (hiddenSelected.length) {
    legend.append(el('span', { class: 'legend-item', text: `${hiddenSelected.length} selecionado(s) fora do top 8 do gráfico` }));
  }
  $('#chart-note').textContent = `${rangeLabel()} · buckets em UTC · ${zoomHint(data.range.granularity)}`;
}

function zoomHint(granularity) {
  return granularity === '1h'
    ? 'role o mouse sobre o gráfico ou arraste para aproximar, duplo clique para voltar'
    : 'role o mouse sobre o gráfico para aproximar até as horas, arraste sobre os dias para abrir só eles, duplo clique para voltar';
}

/** Mesmo escopo e ambiente, num recorte de dias (até 2 dias a Vercel devolve por hora). */
function hourParams(since, until, extra = {}) {
  const p = new URLSearchParams();
  if (state.scope) p.set('scope', state.scope);
  if (state.env) p.set('env', state.env);
  p.set('since', since);
  p.set('until', until);
  for (const [k, v] of Object.entries(extra)) p.set(k, v);
  return p.toString();
}

/** Seleção num gráfico diário: vira um período personalizado só com os dias escolhidos. */
function zoomToDays(fromTs, toTs) {
  const day = (ts) => new Date(ts * 1000).toISOString().slice(0, 10);
  state.range = 'custom';
  state.since = day(fromTs);
  state.until = day(toTs);
  writeUrl();
  syncControls();
  render();
}

function swatch(color) {
  const s = el('span', { class: 'legend-swatch' });
  s.style.background = color;
  return s;
}

function renderRanking(rows, data) {
  const target = $('#ranking');
  if (!rows.length) {
    target.replaceChildren(el('div', { class: 'block-empty', text: 'Nenhum projeto neste escopo.' }));
    return;
  }
  const max = Math.max(1, ...rows.map((r) => r.pageViews));
  const hasVisitors = data.cards.visitors.available && !data.cards.visitors.error;
  const head = el('tr', {},
    el('th', { text: 'Projeto' }),
    el('th', { class: 'bar-cell', text: '' }),
    el('th', { class: 'num', text: 'Page views' }),
    el('th', { class: 'num', text: 'Variação' }),
    hasVisitors ? el('th', { class: 'num', text: 'Visitantes' }) : null);
  const body = rows.map((r) => {
    const bar = el('div', { class: 'bar' });
    bar.style.width = `${(r.pageViews / max) * 100}%`;
    const tr = el('tr', { class: `clickable${r.hasData ? '' : ' no-data'}`, tabindex: '0',
      onclick: () => openProject(r.id),
      onkeydown: (e) => { if (e.key === 'Enter') openProject(r.id); } },
    el('td', {},
      el('span', { class: 'proj-name', text: r.name }),
      r.hasData ? null : el('span', { class: 'proj-sub' },
        'Sem dados no período. ',
        el('a', { href: ANALYTICS_DOCS, target: '_blank', rel: 'noopener noreferrer', onclick: (e) => e.stopPropagation(),
          text: 'Web Analytics está ativado?' }))),
    el('td', { class: 'bar-cell' }, el('div', { class: 'bar-track' }, bar)),
    el('td', { class: 'num', text: fmt(r.pageViews) }),
    el('td', { class: 'num' }, delta(r.change) || el('span', { class: 'muted', text: '–' })),
    hasVisitors ? el('td', { class: 'num', text: fmt(r.visitors) }) : null);
    return tr;
  });
  target.replaceChildren(el('table', {}, el('thead', {}, head), el('tbody', {}, body)));
}

function openProject(id) {
  state.project = id;
  writeUrl();
  syncControls();
  render();
}

// ------------------------------------------------------------------ tela de projeto

async function renderProject() {
  const token = ++loadToken;
  $('#view-overview').hidden = true;
  $('#view-project').hidden = false;
  showWarnings([]);
  const project = projectList.find((p) => p.id === state.project) || { id: state.project, name: state.project };
  $('#project-title').textContent = project.name;
  const url = $('#project-url');
  if (project.productionUrl) {
    url.href = project.productionUrl;
    url.textContent = project.productionUrl.replace(/^https?:\/\//, '');
    url.hidden = false;
  } else {
    url.hidden = true;
  }

  // o servidor tira eventos das capacidades quando o plano recusa; vem do cache, sem chamar a CLI
  try {
    capabilities = await api(`/api/capabilities?scope=${encodeURIComponent(state.scope)}`);
  } catch {
    // segue com as capacidades que já tinha
  }
  if (token !== loadToken) return;

  const metrics = [['pageViews', 'Page views']];
  if (capabilities?.eventMetric) metrics.push(['events', 'Eventos']);
  if (capabilities?.visitors) metrics.push(['visitors', 'Visitantes únicos']);
  $('#project-cards').replaceChildren(...metrics.map(cardSkeleton));
  $('#project-chart').replaceChildren(el('div', { class: 'skeleton chart' }));
  $('#project-chart-note').textContent = rangeLabel();

  const allDims = Object.keys(capabilities?.dimensions || {});
  const dims = allDims.filter((k) => PRIMARY_DIMENSIONS.has(k));
  const extraDims = allDims.filter((k) => !PRIMARY_DIMENSIONS.has(k));
  const base = `/api/projects/${encodeURIComponent(state.project)}`;
  const loadPanels = breakdownPanels($('#breakdowns'), dims, base, token);
  const more = $('#more-details');
  more.hidden = !extraDims.length;
  more.open = false;
  const loadExtra = breakdownPanels($('#breakdowns-extra'), extraDims, base, token);
  more.ontoggle = () => {
    if (more.open && token === loadToken) {
      more.ontoggle = null;
      loadExtra();
    }
  };
  const series = metrics.map(([key]) => api(`${base}/timeseries?${queryParams({ metric: key })}`));
  const results = await Promise.allSettled(series);
  if (token !== loadToken) return;

  $('#project-cards').replaceChildren(...results.map((r, i) => {
    const [key, label] = metrics[i];
    if (r.status === 'rejected') return card({ label, error: r.reason }, () => renderProject());
    const ts = r.value;
    return card({ label, value: ts.total, note: key === 'visitors' ? ts.totalNote
      : !ts.hasData && key === 'pageViews' ? 'Sem page views no período. Confira se o Web Analytics está ativado.' : null });
  }));

  const pv = results[0];
  if (pv.status === 'fulfilled') {
    const ts = pv.value;
    $('#fetched-at').textContent = `Dados de ${stampFmt.format(new Date(ts.fetchedAt))}${ts.stale ? ' (cache)' : ''}`;
    showWarnings(ts.historyNote ? [ts.historyNote] : []);
    const openIndex = ts.buckets.findIndex((b) => b.inProgress);
    const chart = $('#project-chart');
    chart.replaceChildren();
    if (!ts.hasData) {
      chart.replaceChildren(el('div', { class: 'block-empty' }, 'Sem dados de Web Analytics no período. ',
        el('a', { href: ANALYTICS_DOCS, target: '_blank', rel: 'noopener noreferrer', text: 'Como ativar' })));
    } else {
      const loadHours = async (since, until) => {
        const res = await api(`${base}/timeseries?${hourParams(since, until, { metric: 'pageViews' })}`);
        return { buckets: res.buckets.map((b) => b.t), values: [res.buckets.map((b) => b.value)] };
      };
      drawChart(chart, ts.buckets.map((b) => b.t), [{ name: 'Page views', values: ts.buckets.map((b) => b.value) }],
        [palette()[0]], openIndex >= 0 ? openIndex : null, ts.range.granularity, true, loadHours);
      $('#project-chart-note').textContent = `${rangeLabel()} · buckets em UTC${openIndex >= 0 ? ' · último bucket em andamento' : ''} · ${zoomHint(ts.range.granularity)}`;
    }
  } else {
    $('#project-chart').replaceChildren(errorBlock(pv.reason, () => renderProject()));
  }

  await loadPanels();
}

/** Monta os painéis de detalhamento com esqueleto e devolve a função que busca os dados. */
function breakdownPanels(container, keys, base, token) {
  const panels = new Map();
  container.replaceChildren(...keys.map((key) => {
    const [title] = DIMENSION_TITLES[key] || [key];
    const body = el('div', {}, el('div', { class: 'skeleton' }), el('div', { class: 'skeleton' }));
    panels.set(key, body);
    return el('section', { class: 'panel' }, el('div', { class: 'panel-head' }, el('h2', { text: title })), body);
  }));
  return () => Promise.all(keys.map(async (key) => {
    const body = panels.get(key);
    try {
      const data = await api(`${base}/breakdown?${queryParams({ dim: key })}`);
      if (token !== loadToken) return;
      body.replaceChildren(breakdownTable(key, data));
    } catch (err) {
      if (token !== loadToken) return;
      body.replaceChildren(errorBlock(err, () => renderProject()));
    }
  }));
}

function breakdownTable(key, data) {
  if (!data.hasData) {
    return el('div', { class: 'block-empty', text: data.note });
  }
  const [, column] = DIMENSION_TITLES[key] || [key, key];
  const total = data.rows.reduce((s, r) => s + r.count, 0);
  const max = Math.max(1, ...data.rows.map((r) => r.count));
  const rows = data.rows.map((r) => {
    const bar = el('div', { class: 'bar' });
    bar.style.width = `${(r.count / max) * 100}%`;
    return el('tr', {},
      el('td', { class: 'cell-truncate', title: r.value || '(direto / desconhecido)', text: r.value || '(direto / desconhecido)' }),
      el('td', { class: 'bar-cell' }, el('div', { class: 'bar-track' }, bar)),
      el('td', { class: 'num', text: fmt(r.count) }),
      el('td', { class: 'num muted', text: total ? pf.format(r.count / total).replace('+', '') : '' }));
  });
  return el('div', {},
    el('table', {},
      el('thead', {}, el('tr', {}, el('th', { text: column }), el('th', { class: 'bar-cell' }),
        el('th', { class: 'num', text: key === 'events' ? 'Eventos' : 'Page views' }), el('th', { class: 'num', text: '% do top' }))),
      el('tbody', {}, rows)),
    el('p', { class: 'muted small', text: data.note }));
}

// ------------------------------------------------------------------ gráficos

// contagens são inteiras: a grade pode cair em 0,5, mas só os inteiros ganham rótulo
const countLabel = (v) => (Number.isInteger(v) ? nfCompact.format(v) : '');

function cssVar(name) {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

function destroyCharts() {
  for (const c of charts) c.destroy();
  charts = [];
}

function drawChart(container, isoBuckets, series, colors, openIndex, granularity, fill = false, loadHours = null) {
  const xs = isoBuckets.map((t) => Date.parse(t) / 1000);
  const hourly = granularity === '1h';
  if (!hourly && loadHours && xs.length > 2) {
    drawMixedChart(container, xs, series, colors, openIndex, fill, loadHours);
    return;
  }
  const step = hourly ? 3600 : 86400;
  const text = cssVar('--muted');
  const grid = cssVar('--border');
  const band = cssVar('--open-band');
  const fmtX = (ts) => (hourly ? dayHourFmt : dayFmt).format(new Date(ts * 1000));
  // eixo por hora: a hora, e o dia na virada da meia-noite
  const fmtAxis = (ts) => (!hourly ? dayFmt : ts % 86400 === 0 ? dayFmt : hourFmt).format(new Date(ts * 1000));

  const opts = {
    width: Math.max(280, container.clientWidth),
    height: 300,
    tzDate: (ts) => uPlot.tzDate(new Date(ts * 1e3), 'Etc/UTC'),
    legend: { show: false },
    // por hora: aproxima no próprio gráfico (duplo clique volta). Por dia: a seleção vira um
    // período personalizado, que a Vercel devolve por hora quando cabe em até 2 dias.
    cursor: { points: { size: 6 }, drag: { x: xs.length > 1, y: false, setScale: hourly } },
    scales: { x: { time: true, range: (u, min, max) => [min, max + (xs.length === 1 ? step : 0)] } },
    axes: [
      { stroke: text, grid: { stroke: grid, width: 1 }, ticks: { stroke: grid }, space: 60,
        // só múltiplos do bucket, para não repetir rótulos
        incrs: (hourly ? [1, 2, 3, 6, 12, 24, 48] : [1, 2, 3, 7, 14, 30, 60]).map((n) => n * step),
        values: (u, splits) => splits.map(fmtAxis) },
      { stroke: text, grid: { stroke: grid, width: 1 }, ticks: { show: false }, size: 56,
        values: (u, splits) => splits.map(countLabel) },
    ],
    series: [{ value: (u, v) => (v == null ? '' : fmtX(v)) }, ...series.map((s, i) => ({
      label: s.name,
      stroke: colors[i],
      width: 2,
      fill: fill ? `${colors[i]}22` : undefined,
      points: { show: xs.length <= 31 },
      value: (u, v) => (v == null ? '–' : nf.format(v)),
    }))],
    hooks: {
      drawClear: [(u) => {
        if (openIndex == null || openIndex >= xs.length) return;
        const x0 = u.valToPos(xs[openIndex] - step / 2, 'x', true);
        const x1 = u.bbox.left + u.bbox.width;
        const { ctx } = u;
        ctx.save();
        ctx.fillStyle = band;
        ctx.fillRect(Math.max(u.bbox.left, x0), u.bbox.top, x1 - Math.max(u.bbox.left, x0), u.bbox.height);
        ctx.restore();
      }],
      setSelect: [(u) => {
        if (hourly || u.select.width < 4) return;
        const lo = u.posToVal(u.select.left, 'x');
        const hi = u.posToVal(u.select.left + u.select.width, 'x');
        // buckets cujo início cai na seleção (ou o mais próximo, se a seleção for menor que um dia)
        let picked = xs.filter((x) => x >= lo - step / 2 && x <= hi);
        if (!picked.length) picked = [xs.reduce((a, b) => (Math.abs(b - lo) < Math.abs(a - lo) ? b : a))];
        u.setSelect({ left: 0, width: 0, top: 0, height: 0 }, false);
        zoomToDays(picked[0], picked[picked.length - 1]);
      }],
    },
    plugins: [tooltipPlugin(series, colors, fmtX, openIndex, xs), wheelZoomPlugin(container, xs, step)],
  };
  const chart = new uPlot(opts, [xs, ...series.map((s) => s.values)], container);
  keepChart(chart, container);
}

function keepChart(chart, container, onDestroy = () => {}) {
  charts.push(chart);
  const ro = new ResizeObserver(() => chart.setSize({ width: Math.max(280, container.clientWidth), height: 300 }));
  ro.observe(container);
  const destroy = chart.destroy.bind(chart);
  chart.destroy = () => { ro.disconnect(); onDestroy(); destroy(); };
}

// ------------------------------------------------------------------ dias que viram horas

const HOUR = 3600;
const DAY = 86400;
// abaixo de PREFETCH dias visíveis as horas começam a ser buscadas; entre FADE_START e FADE_END
// a linha diária cede lugar à linha por hora
const MIX = { prefetchDays: 7, fadeStartDays: 5, fadeEndDays: 2.5, chunkDays: 2 };

const withAlpha = (hex, a) => hex + Math.round(Math.max(0, Math.min(1, a)) * 255).toString(16).padStart(2, '0');
const isoDay = (ts) => new Date(ts * 1000).toISOString().slice(0, 10);

/**
 * Gráfico diário que vira por hora ao aproximar, sem trocar o período. As horas vêm em blocos
 * de 2 dias (o máximo que a Vercel devolve por hora) só para o trecho visível. Na transição as
 * duas leituras convivem: o total do dia esmaece, a linha por hora aparece e, ao fundo, um
 * degrau com a média por hora de cada dia liga uma escala à outra.
 */
function drawMixedChart(container, days, series, colors, openIndex, fill, loadHours) {
  const n = series.length;
  const dayIndex = new Map(days.map((d, i) => [d, i]));
  const hours = new Map();
  const chunks = new Map();
  const firstDay = days[0];
  const lastDay = days[days.length - 1];
  const text = cssVar('--muted');
  const grid = cssVar('--border');
  const band = cssVar('--open-band');
  const zoomApi = {};
  const stepped = uPlot.paths.stepped({ align: 1 });
  let shown = 0;
  let target = 0;
  let frame = 0;
  let loadTimer = 0;
  let destroyed = false;
  let unit;
  let tip;
  let dots = [];
  let chart;

  const nowTs = () => Date.now() / 1000;
  const hourMode = () => shown >= 0.5;
  // média por hora do dia; o dia em andamento divide só pelas horas que já passaram
  const dayAvg = (k, i) => {
    const v = series[k].values[i];
    if (v == null) return null;
    const elapsed = i === openIndex ? Math.max(1, (nowTs() - days[i]) / HOUR) : 24;
    return v / Math.min(24, elapsed);
  };

  function buildData() {
    const xs = [...new Set([...days, ...hours.keys()])].sort((a, b) => a - b);
    const daily = series.map((s) => xs.map((x) => { const i = dayIndex.get(x); return i == null ? null : s.values[i]; }));
    const avg = series.map((s, k) => xs.map((x) => {
      const i = dayIndex.get(Math.floor(x / DAY) * DAY);
      return i == null ? null : dayAvg(k, i);
    }));
    const hourly = series.map((s, k) => xs.map((x) => hours.get(x)?.[k] ?? null));
    return [xs, ...daily, ...avg, ...hourly];
  }

  // ---- blocos de horas
  const chunkSpan = MIX.chunkDays * DAY;
  const chunkOf = (ts) => Math.floor((Math.max(firstDay, Math.min(lastDay, ts)) - firstDay) / chunkSpan);
  const visibleChunks = (u) => {
    const { min, max } = u.scales.x;
    const list = [];
    for (let k = chunkOf(min); k <= chunkOf(max - 1); k++) list.push(k);
    return list;
  };

  function requestChunks(u) {
    for (const k of visibleChunks(u)) {
      if (chunks.has(k)) continue;
      chunks.set(k, 'loading');
      const since = firstDay + k * chunkSpan;
      const until = Math.min(since + chunkSpan - DAY, lastDay);
      loadHours(isoDay(since), isoDay(until)).then((res) => {
        if (destroyed) return;
        res.buckets.forEach((iso, j) => {
          hours.set(Date.parse(iso) / 1000, res.values.map((vals) => vals[j]));
        });
        chunks.set(k, 'done');
        const { min, max } = u.scales.x;
        u.setData(buildData(), false);
        u.setScale('x', { min, max });
      }).catch(() => {
        if (destroyed) return;
        chunks.set(k, 'failed');
        update(u);
      });
    }
  }

  // ---- quanto da leitura por hora aparece, conforme o zoom e o que já chegou
  function update(u) {
    const { min, max } = u.scales.x;
    const spanDays = (max - min) / DAY;
    const t = Math.max(0, Math.min(1, (MIX.fadeStartDays - spanDays) / (MIX.fadeStartDays - MIX.fadeEndDays)));
    const visible = visibleChunks(u);
    const ready = visible.filter((k) => chunks.get(k) === 'done').length / visible.length;
    target = t * ready;
    if (!unit) return;
    if (spanDays <= MIX.prefetchDays) {
      clearTimeout(loadTimer);
      loadTimer = setTimeout(() => !destroyed && requestChunks(u), 150);
    }
    const loading = spanDays <= MIX.fadeStartDays && visible.some((k) => chunks.get(k) === 'loading');
    const failed = spanDays <= MIX.fadeStartDays && visible.some((k) => chunks.get(k) === 'failed');
    unit.textContent = loading ? 'carregando horas…'
      : failed ? 'horas indisponíveis neste trecho'
        : 'por hora · degrau claro: média por hora do dia';
    unit.classList.toggle('chart-unit-status', loading || failed);
    animate(u);
  }

  function animate(u) {
    if (frame) return;
    const tick = () => {
      frame = 0;
      if (destroyed) return;
      const before = hourMode();
      const diff = target - shown;
      shown = Math.abs(diff) < 0.02 ? target : shown + diff * 0.2;
      // eixos (escala e marcações) só mudam quando a leitura dominante troca
      u.redraw(true, before !== hourMode());
      if (shown !== target) frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
  }

  // ---- dica de leitura e tooltip
  // marca o valor de cada série no instante sob o cursor (dia ou hora, conforme a leitura)
  function placeDots(u, ts, scale, valueOf) {
    const x = u.valToPos(ts, 'x');
    dots.forEach((dot, k) => {
      const v = valueOf(k);
      dot.hidden = v == null || x < 0 || x > u.over.clientWidth;
      if (dot.hidden) return;
      dot.style.left = `${x}px`;
      dot.style.top = `${u.valToPos(v, scale)}px`;
    });
  }

  function setTip(u, tip) {
    const left = u.cursor.left;
    if (left == null || left < 0) {
      tip.hidden = true;
      dots.forEach((d) => { d.hidden = true; });
      return;
    }
    const ts = u.posToVal(left, 'x');
    let title;
    let rows;
    if (hourMode()) {
      const h = Math.floor(ts / HOUR) * HOUR;
      const vals = hours.get(h);
      title = `${dayHourFmt.format(new Date(h * 1000))}${h + HOUR > nowTs() ? ' · em andamento' : ''}`;
      placeDots(u, h, 'h', (k) => (vals ? vals[k] : null));
      rows = series.map((s, k) => ({ name: s.name, color: colors[k], value: vals ? vals[k] : null }));
    } else {
      const d = Math.max(firstDay, Math.min(lastDay, Math.round(ts / DAY) * DAY));
      const i = dayIndex.get(d);
      title = `${dayFmt.format(new Date(d * 1000))}${i === openIndex ? ' · em andamento' : ''}`;
      placeDots(u, d, 'y', (k) => series[k].values[i]);
      rows = series.map((s, k) => ({ name: s.name, color: colors[k], value: s.values[i] }));
    }
    rows.sort((a, b) => (b.value || 0) - (a.value || 0));
    tip.replaceChildren(el('div', { class: 'chart-tip-title', text: title }),
      ...rows.map((r) => el('div', { class: 'chart-tip-row' }, swatch(r.color), el('span', { text: r.name }),
        el('strong', { text: r.value == null ? '–' : fmt(r.value) }))));
    tip.hidden = false;
    const flip = left > u.over.clientWidth / 2;
    tip.style.left = flip ? '' : `${left + 12}px`;
    tip.style.right = flip ? `${u.over.clientWidth - left + 12}px` : '';
    tip.style.top = '8px';
  }

  const dailyAxis = () => !hourMode();
  const surface = cssVar('--surface');
  const opts = {
    width: Math.max(280, container.clientWidth),
    height: 300,
    tzDate: (ts) => uPlot.tzDate(new Date(ts * 1e3), 'Etc/UTC'),
    legend: { show: false },
    cursor: {
      points: { show: false },
      drag: { x: true, y: false, setScale: false },
      // duplo clique volta ao período inteiro (sem as horas além do último dia)
      bind: { dblclick: (u) => () => { zoomApi.reset(u); return null; } },
    },
    scales: { x: { time: true }, y: {}, h: {} },
    axes: [
      { stroke: text, grid: { stroke: grid, width: 1 }, ticks: { stroke: grid }, space: 60,
        incrs: () => (hourMode() ? [1, 2, 3, 6, 12, 24, 48].map((h) => h * HOUR) : [1, 2, 3, 7, 14, 30, 60].map((d) => d * DAY)),
        values: (u, splits) => splits.map((ts) => (hourMode() && ts % DAY !== 0 ? hourFmt : dayFmt).format(new Date(ts * 1000))) },
      { scale: 'y', stroke: text, ticks: { show: false }, grid: { stroke: () => (dailyAxis() ? grid : 'transparent'), width: 1 },
        size: () => (dailyAxis() ? 56 : 0), values: (u, splits) => splits.map((v) => (dailyAxis() ? countLabel(v) : '')) },
      { scale: 'h', stroke: text, ticks: { show: false }, grid: { stroke: () => (dailyAxis() ? 'transparent' : grid), width: 1 },
        size: () => (dailyAxis() ? 0 : 56), values: (u, splits) => splits.map((v) => (dailyAxis() ? '' : countLabel(v))) },
    ],
    series: [
      {},
      ...series.map((s, i) => ({ label: s.name, scale: 'y', spanGaps: true, width: 2,
        stroke: () => withAlpha(colors[i], 1 - shown),
        fill: fill ? () => withAlpha(colors[i], 0.13 * (1 - shown)) : undefined,
        points: { show: () => shown < 0.95 && days.length <= 31,
          stroke: () => withAlpha(colors[i], 1 - shown), fill: () => withAlpha(surface, 1 - shown) } })),
      ...series.map((s, i) => ({ label: `${s.name}: média por hora`, scale: 'h', spanGaps: true, width: 1, paths: stepped,
        stroke: () => withAlpha(colors[i], 0.45 * shown),
        fill: fill ? () => withAlpha(colors[i], 0.07 * shown) : undefined,
        points: { show: false } })),
      ...series.map((s, i) => ({ label: `${s.name}: por hora`, scale: 'h', spanGaps: false, width: 1.75,
        stroke: () => withAlpha(colors[i], shown),
        fill: fill ? () => withAlpha(colors[i], 0.12 * shown) : undefined,
        // bolinha em cada hora quando ainda dá para distinguir (até 3 dias na tela)
        points: { show: (u) => shown > 0.05 && (u.scales.x.max - u.scales.x.min) / HOUR <= 72,
          stroke: () => withAlpha(colors[i], shown), fill: () => withAlpha(surface, shown) } })),
    ],
    hooks: {
      init: [(u) => {
        unit = el('div', { class: 'chart-unit' });
        unit.style.opacity = 0;
        tip = el('div', { class: 'chart-tip' });
        tip.hidden = true;
        dots = colors.map((c) => {
          const dot = el('div', { class: 'chart-dot' });
          dot.style.borderColor = c;
          dot.hidden = true;
          return dot;
        });
        u.over.append(unit, ...dots, tip);
      }],
      setCursor: [(u) => tip && setTip(u, tip)],
      drawClear: [(u) => {
        if (openIndex == null) return;
        const x0 = u.valToPos(days[openIndex] - (hourMode() ? 0 : DAY / 2), 'x', true);
        const x1 = u.bbox.left + u.bbox.width;
        const start = Math.max(u.bbox.left, x0);
        if (start >= x1) return;
        const { ctx } = u;
        ctx.save();
        ctx.fillStyle = band;
        ctx.fillRect(start, u.bbox.top, x1 - start, u.bbox.height);
        ctx.restore();
      }],
      draw: [() => { if (unit) unit.style.opacity = unit.classList.contains('chart-unit-status') ? 1 : shown; }],
      setScale: [(u, key) => { if (key === 'x') update(u); }],
      setSelect: [(u) => {
        if (u.select.width < 4) return;
        const lo = u.posToVal(u.select.left, 'x');
        const hi = u.posToVal(u.select.left + u.select.width, 'x');
        u.setSelect({ left: 0, width: 0, top: 0, height: 0 }, false);
        if (hourMode()) {
          // já lendo por hora: aproxima no lugar
          zoomApi.apply(u, lo, hi);
          return;
        }
        let picked = days.filter((x) => x >= lo - DAY / 2 && x <= hi);
        if (!picked.length) picked = [days.reduce((a, b) => (Math.abs(b - lo) < Math.abs(a - lo) ? b : a))];
        zoomToDays(picked[0], picked[picked.length - 1]);
      }],
    },
    plugins: [wheelZoomPlugin(container, days, DAY, { minSpan: 6 * HOUR, reach: DAY - HOUR, api: zoomApi })],
  };
  chart = new uPlot(opts, buildData(), container);
  keepChart(chart, container, () => {
    destroyed = true;
    cancelAnimationFrame(frame);
    clearTimeout(loadTimer);
  });
}

function tooltipPlugin(series, colors, fmtX, openIndex, xs) {
  let tip;
  return {
    hooks: {
      init: (u) => {
        tip = el('div', { class: 'chart-tip' });
        tip.hidden = true;
        u.over.append(tip);
      },
      setCursor: (u) => {
        const i = u.cursor.idx;
        if (i == null) { tip.hidden = true; return; }
        const rows = series.map((s, k) => ({ name: s.name, value: s.values[i], color: colors[k] }))
          .sort((a, b) => (b.value || 0) - (a.value || 0));
        tip.replaceChildren(
          el('div', { class: 'chart-tip-title', text: `${fmtX(xs[i])}${i === openIndex ? ' · em andamento' : ''}` }),
          ...rows.map((r) => el('div', { class: 'chart-tip-row' }, swatch(r.color), el('span', { text: r.name }),
            el('strong', { text: fmt(r.value) }))));
        tip.hidden = false;
        const left = u.cursor.left;
        const flip = left > u.over.clientWidth / 2;
        tip.style.left = flip ? '' : `${left + 12}px`;
        tip.style.right = flip ? `${u.over.clientWidth - left + 12}px` : '';
        tip.style.top = '8px';
      },
    },
  };
}

/**
 * Zoom no eixo X sem trocar o período. Roda do mouse (ou pinça no touchpad) só vale com o
 * ponteiro em cima do gráfico; depois de clicar nele, + / - / setas / 0 também funcionam.
 * Fora do gráfico a roda continua rolando a página.
 */
function wheelZoomPlugin(container, xs, step, { minSpan = step * 2, reach = 0, api } = {}) {
  const fullMin = xs[0];
  const fullMax = xs[xs.length - 1] + (xs.length === 1 ? step : 0);
  // reach: quanto além do último bucket dá para ir aproximado (as horas do último dia)
  const limitMax = fullMax + reach;
  const enabled = xs.length > 2;

  function apply(u, min, max) {
    const full = fullMax - fullMin;
    let span = Math.max(minSpan, max - min);
    if (span >= full) { u.setScale('x', { min: fullMin, max: fullMax }); return; }
    min = Math.min(Math.max(min, fullMin), limitMax - span);
    u.setScale('x', { min, max: min + span });
  }
  if (api) {
    api.apply = apply;
    api.reset = (u) => apply(u, fullMin, fullMax);
  }

  function zoom(u, factor, anchor) {
    const { min, max } = u.scales.x;
    const at = anchor ?? (min + max) / 2;
    apply(u, at - (at - min) * factor, at + (max - at) * factor);
  }

  function pan(u, fraction) {
    const { min, max } = u.scales.x;
    const shift = (max - min) * fraction;
    apply(u, min + shift, max + shift);
  }

  return {
    hooks: {
      init: (u) => {
        if (!enabled) return;
        container.tabIndex = 0;
        container.classList.add('chart-zoomable');
        container.setAttribute('aria-label', 'Gráfico: role o mouse para aproximar; com o gráfico selecionado use + e -, setas e 0');

        u.over.addEventListener('wheel', (e) => {
          // gesto horizontal do touchpad: desloca; vertical (ou pinça, que chega com ctrlKey): aproxima
          if (Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
            e.preventDefault();
            pan(u, e.deltaX / u.over.clientWidth);
            return;
          }
          if (!e.deltaY) return;
          e.preventDefault();
          const rect = u.over.getBoundingClientRect();
          const anchor = u.posToVal(e.clientX - rect.left, 'x');
          const intensity = Math.min(1, Math.abs(e.deltaY) / 100);
          zoom(u, e.deltaY < 0 ? 1 - 0.25 * intensity : 1 + 0.25 * intensity, anchor);
        }, { passive: false });

        // o uPlot trata o mousedown do arraste; o foco é dado aqui para os atalhos de teclado
        u.over.addEventListener('mousedown', () => container.focus({ preventScroll: true }));

        // o contêiner sobrevive a cada novo desenho: troca o atalho em vez de acumular
        if (container.zoomKeys) container.removeEventListener('keydown', container.zoomKeys);
        container.zoomKeys = (e) => {
          if (e.ctrlKey || e.metaKey || e.altKey) return;
          const actions = {
            '+': () => zoom(u, 0.75), '=': () => zoom(u, 0.75), '-': () => zoom(u, 1.25),
            ArrowLeft: () => pan(u, -0.2), ArrowRight: () => pan(u, 0.2),
            0: () => apply(u, fullMin, fullMax), Escape: () => apply(u, fullMin, fullMax),
          };
          const act = actions[e.key];
          if (!act) return;
          e.preventDefault();
          act();
        };
        container.addEventListener('keydown', container.zoomKeys);
      },
    },
  };
}

// ------------------------------------------------------------------ configurações

function openSettings() {
  const form = $('#settings-form');
  const c = settings?.config;
  if (!c) return;
  form.defaultScope.value = c.defaultScope;
  form.defaultRange.value = c.defaultRange;
  form.productionOnly.checked = c.productionOnly;
  form.vercelCliPath.value = c.vercelCliPath || '';
  form.autoRefreshEnabled.checked = c.autoRefresh.enabled;
  form.autoRefreshInterval.value = c.autoRefresh.intervalMinutes;
  form.port.value = c.port;
  form.openBrowserOnStart.checked = c.openBrowserOnStart;
  form.historyEnabled.checked = c.history.enabled;
  form.historyRetention.value = String(c.history.retentionMonths);
  resetClearButton();
  loadHistoryUsage();
  $('#settings-path').textContent = `Arquivo: ${settings.configPath}${settings.demo ? ' · modo demo' : ''}`;
  $('#settings-error').textContent = '';
  $('#settings-dialog').showModal();
}

const kbFmt = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 1 });
const dateFmt = new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeZone: 'UTC' });

async function loadHistoryUsage() {
  const out = $('#history-usage');
  out.textContent = '';
  try {
    const { stats } = await api('/api/history');
    if (!stats.scopes.length) {
      out.textContent = settings?.demo ? 'Modo demo: o histórico fica só na memória.' : 'Nada guardado ainda.';
      return;
    }
    const size = stats.bytes < 1024 * 1024 ? `${kbFmt.format(stats.bytes / 1024)} KB` : `${kbFmt.format(stats.bytes / 1024 / 1024)} MB`;
    const ranges = stats.scopes.map((s) => `${s.scope}: ${dateFmt.format(new Date(s.oldest))} a ${dateFmt.format(new Date(s.newest))}`);
    out.textContent = `Guardado: ${size}. ${ranges.join(' · ')}.`;
  } catch (err) {
    out.textContent = err.message;
  }
}

let clearArmed = null;
function resetClearButton() {
  clearTimeout(clearArmed);
  clearArmed = null;
  $('#history-clear').textContent = 'Apagar histórico local';
}

function wireSettings() {
  $('#settings-btn').addEventListener('click', openSettings);
  $('#shutdown-btn').addEventListener('click', async () => {
    try {
      await api('/api/shutdown', { method: 'POST' });
    } catch {
      // o processo pode fechar antes de responder
    }
    $('#settings-dialog').close();
    hideViews();
    showWarnings(['O Overlook foi encerrado. Pode fechar esta aba.']);
  });
  $('#settings-cancel').addEventListener('click', () => $('#settings-dialog').close());
  // apagar pede um segundo clique (sem confirm() do navegador)
  $('#history-clear').addEventListener('click', async () => {
    const btn = $('#history-clear');
    if (!clearArmed) {
      btn.textContent = 'Clique de novo para apagar tudo';
      clearArmed = setTimeout(resetClearButton, 5000);
      return;
    }
    resetClearButton();
    try {
      await api('/api/history', { method: 'DELETE' });
      $('#history-usage').textContent = 'Histórico local apagado.';
      await reloadLimits();
    } catch (err) {
      $('#settings-error').textContent = err.message;
    }
  });
  $('#settings-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const form = e.target;
    const c = settings.config;
    const body = {
      ...c,
      port: Number(form.port.value),
      defaultScope: form.defaultScope.value.trim(),
      defaultRange: form.defaultRange.value,
      productionOnly: form.productionOnly.checked,
      vercelCliPath: form.vercelCliPath.value.trim() || null,
      autoRefresh: { enabled: form.autoRefreshEnabled.checked, intervalMinutes: Number(form.autoRefreshInterval.value) },
      openBrowserOnStart: form.openBrowserOnStart.checked,
      history: { enabled: form.historyEnabled.checked, retentionMonths: Number(form.historyRetention.value) },
    };
    try {
      settings = await api('/api/settings', { method: 'PUT', body });
      setupAutoRefresh();
      $('#settings-dialog').close();
      if (body.history.enabled !== c.history.enabled) {
        await reloadLimits();
        render();
      }
      if (settings.requiresRestart) {
        showWarnings([`A nova porta (${settings.config.port}) vale depois de reiniciar o Overlook.`]);
      }
      if (body.vercelCliPath !== c.vercelCliPath) boot(false);
    } catch (err) {
      $('#settings-error').textContent = err.message;
    }
  });
}

// ------------------------------------------------------------------ início

darkQuery.addEventListener('change', () => render());

readUrl();
if (DEMO) $('#demo-badge').hidden = false;
boot();
