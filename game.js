// 指尖切果 —— 用摄像头识别食指指尖，挥手切水果。
// 手部识别：MediaPipe Hand Landmarker（文件都在 vendor/ 里，不依赖外网）。
import { FilesetResolver, HandLandmarker, FaceLandmarker } from './vendor/vision_bundle.mjs';
import { LOOKS, createAvatar, updateFace, drawAvatar, drawCartoonHand } from './avatar.js';

const TAU = Math.PI * 2;
const $ = (s) => document.querySelector(s);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const lerp = (a, b, t) => a + (b - a) * t;
const rand = (a = 1, b) => (b === undefined ? Math.random() * a : a + Math.random() * (b - a));
const pick = (arr) => arr[(Math.random() * arr.length) | 0];
const params = new URLSearchParams(location.search);
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;

// ---------- 可调的手感参数 ----------
const ZOOM = 1.14;          // 摄像头画面放大一点：手不用伸到镜头边缘就能够到屏幕边缘
const GRAV = 0.95;          // 重力（屏幕高度/秒²）。比触屏游戏"飘"，给摄像头留反应时间
const SLICE_HAND = 0.42;    // 指尖速度超过这个值（屏幕高度/秒）才算一刀
const SLICE_POINTER = 0.22;
const HIT_PAD = 1.14;       // 判定半径略大于水果，抵消识别延迟
const COMBO_MS = 480;       // 同一只手在这段时间内连续切到，算一次连切
const TRAIL_MS = 230;
const DWELL_S = 0.9;        // 指尖在圆圈里停多久算选中
const BLADE_KEEP_MS = 350;  // 手短暂丢失（挥太快糊掉）时，刀光保留多久

const video = $('#cam');
const canvas = $('#stage');
const ctx = canvas.getContext('2d');
const acv = $('#avatar'), actx = acv.getContext('2d');   // 卡通头像画在这一层，盖住摄像头画面
let W = 0, H = 0, DPR = 1, R = 50;
const view = { ox: 0, oy: 0, dw: 1, dh: 1 };

function layoutVideo() {
  const vw = video.videoWidth || 1280, vh = video.videoHeight || 720;
  const s = Math.max(W / vw, H / vh) * ZOOM;
  view.dw = vw * s; view.dh = vh * s;
  view.ox = (W - view.dw) / 2;
  view.oy = -(view.dh - H) * 0.25;      // 多裁掉下面：指尖在屏幕底部时，手掌还在镜头里
  Object.assign(video.style, { width: view.dw + 'px', height: view.dh + 'px', left: view.ox + 'px', top: view.oy + 'px' });
}
function resize() {
  DPR = Math.min(window.devicePixelRatio || 1, 2);
  W = window.innerWidth; H = window.innerHeight;
  canvas.width = acv.width = Math.round(W * DPR); canvas.height = acv.height = Math.round(H * DPR);
  R = clamp(Math.min(W, H) * 0.085, 36, 88);
  layoutVideo();
}
// 识别结果是 0~1 的画面坐标；镜像后换算到屏幕
const toScreen = (lm) => ({ x: view.ox + (1 - lm.x) * view.dw, y: view.oy + lm.y * view.dh });

