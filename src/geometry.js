import ClipperLib from 'clipper-lib';

export const SCALE = 1000;
export const EPS = 0.00001;
export const CURVE_TOLERANCE = 0.03;
export const MAX_VERTICES = 1800;
export const pt = (x, y) => ({ x, y });
export const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
export const mix = (a, b, t) => pt(a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t);
export const cross = (a, b, c) => (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
export const round = (value, places = 3) => Number(value.toFixed(places));

export function bounds(points) {
  const box = { left: Infinity, bottom: Infinity, right: -Infinity, top: -Infinity };
  for (const { x, y } of points) {
    box.left = Math.min(box.left, x);
    box.right = Math.max(box.right, x);
    box.bottom = Math.min(box.bottom, y);
    box.top = Math.max(box.top, y);
  }
  return { ...box, width: box.right - box.left, height: box.top - box.bottom };
}

export function boxesOverlap(a, b, padding = 0) {
  return a.left <= b.right + padding && b.left <= a.right + padding &&
    a.bottom <= b.top + padding && b.bottom <= a.top + padding;
}

export function area(points) {
  return points.reduce((total, a, index) => {
    const b = points[(index + 1) % points.length];
    return total + a.x * b.y - b.x * a.y;
  }, 0) / 2;
}

export function arc(cx, cy, rx, ry, from = 0, sweep = Math.PI * 2, tolerance = CURVE_TOLERANCE) {
  const radius = Math.max(rx, ry);
  const segments = Math.max(2, Math.ceil(Math.abs(sweep) / (2 * Math.acos(Math.max(0, 1 - tolerance / radius)))));
  if (segments > MAX_VERTICES) throw new Error('Curve requires too many segments. Reduce drawing scale or simplify the curve.');
  return Array.from({ length: segments + 1 }, (_, i) => {
    const angle = from + sweep * i / segments;
    return pt(cx + rx * Math.cos(angle), cy + ry * Math.sin(angle));
  });
}

export function bulgeArc(a, b, bulge) {
  if (Math.abs(bulge) < 0.000001) return [a, b];
  const length = dist(a, b);
  if (length < 0.001) throw new Error('An arc has coincident endpoints.');
  const offset = length * (1 - bulge * bulge) / (4 * bulge);
  const center = pt((a.x + b.x) / 2 - (b.y - a.y) * offset / length,
    (a.y + b.y) / 2 + (b.x - a.x) * offset / length);
  const radius = dist(a, center);
  if (!Number.isFinite(radius)) throw new Error('An arc exceeds the supported radius.');
  return arc(center.x, center.y, radius, radius, Math.atan2(a.y - center.y, a.x - center.x), 4 * Math.atan(bulge));
}

export function rectangle(x, y, width, height, radius = 0) {
  const r = Math.min(radius, width / 2, height / 2);
  if (r <= 0) return [pt(x, y), pt(x + width, y), pt(x + width, y + height), pt(x, y + height)];
  const corners = [
    [x + width - r, y + r, -Math.PI / 2],
    [x + width - r, y + height - r, 0],
    [x + r, y + height - r, Math.PI / 2],
    [x + r, y + r, Math.PI],
  ];
  return cleanPoints(corners.flatMap(([cx, cy, angle]) => arc(cx, cy, r, r, angle, Math.PI / 2)), true);
}

export function cleanPoints(points, closed) {
  const result = [];
  for (const p of points) {
    if (!result.length || dist(result.at(-1), p) >= 1 / SCALE) result.push(p);
  }
  if (closed && result.length > 1 && dist(result[0], result.at(-1)) < 1 / SCALE) result.pop();
  return result;
}

export function edges(points, closed = true) {
  return points.slice(0, closed ? points.length : -1).map((p, i) => [p, points[(i + 1) % points.length]]);
}

function onSegment(a, b, p) {
  return Math.abs(cross(a, b, p)) <= EPS &&
    p.x >= Math.min(a.x, b.x) - EPS && p.x <= Math.max(a.x, b.x) + EPS &&
    p.y >= Math.min(a.y, b.y) - EPS && p.y <= Math.max(a.y, b.y) + EPS;
}

function intersects(a, b, c, d) {
  if (Math.max(a.x, b.x) < Math.min(c.x, d.x) - EPS || Math.max(c.x, d.x) < Math.min(a.x, b.x) - EPS ||
      Math.max(a.y, b.y) < Math.min(c.y, d.y) - EPS || Math.max(c.y, d.y) < Math.min(a.y, b.y) - EPS) return false;
  const abC = cross(a, b, c), abD = cross(a, b, d);
  const cdA = cross(c, d, a), cdB = cross(c, d, b);
  if (abC * abD < 0 && cdA * cdB < 0) return true;
  return onSegment(a, b, c) || onSegment(a, b, d) || onSegment(c, d, a) || onSegment(c, d, b);
}

function pointSegmentDistance(p, a, b) {
  const dx = b.x - a.x, dy = b.y - a.y;
  const squared = dx * dx + dy * dy;
  if (!squared) return dist(p, a);
  const ratio = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / squared));
  return Math.hypot(p.x - a.x - ratio * dx, p.y - a.y - ratio * dy);
}

