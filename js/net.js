// Sessions: the UI talks only to these. Both emit the same "snapshot" shape.
import { SUPABASE_URL, SUPABASE_KEY } from './config.js';
import * as R from './rules.js';

export const isConfigured = () => !!(SUPABASE_URL && SUPABASE_KEY);
// ?player=2 gives a tab its own identity, handy for testing several players on one computer.
const slot = new URLSearchParams(location.search).get('player') || '';
const LAST_ROOM_KEY = 'ludo-last-room' + slot;
let client = null;

function withTimeout(promise, ms = 8000) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error('Request timed out')), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

export function getSavedRoom() {
  try { return JSON.parse(localStorage.getItem(LAST_ROOM_KEY) || 'null'); } catch { return null; }
}
export function saveLastRoom(id, code) {
  try { localStorage.setItem(LAST_ROOM_KEY, JSON.stringify({ id, code, at: Date.now() })); } catch {}
}
export function clearSavedRoom() {
  try { localStorage.removeItem(LAST_ROOM_KEY); } catch {}
}

async function getClient() {
  if (!isConfigured()) throw new Error('Online play is not set up yet. Add your Supabase keys to js/config.js (see README). Local play works now.');
  if (!client) {
    if (!window.supabase) await new Promise((ok, fail) => {
      const s = document.createElement('script');
      s.src = 'vendor/supabase.js'; s.onload = ok;
      s.onerror = () => { s.remove(); fail(new Error('Could not load the network library. Check your connection.')); };
      document.head.append(s);
    });
    client = window.supabase.createClient(SUPABASE_URL, SUPABASE_KEY, {
      auth: { storageKey: 'ludo-auth' + slot, autoRefreshToken: true, persistSession: true },
      realtime: { params: { eventsPerSecond: 10 } }
    });
  }
  const { data } = await withTimeout(client.auth.getSession(), 7000);
  if (!data.session) {
    const { error } = await withTimeout(client.auth.signInAnonymously(), 8000);
    if (error) throw new Error('Sign-in failed: ' + error.message + ' (are anonymous sign-ins enabled?)');
  }
  return client;
}

async function rpc(name, args) {
  const c = await getClient();
  const { data, error } = await withTimeout(c.rpc(name, args), 8000);
  if (error) throw new Error(/fetch|network|timed out/i.test(error.message) ? 'No connection to the server' : error.message);
  return data;
}

export class OnlineSession {
  static async create(profile, max) {
    const id = await rpc('create_room', { p_nickname: profile.name, p_avatar: profile.avatar, p_max: max, p_public: false });
    saveLastRoom(id, '');
    return new OnlineSession(id);
  }
  static async join(profile, code) {
    const id = await rpc('join_room', { p_code: code, p_nickname: profile.name, p_avatar: profile.avatar });
    saveLastRoom(id, code.trim().toUpperCase());
    return new OnlineSession(id);
  }
  static async resume() {
    const id = await rpc('my_room', {});
    if (id) { saveLastRoom(id, getSavedRoom()?.code || ''); return new OnlineSession(id); }
    return null;
  }

  online = true;
  constructor(roomId) {
    this.roomId = roomId;
    this.lastMsg = 0; this.lastReaction = 0;
    this.closed = false; this.busy = null; this.busyAt = 0; this.again = false;
    this.channel = null; this.retryTimer = null; this.retryMs = 1500;
    this.failCount = 0;
  }

  start(onSnapshot, onStatus) {
    this.onSnapshot = onSnapshot; this.onStatus = onStatus;
    this.subscribe();
    this.timer = setInterval(() => this.refresh(), 2500); // heartbeat and safety net
    this.wake = () => {
      if (document.visibilityState === 'visible') this.reconnect();
    };
    this.onOnline = () => this.reconnect();
    document.addEventListener('visibilitychange', this.wake);
    addEventListener('pageshow', this.onOnline);
    addEventListener('focus', this.onOnline);
    addEventListener('online', this.onOnline);
    return this.refresh();
  }

  teardownChannel() {
    clearTimeout(this.retryTimer);
    this.retryTimer = null;
    if (this.channel && client) {
      try { client.removeChannel(this.channel); } catch {}
    }
    this.channel = null;
  }

  subscribe() {
    if (this.closed || !client) return;
    this.teardownChannel();
    const topic = 'room-' + this.roomId + '-' + Date.now();
    this.channel = client.channel(topic)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'rooms', filter: 'id=eq.' + this.roomId }, () => this.refresh())
      .subscribe(status => {
        if (this.closed) return;
        if (status === 'SUBSCRIBED') {
          this.retryMs = 1500;
          this.refresh();
        } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
          this.scheduleResubscribe();
        }
      });
  }

  scheduleResubscribe() {
    if (this.closed || this.retryTimer) return;
    const delay = this.retryMs;
    this.retryMs = Math.min(8000, this.retryMs * 1.5);
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      if (!this.closed && document.visibilityState === 'visible') {
        this.subscribe();
        this.refresh();
      }
    }, delay);
  }

  // Called when returning from WhatsApp / background / network flap.
  reconnect() {
    if (this.closed) return;
    // Reset stale hung request watchdog so refresh runs immediately.
    if (this.busy && Date.now() - this.busyAt > 5000) {
      this.busy = null;
    }
    if (client?.realtime?.connect) {
      try { client.realtime.connect(); } catch {}
    }
    this.subscribe();
    this.refresh();
  }

  // Coalesces overlapping calls: at most one request in flight, plus one queued.
  refresh() {
    if (this.closed) return Promise.resolve();
    if (this.busy && Date.now() - this.busyAt < 9500) {
      this.again = true;
      return this.busy;
    }
    this.busyAt = Date.now();
    this.busy = (async () => {
      do {
        this.again = false;
        this.busyAt = Date.now();
        try {
          const snap = await rpc('sync_room', { p_room: this.roomId, p_after_msg: this.lastMsg, p_after_reaction: this.lastReaction });
          if (this.closed) return;
          this.failCount = 0;
          if (snap.room?.code) saveLastRoom(this.roomId, snap.room.code);
          if (snap.messages.length) this.lastMsg = snap.messages.at(-1).id;
          if (snap.reactions.length) this.lastReaction = snap.reactions.at(-1).id;
          this.onStatus('online');
          this.onSnapshot(snap);
        } catch (e) {
          if (this.closed) return;
          if (/not in this room/i.test(e.message)) {
            clearSavedRoom();
            this.onStatus('gone');
            this.close();
            return;
          }
          this.failCount += 1;
          this.onStatus('offline');
          if (this.failCount >= 2) this.scheduleResubscribe();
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
  async leave() {
    clearSavedRoom();
    try { await rpc('leave_room', { p_room: this.roomId }); } finally { this.close(); }
  }
  close() {
    this.closed = true;
    clearInterval(this.timer);
    this.teardownChannel();
    document.removeEventListener('visibilitychange', this.wake);
    removeEventListener('pageshow', this.onOnline);
    removeEventListener('focus', this.onOnline);
    removeEventListener('online', this.onOnline);
  }
}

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
