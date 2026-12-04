/* 巨人杀手：洪荒暗潮 — Vampire-Survivors-like arena survival.
   Procedural Canvas 2D art + WebAudio synth only. No external assets. */
'use strict';

/* ---------------- tuning ---------------- */
const DEFAULT_TUNING = {
  playerSpeed: 238, playerHp: 100, fireInterval: 0.42, arrowDamage: 12,
  arrowSpeed: 660, spawnStart: 1.1, spawnEnd: 0.30, bossHp: 2600,
  bossAtSeconds: 270, runSeconds: 300, xpBase: 5, xpGrowth: 4, magnetRadius: 95,
};
let tuning = { ...DEFAULT_TUNING };
fetch('./tuning.json').then(r => r.ok ? r.json() : null).then(j => {
  if (j && typeof j === 'object') tuning = { ...DEFAULT_TUNING, ...j };
}).catch(() => {});

/* ---------------- dom ---------------- */
const canvas = document.getElementById('game');
const ctx = canvas.getContext('2d');
const hudEl = document.getElementById('hud');
const hpfill = document.getElementById('hpfill');
const hptext = document.getElementById('hptext');
const xpfill = document.getElementById('xpfill');
const lvlEl = document.getElementById('lvl');
const timerEl = document.getElementById('timer');
const killsEl = document.getElementById('kills');
const bossbar = document.getElementById('bossbar');
const bossfill = document.getElementById('bossfill');
const card = document.getElementById('card');
const cardTitle = document.getElementById('card-title');
const cardSub = document.getElementById('card-sub');
const startBtn = document.getElementById('start');
const choicesEl = document.getElementById('choices');
const choiceRow = document.getElementById('choice-row');
const muteBtn = document.getElementById('mute');
const joyEl = document.getElementById('joy');
const joyKnob = document.getElementById('joy-knob');

let VW = 1280, VH = 720, DPR = 1;
function resize() {
  DPR = Math.min(2, window.devicePixelRatio || 1);
  VW = window.innerWidth; VH = window.innerHeight;
  canvas.width = Math.round(VW * DPR); canvas.height = Math.round(VH * DPR);
}
window.addEventListener('resize', resize); resize();

/* ---------------- helpers ---------------- */
const TAU = Math.PI * 2;
const clamp = (v, a, b) => v < a ? a : v > b ? b : v;
const lerp = (a, b, t) => a + (b - a) * t;
const dist2 = (ax, ay, bx, by) => { const dx = ax - bx, dy = ay - by; return dx * dx + dy * dy; };
let seed = 1234567;
function srand() { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; }

/* ---------------- audio (procedural WebAudio) ---------------- */
const AudioSys = {
  ctx: null, master: null, muted: false, bgmTimer: 0, nextNote: 0,
  init() {
    if (this.ctx) { if (this.ctx.state === 'suspended') this.ctx.resume(); return; }
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      this.ctx = new AC();
      const comp = this.ctx.createDynamicsCompressor();
      comp.threshold.value = -18; comp.ratio.value = 8;
      comp.connect(this.ctx.destination);
      this.master = this.ctx.createGain(); this.master.gain.value = 0.5;
      this.master.connect(comp);
      // dark drone
      const g = this.ctx.createGain(); g.gain.value = 0.035; g.connect(this.master);
      [55, 82.41, 110.3].forEach((f, i) => {
        const o = this.ctx.createOscillator(); o.type = i ? 'sine' : 'triangle';
        o.frequency.value = f; o.connect(g); o.start();
      });
    } catch (e) { this.ctx = null; }
  },
  tone(freq, dur, type, vol, slideTo, delay) {
    if (!this.ctx || this.muted) return;
    const t0 = this.ctx.currentTime + (delay || 0);
    const o = this.ctx.createOscillator(), g = this.ctx.createGain();
    o.type = type || 'sine'; o.frequency.setValueAtTime(freq, t0);
    if (slideTo) o.frequency.exponentialRampToValueAtTime(Math.max(20, slideTo), t0 + dur);
    g.gain.setValueAtTime(vol || 0.1, t0);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    o.connect(g); g.connect(this.master); o.start(t0); o.stop(t0 + dur + 0.02);
  },
  noise(dur, vol, freq, delay) {
    if (!this.ctx || this.muted) return;
    const t0 = this.ctx.currentTime + (delay || 0);
    const len = Math.max(1, (dur * this.ctx.sampleRate) | 0);
    const buf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / len);
    const src = this.ctx.createBufferSource(); src.buffer = buf;
    const f = this.ctx.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = freq || 900;
    const g = this.ctx.createGain(); g.gain.value = vol || 0.15;
    src.connect(f); f.connect(g); g.connect(this.master); src.start(t0);
  },
  shoot() { this.tone(720, 0.07, 'square', 0.028, 240); },
  hit() { this.noise(0.05, 0.05, 1600); },
  pickup() { this.tone(920, 0.09, 'sine', 0.06, 1560); },
  levelup() { [523, 659, 784, 1047].forEach((f, i) => this.tone(f, 0.16, 'triangle', 0.09, null, i * 0.07)); },
  hurt() { this.tone(130, 0.16, 'sawtooth', 0.1, 60); },
  thunder() { this.noise(0.3, 0.2, 500); this.tone(70, 0.32, 'sine', 0.16, 34); },
  frost() { this.tone(1180, 0.22, 'sine', 0.07, 320); },
  roar() { this.tone(82, 0.9, 'sawtooth', 0.16, 38); this.noise(0.7, 0.1, 300, 0.05); },
  bgmTick(now) { // sparse pentatonic plucks over the drone
    if (!this.ctx || this.muted) return;
    if (now >= this.nextNote) {
      this.nextNote = now + 0.85 + Math.random() * 0.7;
      const scale = [146.83, 174.61, 196.0, 220.0, 261.63, 293.66];
      const f = scale[(Math.random() * scale.length) | 0];
      this.tone(f, 0.5, 'sine', 0.045);
      this.tone(f * 2, 0.3, 'sine', 0.016);
    }
  },
};
muteBtn.addEventListener('click', () => {
  AudioSys.muted = !AudioSys.muted;
  muteBtn.textContent = AudioSys.muted ? '🔇' : '🔊';
  if (AudioSys.master) AudioSys.master.gain.value = AudioSys.muted ? 0 : 0.5;
});

/* ---------------- input ---------------- */
const keys = {};
window.addEventListener('keydown', (e) => {
  if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', ' '].includes(e.key)) e.preventDefault();
  keys[e.key.toLowerCase()] = true;
  if (phase === 'levelup') {
    if (e.key === '1') pickChoice(0);
    if (e.key === '2') pickChoice(1);
    if (e.key === '3') pickChoice(2);
  }
});
window.addEventListener('keyup', (e) => { keys[e.key.toLowerCase()] = false; });

