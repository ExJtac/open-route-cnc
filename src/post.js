const standard = {
  extension: 'nc', start: ['G17 G40 G49 G54 G90 G94'],
  toolLength: 'cancel', dwell: 's', end: 'M2',
};

const POSTS = {
  grbl: { ...standard, label: 'Grbl 1.1' },
  grblhal: { ...standard, label: 'grblHAL' },
  fluidnc: { ...standard, label: 'FluidNC' },
  linuxcnc: { ...standard, label: 'LinuxCNC', extension: 'ngc',
    start: [...standard.start, 'G80 G61'] },
  mach3: { ...standard, label: 'Mach3 Mill', extension: 'tap',
    start: ['G15 G17 G40 G49 G50 G54 G69 G80 G90 G94', 'G61'],
    dwell: 'configured', end: 'M30' },
  masso: { ...standard, label: 'MASSO G3', start: ['G17 G40 G54 G69 G80 G90 G94'],
    toolLength: 'tracked', dwell: 'ms', end: 'M30' },
};

export const MACHINE_TYPES = Object.entries(POSTS).map(([id, post]) => ({ id, label: post.label }));

export function toolLengthInstruction(post) {
  return POSTS[post].toolLength === 'tracked'
    ? 'Confirm the installed tool and its measured length offset on the controller.'
    : 'The program cancels tool length compensation. Set the work zero with the actual cutter installed.';
}

export function outputFiles(plan) {
  if (plan.blockers.length || !plan.operations.length) throw new Error('Resolve all toolpath checks before exporting.');
  const { stock, machine, name } = plan.project;
  const post = POSTS[machine.post];
  if (!post) throw new Error('Select a supported controller.');
  const milliseconds = post.dwell === 'ms' || (post.dwell === 'configured' && machine.mach3Dwell === 'ms');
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
      ...post.start,
      'G92.1',
    ];
    if (post.toolLength === 'tracked') lines.splice(3, 0, '(Verify the active tool and its measured length offset)');
    if (post.dwell === 'configured' && machine.spindle === 'controlled' && machine.spinUp) {
      lines.splice(3, 0, `(Mach3 G04 dwell parameter uses ${milliseconds ? 'milliseconds' : 'seconds'})`);
    }
    lines.push('M5', `G0 Z${coord(stock.clearance)}`);
    if (machine.spindle === 'controlled') {
      lines.push(`M3 S${Math.round(tool.rpm)}`);
      if (machine.spinUp) {
        const delay = milliseconds ? Math.round(machine.spinUp * 1000) : machine.spinUp.toFixed(3);
        lines.push(`G4 P${delay}`);
      }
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
    lines.push('M5', post.end);
    return { name: `${slug(name) || 'job'}-${index}-${slug(operation.name) || 'operation'}.${post.extension}`, text: lines.join('\n') + '\n', operation, tool };
  });
}
