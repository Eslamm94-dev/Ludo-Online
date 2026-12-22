// Carries messages between phones through free public MQTT relays, so it works on any
// network (no direct phone-to-phone link needed). Same small interface as PeerJS.
// Everything is encrypted with a key made from the room address; the relay sees noise.
const BROKERS = () => window.LUDO_BROKERS || ['wss://broker.emqx.io:8084/mqtt', 'wss://broker.hivemq.com:8884/mqtt'];
const enc = new TextEncoder(), dec = new TextDecoder();
const rand = () => Array.from(crypto.getRandomValues(new Uint8Array(12)), b => b.toString(16).padStart(2, '0')).join('');
const sha = async s => new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(s)));
const topicOf = async address => 'ludo-party/v1/' + Array.from((await sha('topic|' + address)).slice(0, 16), b => b.toString(16).padStart(2, '0')).join('');
const keyOf = async address => crypto.subtle.importKey('raw', await sha('key|' + address), 'AES-GCM', false, ['encrypt', 'decrypt']);
async function seal(key, obj) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, enc.encode(JSON.stringify(obj))));
  let s = ''; for (const b of iv) s += String.fromCharCode(b); for (const b of data) s += String.fromCharCode(b);
  return btoa(s);
}
async function unseal(key, text) {
  const raw = Uint8Array.from(atob(text), c => c.charCodeAt(0));
  return JSON.parse(dec.decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: raw.slice(0, 12) }, key, raw.slice(12))));
}

class Emitter {
  handlers = {};
  on(name, fn) { (this.handlers[name] ||= []).push(fn); return this; }
  off(name, fn) { this.handlers[name] = (this.handlers[name] || []).filter(f => f !== fn); return this; }
  once(name, fn) { const w = x => { this.off(name, w); fn(x); }; return this.on(name, w); }
  emit(name, x) { for (const fn of [...(this.handlers[name] || [])]) fn(x); }
}

class Conn extends Emitter {
  open = false;
  constructor(peer, id, remote) { super(); Object.assign(this, { peer, id, remote, out: 0, in: 0 }); }
  send(data) { this.peer.post(this.remote, { k: 'data', c: this.id, s: ++this.out, d: data }); }
  close(silent) {
    if (this.closed) return;
    this.closed = true;
    clearInterval(this.dial);
    if (!silent && this.open) this.peer.post(this.remote, { k: 'fin', c: this.id });
    this.open = false;
    this.peer.conns.delete(this.id);
    this.emit('close');
  }
}

export class RelayPeer extends Emitter {
  destroyed = false;
  disconnected = false;
  constructor(id) {
    super();
    this.owner = !!id;                    // owners hold a room address
    this.address = id || 'guest-' + rand();
    this.conns = new Map();
    this.clients = [];
    this.seen = new Set();
    this.nonce = rand();
    this.since = Date.now();
    this.queue = Promise.resolve();       // keeps sending and receiving in order
    this.setup().catch(e => this.emit('error', Object.assign(e, { type: 'network' })));
  }
  async setup() {
    this.key = await keyOf(this.address);
    this.topic = await topicOf(this.address);
    this.connectRelays();
  }
  connectRelays() {
    this.clients = BROKERS().map(url => {
      const client = window.mqtt.connect(url, { clientId: 'ludo_' + rand(), keepalive: 30, reconnectPeriod: 2000, connectTimeout: 9000, clean: true });
      client.on('connect', () => client.subscribe(this.topic, { qos: 1 }, err => { if (!err) this.ready(); }));
      client.on('message', (_, payload) => { const text = payload.toString(); this.queue = this.queue.then(() => this.receive(text)).catch(() => {}); });
      client.on('error', () => {});
      client.on('close', () => {
        if (this.opened && !this.destroyed && !this.disconnected && !this.clients.some(c => c.connected)) this.emit('disconnected');
      });
      return client;
    });
  }
  ready() {
    if (this.opening || this.destroyed) return;
    this.opening = true;
    // An owner first asks whether someone else already holds this address.
    if (this.owner) this.post(this.address, { k: 'probe' });
    setTimeout(() => {
      if (this.destroyed || this.refused) return;
      this.opened = true;
      this.emit('open', this.address);
      if (this.owner) this.beacon = setInterval(() => this.post(this.address, { k: 'own', t: this.since }), 4000);
    }, this.owner ? 1800 : 500);
  }
  post(to, msg) {
    const body = { ...msg, m: rand(), from: this.address, n: this.nonce };
    this.sending = (this.sending || Promise.resolve()).then(async () => {
      const topic = await topicOf(to);
      const text = await seal(this.key, body);
      for (const c of this.clients) if (c.connected) c.publish(topic, text, { qos: 1 });
    }).catch(() => {});
    return this.sending;
  }
  async receive(text) {
    if (this.destroyed) return;
    let msg;
    try { msg = await unseal(this.key, text); } catch { return; }
    if (msg.n === this.nonce || this.seen.has(msg.m)) return; // our own, or the second relay's copy
    this.seen.add(msg.m);
    if (this.seen.size > 600) this.seen.delete(this.seen.values().next().value);
    const conn = this.conns.get(msg.c);
    if (msg.k === 'probe' && this.owner) {
      if (this.opened || this.nonce < msg.n) this.post(this.address, { k: 'taken', for: msg.n });
    } else if (msg.k === 'taken' && msg.for === this.nonce && !this.opened) {
      this.refused = true;
      this.emit('error', { type: 'unavailable-id' });
    } else if (msg.k === 'own' && this.owner && this.opened && msg.t > this.since) {
      this.emit('error', { type: 'unavailable-id' }); // a newer owner took over while we slept
    } else if (msg.k === 'syn' && this.owner && this.opened) {
      let c = conn;
      if (!c) {
        c = new Conn(this, msg.c, msg.from);
        c.open = true;
        this.conns.set(c.id, c);
        this.emit('connection', c);
        c.emit('open');
      }
      this.post(c.remote, { k: 'ack', c: c.id });
    } else if (msg.k === 'ack' && conn && !conn.open) {
      clearInterval(conn.dial);
      conn.open = true;
      conn.emit('open');
    } else if (msg.k === 'data' && conn && msg.s > conn.in) {
      conn.in = msg.s;
      conn.emit('data', msg.d);
    } else if (msg.k === 'fin' && conn) conn.close(true);
  }
  connect(target) {
    const conn = new Conn(this, rand(), target);
    this.conns.set(conn.id, conn);
    let tries = 0;
    const dial = () => {
      if (conn.open || conn.closed) return clearInterval(conn.dial);
      if (++tries > 5) { clearInterval(conn.dial); this.emit('error', { type: 'peer-unavailable' }); return; }
      this.post(target, { k: 'syn', c: conn.id });
    };
    // Replies from a room are sealed with the room's key.
    keyOf(target).then(key => { this.key = key; if (!conn.closed) { dial(); conn.dial = setInterval(dial, 1200); } });
    return conn;
  }
  end() {
    const old = this.clients;
    this.clients = [];
    for (const c of old) c.end(false);
  }
  disconnect() { this.disconnected = true; this.end(); }
  reconnect() {
    if (this.destroyed) return;
    if (!this.disconnected && this.clients.some(c => c.connected || c.reconnecting)) return;
    this.disconnected = false;
    this.end();
    this.connectRelays();
  }
  destroy() {
    if (this.destroyed) return;
    for (const c of [...this.conns.values()]) c.close();
    this.destroyed = true;
    clearInterval(this.beacon);
    (this.sending || Promise.resolve()).then(() => this.end());
  }
}
