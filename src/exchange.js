import SvgPath from 'svgpath';
import DxfParser from 'dxf-parser';
import { arc, CURVE_TOLERANCE, dist, MAX_VERTICES, pt, round } from './geometry.js';
import { MAX_PROJECT_POINTS, MAX_SHAPES, shape } from './project.js';

export const MAX_FILE_BYTES = 2 * 1024 * 1024;
const numberPattern = /[-+]?(?:\d*\.\d+|\d+\.?\d*)(?:[eE][-+]?\d+)?/g;
const numbers = input => {
  const found = (input.match(numberPattern) ?? []).map(Number);
  if (input.replace(numberPattern, '').replace(/[\s,]/g, '') || found.some(n => !Number.isFinite(n))) {
    throw new Error('Invalid vector coordinates.');
  }
  return found;
};
const svgUnit = { '': 25.4 / 96, px: 25.4 / 96, mm: 1, cm: 10, in: 25.4, pt: 25.4 / 72, pc: 25.4 / 6, q: 0.25 };

function length(raw, defaultValue, physical = false) {
  if (raw === null) return defaultValue;
  const match = /^\s*([-+]?(?:\d*\.\d+|\d+\.?\d*)(?:[eE][-+]?\d+)?)([a-z]*)\s*$/i.exec(raw);
  if (!match || !Object.hasOwn(svgUnit, match[2])) throw new Error(`Unsupported SVG length “${raw.slice(0, 40)}”. Use explicit numeric sizes.`);
  const factor = physical ? svgUnit[match[2]] : match[2] ? svgUnit[match[2]] / svgUnit.px : 1;
  const result = Number(match[1]) * factor;
  if (!Number.isFinite(result) || Math.abs(result) > 10000000) throw new Error('An SVG length is out of range.');
  return result;
}

function coord(node, key, fallback = 0) {
  return length(node.getAttribute(key), fallback);
}

function transform(input) {
  const pattern = /([A-Za-z]+)\s*\(([^()]*)\)/g;
  const matches = [...input.matchAll(pattern)];
  const arity = { matrix: [6], translate: [1, 2], scale: [1, 2], rotate: [1, 3], skewX: [1], skewY: [1] };
  if (input.replace(pattern, '').replace(/[\s,]/g, '') || matches.some(([, name, args]) => !Object.hasOwn(arity, name) || !arity[name].includes(numbers(args).length))) {
    throw new Error('This SVG contains an unsupported transform.');
  }
  return input;
}

function pathSource(node) {
  switch (node.localName) {
    case 'path': return node.getAttribute('d') ?? '';
    case 'line': return `M${coord(node, 'x1')},${coord(node, 'y1')} L${coord(node, 'x2')},${coord(node, 'y2')}`;
    case 'polygon':
    case 'polyline': {
      const p = numbers(node.getAttribute('points') ?? '');
      if (p.length < 4 || p.length % 2) throw new Error('Invalid SVG polygon or polyline.');
      return `M${p.join(' ')}${node.localName === 'polygon' ? 'Z' : ''}`;
    }
    case 'rect': {
      const x = coord(node, 'x'), y = coord(node, 'y'), w = coord(node, 'width'), h = coord(node, 'height');
      const rx = Math.min(w / 2, coord(node, 'rx', coord(node, 'ry')));
      const ry = Math.min(h / 2, coord(node, 'ry', coord(node, 'rx')));
      if (!(w > 0 && h > 0 && rx >= 0 && ry >= 0)) throw new Error('Invalid SVG rectangle dimensions.');
      if (!rx || !ry) return `M${x},${y} h${w} v${h} h${-w} Z`;
      return `M${x + rx},${y} H${x + w - rx} A${rx},${ry} 0 0 1 ${x + w},${y + ry} V${y + h - ry} A${rx},${ry} 0 0 1 ${x + w - rx},${y + h} H${x + rx} A${rx},${ry} 0 0 1 ${x},${y + h - ry} V${y + ry} A${rx},${ry} 0 0 1 ${x + rx},${y} Z`;
    }
    case 'circle':
    case 'ellipse': {
      const x = coord(node, 'cx'), y = coord(node, 'cy');
      const rx = coord(node, node.localName === 'circle' ? 'r' : 'rx');
      const ry = coord(node, node.localName === 'circle' ? 'r' : 'ry');
      if (rx <= 0 || ry <= 0) throw new Error('Invalid SVG ellipse radius.');
      return `M${x - rx},${y} A${rx},${ry} 0 1 0 ${x + rx},${y} A${rx},${ry} 0 1 0 ${x - rx},${y} Z`;
    }
    default: throw new Error(`SVG “${node.localName}” is unsupported. Convert text, symbols, or objects to paths and retry.`);
  }
}

