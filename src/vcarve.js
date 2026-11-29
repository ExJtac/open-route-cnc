import { area, bounds, cross, dist, edges, EPS, nestedRings, pt, scanlineSpans, segmentDistance } from './geometry.js';

const MIN_SEGMENT = 0.002;
const POST_MARGIN = 0.001;
const MAX_SAMPLES = 52000;
const MAX_COMPARISONS = 4200000;

function medialBranches(points, maximum, tool) {
  const lines = edges(points).map(([a, b]) => {
    const length = dist(a, b);
    const x = (a.y - b.y) / length, y = (b.x - a.x) / length;
    return { x, y, c: -x * a.x - y * a.y };
  });
  const toDepth = 1 / Math.tan(tool.angle * Math.PI / 360);
  const distance = (line, p) => line.x * p.x + line.y * p.y + line.c;
  const result = [];
  for (let i = 0; i < lines.length; i++) {
    for (let j = i + 1; j < lines.length; j++) {
      const a = lines[i], b = lines[j];
      // The locus where these edges have equal distance, clipped by all other edges.
      const normal = pt(a.x - b.x, a.y - b.y);
      const norm2 = normal.x ** 2 + normal.y ** 2;
      if (norm2 < EPS) continue;
      const anchor = pt((b.c - a.c) * normal.x / norm2, (b.c - a.c) * normal.y / norm2);
      const unit = pt(-normal.y / Math.sqrt(norm2), normal.x / Math.sqrt(norm2));
      let low = -Infinity, high = Infinity;
      const constraints = [a, ...lines.map(l => ({ x: l.x - a.x, y: l.y - a.y, c: l.c - a.c }))];
      for (const line of constraints) {
        const rate = line.x * unit.x + line.y * unit.y;
        const value = distance(line, anchor);
        if (Math.abs(rate) <= EPS) {
          if (value < -EPS) { high = -Infinity; break; }
          continue;
        }
        const t = -value / rate;
        if (rate > 0) low = Math.max(low, t);
        else high = Math.min(high, t);
      }
      if (!Number.isFinite(low) || !Number.isFinite(high) || high - low < MIN_SEGMENT) continue;
      const branch = [low, high].map(t => {
        const p = pt(anchor.x + t * unit.x, anchor.y + t * unit.y);
        const radius = Math.max(0, distance(a, p));
        return { ...p, depth: radius * toDepth };
      });
      if (branch.some(p => p.depth > maximum + EPS || p.depth / toDepth > tool.diameter / 2 + EPS)) return null;
      result.push(branch.sort((p, q) => p.depth - q.depth));
    }
  }
  return result.length ? result : null;
}

function convex(points) {
  if (points.length > 48) return null;
  const normalized = area(points) < 0 ? points.toReversed() : points;
  return normalized.every((p, i) => cross(p, normalized[(i + 1) % points.length], normalized[(i + 2) % points.length]) > EPS)
    ? normalized : null;
}

function rasterPlan(rings, operation, tool) {
  const pitch = Math.min(tool.stepover, operation.vcarveResolution);
  const boundary = rings.flatMap(ring => ring.segments);
  const b = bounds(rings.flatMap(ring => ring.points));
  const rowCount = Math.max(1, Math.ceil(b.height / pitch));
  if (rowCount * boundary.length > MAX_COMPARISONS) throw new Error('The V-carve raster is too detailed. Increase the sampling distance and stepover, or split the outlines.');
  const slope = Math.tan(tool.angle * Math.PI / 360);
  const maxRadius = Math.min(tool.diameter / 2, operation.depth * slope);
  const top = -operation.startDepth;
  const rows = [];
  let samples = 0, comparisons = rowCount * boundary.length, depth = 0;
  for (let row = 0; row < rowCount; row++) {
    const y = b.bottom + (row + 0.5) * b.height / rowCount;
    const nearby = boundary.filter(([a, b]) => Math.max(a.y, b.y) >= y - maxRadius && Math.min(a.y, b.y) <= y + maxRadius);
    for (const [first, last] of scanlineSpans(boundary, y)) {
      const left = first + POST_MARGIN, right = last - POST_MARGIN;
      if (right - left <= MIN_SEGMENT) continue;
      const count = Math.ceil((right - left) / operation.vcarveResolution);
      samples += count;
      comparisons += count * nearby.length;
      if (samples > MAX_SAMPLES || comparisons > MAX_COMPARISONS) throw new Error('The V-carve raster is too detailed. Increase the sampling distance and stepover, or split the outlines.');
      const points = Array.from({ length: count + 1 }, (_, i) => pt(left + (right - left) * i / count, y));
      if (row % 2) points.reverse();
      const heights = points.slice(1).map((p, i) => {
        let radius = maxRadius;
        const a = points[i];
        const min = Math.min(a.x, p.x), max = Math.max(a.x, p.x);
        for (const [c, d] of nearby) {
          if (Math.max(c.x, d.x) < min - radius || Math.min(c.x, d.x) > max + radius) continue;
          radius = Math.min(radius, segmentDistance(a, p, c, d));
          if (radius <= POST_MARGIN) break;
        }
        // Compensate both XY and Z rounding in the exported program.
        const relative = Math.max(0, (radius - POST_MARGIN) / slope - POST_MARGIN);
        depth = Math.max(depth, relative);
        return relative ? top - relative : top + POST_MARGIN;
      });
      rows.push({ points, heights });
    }
  }
  if (depth < MIN_SEGMENT) throw new Error('The V-carve has no reachable raster cuts. Decrease sampling distance and stepover or enlarge the outlines.');
  return { kind: 'raster', depth, rows, top };
}

export function planVCarve(paths, operation, tool) {
  const rings = nestedRings(paths);
  if (operation.vcarveMode !== 'raster') {
    const polygons = rings.map(ring => ring.level === 0 ? convex(ring.points) : null);
    if (polygons.every(Boolean)) {
      const jobs = polygons.map(points => medialBranches(points, operation.depth, tool));
      if (jobs.every(Boolean)) {
        const branches = jobs.flat();
        return { kind: 'medial', branches, depth: Math.max(...branches.map(branch => branch[1].depth)) };
      }
      if (operation.vcarveMode === 'medial') throw new Error('An outline needs a wider V-bit or a deeper cut. The full outline must fit in the selected V profile, or use Raster.');
    } else if (operation.vcarveMode === 'medial') {
      throw new Error('Medial V-carving needs separate, strictly convex outlines with up to 48 vertices. Choose Raster for irregular outlines or holes.');
    }
  }
  return rasterPlan(rings, operation, tool);
}