let joyActive = false, joyId = null, joyOX = 0, joyOY = 0, joyDX = 0, joyDY = 0;
function onTouchStart(e) {
  for (const t of e.changedTouches) {
    if (joyId === null && t.clientX < window.innerWidth * 0.62) {
      joyId = t.identifier; joyActive = true; joyOX = t.clientX; joyOY = t.clientY; joyDX = 0; joyDY = 0;
      joyEl.hidden = false; joyEl.style.left = joyOX + 'px'; joyEl.style.top = joyOY + 'px';
      joyKnob.style.transform = 'translate(-50%,-50%)';
    }
  }
}
function onTouchMove(e) {
  for (const t of e.changedTouches) {
    if (t.identifier === joyId) {
      let dx = t.clientX - joyOX, dy = t.clientY - joyOY;
      const m = Math.hypot(dx, dy), max = 46;
      if (m > max) { dx = dx / m * max; dy = dy / m * max; }
      joyDX = dx / max; joyDY = dy / max;
      joyKnob.style.transform = `translate(calc(-50% + ${dx}px), calc(-50% + ${dy}px))`;
    }
  }
  if (joyId !== null) e.preventDefault();
}
function onTouchEnd(e) {
  for (const t of e.changedTouches) {
    if (t.identifier === joyId) { joyId = null; joyActive = false; joyDX = 0; joyDY = 0; joyEl.hidden = true; }
  }
}
window.addEventListener('touchstart', onTouchStart, { passive: true });
window.addEventListener('touchmove', onTouchMove, { passive: false });
window.addEventListener('touchend', onTouchEnd);
window.addEventListener('touchcancel', onTouchEnd);

function inputVector() {
  let x = 0, y = 0;
  if (keys['a'] || keys['arrowleft']) x -= 1;
  if (keys['d'] || keys['arrowright']) x += 1;
  if (keys['w'] || keys['arrowup']) y -= 1;
  if (keys['s'] || keys['arrowdown']) y += 1;
  if (x || y) { const m = Math.hypot(x, y); return { x: x / m, y: y / m }; }
  if (joyActive) return { x: joyDX, y: joyDY };
  return { x: 0, y: 0 };
}

/* ---------------- game state ---------------- */
const ARENA = 2600; // square arena side, world units
let phase = 'menu'; // menu | playing | levelup | over
let result = null;  // win | dead | survived
let elapsed = 0, tick = 0, kills = 0, shake = 0, fpsAvg = 60;
let player, enemies, arrows, gems, texts, parts, strikes;
let spawnTimer = 0, eliteTimer = 0, bossSpawned = false, bossRef = null;
let currentChoices = [];

const BLESSINGS = [
  { id: 'chain', deity: '雷公电母', name: '连锁闪电', max: 5, desc: s => `每3.2秒释放闪电，跳跃${2 + s}个目标，每跳${30 + s * 12}伤害` },
  { id: 'frost', deity: '四海龙王', name: '冰环冻结', max: 5, desc: s => `每4.5秒释放冰环，冻结周围妖魔${2 + s * 0.4}秒并造成伤害` },
  { id: 'thunder', deity: '玉皇大帝', name: '天雷轰顶', max: 5, desc: s => `每5秒召唤天雷，轰击最强的妖魔，造成${90 + s * 45}点巨额伤害` },
  { id: 'moon', deity: '嫦娥', name: '月华垂怜', max: 5, desc: s => `生命上限+8，每秒回复${(0.8 * (s + 1)).toFixed(1)}点生命` },
  { id: 'sword', deity: '钟馗', name: '镇妖剑气', max: 4, desc: s => `${s + 1}柄飞剑环绕护身，触碰妖魔造成持续伤害` },
  { id: 'pill', deity: '太上老君', name: '金丹淬体', max: 99, desc: () => `全部伤害+12%，生命上限+10` },
  { id: 'wheel', deity: '哪吒', name: '风火轮', max: 5, desc: () => `移动速度+9%，射箭速度+7%` },
  { id: 'eye', deity: '二郎神', name: '天眼通明', max: 5, desc: s => `暴击率+11%（当前${Math.round(critChance() * 100)}%），暴击造成双倍伤害` },
  { id: 'bow', deity: '后羿', name: '落日神弓', max: 3, desc: s => `每次射击额外+1支箭（当前${arrowCount()}支）` },
];

function stacks(id) { return player && player.bless[id] ? player.bless[id] : 0; }
function critChance() { return 0.05 + 0.11 * stacks('eye'); }
function arrowCount() { return 1 + stacks('bow'); }
function dmgMul() { return 1 + 0.12 * stacks('pill'); }
function moveSpeed() { return tuning.playerSpeed * (1 + 0.09 * stacks('wheel')); }
function fireInterval() { return tuning.fireInterval / (1 + 0.07 * stacks('wheel')); }

function newPlayer() {
  return {
    x: ARENA / 2, y: ARENA / 2, r: 16, hp: tuning.playerHp, maxHp: tuning.playerHp,
    level: 1, xp: 0, xpNext: tuning.xpBase, fireT: 0, aim: -Math.PI / 2, face: 1,
    bless: {}, timers: { chain: 1.2, frost: 2.0, thunder: 2.6 }, swordA: 0, hurtT: 0,
  };
}

function resetWorld() {
  player = newPlayer();
  enemies = []; arrows = []; gems = []; texts = []; parts = []; strikes = [];
  elapsed = 0; kills = 0; shake = 0; spawnTimer = 0.4; eliteTimer = 55;
  bossSpawned = false; bossRef = null; result = null; currentChoices = [];
}

/* ---------------- background (pre-rendered ink-wash battlefield) ---------------- */
const bgCanvas = document.createElement('canvas');
(function buildBackground() {
  const S = 1024; // tile rendered once, drawn tiled across arena
  bgCanvas.width = S; bgCanvas.height = S;
  const b = bgCanvas.getContext('2d');
  const g = b.createRadialGradient(S / 2, S / 2, 60, S / 2, S / 2, S * 0.72);
  g.addColorStop(0, '#1a2230'); g.addColorStop(0.6, '#131a26'); g.addColorStop(1, '#0c1119');
  b.fillStyle = g; b.fillRect(0, 0, S, S);
  // ink mist blobs
  for (let i = 0; i < 90; i++) {
    const x = srand() * S, y = srand() * S, r = 40 + srand() * 150;
    const rg = b.createRadialGradient(x, y, 0, x, y, r);
    const tone = srand() > 0.5 ? '38,52,74' : '10,14,20';
    rg.addColorStop(0, `rgba(${tone},${0.10 + srand() * 0.12})`);
    rg.addColorStop(1, 'rgba(0,0,0,0)');
    b.fillStyle = rg; b.beginPath(); b.arc(x, y, r, 0, TAU); b.fill();
  }
  // cracked ground strokes
  b.strokeStyle = 'rgba(0,0,0,0.35)'; b.lineWidth = 1.4;
  for (let i = 0; i < 46; i++) {
    let x = srand() * S, y = srand() * S;
    b.beginPath(); b.moveTo(x, y);
    const segs = 3 + (srand() * 4 | 0);
    for (let j = 0; j < segs; j++) { x += (srand() - 0.5) * 90; y += (srand() - 0.5) * 90; b.lineTo(x, y); }
    b.stroke();
  }
  // scattered bones & stones
  for (let i = 0; i < 60; i++) {
    const x = srand() * S, y = srand() * S, r = 3 + srand() * 9;
    b.fillStyle = `rgba(${srand() > 0.6 ? '190,196,178' : '70,80,96'},${0.16 + srand() * 0.2})`;
    b.beginPath(); b.ellipse(x, y, r, r * 0.6, srand() * TAU, 0, TAU); b.fill();
  }
  // faint gold rune specks
  b.fillStyle = 'rgba(201,162,39,0.20)';
  for (let i = 0; i < 26; i++) b.fillRect(srand() * S, srand() * S, 3, 3);
})();

