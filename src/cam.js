import { bounds, dist, edges, EPS, mix, nestedRings, offsetPolygons, pt, scanlineSpans, segmentHitsBox } from './geometry.js';
import { rotaryPostSupported } from './post.js';
import { angleAt, rotaryTravel, workStock } from './rotary/setup.js';
import { prepareRotaryRelief } from './rotary/relief.js';
import { planVCarve } from './vcarve.js';
import { variableRasterStrokes } from './raster.js';
import { operationVectorIds, usesRelief, validateProject } from './project.js';
import { prepareSurface } from './relief/surface.js';
import { reliefDepth, reliefRaster, reliefRegion, reliefStrokes } from './relief/toolpath.js';

const MAX_MOVES = 100000;
const MAX_REGION_VERTICES = 2400;
const MAX_VCARVE_VERTICES = 6000;
const MAX_PASSES = 250;
const MARGIN = 0.002;

function requireCondition(condition, message) {
  if (!condition) throw new Error(message);
}

function depths(depth, stepdown) {
  const count = Math.ceil(depth / stepdown - EPS);
  requireCondition(count > 0 && count <= MAX_PASSES, 'This operation exceeds 250 depth passes. Check depth and stepdown.');
  return Array.from({ length: count }, (_, i) => Math.min((i + 1) * stepdown, depth));
}

function profilePaths(shapes, side, radius) {
  if (side === 'on') return shapes;
  requireCondition(shapes.every(s => s.closed), 'Inside and outside profiles need closed outlines. Use On line to follow an open vector.');
  return nestedRings(shapes).flatMap(({ points, name, level }) => {
    const direction = (side === 'outside' ? 1 : -1) * (level % 2 === 0 ? 1 : -1);
    const result = offsetPolygons([{ points }], direction * radius);
    requireCondition(result.length, `The tool does not fit inside ${name}. Choose a smaller diameter.`);
    return result.map(p => ({ points: p, closed: true }));
  });
}

function pocketPaths(shapes, tool) {
  requireCondition(shapes.every(s => s.closed), 'A pocket needs closed outlines. Select a closed vector or draw a rectangle.');
  requireCondition(tool.stepover <= tool.diameter / 2, 'Pocket stepover must be at most half the tool diameter.');
  const rings = nestedRings(shapes);
  const radius = tool.diameter / 2;
  const paths = rings.filter(ring => ring.level % 2 === 0).flatMap(ring => {
    const holes = rings.filter(other => other.parent === ring).map(hole => ({ points: hole.points, hole: true }));
    const component = offsetPolygons([{ points: ring.points }, ...holes], -radius);
    requireCondition(component.length, `The tool does not fit in the pocket at ${ring.name}. Choose a smaller diameter.`);
    return component;
  });
  const b = bounds(paths.flat());
  const slices = Math.max(1, Math.ceil(b.height / tool.stepover));
  const segments = paths.flatMap(points => edges(points));
  requireCondition(slices * segments.length <= 2500000, 'The pocket needs too many raster calculations. Split the job or increase stepover.');
  const result = [];
  for (let index = 0; index < slices; index++) {
    const y = b.bottom + (index + 0.5) * b.height / slices;
    for (const [left, right] of scanlineSpans(segments, y)) {
      if (right - left < MARGIN) continue;
      const points = [pt(left, y), pt(right, y)];
      if (index % 2) points.reverse();
      result.push({ points, closed: false });
    }
  }
  return [...result, ...paths.map(points => ({ points, closed: true }))];
}

function withTabs(points, width) {
  const segments = edges(points);
  const perimeter = segments.reduce((sum, [a, b]) => sum + dist(a, b), 0);
  requireCondition(perimeter / 4 > width * 1.25, 'The profile is too short for four tabs at this width.');
  const boundaries = Array.from({ length: 4 }, (_, i) => {
    const center = (i + 0.5) * perimeter / 4;
    return [center - width / 2, center + width / 2];
  }).flat();
  let walked = 0, index = 0;
  const result = [];
  for (const [a, b] of segments) {
    const length = dist(a, b);
    if (length < EPS) continue;
    while (index < boundaries.length && boundaries[index] <= walked + length + EPS) {
      const position = mix(a, b, Math.max(0, Math.min(1, (boundaries[index] - walked) / length)));
      result.push({ position, tab: index % 2 === 0 });
      index++;
    }
    result.push({ position: b });
    walked += length;
  }
  return result;
}

