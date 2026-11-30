import { arc, bounds, cleanPoints, MAX_VERTICES, pt, rectangle } from './geometry.js';
import { MACHINE_TYPES } from './post.js';
import { defaultRotary, circumference, rotaryTravel } from './rotary/setup.js';
import { sampleRelief, validateFacets } from './relief/model.js';

export const FORMAT = 'open-route-project';
const VERSION = 7;
export const MAX_TOOLS = 24;
export const MAX_OPERATIONS = 80;
export const MAX_TEXT_BLOCKS = 80;
export const MAX_TEXT_LENGTH = 240;
export const validTextContent = text => typeof text === 'string' && text.trim() && text.length <= MAX_TEXT_LENGTH &&
  !/[\x00-\x09\x0b-\x1f]/u.test(text);
const validatedReliefs = new WeakSet();
export const MAX_SHAPES = 160;
export const MAX_PROJECT_POINTS = 16000;
export const OPERATIONS = {
  profile: { label: 'Profile', description: 'Follow an edge or cut out a part.', color: '#166cbe' },
  pocket: { label: 'Pocket', description: 'Clear a flat-bottom recess.', color: '#177861' },
  engrave: { label: 'Engrave', description: 'Trace a line at a fixed depth.', color: '#975c24' },
  drill: { label: 'Drill', description: 'Plunge at each selected center.', color: '#8254ba' },
  vcarve: { label: 'V-carve', description: 'Vary depth inside closed outlines, including holes.', color: '#b3405b' },
  rough3d: { label: '3D roughing', description: 'Clear a relief in stepped raster passes.', color: '#9c661c' },
  finish3d: { label: '3D finishing', description: 'Finish a relief with a ball nose cutter.', color: '#297b86' },
};

export const id = () => crypto.randomUUID();
export const usesRelief = kind => kind === 'rough3d' || kind === 'finish3d';
export function operationVectorIds(project, operation) {
  const linked = new Set(operation.textIds);
  return [...new Set([...operation.shapeIds, ...project.shapes.filter(vector => linked.has(vector.textId)).map(vector => vector.id)])];
}

export const shape = (name, points, closed, shapeId = id()) => ({ id: shapeId, name, points: cleanPoints(points.map(({ x, y }) => pt(x, y)), closed), closed });

export function makeOperation(kind, shapeIds, project) {
  const preferred = { vcarve: 'vbit', drill: 'drill', finish3d: 'ball' }[kind] ?? 'flat';
  const tool = project.tools.find(item => item.kind === preferred) ?? project.tools[0];
  return {
    id: id(), name: OPERATIONS[kind].label, kind, shapeIds, toolId: tool.id,
    depth: kind === 'engrave' ? 0.5 : kind === 'vcarve' ? 3 : 2,
    startDepth: 0, side: 'outside', tabs: false, tabWidth: 10, tabHeight: 2, enabled: true,
    ...(kind === 'profile' ? { rampLength: 0 } : {}),
    ...(kind === 'vcarve' ? { vcarveMode: 'auto', vcarveResolution: 0.4 } : {}),
    ...(usesRelief(kind) ? { rasterAxis: kind === 'rough3d' ? 'x' : 'y', margin: 2.5,
      boundary: shapeIds.length ? 'vectors' : 'model', boundaryAllowance: 0,
      resolution: kind === 'rough3d' ? 0.7 : 0.4, allowance: kind === 'rough3d' ? 0.3 : 0 } : {}),
    ...(kind === 'finish3d' ? { scallopHeight: 0 } : {}),
  };
}