export function flattenCubic(a, b, c, d, push, depth = 0) {
  if (pointSegmentDistance(b, a, d) <= CURVE_TOLERANCE && pointSegmentDistance(c, a, d) <= CURVE_TOLERANCE) {
    push(d);
    return;
  }
  if (depth >= 20) throw new Error('A cubic curve is too complex to flatten at the supported tolerance.');
  const ab = mix(a, b, 0.5), bc = mix(b, c, 0.5), cd = mix(c, d, 0.5);
  const abc = mix(ab, bc, 0.5), bcd = mix(bc, cd, 0.5), split = mix(abc, bcd, 0.5);
  flattenCubic(a, ab, abc, split, push, depth + 1);
  flattenCubic(split, bcd, cd, d, push, depth + 1);
}

export function segmentDistance(a, b, c, d) {
  if (intersects(a, b, c, d)) return 0;
  return Math.min(pointSegmentDistance(a, c, d), pointSegmentDistance(b, c, d),
    pointSegmentDistance(c, a, b), pointSegmentDistance(d, a, b));
}

export function scanlineSpans(segments, y) {
  const crossings = [];
  for (const [a, b] of segments) {
    if ((a.y > y) !== (b.y > y)) crossings.push(a.x + (y - a.y) * (b.x - a.x) / (b.y - a.y));
  }
  crossings.sort((a, b) => a - b);
  if (crossings.length % 2) throw new Error('The scan line could not be resolved into closed cutting regions.');
  return Array.from({ length: crossings.length / 2 }, (_, i) => [crossings[i * 2], crossings[i * 2 + 1]]);
}

export function assertSimple(points, label) {
  if (Math.abs(area(points)) < EPS) throw new Error(`${label} has no enclosed area.`);
  const segments = edges(points);
  for (let i = 0; i < segments.length; i++) {
    const [a, b] = segments[i];
    const previous = points[(i + points.length - 1) % points.length];
    if (onSegment(a, b, previous) || onSegment(previous, a, b)) {
      throw new Error(`${label} doubles back along an edge.`);
    }
    for (let j = i + 2; j < segments.length; j++) {
      if (i === 0 && j === segments.length - 1) continue;
      if (intersects(a, b, ...segments[j])) throw new Error(`${label} crosses or touches itself.`);
    }
  }
}

export function inside(point, polygon) {
  let result = false;
  for (const [a, b] of edges(polygon)) {
    if ((a.y > point.y) !== (b.y > point.y) &&
      point.x < (b.x - a.x) * (point.y - a.y) / (b.y - a.y) + a.x) result = !result;
  }
  return result;
}

export function nestedRings(paths) {
  const rings = paths.map(({ points, name }) => {
    assertSimple(points, name);
    return { name, points, segments: edges(points), box: bounds(points), area: Math.abs(area(points)), level: 0, parent: null };
  });
  for (let i = 0; i < rings.length; i++) {
    const a = rings[i];
    for (let j = i + 1; j < rings.length; j++) {
      const b = rings[j];
      if (!boxesOverlap(a.box, b.box, EPS)) continue;
      if (a.segments.some(([p, q]) => b.segments.some(([r, s]) => intersects(p, q, r, s)))) {
        throw new Error(`${a.name} and ${b.name} overlap or touch. Use separate operations or edit their outlines.`);
      }
      const recordContainer = (inner, outer) => {
        inner.level++;
        if (!inner.parent || outer.area < inner.parent.area) inner.parent = outer;
      };
      if (inside(a.points[0], b.points)) recordContainer(a, b);
      if (inside(b.points[0], a.points)) recordContainer(b, a);
    }
  }
  return rings.sort((a, b) => b.level - a.level);
}

export function offsetPolygons(rings, amount, { join = 'round' } = {}) {
  const paths = rings.map(({ points, hole = false }) => {
    const path = points.map(({ x, y }) => ({ X: Math.round(x * SCALE), Y: Math.round(y * SCALE) }));
    if (ClipperLib.Clipper.Orientation(path) === hole) path.reverse();
    return path;
  });
  const offset = new ClipperLib.ClipperOffset(2, CURVE_TOLERANCE * SCALE);
  const joinType = join === 'square' ? ClipperLib.JoinType.jtSquare : ClipperLib.JoinType.jtRound;
  offset.AddPaths(paths, joinType, ClipperLib.EndType.etClosedPolygon);
  const result = new ClipperLib.Paths();
  offset.Execute(result, Math.round(amount * SCALE));
  return result.map(path => path.map(({ X, Y }) => pt(X / SCALE, Y / SCALE)));
}

export function segmentHitsBox(a, b, box, padding) {
  const minX = box.x - padding, maxX = box.x + box.width + padding;
  const minY = box.y - padding, maxY = box.y + box.height + padding;
  const inBox = p => p.x >= minX && p.x <= maxX && p.y >= minY && p.y <= maxY;
  if (inBox(a) || inBox(b)) return true;
  const corners = [pt(minX, minY), pt(maxX, minY), pt(maxX, maxY), pt(minX, maxY)];
  return edges(corners).some(([c, d]) => intersects(a, b, c, d));
}

export function pathData(points, closed) {
  if (!points.length) return '';
  return points.map(({ x, y }, i) => `${i === 0 ? 'M' : 'L'}${round(x)},${round(-y)}`).join(' ') + (closed ? 'Z' : '');
}
