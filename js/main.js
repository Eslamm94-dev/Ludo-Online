// Screens and user interaction. Game decisions come from a session (net.js).
import { Online, LocalSession, savedRoom } from './net.js';
import { cleanRoomName, isFriend } from './peer.js';
import { Board, COLORS } from './board.js';
import * as audio from './audio.js';
import * as fx from './fx.js';

const $ = id => document.getElementById(id);
const make = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };
const AVATARS = ['🦊', '🐼', '🐸', '🦁', '🐵', '🐯', '🐨', '🦄', '🦆', '🐧', '🤖', '👻'];
const QUICK = ['Good luck!', 'Nice move!', 'Oops!', "Let's go!"];
const TAUNTS = ['{a} bonked {b} back to base! 🔨', '{a} sent {b} packing! 🧳', 'Bye bye, {b}! Love, {a} 👋', '{b} got a free trip home, courtesy of {a} 🚕', '{a} has no mercy. Sorry, {b}! 😈'];
const wait = ms => new Promise(r => setTimeout(r, ms));
const store = {
  get: (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } },
  set: (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} },
};

const profile = store.get('ludo-profile', { name: 'Player' + Math.floor(Math.random() * 900 + 100), avatar: AVATARS[Math.floor(Math.random() * AVATARS.length)] });
if (profile.avatar === '🐙') profile.avatar = '🦆';
let session = null, snap = null, board = null;
let parked = false, shownSeq = 0, shownGame = -1, shownState = null, animating = false, pending = false, unread = 0, autoMoved = -1, turnShown = null, resultsShown = -1, turnAge = 0, snapAt = 0;

function show(screen) {
  document.querySelectorAll('.screen').forEach(s => s.classList.toggle('active', s.id === screen));
  document.body.dataset.screen = screen;
}
const error = e => { fx.toast(e.message || String(e), 'bad'); audio.play('oops'); };
async function guard(btn, fn) {
  if (btn.disabled) return;
  btn.disabled = true;
  try { await fn(); } catch (e) { error(e); } finally { btn.disabled = false; }
}

/* ---------- profile and menu ---------- */
function setName(v) {
  profile.name = v.trim().slice(0, 16) || 'Player';
  store.set('ludo-profile', profile);
}
function markAvatar() {
  document.querySelectorAll('.avatar').forEach(b => b.setAttribute('aria-pressed', b.textContent === profile.avatar));
}
for (const host of ['avatars', 'inviteAvatars']) for (const a of AVATARS) {
  const b = make('button', 'avatar', a);
  b.type = 'button'; b.setAttribute('aria-label', 'Avatar ' + a);
  b.onclick = () => { profile.avatar = a; store.set('ludo-profile', profile); markAvatar(); };
  $(host).append(b);
}
markAvatar();

// Favourite color (seat number). If a friend already has it, you get another one.
if (![0, 1, 2, 3].includes(profile.color)) profile.color = 0;
function colorButton(seat, onPick) {
  const b = make('button', 'swatch');
  b.type = 'button'; b.dataset.seat = seat; b.style.setProperty('--c', COLORS[seat].main);
  b.setAttribute('aria-label', COLORS[seat].name); b.title = COLORS[seat].name;
  b.onclick = () => onPick(seat);
  return b;
}
const markColor = () => document.querySelectorAll('#colors .swatch, #inviteColors .swatch').forEach(b => b.setAttribute('aria-pressed', +b.dataset.seat === profile.color));
const pickColor = seat => { profile.color = seat; store.set('ludo-profile', profile); markColor(); };
for (const host of ['colors', 'inviteColors']) $(host).append(...[0, 1, 2, 3].map(s => colorButton(s, pickColor)));
markColor();
$('name').value = profile.name;
$('name').oninput = () => setName($('name').value);

