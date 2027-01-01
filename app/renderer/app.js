// @ts-check
// The window: top bar, the teams on the left, tabs with a chat (or the graph, the archive, what waits for you) in
// the middle, and the dock on the right. It holds nothing of its own: it asks the office, and redraws when told.
import { chatView } from './chat.js';
import { dockFor, renderDock } from './dock.js';
import { btn, effortName, fill, h, initial, modelName, stateOf, vendorName } from './dom.js';
import { graphView, miniMap } from './graph.js';
import { archiveView, inboxView } from './pages.js';
import { S, act, attempt, call, desk, everyone, listen, person, platform, recall, remember, toast } from './state.js';

const top = h('header', { class: `top ${platform === 'darwin' ? 'mac' : ''}` });
const banner = h('div', { class: 'banner', hidden: true });
const left = h('aside', { class: 'left' });
const tabsBar = h('div', { class: 'tabs' });
const viewBox = h('div', { class: 'view' });
const dock = h('aside', { class: 'dock' });
const search = h('input', { class: 'search', type: 'search', placeholder: 'Search employees and projects', oninput: () => { S.filter = search.value.trim().toLowerCase(); renderLeft(); } });
fill(/** @type {HTMLElement} */ (document.getElementById('app')), top, banner,
  h('div', { class: 'body' }, left, h('main', { class: 'mid' }, tabsBar, viewBox), dock));

/** @type {Map<string, { el: HTMLElement, update: () => void, tick: () => void, focus: () => void }>} */
const views = new Map();
const welcome = h('div', { class: 'welcome' });

// ------------------------------------------------------------------ asking the office

/** @type {ReturnType<typeof setTimeout> | null} */
let refreshing = null;
function refresh() {
  if (refreshing) return;
  refreshing = setTimeout(async () => {
    refreshing = null;
    if (S.office.state !== 'ready') return;
    const s = await call('status').catch(() => null);
    if (s) { S.status = s; render(); }
  }, 80);
}

/** @type {Map<string, ReturnType<typeof setTimeout>>} */
const loading = new Map();
/** @param {string} id */
function loadChat(id) {
  return new Promise((resolve) => {
    clearTimeout(loading.get(id));
    loading.set(id, setTimeout(async () => {
      loading.delete(id);
      const chat = await call('chat', id).catch((/** @type {Error} */ err) => { toast(err.message, 'bad'); return null; });
      if (chat) {
        S.chats.set(id, chat);
        if (chat.live && !S.live.has(id)) S.live.set(id, chat.live);
        read(id);
        renderView();
        renderDock(dock);
      }
      resolve(undefined);
    }, 60));
  });
}

/** What this employee sent you counts as read once its chat is in front of you. @param {string} id */
function read(id) {
  const chat = S.chats.get(id);
  if (!chat || S.active !== `chat:${id}` || !document.hasFocus()) return;
  const open = chat.approvals.length + chat.guards.length + chat.reviews.length;
  if (chat.employee.waiting > open) call('markRead', id).then(refresh, () => {});
}

async function loadPage() {
  if (S.tabs.includes('inbox')) S.inbox = await call('inbox').catch(() => S.inbox);
  if (S.tabs.includes('archive')) S.archive = await call('archivePage').catch(() => S.archive);
  renderView();
}

// ------------------------------------------------------------------ tabs

/** @param {string} key */
function openTab(key) {
  if (!S.tabs.includes(key)) S.tabs.push(key);
  S.active = key;
  remember();
  render();
  if (key.startsWith('chat:')) loadChat(key.slice(5)).then(() => views.get(key)?.focus());
  else loadPage();
}
/** @param {string} key */
function closeTab(key) {
  const at = S.tabs.indexOf(key);
  if (at < 0) return;
  S.tabs.splice(at, 1);
  views.get(key)?.el.remove();
  views.delete(key);
  if (S.active === key) S.active = S.tabs[Math.min(at, S.tabs.length - 1)] ?? '';
  remember();
  render();
  if (S.active.startsWith('chat:')) loadChat(S.active.slice(5));
}