export function newProject() {
  return {
    format: FORMAT, version: VERSION, name: 'Untitled job',
    stock: { width: 300, height: 200, thickness: 15, clearance: 6, origin: 'lower-left', material: 'Birch plywood' },
    machine: { post: 'grbl', units: 'mm', width: 300, height: 200, depth: 30, clearance: 20, maxFeed: 2000, maxRPM: 24000, spindle: 'manual', spinUp: 2, mach3Dwell: 's', edingDwell: 's' },
    tools: [
      { id: 'flat-3', name: '3.175 mm flat end mill', kind: 'flat', diameter: 3.175, angle: 60, feed: 650, plunge: 150, stepdown: 2, stepover: 1.25, rpm: 16000 },
      { id: 'v-60', name: '60° V-bit', kind: 'vbit', diameter: 6, angle: 60, feed: 450, plunge: 100, stepdown: 1, stepover: 0.75, rpm: 16000 },
      { id: 'drill-3', name: '3 mm drill', kind: 'drill', diameter: 3, angle: 60, feed: 300, plunge: 100, stepdown: 1, stepover: 1, rpm: 10000 },
      { id: 'ball-3', name: '3.175 mm ball nose', kind: 'ball', diameter: 3.175, angle: 60, feed: 500, plunge: 110, stepdown: 1.5, stepover: 0.55, rpm: 16000 },
    ],
    shapes: [], texts: [], clamps: [], operations: [], relief: null, rotary: null,
  };
}

export function demoProject() {
  const project = newProject();
  project.name = 'Contour tray';
  const frame = shape('Tray outline', rectangle(40, 35, 220, 130, 19), true, 'tray');
  const pocket = shape('Recess', rectangle(53, 48, 194, 104, 13), true, 'recess');
  const rings = Array.from({ length: 7 }, (_, layer) => {
    const size = 1 - layer * 0.113;
    const points = Array.from({ length: 100 }, (_, i) => {
      const angle = i * Math.PI * 2 / 100;
      const wave = 1 + 0.14 * Math.sin(3 * angle + layer * 0.3) + 0.09 * Math.cos(5 * angle - 0.7);
      return pt(150 + (layer - 2) * 1.6 + Math.cos(angle) * 77 * size * wave, 100 + Math.sin(angle) * 35 * size * wave);
    });
    return shape(`Contour ${layer + 1}`, points, true, `contour-${layer + 1}`);
  });
  const mark = shape('Maker’s mark', [pt(148, 57), pt(150, 54), pt(152, 57), pt(150, 60)], true, 'mark');
  project.shapes = [frame, pocket, ...rings, mark];
  project.operations = [
    { ...makeOperation('pocket', [pocket.id], project), name: 'Clear tray recess', depth: 4 },
    { ...makeOperation('engrave', rings.map(item => item.id), project), name: 'Engrave contour lines', toolId: 'v-60', startDepth: 4, depth: 0.4 },
    { ...makeOperation('vcarve', [mark.id], project), name: 'Carve maker’s mark', startDepth: 4, depth: 3 },
    { ...makeOperation('profile', [frame.id], project), name: 'Release tray with tabs', depth: 15, tabs: true },
  ];
  return project;
}

export function reliefDemoProject() {
  const project = newProject();
  project.name = 'Dune relief';
  project.stock = { ...project.stock, width: 85, height: 65, thickness: 12 };
  project.relief = sampleRelief(project.stock);
  project.operations = [makeOperation('rough3d', [], project), makeOperation('finish3d', [], project)];
  return project;
}

export function rotaryDemoProject() {
  const project = newProject();
  project.name = 'Rotary wave';
  project.stock = { ...project.stock, width: 145, thickness: 6, material: 'Round hardwood blank' };
  project.machine = { ...project.machine, post: 'linuxcnc' };
  project.rotary = { ...defaultRotary };
  const wrap = circumference(project.rotary);
  project.shapes = Array.from({ length: 4 }, (_, k) => shape(`Wave ${k + 1}`,
    Array.from({ length: 91 }, (_, i) => pt(12 + 120 * i / 90, wrap * ((k + 0.65) / 4) + 13 * Math.sin(i / 90 * Math.PI * 3))), false));
  project.operations = [{ ...makeOperation('engrave', project.shapes.map(v => v.id), project), name: 'Wrap the wave', toolId: 'v-60' }];
  return project;
}

