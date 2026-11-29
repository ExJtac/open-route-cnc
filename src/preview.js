import { dist, mix } from './geometry.js';
import { prepareSurface } from './relief/surface.js';

const LONG_EDGE = 220;
const MAX_STAMP_WORK = 10000000;
const stockSnapshots = new WeakMap();
const modelSnapshots = new WeakMap();

function collectSegments(plan, operationId) {
  return plan.operations.flatMap(({ operation, moves, tool }) => {
    if (operationId && operationId !== operation.id) return [];
    return moves.map((to, i) => ({ from: moves[i - 1] ?? to, to, tool, operation }));
  });
}

export function simulationMoves(plan, operationId = null) {
  return collectSegments(plan, operationId);
}

export function cutterSweep(tool) {
  const radius = tool.diameter / 2;
  const square = radius * radius;
  const cone = tool.kind === 'vbit' ? Math.tan(tool.angle * Math.PI / 360) : 0;
  const ball = tool.kind === 'ball';
  const rise = value => cone ? Math.sqrt(value) / cone : ball ? radius - Math.sqrt(Math.max(0, square - value)) : 0;

  function between(a, b) {
    const length = dist(a, b);
    if (length < 1e-9) {
      const depth = -Math.min(a.z, b.z);
      return (x, y) => {
        const squared = (x - a.x) ** 2 + (y - a.y) ** 2;
        return squared <= square ? depth - rise(squared) : 0;
      };
    }
    const ux = (b.x - a.x) / length, uy = (b.y - a.y) / length;
    const slope = (a.z - b.z) / length;
    const coneSlope = slope * cone;
    return (x, y) => {
      const dx = x - a.x, dy = y - a.y;
      const parallel = dx * ux + dy * uy;
      const away = dx * uy - dy * ux;
      const squared = away * away;
      if (squared > square) return 0;
      const reach = Math.sqrt(square - squared);
      const left = Math.max(0, parallel - reach), right = Math.min(length, parallel + reach);
      if (left > right) return 0;
      let best = slope >= 0 ? right : left;
      if (ball) best = parallel + reach * slope / Math.hypot(1, slope);
      else if (cone && Math.abs(coneSlope) < 1) best = parallel + Math.abs(away) * coneSlope / Math.sqrt(1 - coneSlope ** 2);
      const at = Math.min(right, Math.max(left, best));
      return -a.z + at * slope - rise((at - parallel) ** 2 + squared);
    };
  }
  return { radius, between };
}

export function drawStock(canvas, plan, segments, fraction) {
  const { width, height, thickness } = plan.project.stock;
  const pitch = Math.max(width, height) / LONG_EDGE;
  const nx = Math.max(1, Math.ceil(width / pitch)), ny = Math.max(1, Math.ceil(height / pitch));
  const dx = width / nx, dy = height / ny;
  const limit = Math.floor(segments.length * fraction);
  let snapshot = stockSnapshots.get(segments);
  if (!snapshot || snapshot.next > limit) {
    snapshot = { grid: new Float32Array(nx * ny), next: 0, work: 0 };
    stockSnapshots.set(segments, snapshot);
  }
  const { grid } = snapshot;
  const cells = (a, b, radius) => {
    const x0 = Math.max(0, Math.floor((Math.min(a.x, b.x) - radius) / dx));
    const x1 = Math.min(nx - 1, Math.floor((Math.max(a.x, b.x) + radius) / dx));
    const y0 = Math.max(0, Math.floor((Math.min(a.y, b.y) - radius) / dy));
    const y1 = Math.min(ny - 1, Math.floor((Math.max(a.y, b.y) + radius) / dy));
    return { x0, x1, y0, y1, work: Math.max(0, x1 - x0 + 1) * Math.max(0, y1 - y0 + 1) };
  };
  while (snapshot.next < limit) {
    const { from, to, tool } = segments[snapshot.next];
    if (to.type === 'cut') {
      const count = Math.max(1, Math.ceil(dist(from, to) / (pitch * 8)));
      const sweep = cutterSweep(tool);
      const chunks = Array.from({ length: count }, (_, i) => {
        const start = i / count, end = (i + 1) / count;
        const a = { ...mix(from, to, start), z: from.z + (to.z - from.z) * start };
        const b = { ...mix(from, to, end), z: from.z + (to.z - from.z) * end };
        return { a, b, region: cells(a, b, sweep.radius) };
      });
      const work = chunks.reduce((total, { region }) => total + region.work, 0);
      if (snapshot.work + work > MAX_STAMP_WORK) return false;
      snapshot.work += work;
      for (const { a, b, region } of chunks) {
        const contactDepth = sweep.between(a, b);
        for (let j = region.y0; j <= region.y1; j++) {
          for (let i = region.x0; i <= region.x1; i++) {
            const index = j * nx + i;
            const cut = contactDepth((i + 0.5) * dx, (j + 0.5) * dy);
            grid[index] = Math.max(grid[index], Math.min(thickness, cut));
          }
        }
      }
    }
    snapshot.next++;
  }
  drawGrid(canvas, { width, height, thickness, nx, ny, grid });
  return true;
}

export function drawModel(canvas, model) {
  if (!modelSnapshots.has(model)) {
    const surface = prepareSurface(model);
    const { left, bottom, width, height } = surface.bounds;
    const pitch = Math.max(width, height) / 145;
    const nx = Math.max(1, Math.ceil(width / pitch)), ny = Math.max(1, Math.ceil(height / pitch));
    const thickness = model.depth * 1.12 + 0.25;
    const grid = new Float32Array(nx * ny);
    for (let j = 0; j < ny; j++) {
      for (let i = 0; i < nx; i++) {
        const heightAt = surface.heightAt(left + (i + 0.5) * width / nx, bottom + (j + 0.5) * height / ny);
        grid[j * nx + i] = heightAt === null ? thickness : Math.max(0, -heightAt - model.topDepth);
      }
    }
    modelSnapshots.set(model, { width, height, thickness, nx, ny, grid });
  }
  drawGrid(canvas, modelSnapshots.get(model), true);
}

function drawGrid(canvas, { width, height, thickness, nx, ny, grid }, target = false) {
  const dx = width / nx, dy = height / ny;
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
      const base = target ? [157, 206, 195] : [229, 201, 155];
      polygon([p, q, r, s], `rgb(${base[0] - shade} ${base[1] - shade} ${base[2] - shade})`);
      // Draw a thin matching edge to cover raster seams.
      context.strokeStyle = context.fillStyle;
      context.lineWidth = 0.55;
      context.stroke();
    }
  }
  return true;
}
