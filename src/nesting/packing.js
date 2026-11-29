import Clipper from 'clipper-lib';
import earcut, { deviation } from 'earcut';
import { area, bounds, edges, inside, offsetPolygons, pt, rectangle, SCALE, segmentDistance } from '../geometry.js';

const { ClipType, PolyType, PolyFillType } = Clipper;
const MAX_PAIRS = 2500000;
const MAX_OBSTACLE_EDGES = 24000;

const integer = points => points.map(({ x, y }) => ({ X: Math.round(x * SCALE), Y: Math.round(y * SCALE) }));
const translate = (path, x, y) => path.map(p => ({ X: p.X + x, Y: p.Y + y }));

function clip(type, subject, clipping = []) {
  const engine = new Clipper.Clipper();
  engine.StrictlySimple = true;
  engine.AddPaths(subject, PolyType.ptSubject, true);
  engine.AddPaths(clipping, PolyType.ptClip, true);
  const result = [];
  engine.Execute(type, result, PolyFillType.pftNonZero, PolyFillType.pftNonZero);
  return result;
}

const union = paths => paths.length ? clip(ClipType.ctUnion, paths) : [];

function orientation(a, b, c) {
  return (b.X - a.X) * (c.Y - a.Y) - (b.Y - a.Y) * (c.X - a.X);
}

function convexHull(points) {
  points.sort((a, b) => a.X - b.X || a.Y - b.Y);
  const chain = ordered => {
    const result = [];
    for (const point of ordered) {
      while (result.length >= 2 && orientation(result.at(-2), result.at(-1), point) <= 0) result.pop();
      result.push(point);
    }
    return result.slice(0, -1);
  };
  return [...chain(points), ...chain(points.toReversed())];
}

function convexPieces(paths) {
  const outer = paths.filter(path => Clipper.Clipper.Orientation(path));
  const holes = paths.filter(path => !Clipper.Clipper.Orientation(path));
  const containers = new Map(outer.map(path => [path, []]));
  for (const hole of holes) {
    const candidates = outer.filter(path => Clipper.Clipper.PointInPolygon(hole[0], path) === 1);
    candidates.sort((a, b) => Clipper.Clipper.Area(a) - Clipper.Clipper.Area(b));
    if (!candidates.length) throw new Error('A protected hole could not be matched to its nesting outline.');
    containers.get(candidates[0]).push(hole);
  }
  return outer.flatMap(path => {
    const nested = containers.get(path);
    if (!nested.length && path.every((a, i) => orientation(a, path[(i + 1) % path.length], path[(i + 2) % path.length]) >= 0)) return [path];
    const vertices = [...path, ...nested.flat()];
    const coordinates = vertices.flatMap(p => [p.X, p.Y]);
    const starts = [];
    let at = path.length;
    for (const hole of nested) { starts.push(at); at += hole.length; }
    const triangles = earcut(coordinates, starts);
    if (!triangles.length || deviation(coordinates, starts, 2, triangles) > 1e-8) throw new Error('A nesting outline could not be triangulated. Simplify or split the part.');
    const result = [];
    for (let i = 0; i < triangles.length; i += 3) {
      const tri = triangles.slice(i, i + 3).map(index => vertices[index]);
      if (orientation(...tri) < 0) tri.reverse();
      result.push(tri);
    }
    return result;
  });
}

function buffered(rings, padding) {
  const paths = offsetPolygons(rings, padding, { join: 'square' }).map(integer);
  if (!paths.length) throw new Error('Nesting cannot process a part at this scale.');
  return { paths, pieces: convexPieces(paths) };
}

export function containsPath(outer, vector) {
  const boundary = edges(outer);
  const insideCount = vector.points.filter(point => inside(point, outer)).length;
  const crosses = edges(vector.points, vector.closed).some(([a, b]) =>
    boundary.some(([c, d]) => segmentDistance(a, b, c, d) < 0.001));
  if (crosses || (insideCount > 0 && insideCount < vector.points.length)) return 'crosses';
  return insideCount ? 'inside' : 'outside';
}

export function prepareVariants(part, angles, padding) {
  return angles.map(angle => {
    const radians = angle * Math.PI / 180;
    const c = Math.cos(radians), s = Math.sin(radians);
    const rotate = ({ x, y }) => pt(x * c - y * s, x * s + y * c);
    const ref = bounds(part.outline.map(rotate));
    const transform = p => {
      const r = rotate(p);
      return pt(r.x - ref.left, r.y - ref.bottom);
    };
    const rings = part.rings.map(ring => ({ hole: ring.hole, points: ring.points.map(transform) }));
    return { ...buffered(rings, padding), angle, transform, width: ref.width, height: ref.height };
  });
}

