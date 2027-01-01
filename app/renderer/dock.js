// @ts-check
// The panel on the right: what an employee has shown (Preview), and its numbers for today (Statistics).
import { btn, count, effortName, fill, h, modelName, span, stateOf, vendorName, when } from './dom.js';
import { S, act, attempt, call, desk, person, remember, toast } from './state.js';

const KIND = /** @type {Record<string, string>} */ ({ image: 'Image', video: 'Video', snippet: 'Snippet', link: 'Link', html: 'HTML page', file: 'File' });
const PERMISSION = /** @type {Record<string, string>} */ ({ read_only: 'Reads only', edit: 'Edits files in its folder, asks before commands', edit_run: 'Edits files and runs commands' });

/** Whose items and numbers the dock shows: the open chat, or the person picked in the team graph. */
export const dockFor = () => (S.active.startsWith('chat:') ? S.active.slice(5) : S.active === 'graph' ? S.picked : '');

/** The end of a long path is the part worth reading. @param {string} ref */
function shortRef(ref) {
  const r = ref.replace(/^https?:\/\//, '');
  if (r.length <= 52) return r;
  const tail = r.slice(-50);
  const cut = tail.indexOf('/');
  return `…${cut >= 0 && cut < 24 ? tail.slice(cut) : tail}`;
}

/** @param {any} it */
function itemCard(it) {
  const copied = () => toast('Copied.');
  const acts = [btn('Copy', () => attempt(async () => { await desk('copyItem', it.id); copied(); }))];
  if (it.isFile && it.present) acts.push(btn('Show in folder', () => attempt(() => desk('revealItem', it.id))));
  if (it.link) acts.push(btn('Open in browser', () => attempt(() => desk('openItem', it.id))));
  else if (it.openable) {
    acts.push(btn(it.kind === 'html' ? 'Open in browser' : 'Open', () => attempt(() => desk('openItem', it.id)), '', {
      title: it.kind === 'html'
        ? 'Opens a read-only copy of this one file in your browser. If the page needs the files beside it, use "Show in folder".'
        : 'Opens a read-only copy. To work on the file itself, use "Show in folder".',
    }));
  }
  let body;
  if (it.text) body = h('pre', { class: 'snippet' }, it.text);
  else if (it.media === 'image') body = h('img', { class: 'preview', src: `office://item/${it.id}`, alt: it.title });
  else if (it.media === 'video') body = h('video', { class: 'preview', src: `office://item/${it.id}`, controls: true, preload: 'metadata' });
  else if (it.link) body = null;
  else body = h('div', { class: 'placeholder' }, !it.present ? 'not on disk any more' : it.kind === 'html' ? 'page' : 'file');
  return h('div', { class: 'item', data: { item: it.id } },
    h('div', { class: 'item-top' }, h('span', { class: 'tag' }, KIND[it.kind] ?? it.kind), h('strong', null, it.title), h('span', { class: 'when' }, when(it.createdAt))),
    body,
    it.ref && !it.text && h('div', { class: 'ref', title: it.ref }, shortRef(it.ref)),
    h('div', { class: 'actions' }, acts));
}

/** @param {any} chat @param {any} e */
function preview(chat, e) {
  if (!chat.items.length) {
    return [h('div', { class: 'dock-label' }, `From ${e.name}`),
      h('div', { class: 'empty' }, `Nothing shown yet. When ${e.name} shows you a picture, a clip, a snippet, a link or a page, it appears here.`)];
  }
  return [h('div', { class: 'dock-label' }, `From ${e.name} · ${chat.items.length} ${chat.items.length === 1 ? 'item' : 'items'}`), chat.items.map(itemCard)];
}

/** @param {number[]} hours */
function chart(hours) {
  const top = Math.max(1, ...hours);
  const now = new Date().getHours();
  return h('div', { class: 'chart' },
    h('div', { class: 'bars' }, hours.map((n, i) => h('div', { class: `bar ${i === now ? 'now' : ''}`, title: `${String(i).padStart(2, '0')}:00 · ${n} ${n === 1 ? 'call' : 'calls'}` },
      h('div', { class: 'fill', style: { height: `${Math.round((n / top) * 100)}%` } })))),
    h('div', { class: 'axis' }, ['00', '06', '12', '18', '23'].map((t) => h('span', null, t))));
}

/** @param {any} chat @param {any} e @param {string} id */
function stats(chat, e, id) {
  const st = stateOf(e);
  const s = chat.stats;
  const inChat = S.active === `chat:${id}`;
  const gone = e.status === 'archived';
  const row = (/** @type {string} */ k, /** @type {any} */ v, cls = '') => h('div', { class: 'stat-row' }, h('span', null, k), h('span', { class: cls }, v));
  const waiting = chat.approvals.length + chat.guards.length + chat.reviews.length;
  return [
    h('div', { class: 'dock-name' }, e.title || e.name),
    h('div', { class: 'dock-sub' }, `${e.name} · ${chat.project?.name ?? ''}`),
    h('div', { class: 'actions' },
      !inChat && btn('Open chat', () => act.openChat(id), 'go'),
      !gone && e.status === 'working' && btn('Pause', () => attempt(() => call('pause', id))),
      !gone && e.status === 'working' && btn('Stop', () => attempt(() => call('stop', id)), 'stop'),
      !gone && e.status === 'idle' && btn('Pause', () => attempt(() => call('pause', id))),
      !gone && (e.status === 'paused' || e.status === 'blocked' || e.status === 'interrupted') && btn('Resume', () => attempt(() => call('resume', id)), 'go')),
    h('div', { class: 'stat-rows' },
      row('Status', st.label, `c-${st.key}`),
      row('Runs on', `${vendorName(e.vendor)} · ${modelName(e.model)}`),
      row('Effort', effortName(e.effort)),
      row('May', PERMISSION[e.permission] ?? e.permission),
      e.officeCode && row('Also', 'May change the office’s own program', 'c-waiting'),
      row('Working time today', span(s.workMs)),
      row('Calls today', s.failed ? `${s.calls} (${s.failed} failed)` : String(s.calls)),
      row('Tokens today', `${count(s.tokensIn)} in · ${count(s.tokensCached)} reused · ${count(s.tokensOut)} out`),
      row('Conversation size', e.contextTokens ? `${count(e.contextTokens)} tokens` : '–'),
      row('Turns in this conversation', String(e.sessionTurns))),
    h('div', { class: 'dock-label' }, 'Calls per hour'),
    chart(s.hours),
    e.description && [h('div', { class: 'dock-label' }, 'The job'), h('div', { class: 'job' }, e.description)],
    waiting > 0 && [
      h('div', { class: 'dock-label' }, `Waiting for you · ${waiting}`),
      chat.approvals.map((/** @type {any} */ a) => h('div', { class: 'mini' }, h('span', { class: 'tag amber' }, 'Permission'), `wants to use ${a.tool}`)),
      chat.guards.map((/** @type {any} */ g) => h('div', { class: 'mini' }, h('span', { class: 'tag red' }, 'Held'), g.detail)),
      chat.reviews.map((/** @type {any} */ r) => h('div', { class: 'mini' }, h('span', { class: 'tag amber' }, 'Review'), r.title)),
      !inChat && h('div', { class: 'actions' }, btn('Answer in the chat', () => act.openChat(id))),
    ],
  ];
}

/** @param {HTMLElement} el */
export function renderDock(el) {
  const id = dockFor();
  el.classList.toggle('shut', !S.dock.open);
  if (!S.dock.open) {
    fill(el, btn('‹‹', () => { S.dock.open = true; remember(); act.render(); }, 'small', { title: 'Open the panel' }));
    return;
  }
  const tab = (/** @type {string} */ key, /** @type {string} */ label) => h('button', {
    class: `dock-tab ${S.dock.tab === key ? 'on' : ''}`, type: 'button', onclick: () => { S.dock.tab = key; remember(); act.renderDock(); },
  }, label);
  const top = h('div', { class: 'dock-top' }, tab('preview', 'Preview'), tab('stats', 'Statistics'), h('span', { class: 'grow' }),
    btn('Collapse ››', () => { S.dock.open = false; remember(); act.render(); }, 'small'));
  const chat = id ? S.chats.get(id) : null;
  const e = id ? (person(id) ?? chat?.employee) : null;
  const keep = el.querySelector('.dock-body')?.scrollTop ?? 0;
  const body = h('div', { class: 'dock-body' },
    !id ? h('div', { class: 'empty' }, 'Open a chat, or pick someone in the team graph, to see what they have shown and their numbers for today.')
      : !chat || !e ? h('div', { class: 'empty' }, 'Opening…')
        : S.dock.tab === 'preview' ? preview(chat, e) : stats(chat, e, id));
  fill(el, top, body);
  body.scrollTop = keep;
}
