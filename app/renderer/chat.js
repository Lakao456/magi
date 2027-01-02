// @ts-check
// One employee's chat: who it is, the mail in and out, each turn with what it did, what waits for your answer,
// and the box you write in. Rows are flat: a name, a time, the words. Only what needs your answer is a card.
import { btn, clip, clock, count, effortName, fill, h, ibtn, icon, modelName, permissionName, permissionNote, pickWrap, rich, span, tokens, vendorName, when } from './dom.js';
import { hireForm, menu, renameForm } from './forms.js';
import { S, act, attempt, call, desk, keepDrafts, person, toast } from './state.js';

/** A yes sooner than this after a request came up was not meant for it. The office checks the same thing. */
const READ_MS = 2000;

/**
 * Requests on screen, by request and by the place showing it (a chat, or the inbox): since when it has been in view
 * there without a break, when it was last seen there, and whether its end has been seen. Kept here so that redrawing
 * a card does not start its reading time again.
 * @type {Map<string, { at: number, last: number, read: boolean }>}
 */
const seen = new Map();
/** Out of view for longer than this, and the reading time starts again. */
const GAP_MS = 700;

const KIND = /** @type {Record<string, string>} */ ({
  instruction: 'instruction', report: 'report', question: 'question', answer: 'answer', note: 'note', review_request: 'review request',
  verdict: 'verdict', system: 'office',
});
const base = (/** @type {string} */ p) => p.split('/').filter(Boolean).pop() ?? p;
const openChat = (/** @type {string} */ id) => btn('Open chat', () => act.openChat(id), 'quiet small');

// ------------------------------------------------------------------ cards that wait for an answer

/**
 * A permission request, whole. The yes buttons stay off until it has been on screen long enough to read, and until
 * the end of it has been scrolled into view. Each button answers this one request and no other.
 * @param {any} a @param {{ open?: boolean }} [o]
 */
export function approvalCard(a, o = {}) {
  const place = `${a.id}|${o.open ? 'list' : 'chat'}`;
  let s = seen.get(place);
  if (!s) { s = { at: 0, last: 0, read: false }; seen.set(place, s); }
  const mine = s;
  const born = Date.now();
  // The last thing in the request. It is on screen only when the text has been scrolled to its end.
  const end = h('span', { class: 'ask-end' });
  const text = h('pre', { class: 'ask-text', tabIndex: 0 }, a.text, end);
  const hint = h('div', { class: 'hint' });
  const note = h('input', { class: 'field', placeholder: 'If no: why not (optional)', maxLength: 400 });
  const go = (/** @type {string} */ action, always = false) => attempt(() => call('decide', a.id, action, { read: mine.read, always, note: note.value.trim() || undefined }));
  const yes = btn('Allow once', () => go('allow'), 'go');
  const always = a.canAlways ? btn(`Always allow ${a.tool}`, () => go('allow', true)) : null;
  const no = btn('Deny', () => go('deny'), 'quiet');
  let timer = 0;
  // A yes is only on offer for a request that is in front of the owner: the reading time counts while the request is
  // on screen in this place and starts again if it leaves, and "read to the end" is only ever set by the end being on
  // screen. A card in a tab that is not showing, scrolled out of sight, or in a hidden window earns nothing.
  const check = () => {
    clearTimeout(timer);
    if (!text.isConnected) return;
    const up = onScreen(text);
    const now = Date.now();
    if (up) {
      if (!mine.at || now - mine.last > GAP_MS) mine.at = now;
      mine.last = now;
      if (onScreen(end)) mine.read = true;
    }
    const left = up ? Math.max(READ_MS - (now - mine.at), a.waitMs - (now - born)) : READ_MS;
    const ready = up && left <= 0 && mine.read;
    yes.disabled = !ready;
    if (always) always.disabled = !ready;
    hint.textContent = !up ? '' : !mine.read ? 'Scroll to the end of the request before you answer.' : left > 0 ? 'Read it first.' : '';
    timer = window.setTimeout(check, up && left > 0 ? Math.min(left + 40, 250) : 250);
  };
  yes.disabled = true;
  if (always) always.disabled = true;
  text.addEventListener('scroll', check);
  timer = window.setTimeout(check, 60);
  return h('div', { class: 'card ask', data: { id: a.id } },
    h('div', { class: 'card-tag' }, 'Needs your answer', h('span', { class: 'when' }, clock(a.createdAt)), o.open && openChat(a.employeeId)),
    h('div', { class: 'card-title' }, `${a.employee} asks to use ${a.tool}`),
    h('div', { class: 'sub' }, 'This is everything it would be given. Nothing runs until you answer.'),
    text, hint, h('div', { class: 'actions' }, yes, always, no, note));
}

