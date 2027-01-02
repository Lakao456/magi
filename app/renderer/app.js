// @ts-check
// The window: the team on the left, tabs with a chat (or the inbox, the graph, the archive, settings) in the middle,
// and the side panel on the right. Both panels drag to a new width and fold away. The window holds nothing of its
// own: it asks the office, and redraws when told.
import { chatView } from './chat.js';
import { dockFor, renderDock } from './dock.js';
import { btn, clip, effortName, fill, h, ibtn, icon, modelName, stateOf, vendorName } from './dom.js';
import { hireForm, projectEditForm, projectForm } from './forms.js';
import { graphView } from './graph.js';
import { archiveView, inboxView } from './pages.js';
import { settingsView } from './settings.js';
import { PANEL, S, act, attempt, call, desk, everyone, listen, person, platform, recall, remember, toast, recallDrafts } from './state.js';

const PAGES = /** @type {Record<string, string>} */ ({ inbox: 'Inbox', graph: 'Team graph', archive: 'Archive', settings: 'Settings' });
const mac = platform === 'darwin';

const find = h('input', { class: 'find', type: 'search', placeholder: 'Find someone', 'aria-label': 'Find an employee or a project' });
const nav = h('div', { class: 'nav' });
const treeBox = h('div', { class: 'tree' });
const leftFoot = h('div', { class: 'left-foot' });
const leftIn = h('div', { class: 'pane' },
  h('div', { class: 'bar' }, ibtn('panel-left', 'Hide the team panel (Cmd-B)', () => togglePanel('left'))),
  h('div', { class: 'nav' }, find), nav, treeBox, leftFoot);
const left = h('aside', { class: 'left', 'aria-label': 'Team' }, leftIn);
const splitL = h('div', { class: 'split', role: 'separator', 'aria-orientation': 'vertical', 'aria-label': 'Width of the team panel', tabIndex: 0 });
const tabsBar = h('div', { class: 'bar tabs' });
const banner = h('div', { class: 'banner', hidden: true });
const viewBox = h('div', { class: 'view' });
const splitR = h('div', { class: 'split', role: 'separator', 'aria-orientation': 'vertical', 'aria-label': 'Width of the side panel', tabIndex: 0 });
const dockIn = h('div', { class: 'pane' });
const dock = h('aside', { class: 'dock', 'aria-label': 'Side panel' }, dockIn);
const app = /** @type {HTMLElement} */ (document.getElementById('app'));
app.classList.toggle('mac', mac);
fill(app, h('div', { class: 'body' }, left, splitL, h('main', { class: 'mid' }, tabsBar, banner, viewBox), splitR, dock));
find.addEventListener('input', () => { S.filter = find.value.trim().toLowerCase(); renderLeft(); });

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
        renderDock(dockIn);
      }
      resolve(undefined);
    }, 60));
  });
}

/** What this employee sent you counts as read once its chat is in front of you. @param {string} id */
function read(id) {
  const chat = S.chats.get(id);
  if (!chat || S.active !== `chat:${id}` || !document.hasFocus()) return;
  const open = chat.approvals.length + chat.guards.length + chat.reviews.length + (chat.proposals?.length ?? 0);
  if ((chat.employee.unread ?? 0) > 0 || chat.employee.waiting > open) call('markRead', id).then(refresh, () => {});
}

async function loadPage() {
  if (S.tabs.includes('inbox')) S.inbox = await call('inbox').catch(() => S.inbox);
  if (S.tabs.includes('archive')) S.archive = await call('archivePage').catch(() => S.archive);
  renderView();
}

// ------------------------------------------------------------------ tabs

