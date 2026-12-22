// Online play in real browsers with a local MQTT broker. Needs: npm i --no-save aedes@0.51 ws websocket-stream playwright
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { chromium, devices } from 'playwright';
const ROOT = new URL('..', import.meta.url);
const web = http.createServer(async (q, r) => { const p = q.url.split('?')[0].slice(1) || 'index.html'; try { r.writeHead(200, { 'content-type': { js: 'text/javascript', css: 'text/css', html: 'text/html' }[p.split('.').pop()] || '' }); r.end(await readFile(new URL(p, ROOT))); } catch { r.end(); } });
await new Promise(o => web.listen(8788, o));
let broker;
const sleep = ms => new Promise(r => setTimeout(r, ms));
// A real MQTT broker over WebSocket, standing in for the public relays.
async function startBroker() {
  const code = "const a=require('aedes')();const s=require('http').createServer();const ws=require('websocket-stream');ws.createServer({server:s},a.handle);s.listen(9001,'127.0.0.1')";
  broker = spawn('node', ['-e', code], { cwd: new URL('.', import.meta.url), stdio: 'inherit' });
  await sleep(900);
}
const stopBroker = () => broker.kill('SIGKILL');
const browser = await chromium.launch();
async function player(name, url = 'http://localhost:8788/') {
  const context = await browser.newContext({ ...devices['Pixel 7'], permissions: ['clipboard-read', 'clipboard-write'] });
  await context.addInitScript(() => { window.LUDO_BROKERS = ['ws://127.0.0.1:9001', 'ws://127.0.0.1:9999']; }); // the second relay is dead on purpose
  const page = await context.newPage();
  page.on('dialog', d => d.accept());
  await page.goto(url);
  return { page, context };
}

const BASE = 'http://localhost:8788/';
const ok = m => console.log('  ✓ ' + m);
const errors = [];
await startBroker();
async function P(name, url) {
  const p = await player(name, url);
  p.page.on('pageerror', e => errors.push(name + ': ' + e.message));
  return p;
}
const clip = p => p.page.evaluate(() => navigator.clipboard.readText());
const code = p => p.page.textContent('#roomCode');
const active = (p, s, t = 30000) => p.page.waitForSelector(`#${s}.active`, { timeout: t });
const online = p => p.page.waitForSelector('.screen.active .status[data-state=online]', { timeout: 30000 });
async function create(p, n = 2) { await p.page.click('#btnCreate'); await p.page.click(`#createCount [data-n="${n}"]`); await p.page.click('#formCreate .btn.red'); await active(p, 'lobby'); }
async function invite(p, name, avatar = '🐼') { await p.page.waitForSelector('#dlgInvite[open]'); await p.page.fill('#inviteName', name); await p.page.click(`#inviteAvatars .avatar:has-text("${avatar}")`); await p.page.click('#formInvite .btn.green'); }
async function rollSome(ps, n) {
  let r = 0;
  for (let i = 0; r < n && i < n * 30; i++) {
    for (const p of ps) {
      if (await p.page.isEnabled('#btnRoll')) { await p.page.click('#btnRoll'); r++; await sleep(300); break; }
      const t = p.page.locator('.token.movable').first();
      if (await t.count()) await p.page.keyboard.press(String(+(await t.getAttribute('data-token')) + 1));
    }
    await sleep(250);
  }
  assert.equal(r, n);
}
const board = p => p.page.$$eval('.token', e => e.filter(x => x.style.display !== 'none').map(x => x.getAttribute('transform')).sort().join());
async function inSync(a, b) { for (let i = 0; i < 30; i++) { await sleep(400); if (await board(a) === await board(b)) return; } assert.fail('boards differ'); }

assert.equal(await (await P('x')).page.locator('#btnOnline').count(), 0);
ok('5. Play Online button gone');

