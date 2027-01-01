// @ts-check
// The team as a tree: you at the top, then whoever reports to you, and so on down. Workers under one manager are
// stacked, so a wide team still fits a screen.
import { btn, effortName, fill, h, modelName, stateOf, svg, vendorName } from './dom.js';
import { dockFor } from './dock.js';
import { S, act, everyone, remember } from './state.js';

const W = 228, H = 92, GX = 30, GY = 48, SG = 12, INDENT = 30;

/** Where every box goes. */
export function layout() {
  const all = everyone();
  const here = new Set(all.map((e) => e.id));
  /** @type {Map<string, any[]>} */
  const kids = new Map();
  /** @type {any[]} */
  const roots = [];
  for (const e of all) {
    if (e.managerId && here.has(e.managerId)) kids.set(e.managerId, [...(kids.get(e.managerId) ?? []), e]);
    else roots.push(e);
  }
  const under = (/** @type {string} */ id) => (id === 'you' ? roots : kids.get(id) ?? []);
  /** @type {Map<string, { x: number, y: number, w: number, h: number, mode: string }>} */
  const boxes = new Map();
  /** @param {string} id @returns {{ w: number, h: number }} */
  const measure = (id) => {
    const c = under(id);
    /** @type {{ w: number, h: number, mode: string }} */
    let box;
    if (!c.length) box = { w: W, h: H, mode: 'leaf' };
    else if (id !== 'you' && c.length > 1 && c.every((k) => !under(k.id).length)) {
      c.forEach((k) => measure(k.id));
      box = { w: INDENT + W, h: H + c.length * (H + SG), mode: 'stack' };
    } else {
      const b = c.map((k) => measure(k.id));
      box = { w: Math.max(W, b.reduce((a, x) => a + x.w, 0) + GX * (c.length - 1)), h: H + GY + Math.max(...b.map((x) => x.h)), mode: 'row' };
    }
    boxes.set(id, { ...box, x: 0, y: 0 });
    return box;
  };
  /** @type {string[]} */
  const edges = [];
  /** @param {string} id @param {number} x @param {number} y */
  const place = (id, x, y) => {
    const n = /** @type {NonNullable<ReturnType<typeof boxes.get>>} */ (boxes.get(id));
    const c = under(id);
    if (n.mode === 'stack') {
      n.x = x; n.y = y;
      c.forEach((k, i) => {
        const ky = y + H + SG + i * (H + SG);
        place(k.id, x + INDENT, ky);
        edges.push(`M ${x + 14} ${y + H} V ${ky + H / 2} H ${x + INDENT}`);
      });
    } else if (n.mode === 'row') {
      const total = c.reduce((a, k) => a + (boxes.get(k.id)?.w ?? W), 0) + GX * (c.length - 1);
      n.x = x + (n.w - W) / 2; n.y = y;
      let cx = x + (n.w - total) / 2;
      const mid = y + H + GY / 2;
      for (const k of c) {
        const kw = boxes.get(k.id)?.w ?? W;
        place(k.id, cx, y + H + GY);
        const kb = /** @type {NonNullable<ReturnType<typeof boxes.get>>} */ (boxes.get(k.id));
        edges.push(`M ${n.x + W / 2} ${y + H} V ${mid} H ${kb.x + W / 2} V ${kb.y}`);
        cx += kw + GX;
      }
    } else { n.x = x; n.y = y; }
  };
  const whole = measure('you');
  place('you', 0, 0);
  return { all, boxes, edges, width: whole.w, height: whole.h };
}

/** The small map in the left panel. */
export function miniMap() {
  const L = layout();
  const bw = 268, bh = 126;
  const z = Math.min(bw / L.width, bh / L.height, 0.22);
  const ox = (bw - L.width * z) / 2, oy = (bh - L.height * z) / 2;
  const s = svg('svg', { width: bw, height: bh, viewBox: `0 0 ${bw} ${bh}`, class: 'mini-map' });
  const g = svg('g', { transform: `translate(${ox} ${oy}) scale(${z})` });
  for (const d of L.edges) g.append(svg('path', { d, class: 'mm-edge' }));
  const on = dockFor();
  for (const [id, b] of L.boxes) {
    const e = L.all.find((x) => x.id === id);
    g.append(svg('rect', { x: b.x, y: b.y + 14, width: W, height: H - 28, rx: 10, class: `mm-node ${id === on ? 'on' : ''} ${e ? `s-${stateOf(e).key}` : 'you'}` }));
  }
  s.append(g);
  return s;
}