act.openChat = (id) => openTab(`chat:${id}`);
act.openTab = openTab;
act.closeTab = closeTab;
act.loadChat = loadChat;
act.render = () => render();
act.renderDock = () => renderDock(dock);
act.refresh = refresh;

// ------------------------------------------------------------------ the top bar

function renderTop() {
  const s = S.status;
  const lights = (s?.vendors ?? []).map((/** @type {any} */ v) => {
    const key = v.state === 'ok' ? 'working' : v.state === 'limited' ? 'waiting' : v.state === 'unknown' ? 'idle' : 'blocked';
    const word = v.state === 'ok' ? 'signed in' : v.state === 'limited' ? 'at its plan limit' : v.state === 'signed_out' ? 'signed out' : v.state === 'broken' ? 'not working' : 'not checked yet';
    return h('span', { class: 'light', title: `${vendorName(v.vendor)}: ${word}${v.detail ? `. ${v.detail}` : ''}${v.version ? ` (${v.version})` : ''}` }, h('span', { class: `dot s-${key}` }), vendorName(v.vendor));
  });
  const check = btn(S.checking ? 'Checking…' : 'Check sign-ins', async () => {
    S.checking = true; renderTop();
    await attempt(() => call('selfTest'));
    S.checking = false; refresh();
  }, 'small', { disabled: S.checking, title: 'One small real call to each, to see that the sign-in still works.' });
  const stop = s?.stopped
    ? btn('Resume all', () => attempt(() => call('resumeAll')), 'go')
    : btn('STOP all', () => attempt(() => call('stopAll')), 'stop', { title: 'Cut every running turn now. Nothing new starts until you resume.' });
  const keep = document.activeElement === search;
  fill(top, h('div', { class: 'brand' }, 'Agent Office'), h('div', { class: 'lights' }, lights, s && check), h('span', { class: 'grow' }), search, s && stop);
  if (keep) search.focus();
}

function renderBanner() {
  const o = S.office;
  banner.hidden = false;
  if (o.state === 'ready' && S.status?.stopped) {
    fill(banner, 'The office is stopped. Nothing runs until you resume. What you send waits in the queue.');
    banner.className = 'banner stopped';
    return;
  }
  const down = (S.status?.vendors ?? []).find((/** @type {any} */ v) => v.state === 'signed_out' || v.state === 'limited' || v.state === 'broken');
  if (o.state === 'ready' && down) {
    const name = vendorName(down.vendor);
    const until = down.until ? ` until ${new Date(down.until).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}` : '';
    const text = down.state === 'signed_out' ? `${name} is signed out, so its employees wait. Sign in from a terminal (run “${down.vendor}” and log in), then check again.`
      : down.state === 'limited' ? `${name} has reached its plan limit${until}. Its employees wait until it is back.`
        : `${name} is not working, so its employees wait.`;
    fill(banner, h('span', null, `${text}${down.detail ? ` It said: ${down.detail}` : ''}`),
      btn(S.checking ? 'Checking…' : 'Check again', async () => { S.checking = true; render(); await attempt(() => call('selfTest')); S.checking = false; refresh(); }, 'small', { disabled: S.checking }));
    banner.className = 'banner vendor';
  } else banner.hidden = true;
}

// ------------------------------------------------------------------ the left panel

/** @param {any[]} list */
function worst(list) {
  const order = ['blocked', 'waiting', 'working', 'paused', 'idle'];
  return order.find((k) => list.some((e) => stateOf(e).key === k)) ?? 'idle';
}

/** Employees of one project, each with how deep it sits under the project's top. @param {any[]} list */
function tree(list) {
  const here = new Set(list.map((e) => e.id));
  /** @type {Array<{ e: any, depth: number }>} */
  const out = [];
  const walk = (/** @type {string | null} */ parent, /** @type {number} */ depth) => {
    for (const e of list) {
      const top = !e.managerId || !here.has(e.managerId);
      if ((parent === null && top) || e.managerId === parent) { out.push({ e, depth }); if (depth < 8) walk(e.id, depth + 1); }
    }
  };
  walk(null, 0);
  return out;
}

