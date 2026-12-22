// Pure Ludo rules: no DOM, no network. Used for local play and for highlighting.
// Online games are decided by supabase/schema.sql, which mirrors this file.
export const STARTS = [0, 13, 26, 39];
export const SAFE = [0, 8, 13, 21, 26, 34, 39, 47];
export const HOME = 56;

export function newState(seats) {
  return { seats: [...seats], tokens: Array.from({ length: 4 }, () => [-1, -1, -1, -1]),
    turn: seats[0], phase: 'roll', die: null, sixes: 0, valid: [], rankings: [], left: [], seq: 0, events: [] };
}
const clone = s => structuredClone(s);
function push(s, ev) {
  s.seq += 1;
  s.events.push({ ...ev, seq: s.seq });
  while (s.events.length > 12) s.events.shift();
}
export const validMoves = (s, seat, die) =>
  s.tokens[seat].flatMap((p, i) => ((p === -1 && die === 6) || (p >= 0 && p < HOME && p + die <= HOME)) ? [i] : []);
export const active = s => [...s.seats].sort((a, b) => a - b).filter(x => !s.rankings.includes(x) && !s.left.includes(x));

function passTurn(s) {
  const act = active(s);
  for (let k = 1; k <= 4; k++) {
    const n = (s.turn + k) % 4;
    if (act.includes(n)) { Object.assign(s, { turn: n, phase: 'roll', die: null, sixes: 0, valid: [] }); break; }
  }
}
const again = s => Object.assign(s, { phase: 'roll', die: null, valid: [] });
function checkOver(s) {
  const act = active(s);
  if (s.phase === 'over' || act.length > 1) return;
  if (act.length === 1) s.rankings.push(act[0]);
  for (const x of [...s.left].reverse()) if (!s.rankings.includes(x)) s.rankings.push(x);
  Object.assign(s, { phase: 'over', die: null, valid: [] });
  push(s, { type: 'over' });
}

export function roll(state, die) {
  const s = clone(state), seat = s.turn;
  s.sixes = die === 6 ? s.sixes + 1 : 0;
  push(s, { type: 'roll', seat, die });
  if (s.sixes >= 3) { push(s, { type: 'forfeit', seat }); passTurn(s); return s; }
  const v = validMoves(s, seat, die);
  if (!v.length) {
    push(s, { type: 'pass', seat, die });
    if (die === 6) again(s); else passTurn(s);
    return s;
  }
  return Object.assign(s, { phase: 'move', die, valid: v });
}

export function move(state, token) {
  if (state.phase !== 'move' || !state.valid.includes(token)) throw new Error('That token cannot move');
  const s = clone(state), seat = s.turn, die = s.die;
  const from = s.tokens[seat][token], to = from === -1 ? 0 : from + die;
  s.tokens[seat][token] = to;
  const captures = [];
  if (to <= 50) {
    const sq = (STARTS[seat] + to) % 52;
    if (!SAFE.includes(sq)) {
      for (const o of active(s)) {
        if (o === seat) continue;
        s.tokens[o].forEach((p, i) => {
          if (p >= 0 && p <= 50 && (STARTS[o] + p) % 52 === sq) { s.tokens[o][i] = -1; captures.push({ seat: o, token: i, from: p }); }
        });
      }
    }
  }
  push(s, { type: 'move', seat, token, die, from, to, captures, home: to === HOME });
  if (s.tokens[seat].every(p => p === HOME)) {
    s.rankings.push(seat);
    push(s, { type: 'finish', seat, place: s.rankings.length });
    checkOver(s);
    if (s.phase !== 'over') passTurn(s);
    return s;
  }
  if (die === 6) again(s); else passTurn(s);
  return s;
}

export function leave(state, seat) {
  const s = clone(state);
  if (s.phase === 'over' || s.left.includes(seat) || s.rankings.includes(seat)) return s;
  s.left.push(seat);
  s.tokens[seat] = [-1, -1, -1, -1];
  push(s, { type: 'left', seat });
  checkOver(s);
  if (s.phase !== 'over' && s.turn === seat) passTurn(s);
  return s;
}

export function autoChoose(s) {
  let best = null, bestScore = -1;
  for (const i of s.valid) {
    const p = s.tokens[s.turn][i];
    const ev = move(s, i).events.filter(e => e.type === 'move').at(-1);
    const score = ev.captures.length ? 1000 : ev.home ? 900 : p === -1 ? 800 : p;
    if (score > bestScore) { best = i; bestScore = score; }
  }
  return best;
}
export function rollDie() {
  const b = new Uint8Array(1);
  do crypto.getRandomValues(b); while (b[0] >= 252);
  return b[0] % 6 + 1;
}
