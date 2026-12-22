// Serverless online mode: real browsers, real WebRTC, a local PeerJS introduction server.
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { chromium, devices } from 'playwright';
import { PeerServer } from 'peer';

const ROOT = new URL('..', import.meta.url);
const TYPES = { html: 'text/html', js: 'text/javascript', css: 'text/css' };
const web = http.createServer(async (req, res) => {
  const path = new URL(req.url, 'http://x').pathname.slice(1) || 'index.html';
  try { res.writeHead(200, { 'content-type': TYPES[path.split('.').pop()] || '' }); res.end(await readFile(new URL(path, ROOT))); }
  catch { res.end(); }
});
await new Promise(ok => web.listen(8788, ok));
PeerServer({ port: 9000, host: '127.0.0.1', path: '/p' });
const browser = await chromium.launch({ args: ['--disable-features=WebRtcHideLocalIpsWithMdns'] });
const problems = [];
const sleep = ms => new Promise(r => setTimeout(r, ms));
const ok = m => console.log('  ✓ ' + m);
async function player(name) {
  const context = await browser.newContext(devices['Pixel 7']);
  await context.addInitScript(() => { window.LUDO_PEER_OPTS = { host: '127.0.0.1', port: 9000, path: '/p', config: { iceServers: [] } }; });
  const page = await context.newPage();
  page.on('pageerror', e => problems.push(name + ': ' + e.message));
  page.on('dialog', d => d.accept());
  await page.goto('http://localhost:8788/');
  await page.fill('#name', name);
  return { name, page, context };
}
async function join(p, code) {
  await p.page.click('#btnJoin'); await p.page.fill('#code', code); await p.page.click('#formJoin .btn.green');
}
const tokens = p => p.page.$$eval('.token', els => els.filter(e => e.style.display !== 'none').map(e => e.getAttribute('transform')).sort().join());
async function inSync(players) {
  for (let i = 0; i < 40; i++) { await sleep(300); const all = await Promise.all(players.map(tokens)); if (new Set(all).size === 1) return; }
  assert.fail('boards differ');
}
async function play(players, count) {
  let rolls = 0;
  for (let i = 0; rolls < count && i < count * 30; i++) {
    for (const p of players) {
      if (await p.page.isEnabled('#btnRoll')) { await p.page.click('#btnRoll'); rolls++; await sleep(300); break; }
      if (await p.page.locator('.token.movable').count()) { const n = await p.page.locator('.token.movable').first().getAttribute('data-token'); await p.page.keyboard.press(String(+n + 1)); }
    }
    await sleep(250);
  }
  assert.equal(rolls, count);
}

const all = [await player('Host'), await player('P2'), await player('P3'), await player('P4')];
const [h, b, c, d] = all;
await h.page.click('#btnCreate'); await h.page.click('#formCreate .btn.red');
await h.page.waitForFunction(() => /^[A-Z2-9]{5}$/.test(document.querySelector('#roomCode').textContent));
const code = await h.page.textContent('#roomCode');
await join(b, 'ZZZZZ'); await b.page.waitForSelector('.toast.bad:has-text("No room has that code")');
await b.page.click('#dlgJoin [data-close]');
for (const p of [b, c, d]) { await join(p, code); await p.page.waitForSelector('#lobby.active'); await p.page.click('#btnReady'); }
const late = await player('Late'); await join(late, code);
await late.page.waitForSelector('.toast.bad:has-text("full")'); await late.context.close();
await h.page.click('#btnStart:not([disabled])');
for (const p of all) await p.page.waitForSelector('#game.active');
ok('wrong code refused; 4 players joined by code; 5th refused; game started');
await play(all, 20); await inSync(all);
ok('20 rolls through the UI; four boards identical');
await b.page.click('#btnChat'); await b.page.click('.chip:has-text("Good luck!")');
for (const p of all) await p.page.waitForSelector('.msg:has-text("Good luck!")', { state: 'attached' });
await b.page.click('#btnCloseChat');
await c.page.click('#btnEmoji'); await c.page.click('.emo:has-text("🔥")');
for (const p of all) await p.page.waitForSelector('.reaction .who:has-text("P3")');
ok('chat and emoji reach everyone');
await b.page.reload(); await b.page.waitForSelector('#game.active', { timeout: 30000 }); await inSync(all);
ok('a guest who reloads gets their seat back');
await h.page.reload(); await h.page.waitForSelector('#game.active', { timeout: 40000 });
for (const p of all) await p.page.waitForSelector('#game .status[data-state=online]', { timeout: 40000 });
await sleep(3000); await play(all, 8); await inSync(all);
ok('host reloads mid-game: everyone reconnects and play continues');
await d.page.click('#game .btnLeave');
await h.page.waitForSelector('.pcard:has-text("P4") small:has-text("Left")', { timeout: 10000 });
await h.page.click('#game .btnLeave');
for (const p of [b, c]) await p.page.waitForSelector('#menu.active', { timeout: 10000 });
ok('a guest leaving is shown; host leaving closes the room');
for (const p of all) await p.context.close();

const x = await player('Xia'), y = await player('Yo');
for (const p of [x, y]) { await p.page.click('#btnOnline'); await p.page.click('#formQuick .btn.blue'); await sleep(2500); }
for (const p of [x, y]) await p.page.waitForSelector('#game.active', { timeout: 15000 });
ok('random match pairs two players');
assert.deepEqual(problems, []);
console.log('ALL SERVERLESS ONLINE CHECKS PASSED');
process.exit(0);
