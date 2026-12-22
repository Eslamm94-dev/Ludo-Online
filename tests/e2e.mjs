// Drives real browsers (one isolated context per player) through the whole game.
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { chromium, devices } from 'playwright';
import { startServer, SHIM, asUser } from './devserver.mjs';

const BASE = 'http://localhost:8787/ludo/';
const SHOTS = process.env.SHOTS || 'shots';
mkdirSync(SHOTS, { recursive: true });
const server = await startServer();
const db = (q, p) => server.pool.query(q, p).then(r => r.rows);
const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
const problems = [];
const ok = m => console.log('  ✓ ' + m);
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function player(name, opts = { viewport: { width: 1366, height: 768 } }) {
  const context = await browser.newContext(opts);
  await context.route('**/vendor/supabase.js', r => r.fulfill({ contentType: 'text/javascript', body: SHIM }));
  await context.route('**/js/config.js', r => r.fulfill({ contentType: 'text/javascript', body: "export const SUPABASE_URL='http://test';export const SUPABASE_KEY='test';" }));
  const page = await context.newPage();
  page.on('pageerror', e => problems.push(name + ': ' + e.message));
  page.on('console', m => { if (m.type() === 'error' && !/ERR_INTERNET_DISCONNECTED|Failed to load resource/.test(m.text())) problems.push(name + ': ' + m.text()); });
  page.on('dialog', d => d.accept());
  await page.goto(BASE);
  await page.fill('#name', name);
  return { name, page, context, uid: () => page.evaluate(() => localStorage.getItem('ludo-auth-test')) };
}
async function createRoom(p, max) {
  await p.page.click('#btnCreate');
  await p.page.click(`#createCount [data-n="${max}"]`);
  await p.page.click('#formCreate .btn.red');
  await p.page.waitForFunction(() => /^[A-Z2-9]{5}$/.test(document.querySelector('#roomCode').textContent));
  return p.page.textContent('#roomCode');
}
async function join(p, code) {
  await p.page.click('#btnJoin');
  await p.page.fill('#code', code.toLowerCase());
  await p.page.click('#formJoin .btn.green');
  await p.page.waitForSelector('#lobby.active');
}
const room = code => db('select * from rooms where code=$1', [code]).then(r => r[0]);
const tokensOnScreen = p => p.page.$$eval('.token', els => els.filter(e => e.style.display !== 'none').map(e => e.getAttribute('transform')).sort());
async function inSync(players, label) {
  for (let i = 0; i < 40; i++) {
    await sleep(250);
    const all = await Promise.all(players.map(tokensOnScreen));
    if (all.every(a => JSON.stringify(a) === JSON.stringify(all[0]))) return;
  }
  assert.fail('screens differ: ' + label);
}
// Play whatever the current player can do, through the UI.
async function takeTurns(code, players, count) {
  const byUid = new Map();
  for (const p of players) byUid.set(await p.uid(), p);
  let done = 0;
  for (let guard = 0; done < count && guard < count * 40; guard++) {
    const r = await room(code);
    if (r.status !== 'playing') break;
    const [cur] = await db('select user_id from players where room_id=$1 and seat=$2', [r.id, r.state.turn]);
    const p = byUid.get(cur.user_id);
    if (r.state.phase === 'roll') {
      if (await p.page.isEnabled('#btnRoll')) { await p.page.click('#btnRoll'); done++; await sleep(300); }
    } else if (await p.page.locator('.token.movable').count()) {
      await p.page.keyboard.press(String(r.state.valid[0] + 1));
    }
    await sleep(250);
  }
  return done;
}
const overflow = p => p.page.evaluate(() => [...document.querySelectorAll('.screen.active, html')].some(e => e.scrollWidth > e.clientWidth + 1));
async function fits(p, label) {
  const bad = await p.page.evaluate(() => ['#boardHost .board', '#die', '#btnRoll', '#btnEmoji'].filter(s => {
    const b = document.querySelector(s).getBoundingClientRect();
    return b.left < 0 || b.top < 0 || b.right > innerWidth + 1 || b.bottom > innerHeight + 1 || b.width < 30;
  }));
  assert.deepEqual(bad, [], 'off screen on ' + label);
  assert.equal(await overflow(p), false, 'horizontal scroll on ' + label);
}

console.log('1. Two players');
const ana = await player('Ana');
const ben = await player('Ben', devices['iPhone 13']);
await ana.page.screenshot({ path: `${SHOTS}/01-menu.png` });
const code = await createRoom(ana, 4);
await join(ben, code);
await ana.page.waitForSelector('.slot:not(.empty) >> nth=1');
assert.equal(await ana.page.isEnabled('#btnStart'), false);
await ben.page.click('#btnReady');
await ana.page.waitForSelector('#btnStart:not([disabled])');
await ana.page.screenshot({ path: `${SHOTS}/02-lobby.png` });
await ana.page.click('#btnStart');
for (const p of [ana, ben]) await p.page.waitForSelector('#game.active');
ok('create, join by code, ready, host start');