// 1: connection to the server drops while the host is in the lobby
const h = await P('Host'); await h.page.fill('#name', 'Eslam'); await create(h);
await h.page.click('#btnCopy');
const link = await clip(h);
assert.equal(link, `${BASE}?room=${await code(h)}`);
ok('6. copy gives only the link: ' + link);
stopBroker(); await sleep(3000); await startBroker(); await sleep(6000); await online(h);
const g = await P('Guest', link);
await g.page.waitForSelector('#dlgInvite[open]');
assert.equal(await g.page.isVisible('#lobby'), false);
await invite(g, 'Mona'); await active(g, 'lobby');
await h.page.waitForSelector('.slot:has-text("Mona")');
await g.page.waitForSelector('.slot:has-text("Eslam")');
ok('1. room survives a server drop; 7. link asks name and icon first, then joins');
await g.page.click('#btnReady'); await h.page.click('#btnStart:not([disabled])'); await active(h, 'game'); await active(g, 'game');
await rollSome([h, g], 6); await inSync(h, g);
stopBroker(); await sleep(3000); await startBroker(); await sleep(5000);
await online(h); await online(g); await rollSome([h, g], 4); await inSync(h, g);
ok('1. same drop mid-game: reconnects and play continues');

// 2: leave and come back
for (const [who, other] of [[g, h], [h, g]]) {
  await who.page.click('#game .btnLeave'); await who.page.click('#btnKeepSeat'); await active(who, 'menu');
  await sleep(1500);
  assert.equal(await other.page.isVisible('#game.active'), true);
  await who.page.click('#btnRejoin'); await active(who, 'game'); await inSync(h, g);
}
ok('2. host and guest can go to the menu and return');
await h.page.goBack(); await active(h, 'menu'); await h.page.click('#btnRejoin'); await active(h, 'game');
ok('2. phone Back button keeps the seat');
await g.page.reload(); await active(g, 'game'); await online(g);
await h.page.reload(); await active(h, 'game', 45000); await online(h); await sleep(3000); await online(g);
await rollSome([h, g], 4); await inSync(h, g);
ok('2. reload of either phone returns to the seat');
await g.page.goto('about:blank'); await g.page.goto(BASE); await active(g, 'game');
ok('2. closing the page and opening the site again returns to the game');

// 3
for (const e of ['🤦🏻‍♀️', '❤️', '😘', '💃🏻']) {
  await h.page.click('#btnEmoji'); await h.page.click(`.emo:text-is("${e}")`);
  await g.page.waitForSelector(`.reaction .big:text-is("${e}")`, { timeout: 5000 });
  await sleep(1400);
}
ok('3. all four reactions reach the friend');
await h.page.click('#game .btnLeave'); await h.page.click('#btnForfeit'); await active(g, 'menu');
ok('host leaving for good closes the room');

// 4: friend room
const a = await P('A'); await a.page.fill('#name', 'Eslam');
await a.page.fill('#friendName', 'Ahmed and me'); await a.page.click('#friendShare');
const flink = await clip(a);
assert.equal(flink, BASE + '?friend=ahmedandme');
await a.page.click('#formFriend .btn.red'); await active(a, 'lobby');
const b = await P('B', flink); await invite(b, 'Ahmed', '🦁');
await active(a, 'game'); await active(b, 'game');
await rollSome([a, b], 6); await inSync(a, b);
ok('4. friend room: private name + link, starts by itself');
// friend comes back from a different browser (new identity) while the old one is gone
await b.context.close(); await sleep(14000);
const b2 = await P('B2', flink); await invite(b2, 'Somebody'); await active(b2, 'game'); await inSync(a, b2);
ok('4. friend can return from another browser and takes the same seat');
await a.page.click('#game .btnLeave'); await a.page.click('#btnForfeit'); await active(b2, 'menu');
await b2.page.click('#formFriend .btn.red'); await active(b2, 'lobby');
await a.page.click('#formFriend .btn.red'); await active(a, 'game'); await active(b2, 'game');
ok('4. same name works again next time, whoever arrives first');

// 4-player code room still works
const f = [await P('1'), await P('2'), await P('3'), await P('4')];
await create(f[0], 4); const c = await code(f[0]);
for (const p of f.slice(1)) { await p.page.click('#btnJoin'); await p.page.fill('#code', c); await p.page.click('#formJoin .btn.green'); await active(p, 'lobby'); await p.page.click('#btnReady'); }
await f[0].page.click('#btnStart:not([disabled])'); for (const p of f) await active(p, 'game');
await rollSome(f, 12); await inSync(f[0], f[3]);
ok('four-player room still works');
assert.deepEqual(errors, []);
console.log('ALL PASSED'); process.exit(0);