/** @param {string} key */
function openTab(key) {
  if (!key.startsWith('chat:') && !Object.hasOwn(PAGES, key)) return;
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
act.renderDock = () => renderDock(dockIn);
act.refresh = refresh;

// ------------------------------------------------------------------ the two side panels: width, and open or shut

/** The widths as drawn. On a narrow window the panels give way before the chat does; what you chose is kept. */
function layout() {
  let lw = S.left.open ? S.left.w : 0, dw = S.dock.open ? S.dock.w : 0;
  const over = lw + dw - (window.innerWidth - 420);
  if (over > 0) {
    const fromDock = Math.min(over, Math.max(0, dw - PANEL.dock.min));
    dw -= fromDock;
    lw -= Math.min(over - fromDock, Math.max(0, lw - PANEL.left.min));
  }
  const root = document.documentElement.style;
  root.setProperty('--left-w', `${S.left.open ? lw : S.left.w}px`);
  root.setProperty('--dock-w', `${S.dock.open ? dw : S.dock.w}px`);
  left.classList.toggle('shut', !S.left.open);
  dock.classList.toggle('shut', !S.dock.open);
  // Nothing inside a shut panel can be tabbed to or read out.
  left.inert = !S.left.open;
  dock.inert = !S.dock.open;
  splitL.setAttribute('aria-valuenow', String(lw));
  splitR.setAttribute('aria-valuenow', String(dw));
}

/** @param {'left' | 'dock'} which */
function togglePanel(which) {
  S[which].open = !S[which].open;
  remember();
  render();
}

/**
 * Drag the line between two regions to set a panel's width. Dragged well past its narrowest, the panel snaps shut;
 * dragged back out, it opens again. A double click puts the width back. Arrow keys do the same from the keyboard.
 * @param {HTMLElement} split @param {'left' | 'dock'} which
 */
function resizer(split, which) {
  const lim = PANEL[which];
  const sign = which === 'left' ? 1 : -1;
  split.setAttribute('aria-valuemin', '0');
  split.setAttribute('aria-valuemax', String(lim.max));
  split.addEventListener('pointerdown', (/** @type {PointerEvent} */ ev) => {
    if (ev.button !== 0) return;
    ev.preventDefault();
    const st = S[which];
    const startX = ev.clientX, startW = st.open ? st.w : 0;
    split.setPointerCapture(ev.pointerId);
    split.classList.add('drag');
    document.body.classList.add('dragging');
    const move = (/** @type {PointerEvent} */ e) => {
      const w = startW + sign * (e.clientX - startX);
      if (w < lim.min - 60) st.open = false;
      else { st.open = true; st.w = Math.round(Math.min(lim.max, Math.max(lim.min, w))); }
      layout();
    };
    const up = () => {
      split.removeEventListener('pointermove', move);
      split.removeEventListener('pointerup', up);
      split.removeEventListener('pointercancel', up);
      split.classList.remove('drag');
      document.body.classList.remove('dragging');
      remember();
      render();
    };
    split.addEventListener('pointermove', move);
    split.addEventListener('pointerup', up);
    split.addEventListener('pointercancel', up);
  });
  split.addEventListener('dblclick', () => { S[which].open = true; S[which].w = lim.start; remember(); render(); });
  split.addEventListener('keydown', (/** @type {KeyboardEvent} */ e) => {
    const step = e.key === 'ArrowLeft' ? -16 : e.key === 'ArrowRight' ? 16 : 0;
    if (e.key === 'Enter') { togglePanel(which); return; }
    if (!step) return;
    e.preventDefault();
    const st = S[which];
    const w = (st.open ? st.w : lim.min - 16) + sign * step;
    if (w < lim.min) st.open = false; else { st.open = true; st.w = Math.min(lim.max, w); }
    remember();
    render();
  });
}
resizer(splitL, 'left');
resizer(splitR, 'dock');
window.addEventListener('resize', () => { layout(); tabIntoView(); });

// ------------------------------------------------------------------ the team panel

/** @param {any[]} list */
function worst(list) {
  const order = ['blocked', 'resume', 'waiting', 'working', 'new'];
  const key = order.find((k) => list.some((e) => stateOf(e).key === k));
  return key ? { key, word: key === 'blocked' ? 'Stopped' : key === 'resume' ? 'Needs a Resume' : key === 'waiting' ? 'Needs you' : key === 'new' ? 'New' : 'Working' } : null;
}

/** Employees of one project, each with how deep it sits, and whether anyone works under it. @param {any[]} list */
function tree(list) {
  const here = new Set(list.map((e) => e.id));
  /** @type {Array<{ e: any, depth: number, kids: boolean }>} */
  const out = [];
  const walk = (/** @type {string | null} */ parent, /** @type {number} */ depth) => {
    for (const e of list) {
      const top = !e.managerId || !here.has(e.managerId);
      if (parent === null ? !top : e.managerId !== parent) continue;
      const kids = list.some((x) => x.managerId === e.id);
      out.push({ e, depth, kids });
      if (kids && depth < 8 && !S.left.closed.has(`e:${e.id}`)) walk(e.id, depth + 1);
    }
  };
  walk(null, 0);
  return out;
}

/** @param {string} key */
function fold(key) {
  if (S.left.closed.has(key)) S.left.closed.delete(key); else S.left.closed.add(key);
  remember();
  renderLeft();
}
const rowOf = (/** @type {MouseEvent} */ ev) => /** @type {Element} */ (ev.currentTarget).closest('.row, .section');

/** @param {string} label @param {string} key @param {string} [word] @param {string} [cls] */
const pageRow = (label, key, word = '', cls = '') => h('div', { class: `row ${S.active === key ? 'on' : ''}` },
  h('button', { class: 'row-main', type: 'button', onclick: () => openTab(key) }, h('span', { class: 'row-name' }, label), word && h('span', { class: `row-state ${cls}` }, word)));

/** One employee: the name, a word only when there is something to say, and a plus that shows on hover. @param {any} e @param {number} depth @param {boolean} kids */
function personRow(e, depth, kids) {
  const st = stateOf(e);
  const shut = S.left.closed.has(`e:${e.id}`);
  return h('div', { class: `row ${S.active === `chat:${e.id}` ? 'on' : ''}`, style: { paddingLeft: `${4 + depth * 14}px` } },
    kids ? h('button', { class: 'twist', type: 'button', 'aria-label': `${shut ? 'Show' : 'Hide'} who works under ${e.name}`, onclick: () => fold(`e:${e.id}`) }, icon(shut ? 'right' : 'down', 12))
      : h('span', { class: 'twist none' }),
    h('button', { class: 'row-main', type: 'button', onclick: () => act.openChat(e.id), title: `${e.title ? `${e.title}. ` : ''}${vendorName(e.vendor)} ${modelName(e.model)}${e.effort ? `, ${effortName(e.effort).toLowerCase()} effort` : ''}` },
      h('span', { class: 'row-name' }, e.name), st.word && h('span', { class: `row-state c-${st.key}` }, st.word)),
    ibtn('plus', `Hire someone under ${e.name}`, (ev) => hireForm(rowOf(ev), { under: e }), 'small add'));
}

/** Whether anyone runs on this program. One that is not installed matters only then. @param {string} vendor */
const usedBy = (vendor) => everyone().some((e) => e.vendor === vendor);

function renderLeft() {
  const s = S.status;
  if (!s) { fill(nav); fill(treeBox); fill(leftFoot); return; }
  const t = s.totals;
  // A chat that was cut off and waits for a Resume is waiting for you like anything else.
  const asks = t.waiting + (t.cut ?? 0);
  fill(nav,
    pageRow('Inbox', 'inbox', asks ? `${asks} ${asks === 1 ? 'needs' : 'need'} you` : t.unread ? `${t.unread} new` : '', asks ? 'c-waiting' : 'c-new'),
    pageRow('Team graph', 'graph'),
    pageRow('Archive', 'archive', t.archived ? String(t.archived) : '', 'muted'));
  /** @type {any[]} */
  let rows;
  if (S.filter) {
    const hit = everyone().filter((e) => `${e.name} ${e.title} ${e.project}`.toLowerCase().includes(S.filter));
    rows = [h('div', { class: 'section' }, 'Found'), hit.length ? hit.map((e) => personRow(e, 0, false)) : h('div', { class: 'section' }, 'No one matches.')];
  } else {
    // Whoever runs the whole company sits above the projects, not inside one.
    const chiefs = everyone().filter((e) => e.tier === 'orchestrator');
    rows = [
      chiefs.length > 0 && [h('div', { class: 'section' }, 'Company'), chiefs.map((e) => personRow(e, 0, false))],
      h('div', { class: 'section' }, h('span', null, 'Projects'), ibtn('plus', 'New project', (ev) => projectForm(rowOf(ev)), 'small add')),
      s.projects.map((/** @type {any} */ p) => {
        const staff = p.employees.filter((/** @type {any} */ e) => e.tier !== 'orchestrator');
        if (!staff.length && p.employees.length) return null;
        const open = !S.left.closed.has(p.id);
        const state = open ? null : worst(staff);
        return [
          h('div', { class: 'row proj', style: { paddingLeft: '4px' } },
            h('button', { class: 'twist', type: 'button', 'aria-label': `${open ? 'Fold' : 'Unfold'} ${p.name}`, onclick: () => fold(p.id) }, icon(open ? 'down' : 'right', 12)),
            h('button', { class: 'row-main', type: 'button', onclick: () => fold(p.id), title: p.brief || p.name },
              h('span', { class: 'row-name' }, p.name), state && h('span', { class: `row-state c-${state.key}` }, state.word)),
            ibtn('more', `${p.name}: its brief and folder, rename it, or end it`, (ev) => projectEditForm(rowOf(ev), p), 'small add second'),
            // A project with nobody to run it (made from the terminal, say) is given its manager first.
            staff.some((/** @type {any} */ e) => e.tier === 'manager')
              ? ibtn('plus', `Hire someone into ${p.name}`, (ev) => hireForm(rowOf(ev), { projectId: p.id, projectName: p.name }), 'small add')
              : ibtn('plus', `Give ${p.name} a manager`, (ev) => hireForm(rowOf(ev), { projectId: p.id, projectName: p.name, asManager: true }), 'small add')),
          open && tree(staff).map(({ e, depth, kids }) => personRow(e, depth + 1, kids)),
        ];
      }),
    ];
  }
  const keep = treeBox.scrollTop;
  fill(treeBox, rows);
  treeBox.scrollTop = keep;
  fill(leftFoot,
    s.vendors.map((/** @type {any} */ v) => {
      // Always the same thing first: turns today. The share of the plan follows when the program reports one.
      const used = usedBy(v.vendor);
      const bad = v.state === 'signed_out' || v.state === 'limited' || v.state === 'broken' || (v.state === 'missing' && used);
      const turns = `${v.callsToday} ${v.callsToday === 1 ? 'turn' : 'turns'} today`;
      const word = v.state === 'signed_out' ? 'signed out' : v.state === 'limited' ? 'at its plan limit' : v.state === 'broken' ? 'not working' : v.state === 'missing' ? 'not installed'
        : v.planUse !== null ? `${turns}, ${Math.round(v.planUse * 100)}% of plan` : turns;
      return h('div', { class: 'use', title: `Turns ${vendorName(v.vendor)} has run today, out of the ${v.dailyCap || 'unlimited'} the office allows.${v.planUse !== null ? ' Then the share of your plan used, as the program itself reports it.' : ''}` },
        h('span', null, vendorName(v.vendor)), h('span', { class: bad ? 'c-waiting' : '' }, word));
    }),
    pageRow('Settings', 'settings'));
}

// ------------------------------------------------------------------ tabs and the middle

/** Where the strip of tabs is scrolled to, and the tab it was last brought into view for. */
let stripAt = 0, stripFor = '';
/** Scroll the strip of tabs just far enough to show the open one. */
function tabIntoView() {
  const strip = /** @type {HTMLElement | null} */ (tabsBar.querySelector('.tab-strip'));
  const on = /** @type {HTMLElement | null} */ (strip?.querySelector('.tab.on') ?? null);
  if (!strip || !on) return;
  const box = strip.getBoundingClientRect(), r = on.getBoundingClientRect();
  if (r.left < box.left + 24) strip.scrollLeft -= box.left + 24 - r.left;
  else if (r.right > box.right - 24) strip.scrollLeft += r.right - (box.right - 24);
}

function renderTabs() {
  const s = S.status;
  const lead = !S.left.open;
  tabsBar.classList.toggle('lead', lead);
  const tabs = S.tabs.map((key) => {
    let label = PAGES[key] ?? 'Chat';
    let cls = key === 'inbox' && s && s.totals.waiting + (s.totals.cut ?? 0) ? 'c-waiting' : '';
    if (key.startsWith('chat:')) {
      const e = person(key.slice(5));
      label = e ? e.name : 'Chat';
      const k = e ? stateOf(e).key : '';
      cls = k === 'waiting' || k === 'resume' || k === 'blocked' ? `c-${k}` : '';
    }
    return h('div', { class: `tab ${S.active === key ? 'on' : ''} ${cls}`, title: label },
      h('button', { class: 'tab-label', type: 'button', onclick: () => openTab(key) }, label),
      h('button', { class: 'x', type: 'button', title: 'Close', 'aria-label': `Close ${label}`, onclick: () => closeTab(key) }, icon('x', 12)));
  });
  fill(tabsBar,
    lead && h('span', { class: 'left-gap' }),
    lead && ibtn('panel-left', 'Show the team panel (Cmd-B)', () => togglePanel('left')),
    h('div', { class: 'tab-strip' }, tabs), h('span', { class: 'grow' }),
    s && (s.stopped ? btn('Resume the office', () => attempt(() => call('resumeAll')), 'go small', { title: 'Lifts Stop all. Anyone you paused one by one stays paused until you resume them.' })
      : btn('Stop all', () => attempt(() => call('stopAll')), 'quiet small', { title: 'Cut every running turn now. Nothing new starts until you resume.' })),
    ibtn('panel-right', `${S.dock.open ? 'Hide' : 'Show'} the side panel (Opt-Cmd-B)`, () => togglePanel('dock')));
  // With more tabs than fit, the strip scrolls sideways and fades at the edge where more are. It stays where you
  // scrolled it; a tab that has just been opened is brought into view.
  const strip = /** @type {HTMLElement} */ (tabsBar.querySelector('.tab-strip'));
  const edges = () => {
    stripAt = strip.scrollLeft;
    strip.classList.toggle('more-left', strip.scrollLeft > 2);
    strip.classList.toggle('more-right', strip.scrollLeft + strip.clientWidth < strip.scrollWidth - 2);
  };
  strip.scrollLeft = stripAt;
  if (stripFor !== S.active) tabIntoView();
  stripFor = S.active;
  strip.addEventListener('scroll', edges, { passive: true });
  strip.addEventListener('wheel', (/** @type {WheelEvent} */ e) => { if (!e.deltaX && e.deltaY && strip.scrollWidth > strip.clientWidth) { strip.scrollLeft += e.deltaY; e.preventDefault(); } }, { passive: false });
  edges();
}

/** One line under the tabs, only when the whole office needs you: stopped, a sign-in gone, or chats cut off. */
function renderBanner() {
  const o = S.office, s = S.status;
  banner.hidden = false;
  banner.className = 'banner';
  if (o.state === 'ready' && s?.stopped) {
    fill(banner, h('span', null, 'The office is stopped. Nothing runs until you resume. What you send waits in the queue.'));
    banner.className = 'banner stopped';
    return;
  }
  const down = (s?.vendors ?? []).find((/** @type {any} */ v) => v.state === 'signed_out' || v.state === 'limited' || v.state === 'broken' || (v.state === 'missing' && usedBy(v.vendor)));
  const again = () => btn(S.checking ? 'Checking…' : 'Check again', async () => { S.checking = true; render(); await attempt(() => call('selfTest')); S.checking = false; refresh(); }, 'small', { disabled: S.checking });
  if (o.state === 'ready' && down) {
    const name = vendorName(down.vendor);
    const until = down.until ? ` until ${new Date(down.until).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}` : '';
    const text = down.state === 'signed_out' ? `${name} is signed out, so its employees wait.`
      : down.state === 'limited' ? `${name} has reached its plan limit${until}. Its employees carry on when it is back.`
        : down.state === 'missing' ? `${name} is not installed on this Mac, so its employees wait. Install it, then check again.`
          : `${name} is not working, so its employees wait.`;
    fill(banner, h('span', { title: down.detail ?? '' }, `${text}${down.detail && down.state !== 'missing' ? ` It said: ${clip(down.detail, 160)}` : ''}`),
      down.state === 'signed_out' && btn('Sign in…', () => attempt(async () => { await desk('connect', down.vendor); toast('A Terminal window opened with the sign-in. When it is done, press Check again.'); }), 'small'),
      again());
    return;
  }
  const cut = everyone().filter((e) => e.status === 'interrupted');
  if (o.state === 'ready' && cut.length) {
    fill(banner, h('span', null, cut.length === 1 ? `${cut[0].name} was cut off when the office last closed. It waits for a Resume.`
      : `${cut.length} chats were cut off when the office last closed. They wait for a Resume.`),
    btn(cut.length === 1 ? 'Resume' : 'Resume them all', () => attempt(async () => { for (const e of cut) await call('resume', e.id); }), 'small'));
    return;
  }
  banner.hidden = true;
}

/** @param {string} key */
function viewFor(key) {
  let v = views.get(key);
  if (!v) {
    v = key.startsWith('chat:') ? chatView(key.slice(5)) : key === 'inbox' ? inboxView() : key === 'graph' ? graphView() : key === 'settings' ? settingsView() : archiveView();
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
        ? 'Only one thing can run turns at a time, and something else is doing it now (another window, or “office talk” or “office run” in a terminal). Close that, then try again. Nothing is lost.'
        : o.text),
      o.state !== 'starting' && h('div', { class: 'actions' }, btn('Try again', () => attempt(() => desk('restart')), 'go')));
    fill(viewBox, welcome);
    return;
  }
  if ((!S.active || !S.tabs.includes(S.active)) && S.status && everyone().length === 0) {
    // A new office has nobody in it yet. Say what the app is and where to start.
    fill(welcome, h('h1', { class: 'title' }, 'Welcome to Magi'),
      h('div', { class: 'welcome-text' }, 'Magi runs a company of AI employees on the Claude Code and Codex programs you already use, with your own sign-in. Start with a project: it comes with a manager you can talk to, and you add more people under it as the work grows.'),
      S.status.defaultPermission === 'bypass' && h('div', { class: 'welcome-text' }, 'As set now, a new employee works on “Bypass permissions”: it acts without asking you, with everything your Claude Code can do on this Mac. You can pick something stricter in the New project form, or for everyone in Settings.'),
      h('div', { class: 'actions' }, btn('New project…', (ev) => projectForm(/** @type {Element} */ (ev.currentTarget)), 'go'), btn('Check Claude and Codex', () => openTab('settings'), 'quiet')));
    for (const v of views.values()) v.el.hidden = true;
    if (!welcome.isConnected) viewBox.append(welcome);
    welcome.hidden = false;
    return;
  }
  if (!S.active || !S.tabs.includes(S.active)) {
    fill(welcome, h('h1', { class: 'title' }, 'Pick someone to talk to'),
      h('div', { class: 'welcome-text' }, 'Every employee on the left has its own chat. Open one to write to it, see what it is doing, and answer what it asks.'),
      (S.status?.totals.waiting ?? 0) + (S.status?.totals.cut ?? 0) > 0 && h('div', { class: 'actions' }, btn(`Inbox: ${S.status.totals.waiting + (S.status.totals.cut ?? 0)}`, () => openTab('inbox'))));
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
  layout();
  renderLeft();
  renderTabs();
  renderBanner();
  renderView();
  renderDock(dockIn);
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
    // Something changed the office from outside this window (a terminal): what is open is read again.
    const ids = new Set(ev.ids);
    if (ev.what === 'outside' || ev.what === 'project') {
      S.settings = null;
      if (S.active.startsWith('chat:')) ids.add(S.active.slice(5));
      if (dockFor()) ids.add(dockFor());
    }
    for (const id of ids) if (S.tabs.includes(`chat:${id}`) || dockFor() === id) loadChat(id);
    if (S.tabs.includes('inbox') || S.tabs.includes('archive')) loadPage();
  } else if (ev.type === 'trouble') {
    toast(ev.text, 'bad');
  } else if (ev.type === 'menu') {
    if (ev.what === 'close-tab') { if (S.active) closeTab(S.active); }
    else if (ev.what === 'toggle-left') togglePanel('left');
    else if (ev.what === 'toggle-dock') togglePanel('dock');
    else openTab(ev.what);
  }
});