/* ---------------- enemies ---------------- */
const ENEMY_TYPES = {
  imp:     { name: '小妖', hp: 18, speed: 94, r: 13, dmg: 6, xp: 1, color: '#6f9e4f' },
  ghost:   { name: '饿鬼', hp: 12, speed: 132, r: 12, dmg: 5, xp: 1, color: '#c8cfc4' },
  yaksha:  { name: '夜叉', hp: 58, speed: 67, r: 19, dmg: 12, xp: 3, color: '#4a6fa5' },
  lantern: { name: '灯笼怪', hp: 34, speed: 79, r: 16, dmg: 8, xp: 2, color: '#e8a33d' },
};
function spawnEnemy(elite) {
  const t = elapsed;
  let type = 'imp';
  const roll = Math.random();
  if (elite) type = 'yaksha';
  else if (t > 150) type = roll < 0.34 ? 'imp' : roll < 0.58 ? 'ghost' : roll < 0.82 ? 'yaksha' : 'lantern';
  else if (t > 70) type = roll < 0.42 ? 'imp' : roll < 0.68 ? 'ghost' : roll < 0.86 ? 'yaksha' : 'lantern';
  else type = roll < 0.62 ? 'imp' : 'ghost';
  const base = ENEMY_TYPES[type];
  // spawn just outside the camera view, clamped to arena
  const ang = Math.random() * TAU;
  const camR = Math.hypot(VW, VH) / 2 + 70;
  let x = clamp(player.x + Math.cos(ang) * camR, 30, ARENA - 30);
  let y = clamp(player.y + Math.sin(ang) * camR, 30, ARENA - 30);
  if (dist2(x, y, player.x, player.y) < 260 * 260) { x = clamp(player.x - Math.cos(ang) * camR, 30, ARENA - 30); y = clamp(player.y - Math.sin(ang) * camR, 30, ARENA - 30); }
  const hpScale = (1 + (t / 60) * 0.55) * (elite ? 10 : 1);
  enemies.push({
    type, x, y, r: base.r * (elite ? 1.45 : 1), hp: base.hp * hpScale, maxHp: base.hp * hpScale,
    speed: base.speed * (0.92 + Math.random() * 0.16), dmg: base.dmg * (elite ? 1.6 : 1),
    xp: base.xp * (elite ? 12 : 1), elite: !!elite, flash: 0, slowT: 0, hitCd: 0, wob: Math.random() * TAU,
    boss: false, state: null, stateT: 0, tx: 0, ty: 0,
  });
}
function spawnBoss() {
  bossSpawned = true;
  const ang = Math.random() * TAU, d = 620;
  const boss = {
    type: 'boss', name: '夸父', x: clamp(player.x + Math.cos(ang) * d, 90, ARENA - 90),
    y: clamp(player.y + Math.sin(ang) * d, 90, ARENA - 90), r: 58,
    hp: tuning.bossHp, maxHp: tuning.bossHp, speed: 57, dmg: 20, xp: 0, elite: true,
    flash: 0, slowT: 0, hitCd: 0, wob: 0, boss: true, state: 'chase', stateT: 3.2, tx: 0, ty: 0,
  };
  enemies.push(boss); bossRef = boss;
  bossbar.hidden = false;
  addText(boss.x, boss.y - 110, '巨人 · 夸父 现身！', '#ffb3a0', 30);
  AudioSys.roar(); shake = Math.max(shake, 10);
}

/* ---------------- combat helpers ---------------- */
function addText(x, y, str, color, size) {
  texts.push({ x, y, str, color: color || '#f3d27a', size: size || 15, t: 0, life: 0.85 });
  if (texts.length > 60) texts.splice(0, texts.length - 60);
}
function burst(x, y, color, n, speed) {
  for (let i = 0; i < n; i++) {
    const a = Math.random() * TAU, s = (0.3 + Math.random() * 0.7) * (speed || 130);
    parts.push({ x, y, vx: Math.cos(a) * s, vy: Math.sin(a) * s, t: 0, life: 0.35 + Math.random() * 0.3, color, r: 1.6 + Math.random() * 2.4 });
  }
}
function dropGem(x, y, value) {
  gems.push({ x: x + (Math.random() - 0.5) * 14, y: y + (Math.random() - 0.5) * 14, v: value, t: Math.random() * TAU, vx: 0, vy: 0 });
}
function damageEnemy(e, dmg, crit) {
  if (e.hp <= 0) return;
  e.hp -= dmg; e.flash = 0.09;
  addText(e.x + (Math.random() - 0.5) * 16, e.y - e.r - 4, String(Math.round(dmg)), crit ? '#ff5a3c' : '#ffe9b0', crit ? 21 : 14);
  burst(e.x, e.y, e.type === 'boss' ? '#e8a33d' : '#9fb4c8', crit ? 5 : 2, 110);
  if (e.hp <= 0) killEnemy(e);
}
function killEnemy(e) {
  kills++;
  burst(e.x, e.y, ENEMY_TYPES[e.type] ? ENEMY_TYPES[e.type].color : '#e8a33d', e.boss ? 46 : 12, e.boss ? 260 : 160);
  if (e.type === 'lantern') { // lantern monsters burst on death
    strikes.push({ kind: 'boom', x: e.x, y: e.y, r: 74, t: 0, life: 0.32, dmg: 10 });
  }
  if (e.boss) { endRun('win'); return; }
  const per = e.elite ? 5 : e.xp;
  const n = e.elite ? 3 : 1;
  for (let i = 0; i < n; i++) dropGem(e.x, e.y, per);
  AudioSys.hit();
}
function hurtPlayer(dmg) {
  if (phase !== 'playing') return;
  player.hp -= dmg; player.hurtT = 0.25; shake = Math.max(shake, 5);
  addText(player.x, player.y - 30, '-' + Math.round(dmg), '#ff7a5c', 16);
  AudioSys.hurt();
  if (player.hp <= 0) { player.hp = 0; endRun('dead'); }
}
function nearestEnemy(x, y, maxD) {
  let best = null, bd = maxD * maxD;
  for (const e of enemies) { if (e.hp <= 0) continue; const d = dist2(x, y, e.x, e.y); if (d < bd) { bd = d; best = e; } }
  return best;
}
function strongestEnemy(x, y, maxD) {
  let best = null, bh = -1;
  for (const e of enemies) { if (e.hp <= 0) continue; if (dist2(x, y, e.x, e.y) < maxD * maxD && e.hp > bh) { bh = e.hp; best = e; } }
  return best;
}