const chosen = id => +$(id).querySelector('[aria-pressed=true]').dataset.n;
document.querySelectorAll('.seg').forEach(seg => seg.addEventListener('click', e => {
  const b = e.target.closest('button'); if (!b) return;
  seg.querySelectorAll('button').forEach(x => x.setAttribute('aria-pressed', x === b));
  if (seg.id === 'localCount') renderLocalNames();
}));
function renderLocalNames() {
  const n = chosen('localCount');
  const seats = (n === 2 ? [0, 2] : n === 3 ? [0, 1, 2] : [0, 1, 2, 3]).map(s => (s + profile.color) % 4); // player 1 gets their color
  const old = [...$('localNames').querySelectorAll('input')].map(i => i.value);
  $('localNames').replaceChildren(...seats.map((seat, i) => {
    const inp = make('input'); inp.maxLength = 16; inp.dataset.seat = seat;
    inp.value = old[i] || (i === 0 ? profile.name : 'Player ' + (i + 1));
    inp.style.borderColor = COLORS[seat].main;
    inp.setAttribute('aria-label', COLORS[seat].name + ' player name');
    return inp;
  }));
}
const open = id => $(id).showModal();
document.querySelectorAll('dialog [data-close]').forEach(b => b.onclick = () => b.closest('dialog').close());

$('btnRejoin').onclick = e => {
  if (session && parked) return unpark();
  guard(e.currentTarget, async () => {
    const s = await Online.resume();
    if (s) { fx.toast('Welcome back!'); await begin(s); }
    else { refreshRejoinButton(); throw new Error('That room is no longer active.'); }
  });
};
$('btnCreate').onclick = () => open('dlgCreate');
$('btnJoin').onclick = () => open('dlgJoin');
$('btnLocal').onclick = () => { renderLocalNames(); open('dlgLocal'); };
const waiting = () => fx.toast('Looking for the room… ask your friend to keep the game open');
const enter = (dlg, make_) => async e => { e.preventDefault(); guard(e.submitter, async () => { const s = await make_(); $(dlg).close(); await begin(s); }); };
$('formCreate').onsubmit = enter('dlgCreate', () => startRoom(() => Online.create(profile, chosen('createCount'))));
$('formJoin').onsubmit = enter('dlgJoin', () => startRoom(() => Online.join(profile, $('code').value, waiting)));

// Leaving a parked room for another one quits it properly first.
async function startRoom(open_) {
  if (session) { const old = session; session = null; parked = false; await old.leave().catch(() => old.close()); }
  return open_();
}

/* ---------- friend room and invite links ---------- */
const inviteLink = code => {
  const url = new URL(location.href); url.search = ''; url.hash = '';
  const me = new URLSearchParams(location.search).get('player');
  if (me) url.searchParams.set('player', me);
  url.searchParams.set(isFriend(code) ? 'friend' : 'room', isFriend(code) ? code.slice(2) : code);
  return url.href;
};
// Copies the link and nothing else.
async function copyLink(link) {
  try { await navigator.clipboard.writeText(link); }
  catch {
    const ta = make('textarea'); ta.value = link; ta.style.cssText = 'position:fixed;opacity:0';
    (document.querySelector('dialog[open]') || document.body).append(ta);
    ta.select(); document.execCommand('copy'); ta.remove();
  }
  fx.toast('Link copied!');
}
function friendWord() {
  const word = cleanRoomName($('friendName').value);
  if (word.length < 3) { error(new Error('Type a room name first (3+ English letters or numbers).')); return null; }
  $('friendName').value = word; store.set('ludo-friend', word);
  return word;
}
$('friendName').value = store.get('ludo-friend', '');
$('friendShare').onclick = () => { const w = friendWord(); if (w) copyLink(inviteLink('f-' + w)); };
$('formFriend').onsubmit = e => {
  e.preventDefault();
  const word = friendWord();
  if (!word) return;
  if (parked && snap?.room.code === 'f-' + word) return unpark();
  guard(e.submitter, async () => begin(await startRoom(() => Online.friend(profile, word))));
};

const params = new URLSearchParams(location.search);
const invite = params.get('friend') ? { friend: cleanRoomName(params.get('friend')) } : params.get('room') ? { room: params.get('room').trim().toUpperCase() } : null;
function askWhoYouAre() {
  $('inviteName').value = /^Player\d*$/.test(profile.name) ? '' : profile.name;
  $('inviteInfo').textContent = invite.friend ? `Friend room “${invite.friend}”` : `Room ${invite.room}`;
  markAvatar();
  open('dlgInvite');
}
$('formInvite').onsubmit = e => {
  e.preventDefault();
  setName($('inviteName').value); $('name').value = profile.name;
  if (invite.friend) { $('friendName').value = invite.friend; store.set('ludo-friend', invite.friend); }
  guard(e.submitter, async () => {
    const s = await startRoom(() => invite.friend ? Online.friend(profile, invite.friend) : Online.join(profile, invite.room, waiting));
    $('dlgInvite').close();
    await begin(s);
  });
};

