// @ts-check
// One employee's chat: who it is, the mail in and out, each turn with what it did, what waits for your answer,
// and the box you write in.
import { btn, clip, clock, count, effortName, fill, h, initial, modelName, rich, span, stateOf, when } from './dom.js';
import { S, act, attempt, call, desk, person, toast } from './state.js';

/** A yes sooner than this after a request came up was not meant for it. The office checks the same thing. */
const READ_MS = 2000;

/**
 * Requests on screen, by request and by the place showing it (a chat, or the "Waiting for you" list): since when it
 * has been in view there without a break, when it was last seen there, and whether its end has been seen. Kept here
 * so that redrawing a card does not start its reading time again.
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
  const note = h('input', { class: 'field grow', placeholder: 'If no: why not (optional)', maxLength: 400 });
  const go = (/** @type {string} */ action, always = false) => attempt(() => call('decide', a.id, action, { read: mine.read, always, note: note.value.trim() || undefined }));
  const yes = btn('Allow once', () => go('allow'), 'go');
  const always = a.canAlways ? btn(`Always allow ${a.tool}`, () => go('allow', true)) : null;
  const no = btn('Deny', () => go('deny'), 'stop');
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
    h('div', { class: 'card-top' },
      h('span', { class: 'tag amber' }, 'Permission'), h('strong', null, `${a.employee} asks to use ${a.tool}`),
      h('span', { class: 'when' }, clock(a.createdAt)), o.open && btn('Open chat', () => act.openChat(a.employeeId), 'small')),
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
  budget: ['Daily limit reached', 'Ten more calls today', 'Pause until tomorrow'],
  failed_delivery: ['A message could not be delivered', 'Try again', 'Drop it'],
  blocked: ['Blocked', 'Resume', 'Leave paused'],
});

/** @param {any} g @param {{ open?: boolean }} [o] */
export function guardCard(g, o = {}) {
  const words = GUARD[g.kind];
  const go = (/** @type {string} */ action) => attempt(() => call('guard', g.id, action));
  return h('div', { class: 'card guard', data: { id: g.id } },
    h('div', { class: 'card-top' },
      h('span', { class: 'tag red' }, 'Held'), h('strong', null, words ? words[0] : g.kind.replace(/_/g, ' ')),
      g.employee && h('span', { class: 'when' }, g.employee), h('span', { class: 'when' }, when(g.createdAt)),
      o.open && g.employeeId && btn('Open chat', () => act.openChat(g.employeeId), 'small')),
    h('div', { class: 'card-text' }, g.detail),
    h('div', { class: 'actions' }, words ? [btn(words[1], () => go('allow'), 'go'), btn(words[2], () => go('stop'), 'stop')] : btn('Dismiss', () => go('allow'))));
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
    h('div', { class: 'card-top' },
      h('span', { class: 'tag amber' }, 'Review'), h('strong', null, r.title), h('span', { class: 'when' }, `from ${r.requester}`),
      o.open && btn('Open chat', () => act.openChat(r.requesterId), 'small')),
    r.comment && h('div', { class: 'card-text' }, r.comment),
    r.files.length > 0 && h('div', { class: 'chips' }, r.files.map((/** @type {string} */ f) => h('span', { class: 'chip', title: f }, base(f)))),
    notes,
    h('div', { class: 'actions' }, btn('Approve', () => go('approved'), 'go'), btn('Approve with notes', () => go('approved_with_notes')), btn('Reject', () => go('rejected'), 'stop')));
  if (!o.open) reviewEls.set(r.id, el);
  return el;
}

// ------------------------------------------------------------------ one row of a turn's log

const toolWord = (/** @type {string} */ t) => t.replace(/^mcp__office__/, 'Office: ').replace(/^mcp__([^_]+)__/, '$1: ');
/** @param {any} x */
function stepRow(x) {
  if (x.kind === 'text') return h('div', { class: 'live-text' }, rich(x.text));
  const end = !x.done ? 'running' : x.ok === false ? 'did not work' : 'done';
  return h('div', { class: `logrow ${x.done && x.ok === false ? 'bad' : ''}` }, h('span', { class: 'mark' }, '›'), `${toolWord(x.tool)}${x.summary ? ` · ${clip(x.summary, 150)}` : ''} · ${end}`);
}

// ------------------------------------------------------------------ the chat