/* ---------------- blessing passives ---------------- */
function runPassives(dt) {
  const p = player;
  // moon regen
  if (stacks('moon')) p.hp = Math.min(p.maxHp, p.hp + 0.8 * stacks('moon') * dt);
  // chain lightning
  if (stacks('chain')) {
    p.timers.chain -= dt;
    if (p.timers.chain <= 0) {
      p.timers.chain = 3.2;
      const s = stacks('chain');
      let from = { x: p.x, y: p.y - 10 }, hitSet = new Set();
      for (let hop = 0; hop <= 2 + s; hop++) {
        const tgt = nearestEnemy(from.x, from.y, hop === 0 ? 430 : 240);
        if (!tgt || hitSet.has(tgt)) break;
        hitSet.add(tgt);
        strikes.push({ kind: 'bolt', x1: from.x, y1: from.y, x2: tgt.x, y2: tgt.y, t: 0, life: 0.14 });
        damageEnemy(tgt, (30 + s * 12) * dmgMul(), false);
        from = tgt;
      }
      if (hitSet.size) AudioSys.thunder();
    }
  }
  // frost nova
  if (stacks('frost')) {
    p.timers.frost -= dt;
    if (p.timers.frost <= 0) {
      p.timers.frost = 4.5;
      const s = stacks('frost'), R = 150 + s * 18;
      strikes.push({ kind: 'ring', x: p.x, y: p.y, r: R, t: 0, life: 0.3, color: '#8fd8ff' });
      for (const e of enemies) {
        if (e.hp > 0 && dist2(p.x, p.y, e.x, e.y) < R * R) { e.slowT = Math.max(e.slowT, 2 + s * 0.4); damageEnemy(e, (16 + s * 6) * dmgMul(), false); }
      }
      AudioSys.frost();
    }
  }
  // heaven thunder
  if (stacks('thunder')) {
    p.timers.thunder -= dt;
    if (p.timers.thunder <= 0) {
      p.timers.thunder = 5;
      const s = stacks('thunder');
      const tgt = strongestEnemy(p.x, p.y, 640);
      if (tgt) {
        strikes.push({ kind: 'skybolt', x: tgt.x, y: tgt.y, t: 0, life: 0.22 });
        strikes.push({ kind: 'ring', x: tgt.x, y: tgt.y, r: 92, t: 0, life: 0.25, color: '#ffe9b0' });
        for (const e of enemies) if (e.hp > 0 && dist2(tgt.x, tgt.y, e.x, e.y) < 92 * 92) damageEnemy(e, (e === tgt ? 90 + s * 45 : 34) * dmgMul(), false);
        shake = Math.max(shake, 4); AudioSys.thunder();
      }
    }
  }
  // orbiting swords
  if (stacks('sword')) {
    p.swordA += dt * 2.6;
    const n = stacks('sword'), R = 80;
    for (let i = 0; i < n; i++) {
      const a = p.swordA + (i / n) * TAU;
      const sx = p.x + Math.cos(a) * R, sy = p.y + Math.sin(a) * R;
      for (const e of enemies) {
        if (e.hp > 0 && e.swordCd !== undefined && e.swordCd > 0) continue;
        if (e.hp > 0 && dist2(sx, sy, e.x, e.y) < (e.r + 13) * (e.r + 13)) {
          damageEnemy(e, 5 * dmgMul(), false); e.swordCd = 0.15;
        }
      }
    }
  }
  for (const e of enemies) if (e.swordCd > 0) e.swordCd -= dt;
}

/* ---------------- boss brain ---------------- */
function updateBoss(e, dt) {
  e.stateT -= dt;
  const dx = player.x - e.x, dy = player.y - e.y, d = Math.hypot(dx, dy) || 1;
  if (e.state === 'chase') {
    e.x += dx / d * e.speed * dt; e.y += dy / d * e.speed * dt;
    if (e.stateT <= 0) {
      if (d < 350 && Math.random() < 0.55) { e.state = 'slamWind'; e.stateT = 0.8; }
      else { e.state = 'chargeTele'; e.stateT = 0.7; e.tx = dx / d; e.ty = dy / d; }
    }
  } else if (e.state === 'chargeTele') {
    if (e.stateT <= 0) { e.state = 'charging'; e.stateT = 0.55; AudioSys.roar(); }
  } else if (e.state === 'charging') {
    e.x += e.tx * 540 * dt; e.y += e.ty * 540 * dt;
    if (e.stateT <= 0) { e.state = 'chase'; e.stateT = 2.6 + Math.random() * 1.6; }
  } else if (e.state === 'slamWind') {
    if (e.stateT <= 0) {
      e.state = 'chase'; e.stateT = 3 + Math.random() * 1.6;
      strikes.push({ kind: 'ring', x: e.x, y: e.y, r: 158, t: 0, life: 0.35, color: '#ff5a3c' });
      shake = Math.max(shake, 12); AudioSys.thunder();
      if (dist2(player.x, player.y, e.x, e.y) < 158 * 158) hurtPlayer(26);
    }
  }
  e.x = clamp(e.x, e.r, ARENA - e.r); e.y = clamp(e.y, e.r, ARENA - e.r);
}