$('formLocal').onsubmit = e => {
  e.preventDefault(); $('dlgLocal').close();
  if (session) session.leave().catch(() => {});
  session = null;
  begin(new LocalSession([...$('localNames').querySelectorAll('input')].map((inp, i) => ({
    seat: +inp.dataset.seat, nickname: inp.value.trim() || 'Player ' + (i + 1), avatar: i === 0 ? profile.avatar : AVATARS[(AVATARS.indexOf(profile.avatar) + i * 3) % AVATARS.length],
  }))));
};

/* ---------- settings ---------- */
document.querySelectorAll('.btnSettings').forEach(b => b.onclick = () => open('dlgSettings'));
function syncAudioUI() {
  $('volMusic').value = audio.settings.music; $('volSfx').value = audio.settings.sfx;
  document.querySelectorAll('.btnMute').forEach(b => { b.textContent = audio.settings.muted ? '🔇' : '🔊'; b.setAttribute('aria-label', audio.settings.muted ? 'Unmute' : 'Mute'); });
}
$('volMusic').oninput = e => audio.apply({ music: +e.target.value });
$('volSfx').oninput = e => { audio.apply({ sfx: +e.target.value }); audio.play('click'); };
document.querySelectorAll('.btnMute').forEach(b => b.onclick = () => { audio.unlock(); audio.apply({ muted: !audio.settings.muted }); syncAudioUI(); });
syncAudioUI();
addEventListener('pointerdown', audio.unlock);
addEventListener('keydown', audio.unlock);
addEventListener('click', e => { if (e.target.closest('button')) audio.play('click'); });

/* ---------- session lifecycle ---------- */
function begin(s) {
  session?.close();
  session = s; snap = null; parked = false;
  if (history.state?.room !== true) history.pushState({ room: true }, ''); shownGame = -1; shownState = null; animating = false; pending = false; unread = 0; resultsShown = -1;
  delete $('slots').dataset.key; delete $('players').dataset.key;
  $('messages').replaceChildren(); $('reactions').replaceChildren(); setUnread(0); toggleChat(false);
  document.body.classList.toggle('local', !s.online);
  setStatus(s.online ? 'connecting' : 'local');
  s.start(onSnapshot, status => {
    if (session !== s) return;
    if (status === 'gone') { error(new Error('The room has closed')); toMenu(); }
    else if (status === 'moved') rejoinFriend(snap.room.code);
    else setStatus(status);
  });
}
function setStatus(st) {
  const label = { online: '● Connected', offline: '● Reconnecting…', connecting: '● Connecting…', local: '● Local game' }[st];
  document.querySelectorAll('.status').forEach(n => { n.textContent = label; n.dataset.state = st; });
}
// The friend became the room's referee while we were away: join them.
async function rejoinFriend(code) {
  session = null;
  try { await begin(await Online.friend(profile, code.slice(2))); }
  catch (e) { error(e); toMenu(); }
}
function refreshRejoinButton() {
  const code = session && parked ? snap?.room.code : savedRoom()?.code;
  $('btnRejoin').hidden = !code;
  if (code) $('btnRejoin').textContent = code === 'LOCAL' ? '↩️ Return to Game' : `↩️ Return to Room ${isFriend(code) ? code.slice(2) : code}`;
}
function closeDialogs() { document.querySelectorAll('dialog[open]').forEach(d => d.close()); }
function toMenu() {
  session?.close(); session = null; snap = null; parked = false;
  closeDialogs(); $('reactions').replaceChildren();
  refreshRejoinButton();
  show('menu');
}
// Go to the menu but stay connected, so the room stays alive and you can return.
function park() {
  if (!session || parked) return;
  parked = true;
  closeDialogs(); toggleChat(false); $('reactions').replaceChildren();
  refreshRejoinButton();
  show('menu');
}
function unpark() {
  parked = false; shownGame = -1; resultsShown = -1;
  if (history.state?.room !== true) history.pushState({ room: true }, '');
  onSnapshot({ ...snap, messages: [], reactions: [] });
}
addEventListener('popstate', park); // the phone's Back button keeps your seat too
async function leave() {
  const s = session;
  if (!s) return toMenu();
  try { await s.leave(); } catch { s.close(); }
  toMenu();
}
document.querySelectorAll('.btnLeave').forEach(b => b.onclick = () => {
  if (!session?.online) { leave(); return; }
  const hosting = snap?.room.host === snap?.me;
  $('leaveMsg').textContent = 'Keep your seat to come back any time.' + (hosting ? ' Your phone runs this room, so leaving closes it for everyone.' : ' Leave gives up your seat.');
  open('dlgLeave');
});
$('btnKeepSeat').onclick = park;
$('btnForfeit').onclick = () => { $('dlgLeave').close(); leave(); };