export function rotaryReliefDemoProject() {
  const project = reliefDemoProject();
  project.name = 'Rotary dune';
  project.stock.material = 'Round hardwood blank';
  project.machine.post = 'linuxcnc';
  project.rotary = { ...defaultRotary, maxAngle: 160 };
  project.relief.y = (rotaryTravel(project.rotary) - project.relief.width * project.relief.aspect) / 2;
  return project;
}

export function drawingShape(mode, start, end, count) {
  const b = bounds([start, end]);
  if (mode === 'line') return shape(`Line ${count}`, [start, end], false);
  if (mode === 'circle') {
    const radius = Math.hypot(end.x - start.x, end.y - start.y);
    return shape(`Circle ${count}`, arc(start.x, start.y, radius, radius), true);
  }
  return shape(`Rectangle ${count}`, rectangle(b.left, b.bottom, b.width, b.height), true);
}

export function validateProject(value) {
  const fail = field => { throw new Error(`Invalid project field: ${field}.`); };
  const obj = (item, key) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) fail(key);
    return item;
  };
  const string = (item, key, max = 100) => {
    if (typeof item !== 'string' || !item.trim() || item.length > max || /[\x00-\x1f]/u.test(item)) fail(key);
    return item;
  };
  const number = (item, key, min, max) => {
    if (!Number.isFinite(item) || item < min || item > max) fail(key);
    return item;
  };
  const oneOf = (item, key, items) => {
    if (!items.includes(item)) fail(key);
    return item;
  };
  const bool = (item, key) => oneOf(item, key, [true, false]);
  const array = (item, key, min, max) => {
    if (!Array.isArray(item) || item.length < min || item.length > max) fail(key);
    return item;
  };
  const unique = (items, key) => {
    const values = new Set(items);
    if (values.size !== items.length) fail(key);
    return values;
  };

  const input = obj(value, 'project');
  oneOf(input.format, 'format', [FORMAT]);
  oneOf(input.version, 'version', [1, 2, 3, 4, 5, 6, VERSION]);
  const name = string(input.name, 'job name');
  const s = obj(input.stock, 'stock'), m = obj(input.machine, 'machine');
  const stock = {
    width: number(s.width, 'stock width', 1, 10000), height: number(s.height, 'stock height', 1, 10000),
    thickness: number(s.thickness, 'stock thickness', 0.1, 500), clearance: number(s.clearance, 'clearance Z', 0.1, 1000),
    origin: oneOf(s.origin, 'XY zero', ['lower-left', 'center']), material: string(s.material, 'material'),
  };
  const machine = {
    post: oneOf(m.post, 'controller', MACHINE_TYPES.map(post => post.id)), units: oneOf(m.units, 'output units', ['mm', 'in']),
    width: number(m.width, 'machine X envelope', 1, 10000), height: number(m.height, 'machine Y envelope', 1, 10000),
    depth: number(m.depth, 'machine working depth', 0.1, 1000), clearance: number(m.clearance, 'machine positive Z', 0.1, 1000),
    maxFeed: number(m.maxFeed, 'machine feed limit', 1, 100000), maxRPM: number(m.maxRPM, 'machine spindle limit', 1, 100000),
    spindle: oneOf(m.spindle, 'spindle mode', ['manual', 'controlled']),
    spinUp: number(m.spinUp ?? 2, 'spindle dwell in seconds', 0, 60),
    mach3Dwell: oneOf(m.mach3Dwell ?? 's', 'Mach3 dwell units', ['s', 'ms']),
    edingDwell: oneOf(m.edingDwell ?? 's', 'EdingCNC dwell units', ['s', 'ms']),
  };
  let rotary = null;
  if (input.rotary != null) {
    const r = obj(input.rotary, 'rotary setup');
    rotary = {
      diameter: number(r.diameter, 'rotary stock diameter', 1, 1000),
      direction: oneOf(r.direction, 'A-axis direction', ['positive', 'negative']),
      maxAngle: number(r.maxAngle, 'A-axis travel in degrees', 1, 360),
      maxAngularFeed: number(r.maxAngularFeed, 'A-axis cutting rate', 1, 36000),
    };
  }
  let pointsCount = 0;
  let relief = null;
  if (validatedReliefs.has(input.relief)) relief = input.relief;
  else if (input.relief != null) {
    const r = obj(input.relief, 'relief model');
    relief = Object.freeze({
      name: string(r.name, 'relief name'), x: number(r.x, 'relief X', -10000, 20000),
      y: number(r.y, 'relief Y', -10000, 20000), width: number(r.width, 'relief width', 0.01, 10000),
      aspect: number(r.aspect, 'relief aspect', 0.0001, 10000), depth: number(r.depth, 'relief depth', 0.01, 500),
      topDepth: number(r.topDepth, 'maximum relief height below stock top', 0, 500),
      facets: validateFacets(r.facets), omittedVertical: number(r.omittedVertical ?? 0, 'vertical relief triangles', 0, 12000),
    });
    if (relief.width * relief.aspect < 0.01 || relief.width * relief.aspect > 10000) fail('relief height');
    validatedReliefs.add(relief);
  }
  const texts = array(input.texts ?? [], 'text blocks', 0, MAX_TEXT_BLOCKS).map(item => {
    const t = obj(item, 'text block');
    if (!validTextContent(t.text)) fail('text content');
    return { id: string(t.id, 'text ID'), text: t.text, font: string(t.font, 'source font'),
      x: number(t.x, 'text X', -10000, 20000), y: number(t.y, 'text Y', -10000, 20000),
      height: number(t.height, 'text cap height', 0.1, 10000), angle: number(t.angle, 'text angle', -360, 360),
      ...(t.renderFont !== undefined ? { renderFont: string(t.renderFont, 'outline font') } : {}) };
  });
  const textIds = unique(texts.map(item => item.id), 'duplicate text IDs');
  const shapes = array(input.shapes, 'vectors', 0, MAX_SHAPES).map(item => {
    const v = obj(item, 'vector');
    const closed = bool(v.closed, 'closed vector flag');
    const points = array(v.points, 'vector points', closed ? 3 : 2, MAX_VERTICES).map(point => {
      const p = obj(point, 'point');
      return pt(number(p.x, 'point X', -10000, 20000), number(p.y, 'point Y', -10000, 20000));
    });
    pointsCount += points.length;
    if (pointsCount > MAX_PROJECT_POINTS) fail('total vector points');
    const result = shape(string(v.name, 'vector name'), points, closed, string(v.id, 'vector ID'));
    if (result.points.length < (closed ? 3 : 2)) fail('distinct vector points');
    if (v.sourceGroup !== undefined) result.sourceGroup = string(v.sourceGroup, 'source group ID');
    if (v.textId !== undefined) {
      if (!closed || !textIds.has(v.textId)) fail('text outline owner');
      result.textId = v.textId;
    }
    return result;
  });
  const shapeIds = unique(shapes.map(item => item.id), 'duplicate vector IDs');
  const clamps = array(input.clamps, 'keep-outs', 0, 24).map(item => {
    const c = obj(item, 'keep-out');
    return { id: string(c.id, 'keep-out ID'), name: string(c.name, 'keep-out name'),
      x: number(c.x, 'keep-out X', 0, 10000), y: number(c.y, 'keep-out Y', 0, 10000),
      width: number(c.width, 'keep-out width', 0.1, 10000), height: number(c.height, 'keep-out length', 0.1, 10000),
      z: number(c.z, 'keep-out height', 0.1, 1000) };
  });
  unique(clamps.map(item => item.id), 'duplicate keep-out IDs');
  const tools = array(input.tools, 'tools', 1, MAX_TOOLS).map(item => {
    const t = obj(item, 'tool');
    return { id: string(t.id, 'tool ID'), name: string(t.name, 'tool name'),
      kind: oneOf(t.kind, 'tool type', ['flat', 'vbit', 'drill', 'ball']),
      diameter: number(t.diameter, 'tool diameter', 0.1, 100),
      angle: number(t.angle, 'V-bit angle', 1, 170), feed: t.feed === null ? null : number(t.feed, 'cut feed', 1, 100000),
      plunge: t.plunge === null ? null : number(t.plunge, 'plunge feed', 1, 100000), rpm: number(t.rpm, 'tool RPM', 1, 100000),
      stepdown: number(t.stepdown, 'stepdown', 0.01, 250), stepover: number(t.stepover, 'stepover', 0.01, 100) };
  });
  const toolIds = unique(tools.map(item => item.id), 'duplicate tool IDs');
  const operations = array(input.operations, 'operations', 0, MAX_OPERATIONS).map(item => {
    const o = obj(item, 'operation');
    const targets = array(o.shapeIds, 'selected vectors', 0, MAX_SHAPES);
    unique(targets, 'repeated operation vector');
    const selected = targets.map(target => {
      if (!shapeIds.has(target)) fail('missing operation vector');
      return target;
    });
    const toolId = string(o.toolId, 'operation tool');
    if (!toolIds.has(toolId)) fail('missing operation tool');
    const kind = oneOf(o.kind, 'toolpath type', Object.keys(OPERATIONS));
    const linked = array(o.textIds ?? [], 'selected text blocks', 0, MAX_TEXT_BLOCKS);
    unique(linked, 'repeated operation text block');
    if (linked.length && (!['vcarve', 'pocket'].includes(kind) || linked.some(id => !textIds.has(id)))) fail('operation text block');
    return { id: string(o.id, 'operation ID'), name: string(o.name, 'operation name'),
      kind, shapeIds: selected, toolId,
      ...(linked.length ? { textIds: linked.slice() } : {}),
      ...(o.crvDraft !== undefined ? { crvDraft: oneOf(o.crvDraft, 'CRV draft recipe', ['profile', 'pocket', 'vcarve-limit', 'vcarve-flat']) } : {}),
      depth: number(o.depth, 'cut depth', 0.01, 500), startDepth: number(o.startDepth, 'start depth', 0, 500),
      side: oneOf(o.side, 'profile side', ['outside', 'inside', 'on']), tabs: bool(o.tabs, 'tabs flag'),
      tabWidth: number(o.tabWidth, 'tab width', 0.1, 1000), tabHeight: number(o.tabHeight, 'tab height', 0.1, 500),
      enabled: bool(o.enabled, 'enabled flag'),
      ...(kind === 'profile' ? { rampLength: number(o.rampLength ?? 0, 'profile ramp length', 0, 10000) } : {}),
      ...(kind === 'vcarve' ? {
        vcarveMode: oneOf(o.vcarveMode ?? 'medial', 'V-carve strategy', ['auto', 'medial', 'raster']),
        vcarveResolution: number(o.vcarveResolution ?? 0.4, 'V-carve sampling distance', 0.02, 25),
      } : {}),
      ...(usesRelief(kind) ? {
        rasterAxis: oneOf(o.rasterAxis, 'raster direction', ['x', 'y']),
        margin: number(o.margin, 'relief boundary margin', 0, 500),
        boundary: oneOf(o.boundary ?? 'model', 'relief machining boundary', ['model', 'vectors', 'stock']),
        boundaryAllowance: number(o.boundaryAllowance ?? 0, 'relief wall allowance', 0, 500),
        resolution: number(o.resolution, 'relief sampling distance', 0.02, 25),
        allowance: number(o.allowance, 'roughing allowance', 0, 100),
      } : {}),
      ...(kind === 'finish3d' ? { scallopHeight: number(o.scallopHeight ?? 0, 'flat-surface scallop target', 0, 50) } : {}) };
  });
  unique(operations.map(item => item.id), 'duplicate operation IDs');
  return { format: FORMAT, version: VERSION, name, stock, machine, tools, shapes, texts, clamps, operations, relief, rotary };
}

export function encodeProject(project) {
  const value = validateProject(project);
  return JSON.stringify(value, null, value.relief ? undefined : 2) + '\n';
}
