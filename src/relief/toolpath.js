import { bounds, edges, EPS, nestedRings, offsetPolygons, pt, scanlineSpans } from '../geometry.js';
import { variableRasterStrokes } from '../raster.js';
import { SURFACE_MARGIN } from './surface.js';

const MAX_GRID_INTERVALS = 65000;
const MAX_INDEX_VISITS = 6800000;

export function reliefDepth(model, operation) {
  return model.topDepth + model.depth - (operation.kind === 'rough3d' ? operation.allowance : 0) - SURFACE_MARGIN;
}

export function reliefRegion(model, operation, stock, tool, targets, yScale = 1) {
  if (operation.boundary === 'vectors') {
    if (!targets.length || targets.some(item => !item.closed)) throw new Error('Assign closed vectors to use a vector boundary.');
    const projected = yScale === 1 ? targets : targets.map(item => ({ ...item, points: item.points.map(p => pt(p.x, p.y * yScale)) }));
    const rings = nestedRings(projected);
    const inset = tool.diameter / 2 + operation.boundaryAllowance + 0.004;
    const polygons = rings.filter(ring => ring.level % 2 === 0).flatMap(ring => {
      const holes = rings.filter(other => other.parent === ring).map(hole => ({ points: hole.points, hole: true }));
      // Square joins stay outside the cutter-radius circle at protected corners.
      const result = offsetPolygons([{ points: ring.points }, ...holes], -inset, { join: 'square' });
      if (!result.length) throw new Error(`The tool and wall allowance do not fit inside ${ring.name}.`);
      return yScale === 1 ? result : result.map(points => points.map(p => pt(p.x, p.y / yScale)));
    });
    return { ...bounds(polygons.flat()), polygons };
  }
  if (operation.boundary === 'stock') {
    const inset = tool.diameter / 2 + 0.004;
    const across = inset / yScale;
    if (stock.width <= 2 * inset || stock.height <= 2 * across) throw new Error('The tool does not fit within the stock.');
    return { ...bounds([pt(inset, across), pt(stock.width - inset, stock.height - across)]), polygons: null };
  }
  const m = operation.margin;
  return { ...bounds([pt(model.left - m, model.bottom - m), pt(model.right + m, model.top + m)]), polygons: null };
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

export function reliefRaster(region, operation, tool) {
  const acrossSpan = operation.rasterAxis === 'x' ? region.height : region.width;
  const radius = tool.diameter / 2;
  const target = operation.scallopHeight;
  // Midpoint of two parallel ball-nose passes on a flat surface.
  const targetStep = target > 0 && target < radius ? 2 * Math.sqrt(target * (2 * radius - target)) : tool.stepover;
  const stepover = Math.min(targetStep, tool.stepover);
  if (stepover > radius) throw new Error('Relief stepover must be at most half the tool diameter.');
  const intervals = Math.max(1, Math.ceil(acrossSpan / stepover));
  return { acrossSpan, spacing: acrossSpan / intervals, rows: intervals + (region.polygons ? 0 : 1) };
}

export function* reliefStrokes(surface, region, operation, tool, passes, moveLimit, rasterSetup) {
  const alongX = operation.rasterAxis === 'x';
  const { acrossSpan, rows } = rasterSetup;
  const closedBoundary = region.polygons?.flatMap(points => edges(alongX ? points : points.map(p => pt(p.y, p.x))));
  const roughing = operation.kind === 'rough3d';
  const spacingControl = operation.scallopHeight ? 'stepover or the scallop target' : 'stepover';
  const sampleError = `The relief needs too many cutter samples. Increase sampling distance, ${spacingControl}, or use a smaller machining boundary.`;
  if (rows > MAX_GRID_INTERVALS || rows * (closedBoundary?.length ?? 1) > MAX_INDEX_VISITS) throw new Error(sampleError);

  let visits = 0;
  const check = count => {
    visits += count;
    if (visits > MAX_INDEX_VISITS) throw new Error('The relief exceeds the surface comparison budget. Simplify overlapping triangles or use a coarser sampling distance.');
  };
  const raster = [];
  let samples = 0;
  for (let index = 0; index < rows; index++) {
    const rowFraction = closedBoundary ? (index + 0.5) / rows : index / (rows - 1);
    const across = (alongX ? region.bottom : region.left) + acrossSpan * rowFraction;
    const spans = closedBoundary ? scanlineSpans(closedBoundary, across) :
      [alongX ? [region.left, region.right] : [region.bottom, region.top]];
    for (const [min, max] of spans) {
      if (max - min < 0.002) continue;
      const intervals = Math.ceil((max - min) / operation.resolution);
      samples += intervals;
      if (samples > MAX_GRID_INTERVALS || samples * passes.length > moveLimit * (roughing ? 6 : 4)) throw new Error(sampleError);
      const points = Array.from({ length: intervals + 1 }, (_, j) => {
        const along = min + (max - min) * (index % 2 ? (intervals - j) : j) / intervals;
        return alongX ? pt(along, across) : pt(across, along);
      });
      const heights = points.slice(1).map((p, i) => surface.sweptHeight(points[i], p, tool.diameter / 2, !roughing, check));
      raster.push({ points, heights });
    }
  }

  for (const depth of passes) {
    for (const { points, heights } of raster) {
      if (roughing) yield* roughRow(points, heights, -depth, operation.allowance);
      else yield* variableRasterStrokes(points, heights, -depth);
    }
  }
}