/* ---------------- main update ---------------- */
function update(dt) {
  elapsed += dt; tick++;
  AudioSys.bgmTick(performance.now() / 1000);
  const p = player;
  if (p.hurtT > 0) p.hurtT -= dt;

  // movement
  const iv = inputVector();
  p.x = clamp(p.x + iv.x * moveSpeed() * dt, p.r, ARENA - p.r);
  p.y = clamp(p.y + iv.y * moveSpeed() * dt, p.r, ARENA - p.r);
  if (iv.x) p.face = iv.x > 0 ? 1 : -1;

  // spawning
  spawnTimer -= dt;
  const interval = lerp(tuning.spawnStart, tuning.spawnEnd, clamp(elapsed / tuning.bossAtSeconds, 0, 1));
  if (spawnTimer <= 0 && enemies.length < 150) {
    spawnTimer = interval;
    spawnEnemy(false);
    if (elapsed > 110 && Math.random() < 0.4) spawnEnemy(false);
  }
  eliteTimer -= dt;
  if (eliteTimer <= 0) { eliteTimer = 75; spawnEnemy(true); addText(p.x, p.y - 60, '夜叉王 现身', '#ffb3a0', 19); }
  if (!bossSpawned && elapsed >= tuning.bossAtSeconds) spawnBoss();
  if (elapsed >= tuning.runSeconds && phase === 'playing') { endRun(bossRef && bossRef.hp <= 0 ? 'win' : 'survived'); return; }

  // auto fire
  p.fireT -= dt;
  const tgt = nearestEnemy(p.x, p.y, 580);
  if (tgt) p.aim = Math.atan2(tgt.y - p.y, tgt.x - p.x);
  if (tgt && p.fireT <= 0) {
    p.fireT = fireInterval();
    const n = arrowCount();
    for (let i = 0; i < n; i++) {
      const off = (i - (n - 1) / 2) * 0.09;
      const a = p.aim + off;
      arrows.push({ x: p.x + Math.cos(a) * 20, y: p.y + Math.sin(a) * 20 - 6, vx: Math.cos(a) * tuning.arrowSpeed, vy: Math.sin(a) * tuning.arrowSpeed, life: 0.95 });
    }
    AudioSys.shoot();
  }

  runPassives(dt);

  // arrows
  for (let i = arrows.length - 1; i >= 0; i--) {
    const a = arrows[i];
    a.x += a.vx * dt; a.y += a.vy * dt; a.life -= dt;
    let dead = a.life <= 0;
    if (!dead) for (const e of enemies) {
      if (e.hp <= 0) continue;
      if (dist2(a.x, a.y, e.x, e.y) < (e.r + 4) * (e.r + 4)) {
        const crit = Math.random() < critChance();
        damageEnemy(e, tuning.arrowDamage * dmgMul() * (crit ? 2 : 1), crit);
        dead = true; break;
      }
    }
    if (dead) arrows.splice(i, 1);
  }

  // enemies
  for (let i = enemies.length - 1; i >= 0; i--) {
    const e = enemies[i];
    if (e.hp <= 0) { enemies.splice(i, 1); continue; }
    if (e.flash > 0) e.flash -= dt;
    if (e.hitCd > 0) e.hitCd -= dt;
    const slowMul = e.slowT > 0 ? 0.42 : 1;
    if (e.slowT > 0) e.slowT -= dt;
    if (e.boss) updateBoss(e, dt * (e.slowT > 0 ? 0.6 : 1));
    else {
      const dx = p.x - e.x, dy = p.y - e.y, d = Math.hypot(dx, dy) || 1;
      e.x += dx / d * e.speed * slowMul * dt; e.y += dy / d * e.speed * slowMul * dt;
    }
    // contact damage
    const rr = e.r + p.r;
    if (dist2(e.x, e.y, p.x, p.y) < rr * rr && e.hitCd <= 0) {
      e.hitCd = 0.65; hurtPlayer(e.dmg);
    }
  }

  // strikes (delayed lantern explosions etc.)
  for (let i = strikes.length - 1; i >= 0; i--) {
    const s = strikes[i];
    s.t += dt;
    if (s.kind === 'boom' && !s.done && s.t >= s.life * 0.55) {
      s.done = true;
      burst(s.x, s.y, '#ffb35c', 16, 190);
      if (dist2(player.x, player.y, s.x, s.y) < s.r * s.r) hurtPlayer(s.dmg);
    }
    if (s.t >= s.life) strikes.splice(i, 1);
  }

  // gems
  for (let i = gems.length - 1; i >= 0; i--) {
    const g = gems[i]; g.t += dt * 3;
    const d2 = dist2(g.x, g.y, p.x, p.y);
    if (d2 < tuning.magnetRadius * tuning.magnetRadius) {
      const d = Math.sqrt(d2) || 1, sp = 460;
      g.x += (p.x - g.x) / d * sp * dt; g.y += (p.y - g.y) / d * sp * dt;
    }
    if (d2 < 27 * 27) {
      gems.splice(i, 1);
      gainXp(g.v); AudioSys.pickup();
    }
  }

  // texts & particles
  for (let i = texts.length - 1; i >= 0; i--) { const t = texts[i]; t.t += dt; t.y -= 34 * dt; if (t.t >= t.life) texts.splice(i, 1); }
  for (let i = parts.length - 1; i >= 0; i--) {
    const q = parts[i]; q.t += dt; q.x += q.vx * dt; q.y += q.vy * dt; q.vx *= 0.92; q.vy *= 0.92;
    if (q.t >= q.life) parts.splice(i, 1);
  }
  if (shake > 0) shake = Math.max(0, shake - dt * 26);
  if (bossRef) bossfill.style.width = clamp(bossRef.hp / bossRef.maxHp * 100, 0, 100) + '%';
}

function gainXp(v) {
  player.xp += v;
  if (player.xp >= player.xpNext && phase === 'playing') {
    player.xp -= player.xpNext;
    player.level++;
    player.xpNext = Math.round(tuning.xpBase + player.level * tuning.xpGrowth + player.level * player.level * 0.55);
    openChoices();
  }
}

/* ---------------- level-up choices ---------------- */
function openChoices() {
  phase = 'levelup';
  AudioSys.levelup();
  burst(player.x, player.y, '#f3d27a', 26, 200);
  const avail = BLESSINGS.filter(b => stacks(b.id) < b.max);
  const picks = [];
  const pool = [...avail];
  while (picks.length < 3 && pool.length) {
    picks.push(pool.splice((Math.random() * pool.length) | 0, 1)[0]);
  }
  if (!picks.length) picks.push({ id: 'heal', deity: '天命', name: '天命垂青', max: 99, desc: () => '立即回复 45% 生命' });
  currentChoices = picks;
  choiceRow.innerHTML = '';
  picks.forEach((b, i) => {
    const btn = document.createElement('button');
    btn.type = 'button'; btn.className = 'choice';
    const s = stacks(b.id);
    btn.innerHTML = `<div class="deity">${b.deity}</div><div class="bname">${b.name}</div>` +
      `<div class="stack">${b.id === 'heal' ? '' : '当前 ' + s + ' 层 · 上限 ' + b.max + ' 层'}</div>` +
      `<div class="desc">${b.desc(s)}</div>`;
    btn.addEventListener('click', () => pickChoice(i));
    choiceRow.appendChild(btn);
  });
  choicesEl.hidden = false;
}
function pickChoice(i) {
  if (phase !== 'levelup' || !currentChoices[i]) return;
  const b = currentChoices[i];
  if (b.id === 'heal') player.hp = Math.min(player.maxHp, player.hp + player.maxHp * 0.45);
  else {
    player.bless[b.id] = stacks(b.id) + 1;
    if (b.id === 'moon') { player.maxHp += 8; player.hp += 8; }
    if (b.id === 'pill') { player.maxHp += 10; player.hp += 10; }
  }
  addText(player.x, player.y - 44, b.deity + ' · ' + b.name, '#f3d27a', 19);
  choicesEl.hidden = true;
  phase = 'playing';
  if (player.xp >= player.xpNext) gainXp(0); // chained level-ups
}