function onSnapshot(s) {
  if (!session) return;
  const first = !snap;
  snap = s; turnAge = s.room.turnAge || 0; snapAt = Date.now();
  addMessages(s.messages, first);
  if (parked) return;
  for (const r of s.reactions) { fx.react(r.emoji, r.nickname, COLORS[r.seat].dark); audio.play('emoji'); }
  if (s.room.status === 'lobby') { show('lobby'); renderLobby(); return; }
  if (s.room.game !== shownGame) startBoard();
  renderGame();
  pump();
}

function replaceIfChanged(host, nodes) {
  const key = nodes.map(n => n.outerHTML.replace(' current', '')).join('');
  if (host.dataset.key === key) return;
  host.dataset.key = key;
  host.replaceChildren(...nodes);
}

/* ---------- lobby ---------- */
function renderLobby() {
  const { room, players, me } = snap, mine = players.find(p => p.userId === me), host = room.host === me;
  const friend = isFriend(room.code);
  $('codeLabel').textContent = friend ? 'Friend room' : 'Room code';
  $('roomCode').textContent = friend ? room.code.slice(2) : room.code;
  $('btnWhatsApp').href = `https://wa.me/?text=${encodeURIComponent(inviteLink(room.code))}`;
  $('lobbyInfo').textContent = friend ? 'Waiting for your friend to open your link or type the same room name. The game starts by itself.'
    : room.maxPlayers === 2 ? (players.length < 2 ? 'Send the link to your friend!' : 'Friend joined! Ready up and play.')
    : `${players.length}/${room.maxPlayers} friends in room. Share the link!`;
  if (host) $('lobbyInfo').textContent += ' Your phone runs the room, so come back here after sending.';
  const duelSeats = players.map(p => p.seat);
  if (duelSeats.length < 2) duelSeats.push(((duelSeats[0] ?? 0) + 2) % 4);
  duelSeats.sort((a, b) => a - b);
  $('slots').classList.toggle('duel', room.maxPlayers === 2);
  const makeSlot = seat => {
    const p = players.find(x => x.seat === seat), c = COLORS[seat];
    const d = make('button', 'slot' + (p ? '' : ' empty'));
    d.type = 'button'; d.style.setProperty('--c', c.main);
    d.append(make('span', 'face', p ? p.avatar : '＋'), make('b', '', p ? p.nickname + (p.userId === me ? ' (you)' : '') : c.name));
    d.append(make('small', '', p ? (!p.online ? '⚠️ Offline' : p.userId === room.host ? '👑 Host' : p.ready ? '✅ Ready' : '⏳ Not ready') : 'Tap to take color'));
    d.disabled = !!p;
    d.onclick = () => session.seat(seat).catch(error);
    return d;
  };
  const nodes = room.maxPlayers === 2
    ? [makeSlot(duelSeats[0]), make('div', 'vs-pill', 'VS'), makeSlot(duelSeats[1])]
    : [0, 1, 2, 3].map(makeSlot);
  replaceIfChanged($('slots'), nodes);
  // Two-player rooms show only two seats, so offer all four colors underneath.
  $('lobbyColors').hidden = room.maxPlayers !== 2;
  replaceIfChanged($('lobbyColors'), [0, 1, 2, 3].map(seat => {
    const b = colorButton(seat, () => session.seat(seat).then(() => pickColor(seat)).catch(error));
    b.setAttribute('aria-pressed', mine?.seat === seat);
    b.disabled = players.some(p => p.seat === seat && p.userId !== me);
    return b;
  }));
  $('btnReady').hidden = host;
  $('btnReady').textContent = mine?.ready ? 'Not ready' : "I'm ready!";
  $('btnStart').hidden = !host || friend;
  if (friend) $('btnReady').hidden = true;
  const can = players.length >= 2 && players.every(p => p.userId === room.host || p.ready);
  $('btnStart').disabled = !can;
  $('btnStart').textContent = players.length < 2 ? 'Waiting for players…' : can ? 'Start game 🚀' : 'Waiting for ready…';
}
$('btnReady').onclick = e => guard(e.currentTarget, () => session.ready(!snap.players.find(p => p.userId === snap.me).ready));
$('btnStart').onclick = async () => { $('btnStart').disabled = true; try { await session.startGame(); } catch (e) { error(e); renderLobby(); } };
$('btnCopy').onclick = () => copyLink(inviteLink(snap.room.code));

