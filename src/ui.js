import { bounds, pathData, round } from './geometry.js';
import { icon } from './icons.js';
import { MAX_TEXT_LENGTH, operationVectorIds, OPERATIONS, usesRelief } from './project.js';
import { circumference, workStock } from './rotary/setup.js';
import { modelBounds } from './relief/model.js';
import { version } from '../package.json';
import { MACHINE_TYPES, offsetInstruction, toolLengthInstruction } from './post.js';

export const escapeHtml = value => String(value).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const h = escapeHtml;
export const button = (action, text, graphic, classes = '', extra = '') =>
  `<button type="button" class="button ${classes}" data-action="${action}" ${extra}>${graphic ? icon(graphic) : ''}${text ? `<span>${text}</span>` : ''}</button>`;
const field = (label, body) => `<label class="field"><span>${label}</span>${body}</label>`;
export const input = (label, name, value, options = {}) => field(label, `<span class="input-wrap"><input aria-label="${h(label)}" data-field="${h(name)}" value="${h(value)}" type="${options.number ? 'number' : 'text'}" ${options.number ? 'step="any"' : 'maxlength="100"'} ${options.disabled ? 'disabled' : ''}>${options.unit ? `<small aria-hidden="true">${options.unit}</small>` : ''}</span>`);
const select = (label, name, value, choices) => field(label, `<select aria-label="${h(label)}" data-field="${h(name)}">${choices.map(([key, title]) => `<option value="${h(key)}" ${value === key ? 'selected' : ''}>${h(title)}</option>`).join('')}</select>`);
const section = (title, body, action = '') => `<section class="inspector-section"><div class="section-heading"><h3>${title}</h3>${action}</div>${body}</section>`;
const compactIcon = (action, label, graphic, extra = '') =>
  button(action, '', graphic, 'icon-button', `aria-label="${label}" title="${label}" ${extra}`);
const num = (label, key, value, unit = 'mm', disabled = false) => input(label, key, round(value), { number: true, unit, disabled });
const opsIcon = { profile: 'square', pocket: 'layers', engrave: 'pencil', drill: 'crosshair', vcarve: 'drafting-compass', rough3d: 'layers', finish3d: 'box' };

const steps = [
  ['design', 'Design', 'drafting-compass'],
  ['toolpaths', 'Toolpaths', 'waypoints'],
  ['preview', 'Preview', 'box'],
  ['export', 'Export', 'arrow-down-to-line'],
];
const modes = [
  ['select', 'Select or move', 'mouse-pointer-2', 'V'],
  ['rectangle', 'Rectangle', 'square', 'R'],
  ['circle', 'Circle', 'circle', 'C'],
  ['line', 'Line', 'minus', 'L'],
  ['polygon', 'Polygon', 'waypoints', 'P'],
  ['pan', 'Pan', 'hand', 'H'],
];

export function shell(state) {
  const { project, page, selected, mode, undone, past, plan } = state;
  const activeCount = project.operations.filter(o => o.enabled).length;
  const stageName = steps.find(([key]) => key === page)[1];
  return `
    <header class="topbar">
      <div class="brand"><span class="brand-mark">${icon('waypoints')}</span><strong>OpenRoute</strong><span class="brand-product">CNC</span></div>
      <div class="project-title"><span class="project-icon">${icon('file')}</span><div>${input('Project name', 'name', project.name)}<span class="local-note"><i></i>${state.saved ? 'Saved locally' : 'Local storage unavailable'}</span></div></div>
      <div class="header-actions">
        ${button('new', 'New', 'plus', 'subtle')}
        ${button('open', 'Open', 'folder-open', 'subtle')}
        ${button('save', 'Save project', 'save', 'outline')}
      </div>
    </header>
    <div class="workbench">
      <nav class="rail" aria-label="Workflow">
        <div class="rail-steps">${steps.map(([key, title, graphic]) =>
          `<button type="button" class="rail-step ${page === key ? 'current' : ''}" data-action="page:${key}" ${page === key ? 'aria-current="step"' : ''} title="${title}">${icon(graphic)}<span>${title}</span></button>`).join('')}</div>
        <div class="rail-bottom">${compactIcon('settings', 'Machine setup', 'settings-2')}${compactIcon('help', 'Help and shortcuts', 'circle-help')}</div>
      </nav>
      <main class="editor">
        <header class="editor-header">
          <div><div class="breadcrumb">Workspace ${icon('chevron-right')} ${stageName}</div><h1>${{ design: 'Design workspace', toolpaths: 'Toolpath planner', preview: 'Cut preview', export: 'Export job' }[page]}</h1></div>
          <div class="editor-actions">
            ${page === 'design' ? button('open', 'Import file', 'upload', 'outline') + button('page:toolpaths', 'Toolpaths', 'arrow-right', 'primary forward') :
              page === 'toolpaths' ? button('page:preview', 'Preview cuts', 'arrow-right', 'primary forward') :
              page === 'preview' ? button('page:export', 'Review export', 'arrow-right', 'primary forward') :
              button('page:preview', 'Back to preview', 'arrow-left', 'outline')}
          </div>
        </header>
        <div class="surface">
          <div class="toolbar" role="toolbar" aria-label="Workspace tools">
            ${page === 'design' ? `<div class="tool-group">${modes.map(([key, label, graphic, short]) =>
              compactIcon(`mode:${key}`, `${label} (${short})`, graphic, `aria-pressed="${mode === key}"`)).join('')}</div>
              <div class="tool-group history-tools">${compactIcon('undo', 'Undo (⌘/Ctrl+Z)', 'undo-2', past.length ? '' : 'disabled')}${compactIcon('redo', 'Redo (⌘/Ctrl+Shift+Z)', 'redo-2', undone.length ? '' : 'disabled')}</div>
              <div class="tool-group actions-tools">${compactIcon('duplicate', 'Duplicate selection', 'copy', selected.length ? '' : 'disabled')}${compactIcon('delete-shape', 'Delete selection', 'trash-2', selected.length ? '' : 'disabled')}</div>` :
              `<div class="tool-group"><span class="toolbar-label">${icon(page === 'preview' ? 'eye' : 'waypoints')} ${page === 'preview' ? 'Preview mode' : 'Toolpath view'}</span>
              ${page === 'preview' ? button('view:paths', 'Toolpaths', '', state.view === 'paths' ? 'mode-active' : 'subtle', `aria-pressed="${state.view === 'paths'}"`) +
                (project.rotary ? button('view:rotary', 'Rotary view', '', state.view === 'rotary' ? 'mode-active' : 'subtle', `aria-pressed="${state.view === 'rotary'}"`) :
                  button('view:stock', '3D stock', '', state.view === 'stock' ? 'mode-active' : 'subtle', `aria-pressed="${state.view === 'stock'}"`)) +
                (project.relief ? button('view:model', project.rotary ? 'Unwrapped target' : 'Target relief', '', state.view === 'model' ? 'mode-active' : 'subtle', `aria-pressed="${state.view === 'model'}"`) : '') : ''}</div>`}
            <div class="tool-group zoom-tools">${compactIcon('zoom-out', 'Zoom out', 'minus')}
              <span id="zoom-display">100%</span>${compactIcon('zoom-in', 'Zoom in', 'plus')}${compactIcon('fit', 'Fit stock and vectors', 'maximize')}</div>
          </div>
          <div id="stage" class="stage ${mode === 'pan' ? 'pan' : mode !== 'select' && page === 'design' ? 'draw' : ''}" aria-label="CNC workspace"></div>
          <div class="stage-status"><span><i class="dot"></i>${project.shapes.length} vectors${project.relief ? ' · 1 relief' : ''} <span class="divider">·</span> ${activeCount} toolpaths</span>
            <span id="workspace-hint">${workspaceHint(state)}</span>
            <span id="position">X — &nbsp; ${project.rotary ? 'A' : 'Y'} —</span></div>
        </div>
        ${page === 'preview' && state.view !== 'model' ? previewControls(state) : project.shapes.length && page === 'design' ? legend() : ''}
      </main>
      <aside class="inspector" aria-label="${stageName} settings">${panel(state)}</aside>
    </div>
    <footer class="footer"><span>${icon('lock-keyhole')} Files stay on this device</span><span>${plan.blockers.length && activeCount ? `<i class="dot caution"></i> ${plan.blockers.length} job check${plan.blockers.length === 1 ? '' : 's'}` : ''}<span>OpenRoute ${version}</span></span></footer>`;
}

