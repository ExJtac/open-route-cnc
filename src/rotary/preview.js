import { mix } from '../geometry.js';
import { angleAt } from './setup.js';

export function drawRotary(canvas, project, segments, fraction) {
  const { rotary, stock } = project;
  const w = canvas.clientWidth, h = canvas.clientHeight;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  canvas.width = Math.round(w * dpr);
  canvas.height = Math.round(h * dpr);
  if (!w || !h) return;
  const ctx = canvas.getContext('2d');
  ctx.scale(dpr, dpr);
  const r = rotary.diameter / 2;
  const unit = Math.min(w * 0.76 / (stock.width + r * 0.92), h * 0.64 / (2 * r + stock.width * 0.23));
  const ox = (w - unit * stock.width) / 2;
  const oy = (h - unit * stock.width * 0.21) / 2;
  const projectPoint = (x, theta, radius = r) => [
    ox + unit * (x + radius * Math.cos(theta) * 0.42),
    oy + unit * (x * 0.21 + radius * Math.sin(theta)),
  ];
  const polygon = (points, fill) => {
    ctx.beginPath();
    ctx.moveTo(...points[0]);
    for (const point of points.slice(1)) ctx.lineTo(...point);
    ctx.closePath();
    ctx.fillStyle = fill;
    ctx.fill();
  };
  ctx.save();
  ctx.shadowColor = '#263f3a45';
  ctx.shadowBlur = 20;
  ctx.shadowOffsetY = 9;
  const side = Array.from({ length: 70 }, (_, i) => -Math.PI / 2 + i * Math.PI / 69);
  polygon([...side.map(a => projectPoint(0, a)), ...side.toReversed().map(a => projectPoint(stock.width, a))], '#c6a178');
  ctx.restore();
  for (let i = 1; i < side.length; i++) {
    const a = side[i - 1], b = side[i];
    const light = 0.5 + (Math.cos(a + 0.8) + Math.cos(b + 0.8)) * 0.25;
    polygon([projectPoint(0, a), projectPoint(stock.width, a), projectPoint(stock.width, b), projectPoint(0, b)],
      `rgb(${181 + light * 56} ${140 + light * 64} ${99 + light * 63})`);
  }
  const cap = Array.from({ length: 80 }, (_, i) => projectPoint(stock.width, i / 80 * Math.PI * 2));
  polygon(cap, '#ac8058');
  for (const factor of [0.83, 0.67, 0.50, 0.34, 0.17]) {
    ctx.beginPath();
    cap.forEach((_, i) => {
      const p = projectPoint(stock.width, i / 79 * Math.PI * 2, r * factor);
      if (i) ctx.lineTo(...p);
      else ctx.moveTo(...p);
    });
    ctx.strokeStyle = '#96704d80';
    ctx.stroke();
  }
  const toRadians = y => angleAt(y, rotary) * Math.PI / 180 - Math.PI / 2;
  const limit = Math.floor(segments.length * fraction);
  const visible = [], hidden = [];
  for (let i = 0; i < limit; i++) {
    const { from, to } = segments[i];
    if (to.type !== 'cut' || from.x === to.x && from.y === to.y) continue;
    const theta = toRadians(from.y), delta = toRadians(to.y) - theta;
    const count = Math.max(1, Math.ceil(Math.abs(delta) / (Math.PI / 45)));
    for (let j = 0; j < count; j++) {
      const l = j / count, t = (j + 1) / count;
      const begin = mix(from, to, l), end = mix(from, to, t);
      const a = theta + l * delta, b = theta + t * delta;
      const group = Math.cos((a + b) / 2) >= 0 ? visible : hidden;
      group.push([projectPoint(begin.x, a, r + Math.min(0, from.z + l * (to.z - from.z))),
        projectPoint(end.x, b, r + Math.min(0, from.z + t * (to.z - from.z)))]);
    }
  }
  const stroke = (items, color, dash, width) => {
    ctx.beginPath();
    for (const [a, b] of items) { ctx.moveTo(...a); ctx.lineTo(...b); }
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.setLineDash(dash);
    ctx.stroke();
  };
  stroke(hidden, '#4e605263', [3, 4], 1);
  stroke(visible, '#184e48', [], 1.8);
  const head = segments[limit - 1]?.to;
  if (head && fraction < 1) {
    ctx.beginPath();
    ctx.arc(...projectPoint(head.x, toRadians(head.y), r + Math.min(0, head.z)), 3.5, 0, 2 * Math.PI);
    ctx.fillStyle = '#166c5a';
    ctx.fill();
  }
  ctx.font = '12px ui-monospace, monospace';
  ctx.fillStyle = '#45635e';
  ctx.fillText(`Ø ${rotary.diameter} mm · ${stock.width} mm usable X`, ox, Math.min(h - 15, oy + unit * (r + stock.width * 0.21) + 29));
}
