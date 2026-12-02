// 卡通头像：代替摄像头里的真人画面，玩家不用露脸。
// 头的位置、歪头、转头、眨眼、张嘴、挑眉都跟着玩家走；手也画成卡通手。
// 全部用代码画（自己的画风，没有用任何现成的头像素材）。
const TAU = Math.PI * 2;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const smooth = (a, b, v) => { const t = clamp((v - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };

// 把 #rrggbb 调亮（amt>0）或调暗（amt<0）
function shade(hex, amt) {
  const n = parseInt(hex.slice(1), 16), t = amt < 0 ? 0 : 255, k = Math.abs(amt);
  const ch = (v) => Math.round(v + (t - v) * k);
  return `rgb(${ch(n >> 16)},${ch((n >> 8) & 255)},${ch(n & 255)})`;
}

// 几个现成的形象，菜单里可以换
export const LOOKS = [
  { skin: ['#ffd9b8', '#f0b088'], hair: 'short', hairColor: ['#6a4428', '#3a2414'], shirt: '#2bb3a3', iris: '#5a3a1e' },
  { skin: ['#f6c79e', '#dc9c6c'], hair: 'bob', hairColor: ['#2d2a36', '#12101a'], shirt: '#ff6f61', iris: '#2b1d14' },
  { skin: ['#a8693f', '#7c4726'], hair: 'curly', hairColor: ['#2a1d18', '#0f0a08'], shirt: '#ffc93c', iris: '#2a1608' },
  { skin: ['#ffe0c4', '#efb894'], hair: 'long', hairColor: ['#efc163', '#b9822a'], shirt: '#8e6bf0', iris: '#3d6fb5' },
  { skin: ['#e2b184', '#bd8656'], hair: 'buzz', hairColor: ['#9a9aa0', '#5c5c62'], shirt: '#3d7be0', iris: '#3a2a1c', glasses: true, beard: true },
  { skin: ['#ffdcc8', '#f0ac98'], hair: 'buns', hairColor: ['#ff86b4', '#d94c86'], shirt: '#5fcf6f', iris: '#7a3a8a' },
];

export function createAvatar() {
  return {
    seenAt: -1e9, everSeen: false, s: null,
    // t 是识别给出的目标值，s 是画面上平滑后的值
    t: { x: 0, y: 0, hw: 0, roll: 0, yaw: 0, pitch: 0, blinkL: 0, blinkR: 0, jaw: 0, smile: 0.3, browUp: 0, browDown: 0, pucker: 0 },
  };
}

// 把人脸识别结果换算成头像的姿态和表情。toScreen 负责镜像并映射到屏幕坐标。
export function updateFace(av, res, toScreen, now) {
  const lm = res.faceLandmarks && res.faceLandmarks[0];
  if (!lm) return false;
  const P = (i) => toScreen(lm[i]);
  const e1 = P(33), e2 = P(263), c1 = P(234), c2 = P(454), top = P(10), chin = P(152), nose = P(1);
  const [eL, eR] = e1.x < e2.x ? [e1, e2] : [e2, e1];          // 屏幕上的左眼角、右眼角
  const roll = Math.atan2(eR.y - eL.y, eR.x - eL.x);            // 歪头
  const ax = Math.cos(roll), ay = Math.sin(roll);
  const width = Math.hypot(c1.x - c2.x, c1.y - c2.y), height = Math.hypot(top.x - chin.x, top.y - chin.y);
  if (width < 4 || height < 4) return false;
  const cx = (c1.x + c2.x + top.x + chin.x) / 4, cy = (c1.y + c2.y + top.y + chin.y) / 4;
  const rx = nose.x - cx, ry = nose.y - cy;                     // 鼻尖偏离脸中心多少 → 转头、抬头低头
  const along = (rx * ax + ry * ay) / (width / 2), down = (-rx * ay + ry * ax) / (height / 2);
  const t = av.t;
  t.x = cx; t.y = cy; t.hw = (width / 2) * 1.32; t.roll = clamp(roll, -0.7, 0.7);
  t.yaw = clamp(along * 1.7, -1, 1); t.pitch = clamp((down - 0.1) * 2.2, -1, 1);
  const bs = {}, cats = res.faceBlendshapes && res.faceBlendshapes[0] && res.faceBlendshapes[0].categories;
  if (cats) for (const c of cats) bs[c.categoryName] = c.score;
  const g = (k) => bs[k] || 0;
  t.blinkL = g('eyeBlinkLeft'); t.blinkR = g('eyeBlinkRight');   // Left/Right 指玩家自己的左右
  t.jaw = g('jawOpen'); t.smile = (g('mouthSmileLeft') + g('mouthSmileRight')) / 2;
  t.browUp = Math.max(g('browInnerUp'), (g('browOuterUpLeft') + g('browOuterUpRight')) / 2);
  t.browDown = (g('browDownLeft') + g('browDownRight')) / 2; t.pucker = g('mouthPucker');
  av.seenAt = now; av.everSeen = true; av.shapes = cats ? cats.length : 0;
  return true;
}

function roundRect(g, x, y, w, h, r) {
  g.beginPath(); g.moveTo(x + r, y); g.lineTo(x + w - r, y); g.quadraticCurveTo(x + w, y, x + w, y + r);
  g.lineTo(x + w, y + h - r); g.quadraticCurveTo(x + w, y + h, x + w - r, y + h); g.lineTo(x + r, y + h);
  g.quadraticCurveTo(x, y + h, x, y + h - r); g.lineTo(x, y + r); g.quadraticCurveTo(x, y, x + r, y); g.closePath();
}
function headPath(g) {   // 头的轮廓，半宽为 1
  g.beginPath(); g.moveTo(0, -1.22);
  g.bezierCurveTo(0.72, -1.22, 1.06, -0.72, 1.02, -0.1); g.bezierCurveTo(0.99, 0.58, 0.6, 1.13, 0, 1.15);
  g.bezierCurveTo(-0.6, 1.13, -0.99, 0.58, -1.02, -0.1); g.bezierCurveTo(-1.06, -0.72, -0.72, -1.22, 0, -1.22);
  g.closePath();
}
function hairFill(g, look, y0 = -1.4, y1 = 0.4) {
  const lg = g.createLinearGradient(-0.4, y0, 0.3, y1);
  lg.addColorStop(0, look.hairColor[0]); lg.addColorStop(1, look.hairColor[1]); return lg;
}
const CURLS_BACK = [[-1.08, -0.2], [-1.12, -0.62], [-0.9, -1.02], [-0.52, -1.28], [0, -1.38], [0.52, -1.28], [0.9, -1.02], [1.12, -0.62], [1.08, -0.2]];
const CURLS_FRONT = [[-0.82, -0.72], [-0.5, -0.98], [-0.14, -1.08], [0.24, -1.06], [0.58, -0.94], [0.84, -0.7]];

function hairBack(g, look, s) {
  const ox = -s.yaw * 0.06;
  g.fillStyle = look.hairColor[1];
  if (look.hair === 'bob' || look.hair === 'long') {
    const low = look.hair === 'long' ? 2.0 : 0.92;
    g.beginPath(); g.moveTo(-1.2 + ox, -0.3); g.bezierCurveTo(-1.32 + ox, -1.55, 1.32 + ox, -1.55, 1.2 + ox, -0.3);
    g.lineTo(1.22 + ox, low - 0.2); g.quadraticCurveTo(1.12 + ox, low + 0.12, 0.72 + ox, low);
    g.lineTo(-0.72 + ox, low); g.quadraticCurveTo(-1.12 + ox, low + 0.12, -1.22 + ox, low - 0.2); g.closePath(); g.fill();
  } else if (look.hair === 'curly') {
    for (const [x, y] of CURLS_BACK) { g.beginPath(); g.arc(x + ox, y, 0.38, 0, TAU); g.fill(); }
  } else if (look.hair === 'buns') {
    for (const side of [-1, 1]) {
      const bg = g.createRadialGradient(side * 0.84 - 0.1 + ox, -1.24, 0.04, side * 0.84 + ox, -1.14, 0.4);
      bg.addColorStop(0, look.hairColor[0]); bg.addColorStop(1, look.hairColor[1]);
      g.fillStyle = bg; g.beginPath(); g.arc(side * 0.84 + ox, -1.14, 0.38, 0, TAU); g.fill();
    }
  }
}
function hairFront(g, look, s) {
  const ox = s.yaw * 0.12, oy = s.pitch * 0.06, h = look.hair;
  g.fillStyle = hairFill(g, look);
  g.beginPath();
  if (h === 'short') {
    g.moveTo(-1.05, -0.2); g.bezierCurveTo(-1.16, -0.92, -0.76, -1.36, 0, -1.36); g.bezierCurveTo(0.76, -1.36, 1.16, -0.92, 1.05, -0.2);
    g.quadraticCurveTo(0.98, -0.62, 0.7 + ox, -0.72 + oy); g.quadraticCurveTo(0.15 + ox, -0.98 + oy, -0.42 + ox, -0.66 + oy);
    g.quadraticCurveTo(-0.85, -0.6, -1.05, -0.2);
  } else if (h === 'buzz') {
    g.moveTo(-1.03, -0.35); g.bezierCurveTo(-1.1, -0.95, -0.72, -1.27, 0, -1.27); g.bezierCurveTo(0.72, -1.27, 1.1, -0.95, 1.03, -0.35);
    g.quadraticCurveTo(0.9, -0.75, 0.5 + ox, -0.86 + oy); g.quadraticCurveTo(ox, -0.94 + oy, -0.5 + ox, -0.86 + oy);
    g.quadraticCurveTo(-0.9, -0.75, -1.03, -0.35);
  } else if (h === 'long') {
    g.moveTo(-1.1, 0.3); g.bezierCurveTo(-1.26, -0.92, -0.8, -1.38, 0, -1.38); g.bezierCurveTo(0.8, -1.38, 1.26, -0.92, 1.1, 0.3);
    g.quadraticCurveTo(1.0, -0.5, 0.05 + ox, -1.0 + oy); g.quadraticCurveTo(-1.0, -0.5, -1.1, 0.3);
  } else if (h === 'curly') {
    g.moveTo(-1.04, -0.4); g.bezierCurveTo(-1.1, -0.98, -0.74, -1.3, 0, -1.3); g.bezierCurveTo(0.74, -1.3, 1.1, -0.98, 1.04, -0.4);
    g.quadraticCurveTo(0.6, -0.95, ox, -0.95 + oy); g.quadraticCurveTo(-0.6, -0.95, -1.04, -0.4);
  } else {   // bob / buns：齐刘海
    g.moveTo(-1.1, -0.1); g.bezierCurveTo(-1.2, -0.96, -0.78, -1.38, 0, -1.38); g.bezierCurveTo(0.78, -1.38, 1.2, -0.96, 1.1, -0.1);
    g.lineTo(0.92, -0.12); g.quadraticCurveTo(0.9, -0.5, 0.78 + ox, -0.56 + oy); g.quadraticCurveTo(ox, -0.4 + oy, -0.78 + ox, -0.56 + oy);
    g.quadraticCurveTo(-0.9, -0.5, -0.92, -0.12);
  }
  g.closePath(); g.fill();
  if (h === 'curly') for (const [x, y] of CURLS_FRONT) {
    g.fillStyle = look.hairColor[0]; g.beginPath(); g.arc(x + ox, y + oy, 0.27, 0, TAU); g.fill();
  }
  // 头顶一道高光
  g.strokeStyle = 'rgba(255,255,255,.2)'; g.lineWidth = 0.07; g.lineCap = 'round';
  g.beginPath(); g.moveTo(-0.55, -1.08); g.quadraticCurveTo(-0.2, -1.24, 0.2, -1.2); g.stroke();
}
function drawBust(g, look, s) {   // 脖子和肩膀，歪头时只跟着偏一点
  g.save(); g.rotate(s.roll * 0.3);
  g.fillStyle = look.skin[1]; roundRect(g, -0.36, 0.7, 0.72, 0.95, 0.2); g.fill();
  const sg = g.createLinearGradient(0, 1.3, 0, 3.3);
  sg.addColorStop(0, look.shirt); sg.addColorStop(1, shade(look.shirt, -0.38));
  g.fillStyle = sg; g.beginPath(); g.moveTo(-1.95, 3.5); g.bezierCurveTo(-1.95, 2.0, -1.3, 1.45, -0.45, 1.36);
  g.quadraticCurveTo(0, 1.64, 0.45, 1.36); g.bezierCurveTo(1.3, 1.45, 1.95, 2.0, 1.95, 3.5); g.closePath(); g.fill();
  g.strokeStyle = 'rgba(0,0,0,.2)'; g.lineWidth = 0.07; g.lineCap = 'round';
  g.beginPath(); g.moveTo(-0.45, 1.38); g.quadraticCurveTo(0, 1.66, 0.45, 1.38); g.stroke();
  g.restore();
}
function drawHead(g, look, s) {
  const [skin, skinDark] = look.skin;
  const fx = s.yaw * 0.26, fy = s.pitch * 0.18;   // 转头时五官在脸上滑动，看起来像立体的
  g.lineCap = 'round'; g.lineJoin = 'round';
  for (const side of [-1, 1]) {   // 耳朵：转过去的那一侧被头挡住
    const show = clamp(1 - side * s.yaw * 0.75, 0.25, 1.2);
    const x = side * 0.99 - s.yaw * 0.12, y = 0.04 + fy * 0.3;
    g.fillStyle = skinDark; g.beginPath(); g.ellipse(x, y, 0.16 * show, 0.25, 0, 0, TAU); g.fill();
    g.fillStyle = shade(skinDark, -0.14); g.beginPath(); g.ellipse(x + side * 0.02, y, 0.07 * show, 0.13, 0, 0, TAU); g.fill();
  }
  const hg = g.createRadialGradient(-0.3 + fx * 0.5, -0.45, 0.1, 0, 0, 1.5);
  hg.addColorStop(0, shade(skin, 0.1)); hg.addColorStop(0.55, skin); hg.addColorStop(1, skinDark);
  g.fillStyle = hg; headPath(g); g.fill();

  g.save(); headPath(g); g.clip();   // 五官不画出脸外
  g.fillStyle = 'rgba(255,105,105,.22)';
  for (const side of [-1, 1]) { g.beginPath(); g.ellipse(side * 0.6 + fx * 0.7, 0.36 + fy, 0.18, 0.11, 0, 0, TAU); g.fill(); }
  if (look.beard) {
    g.fillStyle = look.hairColor[1]; g.beginPath(); g.moveTo(-1.06, 0.02);
    g.bezierCurveTo(-1.0, 0.76, -0.55, 1.22, 0, 1.22); g.bezierCurveTo(0.55, 1.22, 1.0, 0.76, 1.06, 0.02);
    g.bezierCurveTo(0.82, 0.3, 0.62 + fx, 0.36 + fy, 0.4 + fx, 0.4 + fy); g.quadraticCurveTo(fx, 0.28 + fy, -0.4 + fx, 0.4 + fy);
    g.bezierCurveTo(-0.62 + fx, 0.36 + fy, -0.82, 0.3, -1.06, 0.02); g.closePath(); g.fill();
  }
  const sm = clamp(s.smile, 0, 1);
  for (const side of [-1, 1]) {
    const ex = side * 0.42 + fx, ey = -0.06 + fy;
    const blink = side < 0 ? s.blinkL : s.blinkR;             // 画面是镜像的：屏幕左边的眼睛就是玩家的左眼
    const open = 1 - smooth(0.3, 0.62, blink);
    const rx = 0.19 * (1 - 0.22 * clamp(side * s.yaw, 0, 1)), ry = 0.215 * Math.max(open, 0.01) * (1 - 0.22 * sm);
    if (open < 0.2) {   // 闭眼：一道弯弯的线
      g.strokeStyle = '#2a1c18'; g.lineWidth = 0.065;
      g.beginPath(); g.moveTo(ex - rx, ey + 0.02); g.quadraticCurveTo(ex, ey + 0.11, ex + rx, ey + 0.02); g.stroke();
    } else {
      g.save(); g.beginPath(); g.ellipse(ex, ey, rx, ry, 0, 0, TAU); g.fillStyle = '#fff'; g.fill(); g.clip();
      const ix = ex + s.yaw * 0.035, iy = ey + s.pitch * 0.03;
      g.fillStyle = look.iris; g.beginPath(); g.arc(ix, iy, 0.135, 0, TAU); g.fill();
      g.fillStyle = '#16121a'; g.beginPath(); g.arc(ix, iy, 0.07, 0, TAU); g.fill();
      g.fillStyle = '#fff'; g.beginPath(); g.arc(ix - 0.045, iy - 0.055, 0.036, 0, TAU); g.fill();
      g.restore();
      g.strokeStyle = '#2a1c18'; g.lineWidth = 0.05;
      g.beginPath(); g.ellipse(ex, ey, rx, ry, 0, Math.PI * 1.06, Math.PI * 1.94); g.stroke();
    }
    // 眉毛：挑眉上移，皱眉时内侧压低
    const frown = smooth(0.45, 0.95, s.browDown);   // 笑的时候"皱眉"分数也会偏高，过了门槛才算真的皱眉
    const by = -0.45 + fy - s.browUp * 0.13 + frown * 0.07, tilt = frown * 0.11 - s.browUp * 0.03;
    g.strokeStyle = shade(look.hairColor[1], look.hair === 'buzz' ? -0.2 : 0); g.lineWidth = 0.085;
    g.beginPath(); g.moveTo(ex - side * 0.2, by + tilt); g.quadraticCurveTo(ex + side * 0.02, by - 0.07, ex + side * 0.23, by + 0.05 - tilt * 0.3); g.stroke();
    if (look.glasses) {
      g.fillStyle = 'rgba(255,255,255,.12)'; g.strokeStyle = '#1d2530'; g.lineWidth = 0.055;
      roundRect(g, ex - 0.27, ey - 0.23, 0.54, 0.46, 0.17); g.fill(); g.stroke();
    }
  }
  if (look.glasses) { g.beginPath(); g.moveTo(-0.15 + fx, -0.1 + fy); g.quadraticCurveTo(fx, -0.16 + fy, 0.15 + fx, -0.1 + fy); g.stroke(); }
  // 鼻子
  const nx = fx * 1.45, ny = 0.2 + fy * 1.3;
  g.strokeStyle = shade(skinDark, -0.14); g.lineWidth = 0.05;
  g.beginPath(); g.moveTo(nx - 0.085, ny); g.quadraticCurveTo(nx, ny + 0.1, nx + 0.085, ny); g.stroke();
  // 嘴：闭着是一道弧线，张开能看到牙和舌头
  const mx = fx * 1.1, my = 0.6 + fy * 1.1, jaw = clamp(s.jaw * 1.5, 0, 1);
  const mw = 0.3 + 0.13 * sm - 0.13 * clamp(s.pucker, 0, 1), lift = sm * 0.07;
  if (jaw < 0.1) {
    g.strokeStyle = '#8a3b3b'; g.lineWidth = 0.065;
    g.beginPath(); g.moveTo(mx - mw, my - lift); g.quadraticCurveTo(mx, my + 0.05 + sm * 0.2, mx + mw, my - lift); g.stroke();
  } else {
    const drop = 0.1 + jaw * 0.42;
    const lips = () => {
      g.beginPath(); g.moveTo(mx - mw, my - lift); g.quadraticCurveTo(mx, my + 0.03, mx + mw, my - lift);
      g.quadraticCurveTo(mx + mw * 0.72, my + drop, mx, my + drop); g.quadraticCurveTo(mx - mw * 0.72, my + drop, mx - mw, my - lift); g.closePath();
    };
    g.save(); lips(); g.fillStyle = '#5a1420'; g.fill(); g.clip();
    g.fillStyle = '#fff'; g.fillRect(mx - mw, my - lift - 0.06, mw * 2, 0.13 + lift);
    g.fillStyle = '#ff7a8a'; g.beginPath(); g.ellipse(mx, my + drop, mw * 0.62, drop * 0.45, 0, 0, TAU); g.fill();
    g.restore();
    g.strokeStyle = '#7a2a2a'; g.lineWidth = 0.045; lips(); g.stroke();
  }
  g.restore();
  hairFront(g, look, s);
}

// 画头像。没看到脸时停在原地，表情放松，自己眨眨眼。
export function drawAvatar(g, av, look, dt, now, W, H) {
  const t = av.t, base = Math.min(W, H), tracked = now - av.seenAt < 600;
  if (!av.everSeen) { t.x = W / 2; t.y = H * 0.4; t.hw = base * 0.13; }
  if (!tracked) {
    t.roll = t.yaw = t.pitch = t.jaw = t.browUp = t.browDown = t.pucker = 0; t.smile = 0.3;
    t.blinkL = t.blinkR = now % 3600 < 130 ? 1 : 0;
  }
  if (!av.s) av.s = { ...t };
  const s = av.s, kPose = 1 - Math.exp(-dt * 14), kFace = 1 - Math.exp(-dt * 28);
  for (const k of ['x', 'y', 'hw', 'roll', 'yaw', 'pitch']) s[k] += (t[k] - s[k]) * kPose;
  for (const k of ['blinkL', 'blinkR', 'jaw', 'smile', 'browUp', 'browDown', 'pucker']) s[k] += (t[k] - s[k]) * kFace;
  const u = clamp(s.hw, base * 0.06, base * 0.34);
  g.save(); g.translate(s.x, s.y + (tracked ? 0 : Math.sin(now / 900) * 0.02 * u)); g.scale(u, u);
  g.save(); g.rotate(s.roll); hairBack(g, look, s); g.restore();   // 后面的头发最先画，长发从肩膀后面垂下去
  drawBust(g, look, s);
  g.rotate(s.roll);
  drawHead(g, look, s);
  g.restore();
}

// 卡通手：按 21 个关键点，用粗圆线画出手掌和五根手指，再加一圈袖口
const FINGERS = [[1, 2, 3, 4], [5, 6, 7, 8], [9, 10, 11, 12], [13, 14, 15, 16], [17, 18, 19, 20]];
const PALM = [0, 1, 5, 9, 13, 17];
export function drawCartoonHand(g, p, look) {
  const size = Math.hypot(p[0].x - p[9].x, p[0].y - p[9].y);
  if (size < 4) return;
  const w = size * 0.27, dx = (p[0].x - p[9].x) / size, dy = (p[0].y - p[9].y) / size;
  g.lineCap = 'round'; g.lineJoin = 'round';
  g.strokeStyle = look.shirt; g.lineWidth = w * 2.5;
  g.beginPath(); g.moveTo(p[0].x + dx * w, p[0].y + dy * w); g.lineTo(p[0].x + dx * w * 2.4, p[0].y + dy * w * 2.4); g.stroke();
  for (const pass of [0, 1]) {   // 先画深色的一圈当描边，再画肤色
    const extra = pass ? 0 : w * 0.4;
    g.strokeStyle = g.fillStyle = pass ? look.skin[0] : shade(look.skin[1], -0.3);
    g.lineWidth = w * 0.8 + extra;
    g.beginPath(); PALM.forEach((i, n) => g[n ? 'lineTo' : 'moveTo'](p[i].x, p[i].y)); g.closePath(); g.fill(); g.stroke();
    FINGERS.forEach((chain, n) => {
      g.lineWidth = w * (n === 0 ? 1.08 : n === 4 ? 0.86 : 0.98) + extra;
      g.beginPath(); chain.forEach((i, k) => g[k ? 'lineTo' : 'moveTo'](p[i].x, p[i].y)); g.stroke();
    });
  }
}