function profileRamp(path, rampLength, tabSegments) {
  const segments = tabSegments ?? edges(path.points, path.closed).map(([, position]) => ({ position }));
  const steps = [];
  let from = path.points[0];
  let distance = 0;
  for (const { position, tab } of segments) {
    const length = dist(from, position);
    if (length > EPS) {
      if (distance + length >= rampLength - EPS) {
        const ratio = Math.min(1, (rampLength - distance) / length);
        return [...steps, { position: mix(from, position, ratio), fraction: 1 }];
      }
      distance += length;
      steps.push({ position, fraction: distance / rampLength });
      from = position;
    }
    if (tab === true) break;
  }
  throw new Error(tabSegments ? 'Shorten the profile ramp so it ends before the first tab.' :
    'Shorten the profile ramp so it fits along the cut path.');
}

function operationPlan(project, operation) {
  const { machine, clamps, rotary } = project;
  const stock = workStock(project);
  const { kind, depth, startDepth, side, tabs, tabWidth, tabHeight, rampLength } = operation;
  const tools = new Map(project.tools.map(t => [t.id, t]));
  const shapes = new Map(project.shapes.map(s => [s.id, s]));
  const tool = tools.get(operation.toolId);
  const outlined = new Set(project.shapes.map(vector => vector.textId));
  requireCondition(!operation.textIds || operation.textIds.every(id => outlined.has(id)),
    'Generate outlines for all linked text blocks in Design → Text before exporting this toolpath.');
  const targets = operationVectorIds(project, operation).map(target => shapes.get(target));
  const radius = tool.diameter / 2;
  const relief = usesRelief(kind);
  const requiredTool = { vcarve: 'vbit', drill: 'drill', profile: 'flat', pocket: 'flat', rough3d: 'flat', finish3d: 'ball' }[kind];
  requireCondition(requiredTool ? tool.kind === requiredTool : tool.kind !== 'drill', 'Select the tool type required for this operation.');
  requireCondition(relief ? project.relief : targets.length, relief ? 'Import an STL relief in Design before planning this operation.' : 'Select at least one vector for this operation.');
  const maxDepth = relief ? reliefDepth(project.relief, operation) : startDepth + depth;
  if (rotary) {
    requireCondition(kind === 'engrave' || relief, 'Rotary jobs support centerline engraving and 3D relief toolpaths. Disable the other operations before export.');
    requireCondition(maxDepth < rotary.diameter / 2, 'The rotary cut reaches the center of the blank. Reduce the cut depth.');
    requireCondition(relief || targets.every(target => target.points.every(point =>
      point.y >= -EPS && Math.abs(angleAt(point.y, rotary)) <= rotary.maxAngle + EPS)),
      'A vector exceeds configured A-axis travel. Keep vectors between the seam and the angular travel limit.');
  }
  requireCondition(maxDepth <= stock.thickness + EPS && maxDepth <= machine.depth + EPS, 'The requested depth exceeds the stock thickness or available machine Z travel.');
  requireCondition(tool.feed !== null && tool.plunge !== null, 'Set cut and plunge feeds for the selected cutter before exporting.');
  requireCondition(Math.max(tool.feed, tool.plunge) <= machine.maxFeed, 'The tool feed or plunge exceeds the configured machine limit.');
  requireCondition(tool.rpm <= machine.maxRPM, 'The tool RPM exceeds the configured spindle limit.');
  const engravingVBit = kind === 'engrave' && tool.kind === 'vbit';
  const cutterRadius = engravingVBit ? depth * Math.tan(tool.angle * Math.PI / 360) : radius;
  requireCondition(cutterRadius <= radius + EPS, 'The engraving depth exceeds the cutting width of this V-bit.');
  if (relief) {
    requireCondition(maxDepth > 0, 'The roughing allowance covers the entire relief depth. Reduce the allowance.');
  }
  if (kind === 'vcarve' || kind === 'pocket' || (kind === 'profile' && side !== 'on') || (relief && operation.boundary === 'vectors')) {
    const limit = kind === 'vcarve' ? MAX_VCARVE_VERTICES : MAX_REGION_VERTICES;
    requireCondition(targets.reduce((n, item) => n + item.points.length, 0) <= limit,
      'The operation has too many outline vertices. Split it into smaller operations.');
  }
  if (tabs && kind === 'profile') {
    requireCondition(targets.every(s => s.closed), 'Tabs require closed profiles.');
    requireCondition(tabHeight < stock.thickness - startDepth - EPS, 'Tabs must sit below the starting cut plane.');
  }

  const moves = [];
  let current = null, cutDistance = 0, seconds = 0, vcarveStrategy, region, rasterSpacing;
  const at = (position, z, type, feed) => {
    const move = { ...position, z, type, ...(feed ? { feed } : {}) };
    requireCondition(moves.length < MAX_MOVES, 'This operation exceeds the move budget. Split it into smaller jobs.');
    if (current?.x === move.x && current.y === move.y && current.z === z) return;
    if (type === 'cut') {
      const from = current ?? move;
      for (const end of [from, move]) {
        const insideWidth = end.x - cutterRadius >= MARGIN && end.x + cutterRadius <= stock.width - MARGIN;
        const insideLength = rotary || (end.y - cutterRadius >= MARGIN && end.y + cutterRadius <= stock.height - MARGIN);
        requireCondition(insideWidth && insideLength,
          'The cutter would leave the stock or configured work envelope. Move the vectors inward or use a smaller tool.');
      }
      for (const clamp of clamps) {
        requireCondition(!segmentHitsBox(from, move, clamp, radius + MARGIN), `The cutter would intersect ${clamp.name}. Move the keep-out or edit the toolpath.`);
      }
      const length = Math.hypot(move.x - from.x, move.y - from.y, z - from.z);
      const linearMinutes = length / feed;
      const angularMinutes = rotary ? Math.abs(angleAt(move.y - from.y, rotary)) / rotary.maxAngularFeed : 0;
      const minutes = Math.max(linearMinutes, angularMinutes);
      if (minutes > linearMinutes && length) move.feed = length / minutes;
      cutDistance += length;
      seconds += minutes * 60;
    }
    moves.push(move);
    current = move;
  };
  const plunge = (start, z) => {
    if (current) at(current, stock.clearance, 'lift');
    at(start, stock.clearance, 'rapid');
    at(start, z, 'cut', tool.plunge);
  };
  const cutSlope = (point, z) => {
    const dz = Math.abs(z - current.z);
    const feed = dz ? Math.min(tool.feed, tool.plunge * Math.hypot(dist(current, point), dz) / dz) : tool.feed;
    at(point, z, 'cut', feed);
  };
  const tabZ = -(stock.thickness - tabHeight);
  const tabPaths = new Map();
  const rampPaths = new Map();
  const trace = (path, z, entryZ) => {
    const start = path.points[0];
    const ramp = rampPaths.get(path);
    if (ramp) {
      plunge(start, entryZ);
      for (const { position, fraction } of ramp) cutSlope(position, z + (entryZ - z) * (1 - fraction));
      // Return over the same segments at depth before tracing the full profile.
      for (let i = ramp.length - 2; i >= 0; i--) at(ramp[i].position, z, 'cut', tool.feed);
      at(start, z, 'cut', tool.feed);
    } else plunge(start, z);
    if (tabs && kind === 'profile' && z < tabZ) {
      const segments = tabPaths.get(path);
      let currentZ = z;
      for (const segment of segments) {
        at(segment.position, currentZ, 'cut', tool.feed);
        if (segment.tab !== undefined) {
          currentZ = segment.tab ? tabZ : z;
          at(segment.position, currentZ, 'cut', tool.plunge);
        }
      }
      return;
    }
    path.points.slice(1).forEach(p => at(p, z, 'cut', tool.feed));
    if (path.closed) at(start, z, 'cut', tool.feed);
  };

  const traceSurface = ([start, ...points]) => {
    plunge(start, start.z);
    for (const point of points) cutSlope(point, point.z);
  };

  const passes = kind === 'vcarve' ? [] : depths(relief ? maxDepth : depth, tool.stepdown);
  if (relief) {
    const surface = rotary ? prepareRotaryRelief(project.relief, rotary, radius) : prepareSurface(project.relief);
    const travel = rotary ? rotaryTravel(rotary) : stock.height;
    const across = (radius + MARGIN) / (surface.yScale ?? 1);
    if (rotary) requireCondition(surface.bounds.bottom >= 0 && surface.bounds.top <= travel,
      'The relief exceeds configured A-axis travel. Move or scale it to fit within the usable wrap.');
    region = reliefRegion(surface.bounds, operation, { ...stock, height: travel }, tool, targets, surface.yScale);
    requireCondition(region.left - radius >= MARGIN && region.right + radius <= stock.width - MARGIN &&
      region.bottom >= across && region.top <= travel - across,
      rotary ? 'The relief and cutter must fit between the fixtures and leave clearance from the seam and A-axis travel limit.' :
        'The relief boundary, margin and cutter do not fit the stock. Reposition or scale the model, or reduce the margin.');
    const raster = reliefRaster(region, operation, tool);
    rasterSpacing = raster.spacing;
    for (const stroke of reliefStrokes(surface, region, operation, tool, passes, MAX_MOVES, raster)) traceSurface(stroke);
    requireCondition(moves.length, 'There is no reachable material in this relief operation. Check the tool diameter, allowance and boundary margin.');
  } else if (kind === 'vcarve') {
    requireCondition(targets.every(s => s.closed), 'V-carving needs closed outlines.');
    const strategy = planVCarve(targets, operation, tool);
    vcarveStrategy = strategy.kind;
    const cutPasses = depths(strategy.depth, tool.stepdown);
    for (const pass of cutPasses) {
      if (strategy.kind === 'raster') {
        for (const { points, heights } of strategy.rows) {
          for (const stroke of variableRasterStrokes(points, heights, strategy.top - pass, strategy.top)) traceSurface(stroke);
        }
      } else {
        for (const [a, b] of strategy.branches) {
          const za = Math.min(a.depth, pass);
          const points = [{ ...a, z: -(startDepth + za) }];
          if (za < pass && pass < b.depth) {
            const mid = mix(a, b, (pass - a.depth) / (b.depth - a.depth));
            points.push({ ...mid, z: -(startDepth + pass) });
          }
          points.push({ ...b, z: -(startDepth + Math.min(b.depth, pass)) });
          traceSurface(points);
        }
      }
    }
  } else if (kind === 'drill') {
    for (const s of targets) {
      const b = bounds(s.points);
      const center = pt((b.left + b.right) / 2, (b.bottom + b.top) / 2);
      for (const pass of passes) plunge(center, -(startDepth + pass));
    }
  } else {
    const paths = kind === 'profile' ? profilePaths(targets, side, radius) : kind === 'pocket' ? pocketPaths(targets, tool) : targets;
    if (tabs && kind === 'profile') {
      for (const path of paths) tabPaths.set(path, withTabs(path.points, tabWidth));
    }
    if (rampLength) {
      requireCondition(rampLength >= 0.1, 'Enter a profile ramp length of at least 0.1 mm, or enter 0 for a plunge.');
      for (const path of paths) rampPaths.set(path, profileRamp(path, rampLength, -maxDepth < tabZ ? tabPaths.get(path) : undefined));
    }
    for (const [index, pass] of passes.entries()) {
      const entryZ = -(startDepth + (passes[index - 1] ?? 0));
      for (const path of paths) trace(path, -(startDepth + pass), entryZ);
    }
  }
  at(current, stock.clearance, 'lift');
  return { operation, tool, moves, cutDistance, seconds, ...(vcarveStrategy ? { vcarveStrategy } : {}),
    ...(region ? { region, rasterSpacing } : {}) };
}