/**
 * Whether any of an element can be seen right now: drawn, inside the window, and not cut away by a box it scrolls in.
 * Anything it cannot be sure of counts as not seen.
 * @param {Element} el
 */
function onScreen(el) {
  if (!el.isConnected || document.hidden) return false;
  const r = el.getBoundingClientRect();
  if (r.width <= 0 || r.height <= 0) return false;
  let top = Math.max(r.top, 0), bottom = Math.min(r.bottom, window.innerHeight), left = Math.max(r.left, 0), right = Math.min(r.right, window.innerWidth);
  for (let p = el.parentElement; p; p = p.parentElement) {
    const st = getComputedStyle(p);
    if (st.display === 'none' || st.visibility !== 'visible' || Number(st.opacity) === 0) return false;
    if (st.overflowX !== 'visible' || st.overflowY !== 'visible') {
      const c = p.getBoundingClientRect();
      top = Math.max(top, c.top); bottom = Math.min(bottom, c.bottom); left = Math.max(left, c.left); right = Math.min(right, c.right);
    }
  }
  return bottom - top >= 1 && right - left >= 1;
}

const GUARD = /** @type {Record<string, [string, string, string]>} */ ({
  round_cap: ['Back and forth too many times', 'Two more rounds', 'Stop this task'],
  chain_limit: ['A long chain of hand-offs', 'Let it continue', 'Stop this task'],
  pair_rate: ['Two employees are writing to each other very fast', 'Let them through', 'Stop this task'],
  budget: ['Daily limit reached', 'Ten more turns today', 'Hold until tomorrow'],
  failed_delivery: ['A message could not be delivered', 'Try again', 'Drop it'],
  blocked: ['This chat has stopped', 'Resume', 'Leave paused'],
});

/** Something the office is holding until you decide. Red only when a chat has stopped for good. @param {any} g @param {{ open?: boolean }} [o] */
export function guardCard(g, o = {}) {
  const words = GUARD[g.kind];
  const go = (/** @type {string} */ action) => attempt(async () => {
    await call('guard', g.id, action);
    if (g.kind === 'budget' && action === 'stop') toast('Held until tomorrow. To let them go sooner, raise "Turns a day" in Settings.');
  });
  const red = g.kind === 'blocked';
  return h('div', { class: 'card guard', data: { id: g.id } },
    h('div', { class: `card-tag ${red ? 'red' : ''}` }, red ? 'Stopped' : 'Needs your answer',
      h('span', { class: 'when' }, [g.employee, when(g.createdAt)].filter(Boolean).join(', ')), o.open && g.employeeId && openChat(g.employeeId)),
    h('div', { class: 'card-title' }, words ? words[0] : g.kind.replace(/_/g, ' ')),
    h('div', { class: 'card-text' }, g.detail),
    h('div', { class: 'actions' }, words ? [btn(words[1], () => go('allow'), 'go'), btn(words[2], () => go('stop'), 'quiet')] : btn('Dismiss', () => go('allow'))));
}

/** Review cards already on screen, so notes typed into one survive a refresh. @type {Map<string, HTMLElement>} */
const reviewEls = new Map();

/** @param {any} r @param {{ open?: boolean }} [o] */
export function reviewCard(r, o = {}) {
  const old = reviewEls.get(r.id);
  if (old && !o.open) return old;
  const notes = h('textarea', { class: 'field', rows: 2, placeholder: 'Notes for the employee (needed for "with notes" and "reject")' });
  const go = (/** @type {string} */ state) => {
    if (state !== 'approved' && !notes.value.trim()) { toast('Write a line of notes first.', 'bad'); notes.focus(); return; }
    attempt(() => call('verdict', r.id, state, notes.value.trim()));
  };
  const el = h('div', { class: 'card review', data: { id: r.id } },
    h('div', { class: 'card-tag' }, 'Review', h('span', { class: 'when' }, `from ${r.requester}`), o.open && openChat(r.requesterId)),
    h('div', { class: 'card-title' }, r.title),
    r.comment && h('div', { class: 'card-text' }, r.comment),
    r.files.length > 0 && h('div', { class: 'files', title: r.files.join('\n') }, r.files.map(base).join(', ')),
    notes,
    h('div', { class: 'actions' }, btn('Approve', () => go('approved'), 'go'), btn('Approve with notes', () => go('approved_with_notes')), btn('Reject', () => go('rejected'), 'quiet')));
  if (!o.open) reviewEls.set(r.id, el);
  return el;
}

