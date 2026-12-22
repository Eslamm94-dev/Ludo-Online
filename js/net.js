// Sessions: the UI talks only to these. Both emit the same "snapshot" shape.
import { SUPABASE_URL, SUPABASE_KEY } from './config.js';
import * as R from './rules.js';
import { PeerSession } from './peer.js';

export const isConfigured = () => !!(SUPABASE_URL && SUPABASE_KEY);
// ?player=2 gives a tab its own identity, handy for testing several players on one computer.
const slot = new URLSearchParams(location.search).get('player') || '';
let client = null;

async function getClient() {
  if (!isConfigured()) throw new Error('Online play is not set up yet. Add your Supabase keys to js/config.js (see README). Local play works now.');
  if (!client) {
    if (!window.supabase) await new Promise((ok, fail) => {
      const s = document.createElement('script');
      s.src = 'vendor/supabase.js'; s.onload = ok;
      s.onerror = () => { s.remove(); fail(new Error('Could not load the network library. Check your connection.')); };
      document.head.append(s);
    });
    client = window.supabase.createClient(SUPABASE_URL, SUPABASE_KEY, { auth: { storageKey: 'ludo-auth' + slot } });
  }
  const { data } = await client.auth.getSession();
  if (!data.session) {
    const { error } = await client.auth.signInAnonymously();
    if (error) throw new Error('Sign-in failed: ' + error.message + ' (are anonymous sign-ins enabled?)');
  }
  return client;
}

async function rpc(name, args) {
  const c = await getClient();
  const { data, error } = await c.rpc(name, args);
  if (error) throw new Error(/fetch|network/i.test(error.message) ? 'No connection to the server' : error.message);
  return data;
}

export class OnlineSession {
  static async create(profile, max) { return new OnlineSession(await rpc('create_room', { p_nickname: profile.name, p_avatar: profile.avatar, p_max: max, p_public: false })); }
  static async join(profile, code) { return new OnlineSession(await rpc('join_room', { p_code: code, p_nickname: profile.name, p_avatar: profile.avatar })); }
  static async quick(profile, size) { return new OnlineSession(await rpc('quick_match', { p_nickname: profile.name, p_avatar: profile.avatar, p_size: size })); }
  static async resume() { const id = await rpc('my_room', {}); return id ? new OnlineSession(id) : null; }

  online = true;
  constructor(roomId) {
    this.roomId = roomId;
    this.lastMsg = 0; this.lastReaction = 0;
    this.closed = false; this.busy = null; this.again = false;
  }

  start(onSnapshot, onStatus) {
    this.onSnapshot = onSnapshot; this.onStatus = onStatus;
    this.subscribe();
    this.timer = setInterval(() => this.refresh(), 2500); // heartbeat and safety net
    this.wake = () => { if (document.visibilityState === 'visible') this.refresh(); };
    document.addEventListener('visibilitychange', this.wake);
    addEventListener('online', this.wake);
    return this.refresh();
  }

  subscribe() {
    this.channel = client.channel('room-' + this.roomId)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'rooms', filter: 'id=eq.' + this.roomId }, () => this.refresh())
      .subscribe(status => { if (status === 'SUBSCRIBED') this.refresh(); });
  }

  // Coalesces overlapping calls: at most one request in flight, plus one queued.
  refresh() {
    if (this.closed) return Promise.resolve();
    if (this.busy) { this.again = true; return this.busy; }
    this.busy = (async () => {
      do {
        this.again = false;
        try {
          const snap = await rpc('sync_room', { p_room: this.roomId, p_after_msg: this.lastMsg, p_after_reaction: this.lastReaction });
          if (this.closed) return;
          if (snap.messages.length) this.lastMsg = snap.messages.at(-1).id;
          if (snap.reactions.length) this.lastReaction = snap.reactions.at(-1).id;
          this.onStatus('online');
          this.onSnapshot(snap);
        } catch (e) {
          if (this.closed) return;
          if (/not in this room/i.test(e.message)) { this.onStatus('gone'); this.close(); return; }
          this.onStatus('offline');
        }
      } while (this.again && !this.closed);
    })().finally(() => { this.busy = null; });
    return this.busy;
  }

  async act(name, args = {}) {
    try { await rpc(name, { p_room: this.roomId, ...args }); }
    catch (e) { if (e.message !== 'STALE') throw e; }
    finally { this.refresh(); }
  }
  ready(v) { return this.act('set_ready', { p_ready: v }); }
  seat(n) { return this.act('set_seat', { p_seat: n }); }
  startGame() { return this.act('start_game'); }
  roll(seq) { return this.act('roll_dice', { p_seq: seq }); }
  move(token, seq) { return this.act('move_token', { p_token: token, p_seq: seq }); }
  chat(body) { return this.act('send_chat', { p_body: body }); }
  react(emoji) { return this.act('send_reaction', { p_emoji: emoji }); }
  rematch() { return this.act('rematch'); }
  async leave() { try { await rpc('leave_room', { p_room: this.roomId }); } finally { this.close(); } }
  close() {
    this.closed = true;
    clearInterval(this.timer);
    document.removeEventListener('visibilitychange', this.wake);
    removeEventListener('online', this.wake);
    if (this.channel) client.removeChannel(this.channel);
  }
}

// Supabase when js/config.js has keys; otherwise direct browser-to-browser play.
export const Online = isConfigured() ? OnlineSession : PeerSession;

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