function exclusion(fixed, moving, budget) {
  const paths = [];
  for (const a of fixed.pieces) {
    for (const b of moving.pieces) {
      budget.remaining -= a.length * b.length;
      if (budget.remaining < 0) throw new Error('Nesting reached the contact geometry budget. Try fewer rotations or simpler outlines.');
      const hull = convexHull(a.flatMap(p => b.map(q => ({ X: p.X - q.X, Y: p.Y - q.Y }))));
      if (hull.length >= 3) paths.push(hull);
    }
  }
  return union(paths);
}

function feasiblePositions(allowed, keepOuts) {
  const { x0, y0, x1, y1 } = allowed;
  // A one-grid-unit halo preserves the candidate vertices when only an
  // exact-width or exact-height placement fits.
  const domain = [{ X: x0 - 1, Y: y0 - 1 }, { X: x1 + 1, Y: y0 - 1 },
    { X: x1 + 1, Y: y1 + 1 }, { X: x0 - 1, Y: y1 + 1 }];
  const free = keepOuts.length ? clip(ClipType.ctDifference, [domain], keepOuts) : [domain];
  const positions = new Map();
  for (const point of free.flat()) {
    const x = Math.min(x1, Math.max(x0, point.X)), y = Math.min(y1, Math.max(y0, point.Y));
    positions.set(`${x},${y}`, { x, y });
  }
  return [...positions.values()].sort((a, b) => a.y - b.y || a.x - b.x);
}

function intersectsAt(variant, candidate, placed, budget) {
  const paths = variant.paths.map(path => translate(path, candidate.x, candidate.y));
  for (const object of placed) {
    const cost = variant.paths.reduce((n, path) => n + path.length, 0) + object.paths.reduce((n, path) => n + path.length, 0);
    budget.remaining -= cost;
    if (budget.remaining < 0) throw new Error('Nesting reached the placement verification budget.');
    if (clip(ClipType.ctIntersection, paths, object.paths).some(path => Math.abs(Clipper.Clipper.Area(path)) > 0)) return null;
  }
  return paths;
}

export function packParts(parts, obstaclePolygons, stock, { angles, border, copies, gap }) {
  const padding = gap / 2 + 0.003;
  const partVariants = parts.map(part => ({ part, variants: prepareVariants(part, angles, padding) }));
  const placed = obstaclePolygons.map(points => {
    const variant = buffered([{ points }], padding);
    return { variant, paths: variant.paths, x: 0, y: 0 };
  });
  const pending = partVariants.flatMap(entry => Array.from({ length: copies }, (_, copy) => ({ ...entry, copy })));
  const memo = new WeakMap();
  const budget = { remaining: MAX_PAIRS };
  const accepted = [], missing = [];
  const x0 = Math.ceil(border * SCALE - 1e-7), y0 = x0;
  for (const item of pending) {
    let best = null;
    for (const variant of item.variants) {
      const x1 = Math.floor((stock.width - border - variant.width) * SCALE + 1e-7);
      const y1 = Math.floor((stock.height - border - variant.height) * SCALE + 1e-7);
      if (x1 < x0 || y1 < y0) continue;
      if (!memo.has(variant)) memo.set(variant, new WeakMap());
      const cached = memo.get(variant);
      const keepOuts = [];
      let edgeCount = 0;
      for (const fixed of placed) {
        if (!cached.has(fixed.variant)) cached.set(fixed.variant, exclusion(fixed.variant, variant, budget));
        for (const path of cached.get(fixed.variant)) {
          edgeCount += path.length;
          if (edgeCount > MAX_OBSTACLE_EDGES) throw new Error('The nesting region has too many boundary segments. Split the layout into smaller jobs.');
          keepOuts.push(translate(path, fixed.x, fixed.y));
        }
      }
      for (const candidate of feasiblePositions({ x0, y0, x1, y1 }, keepOuts)) {
        if (best && (candidate.y > best.y || (candidate.y === best.y && candidate.x > best.x))) break;
        const paths = intersectsAt(variant, candidate, placed, budget);
        if (paths) {
          if (!best || candidate.y < best.y || candidate.x < best.x || variant.height < best.variant.height) {
            best = { ...candidate, paths, variant, part: item.part, copy: item.copy };
          }
          break;
        }
      }
    }
    if (best) { placed.push(best); accepted.push(best); }
    else missing.push(item.part.name);
  }
  return { accepted, missing };
}

export function drawingObstacle(vector) {
  const box = bounds(vector.points);
  if (vector.closed && Math.abs(area(vector.points)) > 1e-5) {
    // Fixed work is excluded conservatively by its box, independent of whether
    // its closed vectors are cuts, construction geometry, or hidden shapes.
    return rectangle(box.left, box.bottom, Math.max(box.width, 0.01), Math.max(box.height, 0.01));
  }
  return rectangle(box.left - 0.003, box.bottom - 0.003, Math.max(box.width, 0.01) + 0.006, Math.max(box.height, 0.01) + 0.006);
}
