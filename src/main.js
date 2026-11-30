import '@fontsource-variable/manrope';
import '@fontsource-variable/space-grotesk';
import './style.css';
import morphdom from 'morphdom';
import { bounds, dist, pathData, pt, rectangle, round } from './geometry.js';
import { demoProject, drawingShape, encodeProject, id, makeOperation, newProject, OPERATIONS, reliefDemoProject, rotaryDemoProject, rotaryReliefDemoProject, shape, usesRelief, validateProject } from './project.js';
import { planJob } from './cam.js';
import { canCombineToolpaths, outputFiles } from './post.js';
import { nestProject } from './nesting/layout.js';
import { MAX_CFB_BYTES } from './crv/compound.js';
import { inspectCrv } from './crv/inspect.js';
import { MAX_FONT_BYTES, outlineText, readOutlineFont } from './text/outlines.js';
import { angleAt, defaultRotary, rotaryTravel, workStock } from './rotary/setup.js';
import { drawRotary } from './rotary/preview.js';
import { importStl, modelBounds } from './relief/model.js';
import { exportSvg, importFile, MAX_FILE_BYTES } from './exchange.js';
import { drawModel, drawStock, simulationMoves } from './preview.js';
import { button, dialogBody, escapeHtml, scene, shell } from './ui.js';

const STORAGE = 'openroute.project.v1';
const app = document.querySelector('#app');
const filePicker = document.querySelector('#file-picker');
const dialog = document.querySelector('#dialog');
const toast = document.querySelector('#toast');
const state = {
  project: loadProject(), past: [], undone: [], selected: [], saved: true,
  page: 'design', designTab: 'job', camTab: 'operations', mode: 'select',
  operationId: null, camera: null, gesture: null, polygon: [], polygonPoint: null,
  fraction: 1, view: 'paths', showRapids: false, playing: false, modal: null,
};
let clock = 0, playFrame = 0, toastTimer = 0;
let stageMode = null, lastPaint = 0;
const updatePlan = () => { state.plan = planJob(state.project); state.segments = simulationMoves(state.plan); };

function loadProject() {
  try {
    const value = localStorage.getItem(STORAGE);
    if (value) return validateProject(JSON.parse(value));
  } catch {
    queueMicrotask(() => message('The previous local draft could not be opened. The sample job is available below.'));
  }
  return demoProject();
}

function persist() {
  try {
    localStorage.setItem(STORAGE, JSON.stringify(state.project));
    state.saved = true;
  } catch {
    state.saved = false;
  }
}

function message(text) {
  clearTimeout(toastTimer);
  toast.textContent = text;
  toast.hidden = false;
  toastTimer = setTimeout(() => { toast.hidden = true; }, 6000);
}

function fitCamera() {
  const { shapes, relief } = state.project;
  const stock = workStock(state.project);
  const points = [pt(0, 0), pt(stock.width, stock.height), ...shapes.flatMap(s => s.points)];
  if (relief) {
    const b = modelBounds(relief);
    points.push(pt(b.left, b.bottom), pt(b.right, b.top));
  }
  const b = bounds(points);
  const gap = Math.max(stock.width, stock.height, b.width, b.height) * 0.115;
  state.camera = { x: b.left - gap, y: -b.top - gap, w: b.width + 2 * gap, h: b.height + 2 * gap, zoom: 1 };
}

function render() {
  const next = document.createElement('div');
  next.innerHTML = shell(state);
  const oldStage = app.querySelector('#stage');
  morphdom(app, next, {
    childrenOnly: true,
    onBeforeElChildrenUpdated(from) { return from.id !== 'stage'; },
  });
  if (oldStage !== app.querySelector('#stage')) bindStage();
  stageMode = null;
  paintStage(true);
}

function update(project, options = {}) {
  const parsed = validateProject(project);
  if (JSON.stringify(parsed) === JSON.stringify(state.project)) return;
  state.past.push(state.project);
  if (state.past.length > 45) state.past.shift();
  const meshes = new Set([parsed.relief?.facets]);
  let facetCount = parsed.relief?.facets.length ?? 0;
  for (let i = state.past.length - 1; i >= 0; i--) {
    const mesh = state.past[i].relief?.facets;
    if (!mesh || meshes.has(mesh)) continue;
    meshes.add(mesh);
    facetCount += mesh.length;
    if (facetCount > 60000) {
      state.past.splice(0, i + 1);
      break;
    }
  }
  state.undone = [];
  replace(parsed, options);
}

function replace(project, { fit = false } = {}) {
  stopPlayback();
  state.project = project;
  state.selected = state.selected.filter(key => project.shapes.some(s => s.id === key));
  if (!project.operations.some(o => o.id === state.operationId)) state.operationId = project.operations[0]?.id ?? null;
  state.fraction = 1;
  if ((!project.relief && state.view === 'model') || (!project.rotary && state.view === 'rotary') ||
      (project.rotary && state.view === 'stock')) state.view = 'paths';
  if (fit) fitCamera();
  updatePlan();
  persist();
  render();
}

