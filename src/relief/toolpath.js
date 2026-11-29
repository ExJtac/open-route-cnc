import { EPS } from '../geometry.js';
import { SURFACE_MARGIN } from './surface.js';

const MAX_GRID_INTERVALS = 65000;
const MAX_INDEX_VISITS = 6800000;

export function reliefDepth(model, operation) {
  return model.topDepth + model.depth - (operation.kind === 'rough3d' ? operation.allowance : 0) - SURFACE_MARGIN;
}

export function reliefRegion(bounds, operation) {
  const m = operation.margin;
  return {
    left: bounds.left - m, right: bounds.right + m,
    bottom: bounds.bottom - m, top: bounds.top + m,
    width: bounds.width + 2 * m, height: bounds.height + 2 * m,
  };
}

function* roughRow(points, safeHeights, z, allowance) {
  let start = -1;
  for (let i = 0; i <= safeHeights.length; i++) {
    const pass = i < safeHeights.length && z + EPS >= safeHeights[i] + allowance;
    if (pass && start < 0) start = i;
    else if (!pass && start >= 0) {
      yield [{ ...points[start], z }, { ...points[i], z }];
      start = -1;
    }
  }
}

function* finishRow(points, safeHeights, z) {
  let stroke = [];
  for (let i = 0; i < points.length; i++) {
    const a = safeHeights[i - 1] ?? z, b = safeHeights[i] ?? z;
    const next = { ...points[i], z: Math.max(z, a, b) };
    if (stroke.length >= 2 && stroke.at(-2).z === next.z && stroke.at(-1).z === next.z) stroke[stroke.length - 1] = next;
    else stroke.push(next);
    if (i === points.length - 1 || (next.z >= -EPS && Math.max(z, b, safeHeights[i + 1] ?? z) >= -EPS)) {
      if (stroke.length > 1 && stroke.some(point => point.z < -EPS)) yield stroke;
      stroke = [next];
    }
  }
}

export function* reliefStrokes(surface, operation, tool, passes, moveLimit) {
  const region = reliefRegion(surface.bounds, operation);
  const alongX = operation.rasterAxis === 'x';
  const alongSpan = alongX ? region.width : region.height;
  const acrossSpan = alongX ? region.height : region.width;
  const intervals = Math.ceil(alongSpan / operation.resolution);
  const rows = Math.ceil(acrossSpan / tool.stepover) + 1;
  const roughing = operation.kind === 'rough3d';
  if (intervals * rows > MAX_GRID_INTERVALS || intervals * rows * passes.length > moveLimit * (roughing ? 6 : 4)) {
    throw new Error('The relief needs too many cutter samples. Increase sampling distance or stepover, or use a smaller model.');
  }

  let visits = 0;
  const check = count => {
    visits += count;
    if (visits > MAX_INDEX_VISITS) throw new Error('The relief exceeds the surface comparison budget. Simplify overlapping triangles or use a coarser sampling distance.');
  };
  const raster = Array.from({ length: rows }, (_, index) => {
    const across = (alongX ? region.bottom : region.left) + acrossSpan * index / (rows - 1);
    const points = Array.from({ length: intervals + 1 }, (_, j) => {
      const travel = alongSpan * (index % 2 ? (intervals - j) : j) / intervals;
      return alongX ? { x: region.left + travel, y: across } : { x: across, y: region.bottom + travel };
    });
    const heights = points.slice(1).map((p, i) => surface.sweptHeight(points[i], p, tool.diameter / 2, !roughing, check));
    return { points, heights };
  });

  for (const depth of passes) {
    for (const { points, heights } of raster) {
      if (roughing) yield* roughRow(points, heights, -depth, operation.allowance);
      else yield* finishRow(points, heights, -depth);
    }
  }
}