const r0 = await room(code);
const [ua, ub] = [await ana.uid(), await ben.uid()];
const call = (uid, sql, args) => asUser(uid, sql, args);
await assert.rejects(call(ub, 'select roll_dice($1,$2)', [r0.id, 0]), /not your turn/);
await assert.rejects(call(ua, 'select move_token($1,0,$2)', [r0.id, 0]), /cannot move/);
await assert.rejects(call(ua, 'select roll_dice($1,$2)', [r0.id, 99]), /STALE/);
await assert.rejects(call(ua, 'update rooms set state = null', []), /permission denied/);
await assert.rejects(call(ua, 'select * from players', []), /permission denied/);
await assert.rejects(call(ua, 'select ludo_save($1,$2)', [r0.id, {}]), /permission denied/);
await assert.rejects(call(ua, 'select ludo_die()', []), /permission denied/);
await assert.rejects(call(crypto.randomUUID(), 'select sync_room($1)', [r0.id]), /not in this room/);
assert.equal((await call(crypto.randomUUID(), 'select id from rooms', [])).length, 0);
ok('cheating attempts rejected (wrong turn, illegal move, replay, direct writes, outsiders)');

assert.equal(await takeTurns(code, [ana, ben], 14), 14);
await inSync([ana, ben], 'two players');
ok('14 dice rolls played through the UI; both boards identical');

await ana.page.fill('#chatInput', 'hello <img src=x onerror=alert(1)>');
await ana.page.press('#chatInput', 'Enter');
await ben.page.waitForSelector('#unread:not([hidden])');
await ben.page.click('#btnChat');
await ben.page.waitForSelector('.msg:has-text("hello <img")');
assert.equal(await ben.page.locator('.msg img').count(), 0);
await ben.page.click('.chip:has-text("Nice move!")');
await ana.page.waitForSelector('.msg:has-text("Nice move!")');
await ben.page.screenshot({ path: `${SHOTS}/03-phone-chat.png` });
await ben.page.click('#btnCloseChat');
await sleep(700);
await assert.rejects((async () => { for (let i = 0; i < 8; i++) { await call(ua, 'select send_chat($1,$2)', [r0.id, 'spam' + i]); await sleep(650); } })(), /Slow down/);
ok('chat both ways, unread badge, HTML shown as text, spam blocked');

await ana.page.click('#btnEmoji');
await ana.page.click('.emo:has-text("🔥")');
for (const p of [ana, ben]) await p.page.waitForSelector('.reaction .who:has-text("Ana")');
await sleep(500);
await ben.page.screenshot({ path: `${SHOTS}/04-phone-reaction.png` });
await sleep(3300);
assert.equal(await ben.page.locator('.reaction').count(), 0);
ok('reaction appears for everyone with sender name, then disappears');

await ben.context.setOffline(true);
await ben.page.waitForSelector('#game .status[data-state=offline]', { timeout: 10000 });
await ana.page.waitForSelector('.pcard:has-text("Ben") small:has-text("Offline")', { timeout: 20000 });
await ben.context.setOffline(false);
await ben.page.waitForSelector('#game .status[data-state=online]', { timeout: 10000 });
await ben.page.reload();
await ben.page.waitForSelector('#game.active', { timeout: 10000 });
await inSync([ana, ben], 'after reload');
ok('offline shown to both, connection recovers, page reload rejoins the same seat');

await db("update rooms set turn_at = now() - interval '31 seconds' where code=$1", [code]);
const before = (await room(code)).state.seq;
await sleep(3500);
assert.ok((await room(code)).state.seq > before);
ok('idle turn is played automatically after 30s');

await db(`update rooms set state = state || '{"tokens":[[56,56,56,55],[-1,-1,-1,-1],[10,-1,-1,-1],[-1,-1,-1,-1]],"turn":0,"phase":"move","die":1,"valid":[3],"sixes":0}'::jsonb, turn_at=now(), version=version+1 where code=$1`, [code]);
for (const p of [ana, ben]) await p.page.waitForSelector('#dlgResults[open]', { timeout: 15000 });
assert.match(await ben.page.textContent('#winner'), /Ana wins/);
await sleep(900);
await ana.page.screenshot({ path: `${SHOTS}/05-results.png` });
await ana.page.click('#btnAgain');
await ben.page.waitForSelector('#btnAgain:has-text("1/2")');
await ben.page.click('#btnAgain');
for (const p of [ana, ben]) await p.page.waitForSelector('#dlgResults:not([open])', { state: 'attached' });
assert.equal((await room(code)).status, 'playing');
ok('win detected, rankings shown, rematch starts when both agree');
await ben.page.click('#game .btnLeave');
await ana.page.waitForSelector('#dlgResults[open]', { timeout: 15000 });
ok('a player leaving ends a two-player game');
await ana.context.close(); await ben.context.close();