// =====================================================================
//  水果：全部用代码画，先各自画成贴图（整果 + 切开的两半）
// =====================================================================
const SPR = 384, PAD = 1.3;   // 贴图边长；水果半径 1 占贴图半边的 1/PAD，留出叶子和光晕的位置
function rng(seed) {
  return () => {
    seed = (seed + 0x6D2B79F5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function makeSprite(draw, halo) {
  const c = document.createElement('canvas'); c.width = c.height = SPR;
  const g = c.getContext('2d');
  g.translate(SPR / 2, SPR / 2); g.scale(SPR / 2 / PAD, SPR / 2 / PAD);
  if (halo) {   // 背后一圈柔和的暗影，让水果在杂乱的摄像头画面上也看得清
    const h = g.createRadialGradient(0, 0, 0.7, 0, 0, PAD);
    h.addColorStop(0, halo); h.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = h; g.beginPath(); g.arc(0, 0, PAD, 0, TAU); g.fill();
  }
  draw(g);
  return c;
}
function ball(g, light, base, dark, r = 1) {
  const gr = g.createRadialGradient(-0.36 * r, -0.42 * r, 0.05 * r, 0, 0, 1.06 * r);
  gr.addColorStop(0, light); gr.addColorStop(0.5, base); gr.addColorStop(1, dark);
  g.fillStyle = gr; g.beginPath(); g.arc(0, 0, r, 0, TAU); g.fill();
}
function radial(g, inner, outer, r = 1) {
  const gr = g.createRadialGradient(0, 0, 0.02, 0, 0, r);
  gr.addColorStop(0, inner); gr.addColorStop(1, outer); return gr;
}
function disc(g, r, fill) { g.fillStyle = fill; g.beginPath(); g.arc(0, 0, r, 0, TAU); g.fill(); }
function gloss(g, a = 0.55) {
  g.save(); g.fillStyle = '#fff';
  g.globalAlpha = a; g.beginPath(); g.ellipse(-0.4, -0.5, 0.2, 0.1, -0.65, 0, TAU); g.fill();
  g.globalAlpha = a * 0.5; g.beginPath(); g.ellipse(-0.64, -0.18, 0.05, 0.1, -0.2, 0, TAU); g.fill();
  g.restore();
}
function leaf(g, x, y, rot, len = 0.42, color = '#4caf50') {
  g.save(); g.translate(x, y); g.rotate(rot);
  g.fillStyle = color; g.beginPath(); g.moveTo(0, 0);
  g.quadraticCurveTo(len * 0.5, -len * 0.45, len, 0); g.quadraticCurveTo(len * 0.5, len * 0.45, 0, 0); g.fill();
  g.strokeStyle = 'rgba(0,0,0,.22)'; g.lineWidth = 0.025; g.beginPath(); g.moveTo(0.04, 0); g.lineTo(len * 0.9, 0); g.stroke();
  g.restore();
}
function stem(g, x, y, dx, dy, w = 0.07, color = '#6b4a2b') {
  g.strokeStyle = color; g.lineWidth = w; g.lineCap = 'round';
  g.beginPath(); g.moveTo(x, y); g.quadraticCurveTo(x, y + dy * 0.6, x + dx, y + dy); g.stroke();
}
function seedsRing(g, n, rad, len, wid, color, rnd, jitter = 0.05) {
  g.fillStyle = color;
  for (let i = 0; i < n; i++) {
    const a = (i / n) * TAU + rnd() * 0.3, rr = rad + (rnd() - 0.5) * jitter * 2;
    g.save(); g.translate(Math.cos(a) * rr, Math.sin(a) * rr); g.rotate(a);
    g.beginPath(); g.ellipse(0, 0, len, wid, 0, 0, TAU); g.fill(); g.restore();
  }
}
function spokes(g, n, r0, r1, color, w = 0.035) {
  g.strokeStyle = color; g.lineWidth = w; g.lineCap = 'round';
  for (let i = 0; i < n; i++) {
    const a = (i / n) * TAU;
    g.beginPath(); g.moveTo(Math.cos(a) * r0, Math.sin(a) * r0); g.lineTo(Math.cos(a) * r1, Math.sin(a) * r1); g.stroke();
  }
}
function speckle(g, n, maxR, size, color, rnd) {
  g.fillStyle = color;
  for (let i = 0; i < n; i++) {
    const a = rnd() * TAU, d = Math.sqrt(rnd()) * maxR;
    g.beginPath(); g.arc(Math.cos(a) * d, Math.sin(a) * d, size * (0.7 + rnd() * 0.6), 0, TAU); g.fill();
  }
}
function flap(g, x, y, rot, len, outline) {   // 火龙果的鳞片
  g.save(); g.translate(x, y); g.rotate(rot);
  const lg = g.createLinearGradient(0, 0, len, 0);
  lg.addColorStop(0, '#e0257c'); lg.addColorStop(0.5, '#f0609f'); lg.addColorStop(1, '#93d552');
  g.fillStyle = lg; g.beginPath(); g.moveTo(0, -len * 0.34);
  g.quadraticCurveTo(len * 0.6, -len * 0.3, len, 0); g.quadraticCurveTo(len * 0.6, len * 0.3, 0, len * 0.34); g.closePath(); g.fill();
  if (outline) { g.strokeStyle = 'rgba(120,10,60,.3)'; g.lineWidth = 0.022; g.stroke(); }
  g.restore();
}
function starPath(g, R1, R2, n = 5) {
  g.beginPath();
  for (let i = 0; i < n * 2; i++) {
    const a = -Math.PI / 2 + (i * Math.PI) / n, r = i % 2 ? R2 : R1;
    g[i ? 'lineTo' : 'moveTo'](Math.cos(a) * r, Math.sin(a) * r);
  }
  g.closePath();
}

// whole(g)：画整果（半径 1）。face(g)：画切面（正圆，合成时会压扁成椭圆）。
const F = {
  watermelon: {
    name: '西瓜', size: 1.32, pts: 10, juice: '#ff4f6a',
    whole(g) {
      g.save(); g.beginPath(); g.arc(0, 0, 1, 0, TAU); g.clip();
      ball(g, '#8fe27c', '#2e9b42', '#0f4a25');
      g.strokeStyle = 'rgba(10,62,30,.8)'; g.lineWidth = 0.12; g.lineCap = 'round';
      for (let i = -3; i <= 3; i++) {
        const x = i * 0.3;
        g.beginPath(); g.moveTo(x * 0.15, -1.05);
        g.bezierCurveTo(x * 1.9 + 0.07, -0.45, x * 1.9 - 0.07, 0.45, x * 0.15, 1.05); g.stroke();
      }
      g.restore(); gloss(g);
    },
    face(g) {
      disc(g, 1, '#2e9b42'); disc(g, 0.93, '#eaf7cf'); disc(g, 0.85, radial(g, '#ff7286', '#ee3855', 0.85));
      seedsRing(g, 9, 0.5, 0.075, 0.042, '#2a1a12', rng(7), 0.1);
    },
  },
  orange: {
    name: '橙子', size: 1, pts: 10, juice: '#ffa62b',
    whole(g) {
      ball(g, '#ffd98a', '#ff9a1f', '#c45c06');
      speckle(g, 80, 0.93, 0.016, 'rgba(160,70,0,.2)', rng(11));
      g.fillStyle = '#4f7d2a'; g.beginPath(); g.ellipse(0.04, -0.9, 0.09, 0.05, 0.2, 0, TAU); g.fill();
      leaf(g, 0.07, -0.93, -0.5, 0.42, '#58a83a'); gloss(g);
    },
    face(g) {
      disc(g, 1, '#f58a12'); disc(g, 0.92, '#ffe8c4'); disc(g, 0.84, radial(g, '#ffc85a', '#ff9c1a', 0.84));
      spokes(g, 10, 0.08, 0.84, '#ffe8c4', 0.04); disc(g, 0.1, '#ffe8c4');
    },
  },
  apple: {
    name: '苹果', size: 1, pts: 10, juice: '#fff0c2',
    whole(g) {
      g.save(); g.beginPath(); g.moveTo(0, -0.82);
      g.bezierCurveTo(0.35, -1.08, 1.05, -0.85, 1.0, -0.1); g.bezierCurveTo(0.97, 0.6, 0.5, 1.03, 0, 0.96);
      g.bezierCurveTo(-0.5, 1.03, -0.97, 0.6, -1.0, -0.1); g.bezierCurveTo(-1.05, -0.85, -0.35, -1.08, 0, -0.82);
      g.closePath(); g.clip();
      ball(g, '#ff9484', '#e02a3a', '#860d1c', 1.12);
      speckle(g, 36, 0.9, 0.012, 'rgba(255,230,170,.35)', rng(21));
      g.restore();
      stem(g, 0, -0.8, 0.1, -0.38); leaf(g, 0.06, -1.0, -0.35, 0.46, '#5cb85c'); gloss(g);
    },
    face(g) {
      disc(g, 1, '#d42535'); disc(g, 0.94, radial(g, '#fffbe8', '#ffeec2', 0.94));
      g.strokeStyle = 'rgba(190,160,90,.55)'; g.lineWidth = 0.03; g.beginPath(); g.ellipse(0, 0, 0.3, 0.42, 0, 0, TAU); g.stroke();
      g.fillStyle = '#5a3418';
      for (const s of [-1, 1]) { g.beginPath(); g.ellipse(s * 0.11, 0, 0.06, 0.14, s * 0.25, 0, TAU); g.fill(); }
    },
  },
  kiwi: {
    name: '猕猴桃', size: 0.92, pts: 10, juice: '#9bd94a',
    whole(g) {
      ball(g, '#cfab6f', '#8f6a39', '#473014');
      const r = rng(5); g.strokeStyle = 'rgba(60,40,15,.33)'; g.lineWidth = 0.015; g.lineCap = 'round';
      for (let i = 0; i < 190; i++) {
        const a = r() * TAU, d = Math.sqrt(r()) * 0.97, x = Math.cos(a) * d, y = Math.sin(a) * d, fa = a + (r() - 0.5);
        g.beginPath(); g.moveTo(x, y); g.lineTo(x + Math.cos(fa) * 0.06, y + Math.sin(fa) * 0.06); g.stroke();
      }
      gloss(g, 0.28);
    },
    face(g) {
      disc(g, 1, '#8f6a39'); disc(g, 0.94, radial(g, '#d2f08a', '#77bd34', 0.94));
      spokes(g, 30, 0.26, 0.82, 'rgba(255,255,255,.22)', 0.03);
      disc(g, 0.24, '#f3f6d6'); seedsRing(g, 18, 0.37, 0.05, 0.026, '#1c1a10', rng(9), 0.04);
    },
  },
  lemon: {
    name: '柠檬', size: 0.95, pts: 10, juice: '#fff06a',
    whole(g) {
      g.save(); g.beginPath(); g.moveTo(-1.12, 0);
      g.bezierCurveTo(-0.95, -0.2, -0.75, -0.84, 0, -0.84); g.bezierCurveTo(0.75, -0.84, 0.95, -0.2, 1.12, 0);
      g.bezierCurveTo(0.95, 0.2, 0.75, 0.84, 0, 0.84); g.bezierCurveTo(-0.75, 0.84, -0.95, 0.2, -1.12, 0);
      g.closePath(); g.clip();
      ball(g, '#fff8a8', '#f6d51f', '#bf9205', 1.2);
      speckle(g, 70, 0.95, 0.015, 'rgba(170,120,0,.18)', rng(13));
      g.restore(); gloss(g, 0.5);
    },
    face(g) {
      disc(g, 1, '#f2cf1c'); disc(g, 0.92, '#fffbe0'); disc(g, 0.84, radial(g, '#fff6ad', '#f6de45', 0.84));
      spokes(g, 8, 0.07, 0.84, '#fffbe0', 0.04); disc(g, 0.08, '#fffbe0');
    },
  },
  peach: {
    name: '桃子', size: 1.02, pts: 10, juice: '#ffb85c',
    whole(g) {
      g.save(); g.beginPath(); g.arc(0, 0, 1, 0, TAU); g.clip();
      const lg = g.createLinearGradient(-0.8, 0.8, 0.8, -0.8);
      lg.addColorStop(0, '#ffd98a'); lg.addColorStop(0.55, '#ff9a7a'); lg.addColorStop(1, '#ee4b63');
      g.fillStyle = lg; g.fillRect(-1, -1, 2, 2);
      const sh = g.createRadialGradient(-0.36, -0.42, 0.05, 0, 0, 1.06);
      sh.addColorStop(0, 'rgba(255,255,255,.45)'); sh.addColorStop(0.5, 'rgba(255,255,255,0)'); sh.addColorStop(1, 'rgba(120,20,40,.45)');
      g.fillStyle = sh; g.fillRect(-1, -1, 2, 2);
      g.strokeStyle = 'rgba(160,40,60,.42)'; g.lineWidth = 0.05; g.lineCap = 'round';
      g.beginPath(); g.moveTo(0.02, -0.98); g.bezierCurveTo(-0.3, -0.5, -0.32, 0.2, -0.05, 0.75); g.stroke();
      g.restore(); leaf(g, 0.02, -0.95, -0.25, 0.5, '#57a845'); gloss(g, 0.32);
    },
    face(g) {
      disc(g, 1, '#f0607a'); disc(g, 0.94, '#ffd06a');
      const t = g.createRadialGradient(0, 0, 0.25, 0, 0, 0.62);
      t.addColorStop(0, 'rgba(226,70,50,.85)'); t.addColorStop(1, 'rgba(226,70,50,0)'); disc(g, 0.62, t);
      disc(g, 0.3, radial(g, '#9a4a24', '#6b2f14', 0.3));
      g.strokeStyle = 'rgba(50,20,8,.5)'; g.lineWidth = 0.025;
      for (const y of [-0.12, 0, 0.12]) { g.beginPath(); g.moveTo(-0.18, y); g.quadraticCurveTo(0, y + 0.06, 0.18, y); g.stroke(); }
    },
  },
  dragon: {
    name: '火龙果', size: 1.08, pts: 10, juice: '#ff5fa8',
    whole(g) {
      const r = rng(3);
      for (let i = 0; i < 9; i++) {
        const a = -Math.PI / 2 + (i / 9) * TAU + (r() - 0.5) * 0.2;
        flap(g, Math.cos(a) * 0.84, Math.sin(a) * 0.84, a + (i % 2 ? 0.35 : -0.35), 0.44);
      }
      ball(g, '#ff86bd', '#e0257c', '#8c0e4a');
      for (const [x, y, a] of [[-0.3, -0.2, -2.2], [0.35, -0.35, -0.9], [0.1, 0.3, 0.6], [-0.45, 0.4, 2.4], [0.5, 0.2, 0.2]]) flap(g, x, y, a, 0.34, true);
      gloss(g, 0.4);
    },
    face(g) {
      disc(g, 1, '#e0257c'); disc(g, 0.9, radial(g, '#ffffff', '#f6f4ee', 0.9));
      speckle(g, 70, 0.84, 0.022, 'rgba(20,16,16,.85)', rng(17));
    },
  },
  coconut: {
    name: '椰子', size: 1.12, pts: 10, juice: '#f4f1e6',
    whole(g) {
      ball(g, '#c09162', '#74492a', '#33200f');
      const r = rng(23); g.lineCap = 'round';
      for (let i = 0; i < 110; i++) {
        const a = r() * TAU, d = Math.sqrt(r()) * 0.95, x = Math.cos(a) * d, y = Math.sin(a) * d;
        g.strokeStyle = r() > 0.5 ? 'rgba(40,22,8,.3)' : 'rgba(230,190,140,.22)'; g.lineWidth = 0.014 + r() * 0.012;
        g.beginPath(); g.moveTo(x, y); g.quadraticCurveTo(x + 0.04, y + 0.1, x + (r() - 0.5) * 0.1, y + 0.2); g.stroke();
      }
      g.fillStyle = 'rgba(30,16,6,.75)';
      for (const [x, y] of [[-0.16, -0.56], [0.16, -0.56], [0, -0.32]]) { g.beginPath(); g.ellipse(x, y, 0.075, 0.06, 0, 0, TAU); g.fill(); }
      gloss(g, 0.2);
    },
    face(g) {
      disc(g, 1, '#6b4324'); disc(g, 0.9, '#fffdf6'); disc(g, 0.56, radial(g, '#efe9db', '#cdc1a9', 0.56));
      g.strokeStyle = 'rgba(120,100,70,.35)'; g.lineWidth = 0.03; g.beginPath(); g.arc(0, 0, 0.56, 0, TAU); g.stroke();
    },
  },
  plum: {
    name: '李子', size: 0.76, pts: 15, juice: '#b46bff',
    whole(g) {
      ball(g, '#bb92ea', '#5c2b8a', '#270d42');
      g.strokeStyle = 'rgba(30,8,60,.45)'; g.lineWidth = 0.05; g.lineCap = 'round';
      g.beginPath(); g.moveTo(0.02, -0.97); g.bezierCurveTo(0.3, -0.4, 0.3, 0.2, 0.08, 0.7); g.stroke();
      stem(g, 0, -0.9, -0.08, -0.3, 0.07, '#5a4326'); gloss(g, 0.5);
    },
    face(g) {
      disc(g, 1, '#5c2b8a'); disc(g, 0.92, radial(g, '#ffdc6e', '#f0a52a', 0.92));
      g.fillStyle = '#8a5424'; g.beginPath(); g.ellipse(0, 0, 0.26, 0.34, 0, 0, TAU); g.fill();
    },
  },
  // 金色星星果：切到会下 5 秒果雨
  star: {
    name: '星星果', size: 1.0, pts: 30, juice: '#ffe14d', star: true, halo: 'rgba(255,214,70,.6)',
    whole(g) {
      g.lineJoin = 'round';
      starPath(g, 1.02, 0.52); g.strokeStyle = '#d98f00'; g.lineWidth = 0.16; g.stroke();
      const gr = g.createRadialGradient(-0.25, -0.3, 0.05, 0, 0, 1.05);
      gr.addColorStop(0, '#fffbd0'); gr.addColorStop(0.5, '#ffd92e'); gr.addColorStop(1, '#f0a400');
      g.fillStyle = gr; g.fill();
      g.strokeStyle = 'rgba(200,120,0,.4)'; g.lineWidth = 0.04;
      for (let i = 0; i < 5; i++) { const a = -Math.PI / 2 + (i * TAU) / 5; g.beginPath(); g.moveTo(0, 0); g.lineTo(Math.cos(a) * 0.9, Math.sin(a) * 0.9); g.stroke(); }
      gloss(g, 0.6);
    },
    face(g) {
      g.scale(0.74, 1); disc(g, 1, '#eda800'); disc(g, 0.88, radial(g, '#fffbd8', '#ffec8a', 0.88));
      seedsRing(g, 5, 0.34, 0.07, 0.04, '#9a6a14', rng(31), 0);
    },
  },
  // 刺球：碰到要吃亏
  spike: {
    name: '刺球', size: 1.0, hazard: true, halo: 'rgba(255,60,40,.45)',
    whole(g) {
      for (let i = 0; i < 14; i++) {
        const a = (i / 14) * TAU, w = 0.2;
        g.fillStyle = i % 2 ? '#141b27' : '#232e40';
        g.beginPath();
        g.moveTo(Math.cos(a - w) * 0.78, Math.sin(a - w) * 0.78);
        g.lineTo(Math.cos(a) * 1.24, Math.sin(a) * 1.24);
        g.lineTo(Math.cos(a + w) * 0.78, Math.sin(a + w) * 0.78); g.closePath(); g.fill();
      }
      ball(g, '#66788f', '#232c3b', '#080b12', 0.86);
      const core = g.createRadialGradient(0, 0, 0.02, 0, 0, 0.5);
      core.addColorStop(0, 'rgba(255,214,150,1)'); core.addColorStop(0.3, 'rgba(255,84,50,.95)'); core.addColorStop(1, 'rgba(255,60,40,0)');
      g.fillStyle = core; g.beginPath(); g.arc(0, 0, 0.5, 0, TAU); g.fill();
      gloss(g, 0.25);
    },
  },
};
function halfSprite(T, top) {
  return makeSprite((g) => {
    g.save(); g.beginPath(); g.rect(-PAD, top ? -PAD : 0, PAD * 2, PAD); g.clip(); T.whole(g); g.restore();
    g.save(); g.scale(1, 0.34); T.face(g);
    g.strokeStyle = 'rgba(0,0,0,.18)'; g.lineWidth = 0.03; g.beginPath(); g.arc(0, 0, 0.985, 0, TAU); g.stroke();
    g.restore();
  });
}
for (const k in F) {
  const T = F[k]; T.key = k;
  T.sprite = makeSprite((g) => T.whole(g), T.halo || 'rgba(2,10,14,.5)');
  if (T.face) { T.halfA = halfSprite(T, true); T.halfB = halfSprite(T, false); }
}
const NORMAL = Object.values(F).filter((t) => !t.hazard && !t.star);

// =====================================================================
//  声音：全部现场合成，不需要音频文件
// =====================================================================
const sfx = (() => {
  let ac = null, out = null, noise = null, muted = false;
  function init() {
    if (ac) { if (ac.state === 'suspended') ac.resume(); return; }
    const AC = window.AudioContext || window.webkitAudioContext; if (!AC) return;
    ac = new AC(); out = ac.createGain(); out.gain.value = 0.7;
    const comp = ac.createDynamicsCompressor(); out.connect(comp); comp.connect(ac.destination);
    noise = ac.createBuffer(1, ac.sampleRate, ac.sampleRate);
    const d = noise.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  }
  const live = () => ac && !muted && ac.state === 'running';
  function env(g, t, a, peak, d) {
    g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(peak, t + a); g.gain.exponentialRampToValueAtTime(0.0001, t + a + d);
  }
  function tone(type, f0, f1, dur, peak, delay = 0) {
    if (!live()) return;
    const t = ac.currentTime + delay, o = ac.createOscillator(), g = ac.createGain();
    o.type = type; o.frequency.setValueAtTime(f0, t); if (f1 !== f0) o.frequency.exponentialRampToValueAtTime(f1, t + dur);
    env(g, t, 0.008, peak, dur); o.connect(g); g.connect(out); o.start(t); o.stop(t + dur + 0.06);
  }
  function hiss(f0, f1, q, dur, peak, type = 'bandpass', delay = 0) {
    if (!live()) return;
    const t = ac.currentTime + delay, s = ac.createBufferSource(), f = ac.createBiquadFilter(), g = ac.createGain();
    s.buffer = noise; s.loop = true; f.type = type; f.Q.value = q;
    f.frequency.setValueAtTime(f0, t); f.frequency.exponentialRampToValueAtTime(f1, t + dur);
    env(g, t, dur * 0.3, peak, dur * 0.7); s.connect(f); f.connect(g); g.connect(out); s.start(t, Math.random() * 0.5); s.stop(t + dur + 0.06);
  }
  const NOTES = [0, 4, 7, 12, 16, 19, 24];
  return {
    init,
    get muted() { return muted; },
    toggle() { muted = !muted; return muted; },
    swish(v) { hiss(900, 3600 + 1200 * Math.min(v, 3), 1.4, 0.16, 0.15); },
    splat(size) { hiss(1900, 300, 0.8, 0.14, 0.5, 'lowpass'); tone('sine', 430 / size, 130 / size, 0.12, 0.34); },
    boom() { tone('sine', 150, 38, 0.5, 0.9); hiss(2400, 120, 0.7, 0.45, 0.6, 'lowpass'); },
    miss() { tone('triangle', 330, 150, 0.28, 0.24); },
    select() { tone('triangle', 660, 660, 0.07, 0.24); tone('triangle', 990, 990, 0.1, 0.24, 0.07); },
    combo(n) { for (let i = 0; i < Math.min(n, 7); i++) { const f = 523.25 * 2 ** (NOTES[i] / 12); tone('triangle', f, f, 0.13, 0.2, i * 0.06); } },
    start() { for (let i = 0; i < 3; i++) { const f = 392 * 2 ** ([0, 5, 12][i] / 12); tone('triangle', f, f, 0.12, 0.22, i * 0.09); } },
    over() { for (let i = 0; i < 4; i++) { const f = 523.25 * 2 ** ([12, 7, 4, 0][i] / 12); tone('triangle', f, f, 0.22, 0.2, i * 0.13); } },
  };
})();

// =====================================================================
//  游戏状态
// =====================================================================
const S = {
  state: 'title', mode: 'timed', score: 0, best: 0, hearts: 3, timeLeft: 60, gt: 0,
  sliced: 0, maxCombo: 0, nextWave: 0, queue: [], nextStar: 0, frenzyUntil: 0, nextFrenzy: 0,
  ending: false, overAt: 0, overWhy: '', shake: 0, camOn: false, modelReady: false,
  hands: [], handsAt: 0, practiceAt: 0, dwellGuard: 0, detMs: 0, detN: 0, delegate: '', freeze: false,
};
const fruits = [], halves = [], drops = [], fxs = [], pops = [];
const blades = new Map();
const el = {
  score: $('#score'), best: $('#best'), timer: $('#timer'), timerNum: $('#timer span'), hearts: [...document.querySelectorAll('#hearts svg')],
  banner: $('#banner'), track: $('#track'), status: $('#status'), flash: $('#flash'), debug: $('#debug'),
};
const store = {
  get(k) { try { return +localStorage.getItem('fingertip-slice.' + k) || 0; } catch { return 0; } },
  set(k, v) { try { localStorage.setItem('fingertip-slice.' + k, v); } catch { /* 存不了就算了 */ } },
};
// 默认用卡通头像代替真人画面（不露脸）；玩家可以换形象，也可以改回真实画面
Object.assign(S, { avatarOn: !store.get('realcam'), look: store.get('look') % LOOKS.length, faceN: 0, faceMs: 0, faceReady: false });
const avatar = createAvatar();
function applyAvatarMode() {
  document.body.classList.toggle('avatar', S.avatarOn);
  $('#btnShowCam').textContent = S.avatarOn ? '显示真实画面' : '改回卡通头像';
  $('#btnNextLook').hidden = !S.avatarOn;
}
function setAvatarOn(on) { S.avatarOn = on; store.set('realcam', on ? 0 : 1); applyAvatarMode(); }
function nextLook() { S.look = (S.look + 1) % LOOKS.length; store.set('look', S.look); }

let dwell = [];
function setState(s) {
  S.state = s; document.body.dataset.state = s;
  dwell = [...document.querySelectorAll(`#s-${s} .target`)].map((node) => ({ node, p: 0 }));
  for (const d of dwell) { d.node.style.setProperty('--p', 0); d.node.classList.remove('hot'); }
  S.dwellGuard = performance.now() + 800;
}
let bannerTimer = 0;
function banner(text, secs = 1.3) {
  el.banner.textContent = text; el.banner.classList.remove('show'); void el.banner.offsetWidth; el.banner.classList.add('show');
  clearTimeout(bannerTimer); bannerTimer = setTimeout(() => el.banner.classList.remove('show'), secs * 1000);
}
function clearField() { fruits.length = halves.length = drops.length = fxs.length = pops.length = 0; S.queue.length = 0; }

function startGame(mode) {
  sfx.init();
  Object.assign(S, { mode, score: 0, hearts: 3, timeLeft: 60, gt: 0, sliced: 0, maxCombo: 0, nextWave: 1.1, nextStar: rand(11, 16), frenzyUntil: 0, ending: false, shake: 0 });
  clearField(); document.body.classList.remove('frenzy');
  for (const b of blades.values()) b.combo = 0;
  S.best = store.get('best.' + mode); el.best.textContent = S.best;
  document.body.dataset.mode = mode; hud.score = hud.time = hud.hearts = -1;
  setState('playing');
  banner(mode === 'timed' ? '60 秒，开切！' : '一个都别漏！', 1.5); sfx.start();
}
function endGame(why) {
  if (S.ending) return;
  S.ending = true; S.overWhy = why; S.overAt = performance.now() + 1000; S.queue.length = 0;
  for (const b of blades.values()) settleCombo(b);
}
function showOver() {
  const isBest = S.score > S.best && S.score > 0;
  if (isBest) { S.best = S.score; store.set('best.' + S.mode, S.score); }
  $('#overWhy').textContent = S.overWhy === 'time' ? '时间到' : '漏掉 3 个，结束';
  $('#finalScore').textContent = S.score; $('#record').hidden = !isBest;
  $('#stSliced').textContent = S.sliced; $('#stCombo').textContent = S.maxCombo || '—'; $('#stBest').textContent = S.best;
  document.body.classList.remove('frenzy');
  setState('over'); sfx.over();
}
function toMenu() { clearField(); document.body.classList.remove('frenzy'); S.practiceAt = 0.8; setState('menu'); }

// ---------- 出水果 ----------
function launch(T, o = {}) {
  const r = R * T.size, g = H * GRAV;
  const x0 = rand(0.12, 0.88) * W;
  const peak = rand(0.2, 0.5) * H;      // 最高点落在屏幕中上部：手不用举过头顶
  const vy = -Math.sqrt(2 * g * (H + r - peak));
  const flight = (2 * -vy) / g;
  const tx = clamp(x0 + rand(-0.35, 0.35) * W, 0.1 * W, 0.9 * W);
  const f = { T, r, x: x0, y: H + r, vx: (tx - x0) / flight, vy, rot: rand(TAU), vr: rand(-2.4, 2.4), free: !!o.free };
  fruits.push(f); return f;
}
function spawnTick() {
  const gt = S.gt, L = gt / (S.mode === 'timed' ? 12 : 10);
  for (let i = S.queue.length - 1; i >= 0; i--) if (gt >= S.queue[i].at) { launch(S.queue[i].T); S.queue.splice(i, 1); }
  if (gt < S.frenzyUntil) {   // 果雨：密集地往上抛，漏掉不扣命
    if (gt >= S.nextFrenzy) { launch(pick(NORMAL), { free: true }); S.nextFrenzy = gt + 0.17; }
    return;
  }
  document.body.classList.remove('frenzy');
  if (gt >= S.nextWave) {
    const n = 1 + Math.floor(Math.random() * Math.min(5, 1.4 + L * 0.75));
    const together = Math.random() < 0.4;
    let at = gt;
    for (let i = 0; i < n; i++) { S.queue.push({ at, T: pick(NORMAL) }); at += together ? rand(0, 0.08) : rand(0.18, 0.4); }
    if (gt > 6 && Math.random() < Math.min(0.32, 0.1 + L * 0.03)) S.queue.push({ at: gt + rand(0, 0.5), T: F.spike });
    S.nextWave = at + Math.max(1.0, 2.3 - L * 0.13);
  }
  if (gt >= S.nextStar) {
    if (S.mode !== 'timed' || S.timeLeft > 8) S.queue.push({ at: gt, T: F.star });
    S.nextStar = gt + rand(20, 28);
  }
}

// ---------- 切 ----------
function pop(text, x, y, color = '#fff', size = 1) { pops.push({ text, x, y, color, size, t: 0, dur: size > 1 ? 1.1 : 0.75 }); }
function splash(x, y, r, color, ang, n) {
  for (let i = 0; i < n; i++) {
    const a = Math.random() < 0.6 ? ang + rand(-0.7, 0.7) + (Math.random() < 0.5 ? Math.PI : 0) : rand(TAU);
    const v = H * rand(0.12, 0.62);
    drops.push({ x: x + rand(-r, r) * 0.4, y: y + rand(-r, r) * 0.4, vx: Math.cos(a) * v, vy: Math.sin(a) * v - H * 0.12, r: R * rand(0.045, 0.12), color, t: 0, dur: rand(0.45, 0.9) });
  }
}
function cutFruit(f, b, ang, speed, now) {
  const T = f.T, dx = Math.cos(ang), dy = Math.sin(ang);
  const push = H * rand(0.16, 0.26), carry = Math.min(speed * 0.1, H * 0.3);
  for (const s of [1, -1]) {   // s=1 是贴图的上半个，沿刀口的法线方向分开
    const ux = dy * s, uy = -dx * s;
    halves.push({
      spr: s === 1 ? T.halfA : T.halfB, r: f.r, x: f.x + ux * f.r * 0.12, y: f.y + uy * f.r * 0.12,
      vx: f.vx * 0.6 + ux * push + dx * carry, vy: f.vy * 0.6 + uy * push + dy * carry - H * 0.08,
      rot: ang, vr: rand(1.5, 5) * s,
    });
  }
  splash(f.x, f.y, f.r, T.juice, ang, 18);
  fxs.push({ kind: 'blot', x: f.x, y: f.y, r: f.r * 1.9, color: T.juice, t: 0, dur: 0.9 });
  fxs.push({ kind: 'ring', x: f.x, y: f.y, r0: f.r * 0.7, r1: f.r * 2.1, color: T.juice, t: 0, dur: 0.35 });
  fxs.push({ kind: 'slash', x: f.x, y: f.y, ang, len: f.r * 3.4, t: 0, dur: 0.2 });
  sfx.splat(T.size);
  if (S.state !== 'playing' || S.ending) return;   // 菜单里只是练手，不计分
  S.score += T.pts; S.sliced++;
  b.combo = now - b.comboT < COMBO_MS ? b.combo + 1 : 1;
  b.comboT = now; b.comboX = f.x; b.comboY = f.y - f.r;
  pop('+' + T.pts, f.x, f.y - f.r * 0.9, T.star ? '#ffe14d' : '#fff');
  if (T.star) { S.frenzyUntil = S.gt + 5; S.nextFrenzy = S.gt + 0.25; document.body.classList.add('frenzy'); banner('果雨来了！', 1.8); sfx.combo(6); }
}
function settleCombo(b) {
  const n = b.combo; b.combo = 0;
  if (n < 2 || S.state !== 'playing') return;
  S.maxCombo = Math.max(S.maxCombo, n);
  if (n < 3) return;
  const bonus = n * 5; S.score += bonus;
  pop(`${n} 连切 +${bonus}`, clamp(b.comboX, 120, W - 120), Math.max(70, b.comboY - 30), '#d8ff3e', 1.7);
  sfx.combo(n);
}
function loseHeart() {
  S.hearts--; if (S.hearts <= 0) { S.hearts = 0; endGame('hearts'); }
}
function hitSpike(f, b) {
  splash(f.x, f.y, f.r, '#1c2431', 0, 22); splash(f.x, f.y, f.r, '#ff5a3c', 0, 12);
  fxs.push({ kind: 'ring', x: f.x, y: f.y, r0: f.r, r1: f.r * 4.5, color: '#ff5a3c', t: 0, dur: 0.5 });
  fxs.push({ kind: 'blot', x: f.x, y: f.y, r: f.r * 3, color: '#ff5a3c', t: 0, dur: 0.6 });
  S.shake = 1; el.flash.classList.remove('on'); void el.flash.offsetWidth; el.flash.classList.add('on');
  sfx.boom();
  if (S.state !== 'playing' || S.ending) return;
  b.combo = 0;
  if (S.mode === 'timed') { S.timeLeft = Math.max(0, S.timeLeft - 5); pop('−5 秒', f.x, f.y - f.r, '#ff4d6d', 1.6); }
  else { pop('−1 命', f.x, f.y - f.r, '#ff4d6d', 1.6); loseHeart(); }
}
function segDist(px, py, ax, ay, bx, by) {
  const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy;
  const t = l2 ? clamp(((px - ax) * dx + (py - ay) * dy) / l2, 0, 1) : 0;
  return Math.hypot(px - (ax + dx * t), py - (ay + dy * t));
}
function sliceAlong(b, ax, ay, bx, by, speed, now) {
  const ang = Math.atan2(by - ay, bx - ax);
  for (let i = fruits.length - 1; i >= 0; i--) {
    const f = fruits[i];
    if (segDist(f.x, f.y, ax, ay, bx, by) > f.r * HIT_PAD + 4) continue;
    fruits.splice(i, 1);
    if (f.T.hazard) hitSpike(f, b); else cutFruit(f, b, ang, speed, now);
  }
  if (now - b.swishAt > 150) { sfx.swish(speed / H); b.swishAt = now; }
}

// ---------- 刀光（每只手的食指指尖一把，鼠标/触屏也算一把）----------
class OneEuro {   // 抖动时多平滑、快速移动时少平滑的滤波器
  constructor(minCut = 1.7, beta = 0.02) { this.minCut = minCut; this.beta = beta; this.x = 0; this.dx = 0; }
  reset(v) { this.x = v; this.dx = 0; }
  static a(cut, dt) { return 1 / (1 + 1 / (TAU * cut) / dt); }
  filter(v, dt) {
    const d = (v - this.x) / dt;
    this.dx += OneEuro.a(1, dt) * (d - this.dx);
    this.x += OneEuro.a(this.minCut + this.beta * Math.abs(this.dx), dt) * (v - this.x);
    return this.x;
  }
}
function getBlade(id, kind) {
  let b = blades.get(id);
  if (!b) {
    b = { id, kind, x: 0, y: 0, t: 0, speed: 0, trail: [], fx: new OneEuro(), fy: new OneEuro(), fresh: true, down: false, combo: 0, comboT: 0, comboX: 0, comboY: 0, swishAt: 0 };
    blades.set(id, b);
  }
  return b;
}
function moveBlade(b, rawX, rawY, now) {
  const gap = (now - b.t) / 1000;
  if (b.fresh || gap > BLADE_KEEP_MS / 1000) {
    b.fresh = false; b.fx.reset(rawX); b.fy.reset(rawY);
    b.x = rawX; b.y = rawY; b.t = now; b.speed = 0; b.trail.length = 0; b.trail.push({ x: rawX, y: rawY, t: now });
    return;
  }
  const dt = Math.max(gap, 1 / 240);
  const hand = b.kind === 'hand';
  const x = hand ? b.fx.filter(rawX, dt) : rawX, y = hand ? b.fy.filter(rawY, dt) : rawY;
  const dist = Math.hypot(x - b.x, y - b.y), speed = dist / dt;
  const px = b.x, py = b.y;
  b.speed = lerp(b.speed, speed, 0.7); b.x = x; b.y = y; b.t = now; b.trail.push({ x, y, t: now });
  const canCut = S.state === 'playing' || S.state === 'menu';
  if (canCut && dist > 1.5 && b.speed > H * (hand ? SLICE_HAND : SLICE_POINTER)) sliceAlong(b, px, py, x, y, speed, now);
}
// 快速挥动时模型偶尔会把同一只手认成两只：手掌中心挨得太近的，只留第一只
function dedupeHands(hands) {
  if (hands.length < 2) return hands;
  const mid = (p) => ({ x: (p[0].x + p[9].x) / 2, y: (p[0].y + p[9].y) / 2 });
  const size = (p) => Math.hypot(p[0].x - p[9].x, p[0].y - p[9].y);
  const [a, b] = hands, ca = mid(a), cb = mid(b);
  return Math.hypot(ca.x - cb.x, ca.y - cb.y) < Math.max(size(a), size(b)) * 0.8 ? [a] : hands;
}
function onHands(landmarks, now) {
  S.hands = dedupeHands(landmarks.map((lm) => lm.map(toScreen)));
  const tips = S.hands.map((pts) => ({ x: pts[8].x, y: pts[8].y, used: false }));
  if (tips.length) S.handsAt = now;
  // 识别结果里两只手的顺序会变，按"离上一帧最近"把指尖配回各自的刀光
  const pairs = [];
  for (const b of blades.values()) if (b.kind === 'hand') for (const t of tips) pairs.push([Math.hypot(b.x - t.x, b.y - t.y), b, t]);
  pairs.sort((p, q) => p[0] - q[0]);
  const taken = new Set(), maxJump = Math.max(W, H) * 0.6;
  for (const [d, b, t] of pairs) {
    if (taken.has(b) || t.used || d > maxJump) continue;
    taken.add(b); t.used = true; moveBlade(b, t.x, t.y, now);
  }
  for (const t of tips) {
    if (t.used) continue;
    let n = 0; while (blades.has('h' + n)) n++;
    moveBlade(getBlade('h' + n, 'hand'), t.x, t.y, now);
  }
}

// =====================================================================
//  每帧更新
// =====================================================================
const hud = { score: -1, time: -1, hearts: -1 };
function syncHud() {
  if (hud.score !== S.score) {
    hud.score = S.score; el.score.textContent = S.score;
    el.score.classList.remove('bump'); void el.score.offsetWidth; el.score.classList.add('bump');
  }
  const t = Math.ceil(S.timeLeft);
  if (hud.time !== t) { hud.time = t; el.timerNum.textContent = t; el.timer.classList.toggle('low', t <= 10); }
  if (hud.hearts !== S.hearts) { hud.hearts = S.hearts; el.hearts.forEach((h, i) => h.classList.toggle('gone', i >= S.hearts)); }
}
function updateDwell(dt, now) {
  for (const d of dwell) {
    const r = d.node.getBoundingClientRect(), cx = r.left + r.width / 2, cy = r.top + r.height / 2, rad = r.width / 2 + 8;
    let inside = false;
    if (now > S.dwellGuard) for (const b of blades.values()) if (b.kind === 'hand' && now - b.t < 200 && Math.hypot(b.x - cx, b.y - cy) < rad) inside = true;
    d.p = clamp(d.p + (inside ? dt / DWELL_S : -dt / 0.25), 0, 1);
    d.node.style.setProperty('--p', d.p.toFixed(3)); d.node.classList.toggle('hot', inside);
    if (d.p >= 1) { d.p = 0; sfx.select(); d.node.click(); return; }
  }
}
function update(dt, now) {
  if (S.state === 'playing') {
    if (!S.ending) {
      S.gt += dt;
      if (S.mode === 'timed') { S.timeLeft -= dt; if (S.timeLeft <= 0) { S.timeLeft = 0; endGame('time'); } }
      if (!S.ending) spawnTick();
    } else if (now >= S.overAt) showOver();
    syncHud();
  } else if (S.state === 'menu') {
    S.practiceAt -= dt;
    if (S.practiceAt <= 0) { launch(pick(NORMAL), { free: true }); S.practiceAt = rand(1.8, 2.6); }
  }
  if (S.state === 'menu' || S.state === 'over') updateDwell(dt, now);

  for (const [id, b] of blades) {
    if (b.combo && now - b.comboT > COMBO_MS) settleCombo(b);
    if (b.kind === 'hand' && now - b.t > BLADE_KEEP_MS + TRAIL_MS) { settleCombo(b); blades.delete(id); }
  }
  if (now - S.handsAt > 250) S.hands = [];

  const g = H * GRAV;
  for (let i = fruits.length - 1; i >= 0; i--) {
    const f = fruits[i];
    f.vy += g * dt; f.x += f.vx * dt; f.y += f.vy * dt; f.rot += f.vr * dt;
    if (f.vy > 0 && f.y - f.r > H + 6) {
      fruits.splice(i, 1);
      if (!f.free && !f.T.hazard && !f.T.star && S.state === 'playing' && !S.ending && S.mode === 'survival') {
        fxs.push({ kind: 'miss', x: clamp(f.x, 40, W - 40), y: H - 46, t: 0, dur: 0.9 });
        sfx.miss(); loseHeart();
      }
    }
  }
  for (let i = halves.length - 1; i >= 0; i--) {
    const h = halves[i];
    h.vy += g * 1.15 * dt; h.x += h.vx * dt; h.y += h.vy * dt; h.rot += h.vr * dt;
    if (h.y - h.r * 1.4 > H) halves.splice(i, 1);
  }
  for (let i = drops.length - 1; i >= 0; i--) {
    const d = drops[i];
    d.t += dt; d.vy += g * 0.9 * dt; d.x += d.vx * dt; d.y += d.vy * dt;
    if (d.t >= d.dur) drops.splice(i, 1);
  }
  for (let i = fxs.length - 1; i >= 0; i--) { fxs[i].t += dt; if (fxs[i].t >= fxs[i].dur) fxs.splice(i, 1); }
  for (let i = pops.length - 1; i >= 0; i--) { pops[i].t += dt; if (pops[i].t >= pops[i].dur) pops.splice(i, 1); }
  S.shake = Math.max(0, S.shake - dt * 2.6);

  // 底部的提示条：摄像头开着却没看到手时提醒一下
  if (S.camOn && (S.state === 'menu' || S.state === 'playing')) {
    const lost = now - S.handsAt > 1300;
    el.track.textContent = lost ? '没看到手 · 把食指举到镜头前' : '已识别到指尖';
    el.track.classList.toggle('ok', !lost);
    el.track.classList.toggle('show', lost || (S.state === 'menu' && now - S.handsAt < 300));
  } else el.track.classList.remove('show');
}

// =====================================================================
//  画
// =====================================================================
function drawSprite(spr, x, y, r, rot) {
  const s = r * PAD * 2;
  ctx.translate(x, y); ctx.rotate(rot); ctx.drawImage(spr, -s / 2, -s / 2, s, s); ctx.rotate(-rot); ctx.translate(-x, -y);
}
function drawFx(now) {
  for (const e of fxs) {
    const k = e.t / e.dur;
    if (e.kind === 'blot') {
      const gr = ctx.createRadialGradient(e.x, e.y, 0, e.x, e.y, e.r * (0.7 + k * 0.5));
      gr.addColorStop(0, e.color); gr.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.globalAlpha = 0.42 * (1 - k) ** 1.5; ctx.fillStyle = gr;
      ctx.beginPath(); ctx.arc(e.x, e.y, e.r * 1.2, 0, TAU); ctx.fill();
    } else if (e.kind === 'ring') {
      ctx.globalAlpha = 0.8 * (1 - k); ctx.strokeStyle = e.color; ctx.lineWidth = Math.max(1, R * 0.12 * (1 - k));
      ctx.beginPath(); ctx.arc(e.x, e.y, lerp(e.r0, e.r1, 1 - (1 - k) ** 2), 0, TAU); ctx.stroke();
    }
  }
  ctx.globalAlpha = 1;
}
function drawFxFront() {
  for (const e of fxs) {
    const k = e.t / e.dur;
    if (e.kind === 'slash') {
      const dx = Math.cos(e.ang) * e.len / 2, dy = Math.sin(e.ang) * e.len / 2;
      ctx.globalAlpha = 1 - k; ctx.strokeStyle = '#fff'; ctx.lineCap = 'round'; ctx.lineWidth = Math.max(1, R * 0.1 * (1 - k));
      ctx.beginPath(); ctx.moveTo(e.x - dx, e.y - dy); ctx.lineTo(e.x + dx, e.y + dy); ctx.stroke();
    } else if (e.kind === 'miss') {
      const s = 15 + 6 * Math.min(1, k * 5);
      ctx.globalAlpha = 1 - k ** 2; ctx.strokeStyle = '#ff4d6d'; ctx.lineCap = 'round'; ctx.lineWidth = 7;
      ctx.beginPath(); ctx.moveTo(e.x - s, e.y - s); ctx.lineTo(e.x + s, e.y + s); ctx.moveTo(e.x + s, e.y - s); ctx.lineTo(e.x - s, e.y + s); ctx.stroke();
    }
  }
  ctx.globalAlpha = 1;
}
function smooth(points) {   // 经过中点的二次曲线，把每秒 30 个采样点连成顺滑的弧
  ctx.lineTo(points[0].x, points[0].y);
  for (let i = 1; i < points.length - 1; i++) {
    const p = points[i], q = points[i + 1];
    ctx.quadraticCurveTo(p.x, p.y, (p.x + q.x) / 2, (p.y + q.y) / 2);
  }
  const l = points[points.length - 1]; ctx.lineTo(l.x, l.y);
}
function drawBlade(b, now) {
  const pts = b.trail;
  while (pts.length && now - pts[0].t > TRAIL_MS) pts.shift();
  const idle = now - b.t;
  const alive = b.kind === 'hand' ? clamp(1 - (idle - 140) / 200, 0, 1) : b.down ? 1 : 0;
  if (pts.length >= 2) {
    const wMax = R * 0.17 * clamp(b.speed / (H * 0.9), 0.22, 1);
    const left = [], right = [], n = pts.length;
    for (let i = 0; i < n; i++) {
      const p = pts[i], a = pts[Math.max(0, i - 1)], c = pts[Math.min(n - 1, i + 1)];
      let tx = c.x - a.x, ty = c.y - a.y; const l = Math.hypot(tx, ty) || 1; tx /= l; ty /= l;
      const w = wMax * (1 - (now - p.t) / TRAIL_MS) * (0.25 + 0.75 * (i / (n - 1)));
      left.push({ x: p.x - ty * w, y: p.y + tx * w }); right.push({ x: p.x + ty * w, y: p.y - tx * w });
    }
    ctx.save();
    ctx.shadowColor = '#d8ff3e'; ctx.shadowBlur = 22; ctx.fillStyle = '#fbfff0';
    ctx.beginPath(); ctx.moveTo(left[0].x, left[0].y); smooth(left); right.reverse(); smooth(right); ctx.closePath(); ctx.fill();
    ctx.restore();
  }
  if (alive > 0) {
    const hot = b.speed > H * SLICE_HAND;
    ctx.globalAlpha = alive;
    ctx.lineWidth = 3.5; ctx.strokeStyle = 'rgba(6,19,26,.55)'; ctx.beginPath(); ctx.arc(b.x, b.y, 15, 0, TAU); ctx.stroke();
    ctx.lineWidth = 3; ctx.strokeStyle = hot ? '#fff' : '#d8ff3e'; ctx.beginPath(); ctx.arc(b.x, b.y, 13, 0, TAU); ctx.stroke();
    ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.arc(b.x, b.y, 4.5, 0, TAU); ctx.fill();
    ctx.globalAlpha = 1;
  }
}
function drawHands() {   // 菜单里画出手的骨架，让人一眼确认"认到我的手了"
  ctx.lineCap = 'round';
  for (const pts of S.hands) {
    ctx.strokeStyle = 'rgba(242,251,243,.34)'; ctx.lineWidth = 3;
    ctx.beginPath();
    for (const c of HandLandmarker.HAND_CONNECTIONS) { ctx.moveTo(pts[c.start].x, pts[c.start].y); ctx.lineTo(pts[c.end].x, pts[c.end].y); }
    ctx.stroke();
    ctx.fillStyle = 'rgba(242,251,243,.6)';
    for (let i = 0; i < pts.length; i++) { if (i === 8) continue; ctx.beginPath(); ctx.arc(pts[i].x, pts[i].y, 3.2, 0, TAU); ctx.fill(); }
  }
}
function renderAvatar(dt, now) {   // 头像和卡通手单独一层，在界面文字和水果的后面
  if (!S.camOn || !S.avatarOn) return;
  actx.setTransform(DPR, 0, 0, DPR, 0, 0); actx.clearRect(0, 0, W, H);
  const look = LOOKS[S.look];
  drawAvatar(actx, avatar, look, dt, now, W, H);
  for (const pts of S.hands) drawCartoonHand(actx, pts, look);
}
function render(now) {
  ctx.setTransform(DPR, 0, 0, DPR, 0, 0); ctx.clearRect(0, 0, W, H);
  if (S.shake > 0 && !reduceMotion) { const m = S.shake * S.shake * 16; ctx.translate(rand(-m, m), rand(-m, m)); }
  drawFx(now);
  for (const h of halves) drawSprite(h.spr, h.x, h.y, h.r, h.rot);
  for (const f of fruits) {
    drawSprite(f.T.sprite, f.x, f.y, f.r, f.rot);
    if (f.T.hazard) {   // 刺球外面一圈跳动的红光
      ctx.globalAlpha = 0.35 + 0.3 * Math.sin(now / 90); ctx.strokeStyle = '#ff5a3c'; ctx.lineWidth = 3;
      ctx.beginPath(); ctx.arc(f.x, f.y, f.r * 1.32, 0, TAU); ctx.stroke(); ctx.globalAlpha = 1;
    }
  }
  for (const d of drops) {
    ctx.globalAlpha = 1 - (d.t / d.dur) ** 2; ctx.fillStyle = d.color;
    ctx.beginPath(); ctx.arc(d.x, d.y, d.r * (1 - 0.5 * d.t / d.dur), 0, TAU); ctx.fill();
  }
  ctx.globalAlpha = 1;
  drawFxFront();
  if ((S.state === 'menu' || S.state === 'over') && !S.avatarOn) drawHands();
  for (const b of blades.values()) drawBlade(b, now);
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.lineJoin = 'round';
  for (const p of pops) {
    const k = p.t / p.dur, size = R * 0.52 * p.size * (0.7 + 0.3 * Math.min(1, k * 8));
    ctx.font = `900 ${size}px ui-rounded,"SF Pro Rounded","PingFang SC","Microsoft YaHei",sans-serif`;
    ctx.globalAlpha = k < 0.7 ? 1 : 1 - (k - 0.7) / 0.3;
    const y = p.y - R * 0.9 * (1 - (1 - k) ** 2);
    ctx.lineWidth = size * 0.2; ctx.strokeStyle = 'rgba(6,19,26,.85)'; ctx.strokeText(p.text, p.x, y);
    ctx.fillStyle = p.color; ctx.fillText(p.text, p.x, y);
  }
  ctx.globalAlpha = 1;
}

let last = performance.now(), fps = 60;
function frame(now) {
  const raw = (now - last) / 1000; last = now;
  const dt = Math.min(0.05, raw);
  if (raw > 0) fps = lerp(fps, 1 / raw, 0.05);
  if (pollVideo && video.currentTime !== lastVideoT) { lastVideoT = video.currentTime; pollVideo(); }
  if (S.camOn && now - detect.last > 80) detect();   // 兜底：视频帧回调没来时（比如画面被盖住），也照样识别
  if (!S.freeze) update(dt, now);
  render(now); renderAvatar(dt, now);
  if (!el.debug.hidden) el.debug.textContent = `fps ${fps.toFixed(0)}  识别 ${S.detMs.toFixed(1)}ms ×${S.detN}  ${S.delegate}  手 ${S.hands.length}  脸 ${S.faceMs.toFixed(1)}ms ×${S.faceN}  ${video.videoWidth}×${video.videoHeight}`;
  requestAnimationFrame(frame);
}

// =====================================================================
//  手部识别 + 摄像头
// =====================================================================
let landmarker = null, faceLm = null, fileset = null, pollVideo = null, lastVideoT = -1;
const asset = (p) => new URL(p, import.meta.url).href;
const modelReady = (async () => {
  fileset = await FilesetResolver.forVisionTasks(asset('./vendor/wasm'));
  const opts = (delegate) => ({
    baseOptions: { modelAssetPath: asset('./vendor/hand_landmarker.task'), delegate },
    runningMode: 'VIDEO', numHands: 2,
    minHandDetectionConfidence: 0.5, minHandPresenceConfidence: 0.5, minTrackingConfidence: 0.4,
  });
  try { landmarker = await HandLandmarker.createFromOptions(fileset, opts('GPU')); S.delegate = 'GPU'; }
  catch (e) { console.warn('GPU 识别不可用，改用 CPU', e); landmarker = await HandLandmarker.createFromOptions(fileset, opts('CPU')); S.delegate = 'CPU'; }
  S.modelReady = true;
})();
function titleStatus() {
  if (S.state !== 'title') return;
  el.status.textContent = S.camDenied ? '这个窗口没有摄像头权限。请用 Chrome 打开本页并允许摄像头，或者先用鼠标玩。'
    : S.modelError ? '手部识别没加载成功，可以先用鼠标或触屏玩'
    : S.modelReady ? '手部识别已就绪' : '正在加载手部识别…';
}
modelReady.then(titleStatus, (e) => { console.error(e); S.modelError = String((e && e.message) || e); titleStatus(); });
// 有的内嵌窗口根本不给摄像头权限：提前说清楚，省得点了才报错
navigator.permissions?.query({ name: 'camera' }).then((p) => {
  const sync = () => { S.camDenied = p.state === 'denied'; titleStatus(); };
  sync(); p.onchange = sync;
}).catch(() => { /* 不支持查询的浏览器：点按钮时再说 */ });

// 人脸识别只给卡通头像用：手部模型就绪后再在后台加载，不挡开局
const faceReady = modelReady.then(async () => {
  const opts = (delegate) => ({
    baseOptions: { modelAssetPath: asset('./vendor/face_landmarker.task'), delegate },
    runningMode: 'VIDEO', numFaces: 1, outputFaceBlendshapes: true,
  });
  try { faceLm = await FaceLandmarker.createFromOptions(fileset, opts('GPU')); }
  catch (e) { faceLm = await FaceLandmarker.createFromOptions(fileset, opts('CPU')); }
  S.faceReady = true;
}).catch((e) => { console.warn('人脸识别没加载成功，头像不会跟着动', e); S.faceError = String((e && e.message) || e); });

function detect() {
  if (!landmarker || !S.camOn || video.readyState < 2 || !video.videoWidth) return;
  const now = performance.now();
  if (now <= detect.last) return; detect.last = now;
  let res;
  try { res = landmarker.detectForVideo(video, now); } catch (e) { console.warn(e); return; }
  S.detMs = lerp(S.detMs, performance.now() - now, 0.1); S.detN++;
  onHands(res.landmarks || [], now);
  if (faceLm && S.avatarOn && S.detN % 2 === 0) {   // 头像不需要那么跟手，隔一帧识别一次脸，省一半开销
    try {
      const fr = faceLm.detectForVideo(video, now);
      if (updateFace(avatar, fr, toScreen, now)) S.faceN++;
      S.faceMs = lerp(S.faceMs, performance.now() - now, 0.1);
    } catch (e) { console.warn(e); }
  }
}
detect.last = 0;
function startTracking() {
  if ('requestVideoFrameCallback' in HTMLVideoElement.prototype) {
    const loop = () => { detect(); video.requestVideoFrameCallback(loop); };
    video.requestVideoFrameCallback(loop);
  } else pollVideo = detect;   // 老浏览器：每次画面时间变了就识别一次
}
const CAM_ERRORS = {
  NotAllowedError: '摄像头权限被拒绝了。在地址栏的网站设置里允许摄像头后再试（应用内嵌的窗口请改用 Chrome 打开），或者先用鼠标玩。',
  NotFoundError: '没找到摄像头。接上摄像头再试，或者先用鼠标玩。',
  NotReadableError: '摄像头正被别的程序占用。关掉它再试，或者先用鼠标玩。',
  OverconstrainedError: '这个摄像头不支持需要的画面规格。',
};
async function startCamera() {
  sfx.init();
  const btn = $('#btnCam'); btn.disabled = true; el.status.textContent = '正在打开摄像头…';
  try {
    if (!navigator.mediaDevices?.getUserMedia) throw Object.assign(new Error('insecure'), { name: 'Insecure' });
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: { facingMode: 'user', width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 60 } },
    });
    video.srcObject = stream; await video.play();
    S.camOn = true; document.body.classList.add('cam'); document.body.classList.remove('nocam'); applyAvatarMode(); layoutVideo();
    el.status.textContent = '正在加载手部识别…';
    await modelReady;
    startTracking(); toMenu();
  } catch (e) {
    console.warn(e);
    el.status.textContent = e.name === 'Insecure' ? '这个页面地址不能使用摄像头（需要 https 或 localhost）。可以先用鼠标玩。'
      : S.camOn ? '手部识别没加载成功，可以先用鼠标或触屏玩。'
      : CAM_ERRORS[e.name] || `摄像头没打开（${e.name || '未知原因'}）。可以先用鼠标玩。`;
    if (S.state !== 'title') { setState('title'); }
  } finally { btn.disabled = false; }
}
function startPointerMode() { sfx.init(); document.body.classList.add('nocam'); toMenu(); }

