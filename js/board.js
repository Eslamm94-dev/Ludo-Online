// SVG board and tokens. Knows nothing about networking or turn rules beyond positions.
import { STARTS, SAFE, HOME } from './rules.js';

export const COLORS = [
  { name: 'Red', main: '#ff4d6d', dark: '#c9184a', light: '#ffccd5' },
  { name: 'Green', main: '#2ec27e', dark: '#12804f', light: '#c9f2dd' },
  { name: 'Yellow', main: '#ffc233', dark: '#d18b00', light: '#ffeebc' },
  { name: 'Blue', main: '#3a86ff', dark: '#1857c4', light: '#d0e2ff' },
];
// 52 shared squares as [column, row], clockwise, starting at red's entry square.
const TRACK = [
  [1,6],[2,6],[3,6],[4,6],[5,6],[6,5],[6,4],[6,3],[6,2],[6,1],[6,0],[7,0],[8,0],
  [8,1],[8,2],[8,3],[8,4],[8,5],[9,6],[10,6],[11,6],[12,6],[13,6],[14,6],[14,7],[14,8],
  [13,8],[12,8],[11,8],[10,8],[9,8],[8,9],[8,10],[8,11],[8,12],[8,13],[8,14],[7,14],[6,14],
  [6,13],[6,12],[6,11],[6,10],[6,9],[5,8],[4,8],[3,8],[2,8],[1,8],[0,8],[0,7],[0,6]];
const LANES = [[1,2,3,4,5].map(x => [x,7]), [1,2,3,4,5].map(y => [7,y]), [13,12,11,10,9].map(x => [x,7]), [13,12,11,10,9].map(y => [7,y])];
const YARDS = [[0,0],[9,0],[9,9],[0,9]];
const DONE = [[6.45,7.5],[7.5,6.45],[8.55,7.5],[7.5,8.55]];
const NS = 'http://www.w3.org/2000/svg';
const el = (tag, attrs = {}, parent) => {
  const n = document.createElementNS(NS, tag);
  for (const k in attrs) n.setAttribute(k, attrs[k]);
  parent?.append(n);
  return n;
};
const wait = ms => new Promise(r => setTimeout(r, ms));

export function spot(seat, progress, token) {
  if (progress < 0) { const [x, y] = YARDS[seat]; return [x + 2 + (token % 2) * 2, y + 2 + Math.floor(token / 2) * 2]; }
  if (progress >= HOME) { const [x, y] = DONE[seat]; const d = (token - 1.5) * 0.3; return seat % 2 ? [x + d, y] : [x, y + d]; }
  if (progress > 50) { const [x, y] = LANES[seat][progress - 51]; return [x + .5, y + .5]; }
  const [x, y] = TRACK[(STARTS[seat] + progress) % 52];
  return [x + .5, y + .5];
}

function star(cx, cy, r) {
  return Array.from({ length: 10 }, (_, i) => {
    const a = -Math.PI / 2 + i * Math.PI / 5, k = i % 2 ? r * .45 : r;
    return `${cx + Math.cos(a) * k},${cy + Math.sin(a) * k}`;
  }).join(' ');
}

export class Board {
  constructor(host, onPick) {
    this.svg = el('svg', { viewBox: '-0.2 -0.2 15.4 15.4', class: 'board', role: 'img', 'aria-label': 'Ludo board' });
    host.replaceChildren(this.svg);
    this.draw();
    this.hints = el('g', {}, this.svg);
    this.layer = el('g', {}, this.svg);
    this.tokens = [];
    for (let s = 0; s < 4; s++) {
      this.tokens[s] = [0,1,2,3].map(i => this.makeToken(s, i));
    }
    this.pos = Array.from({ length: 4 }, () => [-1,-1,-1,-1]);
    this.valid = []; this.turn = 0;
    // Forgiving taps: choose the closest movable token to the finger.
    this.svg.addEventListener('pointerdown', e => {
      if (!this.valid.length) return;
      const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(this.svg.getScreenCTM().inverse());
      let best = null, dist = 1.3;
      for (const i of this.valid) {
        const t = this.tokens[this.turn][i];
        const d = Math.hypot(p.x - t.x, p.y - t.y);
        if (d < dist) { best = i; dist = d; }
      }
      if (best !== null) onPick(best);
    });
  }

