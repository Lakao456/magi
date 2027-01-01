// @ts-check
// The panel on the right: what an employee has shown (Preview), and its numbers for today (Statistics).
import { btn, effortName, fill, h, modelName, permissionName, permissionNote, span, stateOf, tokens, vendorName, when } from './dom.js';
import { S, act, attempt, call, desk, person, remember, toast } from './state.js';

const KIND = /** @type {Record<string, string>} */ ({ image: 'Image', video: 'Video', snippet: 'Snippet', link: 'Link', html: 'Page', file: 'File' });

/** Whose items and numbers the panel shows: the open chat, or the person picked in the team graph. */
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
  const acts = [btn('Copy', () => attempt(async () => { await desk('copyItem', it.id); toast('Copied.'); }), 'quiet small')];
  if (it.isFile && it.present) acts.push(btn('Show in folder', () => attempt(() => desk('revealItem', it.id)), 'quiet small'));
  if (it.link) acts.push(btn('Open in browser', () => attempt(() => desk('openItem', it.id)), 'quiet small'));
  else if (it.openable) {
    acts.push(btn(it.kind === 'html' ? 'Open in browser' : 'Open', () => attempt(() => desk('openItem', it.id)), 'quiet small', {
      title: it.kind === 'html'
        ? 'Opens a read-only copy of this one file in your browser. If the page needs the files beside it, use "Show in folder".'
        : 'Opens a read-only copy. To work on the file itself, use "Show in folder".',
    }));
  }
  let body;
  // A snippet is its own text. A text file is shown by its first lines, read from the file as it is now.
  const words = it.text || it.peek;
  if (words) body = h('pre', { class: 'snippet' }, words);
  else if (it.media === 'image') body = h('img', { class: 'preview', src: `office://item/${it.id}`, alt: it.title });
  else if (it.media === 'video') body = h('video', { class: 'preview', src: `office://item/${it.id}`, controls: true, preload: 'metadata' });
  else if (it.link) body = null;
  else body = h('div', { class: 'placeholder' }, !it.present ? 'not on disk any more' : it.kind === 'html' ? 'page' : 'file');
  return h('div', { class: 'item', data: { item: it.id } },
    body,
    h('div', { class: 'item-name', title: it.title }, it.title),
    h('div', { class: 'ref', title: it.ref && !it.text ? it.ref : '' },
      h('span', null, `${[KIND[it.kind] ?? it.kind, when(it.createdAt)].filter(Boolean).join(', ')}${it.ref && !it.text ? ', ' : ''}`),
      it.ref && !it.text && (it.isFile && it.present
        ? h('button', { class: 'linkish where', type: 'button', title: `${it.ref}\nShow it in its folder`, onclick: () => attempt(() => desk('revealItem', it.id)) }, shortRef(it.ref))
        : h('span', { class: 'where' }, shortRef(it.ref)))),
    h('div', { class: 'actions' }, acts));
}

/** @param {any} chat @param {any} e */
function preview(chat, e) {
  if (!chat.items.length) return h('div', { class: 'empty' }, `Nothing shown yet. When ${e.name} shows you a picture, a clip, a snippet, a link or a page, it appears here.`);
  return chat.items.map(itemCard);
}

/** @param {number[]} hours */
function chart(hours) {
  const top = Math.max(1, ...hours);
  const now = new Date().getHours();
  return h('div', { class: 'chart' },
    h('div', { class: 'bars' }, hours.map((n, i) => h('div', { class: `bar-h ${i === now ? 'now' : ''}`, title: `${String(i).padStart(2, '0')}:00, ${n} ${n === 1 ? 'call' : 'calls'}` },
      h('div', { class: 'fill', style: { height: `${Math.round((n / top) * 100)}%` } })))),
    h('div', { class: 'axis' }, ['00', '06', '12', '18', '23'].map((t) => h('span', null, t))));
}