console.log('2. Four players');
const four = [await player('P1'), await player('P2', devices['iPhone 13']), await player('P3', devices['iPad (gen 7)']), await player('P4', devices['Pixel 7'])];
const c4 = await createRoom(four[0], 4);
for (const p of four.slice(1)) { await join(p, c4); await p.page.click('#btnReady'); }
const late = await player('Late');
await late.page.click('#btnJoin'); await late.page.fill('#code', c4); await late.page.click('#formJoin .btn.green');
await late.page.waitForSelector('.toast.bad:has-text("full")');
await late.context.close();
await four[0].page.click('#btnStart');
for (const p of four) await p.page.waitForSelector('#game.active');
assert.equal(await takeTurns(c4, four, 24), 24);
await inSync(four, 'four players');
ok('four players, fifth refused, 24 rolls, all four boards identical');
// put tokens around the board so screenshots and captures are meaningful
await db(`update rooms set state = state || '{"tokens":[[5,20,-1,53],[3,30,56,-1],[11,11,-1,-1],[45,-1,2,-1]],"turn":0,"phase":"roll","die":null,"valid":[],"sixes":0}'::jsonb, turn_at=now(), version=version+1 where code=$1`, [c4]);
await inSync(four, 'injected');
await sleep(1500);
for (const p of four.slice(1)) await p.page.evaluate(() => document.querySelector('#toasts').replaceChildren());
for (const [i, label] of [[0, 'desktop'], [1, 'iphone'], [2, 'tablet'], [3, 'pixel']]) {
  await fits(four[i], label);
  await four[i].page.screenshot({ path: `${SHOTS}/06-game-${label}.png` });
}
for (const [w, h] of [[320, 568], [844, 390], [900, 600], [1920, 1080]]) {
  await four[1].page.setViewportSize({ width: w, height: h });
  await sleep(300);
  await four[1].page.screenshot({ path: `${SHOTS}/07-size-${w}x${h}.png` });
  const wide = await four[1].page.evaluate(() => [...document.querySelectorAll('#game, #game *, html')].filter(e => e.getBoundingClientRect().right > innerWidth + 1 || e.scrollWidth > e.clientWidth + 1).map(e => [e.tagName, e.id, e.getAttribute('class'), Math.round(e.getBoundingClientRect().right), e.scrollWidth, e.clientWidth].join(':')).slice(0, 12));
  if (await overflow(four[1])) console.log(wide);
  await fits(four[1], `${w}x${h}`);
  await four[1].page.screenshot({ path: `${SHOTS}/07-size-${w}x${h}.png` });
}
ok('board and controls fit at phone, tablet, landscape and desktop sizes, no sideways scroll');
await four[3].page.click('#game .btnLeave');
await four[0].page.waitForSelector('.pcard:has-text("P4") small:has-text("Left")', { timeout: 10000 });
assert.equal((await room(c4)).status, 'playing');
ok('one of four leaving: the other three keep playing');
for (const p of four) await p.context.close();

console.log('3. Random matchmaking and local play');
const x = await player('Xia'), y = await player('Yo');
for (const p of [x, y]) { await p.page.click('#btnOnline'); await p.page.click('#formQuick .btn.blue'); await sleep(800); }
for (const p of [x, y]) await p.page.waitForSelector('#game.active', { timeout: 10000 });
ok('two strangers matched and started automatically');
await x.context.close(); await y.context.close();

const solo = await player('Solo', devices['iPhone 13']);
await solo.page.click('#btnLocal');
await solo.page.click('#formLocal .btn.yellow');
await solo.page.waitForSelector('#game.active');
let rolls = 0;
for (let i = 0; i < 200 && rolls < 15; i++) {
  if (await solo.page.isEnabled('#btnRoll')) { await solo.page.click('#btnRoll'); rolls++; }
  else {
    const t = solo.page.locator('.token.movable').first();
    if (await t.count()) { const b = await t.boundingBox(); await solo.page.touchscreen.tap(b.x + b.width / 2, b.y + b.height / 2); }
  }
  await sleep(350);
}
assert.equal(rolls, 15);
ok('local pass-and-play: 15 rolls with touch taps');

console.log('4. Sound');
const peaks = await solo.page.evaluate(async () => {
  const a = await import('./js/audio.js'); const out = {};
  for (const n of Object.keys(a.SFX)) out[n] = +(await a.renderForTest(n)).toFixed(2);
  return out;
});
console.log('   peak levels', JSON.stringify(peaks));
for (const [n, v] of Object.entries(peaks)) assert.ok(v > 0.03 && v <= 1, n + ' silent or clipping');
ok('every effect renders audibly without clipping');

assert.deepEqual(problems, []);
console.log('ALL END-TO-END CHECKS PASSED (no browser errors)');
await browser.close(); await server.close();