/* ---------------- run control ---------------- */
function fmtTime(s) { s = Math.max(0, Math.floor(s)); return ((s / 60) | 0) + ':' + String(s % 60).padStart(2, '0'); }
function startRun() {
  AudioSys.init();
  resetWorld();
  phase = 'playing';
  card.hidden = true; choicesEl.hidden = true; bossbar.hidden = true;
  hudEl.hidden = false;
  updateHud();
}
function endRun(res) {
  if (phase === 'over') return;
  result = res; phase = 'over';
  bossbar.hidden = true; choicesEl.hidden = true;
  const title = res === 'win' ? '弑神成功！' : res === 'dead' ? '陨落幽冥' : '力战而退';
  const sub = (res === 'win' ? '夸父倒下了，洪荒暗潮就此退去。'
    : res === 'dead' ? '后羿传人倒在了暗潮之中……'
    : '五分钟已到，你活着退出了战场。') +
    `\n存活 ${fmtTime(elapsed)} · 等级 ${player.level} · 击杀 ${kills}`;
  cardTitle.textContent = title; cardSub.textContent = sub;
  startBtn.textContent = '再来一局';
  card.hidden = false;
}
startBtn.addEventListener('click', startRun);
cardSub.textContent = '洪荒暗潮涌起，妖魔围城。你是后羿传人——在幽冥战场上活下去，夺取神仙祝福，在 4 分 30 秒迎战巨人夸父！\nWASD / 方向键移动（支持触屏摇杆），弓箭自动瞄准射击。击杀妖魔拾取灵珠升级，三选一请神赐福。';
cardTitle.textContent = '巨人杀手：洪荒暗潮';

