// Online play with no account or server setup: browsers connect directly (PeerJS / WebRTC).
// The room creator's browser is the referee: it rolls the dice, checks every move and
// sends everyone the result. PeerJS's free public server only introduces the browsers.
import * as R from './rules.js';

const PREFIX = 'ludoparty-em94-';
const EMOJIS = ['😂','🤣','😎','😭','❤️','🔥','💀','👀','🎉','😡','🤯','👏'];
const slot = new URLSearchParams(location.search).get('player') || '';
const KEY = 'ludo-peer' + slot, ID_KEY = 'ludo-peer-id' + slot;
const load = () => { try { return JSON.parse(localStorage.getItem(KEY)); } catch { return null; } };
const save = v => { try { v ? localStorage.setItem(KEY, JSON.stringify(v)) : localStorage.removeItem(KEY); } catch {} };
function myId() {
  let id; try { id = localStorage.getItem(ID_KEY); } catch {}
  if (!id) { id = crypto.getRandomValues(new Uint32Array(4)).join('-'); try { localStorage.setItem(ID_KEY, id); } catch {} }
  return id;
}
const wait = ms => new Promise(r => setTimeout(r, ms));
const clean = (s, n, d) => String(s ?? '').replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, n) || d;

let lib;
function loadLib() {
  return lib ||= window.Peer ? Promise.resolve() : new Promise((ok, fail) => {
    const s = document.createElement('script');
    s.src = 'vendor/peerjs.min.js'; s.onload = ok;
    s.onerror = () => { s.remove(); lib = null; fail(new Error('Could not load the network library. Check your connection.')); };
    document.head.append(s);
  });
}
// Opens a PeerJS identity; rejects with err.type such as 'unavailable-id'.
async function openPeer(id) {
  await loadLib();
  return new Promise((ok, fail) => {
    const opts = window.LUDO_PEER_OPTS || {};
    const peer = id ? new window.Peer(id, opts) : new window.Peer(opts);
    const timer = setTimeout(() => { peer.destroy(); fail(new Error('No connection to the matchmaking server')); }, 12000);
    peer.once('open', () => { clearTimeout(timer); ok(peer); });
    peer.once('error', e => {
      clearTimeout(timer); peer.destroy();
      fail(Object.assign(new Error('No connection to the matchmaking server'), { type: e.type }));
    });
  });
}

/* ---------------------------------------------------------------- referee (host only) */
export class Room {
  constructor(data) { Object.assign(this, data); }
  static create(code, max, isPublic, host) {
    return new Room({ code, max, isPublic, host, status: 'lobby', game: 0, state: null, turnAt: Date.now(), players: [], messages: [], reactions: [], nextId: 0 });
  }
  get(uid) { return this.players.find(p => p.userId === uid && !p.left); }
  join(uid, nickname, avatar) {
    const old = this.get(uid);
    if (old) { old.seen = Date.now(); return; }
    if (this.status !== 'lobby') throw new Error('That game has already started');
    this.players = this.players.filter(p => p.userId !== uid && !p.left);
    if (this.players.length >= this.max) throw new Error('That room is full');
    const seat = [0, 2, 1, 3].find(s => !this.players.some(p => p.seat === s));
    this.players.push({ userId: uid, seat, nickname: clean(nickname, 16, 'Player'), avatar: clean(avatar, 8, '🦊'), ready: false, rematch: false, left: false, seen: Date.now() });
    if (this.isPublic && this.players.length === this.max) this.begin();
  }
  begin() {
    this.players = this.players.filter(p => !p.left);
    this.players.forEach(p => { p.ready = false; p.rematch = false; });
    this.status = 'playing'; this.game += 1;
    this.apply(R.newState(this.players.map(p => p.seat).sort((a, b) => a - b)));
  }
  apply(state) {
    this.state = state; this.turnAt = Date.now();
    if (state.phase === 'over') this.status = 'finished';
  }
  online(p, now = Date.now()) { return p.userId === this.host || now - p.seen < 12000; }

