// All sound is synthesised here with the Web Audio API: original, no asset files.
const saved = (() => { try { return JSON.parse(localStorage.getItem('ludo-audio')) || {}; } catch { return {}; } })();
export const settings = { music: 0.35, sfx: 0.8, muted: false, ...saved };

let ctx, master, sfxBus, musicBus, noiseBuf, musicTimer, nextNote = 0, step = 0, section = 0;

function build(c) {
  ctx = c;
  master = c.createGain(); sfxBus = c.createGain(); musicBus = c.createGain();
  const comp = c.createDynamicsCompressor();
  sfxBus.connect(master); musicBus.connect(master); master.connect(comp); comp.connect(c.destination);
  noiseBuf = c.createBuffer(1, c.sampleRate, c.sampleRate);
  const d = noiseBuf.getChannelData(0);
  for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  apply();
}
export function apply(patch = {}) {
  Object.assign(settings, patch);
  try { localStorage.setItem('ludo-audio', JSON.stringify(settings)); } catch {}
  if (!ctx) return;
  master.gain.value = settings.muted ? 0 : 1;
  sfxBus.gain.value = settings.sfx;
  musicBus.gain.value = settings.music * 0.5;
}
// Browsers only allow audio after a gesture, so this runs on first tap or key press.
export function unlock() {
  if (!ctx) {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    build(new AC());
    startMusic();
  }
  if (ctx.state === 'suspended') ctx.resume();
}

function tone(f, at, dur, { type = 'sine', vol = 0.3, to, bus = sfxBus, attack = 0.005 } = {}) {
  const o = ctx.createOscillator(), g = ctx.createGain();
  o.type = type; o.frequency.setValueAtTime(f, at);
  if (to) o.frequency.exponentialRampToValueAtTime(to, at + dur);
  g.gain.setValueAtTime(0.0001, at);
  g.gain.exponentialRampToValueAtTime(vol, at + attack);
  g.gain.exponentialRampToValueAtTime(0.0001, at + dur);
  o.connect(g); g.connect(bus); o.start(at); o.stop(at + dur + 0.02);
}
function noise(at, dur, { vol = 0.3, freq = 2000, q = 1, to, bus = sfxBus } = {}) {
  const s = ctx.createBufferSource(), f = ctx.createBiquadFilter(), g = ctx.createGain();
  s.buffer = noiseBuf; f.type = 'bandpass'; f.Q.value = q;
  f.frequency.setValueAtTime(freq, at);
  if (to) f.frequency.exponentialRampToValueAtTime(to, at + dur);
  g.gain.setValueAtTime(vol, at);
  g.gain.exponentialRampToValueAtTime(0.0001, at + dur);
  s.connect(f); f.connect(g); g.connect(bus); s.start(at, Math.random() * 0.5); s.stop(at + dur + 0.02);
}
const rnd = (a, b) => a + Math.random() * (b - a);
const note = n => 440 * Math.pow(2, (n - 69) / 12);
const arp = (t, notes, gap, opt, dur = 0.25) => notes.forEach((n, i) => tone(note(n), t + i * gap, dur, opt));