/** @param {any} e @param {number} depth */
function personRow(e, depth) {
  const st = stateOf(e);
  return h('button', {
    class: `row ${S.active === `chat:${e.id}` ? 'on' : ''}`, type: 'button', style: { paddingLeft: `${12 + depth * 14}px` }, onclick: () => act.openChat(e.id), title: e.description || e.title,
  },
    h('span', { class: `dot s-${st.key}` }),
    h('span', { class: 'row-text' }, h('span', { class: 'row-name' }, e.title || e.name),
      h('span', { class: 'row-sub' }, `${e.name} · ${vendorName(e.vendor)} ${modelName(e.model)}${e.effort ? ` · ${effortName(e.effort).toLowerCase()}` : ''}`)),
    e.waiting > 0 && h('span', { class: 'badge' }, String(e.waiting)));
}

function renderLeft() {
  const s = S.status;
  left.classList.toggle('rail', !S.left.open);
  if (!s) { fill(left); return; }
  const t = s.totals;
  if (!S.left.open) {
    fill(left,
      btn('››', () => { S.left.open = true; remember(); render(); }, 'small', { title: 'Open the panel' }),
      h('span', { class: 'count c-working', title: 'working' }, String(t.working)),
      h('button', { class: 'count c-waiting', type: 'button', title: 'waiting for you', onclick: () => openTab('inbox') }, String(t.waiting)),
      h('span', { class: 'count c-blocked', title: 'blocked' }, String(t.blocked)),
      s.projects.map((/** @type {any} */ p) => h('button', { class: 'rail-project', type: 'button', title: p.name, onclick: () => { S.left.open = true; S.left.closed.delete(p.id); remember(); render(); } },
        initial(p.name), h('span', { class: `dot s-${worst(p.employees)}` }))),
      h('span', { class: 'grow' }),
      h('button', { class: 'rail-project', type: 'button', title: 'Team graph', onclick: () => openTab('graph') }, '◫'));
    return;
  }
  const tile = (/** @type {number} */ n, /** @type {string} */ label, /** @type {string} */ cls, /** @type {(() => void) | null} */ go = null) =>
    h(go ? 'button' : 'div', { class: `tile ${go ? 'can' : ''}`, type: go ? 'button' : null, onclick: go }, h('span', { class: `num ${cls}` }, String(n)), h('span', { class: 'tile-label' }, label));
  const use = s.vendors.map((/** @type {any} */ v) => {
    const part = v.planUse !== null ? v.planUse : v.dailyCap ? v.callsToday / v.dailyCap : 0;
    const word = v.planUse !== null ? `${Math.round(v.planUse * 100)}%` : `${v.callsToday} ${v.callsToday === 1 ? 'call' : 'calls'}`;
    return h('div', { class: 'use', title: v.planUse !== null ? 'Share of the plan used, as the vendor reports it.' : `Calls today, out of the ${v.dailyCap || 'unlimited'} the office allows.` },
      h('span', null, vendorName(v.vendor)), h('span', { class: 'track' }, h('span', { class: `fillbar ${part > 0.85 ? 'hot' : ''}`, style: { width: `${Math.min(100, Math.round(part * 100))}%` } })), h('span', { class: 'use-num' }, word));
  });
  let projects;
  if (S.filter) {
    const hit = everyone().filter((e) => `${e.name} ${e.title} ${e.project}`.toLowerCase().includes(S.filter));
    projects = hit.length ? h('div', { class: 'project open' }, hit.map((e) => personRow(e, 0))) : h('div', { class: 'empty small' }, 'No one matches.');
  } else {
    projects = s.projects.map((/** @type {any} */ p) => {
      const open = !S.left.closed.has(p.id);
      const lead = p.employees.find((/** @type {any} */ e) => e.tier !== 'worker') ?? p.employees[0];
      const waiting = p.employees.reduce((/** @type {number} */ a, /** @type {any} */ e) => a + e.waiting, 0);
      return h('div', { class: `project ${open ? 'open' : ''}` },
        h('button', { class: 'project-head', type: 'button', onclick: () => { open ? S.left.closed.add(p.id) : S.left.closed.delete(p.id); remember(); renderLeft(); } },
          h('span', { class: 'chev' }, open ? '⌄' : '›'),
          h('span', { class: 'row-text' }, h('span', { class: 'project-name' }, p.name),
            h('span', { class: 'row-sub' }, lead ? `${lead.title || lead.name} · ${vendorName(lead.vendor)}` : 'No one yet')),
          h('span', { class: `dot s-${worst(p.employees)}` }), waiting > 0 && h('span', { class: 'badge' }, String(waiting))),
        open && tree(p.employees).map(({ e, depth }) => personRow(e, depth)));
    });
  }
  const keep = left.querySelector('.projects')?.scrollTop ?? 0;
  const list = h('div', { class: 'projects' }, projects);
  fill(left,
    h('div', { class: 'left-top' }, h('strong', null, 'Company'), btn('‹‹ Collapse', () => { S.left.open = false; remember(); render(); }, 'small')),
    h('div', { class: 'tiles' }, tile(t.working, 'working', 'c-working'), tile(t.waiting, 'waiting for you', 'c-waiting', () => openTab('inbox')),
      tile(t.blocked, 'blocked', 'c-blocked'), tile(t.callsToday, 'calls today', '')),
    h('div', { class: 'side-label' }, 'Plan use today'), use,
    h('div', { class: 'side-label line' }, S.filter ? 'Found' : 'Projects'),
    list,
    h('div', { class: 'left-foot' },
      h('button', { class: 'foot-link', type: 'button', onclick: () => openTab('archive') }, `Archive${t.archived ? ` · ${t.archived}` : ''}`),
      h('div', { class: 'side-label' }, 'Map', h('button', { class: 'foot-link', type: 'button', onclick: () => openTab('graph') }, 'Open graph')),
      h('button', { class: 'map', type: 'button', onclick: () => openTab('graph'), title: 'Open the team graph' }, miniMap())));
  list.scrollTop = keep;
}

