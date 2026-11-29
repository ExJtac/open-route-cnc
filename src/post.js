import { angleAt } from './rotary/setup.js';

const standard = {
  extension: 'nc', start: ['G17 G40 G49 G54 G90 G94'],
  toolLength: 'cancel', dwell: 's', resetOffset: 'G92.1', end: 'M2',
};

const POSTS = {
  grbl: { ...standard, label: 'Grbl 1.1' },
  grblhal: { ...standard, label: 'grblHAL' },
  fluidnc: { ...standard, label: 'FluidNC' },
  linuxcnc: { ...standard, label: 'LinuxCNC', extension: 'ngc', rotary: true,
    start: [...standard.start, 'G80 G61'] },
  mach3: { ...standard, label: 'Mach3 Mill', extension: 'tap', rotary: true,
    start: ['G15 G17 G40 G49 G50 G54 G69 G80 G90 G94', 'G61'],
    dwellSetting: 'mach3Dwell', dwellLabel: 'Mach3', end: 'M30' },
  masso: { ...standard, label: 'MASSO G3', start: ['G17 G40 G54 G69 G80 G90 G94'],
    toolLength: 'tracked', dwell: 'ms', end: 'M30' },
  eding: { ...standard, label: 'EdingCNC', extension: 'cnc', start: ['G17 G40 G49 G50 G54 G69 G80 G90 G94', 'G61'],
    dwellSetting: 'edingDwell', end: 'M30' },
  centroid: { ...standard, label: 'Centroid CNC12 Mill', extension: 'cnc', start: ['G17 G40 G49 G50 G54 G69 G80 G90 G94', 'G64 OFF'],
    resetOffset: 'G52 X0 Y0 Z0', minimumDwell: 0.01, dwellDecimals: 2, end: 'M30' },
};

export const MACHINE_TYPES = Object.entries(POSTS).map(([id, { label, dwellSetting, dwellLabel }]) =>
  ({ id, label, dwellSetting, dwellLabel: dwellLabel ?? label }));

export const rotaryPostSupported = post => POSTS[post]?.rotary === true;

export function toolLengthInstruction(post) {
  return POSTS[post].toolLength === 'tracked'
    ? 'Confirm the installed tool and its measured length offset on the controller.'
    : 'The program cancels tool length compensation. Set the work zero with the actual cutter installed.';
}

export function offsetInstruction(post) {
  return POSTS[post].resetOffset === standard.resetOffset
    ? 'The program clears G92 offsets.' : 'The program clears the XYZ local shift with G52.';
}

function programGroups(operations, combineAdjacent) {
  const groups = [];
  for (const [index, item] of operations.entries()) {
    const last = groups.at(-1);
    const entry = { ...item, index: String(index + 1).padStart(2, '0') };
    if (combineAdjacent && last?.[0].tool.id === item.tool.id) last.push(entry);
    else groups.push([entry]);
  }
  return groups;
}

export function canCombineToolpaths(plan) {
  return programGroups(plan.operations, true).length < plan.operations.length;
}