  act(uid, name, args = {}) {
    const me = this.get(uid);
    if (!me) throw new Error('You are not in this room');
    const now = Date.now();
    if (name === 'ready') me.ready = !!args.value;
    else if (name === 'seat') {
      if (this.status !== 'lobby' || ![0,1,2,3].includes(args.seat) || this.players.some(p => p.seat === args.seat)) throw new Error('That color is taken');
      me.seat = args.seat;
    } else if (name === 'start') {
      if (this.status !== 'lobby') return;
      if (uid !== this.host) throw new Error('Only the host can start');
      if (this.players.length < 2) throw new Error('You need at least 2 players');
      if (this.players.some(p => p.userId !== this.host && !p.ready)) throw new Error('Everyone needs to be ready');
      this.begin();
    } else if (name === 'roll' || name === 'move') {
      if (this.status !== 'playing') throw new Error('The game is not running');
      if (args.seq !== this.state.seq) return; // double tap or late message
      if (me.seat !== this.state.turn) throw new Error('It is not your turn');
      if (name === 'roll') {
        if (this.state.phase !== 'roll') throw new Error('You already rolled');
        this.apply(R.roll(this.state, R.rollDie()));
      } else this.apply(R.move(this.state, args.token));
    } else if (name === 'chat') {
      const body = clean(args.body, 200, '');
      if (!body) return;
      const mine = this.messages.filter(m => m.userId === uid && now - m.at < 10000);
      if (mine.length >= 6 || mine.some(m => now - m.at < 600 || (m.body === body && now - m.at < 4000))) throw new Error('Slow down a little');
      this.messages.push({ id: ++this.nextId, userId: uid, seat: me.seat, nickname: me.nickname, avatar: me.avatar, body, at: now });
      this.messages = this.messages.slice(-60);
    } else if (name === 'react') {
      if (!EMOJIS.includes(args.emoji)) throw new Error('Unknown reaction');
      if (now - (me.reactedAt || 0) < 1200) throw new Error('Slow down a little');
      me.reactedAt = now;
      this.reactions.push({ id: ++this.nextId, seat: me.seat, nickname: me.nickname, emoji: args.emoji, at: now });
      this.reactions = this.reactions.slice(-20);
    } else if (name === 'rematch') {
      if (this.status !== 'finished') return;
      me.rematch = true; this.tryRematch();
    } else if (name === 'leave') {
      if (this.status === 'lobby') this.players = this.players.filter(p => p !== me);
      else {
        me.left = true; me.rematch = false;
        if (this.status === 'playing') this.apply(R.leave(this.state, me.seat));
      }
    }
  }
  tryRematch() {
    const here = this.players.filter(p => !p.left && this.online(p));
    if (here.length >= 2 && here.every(p => p.rematch)) { this.players = here; this.begin(); }
  }
  // Called every second: drops lobby ghosts and plays for people who ran out of time.
  tick() {
    const now = Date.now();
    if (this.status === 'lobby') {
      this.players = this.players.filter(p => p.userId === this.host || now - p.seen < 45000);
    } else if (this.status === 'playing') {
      const cur = this.players.find(p => p.seat === this.state.turn);
      const waited = now - this.turnAt;
      if (waited > 30000 || (waited > 8000 && cur && !this.online(cur, now))) {
        this.apply(this.state.phase === 'roll' ? R.roll(this.state, R.rollDie()) : R.move(this.state, R.autoChoose(this.state)));
        return true;
      }
    } else if (this.players.some(p => p.rematch)) this.tryRematch();
    return false;
  }
  snapshot(uid, cursor) {
    const messages = this.messages.filter(m => m.id > cursor.msg);
    const reactions = this.reactions.filter(r => r.id > cursor.reaction && Date.now() - r.at < 8000);
    if (messages.length) cursor.msg = messages.at(-1).id;
    if (reactions.length) cursor.reaction = reactions.at(-1).id;
    return {
      me: uid,
      room: { id: this.code, code: this.code, status: this.status, host: this.host, maxPlayers: this.max, isPublic: this.isPublic,
        game: this.game, state: this.state, turnAge: (Date.now() - this.turnAt) / 1000, turnLimit: 30 },
      players: this.players.map(({ seen, reactedAt, ...p }) => ({ ...p, online: this.online({ ...p, seen }) })),
      messages, reactions,
    };
  }
}

/* ---------------------------------------------------------------- sessions */
class Base {
  online = true;
  closed = false;
  watch() {
    this.wake = () => { if (document.visibilityState === 'visible') this.refresh(); };
    document.addEventListener('visibilitychange', this.wake);
    addEventListener('online', this.wake);
  }
  unwatch() {
    document.removeEventListener('visibilitychange', this.wake);
    removeEventListener('online', this.wake);
  }
  ready(value) { return this.act('ready', { value }); }
  seat(seat) { return this.act('seat', { seat }); }
  startGame() { return this.act('start'); }
  roll(seq) { return this.act('roll', { seq }); }
  move(token, seq) { return this.act('move', { token, seq }); }
  chat(body) { return this.act('chat', { body }); }
  react(emoji) { return this.act('react', { emoji }); }
  rematch() { return this.act('rematch'); }
}

