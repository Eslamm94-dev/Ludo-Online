// Sessions: the UI talks only to these. Both emit the same "snapshot" shape.
// OnlineSession uses PeerJS (browser-to-browser WebRTC, no backend required!).
// The room host runs rules.js authoritatively and broadcasts snapshots to guests.
import * as R from './rules.js';

export const isConfigured = () => true;

// ?player=2 gives a tab its own identity, handy for testing several players on one computer.
const slot = new URLSearchParams(location.search).get('player') || '';
const LAST_ROOM_KEY = 'ludo-peer-last-room' + slot;
const HOST_STATE_KEY = 'ludo-peer-host-state' + slot;
const MY_UID_KEY = 'ludo-peer-uid' + slot;
const PEER_PREFIX = 'ludoparty-v1-';

function getMyUid() {
  let uid = '';
  try { uid = localStorage.getItem(MY_UID_KEY) || ''; } catch {}
  if (!uid) {
    uid = 'p_' + Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
    try { localStorage.setItem(MY_UID_KEY, uid); } catch {}
  }
  return uid;
}

export function getSavedRoom() {
  try { return JSON.parse(localStorage.getItem(LAST_ROOM_KEY) || 'null'); } catch { return null; }
}
export function saveLastRoom(id, code, role = 'guest') {
  try { localStorage.setItem(LAST_ROOM_KEY, JSON.stringify({ id, code, role, at: Date.now() })); } catch {}
}
export function clearSavedRoom() {
  try {
    localStorage.removeItem(LAST_ROOM_KEY);
    localStorage.removeItem(HOST_STATE_KEY);
  } catch {}
}

function makeRoomCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let c = '';
  const bytes = new Uint8Array(5);
  crypto.getRandomValues(bytes);
  for (let i = 0; i < 5; i++) c += chars[bytes[i] % chars.length];
  return c;
}

async function ensurePeerJS() {
  if (typeof window.Peer !== 'undefined') return window.Peer;
  await new Promise((resolve, reject) => {
    const existing = document.querySelector('script[data-peerjs]');
    if (existing) {
      existing.addEventListener('load', resolve, { once: true });
      existing.addEventListener('error', () => reject(new Error('Could not load PeerJS. Check your internet connection.')), { once: true });
      return;
    }
    const s = document.createElement('script');
    s.src = 'https://unpkg.com/peerjs@1.5.4/dist/peerjs.min.js';
    s.dataset.peerjs = '1';
    s.onload = resolve;
    s.onerror = () => { s.remove(); reject(new Error('Could not load PeerJS. Check your internet connection.')); };
    document.head.append(s);
  });
  return window.Peer;
}

function createPeerInstance(peerId = undefined) {
  const opts = {
    debug: 0,
    pingInterval: 5000,
    config: {
      iceCandidatePoolSize: 10,
      iceServers: [
        { urls: 'stun:stun.l.google.com:19302' },
        { urls: 'stun:stun1.l.google.com:19302' },
        { urls: 'stun:stun.cloudflare.com:3478' },
        { urls: 'stun:openrelay.metered.ca:80' },
        {
          urls: 'turn:openrelay.metered.ca:80',
          username: 'openrelayproject',
          credential: 'openrelayproject'
        },
        {
          urls: 'turn:openrelay.metered.ca:443',
          username: 'openrelayproject',
          credential: 'openrelayproject'
        },
        {
          urls: 'turn:openrelay.metered.ca:443?transport=tcp',
          username: 'openrelayproject',
          credential: 'openrelayproject'
        }
      ]
    }
  };
  return peerId ? new window.Peer(peerId, opts) : new window.Peer(opts);
}

function saveHostRoom(data) {
  try { localStorage.setItem(HOST_STATE_KEY, JSON.stringify(data)); } catch {}
}
function loadHostRoom() {
  try { return JSON.parse(localStorage.getItem(HOST_STATE_KEY) || 'null'); } catch { return null; }
}