export function workspaceHint(state) {
  if (state.page === 'preview' && state.view === 'rotary') return 'Wrapped tool centerlines';
  if (state.page === 'preview' && state.view === 'model') return 'Target relief surface';
  if (state.project.rotary && state.page !== 'design') return 'Unwrapped cylinder';
  if (state.page !== 'design') return state.page === 'preview' && state.view === 'stock' ? 'Approximate material removal' : 'Stock top • XY plane';
  if (state.mode === 'polygon') return 'Click vertices · Enter to close · Esc to cancel';
  if (state.mode === 'pan') return 'Drag to pan · Scroll to zoom';
  if (state.mode !== 'select') return 'Drag on the stock to draw';
  return 'Shift + click to select multiple';
}

function legend() {
  return `<div class="legend"><span><i class="legend-line"></i> Design vector</span><span><i class="legend-selected"></i> Selected</span><span><i class="legend-origin"></i> Work origin</span></div>`;
}

function previewControls(state) {
  return `<section class="playback" aria-label="Cut playback">
    ${compactIcon('restart', 'Go to start', 'step-back')}
    ${button('play', state.playing ? 'Pause' : 'Play', state.playing ? 'pause' : 'play', 'outline', state.plan.moves ? '' : 'disabled')}
    <label class="slider"><span class="sr-only">Playback position</span><input id="playback-position" type="range" min="0" max="1000" value="${Math.round(state.fraction * 1000)}" ${state.plan.moves ? '' : 'disabled'}></label>
    <span id="playback-label">${Math.round(state.fraction * 100)}%</span></section>`;
}

function panel(state) {
  const tabs = state.page === 'design' ? [['job', 'Job setup'], ['vectors', 'Vectors'], ['relief', '3D relief'], ...(state.project.texts.length ? [['text', 'Text']] : [])] :
    state.page === 'toolpaths' ? [['operations', 'Operations'], ['tools', 'Tool library']] : [];
  const active = state.page === 'design' ? state.designTab : state.camTab;
  const tabBar = tabs.length ? `<div class="panel-tabs" aria-label="Settings view">${tabs.map(([key, label]) =>
    `<button data-action="tab:${key}" class="${key === active ? 'selected-tab' : ''}" aria-pressed="${key === active}">${label}</button>`).join('')}</div>` : '';
  return tabBar + (state.page === 'design' ? ({ job: jobPanel, relief: reliefPanel, vectors: vectorsPanel, text: textPanel }[active](state)) :
    state.page === 'toolpaths' ? (active === 'operations' ? operationsPanel(state) : toolPanel(state)) :
    state.page === 'preview' ? previewPanel(state) : exportPanel(state));
}

function jobPanel({ project }) {
  const s = workStock(project), rotary = project.rotary;
  const fits = s.width <= project.machine.width && (rotary || s.height <= project.machine.height);
  return section('Stock', `
    ${input('Material label', 'stock.material', s.material)}
    <div class="fields grid2">${num(rotary ? 'Usable length (X)' : 'Width (X)', 'stock.width', s.width)}
      ${num(rotary ? 'Unwrapped length' : 'Length (Y)', 'stock.height', s.height, 'mm', Boolean(rotary))}</div>
    <div class="fields grid2">${num(rotary ? 'Maximum radial cut' : 'Thickness', 'stock.thickness', s.thickness)}${num('Clearance Z', 'stock.clearance', s.clearance)}</div>
    ${button('rotary-setup', rotary ? 'Edit rotary setup' : 'Rotary setup', 'axis-3d', 'outline wide')}`,
    icon('layers')) +
    section('Work origin', `<p>${rotary ? 'Set Y0 on the cylinder centerline, Z0 at the crown, and A0 at the wrap seam.' : 'The origin sets X and Y zero in the exported job. Z zero is at the stock top.'}</p>
      ${select(rotary ? 'X zero' : 'XY zero', 'stock.origin', s.origin, [['lower-left', rotary ? 'Axial start' : 'Lower left'], ['center', rotary ? 'Axial center' : 'Stock center']])}`) +
    section('Machine', `<div class="machine-card"><span class="machine-icon">${icon('cpu')}</span><div><strong>${MACHINE_TYPES.find(m => m.id === project.machine.post).label}</strong>
        <small>${project.machine.width} × ${project.machine.height} mm work area</small></div>${compactIcon('settings', 'Edit machine', 'settings-2')}</div>
      <div class="fit-note ${fits ? '' : 'warn'}">${icon(fits ? 'check' : 'triangle-alert')} ${fits ? 'Stock fits the work area' : 'Stock exceeds the work area'}</div>`) +
    section('Keep-outs', `<p>Mark clamps and obstructions inside the stock.</p>
      ${project.clamps.map(c => `<div class="list-row"><span class="row-icon">${icon('square')}</span><button data-action="clamp:${h(c.id)}">${h(c.name)}</button>${compactIcon(`remove-clamp:${h(c.id)}`, 'Delete keep-out', 'trash-2')}</div>`).join('')}
      ${button('add-clamp', 'Add keep-out', 'plus', 'outline wide')}`);
}