// ---------- 输入 ----------
$('#btnCam').addEventListener('click', startCamera);
$('#btnUseCam').addEventListener('click', () => { clearField(); setState('title'); startCamera(); });
$('#btnMouse').addEventListener('click', startPointerMode);
$('#btnNextLook').addEventListener('click', nextLook);
$('#btnShowCam').addEventListener('click', () => setAvatarOn(!S.avatarOn));
document.querySelectorAll('#s-menu .target').forEach((b) => b.addEventListener('click', () => startGame(b.dataset.mode)));
$('#again').addEventListener('click', () => startGame(S.mode));
$('#toMenu').addEventListener('click', toMenu);
$('#mute').addEventListener('click', () => { sfx.init(); $('#mute').textContent = sfx.toggle() ? '静音' : '声音'; });
addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && (S.state === 'playing' || S.state === 'over')) toMenu();
  if (e.key === 'm' || e.key === 'M') $('#mute').click();
  if ((e.key === 'c' || e.key === 'C') && S.camOn && S.avatarOn) nextLook();        // C 换头像
  if ((e.key === 'v' || e.key === 'V') && S.camOn) setAvatarOn(!S.avatarOn);       // V 切换头像 / 真实画面
});
addEventListener('pointerdown', (e) => {
  if (e.target.closest('button')) return;
  sfx.init();
  const b = getBlade('p', 'pointer'); b.fresh = true; b.down = true; moveBlade(b, e.clientX, e.clientY, performance.now());
});
addEventListener('pointermove', (e) => { const b = blades.get('p'); if (b && b.down) moveBlade(b, e.clientX, e.clientY, performance.now()); });
for (const type of ['pointerup', 'pointercancel']) addEventListener(type, () => { const b = blades.get('p'); if (b) b.down = false; });
addEventListener('resize', resize);
video.addEventListener('loadedmetadata', layoutVideo);
video.addEventListener('resize', layoutVideo);

