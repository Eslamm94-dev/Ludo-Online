// Local stand-in for GitHub Pages + Supabase (REST, anonymous auth, Realtime), for tests.
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import pg from 'pg';

const ROOT = new URL('..', import.meta.url);
const url = process.env.DB_LUDO || 'postgres://postgres@localhost:5432/ludo';
const pool = new pg.Pool({ connectionString: url, max: 20 });
const listeners = new Set();
const TYPES = { html: 'text/html', js: 'text/javascript', css: 'text/css' };

export async function asUser(uid, sql, params) {
  const c = await pool.connect();
  try {
    await c.query('begin');
    await c.query('set local role authenticated');
    await c.query("select set_config('request.jwt.claim.sub', $1, true)", [uid]);
    const r = await c.query(sql, params);
    await c.query('commit');
    return r.rows;
  } catch (e) { await c.query('rollback'); throw e; } finally { c.release(); }
}

export async function startServer(port = 8787) {
  const listen = new pg.Client({ connectionString: url });
  await listen.connect();
  await listen.query('listen room');
  listen.on('notification', n => { for (const l of listeners) if (l.room === n.payload) l.res.write('data: 1\n\n'); });

  const server = http.createServer(async (req, res) => {
    const u = new URL(req.url, 'http://x');
    try {
      if (u.pathname === '/rpc') {
        let body = ''; for await (const d of req) body += d;
        const { name, args, uid } = JSON.parse(body);
        if (!/^[a-z_]+$/.test(name)) throw new Error('bad name');
        const keys = Object.keys(args);
        const sql = `select public.${name}(${keys.map((k, i) => `${k.replace(/\W/g, '')} => $${i + 1}`)}) as out`;
        try {
          const rows = await asUser(uid, sql, keys.map(k => args[k]));
          res.end(JSON.stringify({ data: rows[0].out === '' ? null : rows[0].out, error: null }));
        } catch (e) { res.end(JSON.stringify({ data: null, error: { message: e.message } })); }
      } else if (u.pathname === '/events') {
        const room = u.searchParams.get('room');
        const rows = await asUser(u.searchParams.get('uid'), 'select id from public.rooms where id = $1', [room]);
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.write(':ok\n\n');
        if (rows.length) { const l = { room, res }; listeners.add(l); req.on('close', () => listeners.delete(l)); }
      } else {
        // Served from a sub-folder, like https://you.github.io/ludo/
        const path = u.pathname.replace(/^\/ludo\//, '') || 'index.html';
        if (!u.pathname.startsWith('/ludo/') || path.includes('..')) { res.writeHead(404); return res.end(); }
        const data = await readFile(new URL(path, ROOT));
        res.writeHead(200, { 'content-type': TYPES[path.split('.').pop()] || 'application/octet-stream' });
        res.end(data);
      }
    } catch (e) { res.writeHead(404); res.end(String(e.message)); }
  });
  await new Promise(ok => server.listen(port, ok));
  return { pool, close: async () => { server.closeAllConnections(); server.close(); await listen.end(); await pool.end(); } };
}

// Browser-side replacement for supabase-js, injected by the tests.
export const SHIM = `
window.supabase = { createClient(url, key, opts) {
  const store = (opts.auth.storageKey) + '-test';
  let uid = localStorage.getItem(store);
  return {
    auth: {
      getSession: async () => ({ data: { session: uid ? {} : null } }),
      signInAnonymously: async () => { uid = crypto.randomUUID(); localStorage.setItem(store, uid); return { error: null }; },
    },
    rpc: async (name, args) => {
      try { return await (await fetch('/rpc', { method: 'POST', body: JSON.stringify({ name, args, uid }) })).json(); }
      catch (e) { return { data: null, error: { message: 'fetch failed' } }; }
    },
    channel() {
      let room, cb, es;
      return {
        on(t, f, fn) { room = f.filter.split('eq.')[1]; cb = fn; return this; },
        subscribe(s) { es = new EventSource('/events?room=' + room + '&uid=' + uid); es.onmessage = () => cb(); es.onopen = () => s('SUBSCRIBED'); this.es = es; return this; },
      };
    },
    removeChannel: ch => ch.es?.close(),
  };
} };`;

if (process.argv[1] === new URL(import.meta.url).pathname) {
  await startServer();
  console.log('http://localhost:8787/ludo/  (static files; online mode needs the test shim)');
}