function vectorsPanel({ project, selected }) {
  const chosen = project.shapes.filter(s => selected.includes(s.id));
  const focus = chosen.length === 1 ? chosen[0] : null;
  const b = focus ? bounds(focus.points) : null;
  const hasSourceGroup = focus?.sourceGroup && project.shapes.some(item => item !== focus && item.sourceGroup === focus.sourceGroup);
  return section('Drawing vectors', `<p>${chosen.length ? `${chosen.length} selected` : 'Select vectors on the canvas or in this list.'}</p>
    <div class="item-list">${project.shapes.map(item => `<button class="vector-row ${selected.includes(item.id) ? 'item-current' : ''}" data-action="shape:${h(item.id)}" aria-pressed="${selected.includes(item.id)}">
      ${icon(item.closed ? 'shapes' : 'minus')}<span>${h(item.name)}</span><small>${item.closed ? 'Closed' : 'Open'}</small></button>`).join('') || '<div class="empty-small">No vectors yet.</div>'}</div>`,
    button('select-all', 'Select all', '', 'text-button', project.shapes.length ? '' : 'disabled')) +
    (focus?.textId ? section('Text outline', button(`edit-text:${h(focus.textId)}`, 'Edit live text', 'pencil', 'outline wide')) :
      focus ? section('Vector properties', `${hasSourceGroup ? button(`select-source-group:${h(focus.sourceGroup)}`, 'Select source group', 'layers', 'outline wide') : ''}
      ${input('Name', 'shape.name', focus.name)}
      <div class="fields grid2">${num('Left X', 'shape.left', b.left)}${num('Bottom Y', 'shape.bottom', b.bottom)}</div>
      <div class="fields grid2">${num('Width', 'shape.width', b.width, 'mm', b.width === 0)}${num('Height', 'shape.height', b.height, 'mm', b.height === 0)}</div>`) : '') +
    section('Nesting', button('nesting', 'Nest parts', 'layers', 'outline wide', !project.rotary && chosen.some(item => item.closed) ? '' : 'disabled')) +
    section('Vector files', button('save-svg', 'Export SVG', 'arrow-down-to-line', 'outline wide', project.shapes.length ? '' : 'disabled'));
}

function textPanel({ project }) {
  return section('Live text', `<div class="item-list">${project.texts.map(item => `<div class="list-row">
    <button data-action="edit-text:${h(item.id)}">${h(item.text)}</button><small>${h(item.renderFont ?? item.font)}</small></div>`).join('')}</div>`);
}

function reliefPanel({ project }) {
  const r = project.relief;
  if (!r) return section('3D relief', `<p>Import a binary or ASCII STL to machine its upper surface. Open a sample relief from New to see a complete job.</p>
    ${button('open', 'Import STL', 'upload', 'outline wide')}`, icon('box'));
  const b = modelBounds(r);
  return section('Relief placement', `${input('Model name', 'relief.name', r.name)}
    <div class="fields grid2">${num('Left X', 'relief.x', r.x)}${num('Bottom Y', 'relief.y', r.y)}
    ${num('Width', 'relief.width', r.width)}${num('Length', 'relief.length', b.height, 'mm', true)}
    ${num('Relief depth', 'relief.depth', r.depth)}${num('Top below stock', 'relief.topDepth', r.topDepth)}</div>
    <p>Width scales X and Y together. Relief depth sets the height difference between the lowest and highest points.</p>
    ${button('preview-model', 'Preview target relief', 'box', 'primary wide')}`) +
    section('Model file', `<p>${r.facets.length.toLocaleString('en-US')} projected triangles.
      ${r.omittedVertical ? `${r.omittedVertical} vertical faces omitted from the top projection.` : ''}</p>
      <div class="fields grid2">${button('open', 'Replace STL', 'upload', 'outline wide')}${button('remove-relief', 'Remove model', 'trash-2', 'outline wide')}</div>`);
}

function operationsPanel(state) {
  const { project, operationId, plan, selected } = state;
  const operation = project.operations.find(item => item.id === operationId);
  const statuses = new Set(plan.operations.map(item => item.operation.id));
  const enabledTotal = project.operations.filter(item => item.enabled).length;
  const source = selected.length ? `${selected.length} selected vector${selected.length === 1 ? '' : 's'} available for the next toolpath.` :
    project.relief ? 'The imported relief is available for 3D roughing or finishing.' : 'Select vectors on the canvas, then add a toolpath.';
  return section('Cut order', `<p>${source}</p>
    ${project.operations.map(o => `<button class="vector-row ${o.id === operationId ? 'item-current' : ''}" data-action="operation:${h(o.id)}" aria-pressed="${o.id === operationId}">
      <span style="color:${OPERATIONS[o.kind].color}">${icon(opsIcon[o.kind])}</span><span>${h(o.name)}</span><small>${o.enabled ? (statuses.has(o.id) ? 'Ready' : 'Check') : 'Off'}</small></button>`).join('') ||
      '<div class="empty-small">There are no toolpaths in this job.</div>'}
    ${button('add-operation', 'Add toolpath', 'plus', 'primary wide', project.shapes.length || project.relief ? '' : 'disabled')}`) +
    (operation ? operationForm(state, operation) : '') +
    (enabledTotal && plan.blockers.length ? section('Job checks', checks(plan)) : '');
}