export class OnlineSession {
  static async create(profile, max) {
    await ensurePeerJS();
    const uid = getMyUid();
    const code = makeRoomCode();
    const s = new OnlineSession({ role: 'host', code, uid, profile, maxPlayers: max });
    await s._openHost(null);
    saveLastRoom(code, code, 'host');
    return s;
  }

  static async join(profile, codeRaw) {
    await ensurePeerJS();
    const code = (codeRaw || '').trim().toUpperCase();
    if (!code || code.length < 4) throw new Error('Please enter a valid room code.');
    const uid = getMyUid();
    const s = new OnlineSession({ role: 'guest', code, uid, profile, maxPlayers: 4 });
    await s._openGuest();
    saveLastRoom(code, code, 'guest');
    return s;
  }

  static async resume() {
    const saved = getSavedRoom();
    if (!saved || !saved.code) return null;
    await ensurePeerJS();
    const uid = getMyUid();
    let profile = { name: 'Player', avatar: '🦊' };
    try { profile = JSON.parse(localStorage.getItem('ludo-profile') || 'null') || profile; } catch {}

    if (saved.role === 'host') {
      const stored = loadHostRoom();
      if (stored && stored.code === saved.code) {
        const s = new OnlineSession({ role: 'host', code: saved.code, uid, profile, maxPlayers: stored.maxPlayers || 2 });
        await s._openHost(stored);
        return s;
      }
    }
    const s = new OnlineSession({ role: 'guest', code: saved.code, uid, profile, maxPlayers: 4 });
    await s._openGuest();
    return s;
  }

  online = true;
  constructor({ role, code, uid, profile, maxPlayers }) {
    this.role = role; // 'host' | 'guest'
    this.code = code;
    this.roomId = code;
    this.uid = uid;
    this.profile = profile || { name: 'Player', avatar: '🦊' };
    this.maxPlayers = Math.max(2, Math.min(4, maxPlayers || 2));
    this.peer = null;
    this.hostConn = null;
    this.conns = new Map(); // host: uid -> DataConnection
    this.closed = false;
    this.reconnectTimer = null;
    this.retryMs = 1200;
    this.lastMsg = 0;
    this.lastReaction = 0;
    this.msgId = 0;
    this.rxId = 0;
    this.onSnapshot = null;
    this.onStatus = null;

    // Host room data model
    this.data = null;
  }

  _initHostData(profile, maxPlayers) {
    return {
      code: this.code,
      host: this.uid,
      maxPlayers,
      isPublic: false,
      status: 'lobby', // 'lobby' | 'playing' | 'finished'
      game: 0,
      turnAt: Date.now(),
      state: null,
      players: [
        {
          userId: this.uid,
          seat: 0,
          nickname: (profile.name || 'Host').slice(0, 16),
          avatar: profile.avatar || '🦊',
          online: true,
          ready: true,
          left: false,
          rematch: false
        }
      ],
      messages: [],
      reactions: []
    };
  }

  _openHost(existingData) {
    this.data = existingData || this._initHostData(this.profile, this.maxPlayers);
    const hostPlayer = this.data.players.find(p => p.userId === this.uid);
    if (hostPlayer) hostPlayer.online = true;
    saveHostRoom(this.data);

    return new Promise((resolve, reject) => {
      let settled = false;
      const peerId = PEER_PREFIX + this.code;
      this.peer = createPeerInstance(peerId);

      const timer = setTimeout(() => {
        if (!settled) { settled = true; reject(new Error('Could not reach PeerJS signaling server. Check your internet and try again.')); }
      }, 10000);

      this.peer.on('open', () => {
        clearTimeout(timer);
        if (!settled) { settled = true; resolve(); }
        this.onStatus?.('online');
      });

      this.peer.on('connection', conn => this._acceptGuest(conn));

      this.peer.on('disconnected', () => {
        if (this.closed) return;
        this.onStatus?.('offline');
        try { this.peer.reconnect(); } catch {}
      });

      this.peer.on('error', err => {
        if (!settled) {
          clearTimeout(timer);
          settled = true;
          if (err?.type === 'unavailable-id') {
            reject(new Error('That room code is already open in another tab.'));
          } else {
            reject(new Error(err?.message || 'PeerJS connection error.'));
          }
          return;
        }
        this.onStatus?.('offline');
        this._scheduleReconnect();
      });
    });
  }