/** An employee saw its chat grow past its job and suggests someone new for the rest. @param {any} p @param {{ open?: boolean }} [o] */
export function proposalCard(p, o = {}) {
  return h('div', { class: 'card', data: { id: p.id } },
    h('div', { class: 'card-tag' }, 'Suggestion', h('span', { class: 'when' }, o.open ? `from ${p.by}, ${when(p.createdAt)}` : when(p.createdAt)), o.open && openChat(p.employeeId)),
    h('div', { class: 'card-title' }, p.why || `Hire ${p.name} and carry on there?`),
    h('div', { class: 'sub' }, `${p.name}, ${p.title || 'a new employee'}, under ${p.reportsTo}, on ${vendorName(p.vendor)}`),
    p.job && h('div', { class: 'card-text clamp' }, clip(p.job, 500)),
    p.files.length > 0 && h('div', { class: 'files lines' }, `Files it would hand over:\n${p.files.join('\n')}`),
    h('div', { class: 'actions' },
      btn(`Hire ${p.name}…`, (ev) => hireForm(/** @type {Element} */ (ev.currentTarget), { proposal: p }), 'go'),
      btn('Dismiss', () => attempt(() => call('proposal', p.id, 'dismiss')), 'quiet')));
}

// ------------------------------------------------------------------ one row of a turn's log

const toolWord = (/** @type {string} */ t) => t.replace(/^mcp__office__/, 'Office: ').replace(/^mcp__([^_]+)__/, '$1: ');
/** A step that did not work is part of working, so it is told in the same grey. @param {any} x */
function stepRow(x) {
  if (x.kind === 'text') return h('div', { class: 'live-text' }, rich(x.text));
  const end = !x.done ? 'running' : x.ok === false ? 'did not work' : '';
  return h('span', { class: 'step' }, `${toolWord(x.tool)}${x.summary ? `  ${clip(x.summary, 150)}` : ''}${end ? `  (${end})` : ''}`);
}

// ------------------------------------------------------------------ the chat

