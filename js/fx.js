// Full-screen effects: confetti, huge emoji reactions, banners and toasts.
const $ = id => document.getElementById(id);
const rnd = (a, b) => a + Math.random() * (b - a);
const calm = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

export function confetti(count = 160) {
  if (calm()) return;
  const cv = $('confetti'), c = cv.getContext('2d');
  cv.width = innerWidth; cv.height = innerHeight;
  const colors = ['#ff4d6d', '#2ec27e', '#ffc233', '#3a86ff', '#b517ff', '#fff'];
  const bits = Array.from({ length: count }, () => ({
    x: rnd(0, cv.width), y: rnd(-cv.height * .6, 0), vx: rnd(-2, 2), vy: rnd(2, 6),
    w: rnd(6, 12), h: rnd(8, 18), a: rnd(0, 6.3), va: rnd(-.2, .2), color: colors[Math.floor(rnd(0, colors.length))],
  }));
  const end = performance.now() + 4000;
  cancelAnimationFrame(cv.raf);
  (function frame(now = performance.now()) {
    c.clearRect(0, 0, cv.width, cv.height);
    if (now > end) return;
    for (const b of bits) {
      b.x += b.vx; b.y += b.vy; b.vy += .04; b.a += b.va;
      c.save(); c.translate(b.x, b.y); c.rotate(b.a);
      c.fillStyle = b.color; c.fillRect(-b.w / 2, -b.h / 2, b.w, b.h * Math.abs(Math.cos(b.a * 2)));
      c.restore();
    }
    cv.raf = requestAnimationFrame(frame);
  })();
}

export const EMOJIS = ['😂', '🤣', '😎', '😭', '❤️', '😘', '🤦🏻‍♀️', '💃🏻', '🔥', '💀', '👀', '🎉', '😡', '🤯', '👏'];
// emoji -> [main animation, particles, particle motion]
const STYLE = {
  '😂': ['wobble', ['💧'], 'burst'], '🤣': ['roll', ['😂'], 'burst'], '😎': ['swoop', ['✨'], 'float'],
  '😭': ['wobble', ['💧', '💦'], 'fall'], '❤️': ['beat', ['❤️', '💖', '💕'], 'float'],
  '🔥': ['flicker', ['🔥'], 'float'], '💀': ['drop', ['💀', '🦴'], 'fall'], '👀': ['peek', [], ''],
  '🎉': ['pop', ['🎊', '✨'], 'burst'], '😡': ['shake', ['💢'], 'burst'], '🤯': ['explode', ['💥', '🧠', '✨'], 'burst'],
  '👏': ['beat', ['👏', '✨'], 'float'],
  '😘': ['beat', ['💋', '💖', '❤️'], 'float'],
  '🤦🏻‍♀️': ['wobble', ['🤦🏻‍♀️', '💨'], 'burst'],
  '💃🏻': ['roll', ['💃🏻', '✨', '🎶'], 'float'],
};

export function react(emoji, name, color) {
  const layer = $('reactions');
  while (layer.children.length >= 5) layer.firstChild.remove();
  const [anim, parts, motion] = STYLE[emoji] || ['pop', [], ''];
  const box = document.createElement('div');
  box.className = 'reaction';
  box.style.left = rnd(28, 72) + '%';
  box.style.top = rnd(28, 62) + '%';
  const big = document.createElement('div');
  big.className = 'big a-' + anim; big.textContent = emoji;
  const who = document.createElement('div');
  who.className = 'who'; who.textContent = name; who.style.background = color;
  box.append(big, who);
  if (!calm()) for (let i = 0; parts.length && i < 14; i++) {
    const p = document.createElement('span');
    p.className = 'bit m-' + motion; p.textContent = parts[i % parts.length];
    const a = rnd(0, 6.28), d = rnd(90, 220);
    p.style.setProperty('--x', (motion === 'burst' ? Math.cos(a) * d : rnd(-130, 130)) + 'px');
    p.style.setProperty('--y', (motion === 'burst' ? Math.sin(a) * d : motion === 'fall' ? rnd(150, 300) : -rnd(150, 300)) + 'px');
    p.style.animationDelay = rnd(0, .5) + 's';
    box.append(p);
  }
  if (anim === 'shake' || anim === 'explode') {
    document.body.classList.add('quake');
    setTimeout(() => document.body.classList.remove('quake'), 500);
  }
  if (emoji === '🎉') confetti(80);
  layer.append(box);
  setTimeout(() => box.remove(), 3200);
}

export function toast(text, kind = '') {
  const t = document.createElement('div');
  t.className = 'toast ' + kind; t.textContent = text;
  const host = $('toasts');
  while (host.children.length >= 3) host.firstChild.remove();
  host.append(t);
  setTimeout(() => t.remove(), 3000);
}

export function banner(text, color) {
  const b = $('banner');
  b.textContent = text; b.style.background = color;
  b.classList.remove('show'); void b.offsetWidth; b.classList.add('show');
}