  _acceptGuest(conn) {
    let boundUid = null;

    conn.on('data', msg => {
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'hello') {
        boundUid = msg.uid;
        const prev = this.conns.get(boundUid);
        if (prev && prev !== conn) { try { prev.close(); } catch {} }
        this.conns.set(boundUid, conn);
        this._hostHandleJoin(boundUid, msg.profile, conn);
        return;
      }
      if (!boundUid) return;
      this._hostHandleAction(boundUid, msg);
    });

    conn.on('close', () => {
      if (boundUid && this.conns.get(boundUid) === conn) {
        this.conns.delete(boundUid);
        const p = this.data.players.find(x => x.userId === boundUid);
        if (p) { p.online = false; this._broadcast(); }
      }
    });

    conn.on('error', () => {
      if (boundUid && this.conns.get(boundUid) === conn) {
        this.conns.delete(boundUid);
        const p = this.data.players.find(x => x.userId === boundUid);
        if (p) { p.online = false; this._broadcast(); }
      }
    });
  }

  _openGuest() {
    return new Promise((resolve, reject) => {
      let settled = false;
      let attempts = 0;
      const maxAttempts = 3;
      this.peer = createPeerInstance();

      const fail = err => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(err);
      };

      const timer = setTimeout(() => {
        fail(new Error('Timed out connecting to room ' + this.code + ' (WebRTC ICE). Check both phones have internet and the host tab is open.'));
      }, 22000);

      const tryConnect = () => {
        if (settled || this.closed) return;
        attempts += 1;
        this._connectToHost(
          () => { clearTimeout(timer); if (!settled) { settled = true; resolve(); } },
          err => {
            if (settled || this.closed) return;
            if (attempts < maxAttempts) {
              setTimeout(tryConnect, 1500);
            } else {
              fail(err);
            }
          }
        );
      };

      this.peer.on('open', tryConnect);

      this.peer.on('disconnected', () => {
        if (this.closed) return;
        this.onStatus?.('offline');
        try { this.peer.reconnect(); } catch {}
      });

      this.peer.on('error', err => {
        const type = err?.type || 'unknown';
        if (!settled) {
          if (type === 'peer-unavailable' && attempts < maxAttempts) {
            setTimeout(tryConnect, 1500);
            return;
          }
          if (type === 'peer-unavailable') {
            fail(new Error('Room ' + this.code + ' not found (peer-unavailable). Ask the host to stay on the game tab!'));
          } else {
            fail(new Error('Connection error (' + type + '): ' + (err?.message || 'Check network')));
          }
          return;
        }
        this.onStatus?.('offline');
        this._scheduleReconnect();
      });
    });
  }

  _connectToHost(onFirstOpen, onFirstErr) {
    if (this.closed || !this.peer || this.peer.destroyed) return;
    if (this.hostConn) {
      try { this.hostConn.close(); } catch {}
      this.hostConn = null;
    }

    const conn = this.peer.connect(PEER_PREFIX + this.code, { reliable: true, serialization: 'json' });
    this.hostConn = conn;
    let opened = false;

    conn.on('open', () => {
      opened = true;
      this.retryMs = 1200;
      this.onStatus?.('online');
      conn.send({ type: 'hello', uid: this.uid, profile: this.profile });
      onFirstOpen?.();
    });

    conn.on('data', msg => {
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'snapshot') {
        this._emitGuestSnapshot(msg.snap);
      } else if (msg.type === 'error') {
        if (!opened && onFirstErr) onFirstErr(new Error(msg.message || 'Could not join room.'));
      }
    });

    conn.on('close', () => {
      if (this.closed) return;
      this.onStatus?.('offline');
      if (!opened && onFirstErr) {
        onFirstErr(new Error('Connection closed while joining room ' + this.code + '.'));
        return;
      }
      this._scheduleReconnect();
    });

    conn.on('error', () => {
      if (this.closed) return;
      this.onStatus?.('offline');
      this._scheduleReconnect();
    });
  }

  _scheduleReconnect() {
    if (this.closed || this.reconnectTimer) return;
    const delay = this.retryMs;
    this.retryMs = Math.min(6000, this.retryMs * 1.4);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (this.closed) return;
      this.reconnect();
    }, delay);
  }

  // Called when coming back from WhatsApp / background / network change
  reconnect() {
    if (this.closed) return;
    if (this.peer && this.peer.disconnected && !this.peer.destroyed) {
      try { this.peer.reconnect(); } catch {}
    }
    if (this.role === 'guest') {
      if (!this.hostConn || !this.hostConn.open) {
        this._connectToHost();
      } else {
        try { this.hostConn.send({ type: 'hello', uid: this.uid, profile: this.profile }); } catch {}
      }
    } else {
      this.onStatus?.('online');
      this._broadcast();
    }
  }

  start(onSnapshot, onStatus) {
    this.onSnapshot = onSnapshot;
    this.onStatus = onStatus;
    this.onStatus('online');

    this.wake = () => {
      if (document.visibilityState === 'visible') this.reconnect();
    };
    this.onOnline = () => this.reconnect();
    document.addEventListener('visibilitychange', this.wake);
    addEventListener('pageshow', this.onOnline);
    addEventListener('focus', this.onOnline);
    addEventListener('online', this.onOnline);

    // Lightweight heartbeat to recover cleanly if OS froze timers/sockets
    this.timer = setInterval(() => {
      if (this.closed) return;
      if (this.peer && this.peer.disconnected && !this.peer.destroyed) {
        try { this.peer.reconnect(); } catch {}
      }
      if (this.role === 'guest' && (!this.hostConn || !this.hostConn.open)) {
        this._scheduleReconnect();
      }
    }, 3000);

    if (this.role === 'host' && this.data) {
      this._emitHostSnapshot();
    }
  }

  _buildSnapshot(forUid, afterMsg, afterRx) {
    const msgs = (this.data.messages || []).filter(m => m.id > afterMsg);
    const rxs = (this.data.reactions || []).filter(r => r.id > afterRx);
    return {
      me: forUid,
      room: {
        id: this.code,
        code: this.code,
        status: this.data.status,
        host: this.data.host,
        maxPlayers: this.data.maxPlayers,
        isPublic: false,
        game: this.data.game,
        turnLimit: 30,
        turnAge: Math.floor((Date.now() - (this.data.turnAt || Date.now())) / 1000),
        state: this.data.state ? structuredClone(this.data.state) : null
      },
      players: this.data.players.map(p => ({ ...p })),
      messages: msgs,
      reactions: rxs
    };
  }

  _emitHostSnapshot() {
    const snap = this._buildSnapshot(this.uid, this.lastMsg, this.lastReaction);
    if (snap.messages.length) this.lastMsg = snap.messages.at(-1).id;
    if (snap.reactions.length) this.lastReaction = snap.reactions.at(-1).id;
    this.onSnapshot?.(snap);
  }

  _emitGuestSnapshot(snap) {
    if (!snap) return;
    if (snap.messages?.length) {
      const fresh = snap.messages.filter(m => m.id > this.lastMsg);
      if (fresh.length) this.lastMsg = fresh.at(-1).id;
      snap.messages = fresh;
    }
    if (snap.reactions?.length) {
      const fresh = snap.reactions.filter(r => r.id > this.lastReaction);
      if (fresh.length) this.lastReaction = fresh.at(-1).id;
      snap.reactions = fresh;
    }
    this.onStatus?.('online');
    this.onSnapshot?.(snap);
  }

  _broadcast() {
    if (this.role !== 'host' || !this.data) return;
    saveHostRoom(this.data);
    this._emitHostSnapshot();
    const recentMsgs = (this.data.messages || []).slice(-30);
    const recentRxs = (this.data.reactions || []).slice(-10);
    for (const [uid, conn] of this.conns.entries()) {
      if (!conn || !conn.open) continue;
      const snap = {
        me: uid,
        room: {
          id: this.code,
          code: this.code,
          status: this.data.status,
          host: this.data.host,
          maxPlayers: this.data.maxPlayers,
          isPublic: false,
          game: this.data.game,
          turnLimit: 30,
          turnAge: Math.floor((Date.now() - (this.data.turnAt || Date.now())) / 1000),
          state: this.data.state ? structuredClone(this.data.state) : null
        },
        players: this.data.players.map(p => ({ ...p })),
        messages: recentMsgs,
        reactions: recentRxs
      };
      try { conn.send({ type: 'snapshot', snap }); } catch {}
    }
  }

  _hostHandleJoin(uid, profile, conn) {
    let p = this.data.players.find(x => x.userId === uid);
    if (p) {
      // Returning player — restore their exact seat and tokens!
      p.online = true;
      p.left = false;
      if (profile?.name) p.nickname = profile.name.slice(0, 16);
      if (profile?.avatar) p.avatar = profile.avatar;
      this._broadcast();
      return;
    }
    if (this.data.status !== 'lobby') {
      try { conn.send({ type: 'error', message: 'That game has already started.' }); } catch {}
      return;
    }
    if (this.data.players.length >= this.data.maxPlayers) {
      try { conn.send({ type: 'error', message: 'That room is full.' }); } catch {}
      return;
    }
    const order = this.data.maxPlayers === 2 ? [0, 2] : [0, 1, 2, 3];
    const taken = new Set(this.data.players.map(x => x.seat));
    const seat = order.find(s => !taken.has(s)) ?? [0, 1, 2, 3].find(s => !taken.has(s)) ?? 0;
    this.data.players.push({
      userId: uid,
      seat,
      nickname: (profile?.name || 'Friend').slice(0, 16),
      avatar: profile?.avatar || '🐼',
      online: true,
      ready: false,
      left: false,
      rematch: false
    });
    this._broadcast();
  }

  _hostHandleAction(uid, msg) {
    const p = this.data.players.find(x => x.userId === uid);
    if (!p) return;
    switch (msg.type) {
      case 'ready':
        p.ready = !!msg.value;
        this._broadcast();
        break;
      case 'seat': {
        if (this.data.status !== 'lobby') return;
        const n = Number(msg.seat);
        if (![0, 1, 2, 3].includes(n)) return;
        if (this.data.players.some(x => x.seat === n)) return;
        p.seat = n;
        this._broadcast();
        break;
      }
      case 'start': {
        if (uid !== this.data.host || this.data.status !== 'lobby') return;
        if (this.data.players.length < 2) return;
        if (this.data.players.some(x => x.userId !== this.data.host && !x.ready)) return;
        this._hostBeginGame();
        break;
      }
      case 'roll': {
        if (this.data.status !== 'playing' || !this.data.state) return;
        if (this.data.state.phase !== 'roll' || this.data.state.turn !== p.seat) return;
        if (msg.seq != null && this.data.state.seq !== msg.seq) return;
        this.data.state = R.roll(this.data.state, R.rollDie());
        this.data.turnAt = Date.now();
        this._broadcast();
        break;
      }
      case 'move': {
        if (this.data.status !== 'playing' || !this.data.state) return;
        if (this.data.state.phase !== 'move' || this.data.state.turn !== p.seat) return;
        if (msg.seq != null && this.data.state.seq !== msg.seq) return;
        try {
          this.data.state = R.move(this.data.state, Number(msg.token));
          this.data.turnAt = Date.now();
          if (this.data.state.phase === 'over') this.data.status = 'finished';
          this._broadcast();
        } catch {}
        break;
      }
      case 'chat': {
        const body = String(msg.body || '').trim().slice(0, 200);
        if (!body) return;
        this.data.messages.push({
          id: ++this.msgId,
          seat: p.seat,
          userId: uid,
          nickname: p.nickname,
          avatar: p.avatar,
          body,
          at: Date.now()
        });
        if (this.data.messages.length > 100) this.data.messages.shift();
        this._broadcast();
        break;
      }
      case 'react': {
        const emoji = String(msg.emoji || '');
        if (!emoji) return;
        this.data.reactions.push({
          id: ++this.rxId,
          seat: p.seat,
          nickname: p.nickname,
          emoji,
          at: Date.now()
        });
        if (this.data.reactions.length > 20) this.data.reactions.shift();
        this._broadcast();
        break;
      }
      case 'rematch': {
        if (this.data.status !== 'finished') return;
        p.rematch = true;
        const here = this.data.players.filter(x => !x.left && x.online);
        if (here.length >= 2 && here.every(x => x.rematch)) {
          this._hostBeginGame();
        } else {
          this._broadcast();
        }
        break;
      }
      case 'leave': {
        if (this.data.status === 'lobby') {
          this.data.players = this.data.players.filter(x => x.userId !== uid);
        } else {
          p.left = true;
          p.online = false;
          p.rematch = false;
          if (this.data.status === 'playing' && this.data.state) {
            this.data.state = R.leave(this.data.state, p.seat);
            if (this.data.state.phase === 'over') this.data.status = 'finished';
          }
        }
        this._broadcast();
        break;
      }
    }
  }

  _hostBeginGame() {
    this.data.game += 1;
    this.data.status = 'playing';
    this.data.turnAt = Date.now();
    this.data.players.forEach(p => { p.rematch = false; p.ready = true; });
    const seats = this.data.players.filter(p => !p.left).map(p => p.seat).sort((a, b) => a - b);
    this.data.state = R.newState(seats);
    this._broadcast();
  }

  _send(msg) {
    if (this.role === 'host') {
      this._hostHandleAction(this.uid, msg);
    } else if (this.hostConn && this.hostConn.open) {
      this.hostConn.send(msg);
    } else {
      throw new Error('Reconnecting to your friend… try again in a second!');
    }
  }

  async ready(v) { this._send({ type: 'ready', value: v }); }
  async seat(n) { this._send({ type: 'seat', seat: n }); }
  async startGame() { this._send({ type: 'start' }); }
  async roll(seq) { this._send({ type: 'roll', seq }); }
  async move(token, seq) { this._send({ type: 'move', token, seq }); }
  async chat(body) { this._send({ type: 'chat', body }); }
  async react(emoji) { this._send({ type: 'react', emoji }); }
  async rematch() { this._send({ type: 'rematch' }); }

  async leave() {
    clearSavedRoom();
    try { this._send({ type: 'leave' }); } catch {}
    this.close();
  }

  close() {
    this.closed = true;
    clearInterval(this.timer);
    clearTimeout(this.reconnectTimer);
    document.removeEventListener('visibilitychange', this.wake);
    removeEventListener('pageshow', this.onOnline);
    removeEventListener('focus', this.onOnline);
    removeEventListener('online', this.onOnline);
    if (this.hostConn) { try { this.hostConn.close(); } catch {} this.hostConn = null; }
    for (const c of this.conns.values()) { try { c.close(); } catch {} }
    this.conns.clear();
    if (this.peer) { try { this.peer.destroy(); } catch {} this.peer = null; }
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