export function graphView() {
  const inner = h('div', { class: 'inner' });
  const canvas = h('div', { class: 'canvas' }, inner);
  const stage = h('div', { class: 'stage' }, canvas);
  const zoomLabel = h('span', { class: 'zoom' });
  const zoomBy = (/** @type {number} */ f) => { S.zoom = Math.min(1.6, Math.max(0.3, (S.zoom || lastFit) * f)); update(); };
  const dot = (/** @type {string} */ k, /** @type {string} */ label) => h('span', { class: 'legend-item' }, h('span', { class: `dot s-${k}` }), label);
  const el = h('div', { class: 'graph' },
    h('div', { class: 'graph-head' }, h('h1', { class: 'title' }, 'Team graph'),
      h('div', { class: 'legend' }, dot('working', 'Working'), dot('waiting', 'Waiting for you'), dot('idle', 'Idle'), dot('blocked', 'Blocked')),
      h('span', { class: 'grow' }),
      btn('−', () => zoomBy(1 / 1.2), 'small'), zoomLabel, btn('+', () => zoomBy(1.2), 'small'), btn('Fit', () => { S.zoom = 0; update(); }, 'small')),
    stage);
  let lastFit = 1;

  /** @param {string} id */
  function pick(id) {
    S.picked = id;
    S.dock.open = true; S.dock.tab = 'stats';
    remember();
    act.render();
    act.loadChat(id);
  }

  function update() {
    const L = layout();
    lastFit = Math.min(1, (stage.clientWidth - 72) / L.width, (stage.clientHeight - 72) / L.height) || 1;
    const z = S.zoom || lastFit;
    zoomLabel.textContent = `${Math.round(z * 100)}%`;
    Object.assign(canvas.style, { width: `${L.width * z}px`, height: `${L.height * z}px` });
    Object.assign(inner.style, { width: `${L.width}px`, height: `${L.height}px`, transform: `scale(${z})` });
    const lines = svg('svg', { width: L.width, height: L.height, class: 'edges' });
    for (const d of L.edges) lines.append(svg('path', { d }));
    const nodes = [...L.boxes].map(([id, b]) => {
      const pos = { left: `${b.x}px`, top: `${b.y}px`, width: `${W}px`, height: `${H}px` };
      if (id === 'you') return h('div', { class: 'node you', style: pos }, h('div', { class: 'node-top' }, h('strong', null, 'You')), h('div', { class: 'node-sub' }, 'The owner. Everyone answers to you in the end.'));
      const e = L.all.find((x) => x.id === id);
      const st = stateOf(e);
      return h('button', {
        class: `node s-${st.key} ${S.picked === id ? 'picked' : ''}`, type: 'button', style: pos,
        onclick: () => pick(id), ondblclick: () => act.openChat(id), title: 'Click for its numbers. Double-click to open the chat.',
      },
        h('div', { class: 'node-top' }, h('span', { class: `dot s-${st.key}` }), h('strong', null, e.name), e.waiting > 0 && h('span', { class: 'badge' }, `${e.waiting} to answer`)),
        h('div', { class: 'node-sub' }, `${e.project} · ${e.title}`),
        h('div', { class: 'node-row' }, h('span', { class: 'chip', title: `${vendorName(e.vendor)} ${modelName(e.model)}` }, `${modelName(e.model)}${e.effort ? ` · ${effortName(e.effort).toLowerCase()}` : ''}`), h('span', { class: `node-state c-${st.key}` }, st.label)));
    });
    fill(inner, lines, nodes);
  }

  new ResizeObserver(() => { if (el.isConnected && !S.zoom) update(); }).observe(stage);
  return { el, update, tick: () => {}, focus: () => {} };
}