// ---------- 启动 ----------
resize();
if (params.has('debug')) el.debug.hidden = false;
// 调试/自测用：?sheet 看全部水果贴图；window.__fs 可以直接驱动游戏
window.__fs = {
  S, F, view, fruits, halves, blades, avatar, LOOKS, faceReady, setAvatarOn, nextLook, startGame, toMenu, launch, startPointerMode, startCamera, modelReady,
  tip(id, x, y, t = performance.now()) { moveBlade(getBlade(id, 'hand'), x, y, t); },
  put(key, x, y) { const f = launch(F[key]); Object.assign(f, { x, y, vx: 0, vy: 0, vr: 0 }); return f; },
};
if (params.has('sheet')) {
  document.body.dataset.state = 'sheet';
  const keys = Object.keys(F), cell = Math.min(W / keys.length, H / 3.2);
  ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
  keys.forEach((k, i) => {
    const T = F[k], x = cell * (i + 0.5), r = cell / PAD / 2;
    drawSprite(T.sprite, x, cell * 0.6, r, 0);
    if (T.halfA) { drawSprite(T.halfA, x, cell * 1.55, r, 0.5); drawSprite(T.halfB, x, cell * 2.45, r, 0.5); }
  });
} else if (params.has('looks')) {   // 调试：看全部头像形象和几种表情
  document.body.dataset.state = 'sheet';
  const poses = [{}, { yaw: 0.85, smile: 0.9 }, { yaw: -0.75, pitch: 0.5, jaw: 0.6, browUp: 0.9 }, { roll: 0.28, blinkL: 1, smile: 0.8, pitch: -0.5 }, { browDown: 1, pucker: 0.8, smile: 0 }];
  const cw = W / LOOKS.length, chh = H / poses.length, now = performance.now();
  ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
  LOOKS.forEach((look, i) => poses.forEach((p, j) => {
    const av = createAvatar(); av.everSeen = true; av.seenAt = now;
    Object.assign(av.t, { x: cw * (i + 0.5), y: chh * (j + 0.42), hw: Math.min(cw, chh) * 0.27 }, p);
    ctx.save(); ctx.beginPath(); ctx.rect(cw * i, chh * j, cw, chh); ctx.clip();
    drawAvatar(ctx, av, look, 1, now, W, H); ctx.restore();
  }));
} else {
  if (params.get('cam') === '0') startPointerMode();
  requestAnimationFrame(frame);
}