/* ---------------- rendering ---------------- */
function drawPlayer(p, now) {
  ctx.save(); ctx.translate(p.x, p.y);
  // contact shadow
  ctx.fillStyle = 'rgba(0,0,0,0.4)'; ctx.beginPath(); ctx.ellipse(0, 14, 15, 5.5, 0, 0, TAU); ctx.fill();
  if (stacks('wheel')) { // wind-fire wheels
    ctx.fillStyle = 'rgba(255,110,40,0.75)';
    ctx.beginPath(); ctx.arc(-8, 13, 5 + Math.sin(now * 12) * 1.2, 0, TAU); ctx.arc(8, 13, 5 + Math.cos(now * 12) * 1.2, 0, TAU); ctx.fill();
  }
  const hurt = p.hurtT > 0;
  // robe
  ctx.fillStyle = hurt ? '#c33' : '#274b52';
  ctx.beginPath(); ctx.moveTo(-11, 14); ctx.lineTo(-6, -8); ctx.lineTo(6, -8); ctx.lineTo(11, 14); ctx.closePath(); ctx.fill();
  ctx.strokeStyle = '#c9a227'; ctx.lineWidth = 1.6; ctx.stroke();
  // head + topknot
  ctx.fillStyle = '#e8c39a'; ctx.beginPath(); ctx.arc(0, -14, 6.4, 0, TAU); ctx.fill();
  ctx.fillStyle = '#1c1c22'; ctx.beginPath(); ctx.arc(0, -20, 2.6, 0, TAU); ctx.fill();
  // bow toward aim
  ctx.save(); ctx.rotate(p.aim);
  ctx.strokeStyle = '#8a5a2b'; ctx.lineWidth = 2.6;
  ctx.beginPath(); ctx.arc(17, 0, 12, -1.15, 1.15); ctx.stroke();
  ctx.strokeStyle = 'rgba(240,240,230,0.85)'; ctx.lineWidth = 1;
  ctx.beginPath(); ctx.moveTo(17 + 12 * Math.cos(-1.15), 12 * Math.sin(-1.15)); ctx.lineTo(13, 0); ctx.lineTo(17 + 12 * Math.cos(1.15), 12 * Math.sin(1.15)); ctx.stroke();
  ctx.restore();
  ctx.restore();
}
function drawEnemy(e, now) {
  ctx.save(); ctx.translate(e.x, e.y);
  const bob = Math.sin(now * 6 + e.wob) * 1.6;
  ctx.fillStyle = 'rgba(0,0,0,0.38)'; ctx.beginPath(); ctx.ellipse(0, e.r * 0.82, e.r * 0.9, e.r * 0.3, 0, 0, TAU); ctx.fill();
  ctx.translate(0, bob * 0.4);
  const flash = e.flash > 0;
  const body = flash ? '#ffffff' : (ENEMY_TYPES[e.type] ? ENEMY_TYPES[e.type].color : '#8a6a3a');
  if (e.type === 'imp') {
    ctx.fillStyle = body; ctx.beginPath(); ctx.arc(0, 0, e.r, 0, TAU); ctx.fill();
    ctx.strokeStyle = body; ctx.lineWidth = 3;
    ctx.beginPath(); ctx.moveTo(-e.r * 0.6, -e.r * 0.6); ctx.lineTo(-e.r * 1.05, -e.r * 1.25); ctx.moveTo(e.r * 0.6, -e.r * 0.6); ctx.lineTo(e.r * 1.05, -e.r * 1.25); ctx.stroke();
  } else if (e.type === 'ghost') {
    ctx.fillStyle = body; ctx.beginPath(); ctx.ellipse(0, 0, e.r * 0.78, e.r * 1.1, 0, 0, TAU); ctx.fill();
    ctx.fillStyle = '#20242a'; ctx.beginPath(); ctx.ellipse(0, e.r * 0.28, e.r * 0.3, e.r * 0.42, 0, 0, TAU); ctx.fill();
  } else if (e.type === 'yaksha') {
    ctx.fillStyle = body; ctx.beginPath(); ctx.arc(0, 0, e.r, 0, TAU); ctx.fill();
    ctx.fillStyle = flash ? '#fff' : '#31435f'; ctx.beginPath(); ctx.arc(0, e.r * 0.42, e.r * 0.72, 0, TAU); ctx.fill();
    ctx.strokeStyle = '#d8d8de'; ctx.lineWidth = 2.4;
    ctx.beginPath(); ctx.moveTo(e.r * 0.9, -e.r * 0.9); ctx.lineTo(e.r * 1.35, -e.r * 0.1); ctx.moveTo(e.r * 1.35, -e.r * 0.1); ctx.lineTo(e.r * 1.12, -e.r * 0.28); ctx.moveTo(e.r * 1.35, -e.r * 0.1); ctx.lineTo(e.r * 1.55, -e.r * 0.02); ctx.stroke();
    ctx.strokeStyle = body; ctx.lineWidth = 3.4;
    ctx.beginPath(); ctx.moveTo(-e.r * 0.55, -e.r * 0.7); ctx.lineTo(-e.r * 0.95, -e.r * 1.2); ctx.moveTo(e.r * 0.55, -e.r * 0.7); ctx.lineTo(e.r * 0.95, -e.r * 1.2); ctx.stroke();
  } else if (e.type === 'lantern') {
    const glow = ctx.createRadialGradient(0, 0, 2, 0, 0, e.r * 2.1);
    glow.addColorStop(0, 'rgba(255,170,60,0.4)'); glow.addColorStop(1, 'rgba(255,170,60,0)');
    ctx.fillStyle = glow; ctx.beginPath(); ctx.arc(0, 0, e.r * 2.1, 0, TAU); ctx.fill();
    ctx.fillStyle = flash ? '#fff' : '#c33f27';
    ctx.beginPath(); ctx.ellipse(0, 0, e.r * 0.92, e.r * 1.05, 0, 0, TAU); ctx.fill();
    ctx.fillStyle = flash ? '#fff' : '#ffb35c'; ctx.beginPath(); ctx.ellipse(0, 0, e.r * 0.6, e.r * 0.74, 0, 0, TAU); ctx.fill();
    ctx.fillStyle = '#241a10'; ctx.beginPath(); ctx.arc(0, -2, 3.6, 0, TAU); ctx.fill();
    ctx.strokeStyle = '#8a2a1a'; ctx.lineWidth = 2; ctx.beginPath(); ctx.moveTo(0, e.r * 1.05); ctx.lineTo(0, e.r * 1.35); ctx.stroke();
  } else if (e.type === 'boss') {
    // Kuafu: giant bare-chested figure with peach-wood staff
    ctx.fillStyle = flash ? '#fff' : '#7a4a2e';
    ctx.beginPath(); ctx.ellipse(0, 6, e.r * 0.78, e.r * 0.92, 0, 0, TAU); ctx.fill(); // torso
    ctx.fillStyle = flash ? '#fff' : '#a06a3c';
    ctx.beginPath(); ctx.arc(0, -e.r * 0.78, e.r * 0.4, 0, TAU); ctx.fill(); // head
    ctx.strokeStyle = '#2c1c10'; ctx.lineWidth = 5; // wild hair
    for (let i = -2; i <= 2; i++) { ctx.beginPath(); ctx.moveTo(i * 7, -e.r * 1.05); ctx.lineTo(i * 11, -e.r * 1.38); ctx.stroke(); }
    ctx.strokeStyle = '#5a3a1c'; ctx.lineWidth = 7; // staff
    ctx.beginPath(); ctx.moveTo(e.r * 0.72, -e.r * 0.9); ctx.lineTo(e.r * 1.05, e.r * 0.95); ctx.stroke();
    ctx.fillStyle = '#7fae5a'; ctx.beginPath(); ctx.arc(e.r * 0.72, -e.r * 0.95, 8, 0, TAU); ctx.fill(); // peach branch leaves
    ctx.strokeStyle = flash ? '#fff' : '#7a4a2e'; ctx.lineWidth = 9; // arm
    ctx.beginPath(); ctx.moveTo(-e.r * 0.6, -e.r * 0.3); ctx.lineTo(-e.r * 1.0, e.r * 0.35); ctx.stroke();
  }
  // eyes
  if (e.type !== 'lantern') {
    ctx.fillStyle = '#ffdf6b';
    const ex = e.r * 0.34, ey = e.type === 'boss' ? -e.r * 0.82 : -e.r * 0.16;
    ctx.beginPath(); ctx.arc(-ex, ey, e.type === 'boss' ? 4 : 2.2, 0, TAU); ctx.arc(ex, ey, e.type === 'boss' ? 4 : 2.2, 0, TAU); ctx.fill();
  }
  if (e.slowT > 0) { ctx.fillStyle = 'rgba(140,210,255,0.3)'; ctx.beginPath(); ctx.arc(0, 0, e.r + 2, 0, TAU); ctx.fill(); }
  if ((e.elite || e.type === 'yaksha') && e.hp < e.maxHp) {
    ctx.fillStyle = 'rgba(0,0,0,0.55)'; ctx.fillRect(-e.r, -e.r - 12, e.r * 2, 4.5);
    ctx.fillStyle = e.boss ? '#e2483a' : '#c9a227'; ctx.fillRect(-e.r, -e.r - 12, e.r * 2 * clamp(e.hp / e.maxHp, 0, 1), 4.5);
  }
  ctx.restore();
}
function render(now) {
  ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
  const p = player || { x: ARENA / 2, y: ARENA / 2 };
  const camX = clamp(p.x - VW / 2, 0, Math.max(0, ARENA - VW));
  const camY = clamp(p.y - VH / 2, 0, Math.max(0, ARENA - VH));
  const shX = shake ? (Math.random() - 0.5) * shake : 0;
  const shY = shake ? (Math.random() - 0.5) * shake : 0;
  ctx.fillStyle = '#0b0f14'; ctx.fillRect(0, 0, VW, VH);
  ctx.save(); ctx.translate(-camX + shX, -camY + shY);
  // tiled background
  const S = 1024;
  const x0 = Math.floor(camX / S) * S, y0 = Math.floor(camY / S) * S;
  for (let x = x0; x < camX + VW + S; x += S) for (let y = y0; y < camY + VH + S; y += S) ctx.drawImage(bgCanvas, x, y);
  // arena border (vermillion wards)
  ctx.strokeStyle = 'rgba(216,68,58,0.85)'; ctx.lineWidth = 5; ctx.strokeRect(4, 4, ARENA - 8, ARENA - 8);
  ctx.fillStyle = 'rgba(243,210,122,0.9)';
  for (let i = 60; i < ARENA; i += 120) { ctx.fillRect(i, 0, 14, 7); ctx.fillRect(i, ARENA - 7, 14, 7); ctx.fillRect(0, i, 7, 14); ctx.fillRect(ARENA - 7, i, 7, 14); }
  // gems
  for (const g of gems || []) {
    const bob = Math.sin(g.t) * 2.4;
    ctx.save(); ctx.translate(g.x, g.y + bob);
    ctx.fillStyle = g.v >= 5 ? '#ffd76b' : '#57e6c9';
    ctx.shadowColor = ctx.fillStyle; ctx.shadowBlur = 9;
    ctx.rotate(Math.PI / 4); const s = g.v >= 5 ? 8 : 6; ctx.fillRect(-s / 2, -s / 2, s, s);
    ctx.restore();
  }
  // boss telegraphs
  for (const e of enemies || []) {
    if (!e.boss) continue;
    if (e.state === 'chargeTele') {
      ctx.fillStyle = 'rgba(255,60,40,0.16)';
      ctx.save(); ctx.translate(e.x, e.y); ctx.rotate(Math.atan2(e.ty, e.tx));
      ctx.fillRect(0, -e.r * 0.8, 560, e.r * 1.6); ctx.restore();
    }
    if (e.state === 'slamWind') {
      ctx.strokeStyle = 'rgba(255,80,50,0.85)'; ctx.lineWidth = 3;
      ctx.beginPath(); ctx.arc(e.x, e.y, 158, 0, TAU); ctx.stroke();
      ctx.fillStyle = 'rgba(255,60,40,0.10)'; ctx.beginPath(); ctx.arc(e.x, e.y, 158, 0, TAU); ctx.fill();
    }
  }
  // enemies, player, arrows
  for (const e of enemies || []) drawEnemy(e, now);
  if (player && phase !== 'over') drawPlayer(player, now);
  if (player && stacks('sword')) {
    const n = stacks('sword'), R = 80;
    for (let i = 0; i < n; i++) {
      const a = player.swordA + (i / n) * TAU;
      ctx.save(); ctx.translate(player.x + Math.cos(a) * R, player.y + Math.sin(a) * R); ctx.rotate(a + Math.PI / 2);
      ctx.fillStyle = '#dfe8ee'; ctx.fillRect(-2, -13, 4, 20);
      ctx.fillStyle = '#c9a227'; ctx.fillRect(-4.5, 6, 9, 3.4);
      ctx.restore();
    }
  }
  ctx.strokeStyle = '#f5e2ac'; ctx.lineWidth = 2.4; ctx.lineCap = 'round';
  for (const a of arrows || []) {
    ctx.beginPath(); ctx.moveTo(a.x - a.vx * 0.022, a.y - a.vy * 0.022); ctx.lineTo(a.x, a.y); ctx.stroke();
  }
  // strikes & effects
  for (const s of strikes || []) {
    const k = s.t / s.life;
    if (s.kind === 'bolt') {
      ctx.strokeStyle = `rgba(255,240,170,${1 - k})`; ctx.lineWidth = 2.6;
      ctx.beginPath(); ctx.moveTo(s.x1, s.y1);
      const mx = (s.x1 + s.x2) / 2 + (Math.random() - 0.5) * 26, my = (s.y1 + s.y2) / 2 + (Math.random() - 0.5) * 26;
      ctx.lineTo(mx, my); ctx.lineTo(s.x2, s.y2); ctx.stroke();
    } else if (s.kind === 'skybolt') {
      ctx.strokeStyle = `rgba(255,236,160,${1 - k})`; ctx.lineWidth = 6;
      ctx.beginPath(); ctx.moveTo(s.x + 14, s.y - 460); ctx.lineTo(s.x - 8, s.y - 200); ctx.lineTo(s.x, s.y); ctx.stroke();
    } else if (s.kind === 'ring') {
      ctx.strokeStyle = s.color || '#fff'; ctx.globalAlpha = 1 - k; ctx.lineWidth = 4;
      ctx.beginPath(); ctx.arc(s.x, s.y, s.r * (0.35 + 0.65 * k), 0, TAU); ctx.stroke(); ctx.globalAlpha = 1;
    } else if (s.kind === 'boom') {
      ctx.fillStyle = `rgba(255,150,50,${0.5 * (1 - k)})`;
      ctx.beginPath(); ctx.arc(s.x, s.y, s.r * (0.4 + 0.6 * k), 0, TAU); ctx.fill();
    }
  }
  // particles
  for (const q of parts || []) {
    ctx.globalAlpha = 1 - q.t / q.life; ctx.fillStyle = q.color;
    ctx.beginPath(); ctx.arc(q.x, q.y, q.r, 0, TAU); ctx.fill();
  }
  ctx.globalAlpha = 1;
  // floating texts
  ctx.textAlign = 'center';
  for (const t of texts || []) {
    ctx.globalAlpha = 1 - (t.t / t.life) * 0.8;
    ctx.font = `800 ${t.size}px system-ui, sans-serif`;
    ctx.fillStyle = t.color; ctx.fillText(t.str, t.x, t.y);
  }
  ctx.globalAlpha = 1;
  ctx.restore();
  // drifting fog vignette
  const vg = ctx.createRadialGradient(VW / 2, VH / 2, Math.min(VW, VH) * 0.42, VW / 2, VH / 2, Math.max(VW, VH) * 0.78);
  vg.addColorStop(0, 'rgba(0,0,0,0)'); vg.addColorStop(1, 'rgba(2,4,8,0.55)');
  ctx.fillStyle = vg; ctx.fillRect(0, 0, VW, VH);
  if (player && player.hurtT > 0.12) { ctx.fillStyle = 'rgba(200,30,20,0.13)'; ctx.fillRect(0, 0, VW, VH); }
}