export function planJob(source) {
  const project = validateProject(source);
  const { machine, clamps, rotary } = project;
  const stock = workStock(project);
  const blockers = [];
  const notes = [];
  const operations = [];
  if (stock.width > machine.width || (!rotary && stock.height > machine.height)) blockers.push(rotary ? 'Stock exceeds the configured axial work envelope.' : 'Stock exceeds the configured XY work envelope.');
  if (rotary && !rotaryPostSupported(machine.post)) blockers.push('Choose the LinuxCNC or Mach3 Mill post for A-axis rotary machining.');
  if (rotary && clamps.length) blockers.push('Remove planar keep-outs from this rotary job and set the usable axial stock length between the fixtures.');
  if (rotary) notes.push('Rotary output uses a non-wrapping A axis about X. Set G54 Y0 on the cylinder centerline, Z0 at the crown, and A0 at the seam.');
  if (stock.clearance > machine.clearance) blockers.push('Clearance height is above the configured positive Z travel.');
  if (clamps.some(c => c.x + c.width > stock.width || c.y + c.height > stock.height)) blockers.push('A keep-out extends beyond the stock footprint.');
  if (clamps.some(c => c.z + MARGIN >= stock.clearance)) blockers.push('Increase clearance Z above the tallest keep-out or adjust workholding.');
  if (project.operations.some(o => o.enabled && o.startDepth > 0)) notes.push('Starts below stock top assume material above that plane has already been cleared.');
  if (project.operations.some(o => o.enabled && usesRelief(o.kind))) notes.push('Relief toolpaths operate on the upper surface. Verify cutter and holder reach around steep walls.');
  if (!project.operations.some(o => o.enabled)) blockers.push('Add or enable a toolpath to export this job.');

  if (blockers.length) return { project, operations, blockers, notes, moves: 0, cutDistance: 0, seconds: 0 };
  let moves = 0, cutDistance = 0, seconds = 0;
  for (const operation of project.operations.filter(o => o.enabled)) {
    try {
      const result = operationPlan(project, operation);
      requireCondition(moves + result.moves.length <= MAX_MOVES, 'The total job exceeds the move budget. Split it into smaller jobs.');
      moves += result.moves.length;
      cutDistance += result.cutDistance;
      seconds += result.seconds;
      operations.push(result);
    } catch (error) {
      blockers.push(`${operation.name}: ${error.message}`);
    }
  }
  if (operations.some(item => item.vcarveStrategy === 'raster')) notes.push('Raster V-carving approximates the carved surface. Review fine details and flat-bottom areas in 3D stock preview.');
  return { project, operations, blockers, notes, moves, cutDistance, seconds };
}