export function outputFiles(plan, { combineAdjacent = false } = {}) {
  if (plan.blockers.length || !plan.operations.length) throw new Error('Resolve all toolpath checks before exporting.');
  const { stock, machine, name, rotary } = plan.project;
  const post = POSTS[machine.post];
  if (!post || (rotary && !post.rotary)) throw new Error('Select a supported controller for this job.');
  const milliseconds = (machine[post.dwellSetting] ?? post.dwell) === 'ms';
  const scale = machine.units === 'in' ? 1 / 25.4 : 1;
  const digits = machine.units === 'in' ? 5 : 4;
  const coord = v => (Math.abs(v * scale) < 0.5 / 10 ** digits ? 0 : v * scale).toFixed(digits);
  const offsetX = stock.origin === 'center' ? stock.width / 2 : 0;
  const offsetY = stock.origin === 'center' ? stock.height / 2 : 0;
  const comment = value => value.normalize('NFKD').replace(/[^a-zA-Z0-9_. /,+-]/g, '').trim();
  const slug = value => comment(value).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 45);
  const angle = y => {
    const degrees = angleAt(y, rotary);
    return (Math.abs(degrees) < 0.000005 ? 0 : degrees).toFixed(5);
  };
  function appendMoves(lines, moves) {
    let previous = null;
    let inverse = false;
    for (const move of moves) {
      const rotates = rotary && move.type === 'cut' && previous && angle(previous.y) !== angle(move.y);
      if (move.type === 'cut' && Boolean(rotates) !== inverse) {
        inverse = Boolean(rotates);
        lines.push(inverse ? 'G93' : 'G94');
      }
      const transverse = rotary ? `A${angle(move.y)}` : `Y${coord(move.y - offsetY)}`;
      if (move.type === 'rapid') lines.push(`G0 X${coord(move.x - offsetX)} ${transverse}`);
      else if (move.type === 'lift') lines.push(`G0 Z${coord(move.z)}`);
      else if (rotates) {
        const length = Math.hypot(move.x - previous.x, move.y - previous.y, move.z - previous.z);
        const feed = Math.min(1000000, Math.floor(move.feed / length * 1e6) / 1e6);
        lines.push(`G1 X${coord(move.x - offsetX)} ${transverse} Z${coord(move.z)} F${feed.toFixed(6)}`);
      } else if (previous?.x === move.x && (rotary || previous.y === move.y)) lines.push(`G1 Z${coord(move.z)} F${coord(move.feed)}`);
      else {
        const axes = rotary ? '' : ` ${transverse}`;
        lines.push(`G1 X${coord(move.x - offsetX)}${axes} Z${coord(move.z)} F${coord(move.feed)}`);
      }
      previous = move;
    }
    if (inverse) lines.push('G94');
  }
  return programGroups(plan.operations, combineAdjacent).map(group => {
    const [{ operation, tool, index }] = group;
    const combined = group.length > 1;
    const range = combined ? `${index}-${group.at(-1).index}` : index;
    const lines = [
      `(OpenRoute CNC - ${comment(name)})`,
      `(${range} ${combined ? 'Toolpaths' : comment(operation.name)} - ${comment(tool.name)})`,
      rotary ? `(Rotary G54 X ${stock.origin}, Y0 centerline, Z0 crown, A0 seam)` : `(G54 origin ${stock.origin}, Z zero at stock top)`,
      '(Check fixture, work offset, tool and program in your controller)',
      machine.units === 'in' ? 'G20' : 'G21',
      ...post.start,
      post.resetOffset,
    ];
    if (post.toolLength === 'tracked') lines.splice(3, 0, '(Verify the active tool and its measured length offset)');
    if (post.dwellSetting && machine.spindle === 'controlled' && machine.spinUp) {
      lines.splice(3, 0, `(${post.dwellLabel ?? post.label} G04 dwell parameter uses ${milliseconds ? 'milliseconds' : 'seconds'})`);
    }
    lines.push('M5', `G0 Z${coord(stock.clearance)}`);
    if (rotary) lines.push('(Verify non-wrapping absolute A in degrees about X)', `G0 Y${coord(0)}`);
    if (machine.spindle === 'controlled') {
      lines.push(`M3 S${Math.round(tool.rpm)}`);
      if (machine.spinUp) {
        const seconds = Math.max(post.minimumDwell ?? 0, machine.spinUp);
        const delay = milliseconds ? Math.round(seconds * 1000) : seconds.toFixed(post.dwellDecimals ?? 3);
        lines.push(`G4 P${delay}`);
      }
    }
    else lines.push(`(Set manual spindle to configured ${Math.round(tool.rpm)} RPM before running)`);
    for (const [position, item] of group.entries()) {
      if (position) lines.push(`G0 Z${coord(stock.clearance)}`);
      if (combined) lines.push(`(${item.index} ${comment(item.operation.name)})`);
      appendMoves(lines, item.moves);
    }
    lines.push('M5', post.end);
    const label = combined ? slug(tool.name) || 'tool' : slug(operation.name) || 'operation';
    return { name: `${slug(name) || 'job'}-${range}-${label}.${post.extension}`, text: lines.join('\n') + '\n', operation, tool };
  });
}