class HostSession extends Base {
  constructor(peer, room) {
    super();
    this.peer = peer; this.room = room; this.uid = room.host;
    this.guests = new Map(); // uid -> {conn, cursor}
    this.cursor = { msg: 0, reaction: 0 };
    this.listen(peer);
  }
  listen(peer) {
    peer.on('connection', conn => {
      conn.on('data', m => this.receive(conn, m));
    });
    peer.on('disconnected', () => { if (!this.closed && !peer.destroyed) { this.onStatus?.('offline'); setTimeout(() => this.refresh(), 1500); } });
  }
  receive(conn, m) {
    if (this.closed || !m || typeof m !== 'object') return;
    if (m.t === 'hello') {
      const uid = String(m.uid);
      if (uid === this.uid) return conn.send({ t: 'reject', error: 'That is your own room. Use ?player=2 to test on one device.' });
      try { this.room.join(uid, m.nickname, m.avatar); }
      catch (e) { conn.send({ t: 'reject', error: e.message }); return; }
      const old = this.guests.get(uid);
      if (old && old.conn !== conn) old.conn.close();
      conn.uid = uid;
      this.guests.set(uid, { conn, cursor: { msg: 0, reaction: 0 } });
      conn.send({ t: 'welcome' });
      return this.publish();
    }
    const guest = this.guests.get(conn.uid);
    if (!guest || guest.conn !== conn) return;
    const p = this.room.get(conn.uid);
    if (p) p.seen = Date.now();
    if (m.t === 'act') {
      let error = null;
      try { this.room.act(conn.uid, m.name, m.args); } catch (e) { error = e.message; }
      this.publish();
      conn.send({ t: 'res', id: m.id, error });
      if (m.name === 'leave') this.guests.delete(conn.uid);
    }
  }
  start(onSnapshot, onStatus) {
    this.onSnapshot = onSnapshot; this.onStatus = onStatus;
    let beat = 0;
    this.timer = setInterval(() => { if (this.room.tick() || ++beat % 2 === 0) this.publish(); }, 1000);
    this.watch();
    this.publish();
  }
  publish() {
    if (this.closed || !this.onSnapshot) return;
    for (const [uid, g] of this.guests) if (g.conn.open) g.conn.send({ t: 'snap', snap: this.room.snapshot(uid, g.cursor) });
    save({ role: 'host', at: Date.now(), room: this.room });
    this.onStatus(this.peer.disconnected ? 'offline' : 'online');
    this.onSnapshot(this.room.snapshot(this.uid, this.cursor));
  }
  refresh() {
    if (this.closed) return;
    if (this.peer.disconnected && !this.peer.destroyed) { try { this.peer.reconnect(); } catch {} }
    this.publish();
  }
  async act(name, args) {
    try { this.room.act(this.uid, name, args); } finally { this.publish(); }
  }
  async leave() {
    for (const g of this.guests.values()) if (g.conn.open) g.conn.send({ t: 'closed' });
    save(null);
    await wait(250); // let the goodbye go out
    this.close(true);
  }
  close(forGood) {
    if (this.closed) return;
    this.closed = true;
    clearInterval(this.timer); this.unwatch();
    this.peer.destroy();
    if (forGood) save(null);
  }
}

