import { id, makeOperation, MAX_TOOLS, newProject, shape, validateProject } from '../project.js';

export function crvJob({ material, editable, editableText, toolpathDrafts }, filename, options = {}) {
  const job = newProject();
  job.name = filename.replace(/\.crv$/i, '').replace(/[\x00-\x1f]/g, ' ').trim().slice(0, 100) || 'Vectric import';
  const { width, height, thickness } = material;
  job.stock = { ...job.stock, width, height, thickness };
  if (!options.drawing) return job;

  const shapeIds = new Map(), textIds = new Map();
  job.shapes = editable.shapes.map(vector => {
    const next = shape(vector.name, vector.points, vector.closed);
    shapeIds.set(vector.originalId, next.id);
    if (vector.sourceGroup) next.sourceGroup = vector.sourceGroup;
    return next;
  });
  job.texts = editableText.map(source => {
    const next = { id: id(), text: source.text, font: source.font, ...(source.placement ?? {
      x: width * 0.1, y: height * 0.2, height: Math.max(0.1, Math.min(15, height * 0.2)), angle: 0,
    }) };
    textIds.set(source.originalId, next.id);
    return next;
  });

  if (options.drafts) {
    const importedTools = new Map();
    job.operations = toolpathDrafts.map(source => {
      const kind = source.operation;
      const { selection, ...settings } = source[kind];
      const contourSelection = selection.filter(id => shapeIds.has(id)).map(id => shapeIds.get(id));
      const textSelection = selection.filter(id => textIds.has(id)).map(id => textIds.get(id));
      const operation = makeOperation(kind, contourSelection, job);
      const imported = source.tool;
      if (imported && imported.kind === job.tools.find(t => t.id === operation.toolId)?.kind) {
        const key = JSON.stringify(imported);
        if (!importedTools.has(key) && job.tools.length < MAX_TOOLS) {
          const tool = { ...imported, id: id() };
          importedTools.set(key, tool);
          job.tools.push(tool);
        }
        operation.toolId = importedTools.get(key)?.id ?? operation.toolId;
      }
      const depth = source.cutDepth ?? Math.min(operation.depth, thickness - source.startDepth);
      const crvDraft = kind === 'vcarve' ? (source.cutDepth === undefined ? 'vcarve-limit' : 'vcarve-flat') : kind;
      return { ...operation, ...settings, crvDraft, name: source.name.slice(0, 100),
        ...(textSelection.length ? { textIds: textSelection } : {}),
        startDepth: source.startDepth, depth, enabled: false };
    });
  }
  return validateProject(job);
}
