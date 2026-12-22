// Online play with no account or server setup. Messages travel through relay.js.
// The room creator's browser is the referee: it rolls the dice, checks every move and
// sends everyone the result.
import * as R from './rules.js';
import { RelayPeer } from './relay.js';

const PREFIX = 'ludoparty-em94-';
const EMOJIS = ['😂','🤣','😎','😭','❤️','😘','🤦🏻‍♀️','💃🏻','🔥','💀','👀','🎉','😡','🤯','👏'];
const slot = new URLSearchParams(location.search).get('player') || '';
const KEY = 'ludo-peer' + slot, ID_KEY = 'ludo-peer-id' + slot;
const load = () => { try { return JSON.parse(localStorage.getItem(KEY)); } catch { return null; } };
export const savedRoom = () => { const s = load(); return s && Date.now() - s.at < 6 * 3600e3 ? { ...s, code: s.role === 'host' ? s.room.code : s.code } : null; };
const save = v => { try { v ? localStorage.setItem(KEY, JSON.stringify(v)) : localStorage.removeItem(KEY); } catch {} };
function myId() {
  let id; try { id = localStorage.getItem(ID_KEY); } catch {}
  if (!id) { id = crypto.getRandomValues(new Uint32Array(4)).join('-'); try { localStorage.setItem(ID_KEY, id); } catch {} }
  return id;
}
const wait = ms => new Promise(r => setTimeout(r, ms));
export const isFriend = code => String(code).startsWith('f-');
const clean = (s, n, d) => String(s ?? '').replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, n) || d;

let lib;
function loadLib() {
  return lib ||= window.mqtt ? Promise.resolve() : new Promise((ok, fail) => {
    const s = document.createElement('script');
    s.src = 'vendor/mqtt.min.js'; s.onload = ok;
    s.onerror = () => { s.remove(); lib = null; fail(new Error('Could not load the network library. Check your connection.')); };
    document.head.append(s);
  });
}
// Opens an address on the relay; rejects with err.type such as 'unavailable-id'.
async function openPeer(id) {
  await loadLib();
  return new Promise((ok, fail) => {
    const peer = new RelayPeer(id);
    const timer = setTimeout(() => { peer.destroy(); fail(new Error('No connection to the game relay. Check your internet.')); }, 12000);
    const onError = e => {
      clearTimeout(timer); peer.destroy();
      fail(Object.assign(new Error('No connection to the game relay. Check your internet.'), { type: e.type }));
    };
    peer.on('error', onError);
    peer.once('open', () => { clearTimeout(timer); peer.off('error', onError); peer.on('error', () => {}); ok(peer); });
  });
}