class GuestSession extends Base {
  constructor(code, profile) {
    super();
    this.code = code; this.profile = profile; this.uid = myId();
    this.pending = new Map(); this.nextId = 0; this.heard = 0;
  }
  // Resolves once the host has let us in.
  async connect() {
    this.drop();
    const peer = this.peer = await openPeer();
    await new Promise((ok, fail) => {
      const conn = this.conn = peer.connect(PREFIX + this.code, { reliable: true });
      const timer = setTimeout(() => fail(new Error('The host is not answering')), 10000);
      const stop = e => { clearTimeout(timer); fail(e); };
      peer.on('error', e => stop(Object.assign(new Error(e.type === 'peer-unavailable' ? 'No room has that code' : 'Could not reach the host'), { type: e.type })));
      conn.on('open', () => conn.send({ t: 'hello', uid: this.uid, nickname: this.profile.name, avatar: this.profile.avatar }));
      conn.on('data', m => {
        this.heard = Date.now();
        if (m.t === 'welcome') { clearTimeout(timer); save({ role: 'guest', at: Date.now(), code: this.code, profile: this.profile }); ok(); }
        else if (m.t === 'reject') stop(Object.assign(new Error(m.error), { type: 'rejected' }));
        else if (m.t === 'snap') this.deliver(m.snap);
        else if (m.t === 'closed') { save(null); this.onStatus?.('gone'); this.close(); }
        else if (m.t === 'res') { const p = this.pending.get(m.id); this.pending.delete(m.id); m.error ? p?.fail(new Error(m.error)) : p?.ok(); }
      });
      conn.on('close', () => { if (this.conn === conn && !this.closed) { this.heard = 0; this.onStatus?.('offline'); } });
    }).catch(e => { this.drop(); throw e; });
  }
  drop() {
    this.peer?.destroy(); this.peer = this.conn = null;
  }
  deliver(snap) {
    if (this.closed) return;
    // After a reconnect the host resends history; skip what we already showed.
    snap.messages = snap.messages.filter(m => m.id > (this.lastMsg || 0));
    if (snap.messages.length) this.lastMsg = snap.messages.at(-1).id;
    if (!this.onSnapshot) { this.first = snap; return; }
    this.onStatus('online');
    const at = load();
    if (at) save({ ...at, at: Date.now() });
    this.onSnapshot(snap);
  }
  start(onSnapshot, onStatus) {
    this.onSnapshot = onSnapshot; this.onStatus = onStatus;
    if (this.first) { onStatus('online'); onSnapshot(this.first); this.first = null; }
    this.timer = setInterval(() => this.refresh(), 2500);
    this.watch();
  }
  async refresh() {
    if (this.closed || this.connecting) return;
    if (this.conn?.open && Date.now() - this.heard < 9000) { this.conn.send({ t: 'ping' }); return; }
    this.connecting = true;
    this.onStatus?.('offline');
    try { await this.connect(); }
    catch (e) { if (e.type === 'rejected') { save(null); this.onStatus?.('gone'); this.close(); } }
    finally { this.connecting = false; if (this.closed) this.drop(); }
  }
  act(name, args) {
    if (!this.conn?.open) return Promise.reject(new Error('Not connected to the host yet'));
    const id = ++this.nextId;
    return new Promise((ok, fail) => {
      this.pending.set(id, { ok, fail });
      this.conn.send({ t: 'act', id, name, args });
      setTimeout(() => { if (this.pending.delete(id)) fail(new Error('The host did not answer')); }, 8000);
    });
  }
  async leave() {
    if (this.conn?.open) { this.conn.send({ t: 'act', id: 0, name: 'leave' }); await wait(250); }
    save(null);
    this.close();
  }
  close() {
    if (this.closed) return;
    this.closed = true;
    clearInterval(this.timer); this.unwatch(); this.drop();
  }
}

async function host(code, profile, max, isPublic) {
  const peer = await openPeer(PREFIX + code);
  const room = Room.create(code, max, isPublic, myId());
  room.join(room.host, profile.name, profile.avatar);
  return new HostSession(peer, room);
}
async function join(code, profile) {
  const s = new GuestSession(code, profile);
  await s.connect();
  return s;
}

export const PeerSession = {
  async create(profile, max) {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    for (let i = 0; ; i++) {
      const code = Array.from(crypto.getRandomValues(new Uint8Array(5)), b => chars[b % 32]).join('');
      try { return await host(code, profile, max, false); }
      catch (e) { if (e.type !== 'unavailable-id' || i > 3) throw e; }
    }
  },
  join: (profile, code) => join(code.trim().toUpperCase(), profile),
  // No server keeps a room list, so public rooms live at a few well-known addresses.
  async quick(profile, size) {
    for (let n = 1; n <= 6; n++) {
      const code = `QQ${size}X${n}`;
      try { return await join(code, profile); }
      catch (e) {
        if (e.type !== 'peer-unavailable') continue; // full, already playing or unreachable
        try { return await host(code, profile, size, true); }
        catch (err) { if (err.type !== 'unavailable-id') throw err; n--; await wait(1000); }
      }
    }
    throw new Error('No open match right now. Try Create Room and invite friends.');
  },
  // Gets you back after a reload.
  async resume(invite) {
    const s = load();
    if (!s || Date.now() - s.at > 10 * 60e3) return null;
    const code = s.role === 'host' ? s.room.code : s.code;
    if (invite && invite.toUpperCase() !== code) return null;
    if (s.role === 'guest') {
      try { return await join(code, s.profile); } catch (e) { save(null); return null; }
    }
    for (let i = 0; i < 15; i++) { // the old address can take a while to free up
      try {
        const peer = await openPeer(PREFIX + code);
        const room = new Room(s.room);
        room.players.forEach(p => { p.seen = Date.now(); });
        room.turnAt = Date.now();
        return new HostSession(peer, room);
      } catch (e) { if (e.type !== 'unavailable-id') return null; await wait(2000); }
    }
    return null;
  },
};
