import { modelBounds } from './model.js';

const CELL_COUNT = 28;
const XY_ROUNDING_MARGIN = 0.0003;
export const SURFACE_MARGIN = 0.001;
const MAX_INDEX_REFERENCES = 650000;
const limit = (value, low, high) => Math.min(high, Math.max(low, value));
const NO_SURFACE = -Infinity;

function facePlane(vertices) {
  const [a, b, c] = vertices;
  const bx = b.x - a.x, by = b.y - a.y, cx = c.x - a.x, cy = c.y - a.y;
  const denominator = bx * cy - by * cx;
  const bz = b.z - a.z, cz = c.z - a.z;
  const x = (bz * cy - cz * by) / denominator;
  const y = (bx * cz - cx * bz) / denominator;
  return { a, bx, by, bz, cx, cy, cz, denominator, x, y };
}

function pointHeight(plane, x, y) {
  const dx = x - plane.a.x, dy = y - plane.a.y;
  const u = (dx * plane.cy - dy * plane.cx) / plane.denominator;
  const v = (plane.bx * dy - plane.by * dx) / plane.denominator;
  return u >= -1e-10 && v >= -1e-10 && u + v <= 1 + 1e-10
    ? plane.a.z + u * plane.bz + v * plane.cz
    : NO_SURFACE;
}

const ballRise = (squared, radius) => radius - Math.sqrt(Math.max(0, radius * radius - squared));

// On each triangle a height field is affine. The maximum against an end mill
// is at the interior stationary point or at a constrained maximum on an edge.
function diskMaximum(face, x, y, r, ball) {
  const { plane, vertices } = face;
  const r2 = r * r;
  const gradient = Math.hypot(plane.x, plane.y);
  const factor = gradient ? r / (ball ? Math.hypot(1, gradient) : gradient) : 0;
  const dx = plane.x * factor, dy = plane.y * factor;
  const center = pointHeight(plane, x + dx, y + dy);
  let maximum = center - (ball ? ballRise(dx * dx + dy * dy, r) : 0);
  for (let i = 0; i < 3; i++) {
    const a = vertices[i], b = vertices[(i + 1) % 3];
    const length = Math.hypot(b.x - a.x, b.y - a.y);
    if (!length) continue;
    const ux = (b.x - a.x) / length, uy = (b.y - a.y) / length;
    const along = (a.x - x) * ux + (a.y - y) * uy;
    const away = (a.x - x) * uy - (a.y - y) * ux;
    const perpendicular2 = away * away;
    if (perpendicular2 > r2) continue;
    const reach = Math.sqrt(r2 - perpendicular2);
    const low = Math.max(0, -along - reach), high = Math.min(length, -along + reach);
    if (low > high) continue;
    const slope = (b.z - a.z) / length;
    const position = ball ? limit(reach * slope / Math.hypot(1, slope) - along, low, high) : slope > 0 ? high : low;
    const rise = ball ? ballRise(perpendicular2 + (along + position) ** 2, r) : 0;
    maximum = Math.max(maximum, a.z + position * slope - rise);
  }
  return maximum;
}

function clip(vertices, axis, boundary, sign) {
  if (!vertices.length) return vertices;
  const result = [];
  let a = vertices.at(-1);
  for (const b of vertices) {
    const da = sign * (a[axis] - boundary), db = sign * (b[axis] - boundary);
    if ((da < 0) !== (db < 0)) {
      const t = da / (da - db);
      result.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, z: a.z + (b.z - a.z) * t });
    }
    if (db >= 0) result.push(b);
    a = b;
  }
  return result;
}

function stripMaximum(vertices, min, max, row, r, ball, along, across) {
  const polygon = clip(clip(clip(clip(vertices, along, min, 1), along, max, -1),
    across, row - r, 1), across, row + r, -1);
  if (!ball) return polygon.reduce((highest, p) => Math.max(highest, p.z), NO_SURFACE);
  let highest = NO_SURFACE;
  for (let i = 0; i < polygon.length; i++) {
    const a = polygon[i], b = polygon[(i + 1) % polygon.length];
    highest = Math.max(highest, a.z - ballRise((a[across] - row) ** 2, r));
    const delta = b[across] - a[across];
    if (Math.abs(delta) < 1e-12) continue;
    const slope = (b.z - a.z) / delta;
    const optimum = row + r * slope / Math.hypot(1, slope);
    const t = (optimum - a[across]) / delta;
    if (t > 0 && t < 1) highest = Math.max(highest, a.z + t * (b.z - a.z) - ballRise((optimum - row) ** 2, r));
  }
  return highest;
}