/* ---------- game ---------- */
function startBoard() {
  shownGame = snap.room.game;
  board = new Board($('boardHost'), pick);
  // Joining or reconnecting mid-game shows the current position without replaying old moves.
  shownState = structuredClone(snap.room.state);
  shownSeq = shownState.seq;
  animating = false; turnShown = null; autoMoved = -1;
  board.layout(shownState.tokens, shownState.seats);
  setDie(1, false);
  $('dlgResults').close();
  show('game');
  if (shownState.seq === 0) fx.banner('Game on! 🎲', '#7b2cbf');
}
const who = seat => snap.players.find(p => p.seat === seat) || { nickname: COLORS[seat].name, avatar: '👤', online: false };

// Plays new events one by one, then settles on the authoritative state.
async function pump() {
  if (animating || !snap?.room.state) return;
  if (parked) return;
  animating = true;
  const game = shownGame;
  renderGame();
  while (snap && shownGame === game && !parked) {
    const state = snap.room.state;
    const events = state.events.filter(e => e.seq > shownSeq);
    if (!events.length) break;
    const ev = events[0];
    if (ev.seq > shownSeq + 1) board.layout(state.tokens, state.seats); // missed some: snap forward
    shownSeq = ev.seq;
    await playEvent(ev);
  }
  if (parked) animating = false;
  else if (snap && shownGame === game) {
    shownState = structuredClone(snap.room.state);
    board.layout(shownState.tokens, shownState.seats);
    animating = false;
    renderGame();
    settle();
  }
}
async function playEvent(ev) {
  const p = ev.seat != null ? who(ev.seat) : null;
  if (ev.type === 'roll') {
    board.highlight(ev.seat, [], 0);
    renderTurn(ev.seat);
    await rollDice(ev.die);
  } else if (ev.type === 'move') {
    board.highlight(ev.seat, [], 0);
    await board.animateMove(ev, audio.play);
    if (ev.captures.length) {
      const line = TAUNTS[ev.seq % TAUNTS.length].replace('{a}', p.nickname).replace('{b}', who(ev.captures[0].seat).nickname);
      fx.toast(line, 'fun');
    }
  } else if (ev.type === 'pass') { fx.toast(`${p.nickname}: no move for a ${ev.die}`); audio.play('oops'); await wait(500); }
  else if (ev.type === 'forfeit') { fx.toast(`Three sixes! ${p.nickname} loses the turn 🙈`); audio.play('oops'); await wait(700); }
  else if (ev.type === 'finish') { fx.banner(`${p.nickname} finished #${ev.place}! 🏁`, COLORS[ev.seat].dark); fx.confetti(); audio.play('win'); await wait(900); }
  else if (ev.type === 'left') { fx.toast(`${COLORS[ev.seat].name} left the game 👋`); await wait(200); }
}

const myTurn = state => snap.players.find(p => p.userId === snap.me)?.seat === state.turn;
function settle() {
  const s = shownState;
  if (snap.room.status === 'finished') return showResults();
  if (turnShown !== s.turn) {
    turnShown = s.turn;
    const mine = myTurn(s);
    fx.banner(session.online && mine ? 'Your turn! 🎯' : `${who(s.turn).nickname}'s turn`, COLORS[s.turn].dark);
    audio.play('turn');
    if (session.online && mine) navigator.vibrate?.(60);
  }
  // Only one distinct move: play it automatically.
  if (s.phase === 'move' && myTurn(s) && autoMoved !== s.seq && new Set(s.valid.map(i => s.tokens[s.turn][i])).size === 1) {
    autoMoved = s.seq;
    const owner = session;
    setTimeout(() => { if (session === owner && shownState?.seq === s.seq && !animating) pick(s.valid[0]); }, 450);
  }
}