function operationForm(state, o) {
  const index = state.project.operations.indexOf(o), p = 'operation.';
  const toolOptions = state.project.tools.map(tool => [tool.id, tool.name]);
  const tool = state.project.tools.find(item => item.id === o.toolId);
  const needsFeeds = tool.feed === null || tool.plunge === null;
  const planned = state.plan.operations.find(item => item.operation.id === o.id);
  const resolved = planned?.vcarveStrategy;
  const linked = o.textIds?.length ?? 0;
  const outlineIds = operationVectorIds(state.project, o);
  const textIsPending = o.textIds?.some(id => !state.project.shapes.some(vector => vector.textId === id));
  const draftNote = {
    profile: 'Check the cutter and tab placement. OpenRoute calculates fresh motion.',
    pocket: 'Check the cutter and preview the pocket. OpenRoute uses one cutter and calculates its own passes.',
    'vcarve-flat': 'Check the cutter and preview the carve at the source flat depth.',
    'vcarve-limit': 'The source carves to full depth. Set an appropriate maximum depth and cutter before enabling.',
  }[o.crvDraft];
  const vectorAssignment = `<div class="operation-meta"><span>${o.shapeIds.length} assigned vector${o.shapeIds.length === 1 ? '' : 's'}</span>
    ${linked ? `<span>${linked} linked text ${linked === 1 ? 'block' : 'blocks'}</span>` : ''}
    ${button('assign', 'Use selection', '', 'text-button', state.selected.length ? '' : 'disabled')}
    ${button('select-assigned', 'Select assigned', '', 'text-button', outlineIds.length ? '' : 'disabled')}</div>
    ${textIsPending ? '<p>Generate the linked lettering outlines in Design → Text before exporting.</p>' : ''}`;
  return section('Toolpath settings', `${input('Name', p + 'name', o.name)}
    ${select('Tool', p + 'toolId', o.toolId, toolOptions)}
    ${draftNote ? `<p>${draftNote}</p>` : ''}
    ${needsFeeds ? `<p>Set the cut and plunge feeds before exporting this toolpath.</p>
      ${button(`edit-tool:${h(tool.id)}`, 'Set cutter feeds', '', 'outline wide')}` : ''}
    ${usesRelief(o.kind) ? `${select('Raster direction', p + 'rasterAxis', o.rasterAxis, [['x', 'Along X'], ['y', 'Along Y']])}
      ${select('Machining boundary', p + 'boundary', o.boundary, [['model', 'Model bounds'], ['vectors', 'Selected vectors'], ['stock', 'Stock bounds']])}
      <div class="fields grid2">${o.boundary === 'model' ? num('Boundary margin', p + 'margin', o.margin) :
        o.boundary === 'vectors' ? num('Wall allowance', p + 'boundaryAllowance', o.boundaryAllowance) : ''}
        ${num('Sampling distance', p + 'resolution', o.resolution)}</div>
      ${o.kind === 'rough3d' ? num('Stock to leave', p + 'allowance', o.allowance) : ''}
      ${o.kind === 'finish3d' ? `${input('Flat-surface scallop target (0 for tool stepover)', p + 'scallopHeight', o.scallopHeight, { number: true, unit: 'mm' })}
        ${planned ? `<p>Raster row spacing ${round(planned.rasterSpacing, 4)} mm</p>` : ''}` : ''}
      ${o.boundary === 'vectors' ? vectorAssignment : ''}` : `    <div class="fields grid2">${num('Start depth', p + 'startDepth', o.startDepth)}${num(o.kind === 'vcarve' ? 'Max carve depth' : 'Cut depth', p + 'depth', o.depth)}</div>
    ${o.kind === 'vcarve' ?
      select('V-carve strategy', p + 'vcarveMode', o.vcarveMode, [['auto', 'Automatic'], ['medial', 'Medial (convex)'], ['raster', 'Raster (complex)']]) +
      (o.vcarveMode === 'auto' && resolved ? `<div class="operation-meta"><span>Automatic uses ${resolved === 'medial' ? 'medial' : 'raster'} carving for these outlines.</span></div>` : '') +
      (o.vcarveMode === 'medial' ? '' : num('Raster sampling distance', p + 'vcarveResolution', o.vcarveResolution)) : ''}
    ${o.kind === 'profile' ? select('Cut side', p + 'side', o.side, [['outside', 'Outside outline'], ['inside', 'Inside outline'], ['on', 'On line']]) +
      num('Ramp length (0 for plunge)', p + 'rampLength', o.rampLength) +
      `<label class="check-control"><input data-field="${p}tabs" type="checkbox" ${o.tabs ? 'checked' : ''}><span>Hold part with four tabs</span></label>` +
      (o.tabs ? `<div class="fields grid2">${num('Tab width', p + 'tabWidth', o.tabWidth)}${num('Tab height', p + 'tabHeight', o.tabHeight)}</div>` : '') : ''}
    ${vectorAssignment}` }
    <label class="check-control"><input data-field="${p}enabled" type="checkbox" ${o.enabled ? 'checked' : ''}><span>Include in export</span></label>
    <div class="form-actions">${compactIcon('reorder:-1', 'Move toolpath earlier', 'arrow-up', index > 0 ? '' : 'disabled')}
      ${compactIcon('reorder:1', 'Move toolpath later', 'arrow-down', index < state.project.operations.length - 1 ? '' : 'disabled')}
      ${compactIcon('delete-operation', 'Delete toolpath', 'trash-2')}</div>`);
}

function toolPanel({ project }) {
  return section('Tool library', `<p>Tool dimensions and feeds are shared by every operation that uses the tool. Set them for your stock and machine.</p>
    ${project.tools.map(t => `<button class="vector-row" data-action="edit-tool:${h(t.id)}">${icon('drafting-compass')}<span>${h(t.name)}</span><small>${t.feed === null || t.plunge === null ? 'Set feeds' : `${t.diameter} mm`}</small></button>`).join('')}
    ${button('add-tool', 'Add tool', 'plus', 'outline wide')}`);
}