const cachedSurfaces = new WeakMap();

export function prepareSurface(model) {
  if (cachedSurfaces.has(model)) return cachedSurfaces.get(model);
  const bounds = modelBounds(model);
  const floor = -(model.depth + model.topDepth);
  const faces = model.facets.map(f => {
    const vertices = [0, 3, 6].map(i => ({
      x: bounds.left + f[i] * bounds.width, y: bounds.bottom + f[i + 1] * bounds.height,
      z: floor + f[i + 2] * model.depth,
    }));
    const plane = facePlane(vertices);
    if (!plane.denominator || !Number.isFinite(plane.x) || !Number.isFinite(plane.y)) {
      throw new Error('A 3D triangle cannot be represented at this placement. Simplify tiny facets or move the relief closer to the origin.');
    }
    return { vertices, plane, left: Math.min(...vertices.map(p => p.x)), right: Math.max(...vertices.map(p => p.x)),
      bottom: Math.min(...vertices.map(p => p.y)), top: Math.max(...vertices.map(p => p.y)),
      z: Math.max(...vertices.map(p => p.z)) };
  });
  const cellX = value => limit(Math.floor((value - bounds.left) / bounds.width * CELL_COUNT), 0, CELL_COUNT - 1);
  const cellY = value => limit(Math.floor((value - bounds.bottom) / bounds.height * CELL_COUNT), 0, CELL_COUNT - 1);
  const cells = Array.from({ length: CELL_COUNT ** 2 }, () => []);
  let references = 0;
  for (let i = 0; i < faces.length; i++) {
    const f = faces[i];
    const left = cellX(f.left), right = cellX(f.right), bottom = cellY(f.bottom), top = cellY(f.top);
    references += (right - left + 1) * (top - bottom + 1);
    if (references > MAX_INDEX_REFERENCES) throw new Error('The relief has too many overlapping projected triangles. Simplify the mesh before machining.');
    for (let j = bottom; j <= top; j++) {
      for (let k = left; k <= right; k++) cells[j * CELL_COUNT + k].push(i);
    }
  }
  const seen = new Uint32Array(faces.length);
  let sequence = 0;

  function heightAt(x, y) {
    if (x < bounds.left || x > bounds.right || y < bounds.bottom || y > bounds.top) return null;
    let z = NO_SURFACE;
    for (const index of cells[cellY(y) * CELL_COUNT + cellX(x)]) {
      const face = faces[index];
      if (face.z <= z) continue;
      if (x >= face.left && x <= face.right && y >= face.bottom && y <= face.top) z = Math.max(z, pointHeight(face.plane, x, y));
    }
    return Number.isFinite(z) ? z : null;
  }

  function sweptHeight(a, b, radius, ball, check) {
    // Each axis-aligned sweep is the union of two endpoint disks and their
    // connecting strip. Contact height is bounded over the full segment.
    const r = radius + XY_ROUNDING_MARGIN;
    const left = Math.min(a.x, b.x) - r, right = Math.max(a.x, b.x) + r;
    const bottom = Math.min(a.y, b.y) - r, top = Math.max(a.y, b.y) + r;
    if (left > bounds.right || right < bounds.left || bottom > bounds.top || top < bounds.bottom) return Math.min(0, floor + SURFACE_MARGIN);
    const along = a.y === b.y ? 'x' : 'y';
    const across = along === 'x' ? 'y' : 'x';
    const min = Math.min(a[along], b[along]), max = Math.max(a[along], b[along]);
    let z = floor;
    const stamp = ++sequence;
    for (let j = cellY(bottom); j <= cellY(top); j++) {
      for (let i = cellX(left); i <= cellX(right); i++) {
        const candidates = cells[j * CELL_COUNT + i];
        check(candidates.length);
        for (const index of candidates) {
          if (seen[index] === stamp) continue;
          seen[index] = stamp;
          const face = faces[index];
          if (face.z <= z || face.left > right || face.right < left || face.bottom > top || face.top < bottom) continue;
          const middle = stripMaximum(face.vertices, min, max, a[across], r, ball, along, across);
          z = Math.max(z, middle, diskMaximum(face, a.x, a.y, r, ball), diskMaximum(face, b.x, b.y, r, ball));
        }
      }
    }
    // The larger sphere encloses a horizontally shifted real cutter at the
    // same center Z. The allowance covers its lower tip and post Z rounding.
    return Math.min(0, z + SURFACE_MARGIN);
  }

  const result = { bounds, floor, heightAt, sweptHeight };
  cachedSurfaces.set(model, result);
  return result;
}