  draw() {
    const s = this.svg;
    el('rect', { x: -.2, y: -.2, width: 15.4, height: 15.4, rx: .7, fill: '#fff' }, s);
    COLORS.forEach((c, seat) => {
      const [x, y] = YARDS[seat];
      const g = el('g', { class: 'yard', 'data-seat': seat }, s);
      el('rect', { x: x + .1, y: y + .1, width: 5.8, height: 5.8, rx: .9, fill: c.main }, g);
      el('rect', { x: x + .85, y: y + .85, width: 4.3, height: 4.3, rx: .8, fill: '#fff' }, g);
      for (let i = 0; i < 4; i++) {
        const [cx, cy] = spot(seat, -1, i);
        el('circle', { cx, cy, r: .66, fill: c.light, stroke: c.main, 'stroke-width': .1 }, g);
      }
    });
    const cell = (x, y, fill) => el('rect', { x: x + .04, y: y + .04, width: .92, height: .92, rx: .18, fill, stroke: '#d9d6ea', 'stroke-width': .04 }, s);
    TRACK.forEach(([x, y], i) => {
      const owner = STARTS.indexOf(i);
      cell(x, y, owner >= 0 ? COLORS[owner].main : '#f7f6fd');
      if (SAFE.includes(i)) el('polygon', { points: star(x + .5, y + .5, .36), fill: owner >= 0 ? '#fff' : '#b9b3d9' }, s);
    });
    LANES.forEach((lane, seat) => lane.forEach(([x, y]) => cell(x, y, COLORS[seat].main)));
    const tri = ['6,6 6,9 7.5,7.5', '6,6 9,6 7.5,7.5', '9,6 9,9 7.5,7.5', '6,9 9,9 7.5,7.5'];
    tri.forEach((points, seat) => el('polygon', { points, fill: COLORS[seat].main, stroke: '#fff', 'stroke-width': .08, 'stroke-linejoin': 'round' }, s));
    el('polygon', { points: star(7.5, 7.5, .5), fill: '#fff' }, s);
  }

  makeToken(seat, i) {
    const c = COLORS[seat];
    const g = el('g', { class: 'token', 'data-seat': seat, 'data-token': i }, this.layer);
    const body = el('g', { class: 'body' }, g);
    el('ellipse', { cx: 0, cy: .26, rx: .38, ry: .16, fill: '#0004' }, body);
    el('circle', { class: 'ring', r: .5, fill: 'none', stroke: c.dark, 'stroke-width': .1 }, body);
    el('circle', { r: .36, fill: c.main, stroke: '#fff', 'stroke-width': .1 }, body);
    el('circle', { r: .18, fill: c.dark }, body);
    el('circle', { cx: -.1, cy: -.13, r: .08, fill: '#fff', opacity: .8 }, body);
    const t = { g, x: 0, y: 0, k: 1 };
    const [x, y] = spot(seat, -1, i);
    this.place(t, x, y, 1);
    return t;
  }
  place(t, x, y, k = t.k) {
    t.x = x; t.y = y; t.k = k;
    t.g.setAttribute('transform', `translate(${x} ${y}) scale(${k})`);
  }