/* ---------------- HUD ---------------- */
let hudT = 0;
function updateHud() {
  if (!player) return;
  hpfill.style.width = clamp(player.hp / player.maxHp * 100, 0, 100) + '%';
  hptext.textContent = `${Math.ceil(player.hp)} / ${Math.round(player.maxHp)}`;
  xpfill.style.width = clamp(player.xp / player.xpNext * 100, 0, 100) + '%';
  lvlEl.textContent = 'Lv.' + player.level;
  timerEl.textContent = fmtTime(elapsed);
  killsEl.textContent = '击杀 ' + kills;
}

/* ---------------- main loop ---------------- */
let lastTs = 0;
function loop(ts) {
  requestAnimationFrame(loop);
  const now = ts / 1000;
  let dt = Math.min(0.05, lastTs ? now - lastTs : 0.016);
  lastTs = now;
  if (dt > 0) fpsAvg = lerp(fpsAvg, 1 / dt, 0.05);
  if (phase === 'playing') update(dt);
  render(now);
  hudT += dt;
  if (hudT > 0.12 && phase !== 'menu') { hudT = 0; updateHud(); }
}
resetWorld();
requestAnimationFrame(loop);

/* ---------------- OpenGame test hook ---------------- */
window.__omGame = {
  getState() {
    return {
      selfId: 'player-1',
      players: { 'player-1': { connected: true, x: Math.round(player.x), y: Math.round(player.y), z: 0 } },
      phase, result, level: player.level, kills, time: Math.round(elapsed),
    };
  },
  getStats() {
    return {
      fps: Math.round(fpsAvg), drawCalls: 0, triangles: 0,
      entities: (enemies ? enemies.length : 0) + (arrows ? arrows.length : 0) + (gems ? gems.length : 0),
      tick,
    };
  },
  sendAction(a) {
    if (!a || typeof a !== 'object') return;
    if (a.type === 'start' || a.type === 'restart') startRun();
    else if (a.type === 'choose') pickChoice(a.index | 0);
    else if (a.type === 'warp') { elapsed = Math.max(elapsed, a.seconds || 0); }
    else if (a.type === 'levelup') { if (phase === 'playing') { player.xp = player.xpNext; gainXp(0); } }
  },
  runSelfTests() {
    return {
      hookPresent: true,
      blessingPoolAtLeast8: { pass: BLESSINGS.length >= 8, detail: String(BLESSINGS.length) },
      playerSpawned: !!(player && isFinite(player.x) && isFinite(player.y)),
      phasesValid: ['menu', 'playing', 'levelup', 'over'].includes(phase),
      bossConfigured: tuning.bossAtSeconds > 0 && tuning.bossAtSeconds < tuning.runSeconds,
      arenaBounds: player.x >= 0 && player.x <= ARENA && player.y >= 0 && player.y <= ARENA,
    };
  },
  tuning: {
    get: () => ({ ...tuning }),
    set: (patch) => { if (patch && typeof patch === 'object') tuning = { ...tuning, ...patch }; },
  },
};
