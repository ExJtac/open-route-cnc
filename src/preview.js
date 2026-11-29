import { dist, mix } from './geometry.js';

const LONG_EDGE = 220;
const MAX_STAMP_WORK = 4200000;

function collectSegments(plan, operationId) {
  return plan.operations.flatMap(({ operation, moves, tool }) => {
    if (operationId && operationId !== operation.id) return [];
    return moves.map((to, i) => ({ from: moves[i - 1] ?? to, to, tool, operation }));
  });
}

export function simulationMoves(plan, operationId = null) {
  return collectSegments(plan, operationId);
}

export function drawStock(canvas, plan, segments, fraction) {
  const { width, height, thickness } = plan.project.stock;
  const pitch = Math.max(width, height) / LONG_EDGE;
  const nx = Math.max(1, Math.ceil(width / pitch)), ny = Math.max(1, Math.ceil(height / pitch));
  const grid = new Float32Array(nx * ny);
  const dx = width / nx, dy = height / ny;
  const limit = Math.floor(segments.length * fraction);
  let work = 0;
  const stamp = (x, y, z, tool) => {
    const depth = Math.min(thickness, -z);
    if (depth <= 0) return;
    const slope = tool.kind === 'vbit' ? Math.tan(tool.angle * Math.PI / 360) : 0;
    const radius = slope ? Math.min(tool.diameter / 2, depth * slope) : tool.diameter / 2;
    const x0 = Math.max(0, Math.floor((x - radius) / dx));
    const x1 = Math.min(nx - 1, Math.floor((x + radius) / dx));
    const y0 = Math.max(0, Math.floor((y - radius) / dy));
    const y1 = Math.min(ny - 1, Math.floor((y + radius) / dy));
    for (let j = y0; j <= y1; j++) {
      for (let i = x0; i <= x1; i++) {
        const r = Math.hypot((i + 0.5) * dx - x, (j + 0.5) * dy - y);
        if (r <= radius) grid[j * nx + i] = Math.max(grid[j * nx + i], slope ? depth - r / slope : depth);
      }
    }
    // Keep a visible sample for details smaller than one preview cell.
    const i = Math.floor(x / dx), j = Math.floor(y / dy);
    if (radius < Math.min(dx, dy) / 2 && i >= 0 && j >= 0 && i < nx && j < ny) {
      grid[j * nx + i] = Math.max(grid[j * nx + i], depth);
    }
  };
  for (let i = 0; i < limit; i++) {
    const { from, to, tool, operation } = segments[i];
    if (to.type !== 'cut') continue;
    const count = Math.max(1, Math.ceil(dist(from, to) / (pitch * 0.65)));
    const stepWork = Math.max(1, Math.ceil(tool.diameter / dx + 1) * Math.ceil(tool.diameter / dy + 1));
    work += (count + 1) * stepWork;
    if (work > MAX_STAMP_WORK) return false;
    for (let at = 0; at <= count; at++) {
      const t = at / count, p = mix(from, to, t);
      stamp(p.x, p.y, from.z + (to.z - from.z) * t, tool);
    }
  }
  const context = canvas.getContext('2d');
  const ratio = Math.min(2, window.devicePixelRatio || 1);
  const w = canvas.clientWidth, h = canvas.clientHeight;
  canvas.width = Math.round(w * ratio);
  canvas.height = Math.round(h * ratio);
  context.scale(ratio, ratio);
  if (!w || !h) return true;
  const depthScale = Math.min(1.2, Math.max(width, height) / Math.max(thickness * 8, 1));
  const unit = Math.min(w * 0.84 / (width + height * 0.58), h * 0.7 / (0.28 * width + 0.44 * height + depthScale * thickness));
  const ox = (w - unit * (width + height * 0.58)) / 2;
  const oy = (h - unit * (0.28 * width + 0.44 * height + depthScale * thickness)) * 0.44 + unit * 0.44 * height;
  const project = (x, y, depth) => [ox + unit * (x + 0.58 * y), oy + unit * (0.28 * x - 0.44 * y + depthScale * depth)];
  const polygon = (points, fill) => {
    context.beginPath();
    context.moveTo(...points[0]);
    points.slice(1).forEach(p => context.lineTo(...p));
    context.closePath();
    context.fillStyle = fill;
    context.fill();
  };
  context.save();
  context.shadowBlur = 22;
  context.shadowColor = '#30443730';
  context.shadowOffsetY = 10;
  polygon([project(0, 0, thickness), project(width, 0, thickness), project(width, height, thickness), project(0, height, thickness)], '#a48c68');
  context.restore();

  for (let j = ny - 1; j >= 0; j--) {
    for (let i = 0; i < nx; i++) {
      const x = i * dx, y = j * dy;
      const z = grid[j * nx + i];
      if (z >= thickness - 0.0001) continue;
      const front = j ? grid[(j - 1) * nx + i] : thickness;
      const right = i < nx - 1 ? grid[j * nx + i + 1] : thickness;
      const back = j < ny - 1 ? grid[(j + 1) * nx + i] : thickness;
      const left = i ? grid[j * nx + i - 1] : thickness;
      const p = project(x, y, z), q = project(x + dx, y, z);
      const r = project(x + dx, y + dy, z), s = project(x, y + dy, z);
      if (j < ny - 1 && back - z > 0.03) polygon([s, r, project(x + dx, y + dy, back), project(x, y + dy, back)], '#b69b71');
      if (i && left - z > 0.03) polygon([p, s, project(x, y + dy, left), project(x, y, left)], '#a88a60');
      if (front - z > 0.03) polygon([p, q, project(x + dx, y, front), project(x, y, front)], '#be9c6a');
      if (right - z > 0.03) polygon([q, r, project(x + dx, y + dy, right), project(x + dx, y, right)], '#a78052');
      const relief = Math.min(22, Math.max(0, z - Math.min(front, right, back, left)) * 21);
      const shade = Math.min(42, z * 3.1) + relief + Math.sin(x * 0.13 + Math.sin(y * 0.15) * 2) * 2;
      polygon([p, q, r, s], `rgb(${229 - shade} ${201 - shade} ${155 - shade})`);
      // Draw a thin matching edge to cover raster seams.
      context.strokeStyle = context.fillStyle;
      context.lineWidth = 0.55;
      context.stroke();
    }
  }
  return true;
}