async function send(fn) {
  if (pending) return;
  pending = true; renderGame();
  try { await fn(); } catch (e) { error(e); } finally { pending = false; if (snap?.room.state) renderGame(); }
}
function pick(token) {
  if (animating || !shownState || shownState.phase !== 'move' || !myTurn(shownState) || !shownState.valid.includes(token)) return;
  send(() => session.move(token, shownState.seq));
}
function doRoll() {
  if (animating || !shownState || shownState.phase !== 'roll' || !myTurn(shownState) || snap.room.status !== 'playing') return;
  send(() => session.roll(shownState.seq));
}
$('die').onclick = doRoll;
$('btnRoll').onclick = doRoll;
addEventListener('keydown', e => {
  if (document.body.dataset.screen !== 'game' || /INPUT|BUTTON/.test(e.target.tagName) || document.querySelector('dialog[open]')) return;
  if (e.key === ' ') { e.preventDefault(); doRoll(); }
  if (/^[1-4]$/.test(e.key)) pick(+e.key - 1);
});

const FACES = { 1: [0, 0], 2: [0, -90], 3: [-90, 0], 4: [90, 0], 5: [0, 90], 6: [0, 180] };
let spins = 0;
function setDie(v, spin) {
  if (spin) spins += 2;
  const [x, y] = FACES[v];
  $('cube').style.transform = `rotateX(${x + spins * 360}deg) rotateY(${y + spins * 360}deg)`;
  $('die').dataset.value = v;
}
async function rollDice(v) {
  audio.play('dice');
  $('die').classList.add('rolling');
  setDie(v, true);
  await wait(750);
  $('die').classList.remove('rolling');
  audio.play('land');
  await wait(220);
}

function renderTurn(seat) {
  const c = COLORS[seat];
  $('players').dataset.turn = seat;
  $('game').style.setProperty('--turn', c.main);
  $('game').style.setProperty('--turn-dark', c.dark);
  document.querySelectorAll('.pcard').forEach(n => n.classList.toggle('current', +n.dataset.seat === seat));
}
function renderGame() {
  if (!shownState) return;
  const state = shownState, seats = state.seats;
  const cards = seats.map(seat => {
    const p = who(seat), c = COLORS[seat];
    const d = make('div', 'pcard'); d.dataset.seat = seat; d.style.setProperty('--c', c.main);
    const home = state.tokens[seat].filter(x => x === 56).length;
    const place = state.rankings.indexOf(seat);
    const sub = state.left.includes(seat) || p.left ? '🚪 Left' : place >= 0 ? `🏅 #${place + 1}` : `🏠 ${home}/4`;
    const face = make('span', 'face', p.avatar);
    face.append(make('i', p.online ? 'dot on' : 'dot'));
    const info = make('span', 'info');
    info.append(make('b', '', p.nickname), make('small', '', (session.online && !p.online ? 'Offline · ' : '') + sub));
    d.append(face, info);
    return d;
  });
  replaceIfChanged($('players'), cards);
  const turnSeat = animating ? $('players').dataset.turn ?? state.turn : state.turn;
  renderTurn(+turnSeat);
  const mine = myTurn(state), idle = !animating && !pending && snap.room.status === 'playing';
  const canRoll = idle && mine && state.phase === 'roll';
  $('die').classList.toggle('ready', canRoll);
  $('btnRoll').disabled = !canRoll;
  $('btnRoll').textContent = canRoll ? 'ROLL' : idle && mine && state.phase === 'move' ? 'Pick a token' : mine ? '…' : 'Waiting';
  const name = who(state.turn).nickname;
  $('turnText').textContent = snap.room.status === 'finished' ? 'Game over' : mine && session.online ? 'Your turn' : `${name}'s turn`;
  if (!animating) board.highlight(state.turn, idle && mine && state.phase === 'move' ? state.valid : [], state.die);
}
setInterval(() => {
  if (!session?.online || snap?.room.status !== 'playing') { $('clock').textContent = ''; return; }
  const left = Math.ceil(snap.room.turnLimit - turnAge - (Date.now() - snapAt) / 1000);
  $('clock').textContent = left <= 10 && left >= 0 ? `⏰ ${left}s` : '';
}, 500);