function checks(plan) {
  if (!plan.blockers.length) return `<div class="fit-note">${icon('check')} Configured job checks pass</div>`;
  return `<ul class="check-list">${plan.blockers.map(message => `<li>${icon('triangle-alert')}<span>${h(message)}</span></li>`).join('')}</ul>`;
}

function previewPanel(state) {
  const { plan } = state, minutes = Math.ceil(plan.seconds / 60);
  const previewLimit = state.project.rotary
    ? 'Rotary view shows tool centerlines. Solid lines are on the visible half and dashed lines are on the far half. Verify fixture clearance on the machine.'
    : '3D stock approximates material removal. Verify fixturing, cutter reach, and tool changes on the machine.';
  if (state.view === 'model' && state.project.relief) {
    const model = state.project.relief;
    return section('Target relief', `<p>${h(model.name)} · ${round(model.width)} × ${round(model.width * model.aspect)} mm</p>
      <p>The top surface comes from the imported triangles. Switch to 3D stock to see the programmed cut.</p>`) +
      section('Job checks', checks(plan) + plan.notes.map(note => `<p>${h(note)}</p>`).join(''));
  }
  return section('Cut summary', `<div class="summary-grid">
    <div><span>Toolpaths</span><strong>${plan.operations.length}</strong></div>
    <div><span>Feed time</span><strong>${minutes} <small>min</small></strong></div>
    </div><p>Estimated feed time excludes rapid moves, acceleration and tool changes.</p>
    <div class="key-list">${plan.operations.map(item => `<div><i style="--key:${OPERATIONS[item.operation.kind].color}"></i><span>${h(item.operation.name)}</span></div>`).join('')}</div>
    <label class="check-control"><input data-field="showRapids" type="checkbox" ${state.showRapids ? 'checked' : ''}><span>Show rapid moves in toolpath view</span></label>`) +
    section('Job checks', checks(plan) + plan.notes.map(note => `<p>${h(note)}</p>`).join('')) +
    section('Preview limits', `<p>${previewLimit}</p>`);
}

function exportPanel({ plan, project }) {
  return section('Machine output', `<div class="machine-card"><span class="machine-icon">${icon('cpu')}</span><div>
    <strong>${MACHINE_TYPES.find(m => m.id === project.machine.post).label}</strong><small>${project.machine.units === 'mm' ? 'Millimeters' : 'Inches'} · G54 · ${project.machine.spindle === 'manual' ? 'Manual spindle' : 'Controller spindle'}</small></div>
    ${compactIcon('settings', 'Edit machine', 'settings-2')}</div><p>Run the numbered files in order with the specified tool.</p>`) +
    section('Ready to review', checks(plan) + `<div class="key-list">${plan.operations.map((o, i) => `<div><span>${i + 1}.</span><span>${h(o.operation.name)}<small>${h(o.tool.name)}</small></span></div>`).join('')}</div>
    ${plan.notes.map(note => `<p>${h(note)}</p>`).join('')}
    ${button('review-export', 'Review G-code', 'arrow-down-to-line', 'primary wide', plan.blockers.length ? 'disabled' : '')}`);
}

export function scene(state, pathsMarkup, rapidMarkup, draftMarkup) {
  const { project, selected, camera } = state;
  const stock = workStock(project);
  const x = stock.origin === 'center' ? stock.width / 2 : 0;
  const y = !project.rotary && stock.origin === 'center' ? -stock.height / 2 : 0;
  const grid = stock.width > 1000 ? 50 : stock.width < 80 ? 5 : 10;
  const out = (value, length) => Math.max(0, Math.min(length, value));
  const extent = Math.max(stock.width, stock.height);
  const snap = grid * 5;
  const labelsX = Array.from({ length: Math.min(24, 1 + Math.floor(stock.width / snap)) }, (_, i) => i * snap);
  const labelsY = Array.from({ length: Math.min(24, 1 + Math.floor(stock.height / snap)) }, (_, i) => i * snap);
  const showPaths = state.page !== 'design';
  const relief = project.relief && modelBounds(project.relief);
  const region = state.page === 'toolpaths' ? state.plan.operations.find(item => item.operation.id === state.operationId)?.region : null;
  const regionPath = region?.polygons?.map(points => pathData(points, true)).join(' ');
  return `<svg id="drawing" class="drawing" xmlns="http://www.w3.org/2000/svg" data-viewport="true"
    viewBox="${camera.x} ${camera.y} ${camera.w} ${camera.h}" aria-label="Stock and vector canvas" role="img">
    <defs><pattern id="minor-grid" width="${grid}" height="${grid}" patternUnits="userSpaceOnUse"><path d="M${grid} 0H0V${grid}" fill="none" stroke="#dce5e5" stroke-width="0.65" vector-effect="non-scaling-stroke"/></pattern>
    <pattern id="major-grid" width="${snap}" height="${snap}" patternUnits="userSpaceOnUse"><rect width="${snap}" height="${snap}" fill="url(#minor-grid)"/><path d="M${snap} 0H0V${snap}" fill="none" stroke="#c6d5d6" stroke-width="0.75" vector-effect="non-scaling-stroke"/></pattern>
    <pattern id="keep-out" width="4" height="4" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="4" height="4" fill="#fff4ed"/><path d="M0 0v4" stroke="#dd835f" stroke-width="1"/></pattern>
    </defs>
    <rect class="stock-shadow" x="0" y="${-stock.height}" width="${stock.width}" height="${stock.height}" rx="1.1" fill="#fbfdfd"/>
    <rect class="stock-border" x="0" y="${-stock.height}" width="${stock.width}" height="${stock.height}" fill="url(#major-grid)"/>
    <text class="axis-word" x="${stock.width}" y="${Math.max(extent * 0.055, 1)}" text-anchor="end" style="font-size:${extent * 0.022}px">X / mm</text>
    <text class="axis-word" x="${-extent * 0.055}" y="${-stock.height - extent * 0.035}" style="font-size:${extent * 0.022}px">${project.rotary ? 'WRAP / mm' : 'Y / mm'}</text>
    <g class="axis-ticks" style="font-size:${extent * 0.02}px">
      ${labelsX.slice(1).map(t => `<text x="${t}" y="${extent * 0.032}" text-anchor="middle">${round(out(t, stock.width) - x, 1)}</text>`).join('')}
      ${labelsY.slice(1).map(t => `<text x="${-extent * 0.025}" y="${-t + extent * 0.007}" text-anchor="end">${round(out(t, stock.height) + y, 1)}</text>`).join('')}
    </g>
    <g class="stock-origin"><path d="M${x} ${y - extent * 0.037} V${y} H${x + extent * 0.037}"/><circle cx="${x}" cy="${y}" r="${extent * 0.008}"/><text x="${x - extent * 0.008}" y="${y + extent * 0.032}" style="font-size:${extent * 0.02}px" text-anchor="end">0,0</text></g>
    ${region ? (regionPath ? `<path class="relief-margin" d="${regionPath}" fill-rule="evenodd"><title>Tool center boundary</title></path>` :
      `<rect class="relief-margin" x="${region.left}" y="${-region.top}" width="${region.width}" height="${region.height}"><title>Tool center boundary</title></rect>`) : ''}
    ${relief ? `<rect class="relief-footprint" x="${relief.left}" y="${-relief.top}" width="${relief.width}" height="${relief.height}"><title>${h(project.relief.name)}</title></rect>
      ${showPaths ? '' : `<text class="relief-title" x="${relief.left + relief.width / 2}" y="${-relief.top + relief.height * 0.51}" style="font-size:${Math.min(extent * 0.028, relief.width * 0.08)}px" text-anchor="middle">${h(project.relief.name.slice(0, 28))}</text>`}` : ''}
    ${project.clamps.map(c => `<rect class="clamp" x="${c.x}" y="${-c.y - c.height}" width="${c.width}" height="${c.height}" fill="url(#keep-out)"><title>${h(c.name)} (${c.z} mm high)</title></rect>`).join('')}
    <g id="vectors" class="${showPaths ? 'underlay' : ''}">${project.shapes.map(v => {
      const isSelected = selected.includes(v.id);
      const named = ['tray', 'recess'].includes(v.id);
      const d = pathData(v.points, v.closed);
      return `<g data-vector="${h(v.id)}" class="vector ${isSelected ? 'chosen' : ''} ${named ? 'frame-vector' : ''}">
        <path class="geometry" d="${d}"/>${state.page !== 'preview' && state.page !== 'export' ? `<path class="hit" d="${d}"><title>${h(v.name)}</title></path>` : ''}</g>`;
    }).join('')}</g>
    <g id="path-layer" class="path-layer">${pathsMarkup}</g><g id="rapid-layer">${rapidMarkup}</g>
    <g id="draft-layer">${draftMarkup}</g>
  </svg>`;
}

