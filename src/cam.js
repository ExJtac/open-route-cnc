import { area, bounds, cross, dist, edges, EPS, mix, nestedRings, offsetPolygons, pt, segmentHitsBox } from './geometry.js';
import { MACHINE_TYPES, validateProject } from './project.js';

const MAX_MOVES = 100000;
const MAX_REGION_VERTICES = 2400;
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
    const hits = segments.flatMap(([a, b]) => (a.y > y) === (b.y > y) ? [] : [a.x + (y - a.y) * (b.x - a.x) / (b.y - a.y)]);
    hits.sort((a, b) => a - b);
    requireCondition(hits.length % 2 === 0, 'The pocket could not be resolved into closed cutting regions.');
    for (let j = 0; j < hits.length; j += 2) {
      if (hits[j + 1] - hits[j] < MARGIN) continue;
      const points = [pt(hits[j], y), pt(hits[j + 1], y)];
      if (index % 2) points.reverse();
      result.push({ points, closed: false });
    }
  }
  return [...result, ...paths.map(points => ({ points, closed: true }))];
}

function vcarveBranches(points, maximum, tool, label) {
  requireCondition(points.length <= 48, `${label} has too many vertices for V-carving. Use a convex polygon with up to 48 vertices.`);
  nestedRings([{ points, name: label }]);
  if (area(points) < 0) points = points.toReversed();
  requireCondition(points.every((p, i) => cross(p, points[(i + 1) % points.length], points[(i + 2) % points.length]) > EPS),
    `${label} must be strictly convex for this V-carve strategy. Use Engrave for arbitrary outlines.`);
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
      if (!Number.isFinite(low) || !Number.isFinite(high) || high - low < MARGIN) continue;
      const branch = [low, high].map(t => {
        const p = pt(anchor.x + t * unit.x, anchor.y + t * unit.y);
        const radius = Math.max(0, distance(a, p));
        requireCondition(radius <= tool.diameter / 2 + EPS && radius * toDepth <= maximum + EPS,
          `${label} needs a wider V-bit or a deeper cut. This strategy requires the full outline to fit in one V profile.`);
        return { ...p, depth: radius * toDepth };
      });
      result.push(branch.sort((p, q) => p.depth - q.depth));
    }
  }
  requireCondition(result.length, `${label} is too small to V-carve at the supported precision.`);
  return result;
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