function flatEnough(a, b, c) {
  const dx = c.x - a.x, dy = c.y - a.y;
  const lengthSquared = dx ** 2 + dy ** 2;
  const u = lengthSquared ? Math.min(1, Math.max(0, ((b.x - a.x) * dx + (b.y - a.y) * dy) / lengthSquared)) : 0;
  return Math.hypot(b.x - (a.x + dx * u), b.y - (a.y + dy * u)) <= CURVE_TOLERANCE;
}

function flattenBezier(a, b, c, d, push, depth = 0) {
  if (flatEnough(a, b, d) && flatEnough(a, c, d)) { push(d); return; }
  if (depth >= 20) throw new Error('An SVG curve is too complex to flatten at the supported tolerance.');
  const mid = (p, q) => pt((p.x + q.x) / 2, (p.y + q.y) / 2);
  const ab = mid(a, b), bc = mid(b, c), cd = mid(c, d);
  const abc = mid(ab, bc), bcd = mid(bc, cd), split = mid(abc, bcd);
  flattenBezier(a, ab, abc, split, push, depth + 1);
  flattenBezier(split, bcd, cd, d, push, depth + 1);
}

function vectorCollector() {
  const result = [];
  let total = 0;
  const add = (name, points, closed) => {
    if (points.some(p => !Number.isFinite(p.x) || !Number.isFinite(p.y))) throw new Error('The drawing contains invalid coordinates.');
    const item = shape(name, points, closed);
    if (item.points.length < (closed ? 3 : 2)) throw new Error(`${name} is too small or has too few distinct points.`);
    total += item.points.length;
    if (item.points.length > MAX_VERTICES || result.length >= MAX_SHAPES || total > MAX_PROJECT_POINTS) throw new Error('The drawing exceeds the vector or point budget. Split it into smaller files.');
    result.push(item);
  };
  return { result, add };
}

