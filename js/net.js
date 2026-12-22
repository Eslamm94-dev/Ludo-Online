// Sessions: the UI talks only to these. Both emit the same "snapshot" shape.
// Online play (peer.js) connects the browsers directly; the room creator's browser is the referee.
import * as R from './rules.js';
export { PeerSession as Online, savedRoom } from './peer.js';

// Pass-and-play on one device; same interface, rules from rules.js.
export class LocalSession {
  online = false;
  constructor(players) { // [{seat,nickname,avatar}]
    this.players = players.map(p => ({ ...p, userId: 'local' + p.seat, online: true, ready: true, left: false }));
    this.game = 0; this.id = 0;
    this.newGame();
  }
  newGame() {
    this.game += 1;
    this.state = R.newState(this.players.map(p => p.seat).sort((a, b) => a - b));
  }
  start(onSnapshot) { this.onSnapshot = onSnapshot; this.emit(); }
  emit(extra = {}) {
    const turn = this.players.find(p => p.seat === this.state.turn);
    this.onSnapshot?.({
      me: turn.userId,
      room: { id: 'local', code: 'LOCAL', status: this.state.phase === 'over' ? 'finished' : 'playing', host: turn.userId,
        game: this.game, state: structuredClone(this.state) },
      players: this.players, messages: [], reactions: [], ...extra,
    });
  }
  async roll() { if (this.state.phase === 'roll') { this.state = R.roll(this.state, R.rollDie()); this.emit(); } }
  async move(token) { if (this.state.phase === 'move') { this.state = R.move(this.state, token); this.emit(); } }
  async chat(body) {
    const p = this.players.find(x => x.seat === this.state.turn);
    this.emit({ messages: [{ id: ++this.id, seat: p.seat, userId: p.userId, nickname: p.nickname, avatar: p.avatar, body: body.slice(0, 200), at: Date.now() }] });
  }
  async react(emoji) {
    const p = this.players.find(x => x.seat === this.state.turn);
    this.emit({ reactions: [{ id: ++this.id, seat: p.seat, nickname: p.nickname, emoji }] });
  }
  async rematch() { this.newGame(); this.emit(); }
  async leave() { this.close(); }
  close() { this.onSnapshot = null; }
}