/* ---------------------------------------------------------------- referee (host only) */
export class Room {
  constructor(data) { Object.assign(this, data); }
  static create(code, max, isPublic, host) {
    return new Room({ code, max, isPublic, host, status: 'lobby', game: 0, state: null, turnAt: Date.now(), players: [], messages: [], reactions: [], nextId: 0 });
  }
  get(uid) { return this.players.find(p => p.userId === uid && !p.left); }
  join(uid, nickname, avatar, color) {
    const old = this.get(uid);
    if (old) { old.seen = Date.now(); return; }
    if (this.status !== 'lobby') {
      const nick = clean(nickname, 16, 'Player');
      const away = p => p.userId !== this.host && (p.left || !this.online(p));
      const same = p => p.nickname.toLowerCase() === nick.toLowerCase();
      // Take back a seat: your own, one with your name, or (friend room) your absent friend's.
      const seat = this.players.find(p => p.userId === uid)
        || this.players.find(p => away(p) && same(p)) || (isFriend(this.code) && this.players.find(away));
      if (seat && (!seat.left || this.status === 'finished')) {
        Object.assign(seat, { userId: uid, nickname: nick, avatar: clean(avatar, 8, '🦊'), left: false, seen: Date.now() });
        if (isFriend(this.code) && this.status === 'finished') this.begin();
        return;
      }
    }
    if (this.status !== 'lobby') throw new Error('That game has already started');
    this.players = this.players.filter(p => p.userId !== uid && !p.left);
    if (this.players.length >= this.max) throw new Error('That room is full');
    const free = s => [0, 1, 2, 3].includes(s) && !this.players.some(p => p.seat === s);
    const opposite = this.players.length === 1 ? (this.players[0].seat + 2) % 4 : undefined;
    const seat = [color, opposite, 0, 2, 1, 3].find(free);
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
      // generous: people leave the browser to send links
      this.players = this.players.filter(p => p.userId === this.host || now - p.seen < 30 * 60e3);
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
    peer.on('error', e => {
      if (e.type === 'unavailable-id' && this.peer === peer) { peer.destroy(); this.lost(); }
    });
  }
  // Someone else now holds this room's address.
  lost() {
    if (this.closed) return;
    if (isFriend(this.room.code)) { this.onStatus?.('moved'); this.close(); } // join them instead
    else this.onStatus?.('offline');
  }
  async rebuild() {
    if (this.rebuilding) return;
    this.rebuilding = true;
    try {
      const peer = await openPeer(PREFIX + this.room.code);
      if (this.closed) peer.destroy();
      else { this.peer = peer; this.listen(peer); this.publish(); }
    } catch (e) { if (e.type === 'unavailable-id') this.lost(); }
    this.rebuilding = false;
  }
  receive(conn, m) {
    if (this.closed || this.ending || !m || typeof m !== 'object') return;
    if (m.t === 'hello') {
      const uid = String(m.uid);
      if (uid === this.uid) return conn.send({ t: 'reject', error: 'That is your own room. Use ?player=2 to test on one device.' });
      try { this.room.join(uid, m.nickname, m.avatar, m.color); }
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
    let beat = 0, last = Date.now(), hidden = 0;
    this.timer = setInterval(() => {
      const now = Date.now();
      // The phone froze this page (screen off, another app): don't punish anyone for that time.
      if (now - last > 5000) { this.room.players.forEach(p => { p.seen = now; }); this.room.turnAt = now; }
      last = now;
      if (this.peer.destroyed || this.peer.disconnected) this.refresh();
      if (this.room.tick() || ++beat % 2 === 0) this.publish();
    }, 1000);
    this.watch();
    // Back from another app: register the room address again, the old socket may be silently dead.
    this.hide = () => {
      if (document.visibilityState === 'hidden') hidden = Date.now();
      else if (hidden && Date.now() - hidden > 3000 && !this.peer.destroyed) {
        hidden = 0;
        try { this.peer.disconnect(); this.peer.reconnect(); } catch {}
      }
    };
    document.addEventListener('visibilitychange', this.hide);
    this.publish();
  }
  publish() {
    if (this.closed || this.ending || !this.onSnapshot) return;
    for (const [uid, g] of this.guests) if (g.conn.open) g.conn.send({ t: 'snap', snap: this.room.snapshot(uid, g.cursor) });
    save({ role: 'host', at: Date.now(), room: this.room });
    this.onStatus(this.peer.disconnected || this.peer.destroyed ? 'offline' : 'online');
    this.onSnapshot(this.room.snapshot(this.uid, this.cursor));
  }
  refresh() {
    if (this.closed) return;
    if (this.peer.destroyed) this.rebuild();
    else if (this.peer.disconnected) { try { this.peer.reconnect(); } catch {} }
    this.publish();
  }
  async act(name, args) {
    try { this.room.act(this.uid, name, args); } finally { this.publish(); }
  }
  async leave() {
    this.ending = true; // no new joins and no re-saving while saying goodbye
    for (const g of this.guests.values()) if (g.conn.open) g.conn.send({ t: 'closed' });
    save(null);
    await wait(600); // let the goodbye go out
    this.close(true);
  }
  close(forGood) {
    if (this.closed) return;
    this.closed = true;
    clearInterval(this.timer); this.unwatch();
    document.removeEventListener('visibilitychange', this.hide);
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
      conn.on('open', () => conn.send({ t: 'hello', uid: this.uid, nickname: this.profile.name, avatar: this.profile.avatar, color: this.profile.color }));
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

async function host(code, profile, max, autoStart) {
  const peer = await openPeer(PREFIX + code);
  const room = Room.create(code, max, autoStart, myId());
  room.join(room.host, profile.name, profile.avatar, profile.color);
  return new HostSession(peer, room);
}
async function join(code, profile) {
  const s = new GuestSession(code, profile);
  await s.connect();
  return s;
}

export const cleanRoomName = w => String(w || '').toLowerCase().replace(/[^a-z0-9_-]/g, '').replace(/^[-_]+|[-_]+$/g, '').slice(0, 24);

export const PeerSession = {
  async create(profile, max) {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    for (let i = 0; ; i++) {
      const code = Array.from(crypto.getRandomValues(new Uint8Array(5)), b => chars[b % 32]).join('');
      try { return await host(code, profile, max, false); }
      catch (e) { if (e.type !== 'unavailable-id' || i > 3) throw e; }
    }
  },
  async join(profile, code, onWait) {
    code = code.trim().toUpperCase();
    // The host may be in WhatsApp sending the link: keep trying for about a minute.
    const until = Date.now() + 60000;
    for (;;) {
      try { return await join(code, profile); }
      catch (e) {
        if (e.type === 'rejected' || Date.now() > until) {
          if (e.type !== 'rejected') e.message = `Room ${code} not found. Its creator must have the game open on screen. Both of you: refresh, then make a new room.`;
          throw e;
        }
        onWait?.();
        await wait(3000);
      }
    }
  },
  // Two friends, one private name: whoever arrives first waits, the other joins, the game starts.
  async friend(profile, word) {
    const code = 'f-' + cleanRoomName(word);
    if (code.length < 5) throw new Error('Pick a room name with at least 3 letters or numbers.');
    let failure;
    for (let i = 0; i < 6; i++) {
      try { return await join(code, profile); }
      catch (e) {
        failure = e;
        if (e.type === 'rejected') throw e;
        if (e.type === 'peer-unavailable') {
          try { return await host(code, profile, 2, true); }
          catch (err) { failure = err; if (err.type !== 'unavailable-id') throw err; }
        }
        await wait(2000);
      }
    }
    throw new Error("Your friend's phone is not answering. Ask them to open the game. (" + failure.message + ')');
  },
  // Gets you back into the last room after a reload or a closed tab.
  async resume() {
    const s = savedRoom();
    if (!s) return null;
    if (s.role === 'guest') {
      if (isFriend(s.code)) return this.friend(s.profile, s.code.slice(2));
      try { return await join(s.code, s.profile); }
      catch (e) { if (e.type === 'rejected') save(null); throw e; }
    }
    for (let i = 0; i < 15; i++) { // the old address can take a while to free up
      try {
        const peer = await openPeer(PREFIX + s.code);
        const room = new Room(s.room);
        room.players.forEach(p => { p.seen = Date.now(); });
        room.turnAt = Date.now();
        return new HostSession(peer, room);
      } catch (e) {
        if (e.type !== 'unavailable-id') throw e;
        if (isFriend(s.code)) { // the friend is hosting it now
          const me = s.room.players.find(p => p.userId === s.room.host);
          return join(s.code, { name: me.nickname, avatar: me.avatar, color: me.seat });
        }
        await wait(2000);
      }
    }
    return null;
  },
};