export const SFX = {
  dice: t => { for (let i = 0; i < 9; i++) { const at = t + i * 0.065 + rnd(0, 0.02); noise(at, 0.035, { vol: 0.5, freq: rnd(1500, 4200), q: 3 }); tone(rnd(180, 320), at, 0.04, { type: 'triangle', vol: 0.15 }); } },
  land: t => { tone(150, t, 0.16, { type: 'triangle', vol: 0.6, to: 60 }); noise(t, 0.07, { vol: 0.5, freq: 900 }); },
  step: t => tone(rnd(480, 540), t, 0.09, { type: 'triangle', vol: 0.3, to: 760 }),
  enter: t => arp(t, [60, 64, 67, 72], 0.055, { type: 'square', vol: 0.14 }),
  capture: t => { tone(700, t, 0.35, { type: 'sawtooth', vol: 0.25, to: 90 }); noise(t, 0.25, { vol: 0.6, freq: 1800, to: 200 }); tone(110, t + 0.3, 0.25, { type: 'square', vol: 0.2, to: 55 }); },
  home: t => arp(t, [72, 76, 79, 84, 88], 0.07, { type: 'triangle', vol: 0.3 }, 0.35),
  turn: t => arp(t, [76, 83], 0.1, { vol: 0.22 }, 0.3),
  chat: t => tone(880, t, 0.1, { vol: 0.25, to: 1320 }),
  emoji: t => { tone(300, t, 0.2, { vol: 0.35, to: 1100 }); tone(1500, t + 0.16, 0.12, { type: 'triangle', vol: 0.15 }); },
  click: t => tone(620, t, 0.05, { type: 'triangle', vol: 0.18, to: 420 }),
  oops: t => arp(t, [55, 51], 0.14, { type: 'square', vol: 0.12 }, 0.18),
  win: t => { arp(t, [60, 64, 67, 72, 67, 72, 76, 79], 0.13, { type: 'square', vol: 0.16 }, 0.22); [72, 76, 79, 84].forEach(n => tone(note(n), t + 1.1, 1.2, { type: 'triangle', vol: 0.18 })); for (let i = 0; i < 16; i++) noise(t + 1.1 + i * 0.06, 0.04, { vol: 0.15, freq: rnd(5000, 9000), q: 5 }); },
};
export function play(name) {
  if (!ctx || settings.muted || !settings.sfx || ctx.state !== 'running') return;
  SFX[name]?.(ctx.currentTime + 0.01);
}

// Background music: a gentle generative loop. Progression, melody and groove vary by section.
const PROGRESSIONS = [[0, 9, 5, 7], [0, 5, 9, 7], [9, 5, 0, 7], [0, 4, 5, 7]];
const MINOR = new Set([9, 4, 2]);
const PENTA = [0, 2, 4, 7, 9, 12, 14, 16];
let melodyAt = 3;
function musicStep(at) {
  const prog = PROGRESSIONS[section % PROGRESSIONS.length];
  const root = prog[Math.floor(step / 16) % 4], third = MINOR.has(root) ? 3 : 4, i = step % 16, m = { bus: musicBus };
  if (i === 0) [0, third, 7].forEach(n => tone(note(60 + root + n), at, 2.1, { ...m, vol: 0.07, attack: 0.25 }));
  if (i % 8 === 0) tone(note(36 + root), at, 0.45, { ...m, type: 'triangle', vol: 0.35 });
  if (i === 6 || i === 12) tone(note(43 + root), at, 0.25, { ...m, type: 'triangle', vol: 0.2 });
  if (i % 4 === 2) noise(at, 0.035, { ...m, vol: 0.07, freq: 8000, q: 2 });
  const rests = section % 3 === 2 ? 0.75 : 0.45;
  if (i % 2 === 0 && Math.random() > rests) {
    melodyAt = Math.max(0, Math.min(PENTA.length - 1, melodyAt + Math.round(rnd(-2, 2))));
    tone(note(72 + PENTA[melodyAt]), at, 0.28, { ...m, vol: 0.14 });
    tone(note(84 + PENTA[melodyAt]), at, 0.08, { ...m, vol: 0.04 });
  }
  step++;
  if (step % 64 === 0) section++;
}
function startMusic() {
  clearInterval(musicTimer);
  nextNote = ctx.currentTime + 0.1;
  musicTimer = setInterval(() => {
    if (ctx.state !== 'running' || settings.muted || !settings.music || document.hidden) { nextNote = ctx.currentTime + 0.1; return; }
    while (nextNote < ctx.currentTime + 0.25) { musicStep(nextNote); nextNote += 0.139; }
  }, 80);
}
// Test hook: render one effect offline so it can be measured.
export async function renderForTest(name) {
  const keep = [ctx, master, sfxBus, musicBus, noiseBuf];
  const off = new OfflineAudioContext(1, 44100 * 3, 44100);
  build(off); master.gain.value = 1; sfxBus.gain.value = 1;
  SFX[name](0.01);
  const buf = await off.startRendering();
  [ctx, master, sfxBus, musicBus, noiseBuf] = keep;
  return buf.getChannelData(0).reduce((m, v) => Math.max(m, Math.abs(v)), 0);
}