function operationPlan(project, operation) {
  const { stock, machine, clamps } = project;
  const { kind, depth, startDepth, side, tabs, tabWidth, tabHeight } = operation;
  const tools = new Map(project.tools.map(t => [t.id, t]));
  const shapes = new Map(project.shapes.map(s => [s.id, s]));
  const tool = tools.get(operation.toolId);
  const targets = operation.shapeIds.map(target => shapes.get(target));
  const radius = tool.diameter / 2;
  const maxDepth = startDepth + depth;
  requireCondition(targets.length, 'Select at least one vector for this operation.');
  requireCondition(maxDepth <= stock.thickness + EPS && maxDepth <= machine.depth + EPS, 'The requested depth exceeds the stock thickness or available machine Z travel.');
  requireCondition(Math.max(tool.feed, tool.plunge) <= machine.maxFeed, 'The tool feed or plunge exceeds the configured machine limit.');
  requireCondition(tool.rpm <= machine.maxRPM, 'The tool RPM exceeds the configured spindle limit.');
  requireCondition(kind === 'vcarve' ? tool.kind === 'vbit' : kind === 'drill' ? tool.kind === 'drill' : tool.kind !== 'drill',
    'Select the tool type required for this operation.');
  requireCondition(!['profile', 'pocket'].includes(kind) || tool.kind === 'flat', 'Profiles and pockets in this workbench require a flat end mill.');
  const maximumVRadius = depth * Math.tan(tool.angle * Math.PI / 360);
  requireCondition(kind !== 'engrave' || tool.kind !== 'vbit' || maximumVRadius <= radius + EPS, 'The engraving depth exceeds the cutting width of this V-bit.');
  if (kind === 'pocket' || (kind === 'profile' && side !== 'on')) {
    requireCondition(targets.reduce((n, item) => n + item.points.length, 0) <= MAX_REGION_VERTICES,
      'The operation has too many outline vertices. Split it into smaller operations.');
  }
  if (tabs && kind === 'profile') {
    requireCondition(targets.every(s => s.closed), 'Tabs require closed profiles.');
    requireCondition(tabHeight < stock.thickness - startDepth - EPS, 'Tabs must sit below the starting cut plane.');
  }

  const moves = [];
  let current = null, cutDistance = 0, seconds = 0;
  const at = (position, z, type, feed) => {
    const move = { ...position, z, type, ...(feed ? { feed } : {}) };
    requireCondition(moves.length < MAX_MOVES, 'This operation exceeds the move budget. Split it into smaller jobs.');
    if (current?.x === move.x && current.y === move.y && current.z === z) return;
    if (type === 'cut') {
      const from = current ?? move;
      const p = kind === 'engrave' && tool.kind === 'vbit' ? maximumVRadius : radius;
      for (const end of [from, move]) {
        requireCondition(end.x - p >= MARGIN && end.y - p >= MARGIN &&
          end.x + p <= stock.width - MARGIN && end.y + p <= stock.height - MARGIN,
          'The cutter would leave the stock or configured work envelope. Move the vectors inward or use a smaller tool.');
      }
      for (const clamp of clamps) {
        requireCondition(!segmentHitsBox(from, move, clamp, radius + MARGIN), `The cutter would intersect ${clamp.name}. Move the keep-out or edit the toolpath.`);
      }
      const length = Math.hypot(move.x - from.x, move.y - from.y, z - from.z);
      cutDistance += length;
      seconds += length / feed * 60;
    }
    moves.push(move);
    current = move;
  };
  const plunge = (start, z) => {
    if (current) at(current, stock.clearance, 'lift');
    at(start, stock.clearance, 'rapid');
    at(start, z, 'cut', tool.plunge);
  };
  const trace = (path, z) => {
    const start = path.points[0];
    plunge(start, z);
    const tabZ = -(stock.thickness - tabHeight);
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

  const passes = depths(depth, tool.stepdown);
  const tabPaths = new Map();
  if (kind === 'vcarve') {
    requireCondition(targets.every(s => s.closed), 'V-carving needs a closed convex outline.');
    const branches = targets.flatMap(s => vcarveBranches(s.points, depth, tool, s.name));
    const needed = Math.max(...branches.map(branch => branch[1].depth));
    for (const pass of depths(needed, tool.stepdown)) {
      for (const [a, b] of branches) {
        const za = Math.min(a.depth, pass);
        plunge(a, -(startDepth + za));
        if (za < pass && pass < b.depth) {
          const mid = mix(a, b, (pass - a.depth) / (b.depth - a.depth));
          at(mid, -(startDepth + pass), 'cut', Math.min(tool.feed, tool.plunge));
        }
        at(b, -(startDepth + Math.min(b.depth, pass)), 'cut', Math.min(tool.feed, tool.plunge));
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
    for (const pass of passes) for (const path of paths) trace(path, -(startDepth + pass));
  }
  at(current, stock.clearance, 'lift');
  return { operation, tool, moves, cutDistance, seconds };
}

export function planJob(source) {
  const project = validateProject(source);
  const { stock, machine, clamps } = project;
  const blockers = [];
  const notes = [];
  const operations = [];
  if (stock.width > machine.width || stock.height > machine.height) blockers.push('Stock exceeds the configured XY work envelope.');
  if (stock.clearance > machine.clearance) blockers.push('Clearance height is above the configured positive Z travel.');
  if (clamps.some(c => c.x + c.width > stock.width || c.y + c.height > stock.height)) blockers.push('A keep-out extends beyond the stock footprint.');
  if (clamps.some(c => c.z + MARGIN >= stock.clearance)) blockers.push('Increase clearance Z above the tallest keep-out or adjust workholding.');
  if (project.operations.some(o => o.enabled && o.startDepth > 0)) notes.push('Starts below stock top assume material above that plane has already been cleared.');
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
  return { project, operations, blockers, notes, moves, cutDistance, seconds };
}

export function outputFiles(plan) {
  requireCondition(!plan.blockers.length && plan.operations.length, 'Resolve all toolpath checks before exporting.');
  const { stock, machine, name } = plan.project;
  const output = MACHINE_TYPES.find(post => post.id === machine.post);
  const scale = machine.units === 'in' ? 1 / 25.4 : 1;
  const digits = machine.units === 'in' ? 5 : 4;
  const coord = v => (Math.abs(v * scale) < 0.5 / 10 ** digits ? 0 : v * scale).toFixed(digits);
  const offsetX = stock.origin === 'center' ? stock.width / 2 : 0;
  const offsetY = stock.origin === 'center' ? stock.height / 2 : 0;
  const comment = value => value.normalize('NFKD').replace(/[^a-zA-Z0-9_. /,+-]/g, '').trim();
  const slug = value => comment(value).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 45);
  return plan.operations.map(({ operation, tool, moves }, i) => {
    const index = String(i + 1).padStart(2, '0');
    const lines = [
      `(OpenRoute CNC - ${comment(name)})`,
      `(${index} ${comment(operation.name)} - ${comment(tool.name)})`,
      `(G54 origin ${stock.origin}, Z zero at stock top)`,
      '(Check fixture, work offset, tool and program in your controller)',
      machine.units === 'in' ? 'G20' : 'G21',
      'G17 G40 G49 G54 G90 G94',
    ];
    if (machine.post === 'linuxcnc') lines.push('G80 G61');
    lines.push('G92.1');
    lines.push('M5', `G0 Z${coord(stock.clearance)}`);
    if (machine.spindle === 'controlled') {
      lines.push(`M3 S${Math.round(tool.rpm)}`);
      if (machine.spinUp) lines.push(`G4 P${machine.spinUp.toFixed(3)}`);
    }
    else lines.push(`(Set manual spindle to configured ${Math.round(tool.rpm)} RPM before running)`);
    let previous = null;
    for (const move of moves) {
      if (move.type === 'rapid') lines.push(`G0 X${coord(move.x - offsetX)} Y${coord(move.y - offsetY)}`);
      else if (move.type === 'lift') lines.push(`G0 Z${coord(move.z)}`);
      else if (previous?.x === move.x && previous.y === move.y) lines.push(`G1 Z${coord(move.z)} F${coord(move.feed)}`);
      else lines.push(`G1 X${coord(move.x - offsetX)} Y${coord(move.y - offsetY)} Z${coord(move.z)} F${coord(move.feed)}`);
      previous = move;
    }
    lines.push('M5', 'M2');
    return { name: `${slug(name) || 'job'}-${index}-${slug(operation.name) || 'operation'}.${output.extension}`, text: lines.join('\n') + '\n', operation, tool };
  });
}