  // Tokens sharing a square shrink and fan out.
  layout(tokens, seats) {
    this.pos = tokens.map(a => [...a]);
    const groups = new Map();
    for (let s = 0; s < 4; s++) for (let i = 0; i < 4; i++) {
      this.tokens[s][i].g.style.display = seats.includes(s) ? '' : 'none';
      if (!seats.includes(s)) continue;
      const p = tokens[s][i];
      const key = p >= 0 && p < HOME ? spot(s, p, i).join() : `u${s}-${i}`;
      (groups.get(key) || groups.set(key, []).get(key)).push([s, i]);
    }
    for (const list of groups.values()) list.forEach(([s, i], n) => {
      let [x, y] = spot(s, tokens[s][i], i), k = tokens[s][i] >= HOME ? .7 : 1;
      if (list.length > 1) {
        const a = 2 * Math.PI * n / list.length;
        x += Math.cos(a) * .22; y += Math.sin(a) * .22; k = .68;
      }
      this.place(this.tokens[s][i], x, y, k);
    });
  }

  highlight(turn, valid, die) {
    this.turn = turn; this.valid = valid;
    this.hints.replaceChildren();
    this.tokens.forEach((row, s) => row.forEach((t, i) => {
      const on = s === turn && valid.includes(i);
      t.g.classList.toggle('movable', on);
      if (on) this.layer.append(t.g); // draw movable tokens on top
    }));
    for (const i of valid) {
      const p = this.pos[turn][i], to = p < 0 ? 0 : p + die;
      const [x, y] = spot(turn, to, i);
      el('circle', { class: 'target', cx: x, cy: y, r: .4, fill: COLORS[turn].main, 'fill-opacity': .25, stroke: COLORS[turn].dark, 'stroke-width': .08, 'stroke-dasharray': '.2 .12' }, this.hints);
    }
    this.svg.querySelectorAll('.yard').forEach(y => y.classList.toggle('current', +y.dataset.seat === turn));
  }

  tween(t, x, y, ms, lift) {
    const x0 = t.x, y0 = t.y, t0 = performance.now();
    return new Promise(done => {
      let finished = false;
      const end = () => { if (finished) return; finished = true; this.place(t, x, y, 1); done(); };
      const frame = now => {
        if (finished) return;
        const k = Math.min(1, (now - t0) / ms);
        this.place(t, x0 + (x - x0) * k, y0 + (y - y0) * k - Math.sin(Math.PI * k) * lift, 1 + Math.sin(Math.PI * k) * .3);
        k < 1 ? requestAnimationFrame(frame) : end();
      };
      requestAnimationFrame(frame);
      setTimeout(end, ms + 120); // background tabs throttle animation frames
    });
  }

  async animateMove(ev, sound) {
    const t = this.tokens[ev.seat][ev.token];
    this.layer.append(t.g);
    if (ev.from < 0) {
      sound('enter');
      await this.tween(t, ...spot(ev.seat, 0, ev.token), 380, 1.2);
    } else {
      for (let p = ev.from + 1; p <= ev.to; p++) {
        sound('step');
        await this.tween(t, ...spot(ev.seat, p, ev.token), 150, .45);
      }
    }
    this.pos[ev.seat][ev.token] = ev.to;
    if (ev.captures.length) {
      sound('capture');
      this.burst(...spot(ev.seat, ev.to, ev.token), COLORS[ev.captures[0].seat].main);
      await Promise.all(ev.captures.map(c => this.tween(this.tokens[c.seat][c.token], ...spot(c.seat, -1, c.token), 620, 2.6)));
    }
    if (ev.home) { sound('home'); this.burst(...spot(ev.seat, HOME, ev.token), COLORS[ev.seat].main); await wait(250); }
  }

  burst(x, y, color) {
    const g = el('g', { class: 'burst' }, this.svg);
    for (let i = 0; i < 12; i++) {
      const a = i / 12 * 2 * Math.PI;
      const c = el('circle', { cx: x, cy: y, r: .16, fill: i % 2 ? color : '#ffd60a' }, g);
      c.animate([{ transform: 'translate(0,0)', opacity: 1 }, { transform: `translate(${Math.cos(a) * 1.8}px,${Math.sin(a) * 1.8}px)`, opacity: 0 }], { duration: 650, easing: 'ease-out', fill: 'forwards' });
    }
    setTimeout(() => g.remove(), 700);
  }
}