function changeProject(project) {
  state.page = 'design';
  state.mode = 'select';
  state.designTab = project.texts?.length ? 'text' : project.relief ? 'relief' : 'job';
  state.selected = [];
  state.polygon = [];
  closeDialog();
  update(project, { fit: true });
  render();
}

function download(name, value, type) {
  const url = URL.createObjectURL(new Blob([value], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const filename = () => state.project.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'openroute-job';

function openDialog(kind, data = {}) {
  clearModal();
  state.modal = { kind, data };
  renderDialog();
  if (!dialog.open) dialog.showModal();
}

function clearModal() {
  const url = state.modal?.data.previewUrl;
  if (url) URL.revokeObjectURL(url);
  state.modal = null;
}

function closeDialog() {
  if (dialog.open) dialog.close();
  clearModal();
}

function renderDialog() {
  const { kind, data } = state.modal;
  const { title, description, body } = dialogBody(kind, state, data);
  const editable = ['settings', 'tool', 'clamp', 'rotary'].includes(kind);
  dialog.innerHTML = `<div class="dialog-header"><h2 id="dialog-title">${title}</h2>
    ${button('close-dialog', '', 'x', 'icon-button', 'aria-label="Close dialog" title="Close dialog"')}</div>
    <p class="dialog-description">${escapeHtml(description)}</p>${body}
    ${editable ? `<div class="dialog-footer">${button('close-dialog', 'Cancel', '', 'outline')}${button('apply-dialog', 'Apply settings', 'check', 'primary')}</div>` : ''}`;
}

dialog.addEventListener('close', () => {
  if (!dialog.open) clearModal();
});

function editableProject() {
  const { relief, ...rest } = state.project;
  return { ...structuredClone(rest), relief };
}

function applyModal() {
  const { kind, data } = state.modal;
  const key = kind === 'settings' ? 'machine' : kind;
  const fields = [...dialog.querySelectorAll(`[data-field^="${key}."]`)];
  const patch = Object.fromEntries(fields.map(el => [el.dataset.field.split('.')[1], valueOfField(el)]));
  const project = editableProject();
  if (key === 'machine') Object.assign(project.machine, patch);
  else if (key === 'rotary') project.rotary = patch;
  else {
    const list = key === 'tool' ? project.tools : project.clamps;
    const existing = list.find(item => item.id === data.item.id);
    if (existing) Object.assign(existing, patch);
    else list.push({ ...data.item, ...patch });
  }
  update(project, { fit: key === 'rotary' });
  closeDialog();
  message('Settings saved.');
}

async function saveText(generate) {
  const { modal, project } = state;
  if (modal?.kind !== 'text') return;
  const submit = [...dialog.querySelectorAll('[data-action="outline-text"], [data-action="save-text"]')];
  const error = dialog.querySelector('#text-error');
  submit.forEach(button => { button.disabled = true; });
  error.textContent = '';
  try {
    const fields = [...dialog.querySelectorAll('[data-field^="text."]')];
    const patch = Object.fromEntries(fields.map(el => [el.dataset.field.split('.')[1], valueOfField(el)]));
    const item = { ...modal.data.item, ...patch };
    const existing = project.texts.find(text => text.id === item.id);
    const shapes = project.shapes.filter(vector => vector.textId !== item.id);
    const replaced = new Set(project.shapes.filter(vector => vector.textId === item.id).map(vector => vector.id));
    if (replaced.size && !generate) throw new Error('Choose an outline font to regenerate this text.');
    let vectors = [];
    const next = { ...project, texts: project.texts.map(text => text === existing ? item : text), shapes };
    validateProject(next);
    if (generate) {
      const fontFile = dialog.querySelector('#outline-font').files[0];
      if (!fontFile) throw new Error('Choose a TTF or OTF outline font.');
      if (fontFile.size > MAX_FONT_BYTES) throw new Error('Choose a TTF or OTF font under 8 MiB.');
      const buffer = await fontFile.arrayBuffer();
      if (modal !== state.modal || project !== state.project) return;
      const font = readOutlineFont(buffer);
      const family = (font.getEnglishName('fontFamily') ?? fontFile.name).replace(/[\x00-\x1f]/g, ' ').trim();
      item.renderFont = family.slice(0, 100) || 'Local font';
      vectors = outlineText(item, font);
      next.shapes = [...shapes, ...vectors];
      next.operations = project.operations.map(o => o.shapeIds.some(id => replaced.has(id))
        ? { ...o, enabled: false, shapeIds: o.shapeIds.filter(id => !replaced.has(id)) } : o);
    }
    update(next, { fit: generate });
    closeDialog();
    if (vectors.length) {
      state.selected = vectors.map(v => v.id);
      render();
    }
    message(vectors.length ? `Generated ${vectors.length} text outlines. Review any affected toolpaths.` : 'Text saved.');
  } catch (failure) {
    error.textContent = failure.message;
  } finally {
    submit.forEach(button => { button.disabled = false; });
  }
}

function selectVector(key, extend) {
  if (extend) state.selected = state.selected.includes(key) ? state.selected.filter(item => item !== key) : [...state.selected, key];
  else state.selected = [key];
}

function changeCamera(scale, anchor) {
  const c = state.camera;
  const zoom = Math.min(12, Math.max(0.18, c.zoom * scale));
  scale = zoom / c.zoom;
  const center = anchor ?? pt(c.x + c.w / 2, c.y + c.h / 2);
  state.camera = { x: center.x + (c.x - center.x) / scale, y: center.y + (c.y - center.y) / scale, w: c.w / scale, h: c.h / scale, zoom };
  const svg = app.querySelector('#drawing');
  if (svg) svg.setAttribute('viewBox', `${state.camera.x} ${state.camera.y} ${state.camera.w} ${state.camera.h}`);
  app.querySelector('#zoom-display').textContent = `${Math.round(zoom * 100)}%`;
}

function action(command, event) {
  const splitAt = command.indexOf(':');
  const name = splitAt < 0 ? command : command.slice(0, splitAt);
  const argument = splitAt < 0 ? '' : command.slice(splitAt + 1);
  const project = state.project;
  const operation = project.operations.find(o => o.id === state.operationId);
  switch (name) {
    case 'new': openDialog('new'); return;
    case 'blank-project': changeProject(newProject()); return;
    case 'demo-project': changeProject(demoProject()); return;
    case 'rotary-demo-project': changeProject(rotaryDemoProject()); return;
    case 'rotary-relief-demo-project': changeProject(rotaryReliefDemoProject()); return;
    case 'rotary-setup': openDialog('rotary', { item: project.rotary ?? { ...defaultRotary } }); return;
    case 'disable-rotary': update({ ...project, rotary: null }, { fit: true }); closeDialog(); return;
    case 'relief-demo-project': changeProject(reliefDemoProject()); return;
    case 'remove-relief': update({ ...project, relief: null }); return;
    case 'preview-model':
      state.page = 'preview';
      state.view = 'model';
      state.mode = 'select';
      render();
      return;
    case 'crv-stock':
    case 'crv-contours': {
      const { material, editable, editableText, filename, profileDrafts, includeProfiles } = state.modal.data;
      const contours = name === 'crv-contours' ? editable?.shapes : [];
      if (!material || !contours) return;
      const job = newProject();
      job.name = filename.replace(/\.crv$/i, '').replace(/[\x00-\x1f]/g, ' ').trim().slice(0, 100) || 'Vectric import';
      const { width, height, thickness } = material;
      job.stock = { ...job.stock, width, height, thickness };
      job.shapes = contours.map(vector => ({ ...shape(vector.name, vector.points, vector.closed),
        ...(vector.sourceGroup ? { sourceGroup: vector.sourceGroup } : {}) }));
      if (name === 'crv-contours') job.texts = editableText.map(source => {
        const { placement } = source;
        const usable = placement && placement.x >= -10000 && placement.x <= 20000 &&
          placement.y >= -10000 && placement.y <= 20000 && placement.height >= 0.1 && placement.height <= 10000;
        return { id: id(), text: source.text, font: source.font, ...(usable ? placement : {
          x: width * 0.1, y: height * 0.2, height: Math.max(0.1, Math.min(15, height * 0.2)), angle: 0,
        }) };
      });
      if (name === 'crv-contours' && includeProfiles) {
        const ids = new Map(contours.map((vector, index) => [vector.originalId, job.shapes[index].id]));
        job.operations = profileDrafts.map(source => {
          const { selection, ...profile } = source.profile;
          return { ...makeOperation('profile', selection.map(id => ids.get(id)), job), ...profile,
            name: source.name.slice(0, 100), startDepth: source.startDepth, depth: source.cutDepth, enabled: false };
        });
      }
      changeProject(job);
      message(job.texts.length ? `Imported ${contours.length} contours and ${job.texts.length} editable text blocks.` :
        job.operations.length ? `Imported ${contours.length} contours with ${job.operations.length} disabled profile drafts.` :
        contours.length ? `Imported ${contours.length} editable contours. Add toolpaths to prepare this job for cutting.` :
        'Started a blank job with the Vectric stock dimensions.');
      return;
    }
    case 'confirm-open-project': changeProject(state.modal.data.project); message('Project opened.'); return;
    case 'close-dialog': closeDialog(); return;
    case 'settings': openDialog('settings'); return;
    case 'help': openDialog('help'); return;
    case 'open': filePicker.click(); return;
    case 'nesting':
      openDialog('nesting', { base: project, selection: state.selected.slice(),
        options: { gap: 4, border: 4, copies: 1, rotation: 90, useHoles: false }, layout: null });
      return;
    case 'calculate-nesting': {
      const data = state.modal.data;
      if (data.base !== project) throw new Error('The active job changed. Reopen nesting to calculate a new layout.');
      const fields = [...dialog.querySelectorAll('[data-field^="nesting."]')];
      data.options = Object.fromEntries(fields.map(el => [el.dataset.field.split('.')[1], valueOfField(el)]));
      data.options.rotation = Number(data.options.rotation);
      data.layout = nestProject(project, data.selection, data.options);
      renderDialog();
      return;
    }
    case 'apply-nesting': {
      const { layout, base } = state.modal.data;
      if (base !== project || !layout?.result) throw new Error('Calculate a complete layout for the current job first.');
      state.selected = layout.preview.map(vector => vector.id);
      update(layout.result, { fit: true });
      closeDialog();
      message(`Nested ${layout.placed} parts.`);
      return;
    }
    case 'save': download(`${filename()}.oroute`, encodeProject(project), 'application/json'); message('Project file saved.'); return;
    case 'save-svg': download(`${filename()}.svg`, exportSvg(project), 'image/svg+xml'); return;
    case 'apply-dialog': applyModal(); return;
    case 'edit-text': openDialog('text', { item: project.texts.find(t => t.id === argument) }); return;
    case 'outline-text': void saveText(true); return;
    case 'save-text': void saveText(false); return;
    case 'select-text-outlines':
      state.selected = project.shapes.filter(vector => vector.textId === argument).map(vector => vector.id);
      state.designTab = 'vectors';
      closeDialog();
      render();
      return;
    case 'page':
      stopPlayback();
      state.page = argument;
      state.mode = 'select';
      state.polygon = [];
      state.polygonPoint = null;
      render();
      app.querySelector('[aria-current="step"]')?.focus({ preventScroll: true });
      return;
    case 'tab':
      if (state.page === 'design') state.designTab = argument;
      else state.camTab = argument;
      render();
      return;
    case 'view':
      stopPlayback();
      state.view = argument;
      render();
      return;
    case 'mode':
      state.mode = argument;
      state.polygon = [];
      state.polygonPoint = null;
      render();
      return;
    case 'fit': fitCamera(); if (['stock', 'model', 'rotary'].includes(stageMode)) paintStage(true); else changeCamera(1); return;
    case 'zoom-in': changeCamera(1.22); return;
    case 'zoom-out': changeCamera(1 / 1.22); return;
    case 'shape': selectVector(argument, event?.shiftKey); render(); return;
    case 'select-source-group':
      state.selected = project.shapes.filter(item => item.sourceGroup === argument).map(item => item.id);
      render();
      return;
    case 'select-all': state.selected = project.shapes.map(item => item.id); render(); return;
    case 'undo':
      if (state.past.length) {
        state.undone.push(project);
        replace(state.past.pop(), { fit: true });
      } return;
    case 'redo':
      if (state.undone.length) {
        state.past.push(project);
        replace(state.undone.pop(), { fit: true });
      } return;
    case 'duplicate': {
      const duplicates = project.shapes.filter(s => state.selected.includes(s.id)).map(s => shape(`${s.name.slice(0, 93)} copy`, s.points.map(p => pt(p.x + 5, p.y + 5)), s.closed));
      const next = { ...project, shapes: [...project.shapes, ...duplicates] };
      validateProject(next);
      state.selected = duplicates.map(s => s.id);
      update(next);
      return;
    }
    case 'delete-shape': {
      const remove = new Set(state.selected);
      if (project.shapes.some(v => v.textId && remove.has(v.id))) throw new Error('Change managed lettering in the Text panel, or duplicate its outlines to edit copies.');
      update({ ...project, shapes: project.shapes.filter(s => !remove.has(s.id)),
        operations: project.operations.map(o => ({ ...o, shapeIds: o.shapeIds.filter(key => !remove.has(key)) })) });
      return;
    }
    case 'operation':
      state.operationId = argument;
      state.selected = project.operations.find(o => o.id === argument)?.shapeIds.slice() ?? [];
      render();
      return;
    case 'add-operation': openDialog('operation', { count: state.selected.length }); return;
    case 'create-operation': {
      const next = makeOperation(argument, state.selected.slice(), project);
      const draft = { ...project, operations: [...project.operations, next] };
      validateProject(draft);
      state.operationId = next.id;
      update(draft);
      closeDialog();
      return;
    }
    case 'select-assigned': state.selected = operation.shapeIds.slice(); render(); return;
    case 'assign':
      if (usesRelief(operation.kind) && operation.boundary !== 'vectors') return;
      update({ ...project, operations: project.operations.map(o => o.id === operation.id ? { ...o, shapeIds: state.selected.slice() } : o) });
      return;
    case 'delete-operation':
      update({ ...project, operations: project.operations.filter(o => o.id !== operation.id) }); return;
    case 'reorder': {
      const operations = project.operations.slice();
      const index = operations.indexOf(operation), target = index + Number(argument);
      if (target < 0 || target >= operations.length) return;
      [operations[index], operations[target]] = [operations[target], operations[index]];
      update({ ...project, operations });
      return;
    }
    case 'edit-tool': openDialog('tool', { item: project.tools.find(t => t.id === argument) }); return;
    case 'add-tool': openDialog('tool', { item: { ...project.tools[0], id: id(), name: 'New tool' } }); return;
    case 'delete-tool': {
      const key = state.modal.data.item.id;
      if (project.operations.some(o => o.toolId === key)) throw new Error('Assign another tool to its operations before deleting this tool.');
      if (project.tools.some(t => t.id === key)) update({ ...project, tools: project.tools.filter(t => t.id !== key) });
      closeDialog();
      return;
    }
    case 'clamp': openDialog('clamp', { item: project.clamps.find(c => c.id === argument) }); return;
    case 'add-clamp': openDialog('clamp', { item: { id: id(), name: `Keep-out ${project.clamps.length + 1}`, x: 2, y: 2, width: 18, height: 10, z: 4 } }); return;
    case 'remove-clamp': update({ ...project, clamps: project.clamps.filter(c => c.id !== argument) }); return;
    case 'restart': stopPlayback(); setProgress(0); updatePlayButton(); return;
    case 'play': state.playing ? stopPlayback() : startPlayback(); updatePlayButton(); return;
    case 'review-export': {
      const plan = state.plan;
      openDialog('review', { plan, files: outputFiles(plan), canCombine: canCombineToolpaths(plan), layout: 'separate', fileIndex: 0, approved: false });
      return;
    }
    case 'download-gcode': {
      if (!state.modal.data.approved) return;
      const file = state.modal.data.files[state.modal.data.fileIndex];
      download(file.name, file.text, 'text/plain');
      message(`Saved ${file.name}`);
      return;
    }
  }
}

document.addEventListener('click', event => {
  const element = event.target.closest('button[data-action]');
  if (!element || element.disabled) return;
  try { action(element.dataset.action, event); } catch (error) { message(error.message); }
});

function valueOfField(element) {
  if (element.type === 'checkbox') return element.checked;
  if (element.type === 'number') {
    if (!element.value.trim() || !Number.isFinite(element.valueAsNumber)) throw new Error('Enter a valid number.');
    return element.valueAsNumber;
  }
  return element.value.trim();
}

document.addEventListener('change', event => {
  const element = event.target;
  const field = element.dataset.field;
  if (!field) return;
  try {
    if (dialog.contains(element) && field === 'crv.drafts') {
      state.modal.data.includeProfiles = element.checked;
      return;
    }
    if (dialog.contains(element) && field.startsWith('nesting.')) {
      state.modal.data.layout = null;
      dialog.querySelector('#nest-preview').hidden = true;
      dialog.querySelector('[data-action="apply-nesting"]').disabled = true;
      return;
    }
    const value = valueOfField(element);
    if (dialog.contains(element)) {
      if (field.startsWith('review.')) {
        const data = state.modal.data;
        if (field === 'review.layout') {
          const files = outputFiles(data.plan, { combineAdjacent: value === 'combined' });
          Object.assign(data, { files, layout: value, fileIndex: 0, approved: false });
          renderDialog();
          dialog.querySelector('[data-field="review.layout"]').focus();
        } else if (field === 'review.file') {
          data.fileIndex = Number(value);
          dialog.querySelector('pre').textContent = data.files[data.fileIndex].text;
        } else {
          data.approved = value;
          dialog.querySelector('[data-action="download-gcode"]').disabled = !value;
        }
      } else if (field === 'machine.post') {
        for (const setting of dialog.querySelectorAll('[data-post-dwell]')) setting.hidden = setting.dataset.postDwell !== value;
      } else if (field === 'tool.kind') {
        dialog.querySelector('[data-field="tool.angle"]').disabled = value !== 'vbit';
      }
      return;
    }
    if (field === 'showRapids') {
      state.showRapids = value;
      paintStage();
      return;
    }
    const project = editableProject();
    const [group, key] = field.split('.');
    if (group === 'name') project.name = value;
    else if (group === 'stock') project.stock[key] = value;
    else if (group === 'relief') project.relief = { ...project.relief, [key]: value };
    else if (group === 'operation') {
      const active = project.operations.find(o => o.id === state.operationId);
      active[key] = value;
      if (key === 'boundary' && value === 'vectors' && !active.shapeIds.length) active.shapeIds = state.selected.slice();
    }
    else if (group === 'shape') {
      const item = project.shapes.find(s => s.id === state.selected[0]);
      if (key === 'name') item.name = value;
      else {
        const b = bounds(item.points);
        if ((key === 'width' || key === 'height') && value <= 0) throw new Error('Vector dimensions must be positive.');
        item.points = item.points.map(p => ({
          x: key === 'left' ? p.x + value - b.left : key === 'width' ? b.left + (p.x - b.left) * value / b.width : p.x,
          y: key === 'bottom' ? p.y + value - b.bottom : key === 'height' ? b.bottom + (p.y - b.bottom) * value / b.height : p.y,
        }));
      }
    }
    update(project, { fit: group === 'relief' || (group === 'stock' && ['width', 'height'].includes(key)) });
  } catch (error) {
    message(error.message);
    if (!dialog.contains(element)) render();
  }
});

document.addEventListener('input', event => {
  if (event.target.id === 'playback-position') {
    stopPlayback();
    updatePlayButton();
    setProgress(Number(event.target.value) / 1000);
  }
});

filePicker.addEventListener('change', async () => {
  const file = filePicker.files[0];
  filePicker.value = '';
  if (!file) return;
  try {
    if (/\.crv$/i.test(file.name)) {
      if (file.size > MAX_CFB_BYTES) throw new Error('Choose a .crv project smaller than 16 MB.');
      const { preview, ...details } = inspectCrv(await file.arrayBuffer());
      const previewUrl = preview ? URL.createObjectURL(new Blob([preview], { type: 'image/gif' })) : null;
      openDialog('crv', { ...details, previewUrl, filename: file.name });
      return;
    }
    const isProject = /\.(oroute|json)$/i.test(file.name);
    if (file.size > (isProject ? MAX_FILE_BYTES * 2 : MAX_FILE_BYTES)) {
      throw new Error(isProject ? 'Choose a project file smaller than 4 MB.' : 'Choose a drawing or STL smaller than 2 MB.');
    }
    if (/\.stl$/i.test(file.name)) {
      const buffer = await file.arrayBuffer();
      const { rotary, stock } = state.project;
      const relief = importStl(buffer, file.name, rotary ? { ...stock, height: rotaryTravel(rotary) } : stock);
      const next = validateProject({ ...state.project, relief });
      state.page = 'design';
      state.designTab = 'relief';
      state.mode = 'select';
      state.selected = [];
      update(next, { fit: true });
      message(`Imported ${relief.name} with ${relief.facets.length} projected triangles.`);
      return;
    }
    const text = await file.text();
    if (isProject) {
      openDialog('open-project', { project: validateProject(JSON.parse(text)) });
      return;
    }
    const { shapes, note } = importFile(file.name, text);
    const project = { ...state.project, shapes: [...state.project.shapes, ...shapes] };
    validateProject(project);
    state.designTab = 'vectors';
    state.page = 'design';
    state.selected = shapes.map(item => item.id);
    update(project, { fit: true });
    message(note);
  } catch (error) {
    message(error.message);
  }
});

function pointAt(event) {
  const svg = app.querySelector('#drawing');
  const inverse = svg?.getScreenCTM()?.inverse();
  if (!inverse) return null;
  const p = new DOMPoint(event.clientX, event.clientY).matrixTransform(inverse);
  return pt(p.x, -p.y);
}

function bindStage() {
  const stage = app.querySelector('#stage');
  stage.addEventListener('wheel', event => {
    const p = pointAt(event);
    if (!p) return;
    event.preventDefault();
    changeCamera(Math.exp(-Math.max(-180, Math.min(180, event.deltaY)) * 0.0018), pt(p.x, -p.y));
  }, { passive: false });
  stage.addEventListener('pointerdown', event => {
    const here = pointAt(event);
    if (!here || event.button > 1) return;
    if (state.page !== 'design' && state.page !== 'toolpaths') return;
    const vector = event.target.closest('[data-vector]');
    if (state.mode === 'polygon' && event.button === 0) {
      if (state.polygon.length && dist(here, state.polygon[0]) < state.camera.w / 80 && state.polygon.length >= 3) finishPolygon();
      else if (!state.polygon.length || dist(here, state.polygon.at(-1)) > 0.1) state.polygon.push(here);
      paintDraft();
      return;
    }
    let mode = event.button === 1 ? 'pan' : state.mode;
    if (mode === 'select' && vector) {
      if (event.shiftKey || !state.selected.includes(vector.dataset.vector)) selectVector(vector.dataset.vector, event.shiftKey);
      mode = state.page === 'design' && !event.shiftKey ? 'move' : 'select';
    } else if (mode === 'select' && !event.shiftKey) state.selected = [];
    const matrix = app.querySelector('#drawing').getScreenCTM();
    state.gesture = { mode, here, now: here, camera: { ...state.camera }, x: event.clientX, y: event.clientY, scale: matrix.a, moved: false };
    stage.setPointerCapture(event.pointerId);
    event.preventDefault();
    for (const item of stage.querySelectorAll('[data-vector]')) item.classList.toggle('chosen', state.selected.includes(item.dataset.vector));
  });

  stage.addEventListener('pointermove', event => {
    const here = pointAt(event);
    if (!here) return;
    const stock = workStock(state.project);
    const offX = stock.origin === 'center' ? stock.width / 2 : 0, offY = stock.origin === 'center' ? stock.height / 2 : 0;
    const transverse = state.project.rotary ? `A ${round(angleAt(here.y, state.project.rotary), 1)}°` : `Y ${round(here.y - offY, 1)}`;
    app.querySelector('#position').textContent = `X ${round(here.x - offX, 1)}   ${transverse}`;
    if (state.mode === 'polygon') {
      state.polygonPoint = here;
      paintDraft();
    }
    const g = state.gesture;
    if (!g) return;
    g.now = here;
    g.moved ||= Math.hypot(g.x - event.clientX, g.y - event.clientY) >= 3;
    if (g.mode === 'pan') {
      state.camera = { ...g.camera, x: g.camera.x - (event.clientX - g.x) / g.scale, y: g.camera.y - (event.clientY - g.y) / g.scale };
      changeCamera(1);
    } else if (g.mode === 'move') {
      for (const item of stage.querySelectorAll('.vector.chosen')) item.setAttribute('transform', `translate(${here.x - g.here.x} ${g.here.y - here.y})`);
    } else if (g.mode !== 'select') paintDraft();
  });

  stage.addEventListener('pointerup', () => {
    const g = state.gesture;
    if (!g) return;
    state.gesture = null;
    if (g.mode === 'pan') return;
    try {
      if (g.moved && g.mode === 'move' && state.selected.length) {
        const { x, y } = pt(g.now.x - g.here.x, g.now.y - g.here.y);
        const project = state.project;
        if (project.shapes.some(v => v.textId && state.selected.includes(v.id))) throw new Error('Move managed lettering in the Text panel.');
        update({ ...project, shapes: project.shapes.map(v => state.selected.includes(v.id) ? { ...v, points: v.points.map(p => pt(p.x + x, p.y + y)) } : v) });
        return;
      }
      if (g.moved && !['select', 'move'].includes(g.mode)) {
        addShape(drawingShape(g.mode, g.here, g.now, state.project.shapes.length + 1));
        return;
      }
      render();
    } catch (error) { message(error.message); render(); }
  });
  stage.addEventListener('pointercancel', () => { state.gesture = null; render(); });
}

function addShape(item) {
  const project = { ...state.project, shapes: [...state.project.shapes, item] };
  validateProject(project);
  state.selected = [item.id];
  state.designTab = 'vectors';
  update(project);
}

function finishPolygon() {
  if (state.polygon.length < 3) { message('A polygon needs at least three distinct points.'); return; }
  const item = shape(`Polygon ${state.project.shapes.length + 1}`, state.polygon, true);
  state.polygon = [];
  state.polygonPoint = null;
  try { addShape(item); } catch (error) { message(error.message); paintDraft(); }
}

function paintDraft() {
  const layer = app.querySelector('#draft-layer');
  if (!layer) return;
  const g = state.gesture;
  let path = null;
  try {
    if (g?.moved && !['pan', 'select', 'move'].includes(g.mode)) path = drawingShape(g.mode, g.here, g.now, 0);
  } catch { /* A degenerate drag has no preview geometry. */ }
  if (state.polygon.length) path = { points: state.polygonPoint ? [...state.polygon, state.polygonPoint] : state.polygon, closed: false };
  layer.innerHTML = path ? `<path class="draft" d="${pathData(path.points, path.closed)}"/>` : '';
}

function renderMotion() {
  const paths = new Map(), rapids = [];
  const end = state.page === 'preview' ? Math.floor(state.segments.length * state.fraction) : state.segments.length;
  for (let i = 0; i < end; i++) {
    const { from, to, operation } = state.segments[i];
    if (to.type === 'rapid' && i && state.showRapids && from !== to) {
      rapids.push(pathData([from, to], false));
    }
    if (to.type !== 'cut') continue;
    const active = state.page !== 'toolpaths' || !state.operationId || state.operationId === operation.id;
    const entry = paths.get(operation.id) ?? { parts: [], points: [], color: OPERATIONS[operation.kind].color, active };
    if (from.x === to.x && from.y === to.y) {
      if (operation.kind === 'drill') entry.points.push(to);
    } else entry.parts.push(pathData([from, to], false));
    paths.set(operation.id, entry);
  }
  const markup = [...paths.values()].map(({ color, active, parts, points }) =>
    `<g stroke="${color}" class="${active ? '' : 'muted-motion'}"><path class="cut-motion" d="${parts.join(' ')}"/>${points.map(p => `<circle class="drill-motion" cx="${round(p.x)}" cy="${round(-p.y)}" r="1.15"/>`).join('')}</g>`).join('');
  const head = state.page === 'preview' && end > 0 && end < state.segments.length ? state.segments[end - 1].to : null;
  const rapid = `<path class="rapid-motion" d="${rapids.join(' ')}"/>${head ? `<circle class="playhead" cx="${head.x}" cy="${-head.y}" r="1.6"/>` : ''}`;
  return { markup, rapid };
}

function paintStage(initial = false) {
  const stage = app.querySelector('#stage');
  if (!stage) return;
  const view = state.page === 'preview' ? state.view : 'paths';
  const is3d = ['stock', 'model', 'rotary'].includes(view);
  app.querySelector('#zoom-display').textContent = is3d ? '3D' : `${Math.round(state.camera.zoom * 100)}%`;
  for (const key of ['zoom-in', 'zoom-out']) app.querySelector(`[data-action="${key}"]`).disabled = is3d;
  if (is3d) {
    if (stageMode !== view) {
      const label = { model: 'Target relief surface', stock: 'Approximate isometric stock removal', rotary: 'Wrapped A-axis toolpaths' }[view];
      stage.innerHTML = `<canvas id="stock-preview" aria-label="${label}"></canvas><p id="preview-error" hidden></p>`;
    }
    const canvas = stage.querySelector('canvas');
    const warning = stage.querySelector('#preview-error');
    let problem = '';
    try {
      if (view === 'model') drawModel(canvas, state.project.relief);
      else if (view === 'rotary') drawRotary(canvas, state.project, state.segments, state.fraction);
      else if (!drawStock(canvas, state.plan, state.segments, state.fraction)) {
        problem = 'The 3D preview limit was reached. Switch to Toolpaths to review cutter motion.';
      }
    } catch (error) {
      problem = error.message;
    }
    warning.textContent = problem;
    warning.hidden = !problem;
    canvas.style.visibility = problem ? 'hidden' : 'visible';
    stageMode = view;
    return;
  }
  const { markup, rapid } = state.page === 'design' ? { markup: '', rapid: '' } : renderMotion();
  if (initial || stageMode !== 'drawing') stage.innerHTML = scene(state, markup, rapid, '');
  else {
    stage.querySelector('#path-layer').innerHTML = markup;
    stage.querySelector('#rapid-layer').innerHTML = rapid;
  }
  stageMode = 'drawing';
}

function setProgress(value) {
  state.fraction = Math.max(0, Math.min(1, value));
  const slider = app.querySelector('#playback-position');
  if (!slider) return;
  slider.value = Math.round(state.fraction * 1000);
  app.querySelector('#playback-label').textContent = `${Math.round(state.fraction * 100)}%`;
  paintStage();
}

function startPlayback() {
  if (!state.plan.moves) return;
  if (state.fraction >= 1) setProgress(0);
  state.playing = true;
  clock = performance.now() - state.fraction * 11000;
  lastPaint = 0;
  const tick = now => {
    if (!state.playing) return;
    if (now - lastPaint >= (state.view === 'stock' ? 110 : 45)) {
      lastPaint = now;
      setProgress((now - clock) / 11000);
    }
    if (state.fraction >= 1) { stopPlayback(); updatePlayButton(); }
    else playFrame = requestAnimationFrame(tick);
  };
  playFrame = requestAnimationFrame(tick);
}

function stopPlayback() {
  state.playing = false;
  cancelAnimationFrame(playFrame);
}

function updatePlayButton() {
  const old = app.querySelector('[data-action="play"]');
  if (old) old.outerHTML = button('play', state.playing ? 'Pause' : 'Play', state.playing ? 'pause' : 'play', 'outline');
}

document.addEventListener('keydown', event => {
  if (event.key === 'Enter' && event.target.matches('input[data-field]') && event.target.type !== 'checkbox' && !dialog.open) event.target.blur();
  if (event.target.closest('input,select,textarea,pre') || dialog.open) return;
  const key = event.key.toLowerCase();
  if ((event.metaKey || event.ctrlKey) && key === 'z') {
    event.preventDefault();
    action(event.shiftKey ? 'redo' : 'undo');
    return;
  }
  if (state.page !== 'design' || event.metaKey || event.ctrlKey || event.altKey) return;
  const shortcuts = { v: 'select', r: 'rectangle', c: 'circle', l: 'line', p: 'polygon', h: 'pan' };
  if (Object.hasOwn(shortcuts, key)) action(`mode:${shortcuts[key]}`);
  if (key === 'escape') { state.polygon = []; state.polygonPoint = null; state.gesture = null; render(); }
  if (key === 'enter' && state.mode === 'polygon' && state.polygon.length) {
    event.preventDefault();
    finishPolygon();
  }
  if ((key === 'delete' || key === 'backspace') && state.selected.length) { event.preventDefault(); action('delete-shape'); }
});

let resizeFrame = 0;
window.addEventListener('resize', () => {
  if (!['stock', 'model', 'rotary'].includes(stageMode)) return;
  cancelAnimationFrame(resizeFrame);
  resizeFrame = requestAnimationFrame(() => paintStage());
});

fitCamera();
updatePlan();
persist();
render();