/** @param {string} id */
export function chatView(id) {
  const crumbs = h('div', { class: 'crumbs' });
  const title = h('h1', { class: 'title' });
  const pills = h('div', { class: 'pills' });
  const note = h('div', { class: 'status-note' });
  const msgs = h('div', { class: 'msgs' });
  const liveBox = h('div', { class: 'live' });
  const cards = h('div', { class: 'cards' });
  const scroll = h('div', { class: 'scroll' }, msgs, liveBox, cards);
  const input = h('textarea', { class: 'write', rows: 1, placeholder: 'Message …' });
  const filesRow = h('div', { class: 'chips attach' });
  const model = h('select', { class: 'pick' });
  const effort = h('select', { class: 'pick' });
  const sendBtn = btn('Send', () => send(), 'go send');
  const foot = h('div', { class: 'footnote' });
  const composer = h('div', { class: 'composer' }, input, filesRow,
    h('div', { class: 'composer-row' },
      btn('+ Attach', () => attach()),
      h('label', { class: 'pick-wrap' }, h('span', null, 'Model'), model),
      h('label', { class: 'pick-wrap' }, h('span', null, 'Effort'), effort),
      h('span', { class: 'grow' }), sendBtn));
  const leftBar = h('div', { class: 'composer gone' });
  const bottom = h('div', { class: 'composer-wrap' }, composer, leftBar, foot);
  const el = h('div', { class: 'chat' }, h('div', { class: 'chat-head' }, crumbs, h('div', { class: 'head-row' }, title, pills), note), scroll, bottom);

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
  const grow = () => {
    input.style.height = 'auto';
    input.style.overflowY = input.scrollHeight > 220 ? 'auto' : 'hidden';
    input.style.height = `${Math.min(220, input.scrollHeight)}px`;
  };

  input.addEventListener('input', () => { draft.text = input.value; grow(); });
  input.addEventListener('keydown', (/** @type {KeyboardEvent} */ e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(); }
  });
  model.addEventListener('change', () => attempt(() => call('set', id, { model: model.value })));
  effort.addEventListener('change', () => attempt(() => call('set', id, { effort: effort.value })));

  async function send() {
    const text = input.value.trim();
    if (!text || sendBtn.disabled) return;
    sendBtn.disabled = true;
    const ok = await attempt(async () => { await call('send', id, text, draft.files); return true; });
    sendBtn.disabled = false;
    if (!ok) return;
    input.value = ''; draft.text = ''; draft.files = [];
    grow(); showFiles(); input.focus();
    first = true;   // jump to the new message when it arrives
  }

  async function attach() {
    const picked = await attempt(() => desk('pickFiles'));
    if (!Array.isArray(picked) || !picked.length) return;
    draft.files = [...new Set([...draft.files, ...picked])].slice(0, 20);
    showFiles();
  }

  function showFiles() {
    fill(filesRow, draft.files.map((f) => h('span', { class: 'chip', title: f }, base(f),
      h('button', { class: 'x', type: 'button', title: 'Remove', onclick: () => { draft.files = draft.files.filter((x) => x !== f); showFiles(); } }, '×'))));
  }

  /** @param {any} e @param {any} chat */
  function head(e, chat) {
    fill(crumbs, chat.chain.flatMap((/** @type {any} */ c, /** @type {number} */ i) => [
      i > 0 && h('span', { class: 'sep' }, '›'),
      i === chat.chain.length - 1 ? h('span', null, c.title || c.name) : h('button', { class: 'crumb', type: 'button', onclick: () => act.openChat(c.id) }, c.title || c.name),
    ]));
    title.textContent = e.title || e.name;
    const st = stateOf(e);
    const gone = e.status === 'archived';
    fill(pills,
      h('span', { class: `pill ${st.key}` }, st.label),
      h('span', { class: 'pill' }, `Reports to: ${e.manager}`),
      e.reports > 0 && h('span', { class: 'pill' }, `Manages ${e.reports}`),
      e.queued > 0 && h('span', { class: 'pill' }, `${e.queued} in the queue`),
      gone ? btn('Restore', () => attempt(async () => { const back = await call('restore', id); act.openChat(back); }))
        : e.status === 'working' ? [btn('Pause', () => attempt(() => call('pause', id))), btn('Stop', () => attempt(() => call('stop', id)), 'stop')]
          : e.status === 'idle' ? btn('Pause', () => attempt(() => call('pause', id)))
            : btn('Resume', () => attempt(() => call('resume', id)), 'go'));
    note.textContent = e.statusNote ?? '';
    note.hidden = !e.statusNote;
    input.placeholder = `Message ${e.name} …`;
    composer.hidden = gone;
    leftBar.textContent = gone ? `${e.name} has left the office. Restore them to write to them again.` : '';
    leftBar.hidden = !gone;
    foot.textContent = gone ? '' : S.status?.stopped
      ? 'The office is stopped: this will wait in the queue until you resume.'
      : `Goes only to ${e.name}. Enter sends, Shift+Enter starts a new line.`;
  }

  /** @param {any} chat */
  function picks(chat) {
    const e = chat.employee;
    if (document.activeElement !== model) fill(model, chat.models.map((/** @type {string} */ m) => h('option', { value: m, selected: m === e.model }, modelName(m))));
    if (document.activeElement !== effort) {
      fill(effort, !e.effort && h('option', { value: '', selected: true, disabled: true }, 'Default'),
        chat.efforts.map((/** @type {string} */ x) => h('option', { value: x, selected: x === e.effort }, effortName(x))));
    }
  }

  /** Why a queued message has not started, when the reason is known. */
  function queuedWhy() {
    const e = person(id);
    const v = (S.status?.vendors ?? []).find((/** @type {any} */ x) => x.vendor === e?.vendor);
    if (S.status?.stopped) return 'Waiting: the office is stopped';
    if (e?.status === 'paused') return 'Waiting: paused';
    if (e?.status === 'blocked' || e?.status === 'interrupted') return 'Waiting: it needs a Resume first';
    if (v?.state === 'signed_out') return 'Waiting: the sign-in needs fixing first (see the top of the window)';
    if (v?.state === 'limited') return 'Waiting: the plan limit has been reached';
    if (v?.state === 'broken') return 'Waiting: the program behind this employee is not working';
    return 'Waiting its turn';
  }
  /** @param {any} m */
  function stateNote(m) {
    const t = m.state === 'queued' ? queuedWhy() : m.state === 'held' ? 'On hold: it waits for your decision' : m.state === 'failed' ? 'Could not be delivered'
      : m.state === 'dropped' ? `Not delivered${m.note ? `: ${m.note}` : ''}` : m.note;
    return t ? h('div', { class: `msg-note ${m.state === 'failed' || m.state === 'dropped' ? 'bad' : ''}` }, t) : null;
  }
  /** @param {any} m */
  const fileChips = (m) => (m.files.length ? h('div', { class: 'chips' }, m.files.map((/** @type {string} */ f) => h('span', { class: 'chip', title: f }, base(f)))) : null);

  /** @param {any} en @param {any} chat @param {any} e */
  function mail(en, chat, e) {
    const m = en.message;
    if (m.fromId === 'office') return h('div', { class: 'sys' }, h('span', { class: 'sys-tag' }, 'office'), h('span', null, m.body));
    if (en.direction === 'in') {
      const you = m.fromId === 'user';
      const kind = you ? 'you' : m.fromId === e.managerId ? 'boss' : 'peer';
      const word = KIND[m.kind] ?? m.kind;
      const label = you ? (m.kind === 'instruction' ? '' : word) : kind === 'boss' ? `manager · ${word}` : chat.below.includes(m.fromId) ? `${word} from below` : `peer · ${word}`;
      return h('div', { class: 'msg' },
        h('div', { class: `avatar ${kind}` }, you ? 'Y' : initial(en.from)),
        h('div', { class: `bubble ${kind}` },
          h('div', { class: 'meta' }, you ? h('strong', null, 'You') : h('button', { class: 'who', type: 'button', onclick: () => act.openChat(m.fromId) }, en.from),
            label && h('span', { class: 'label' }, label), h('span', { class: 'when' }, clock(m.createdAt))),
          h('div', { class: 'text' }, rich(m.body)), fileChips(m), stateNote(m)));
    }
    // Something it sent to someone else during a turn.
    return h('div', { class: 'msg' },
      h('div', { class: 'avatar self' }, initial(e.name)),
      h('div', { class: 'own' },
        h('div', { class: 'meta' }, h('strong', null, e.name), h('span', { class: 'label' }, `↓ ${KIND[m.kind] ?? m.kind} sent to ${en.to}`), h('span', { class: 'when' }, clock(m.createdAt)),
          m.toId !== 'user' && btn('Open that chat', () => act.openChat(m.toId), 'small')),
        h('div', { class: 'text' }, rich(m.body)), fileChips(m), stateNote(m)));
  }

  /** @param {any} en @param {any} e @param {any[]} items */
  function turn(en, e, items) {
    const r = en.run;
    if (r.status === 'running') return null;
    const u = r.usage;
    const bad = r.status !== 'ok';
    const what = r.status === 'ok' ? 'Turn finished' : r.status === 'stopped' ? 'Stopped' : r.status === 'interrupted' ? 'Cut off when the office closed'
      : r.status === 'timeout' ? 'Ran out of time' : 'Ended with a problem';
    const bits = [what, r.endedAt ? span(r.endedAt - r.startedAt) : null, u ? `${count(u.inputTokens + u.cacheWrite)} in` : null,
      u?.cacheRead ? `${count(u.cacheRead)} reused` : null, u ? `${count(u.outputTokens)} out` : null].filter(Boolean).join(' · ');
    const open = logs.has(r.id);
    const log = logs.get(r.id);
    const row = h('div', { class: `logrow ${bad && r.status !== 'stopped' ? 'bad' : ''}` }, h('span', { class: 'mark' }, open ? '⌄' : '›'), bits, ' · ',
      h('button', { class: 'linkish', type: 'button', onclick: () => toggleLog(r.id) }, open ? 'Hide log' : 'Show log'));
    const rows = (log ?? []).filter((x) => x.kind === 'step');
    const steps = open && h('div', { class: 'steps' }, log === null ? 'Reading…' : rows.length ? rows.map(stepRow)
      : log && log.length ? 'It used no tools in this turn: it read the message and answered.' : 'No steps were recorded for this turn.');
    const trouble = bad && r.error && r.status !== 'stopped' && h('div', { class: 'card error' },
      h('div', { class: 'card-top' }, h('span', { class: 'tag red' }, r.errorKind === 'auth' ? 'Sign-in' : r.errorKind === 'limit' ? 'Plan limit' : 'Problem'), h('strong', null, what)),
      h('div', { class: 'card-text' }, r.error),
      h('div', { class: 'actions' },
        (e.status === 'blocked' || e.status === 'interrupted' || e.status === 'paused') && btn('Resume', () => attempt(() => call('resume', id)), 'go'),
        r.errorKind === 'auth' && btn('Check the sign-in', () => attempt(() => call('selfTest')))));
    if (!r.text) return h('div', { class: 'turn-only' }, row, steps, trouble);
    return h('div', { class: 'msg' },
      h('div', { class: 'avatar self' }, initial(e.name)),
      h('div', { class: 'own' },
        h('div', { class: 'meta' }, h('strong', null, e.name), h('span', { class: 'when' }, clock(r.endedAt ?? r.startedAt)),
          en.sentTo.length > 0 && h('span', { class: 'label' }, `answer went to ${en.sentTo.join(', ')}`)),
        h('div', { class: 'text' }, rich(r.text)),
        items.length > 0 && h('div', { class: 'chips' },
          items.map((it) => h('button', { class: 'chip link', type: 'button', onclick: () => showInDock(it.id) }, it.title)), h('span', { class: 'chips-note' }, 'shown in the dock →')),
        row, steps, trouble));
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
    /** @type {any[]} */
    const out = [];
    let lastDay = '';
    for (const en of chat.entries) {
      const row = en.type === 'mail' ? mail(en, chat, e) : turn(en, e, byRun.get(en.run.id) ?? []);
      if (!row) continue;
      const d = new Date(en.at).toDateString();
      if (d !== lastDay) { out.push(h('div', { class: 'day' }, d === new Date().toDateString() ? 'Today' : new Date(en.at).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' }))); lastDay = d; }
      out.push(row);
    }
    if (!out.length) {
      out.push(h('div', { class: 'empty' }, e.notOpened
        ? `This chat was carried over from Claude Code. ${e.name} picks up where that conversation left off as soon as you write.`
        : `Nothing here yet. Write to ${e.name} below.`));
    }
    fill(msgs, out);
  }

  /** @param {any} chat */
  function waiting(chat) {
    for (const key of [...askEls.keys()]) if (!chat.approvals.some((/** @type {any} */ a) => a.id === key)) askEls.delete(key);
    fill(cards,
      chat.approvals.map((/** @type {any} */ a) => { let c = askEls.get(a.id); if (!c) { c = approvalCard(a); askEls.set(a.id, /** @type {HTMLElement} */ (c)); } return c; }),
      chat.guards.map((/** @type {any} */ g) => guardCard(g)),
      chat.reviews.map((/** @type {any} */ r) => reviewCard(r)));
  }

  function live() {
    const l = S.live.get(id);
    if (!l) { if (liveCount !== -1) { fill(liveBox); liveCount = -1; nowRow = null; } return; }
    const stick = nearBottom();
    nowRow = h('div', { class: 'logrow now' });
    fill(liveBox, l.log.map(stepRow), nowRow);
    liveCount = l.log.length;
    tick();
    if (stick) toBottom();
  }

  function tick() {
    const l = S.live.get(id);
    if (!l || !nowRow) return;
    const last = [...l.log].reverse().find((x) => x.kind === 'step' && !x.done);
    fill(nowRow, h('span', { class: 'mark' }, '›'), `${last ? `${toolWord(last.tool)} · ` : ''}working for ${span(Date.now() - l.startedAt)} …`);
  }

  function redraw() { shown = null; update(); }

  function update() {
    const chat = S.chats.get(id);
    if (!chat) { fill(msgs, h('div', { class: 'empty' }, 'Opening…')); return; }
    const e = person(id) ?? chat.employee;
    head(e, chat);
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