/** @param {any} chat @param {any} e @param {string} id */
function stats(chat, e, id) {
  const st = stateOf(e);
  const s = chat.stats;
  const inChat = S.active === `chat:${id}`;
  const gone = e.status === 'archived';
  const row = (/** @type {string} */ k, /** @type {any} */ v, cls = '', title = '') => h('div', { class: 'stat-row', title }, h('span', null, k), h('span', { class: cls }, v));
  const folder = chat.project?.folder ?? '';
  const waiting = chat.approvals.length + chat.guards.length + chat.reviews.length + (chat.proposals?.length ?? 0);
  return [
    h('div', { class: 'dock-name' }, e.name),
    h('div', { class: 'dock-sub' }, [e.title, chat.project?.name].filter(Boolean).join(', ')),
    !inChat && h('div', { class: 'actions' },
      btn('Open chat', () => act.openChat(id), 'go'),
      !gone && !e.remote && e.status === 'working' && btn('Stop', () => attempt(() => call('stop', id))),
      !gone && !e.remote && (e.status === 'paused' || e.status === 'blocked' || e.status === 'interrupted') && btn('Resume', () => attempt(() => call('resume', id)))),
    h('div', { class: 'stat-rows' },
      row('Status', st.label, `c-${st.key}`),
      row('Runs on', `${vendorName(e.vendor)} ${modelName(e.model)}`),
      row('Effort', effortName(e.effort)),
      row('May', permissionName(e.permission, e.vendor), '', permissionNote(e.permission, e.vendor)),
      e.vaultWrite && row('Shared notes', 'May write to them', '', 'The folders this project shares for reading (its vault). This employee may also write there.'),
      folder && row('Works in', shortRef(folder), '', folder),
      e.officeCode && row('Also', 'May change the office’s own program', 'c-waiting'),
      row('Working time today', span(s.workMs)),
      row('Calls today', s.failed ? `${s.calls}, ${s.failed} cut short` : String(s.calls)),
      row('Read today', tokens(s.tokensIn), '', 'Tokens are the pieces of text the model reads and writes: about four letters each.'),
      row('Reused today', tokens(s.tokensCached), '', 'Read again from the chat’s memory. These count for far less of your plan.'),
      row('Wrote today', tokens(s.tokensOut), '', 'What it wrote: answers, and the steps it took.'),
      row('Conversation size', e.contextTokens ? tokens(e.contextTokens) : '–', '', 'How much this employee carries in mind each turn. A long conversation is shortened by the program itself when it fills up.'),
      row('Turns in this conversation', String(e.sessionTurns))),
    h('div', { class: 'dock-label' }, 'Calls per hour'),
    chart(s.hours),
    e.description && [h('div', { class: 'dock-label' }, 'The job'), h('div', { class: 'job' }, e.description)],
    waiting > 0 && [
      h('div', { class: 'dock-label c-waiting' }, `Needs you: ${waiting}`),
      chat.approvals.map((/** @type {any} */ a) => h('div', { class: 'mini' }, `Wants to use ${a.tool}`)),
      chat.guards.map((/** @type {any} */ g) => h('div', { class: 'mini' }, g.detail)),
      chat.reviews.map((/** @type {any} */ r) => h('div', { class: 'mini' }, `Review: ${r.title}`)),
      (chat.proposals ?? []).map((/** @type {any} */ p) => h('div', { class: 'mini' }, `Suggests hiring ${p.name}`)),
      !inChat && h('div', { class: 'actions' }, btn('Answer in the chat', () => act.openChat(id))),
    ],
  ];
}

/** @param {HTMLElement} el the inner box of the panel; the panel itself is sized and opened by app.js */
export function renderDock(el) {
  const id = dockFor();
  const tab = (/** @type {string} */ key, /** @type {string} */ label) => h('button', {
    class: `dock-tab ${S.dock.tab === key ? 'on' : ''}`, type: 'button', onclick: () => { S.dock.tab = key; remember(); act.renderDock(); },
  }, label);
  const top = h('div', { class: 'bar' }, tab('preview', 'Preview'), tab('stats', 'Statistics'), h('span', { class: 'grow' }));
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