export function dialogBody(kind, state, data = {}) {
  const { project } = state;
  if (kind === 'text') {
    const { item } = data;
    const outlined = project.shapes.some(v => v.textId === item.id);
    return { title: 'Edit live text', description: `The source font is ${item.font}. Review placement and lettering before cutting.`,
      body: `${field('Text content', `<textarea data-field="text.text" maxlength="${MAX_TEXT_LENGTH}" rows="3">${h(item.text)}</textarea>`)}
        <div class="fields grid2">${num('Baseline X', 'text.x', item.x)}${num('Baseline Y', 'text.y', item.y)}
        ${num('Cap height', 'text.height', item.height)}${num('Angle', 'text.angle', item.angle, '°')}</div>
        ${field('Outline font (.ttf or .otf)', '<input id="outline-font" type="file" accept=".ttf,.otf">')}
        <p class="dialog-description">Choose the source font or a substitute. OpenRoute reads the font locally and saves the resulting contours.</p>
        <p id="text-error" class="dialog-description" role="alert"></p>
        <div class="dialog-footer">${button('close-dialog', 'Cancel', '', 'outline')}
          ${outlined ? button(`select-text-outlines:${h(item.id)}`, 'Select outlines', '', 'outline') : button('save-text', 'Save text', '', 'outline')}
          ${button('outline-text', 'Generate outlines', 'check', 'primary')}</div>` };
  }
  if (kind === 'crv') {
    const { material, filename, product, version, previewUrl, preview3dUrl, editable, editableText, hasVectors, hasStoredToolpaths, savedToolpaths, toolpathDrafts } = data;
    const contours = editable?.shapes.length ?? 0;
    const liveText = editable?.liveText ?? [];
    const canImportDrawing = contours || editableText?.length;
    const draftKinds = toolpathDrafts?.every(draft => draft.operation === 'profile') ? 'profile' : 'toolpath';
    return { title: 'Vectric project inspection', description: `${filename} · ${product} ${version}`,
      body: `${previewUrl ? `<img class="crv-preview" src="${h(previewUrl)}" alt="Embedded Vectric drawing preview">` : '<p class="dialog-description">This project has no supported embedded preview.</p>'}
        ${preview3dUrl ? `<details class="crv-records"><summary>3D preview</summary>
          <img class="crv-preview" src="${h(preview3dUrl)}" alt="Embedded Vectric 3D preview"></details>` : ''}
        ${material ? `<div class="crv-dimensions" aria-label="Source stock dimensions">
          <div><span>Width</span><strong>${round(material.width)} mm</strong></div>
          <div><span>Length</span><strong>${round(material.height)} mm</strong></div>
          <div><span>Thickness</span><strong>${round(material.thickness)} mm</strong></div>
        </div>` : '<p class="dialog-description">The source material record is outside the verified stock layouts.</p>'}
        <p class="dialog-description">${contours ? `${contours} editable ${contours === 1 ? 'contour' : 'contours'} available.${editable.skipped ? ` ${editable.skipped} source ${editableText?.length ? `${editable.skipped === 1 ? 'object needs' : 'objects need'} text conversion or separate vector transfer.` : `${editable.skipped === 1 ? 'object requires' : 'objects require'} SVG or DXF transfer.`}` : ''}` : hasVectors ? 'No editable contours recovered. Export SVG or DXF from Vectric to transfer vectors.' : 'The project contains no supported vector stream.'}${hasStoredToolpaths && !savedToolpaths?.length ? ' Recreate saved toolpaths in OpenRoute.' : ''}</p>
        ${editableText?.length ? `<p class="dialog-description">${editableText.length} editable text blocks. Generate outlines from the Text panel.</p>` : ''}
        ${liveText.length ? `<details class="crv-records"><summary>Live text (${liveText.length})</summary><ul>${liveText.map(item =>
          `<li>${h(item.text)} <small>${h(item.font)} · ${h(item.layer)}</small></li>`).join('')}</ul></details>` : ''}
        ${savedToolpaths?.length ? `<details class="crv-records"><summary>Saved toolpaths (${savedToolpaths.length})</summary><ol>${savedToolpaths.map(item =>
          `<li>${item.folder?.length ? `<small>${h(item.folder.join(' / '))} / </small>` : ''}${h(item.name)}${item.kind ? ` <small>${h(item.kind)}${item.cutDepth !== undefined ? ` · ${round(item.cutDepth)} mm cut depth` : ''}</small>` : ''}
            ${item.tool ? `<small>${h(item.tool.name)} · ${round(item.tool.diameter)} mm${item.tool.feed === null ? ' · Feed units unverified' : ''}</small>` : ''}</li>`).join('')}</ol></details>` : ''}
        ${toolpathDrafts?.length ? `<label class="check-control"><input type="checkbox" data-field="crv.drafts"><span>Include disabled ${draftKinds} drafts (${toolpathDrafts.length})</span></label>
          <p class="dialog-description">Choose cutters and review the settings and preview before exporting. OpenRoute generates fresh motion.</p>` : ''}
        ${savedToolpaths?.some(item => item.tool) ? '<label class="check-control"><input type="checkbox" data-field="crv.cutters"><span>Keep all recovered cutters</span></label>' : ''}
        <div class="dialog-footer">${button('close-dialog', 'Close', '', 'outline')}
        ${button('crv-stock', 'Start job with this stock', 'layers', canImportDrawing ? 'outline' : 'primary', material ? '' : 'disabled')}
        ${canImportDrawing ? button('crv-contours', contours ? 'Import editable contours' : 'Import editable text', '', 'primary') : ''}</div>` };
  }
  if (kind === 'nesting') {
    const { layout, options } = data;
    const { width, height } = project.stock;
    const paths = (vectors, color) => vectors.map(vector =>
      `<path d="${pathData(vector.points, vector.closed)}" stroke="${color}"><title>${h(vector.name)}</title></path>`).join('');
    const stock = layout ? `<svg class="nesting-preview" viewBox="0 ${-height} ${width} ${height}" role="img" aria-label="Nested part layout">
      <rect x="0" y="${-height}" width="${width}" height="${height}"/>
      ${paths(layout.fixed, '#80958d')}${paths(layout.preview, '#167259')}</svg>
      <p class="nesting-result">${layout.placed} of ${layout.total} parts placed.${layout.missing.length ? ` Unplaced: ${h([...new Set(layout.missing)].join(', '))}.` : ''}</p>` : '';
    return { title: 'Nest parts', description: 'Lay out the selected outlines on this sheet. Vectors inside each part move with it.',
      body: `<div class="fields grid2">${num('Part spacing', 'nesting.gap', options.gap)}
        ${num('Stock border', 'nesting.border', options.border)}
        ${num('Copies per part', 'nesting.copies', options.copies, '')}
        ${select('Rotation increment', 'nesting.rotation', String(options.rotation), [['0', 'None'], ['90', '90°'], ['45', '45°'], ['30', '30°'], ['15', '15°']])}</div>
        <label class="check-control"><input data-field="nesting.useHoles" type="checkbox" ${options.useHoles ? 'checked' : ''}><span>Place parts inside selected holes</span></label>
        <div id="nest-preview" ${layout ? '' : 'hidden'}>${stock}</div>
        <div class="dialog-footer">${button('calculate-nesting', 'Calculate layout', '', 'outline')}
          ${button('apply-nesting', 'Apply layout', 'check', 'primary', layout?.result ? '' : 'disabled')}</div>` };
  }
  if (kind === 'rotary') {
    const r = data.item;
    return { title: 'A-axis rotary setup', description: 'Configure a cylindrical blank with its rotary axis parallel to X. Export uses LinuxCNC or Mach3 Mill with non-wrapping absolute A.',
      body: `<div class="fields grid2">${num('Blank diameter', 'rotary.diameter', r.diameter)}
        ${num('A travel from seam', 'rotary.maxAngle', r.maxAngle, '°')}
        ${num('Maximum A cutting rate', 'rotary.maxAngularFeed', r.maxAngularFeed, '°/min')}
        ${select('Wrap direction', 'rotary.direction', r.direction, [['positive', 'Positive A'], ['negative', 'Negative A']])}</div>
        <p class="dialog-description">Current wrap length ${round(circumference(r), 2)} mm. Set the usable axial length between fixtures in Job setup.</p>
        ${project.rotary ? button('disable-rotary', 'Return to flat job', '', 'outline') : ''}` };
  }
  if (kind === 'settings') {
    const m = project.machine;
    return { title: 'Machine setup', description: 'Set the usable work envelope with the chosen stock, fixture and work zero. Design values remain in millimeters.',
      body: `<div class="fields grid2">${select('Post processor', 'machine.post', m.post, MACHINE_TYPES.map(p => [p.id, p.label]))}
        ${select('G-code units', 'machine.units', m.units, [['mm', 'Millimeters'], ['in', 'Inches']])}</div>
        <div class="fields grid2">${num('Usable X', 'machine.width', m.width)}${num('Usable Y', 'machine.height', m.height)}
        ${num('Z below stock top', 'machine.depth', m.depth)}${num('Z above stock top', 'machine.clearance', m.clearance)}
        ${num('Maximum feed', 'machine.maxFeed', m.maxFeed, 'mm/min')}${num('Maximum spindle speed', 'machine.maxRPM', m.maxRPM, 'rpm')}</div>
        ${select('Spindle control', 'machine.spindle', m.spindle, [['manual', 'Manually switched'], ['controlled', 'Controlled by G-code']])}
        ${num('Controlled spindle start delay', 'machine.spinUp', m.spinUp, 's')}
        ${MACHINE_TYPES.filter(post => post.dwellSetting).map(({ id, dwellSetting, dwellLabel }) => `<div data-post-dwell="${id}" ${m.post === id ? '' : 'hidden'}>
          ${select(`${dwellLabel} G04 dwell units`, `machine.${dwellSetting}`, m[dwellSetting], [['s', 'Seconds'], ['ms', 'Milliseconds']])}
        </div>`).join('')}` };
  }
  if (kind === 'tool') {
    const t = data.item, p = 'tool.';
    const description = t.feed === null || t.plunge === null
      ? 'Enter cut and plunge feeds in millimeters per minute. The source feed units could not be verified.'
      : 'Feed, plunge, stepdown and stepover values apply wherever this tool is used.';
    return { title: 'Tool settings', description,
      body: `${input('Tool name', p + 'name', t.name)}${select('Type', p + 'kind', t.kind, [['flat', 'Flat end mill'], ['ball', 'Ball nose'], ['vbit', 'V-bit'], ['drill', 'Drill']])}
      <div class="fields grid2">${num('Diameter', p + 'diameter', t.diameter)}${num('V-bit included angle', p + 'angle', t.angle, '°', t.kind !== 'vbit')}
      ${input('Cut feed', p + 'feed', t.feed ?? '', { number: true, unit: 'mm/min' })}
      ${input('Plunge feed', p + 'plunge', t.plunge ?? '', { number: true, unit: 'mm/min' })}
      ${num('Stepdown', p + 'stepdown', t.stepdown)}${num('Stepover', p + 'stepover', t.stepover)}
      ${num('Spindle speed', p + 'rpm', t.rpm, 'rpm')}</div>${button('delete-tool', 'Delete tool', 'trash-2', 'outline')}` };
  }
  if (kind === 'clamp') {
    const c = data.item, p = 'clamp.';
    return { title: 'Keep-out settings', description: 'Enter the clamp’s footprint from the stock’s lower-left corner. Height is measured from the stock top.',
      body: `${input('Name', p + 'name', c.name)}<div class="fields grid2">${num('Left X', p + 'x', c.x)}${num('Bottom Y', p + 'y', c.y)}
        ${num('Width', p + 'width', c.width)}${num('Length', p + 'height', c.height)}${num('Height above stock', p + 'z', c.z)}</div>` };
  }
  if (kind === 'operation') {
    const choices = Object.entries(OPERATIONS).filter(([key]) => usesRelief(key) ? project.relief :
      project.shapes.length && (!project.rotary || key === 'engrave'));
    const note = project.shapes.length && !data.count ? '<p class="modal-note">Select and assign vectors for a 2D toolpath. A 3D toolpath uses the imported relief.</p>' : '';
    return { title: 'Add a toolpath', description: 'Choose a cutting strategy for your vectors or relief.',
      body: `${note}<div class="strategy-list">${choices.map(([key, o]) =>
        `<button type="button" data-action="create-operation:${key}" class="strategy"><div class="strategy-icon" style="color:${o.color}">${icon(opsIcon[key])}</div><span><strong>${o.label}</strong><small>${o.description}</small></span>${icon('chevron-right')}</button>`).join('')}</div>` };
  }
  if (kind === 'new') return { title: 'Start a project', description: 'Starting a new job replaces the active draft. Use Save project to make a portable copy.',
    body: `<div class="fields grid2">${button('blank-project', 'Blank job', 'plus', 'primary wide')}${button('demo-project', 'Sample tray', 'layers', 'outline wide')}
      ${button('relief-demo-project', 'Sample relief', 'box', 'outline wide')}
      ${button('rotary-demo-project', 'Sample rotary', 'axis-3d', 'outline wide')}
      ${button('rotary-relief-demo-project', 'Sample rotary relief', 'axis-3d', 'outline wide')}</div>` };
  if (kind === 'review') {
    const selected = data.files[data.fileIndex];
    const layouts = [['separate', 'One file per toolpath'], ['combined', 'Combine adjacent toolpaths with the same tool']];
    const { post } = project.machine;
    const sizeNote = post === 'centroid' && data.files.some(file => file.text.length > 50000)
      ? '<p class="dialog-description">One or more files are larger than 50 kB. Check your CNC12 edition’s mill program size limit.</p>' : '';
    return { title: 'Review machine files', description: `Confirm G54, tool, workholding, spindle and Z clearance in the controller. ${offsetInstruction(post)} ${project.rotary ? 'Verify non-wrapping A, the seam, cylinder centerline and crown. ' : ''}${toolLengthInstruction(post)}`,
      body: `${data.canCombine ? select('Program layout', 'review.layout', data.layout, layouts) : ''}
        ${select('Toolpath file', 'review.file', String(data.fileIndex), data.files.map((f, index) => [String(index), f.name]))}
        ${sizeNote}
        <pre class="gcode" tabindex="0" aria-label="Generated G-code">${h(selected.text)}</pre>
        <label class="check-control"><input data-field="review.approved" type="checkbox" ${data.approved ? 'checked' : ''}><span>I checked these job settings for my machine.</span></label>
        ${button('download-gcode', 'Download selected file', 'arrow-down-to-line', 'primary wide', data.approved ? '' : 'disabled')}` };
  }
  if (kind === 'open-project') return { title: 'Open saved project', description: `Open “${data.project.name}” as the active draft.`,
    body: `<div class="fields grid2">${button('confirm-open-project', 'Open project', 'folder-open', 'primary wide')}${button('close-dialog', 'Cancel', '', 'outline wide')}</div>` };

  return { title: 'Using OpenRoute', description: 'Start with your stock, then draw or import vectors and assign a cutting strategy.',
    body: `<ol class="help-list"><li><strong>Design</strong><span>Draw or import SVG and DXF vectors. Open an STL under 3D relief to adjust its placement and size.</span></li>
      <li><strong>Toolpaths</strong><span>Select one or more vectors, choose a strategy, and check tools, feeds, depths and cut order.</span></li>
      <li><strong>Preview</strong><span>Play through cutter motion or inspect the approximate 3D stock.</span></li>
      <li><strong>Export</strong><span>Choose a post processor, review the G-code, and save the numbered files for transfer to your controller.</span></li></ol>
      <div class="shortcut-list"><kbd>V</kbd> Select <kbd>R</kbd> Rectangle <kbd>C</kbd> Circle <kbd>L</kbd> Line <kbd>P</kbd> Polygon <kbd>H</kbd> Pan <kbd>Esc</kbd> Cancel</div>` };
}
