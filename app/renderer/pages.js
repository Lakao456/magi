// @ts-check
// Two pages that are not a chat: everything that waits for you, and the archive.
import { approvalCard, guardCard, proposalCard, reviewCard } from './chat.js';
import { btn, clip, fill, h, when } from './dom.js';
import { S, act, attempt, call, toast } from './state.js';

const section = (/** @type {string} */ label, /** @type {any} */ kids) => [h('div', { class: 'group' }, label), kids];

export function inboxView() {
  const body = h('div');
  const el = h('div', { class: 'page' }, h('div', { class: 'col' },
    h('h1', { class: 'title' }, 'Inbox'), h('div', { class: 'page-sub' }, 'Everything that needs your answer, across every team, and below it the answers you have not read yet.'), body));
  /** @type {Map<string, HTMLElement>} */
  const askEls = new Map();
  function update() {
    const box = S.inbox;
    if (!box) { fill(body, h('div', { class: 'empty' }, 'Opening…')); return; }
    for (const key of [...askEls.keys()]) if (!box.approvals.some((/** @type {any} */ a) => a.id === key)) askEls.delete(key);
    const proposals = box.proposals ?? [];
    const cut = box.cut ?? [];
    const total = box.approvals.length + box.guards.length + box.reviews.length + proposals.length + box.unread.length + cut.length;
    if (!total) { fill(body, h('div', { class: 'empty' }, 'Nothing is waiting for you.')); return; }
    fill(body,
      cut.length > 0 && section('Cut off, waiting for a Resume', cut.map((/** @type {any} */ e) => h('div', { class: 'person' },
        h('div', { class: 'meta' }, h('button', { class: 'who', type: 'button', onclick: () => act.openChat(e.id) }, e.name), h('span', { class: 'label' }, [e.title, e.project].filter(Boolean).join(', '))),
        h('div', { class: 'sub' }, 'Its turn was cut when the office last closed. Nothing is wrong with it: it carries on from where it was when you resume.'),
        h('div', { class: 'actions' },
          btn('Resume', () => attempt(async () => { await call('resume', e.id); toast(`${e.name} carries on.`); }), 'go'),
          btn('Open chat', () => act.openChat(e.id), 'quiet'))))),
      box.approvals.length > 0 && section('Permission requests', box.approvals.map((/** @type {any} */ a) => {
        let c = askEls.get(a.id);
        if (!c) { c = approvalCard(a, { open: true }); askEls.set(a.id, /** @type {HTMLElement} */ (c)); }
        return c;
      })),
      box.guards.length > 0 && section('Held by the office', box.guards.map((/** @type {any} */ g) => guardCard(g, { open: true }))),
      box.reviews.length > 0 && section('Reviews', box.reviews.map((/** @type {any} */ r) => reviewCard(r, { open: true }))),
      proposals.length > 0 && section('Suggestions to hire', proposals.map((/** @type {any} */ p) => proposalCard(p, { open: true }))),
      // Answers to read are not decisions: one row per employee, newest words shown, and all of them cleared in one press.
      box.unread.length > 0 && [
        h('div', { class: 'group' }, 'New answers, nothing to decide', h('span', { class: 'grow' }),
          btn('Mark all read', () => attempt(async () => { await call('markAllRead'); act.refresh(); }), 'quiet small')),
        [...new Set(box.unread.map((/** @type {any} */ m) => m.fromId))].map((from) => {
          const theirs = box.unread.filter((/** @type {any} */ m) => m.fromId === from);
          const last = theirs[theirs.length - 1];
          return h('div', { class: 'person' },
            h('div', { class: 'meta' }, h('button', { class: 'who', type: 'button', onclick: () => act.openChat(last.fromId) }, last.from),
              h('span', { class: 'label' }, theirs.length === 1 ? last.kind : `${theirs.length} new`), h('span', { class: 'when' }, when(last.createdAt))),
            h('div', { class: 'card-text clamp' }, clip(last.body, 500)));
        }),
      ]);
  }
  return { el, update, tick: () => {}, focus: () => {} };
}

export function archiveView() {
  const body = h('div');
  const el = h('div', { class: 'page' }, h('div', { class: 'col' },
    h('h1', { class: 'title' }, 'Archive'),
    h('div', { class: 'page-sub' }, 'Everyone who has left, newest first, and the projects that concluded. A chat stays readable here, and anyone can be brought back with the conversation they had.'),
    body));
  function update() {
    const a = S.archive;
    if (!a) { fill(body, h('div', { class: 'empty' }, 'Opening…')); return; }
    if (!a.employees.length && !a.projects.length) { fill(body, h('div', { class: 'empty' }, 'The archive is empty. When you let a worker go, or a project concludes, they move here.')); return; }
    fill(body,
      a.employees.length > 0 && section(`Left the office: ${a.employees.length}`, a.employees.map((/** @type {any} */ e) => h('div', { class: 'person' },
        h('div', { class: 'meta' }, h('strong', null, e.name), h('span', { class: 'label' }, e.title), h('span', { class: 'when' }, e.archivedAt ? `left ${when(e.archivedAt)}` : '')),
        h('div', { class: 'sub' }, [`${e.project}`, `reported to ${e.reportedTo}`, `${e.turns} ${e.turns === 1 ? 'turn' : 'turns'}`].filter(Boolean).join(', ')),
        e.projectEnded && h('div', { class: 'sub' }, e.tier === 'manager' ? 'Its project has ended. Restoring it opens the project again.' : 'Its project has ended. Restore its manager first.'),
        e.lastWords && h('div', { class: 'card-text clamp' }, clip(e.lastWords, 700)),
        h('div', { class: 'actions' },
          btn('Read the chat', () => act.openChat(e.id), 'quiet'),
          btn('Restore', () => attempt(async () => {
            const back = await call('restore', e.id);
            if (back.name !== back.was) toast(`Back as ${back.name}: someone else is called ${back.was} now.`);
            act.refresh(); act.openChat(back.id);
          }), 'quiet'))))),
      a.projects.length > 0 && section(`Concluded projects: ${a.projects.length}`, a.projects.map((/** @type {any} */ p) => h('div', { class: 'person' },
        h('div', { class: 'meta' }, h('strong', null, p.name), h('span', { class: 'when' }, p.concludedAt ? `concluded ${when(p.concludedAt)}` : '')),
        p.brief && h('div', { class: 'card-text clamp' }, clip(p.brief, 400)),
        h('div', { class: 'actions' }, btn('Reopen', () => attempt(async () => {
          await call('reopen', p.id);
          toast(`${p.name} is open again. Its manager is back with it if it had one.`);
          S.settings = null; act.refresh();
        }), 'quiet', { title: 'Open the project again. Its manager comes back with it; workers are restored one by one.' }))))));
  }
  return { el, update, tick: () => {}, focus: () => {} };
}