export function importSvg(source) {
  if (/<!DOCTYPE|<!ENTITY/i.test(source)) throw new Error('SVG document types and entities are unsupported.');
  const document = new DOMParser().parseFromString(source, 'image/svg+xml');
  const root = document.documentElement;
  if (root.localName !== 'svg' || document.querySelector('parsererror')) throw new Error('This file is not a valid SVG document.');
  const vb = root.hasAttribute('viewBox') ? numbers(root.getAttribute('viewBox')) : null;
  if (vb && (vb.length !== 4 || vb[2] <= 0 || vb[3] <= 0)) throw new Error('Invalid SVG viewBox.');
  const w = length(root.getAttribute('width'), vb ? vb[2] * svgUnit.px : 300 * svgUnit.px, true);
  const h = length(root.getAttribute('height'), vb ? vb[3] * svgUnit.px : 150 * svgUnit.px, true);
  if (!(w > 0 && h > 0)) throw new Error('SVG dimensions must be positive.');
  const aspect = (root.getAttribute('preserveAspectRatio') ?? 'xMidYMid meet').trim();
  if (aspect !== 'none' && !/^x(Min|Mid|Max)Y(Min|Mid|Max)( (meet|slice))?$/.test(aspect)) throw new Error('Unsupported SVG aspect-ratio rule.');
  if (aspect.endsWith('slice')) throw new Error('SVG slice can conceal geometry beyond its viewport. Use meet or none.');
  let sx = vb ? w / vb[2] : svgUnit.px;
  let sy = vb ? h / vb[3] : svgUnit.px;
  let offsetX = 0, offsetY = 0;
  if (vb && aspect !== 'none') {
    sx = sy = Math.min(sx, sy);
    const align = part => part === 'Mid' ? 0.5 : part === 'Max' ? 1 : 0;
    offsetX = (w - vb[2] * sx) * align(aspect.slice(1, 4));
    offsetY = (h - vb[3] * sy) * align(aspect.slice(5, 8));
  }
  const svgToMm = `matrix(${sx} 0 0 ${-sy} ${offsetX - (vb?.[0] ?? 0) * sx} ${h - offsetY + (vb?.[1] ?? 0) * sy})`;
  const { result, add } = vectorCollector();
  let visited = 0;

  const walk = (node, parent, depth) => {
    if (depth > 48 || ++visited > 5000) throw new Error('The SVG has too many elements or groups.');
    if (['defs', 'title', 'desc', 'metadata'].includes(node.localName)) return;
    if (node.hasAttribute('class') || node.hasAttribute('clip-path') || node.hasAttribute('mask') || node.hasAttribute('filter') ||
      /(?:visibility|display|opacity|transform|clip|mask|filter)\s*:/i.test(node.getAttribute('style') ?? '') ||
      ['display', 'visibility', 'opacity'].some(key => node.hasAttribute(key))) {
      throw new Error('SVG visibility, CSS classes, clipping, masks and filters must be flattened before import.');
    }
    const matrixList = `${parent} ${transform(node.getAttribute('transform') ?? '')}`;
    if (node.localName === 'g' || node === root) {
      [...node.children].forEach(child => walk(child, matrixList, depth + 1));
      return;
    }
    const raw = SvgPath(pathSource(node));
    if (raw.err) throw new Error(`Invalid SVG path: ${raw.err}`);
    // Normalize arc and shorthand syntax after scaling where possible.
    const path = raw.abs().unshort().transform(matrixList).unarc();
    let points = [], closed = false, start = null, previous = null;
    let subpath = 0;
    const base = (node.getAttribute('id') || `SVG ${node.localName} ${result.length + 1}`).replace(/[\x00-\x1f]/g, ' ').slice(0, 85);
    const finish = () => {
      if (points.length > 1) add(subpath ? `${base} (${subpath + 1})` : base, points, closed);
      subpath++;
      points = [];
      closed = false;
    };
    const push = point => {
      if (points.length >= MAX_VERTICES + 1) throw new Error('An SVG outline has too many flattened vertices. Simplify it and retry.');
      points.push(point);
    };
    path.iterate(segment => {
      const [command, ...n] = segment;
      if (command === 'M') {
        if (points.length) finish();
        start = previous = pt(n[0], n[1]);
        push(start);
        return;
      }
      if (command === 'Z') {
        closed = true;
        finish();
        previous = start;
        return;
      }
      if (!previous) throw new Error('An SVG path must start with a move.');
      if (!points.length) push(previous);
      if (command === 'L' || command === 'H' || command === 'V') {
        previous = pt(command === 'V' ? previous.x : n[0], command === 'H' ? previous.y : n.at(-1));
        push(previous);
      } else if (command === 'C') {
        const end = pt(n[4], n[5]);
        flattenBezier(previous, pt(n[0], n[1]), pt(n[2], n[3]), end, push);
        previous = end;
      } else if (command === 'Q') {
        const end = pt(n[2], n[3]), q = pt(n[0], n[1]);
        flattenBezier(previous, pt((previous.x + 2 * q.x) / 3, (previous.y + 2 * q.y) / 3),
          pt((end.x + 2 * q.x) / 3, (end.y + 2 * q.y) / 3), end, push);
        previous = end;
      } else throw new Error(`Unsupported SVG path command ${command}.`);
    });
    if (points.length) finish();
  };
  walk(root, svgToMm, 0);
  if (!result.length) throw new Error('No usable SVG geometry was found.');
  return { shapes: result, note: `${result.length} vectors imported at the SVG’s declared scale.` };
}

const dxfUnits = { 0: 1, 1: 25.4, 2: 304.8, 4: 1, 5: 10, 6: 1000, 13: 0.001 };

function bulgeArc(a, b, bulge) {
  if (Math.abs(bulge) < 0.000001) return [a, b];
  const length = dist(a, b);
  if (length < 0.001) throw new Error('A DXF arc has coincident endpoints.');
  const offset = length * (1 - bulge * bulge) / (4 * bulge);
  const center = pt((a.x + b.x) / 2 - (b.y - a.y) * offset / length,
    (a.y + b.y) / 2 + (b.x - a.x) * offset / length);
  const radius = dist(a, center);
  return arc(center.x, center.y, radius, radius, Math.atan2(a.y - center.y, a.x - center.x), 4 * Math.atan(bulge));
}