async function boot() {
  S.status = await call('status').catch(() => null);
  S.settings = null;
  // Tabs remembered from last time, minus chats that no longer exist.
  const known = new Set(everyone().map((e) => `chat:${e.id}`));
  S.tabs = S.tabs.filter((t) => (t.startsWith('chat:') ? known.has(t) : Object.hasOwn(PAGES, t)));
  if (!S.tabs.includes(S.active)) S.active = S.tabs[0] ?? '';
  render();
  if (S.active.startsWith('chat:')) loadChat(S.active.slice(5));
  loadPage();
}

/**
 * These pages and the program behind them are updated together. A window opened again after an update, while the
 * program from before it is still running, would be asking for things that program has never heard of.
 */
const PAGES_VERSION = 4;

function start() {
  recall();
  recallDrafts();
  render();
  desk('state').then((o) => { S.office = o; if (o.state === 'ready') boot(); else render(); }, () => {});
  setInterval(() => views.get(S.active)?.tick(), 1000);
  setInterval(refresh, 30_000);
  window.addEventListener('focus', () => { if (S.active.startsWith('chat:')) read(S.active.slice(5)); });
}

desk('about').then((a) => a?.pages === PAGES_VERSION, () => false).then((fits) => {
  if (fits) { start(); return; }
  fill(document.body, h('div', { class: 'welcome stale' },
    h('div', { class: 'title' }, 'Magi was updated while it was open'),
    h('div', { class: 'welcome-text' }, 'Quit Magi and open it again to finish the update. Employees who are working carry on until you quit; a turn that is cut off by quitting waits for your Resume.')));
});
// For the test run that takes pictures of the window. The page's own world: nothing outside it can reach this.
/** @type {any} */ (window).__office = { S, act, call, openTab, closeTab, togglePanel };