/** @param {string} id */
export function chatView(id) {
  const name = h('h1', { class: 'title' });
  const sub = h('div', { class: 'head-sub' });
  const more = h('div', { class: 'head-more' });
  const now = h('div', { class: 'actions', style: { margin: '0' } });
  const out = h('div', { class: 'out', hidden: true });
  const note = h('div', { class: 'status-note' });
  const msgs = h('div', { class: 'msgs' });
  const liveBox = h('div', { class: 'live' });
  const cards = h('div', { class: 'cards' });
  const scroll = h('div', { class: 'scroll' }, h('div', { class: 'col' }, msgs, liveBox, cards));
  const input = h('textarea', { class: 'write', rows: 1, placeholder: 'Message' });
  const filesRow = h('div', { class: 'attach' });
  const model = h('select', { class: 'pick', title: 'Which model answers' });
  const effort = h('select', { class: 'pick', title: 'How hard it thinks' });
  const permission = h('select', { class: 'pick', title: 'What it may do without asking' });
  const sendBtn = h('button', { class: 'send', type: 'button', title: 'Send', 'aria-label': 'Send', onclick: () => send() }, icon('up'));
  const foot = h('div', { class: 'footnote' });
  const composer = h('div', { class: 'composer' }, input, filesRow,
    h('div', { class: 'composer-row' }, ibtn('clip', 'Attach files', () => attach()), pickWrap(model), pickWrap(effort), pickWrap(permission), h('span', { class: 'grow' }), sendBtn));
  const leftBar = h('div', { class: 'composer gone' });
  const bottom = h('div', { class: 'composer-wrap' }, h('div', { class: 'col' }, composer, leftBar, foot));
  const el = h('div', { class: 'chat' },
    h('div', { class: 'chat-head' }, h('div', { class: 'col' }, h('div', { class: 'head-row' }, h('div', { class: 'head-who' }, name), more, now), sub, out, note)),
    scroll, bottom);

  /** @type {any} */ let shown = null;
  let first = true;
  /** Logs of finished turns the owner opened. @type {Map<string, any[] | null>} */
  const logs = new Map();
  /** @type {Map<string, HTMLElement>} */
  const askEls = new Map();
  /** @type {HTMLElement | null} */ let nowRow = null;
  let liveCount = -1;

  const draft = S.drafts.get(id) ?? { text: '', files: [] };
  S.drafts.set(id, draft);
  input.value = draft.text;

  const nearBottom = () => scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight < 80;
  const toBottom = () => { scroll.scrollTop = scroll.scrollHeight; };
  // The newest message stays in view when the thread's box changes size:
  // a banner appears, the window or a panel is resized, the writing box grows.
  let pinned = true;
  scroll.addEventListener('scroll', () => { pinned = nearBottom(); }, { passive: true });
  new ResizeObserver(() => { if (pinned) toBottom(); }).observe(scroll);
  const grow = () => {
    input.style.height = 'auto';
    input.style.overflowY = input.scrollHeight > 220 ? 'auto' : 'hidden';
    input.style.height = `${Math.min(220, input.scrollHeight)}px`;
  };

  input.addEventListener('input', () => { draft.text = input.value; grow(); keepDrafts(); });
  input.addEventListener('keydown', (/** @type {KeyboardEvent} */ e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(); }
  });
  model.addEventListener('change', () => attempt(() => call('set', id, { model: model.value })));
  effort.addEventListener('change', () => attempt(() => call('set', id, { effort: effort.value })));
  permission.addEventListener('change', () => {
    const e = person(id);
    const to = permission.value;
    const set = () => attempt(async () => {
      await call('set', id, { permission: to });
      toast(`${e?.name ?? 'This employee'}: ${permissionName(to, e?.vendor).toLowerCase()}, from its next turn.`);
    });
    // Acting without asking is given on purpose: the first press only says what it means.
    if (to === 'bypass' && e && e.permission !== 'bypass') {
      permission.value = e.permission;
      menu(permission, [{ label: `Let ${e.name} act without asking`, sub: 'From its next turn it changes files and runs commands without asking you first.', run: set }]);
    } else set();
  });

  async function send() {
    const text = input.value.trim();
    if (!text || sendBtn.disabled) return;
    sendBtn.disabled = true;
    const ok = await attempt(async () => { await call('send', id, text, draft.files); return true; });
    sendBtn.disabled = false;
    if (!ok) return;
    input.value = ''; draft.text = ''; draft.files = [];
    keepDrafts();
    grow(); showFiles(); input.focus();
    first = true;   // jump to the new message when it arrives
  }

  async function attach() {
    const picked = await attempt(() => desk('pickFiles'));
    if (!Array.isArray(picked) || !picked.length) return;
    draft.files = [...new Set([...draft.files, ...picked])].slice(0, 20);
    keepDrafts();
    showFiles();
  }

  function showFiles() {
    fill(filesRow, draft.files.map((f) => h('span', { title: f }, base(f),
      h('button', { class: 'x', type: 'button', title: 'Remove', 'aria-label': `Remove ${base(f)}`, onclick: () => { draft.files = draft.files.filter((x) => x !== f); keepDrafts(); showFiles(); } }, icon('x', 12)))));
  }

  /** The chat leaves the office for a while: a Terminal window opens with the program itself. @param {'remote' | 'terminal'} mode */
  const goOut = (mode) => attempt(async () => {
    await desk('remote', id, mode);
    toast(mode === 'remote' ? 'A Terminal window opened. The chat is now on Remote Control under this name.' : 'A Terminal window opened with this chat.');
    act.refresh();
  });

  /** @param {any} e */
  function head(e) {
    name.textContent = e.name;
    const gone = e.status === 'archived';
    const runs = `${vendorName(e.vendor)} ${modelName(e.model)}${e.effort ? `, ${effortName(e.effort).toLowerCase()} effort` : ''}.`;
    fill(sub, e.title ? h('span', { title: e.title }, `${clip(e.title, 70)}. `) : '', `${runs} Reports to `,
      e.managerId ? h('button', { class: 'crumb linkish', type: 'button', onclick: () => act.openChat(e.managerId) }, e.manager) : 'you', '.',
      e.reports > 0 && ` Manages ${e.reports}.`, e.queued > 0 && ` ${e.queued} in the queue.`);
    const act1 = (/** @type {string} */ what) => () => attempt(() => call(what, id));
    fill(more, !gone && [
      btn('Rename', (ev) => renameForm(/** @type {Element} */ (ev.currentTarget), e), 'quiet'),
      btn('Pack chat', () => attempt(async () => {
        const r = await desk('packChat', id, e.name);
        if (r) toast(r.lost ? `Packed as ${r.name}: what was said only. The program’s own record of this conversation is not on this Mac any more.`
          : `Packed as ${r.name}${r.record ? '' : ', without a conversation record'}.`);
      }), 'quiet', { title: 'Write this chat to one file, to keep or to move to another Mac.' }),
      !e.remote && btn('Remote', (ev) => menu(/** @type {Element} */ (ev.currentTarget), [
        e.vendor === 'claude' && { label: 'Open on Remote Control', sub: 'Carry on from your phone or claude.ai/code. A Terminal window opens here and stays open.', run: () => goOut('remote') },
        { label: 'Open in Terminal', sub: 'The program itself for this chat, in a Terminal window on this Mac.', run: () => goOut('terminal') },
      ]), 'quiet'),
      !e.remote && e.status === 'idle' && btn('Pause', act1('pause'), 'quiet'),
      // Two presses on purpose: the first only says what letting go does.
      !e.remote && e.tier === 'worker' && e.status !== 'working' && btn('Let go', (ev) => menu(/** @type {Element} */ (ev.currentTarget), [
        { label: `Let ${e.name} go`, sub: `The chat moves to the Archive and can be restored from there.${e.reports > 0 ? ' Whoever works under it moves up one level.' : ''} Mail it has not read is dropped.`,
          run: () => attempt(async () => { await call('archive', id); toast(`${e.name} is in the Archive.`); act.refresh(); }) },
      ]), 'quiet'),
    ]);
    fill(now,
      gone ? btn('Restore', () => attempt(async () => {
        const back = await call('restore', id);
        if (back.name !== back.was) toast(`Back as ${back.name}: someone else is called ${back.was} now. Rename them from the chat if you like.`);
        act.refresh(); act.openChat(back.id);
      }))
        : e.remote ? null
          // A pause asked for mid-turn takes hold when the turn ends: said at once, so the press is not a riddle.
          : e.status === 'working' ? [/^Pauses when/.test(e.statusNote ?? '') ? btn('Pausing after this turn', () => {}, 'quiet', { disabled: true }) : btn('Pause', act1('pause'), 'quiet', { title: 'Let this turn finish, then take no more mail until you resume.' }), btn('Stop', act1('stop'), '', { title: 'Cut this turn now. Its mail goes back in the queue.' })]
            : e.status !== 'idle' ? btn('Resume', act1('resume'), 'go') : null);
    out.hidden = !e.remote;
    if (e.remote) {
      const far = e.remote.mode === 'remote';
      fill(out, h('div', { class: 'out-text' },
        h('div', { class: 'out-title' }, `${far ? 'On Remote Control' : 'Open in Terminal'} since ${clock(e.remote.since)}`),
        h('div', { class: 'out-sub' }, e.remote.ending ? 'Closing it now…'
          : `${far ? 'Find it on your phone or at claude.ai/code, under this name.' : 'It is in a Terminal window on this Mac.'} The office holds its mail until you take it back.`)),
      btn('Take back', () => attempt(() => call('remoteEnd', id)), '', { disabled: e.remote.ending }));
    }
    note.textContent = e.remote ? '' : e.statusNote ?? '';
    note.title = e.remote ? '' : e.statusNote ?? '';
    note.hidden = !!e.remote || !e.statusNote;
    input.placeholder = `Message ${e.name}`;
    composer.hidden = gone;
    leftBar.textContent = gone ? `${e.name} has left the office. Restore them to write to them again.` : '';
    leftBar.hidden = !gone;
    foot.textContent = gone ? '' : S.status?.stopped ? 'The office is stopped: this waits in the queue until you resume.'
      : e.remote ? 'It is out of the office: this waits until you take it back.' : 'Enter sends. Shift+Enter makes a new line.';
  }

  /** @param {any} chat */
  function picks(chat) {
    const e = chat.employee;
    if (document.activeElement !== model) fill(model, chat.models.map((/** @type {string} */ m) => h('option', { value: m, selected: m === e.model }, modelName(m))));
    if (document.activeElement !== effort) {
      fill(effort, !e.effort && h('option', { value: '', selected: true, disabled: true }, 'Default effort'),
        chat.efforts.map((/** @type {string} */ x) => h('option', { value: x, selected: x === e.effort }, `${effortName(x)} effort`)));
    }
    if (document.activeElement !== permission) {
      fill(permission, chat.permissions.map((/** @type {string} */ p) => h('option', { value: p, selected: p === e.permission, title: permissionNote(p, e.vendor) }, permissionName(p, e.vendor))));
    }
    permission.title = `What it may do without asking. Now: ${permissionNote(e.permission, e.vendor)}`;
  }

  /** Why a queued message has not started, when the reason is known. */
  function queuedWhy() {
    const e = person(id);
    const v = (S.status?.vendors ?? []).find((/** @type {any} */ x) => x.vendor === e?.vendor);
    if (S.status?.stopped) return 'waiting: the office is stopped';
    if (e?.remote) return 'waiting: the chat is out of the office';
    if (e?.status === 'paused') return 'waiting: paused';
    if (e?.status === 'blocked' || e?.status === 'interrupted') return 'waiting: it needs a Resume first';
    if (v?.state === 'signed_out') return 'waiting: the sign-in needs fixing first';
    if (v?.state === 'limited') return 'waiting: the plan limit has been reached';
    if (v?.state === 'missing') return `waiting: ${vendorName(v.vendor)} is not installed on this Mac`;
    if (v?.state === 'broken') return 'waiting: the program behind this employee is not working';
    if (e?.limit) return `waiting until tomorrow: ${e.limit}`;
    return 'waiting its turn';
  }
  /** What became of a message, when that is worth a word. @param {any} m @returns {{ text: string, bad: boolean }} */
  function fate(m) {
    const bad = m.state === 'failed' || m.state === 'dropped';
    const text = m.state === 'queued' ? queuedWhy() : m.state === 'held' ? 'on hold: it waits for your decision' : m.state === 'failed' ? 'could not be delivered'
      : m.state === 'dropped' ? `not delivered${m.note ? `: ${String(m.note).replace(/^not delivered:\s*/i, '')}` : ''}` : m.note ?? '';
    return { text, bad };
  }
  /** @param {any} m */
  const stateNote = (m) => { const f = fate(m); return f.text ? h('div', { class: `msg-note ${f.bad ? 'bad' : ''}` }, f.text[0].toUpperCase() + f.text.slice(1)) : null; };
  /** @param {any} m */
  const fileList = (m) => (m.files.length ? h('div', { class: 'files', title: m.files.join('\n') }, m.files.map(base).join(', ')) : null);

  /** @param {any} en @param {any} chat @param {any} e */
  function mail(en, chat, e) {
    const m = en.message;
    if (m.fromId === 'office') return h('div', { class: 'sys' }, m.body);
    const word = KIND[m.kind] ?? m.kind;
    if (en.direction === 'in' && m.fromId === 'user') {
      // Your own words: the one block in the thread.
      const f = fate(m);
      // Not read yet: it can still be taken back, and comes back into the box to change.
      const back = m.state === 'queued' && btn('Take back', () => attempt(async () => {
        await call('withdraw', m.id);
        if (!input.value.trim()) { input.value = m.body; draft.text = m.body; keepDrafts(); grow(); input.focus(); }
        act.loadChat(id);
      }), 'quiet small', { title: 'Nobody has read it yet. Take it out of the queue; its words come back into the box.' });
      return h('div', { class: 'msg mine' },
        h('div', { class: 'block text' }, words(m.id, m.body)), fileList(m),
        h('div', { class: `msg-note ${f.bad ? 'bad' : ''}` }, [clock(m.createdAt), m.kind !== 'instruction' && word, f.text].filter(Boolean).join(', '), back));
    }
    if (en.direction === 'in') {
      const from = m.fromId === e.managerId ? 'manager' : chat.below.includes(m.fromId) ? 'from below' : 'peer';
      return h('div', { class: 'msg' },
        h('div', { class: 'meta' }, h('button', { class: 'who', type: 'button', onclick: () => act.openChat(m.fromId) }, en.from),
          h('span', { class: 'label' }, `${from}, ${word}`), h('span', { class: 'when' }, clock(m.createdAt))),
        h('div', { class: 'text' }, rich(m.body)), fileList(m), stateNote(m));
    }
    // Something it sent to someone else during a turn.
    return h('div', { class: 'msg' },
      h('div', { class: 'meta' }, h('strong', null, e.name), h('span', { class: 'label' }, `${word} to ${en.to}`), h('span', { class: 'when' }, clock(m.createdAt)),
        m.toId !== 'user' && btn('Open that chat', () => act.openChat(m.toId), 'quiet small')),
      h('div', { class: 'text' }, rich(m.body)), fileList(m), stateNote(m));
  }

  /** Messages the owner opened in full. @type {Set<string>} */
  const unfolded = new Set();
  /** A very long text is shown by its start, with the rest one press away. @param {string} key @param {string} text */
  function words(key, text) {
    if (text.length <= 8000 || unfolded.has(key)) return rich(text);
    return [rich(`${text.slice(0, 3000)}…`), btn(`Show all of it (${count(text.length)} characters)`, () => { unfolded.add(key); redraw(); }, 'quiet small')];
  }

  /** A permission request that was answered: what was asked, and what you said. @param {any} en */
  const asked = (en) => h('div', { class: 'sys', title: en.text },
    `${en.state === 'allowed' ? 'You allowed' : 'You denied'} ${toolWord(en.tool)} at ${clock(en.at)}: ${clip(String(en.text).replace(/\s+/g, ' '), 160)}`,
    en.state === 'denied' && en.note && h('div', null, `Your reason: ${en.note}`));

  /**
   * One turn: its answer if it gave one, then a single line that opens into the steps. A turn that was cut and tried
   * again is told in the same grey line. Amber when it waits for a Resume, red only when the chat has stopped.
   * @param {any} en @param {any} e @param {any[]} items @param {any} chat @param {boolean} latest
   */
  function turn(en, e, items, chat, latest) {
    const r = en.run;
    if (r.status === 'running') return null;
    const u = r.usage;
    const ok = r.status === 'ok';
    const took = r.endedAt ? span(r.endedAt - r.startedAt) : '';
    let said = took ? `Worked for ${took}` : 'Turn finished';
    let tone = '';
    if (!ok) {
      const what = r.status === 'stopped' ? 'Stopped' : r.status === 'interrupted' ? 'Cut off when the office closed' : r.status === 'timeout' ? 'Ran out of time' : 'Ended with a problem';
      said = `${what}${took ? ` after ${took}` : ''}${en.after ? `, ${en.after}` : ''}`;
      if (en.mood === 'resume') { tone = 'c-resume'; said += '. Needs a Resume'; }
      if (en.mood === 'stopped') { tone = 'c-blocked'; if (r.error) said += `: ${clip(r.error, 200)}`; }
    }
    const open = logs.has(r.id);
    const log = logs.get(r.id);
    const line = h('button', { class: `line ${open ? 'open' : ''} ${tone}`, type: 'button', title: open ? 'Hide the steps' : 'Show the steps', onclick: () => toggleLog(r.id) }, icon('right', 12), h('span', null, said));
    const rows = (log ?? []).filter((x) => x.kind === 'step');
    const nums = u ? `Read ${count(u.inputTokens + u.cacheWrite)}${u.cacheRead ? `, reused ${count(u.cacheRead)}` : ''}, wrote ${tokens(u.outputTokens)}.` : '';
    const steps = open && h('div', { class: 'steps' },
      !ok && r.error && h('div', { class: 'sum' }, r.error),
      log === null ? 'Reading…' : rows.length ? rows.map(stepRow)
        : h('div', { class: 'sum' }, log && log.length ? 'It used no tools in this turn: it read the message and answered.' : 'No steps were recorded for this turn.'),
      nums && h('div', { class: 'sum', title: 'Tokens are the pieces of text the model reads and writes: about four letters each. Reused ones were read again from this chat’s memory, which counts for far less of your plan.' }, nums));
    // The one card: only for the latest turn, and only when nothing else on screen already asks the same question.
    const waits = e.status === 'blocked' || e.status === 'interrupted' || e.status === 'paused';
    const card = latest && !ok && (en.mood === 'stopped' || en.mood === 'resume') && !chat.guards.some((/** @type {any} */ g) => g.kind === 'blocked') && (waits || r.errorKind === 'auth')
      && h('div', { class: 'card' },
        h('div', { class: `card-tag ${en.mood === 'stopped' ? 'red' : ''}` }, en.mood === 'stopped' ? 'Stopped' : 'Needs a Resume'),
        h('div', { class: 'card-title' }, en.mood === 'resume' ? 'This turn was cut off when the office closed. Nothing runs again until you say so.'
          : r.errorKind === 'auth' ? 'The sign-in behind this employee has stopped working.' : 'This chat has stopped.'),
        en.mood === 'stopped' && r.error && h('div', { class: 'card-text' }, r.error),
        h('div', { class: 'actions' }, waits && btn('Resume', () => attempt(() => call('resume', id)), 'go'),
          r.errorKind === 'auth' && btn('Check the sign-in', () => attempt(() => call('selfTest')), waits ? '' : 'go')));
    if (!r.text) return h('div', { class: 'msg turn-only' }, line, steps, card);
    return h('div', { class: 'msg' },
      h('div', { class: 'meta' }, h('strong', null, e.name), h('span', { class: 'when' }, clock(r.endedAt ?? r.startedAt)),
        en.sentTo.length > 0 && h('span', { class: 'label' }, `answer went to ${en.sentTo.join(', ')}`)),
      h('div', { class: 'text' }, words(r.id, r.text)),
      items.length > 0 && h('div', { class: 'shown' }, 'Shown in the side panel:',
        items.map((it) => h('button', { class: 'linkish', type: 'button', onclick: () => showInDock(it.id) }, it.title))),
      line, steps, card);
  }

  /** @param {string} runId */
  async function toggleLog(runId) {
    if (logs.has(runId)) logs.delete(runId);
    else {
      logs.set(runId, null);
      redraw();
      const log = await attempt(() => call('steps', runId));
      logs.set(runId, Array.isArray(log) ? log : []);
    }
    redraw();
  }

  /** @param {string} itemId */
  function showInDock(itemId) {
    S.dock.open = true; S.dock.tab = 'preview';
    act.render();
    requestAnimationFrame(() => {
      const card = document.querySelector(`.dock [data-item="${itemId}"]`);
      card?.scrollIntoView({ block: 'center' });
      card?.classList.add('flash');
      setTimeout(() => card?.classList.remove('flash'), 1200);
    });
  }

  /** @param {any} chat @param {any} e */
  function messages(chat, e) {
    /** @type {Map<string, any[]>} */
    const byRun = new Map();
    for (const it of chat.items) if (it.runId) byRun.set(it.runId, [...(byRun.get(it.runId) ?? []), it]);
    const lastTurn = [...chat.entries].reverse().find((/** @type {any} */ en) => en.type === 'turn' && en.run.status !== 'running');
    /** @type {any[]} */
    const list = [];
    let lastDay = '';
    for (const en of chat.entries) {
      const row = en.type === 'mail' ? mail(en, chat, e) : en.type === 'asked' ? asked(en) : turn(en, e, byRun.get(en.run.id) ?? [], chat, en === lastTurn);
      if (!row) continue;
      const d = new Date(en.at).toDateString();
      if (d !== lastDay) { list.push(h('div', { class: 'day' }, d === new Date().toDateString() ? 'Today' : new Date(en.at).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' }))); lastDay = d; }
      list.push(row);
    }
    if (!list.length) {
      list.push(h('div', { class: 'empty' }, e.notOpened
        ? `This chat was carried over from outside the office. ${e.name} picks up where that conversation left off as soon as you write.`
        : e.status === 'archived' ? 'Nothing was said in this chat.' : `Nothing here yet. Write to ${e.name} below.`));
    }
    fill(msgs, list);
  }

  /** @param {any} chat */
  function waiting(chat) {
    for (const key of [...askEls.keys()]) if (!chat.approvals.some((/** @type {any} */ a) => a.id === key)) askEls.delete(key);
    fill(cards,
      chat.approvals.map((/** @type {any} */ a) => { let c = askEls.get(a.id); if (!c) { c = approvalCard(a); askEls.set(a.id, /** @type {HTMLElement} */ (c)); } return c; }),
      chat.guards.map((/** @type {any} */ g) => guardCard(g)),
      chat.reviews.map((/** @type {any} */ r) => reviewCard(r)),
      (chat.proposals ?? []).map((/** @type {any} */ p) => proposalCard(p)));
  }

  function live() {
    const l = S.live.get(id);
    if (!l) { if (liveCount !== -1) { fill(liveBox); liveCount = -1; nowRow = null; } return; }
    const stick = nearBottom();
    nowRow = h('div', { class: 'now' });
    fill(liveBox, l.log.map(stepRow), nowRow);
    liveCount = l.log.length;
    tick();
    if (stick) toBottom();
  }

  function tick() {
    const l = S.live.get(id);
    if (!l || !nowRow) return;
    nowRow.textContent = `Working for ${span(Date.now() - l.startedAt)}`;
  }

  function redraw() { shown = null; update(); }

  function update() {
    const chat = S.chats.get(id);
    if (!chat) { fill(msgs, h('div', { class: 'empty' }, 'Opening…')); return; }
    const e = person(id) ?? chat.employee;
    head(e);
    if (chat !== shown) {
      const stick = first || nearBottom();
      messages(chat, e);
      waiting(chat);
      picks(chat);
      showFiles();
      shown = chat;
      if (stick) requestAnimationFrame(toBottom);
      first = false;
    }
    live();
  }

  return { el, update, tick, focus: () => { grow(); input.focus(); } };
}