/* ---------- results ---------- */
function showResults() {
  const s = shownState, winner = who(s.rankings[0]);
  $('winner').textContent = `${winner.avatar} ${winner.nickname} wins!`;
  $('winner').style.color = COLORS[s.rankings[0]].dark;
  $('ranking').replaceChildren(...s.rankings.map((seat, i) => {
    const li = make('li', '', `${['🥇', '🥈', '🥉', '🎗️'][i]}  ${who(seat).avatar} ${who(seat).nickname}${s.left.includes(seat) ? ' (left)' : ''}`);
    li.style.borderColor = COLORS[seat].main;
    return li;
  }));
  const me = snap.players.find(p => p.userId === snap.me);
  const here = snap.players.filter(p => !p.left && p.online);
  const votes = here.filter(p => p.rematch).length;
  $('btnAgain').disabled = session.online && (me?.rematch || here.length < 2);
  $('btnAgain').textContent = !session.online ? 'Play again 🔁' : here.length < 2 ? 'Opponents left' : me?.rematch ? `Waiting… ${votes}/${here.length}` : `Rematch 🔁${votes ? ` ${votes}/${here.length}` : ''}`;
  if (resultsShown !== shownGame) {
    resultsShown = shownGame;
    $('dlgResults').showModal();
    fx.confetti(260); audio.play('win');
  }
}
$('btnAgain').onclick = () => session.rematch().catch(error);
$('btnMenu').onclick = leave;
$('dlgResults').addEventListener('cancel', e => e.preventDefault());

/* ---------- chat and reactions ---------- */
function addMessages(list, history) {
  if (!list.length) return;
  const box = $('messages'), atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 60;
  for (const m of list) {
    const mine = session.online && m.userId === snap.me;
    const d = make('div', 'msg' + (mine ? ' mine' : ''));
    const head = make('div', 'head');
    const n = make('b', '', `${m.avatar} ${m.nickname}`); n.style.color = COLORS[m.seat].dark;
    head.append(n, make('time', '', new Date(m.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })));
    d.append(head, make('div', 'body', m.body));
    d.style.setProperty('--c', COLORS[m.seat].main);
    box.append(d);
    if (session.online && !mine && !history && !parked) {
      audio.play('chat');
      if (!chatVisible()) { setUnread(unread + 1); fx.toast(`💬 ${m.nickname}: ${m.body.slice(0, 40)}`); }
    }
  }
  while (box.children.length > 100) box.firstChild.remove();
  if (atBottom || history) box.scrollTop = box.scrollHeight;
}
const wide = matchMedia('(min-width: 900px)');
const chatVisible = () => wide.matches || $('chat').classList.contains('open');
function setUnread(n) { unread = n; $('unread').textContent = n > 9 ? '9+' : n; $('unread').hidden = !n; }
function toggleChat(on) {
  $('chat').classList.toggle('open', on);
  if (on) { setUnread(0); $('messages').scrollTop = $('messages').scrollHeight; }
}
$('btnChat').onclick = () => toggleChat(!$('chat').classList.contains('open'));
$('btnCloseChat').onclick = () => toggleChat(false);
async function say(text) {
  if (!text.trim() || !session) return false;
  try { await session.chat(text); audio.play('chat'); return true; } catch (e) { error(e); return false; }
}
$('chatForm').onsubmit = async e => {
  e.preventDefault();
  const text = $('chatInput').value;
  $('chatInput').value = '';
  if (!await say(text) && !$('chatInput').value) $('chatInput').value = text;
};
$('quick').append(...QUICK.map(q => { const b = make('button', 'chip', q); b.type = 'button'; b.onclick = () => say(q); return b; }));
$('picker').append(...fx.EMOJIS.map(e => {
  const b = make('button', 'emo', e); b.type = 'button';
  b.onclick = () => { $('picker').hidden = true; session?.react(e).catch(error); };
  return b;
}));
$('btnEmoji').onclick = e => { e.stopPropagation(); $('picker').hidden = !$('picker').hidden; };
addEventListener('click', e => { if (!e.target.closest('#picker')) $('picker').hidden = true; });
addEventListener('offline', () => session?.online && setStatus('offline'));

/* ---------- boot ---------- */
show('menu');
refreshRejoinButton();
const saved = savedRoom();
const wanted = invite && (invite.friend ? 'f-' + invite.friend : invite.room);
if (invite && saved?.code !== wanted) askWhoYouAre();   // new link: ask name and icon first
else if (saved) {                                       // reload: go straight back to your seat
  Online.resume().then(s => { if (!s) return; if (session) s.close(); else { fx.toast('Reconnected to your game'); begin(s); } })
    .catch(e => { error(e); refreshRejoinButton(); if (invite) askWhoYouAre(); });
}