// ------------------------------------------------------------------ tabs and the middle

function renderTabs() {
  const tabs = S.tabs.map((key) => {
    let label = key === 'inbox' ? 'Waiting for you' : key === 'graph' ? 'Team graph' : 'Archive';
    let dot = key === 'inbox' && S.status?.totals.waiting ? 'waiting' : '';
    if (key.startsWith('chat:')) {
      const e = person(key.slice(5));
      label = e ? e.title || e.name : 'Chat';
      dot = e ? stateOf(e).key : 'idle';
    }
    return h('div', { class: `tab ${S.active === key ? 'on' : ''}`, onclick: () => openTab(key), title: label },
      dot && h('span', { class: `dot s-${dot}` }), h('span', { class: 'tab-label' }, label),
      h('button', { class: 'x', type: 'button', title: 'Close', onclick: (/** @type {Event} */ ev) => { ev.stopPropagation(); closeTab(key); } }, '×'));
  });
  const waiting = S.status?.totals.waiting ?? 0;
  fill(tabsBar, h('div', { class: 'tab-strip' }, tabs),
    waiting > 0 && btn(`Waiting for you · ${waiting}`, () => openTab('inbox'), 'small amber'),
    btn('Team graph', () => openTab('graph'), 'small'));
  tabsBar.querySelector('.tab.on')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

/** @param {string} key */
function viewFor(key) {
  let v = views.get(key);
  if (!v) {
    v = key.startsWith('chat:') ? chatView(key.slice(5)) : key === 'inbox' ? inboxView() : key === 'graph' ? graphView() : archiveView();
    views.set(key, v);
  }
  return v;
}

function renderView() {
  const o = S.office;
  if (o.state !== 'ready') {
    const twice = /already running/i.test(o.text);
    fill(welcome,
      h('h1', { class: 'title' }, o.state === 'starting' ? 'Opening the office…' : twice ? 'The office is already open somewhere else' : 'The office is not running'),
      o.state !== 'starting' && h('div', { class: 'welcome-text' }, twice
        ? 'Only one thing can run turns at a time, and a terminal is doing it now (“office talk” or “office run”). Close that, then try again. Nothing is lost.'
        : o.text),
      o.state !== 'starting' && btn('Try again', () => attempt(() => desk('restart')), 'go'));
    fill(viewBox, welcome);
    return;
  }
  if (!S.active || !S.tabs.includes(S.active)) {
    fill(welcome, h('h1', { class: 'title' }, 'Pick someone to talk to'),
      h('div', { class: 'welcome-text' }, 'Every employee on the left has its own chat. Open one to write to it, see what it is doing, and answer what it asks.'),
      h('div', { class: 'actions' }, btn('Team graph', () => openTab('graph')), (S.status?.totals.waiting ?? 0) > 0 && btn(`Waiting for you · ${S.status.totals.waiting}`, () => openTab('inbox'), 'amber')));
    for (const v of views.values()) v.el.hidden = true;
    if (!welcome.isConnected) viewBox.append(welcome);
    welcome.hidden = false;
    return;
  }
  const v = viewFor(S.active);
  if (welcome.isConnected) welcome.remove();
  for (const [key, other] of views) other.el.hidden = key !== S.active;
  if (!v.el.isConnected) viewBox.append(v.el);
  v.update();
}

function render() {
  renderTop();
  renderBanner();
  renderLeft();
  renderTabs();
  renderView();
  renderDock(dock);
}

// ------------------------------------------------------------------ what the office tells us

listen((ev) => {
  if (ev.type === 'office') {
    const was = S.office.state;
    S.office = { state: ev.state, text: ev.text, home: ev.home };
    if (ev.state === 'ready' && was !== 'ready') boot(); else render();
  } else if (ev.type === 'run.start') {
    S.live.set(ev.employeeId, { runId: ev.runId, startedAt: ev.startedAt, log: [] });
    refresh();
  } else if (ev.type === 'live') {
    const l = S.live.get(ev.employeeId);
    if (!l || l.runId !== ev.runId) return;
    l.log[ev.index] = ev.entry;
    if (S.active === `chat:${ev.employeeId}`) views.get(S.active)?.update();
  } else if (ev.type === 'run.end') {
    S.live.delete(ev.employeeId);
    if (S.active === `chat:${ev.employeeId}`) views.get(S.active)?.update();
  } else if (ev.type === 'changed') {
    refresh();
    for (const id of new Set(ev.ids)) if (S.tabs.includes(`chat:${id}`) || dockFor() === id) loadChat(id);
    if (S.tabs.includes('inbox') || S.tabs.includes('archive')) loadPage();
  } else if (ev.type === 'trouble') {
    toast(ev.text, 'bad');
  } else if (ev.type === 'menu') {
    if (ev.what === 'close-tab') { if (S.active) closeTab(S.active); } else openTab(ev.what);
  }
});

async function boot() {
  S.status = await call('status').catch(() => null);
  // Tabs remembered from last time, minus chats that no longer exist.
  const known = new Set(everyone().map((e) => `chat:${e.id}`));
  S.tabs = S.tabs.filter((t) => !t.startsWith('chat:') || known.has(t));
  if (!S.tabs.includes(S.active)) S.active = S.tabs[0] ?? '';
  render();
  if (S.active.startsWith('chat:')) loadChat(S.active.slice(5));
  loadPage();
}

recall();
render();
desk('state').then((o) => { S.office = o; if (o.state === 'ready') boot(); else render(); }, () => {});
setInterval(() => views.get(S.active)?.tick(), 1000);
setInterval(refresh, 30_000);
window.addEventListener('focus', () => { if (S.active.startsWith('chat:')) read(S.active.slice(5)); });
// For the test run that takes pictures of the window. The page's own world: nothing outside it can reach this.
/** @type {any} */ (window).__office = { S, act, call, openTab, closeTab };
