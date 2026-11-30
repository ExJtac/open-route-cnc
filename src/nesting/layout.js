import { area, bounds, nestedRings, pt, rectangle, SCALE } from '../geometry.js';
import { MAX_PROJECT_POINTS, MAX_SHAPES, id, validateProject } from '../project.js';
import { containsPath, drawingObstacle, packParts } from './packing.js';

const ROTATIONS = [0, 15, 30, 45, 90];

export function nestProject(project, selection, options) {
  if (project.rotary) throw new Error('Nesting uses a flat rectangular sheet. Return to a flat job to nest parts.');
  const { copies, rotation, gap, border, useHoles } = options;
  if (!Number.isInteger(copies) || copies < 1 || copies > 30) throw new Error('Choose between 1 and 30 copies per part.');
  if (!ROTATIONS.includes(rotation) || !Number.isFinite(gap) || gap < 0 || gap > 1000 ||
      !Number.isFinite(border) || border < 0 || border > 1000) throw new Error('Enter valid spacing, border, and rotation settings.');
  const picked = new Set(selection);
  const selected = project.shapes.filter(vector => picked.has(vector.id));
  const closed = selected.filter(vector => vector.closed);
  if (!closed.length) throw new Error('Select at least one closed part outline.');
  if (closed.reduce((n, vector) => n + vector.points.length, 0) > 1800) throw new Error('The selected outlines exceed the nesting vertex budget. Simplify the geometry or nest fewer parts.');
  const rings = nestedRings(closed);
  const root = ring => ring.parent ? root(ring.parent) : ring;
  const outlines = rings.filter(ring => !ring.parent);
  const itemsByPoints = new Map(closed.map(item => [item.points, item]));
  const parts = outlines.map(outline => ({
    name: outline.name, outline: outline.points, members: [],
    rings: rings.filter(r => root(r) === outline && (useHoles || r === outline)).map(r => ({ points: r.points, hole: r.level % 2 === 1 })),
  }));
  const assigned = new Set();
  for (const [index, outline] of outlines.entries()) {
    const part = parts[index];
    const explicit = new Set(rings.filter(r => root(r) === outline).map(r => itemsByPoints.get(r.points).id));
    const box = bounds(outline.points);
    for (const vector of project.shapes) {
      if (explicit.has(vector.id)) { part.members.push(vector); assigned.add(vector.id); continue; }
      const candidate = bounds(vector.points);
      if (box.left > candidate.right || box.right < candidate.left || box.bottom > candidate.top || box.top < candidate.bottom) continue;
      const relation = containsPath(outline.points, vector);
      if (relation === 'crosses') throw new Error(`${vector.name} crosses or touches ${part.name}. Separate them before nesting.`);
      if (relation === 'inside') { part.members.push(vector); assigned.add(vector.id); }
    }
  }
  if (project.shapes.some(vector => vector.textId && assigned.has(vector.id))) {
    throw new Error('Duplicate managed text outlines and use the copies for nesting.');
  }
  if (selected.some(vector => !assigned.has(vector.id))) throw new Error('Every selected open vector must sit inside a selected closed outline.');
  const extra = parts.reduce((n, part) => n + part.members.length, 0) * (copies - 1);
  const points = project.shapes.reduce((n, vector) => n + vector.points.length, 0);
  const extraPoints = (copies - 1) * parts.reduce((n, part) => n + part.members.reduce((m, vector) => m + vector.points.length, 0), 0);
  if (parts.length * copies > 80 || project.shapes.length + extra > MAX_SHAPES || points + extraPoints > MAX_PROJECT_POINTS) {
    throw new Error('The requested copies exceed the project layout capacity. Use fewer parts or copies.');
  }
  const fixed = project.shapes.filter(vector => !assigned.has(vector.id));
  const obstacles = [...fixed.map(drawingObstacle), ...project.clamps.map(c => rectangle(c.x, c.y, c.width, c.height))];
  if (project.relief) {
    const r = project.relief;
    obstacles.push(rectangle(r.x, r.y, r.width, r.width * r.aspect));
  }
  parts.sort((a, b) => Math.abs(area(b.outline)) - Math.abs(area(a.outline)));
  const angles = rotation ? Array.from({ length: 360 / rotation }, (_, i) => i * rotation) : [0];
  const packed = packParts(parts, obstacles, project.stock, { angles, border, copies, gap });
  const positions = new Map(), duplicates = new Map(), preview = [];
  for (const { part, x, y, variant, copy } of packed.accepted) {
    for (const vector of part.members) {
      const points = vector.points.map(point => {
        const p = variant.transform(point);
        return pt(p.x + x / SCALE, p.y + y / SCALE);
      });
      const next = { ...vector, points };
      preview.push(next);
      if (copy === 0) positions.set(vector.id, next);
      else {
        next.id = id();
        next.name = `${vector.name.slice(0, 92)} · ${copy + 1}`;
        delete next.sourceGroup;
        if (!duplicates.has(vector.id)) duplicates.set(vector.id, []);
        duplicates.get(vector.id).push(next);
      }
    }
  }
  let result = null;
  if (!packed.missing.length) {
    result = validateProject({
      ...project,
      shapes: [...project.shapes.map(vector => positions.get(vector.id) ?? vector), ...[...duplicates.values()].flat()],
      operations: project.operations.map(operation => ({ ...operation,
        shapeIds: operation.shapeIds.flatMap(key => [key, ...(duplicates.get(key) ?? []).map(vector => vector.id)]),
      })),
    });
  }
  return { result, preview, fixed, missing: packed.missing, placed: packed.accepted.length, total: parts.length * copies };
}