export function importDxf(source) {
  const supported = new Set(['LINE', 'CIRCLE', 'ARC', 'LWPOLYLINE', 'POLYLINE']);
  // The parser omits unsupported records; inspect ENTITIES section record types before parsing tool geometry.
  const groups = source.replace(/^\uFEFF/, '').trimEnd().split(/\r?\n/);
  let inEntities = false, type = null, entityCount = 0;
  for (let i = 0; i + 1 < groups.length; i += 2) {
    const group = groups[i].trim(), value = groups[i + 1].trim();
    if (group === '2' && value === 'ENTITIES' && groups[i - 1]?.trim() === 'SECTION' && groups[i - 2]?.trim() === '0') inEntities = true;
    if (!inEntities) continue;
    if (group === '0') {
      type = value;
      if (value === 'ENDSEC') { inEntities = false; continue; }
      if (supported.has(value)) entityCount++;
      else if (value !== 'VERTEX' && value !== 'SEQEND') throw new Error(`DXF entity ${value} is unsupported. Export lines, circular arcs, circles and polylines.`);
    }
    if ((['210', '220'].includes(group) && Number(value) !== 0) || (group === '230' && Number(value) !== 1)) {
      throw new Error('A DXF entity uses a non-XY extrusion plane.');
    }
    if ((type === 'POLYLINE' && group === '30' && Number(value) !== 0) || (group === '67' && Number(value) !== 0)) {
      throw new Error('DXF import accepts model-space entities on the XY plane.');
    }
  }
  const data = new DxfParser().parseSync(source);
  if (!data?.entities?.length) throw new Error('No supported entities were found in the DXF.');
  if (data.entities.length !== entityCount) throw new Error('The DXF contains entities that could not be mapped to planar vectors.');
  const unit = data.header?.$INSUNITS ?? 0;
  if (!Object.hasOwn(dxfUnits, unit)) throw new Error(`DXF unit code ${unit} is unsupported. Export in millimeters or inches.`);
  const scale = dxfUnits[unit];
  const toPoint = p => {
    if (Math.abs(p.z ?? 0) > 0.000001) throw new Error('This DXF contains nonzero Z coordinates. Flatten it to XY before importing.');
    return pt(p.x * scale, p.y * scale);
  };
  const { result, add } = vectorCollector();
  for (const entity of data.entities) {
    const name = `DXF ${entity.type.toLowerCase()} ${result.length + 1}`;
    if (entity.type === 'LINE') {
      add(name, entity.vertices.map(toPoint), false);
    } else if (entity.type === 'CIRCLE' || entity.type === 'ARC') {
      const center = toPoint(entity.center), radius = entity.radius * scale;
      const closed = entity.type === 'CIRCLE';
      const sweep = closed ? Math.PI * 2 : (entity.endAngle - entity.startAngle + Math.PI * 2) % (Math.PI * 2);
      if (!(radius > 0 && sweep > 0)) throw new Error('Invalid DXF circular arc.');
      add(name, arc(center.x, center.y, radius, radius, closed ? 0 : entity.startAngle, sweep), closed);
    } else if (entity.type === 'LWPOLYLINE' || entity.type === 'POLYLINE') {
      if (entity.is3dPolyline || entity.is3dPolygonMesh || entity.isPolyfaceMesh || entity.includesCurveFitVertices ||
        entity.includesSplineFitVertices || entity.elevation) throw new Error('Flatten or explode this DXF polyline before importing.');
      const vertices = entity.vertices;
      const points = [];
      const closed = Boolean(entity.shape);
      for (let i = 0; i < vertices.length - (closed ? 0 : 1); i++) {
        const a = vertices[i], b = vertices[(i + 1) % vertices.length];
        const segment = bulgeArc(toPoint(a), toPoint(b), a.bulge ?? 0);
        points.push(...segment.slice(0, -1));
        if (points.length > MAX_VERTICES) throw new Error('A DXF polyline has too many vertices.');
      }
      if (!closed && vertices.length) points.push(toPoint(vertices.at(-1)));
      add(name, points, closed);
    } else throw new Error(`DXF entity ${entity.type} is unsupported.`);
  }
  return { shapes: result, note: `${result.length} vectors imported.${unit === 0 ? ' Unitless DXF interpreted as millimeters.' : ''}` };
}

export function importFile(filename, source) {
  if (/\.svg$/i.test(filename)) return importSvg(source);
  if (/\.dxf$/i.test(filename)) return importDxf(source);
  throw new Error('Choose an SVG, DXF or OpenRoute project file.');
}

export function exportSvg(project) {
  const { width, height } = project.stock;
  const content = project.shapes.map(item => {
    const d = item.points.map(({ x, y }, i) => `${i === 0 ? 'M' : 'L'}${round(x)},${round(height - y)}`).join(' ') + (item.closed ? 'Z' : '');
    return `  <path d="${d}" />`;
  });
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}mm" height="${height}mm" viewBox="0 0 ${width} ${height}" fill="none" stroke="black">\n${content.join('\n')}\n</svg>\n`;
}
