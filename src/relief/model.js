export const MAX_FACETS = 12000;
const validatedFacets = new WeakSet();
const areaXY = f => (f[3] - f[0]) * (f[7] - f[1]) - (f[4] - f[1]) * (f[6] - f[0]);

export function validateFacets(facets) {
  if (validatedFacets.has(facets)) return facets;
  if (!Array.isArray(facets) || facets.length < 1 || facets.length > MAX_FACETS) {
    throw new Error(`A relief needs between 1 and ${MAX_FACETS.toLocaleString('en-US')} surface triangles.`);
  }
  const result = Object.freeze(facets.map(facet => {
    if (!Array.isArray(facet) || facet.length !== 9 || facet.some(v => !Number.isFinite(v) || v < 0 || v > 1) || !areaXY(facet)) {
      throw new Error('A saved relief contains an invalid surface triangle.');
    }
    return Object.freeze(facet.slice());
  }));
  validatedFacets.add(result);
  return result;
}

export function modelBounds(model) {
  const { x, y, width, aspect } = model;
  const height = width * aspect;
  return { left: x, bottom: y, right: x + width, top: y + height, width, height };
}

function binaryFacets(view, count) {
  return Array.from({ length: count }, (_, i) => {
    const base = 84 + i * 50 + 12;
    return Array.from({ length: 9 }, (_, axis) => view.getFloat32(base + axis * 4, true));
  });
}

function asciiFacets(buffer) {
  const source = new TextDecoder('utf-8', { fatal: true }).decode(buffer).trim();
  const lines = source.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  const vertices = [];
  let at = 0;
  if (!/^solid(?:\s.*)?$/i.test(lines[at++] ?? '')) throw new Error('This is not a complete binary or ASCII STL file.');
  while (at < lines.length && !/^endsolid(?:\s.*)?$/i.test(lines[at])) {
    if (vertices.length >= MAX_FACETS) throw new Error(`The STL exceeds ${MAX_FACETS.toLocaleString('en-US')} triangles. Simplify the mesh before importing.`);
    if (!/^facet\s+normal\s+\S+\s+\S+\s+\S+$/i.test(lines[at++] ?? '') ||
        !/^outer\s+loop$/i.test(lines[at++] ?? '')) throw new Error('Invalid ASCII STL facet.');
    const face = [];
    for (let i = 0; i < 3; i++) {
      const match = /^vertex\s+([-+.0-9eE]+)\s+([-+.0-9eE]+)\s+([-+.0-9eE]+)$/i.exec(lines[at++] ?? '');
      if (!match) throw new Error('Invalid ASCII STL vertex.');
      face.push(...match.slice(1).map(Number));
    }
    if (!/^endloop$/i.test(lines[at++] ?? '') || !/^endfacet$/i.test(lines[at++] ?? '')) throw new Error('Incomplete ASCII STL facet.');
    vertices.push(face);
  }
  if (!/^endsolid(?:\s.*)?$/i.test(lines[at++] ?? '') || at !== lines.length) throw new Error('Invalid ASCII STL end of solid.');
  return vertices;
}

function fitRelief(facets, name, stock) {
  if (!facets.length) throw new Error('The STL contains no triangles.');
  const low = [Infinity, Infinity, Infinity];
  const high = low.map(v => -v);
  for (const facet of facets) {
    for (let i = 0; i < 9; i++) {
      const value = facet[i], axis = i % 3;
      if (!Number.isFinite(value)) throw new Error('The STL contains a non-finite coordinate.');
      low[axis] = Math.min(low[axis], value);
      high[axis] = Math.max(high[axis], value);
    }
  }
  const [sourceWidth, sourceHeight, sourceDepth] = high.map((v, i) => v - low[i]);
  if (![sourceWidth, sourceHeight, sourceDepth].every(Number.isFinite) || sourceWidth <= 0 || sourceHeight <= 0 || sourceDepth <= 0) {
    throw new Error('The STL needs nonzero X, Y, and Z dimensions. Reorient the part for machining from above.');
  }
  const aspect = sourceHeight / sourceWidth;
  if (aspect < 0.0001 || aspect > 10000) throw new Error('The STL has an unsupported XY aspect ratio.');
  const normalized = facets
    .map(f => f.map((value, i) => (value - low[i % 3]) / (high[i % 3] - low[i % 3])))
    .filter(f => areaXY(f) !== 0);
  if (!normalized.length) throw new Error('The STL has no surface visible from above.');
  const width = Math.min(sourceWidth, stock.width * 0.78, stock.height * 0.78 / aspect);
  if (width < 0.01 || width * aspect < 0.01) throw new Error('The STL is too small to place. Scale its coordinates before import.');
  const depth = Math.max(0.01, Math.min(sourceDepth * width / sourceWidth, stock.thickness * 0.7));
  return {
    name: name.replace(/[\x00-\x1f]/g, ' ').trim().slice(0, 100) || 'STL relief',
    x: (stock.width - width) / 2, y: (stock.height - width * aspect) / 2,
    width, aspect, depth, topDepth: 0, facets: validateFacets(normalized),
    omittedVertical: facets.length - normalized.length,
  };
}

export function importStl(buffer, filename, stock) {
  const view = new DataView(buffer);
  const count = view.byteLength >= 84 ? view.getUint32(80, true) : 0;
  const binary = view.byteLength >= 84 && 84 + count * 50 === view.byteLength;
  if (binary && count > MAX_FACETS) throw new Error(`The STL exceeds ${MAX_FACETS.toLocaleString('en-US')} triangles. Simplify the mesh before importing.`);
  const facets = binary ? binaryFacets(view, count) : asciiFacets(buffer);
  return fitRelief(facets, filename.replace(/\.stl$/i, ''), stock);
}

export function sampleRelief(stock) {
  const faces = [];
  const w = 58, h = 42, nx = 20, ny = 14;
  const vertex = (i, j) => {
    const x = i / nx, y = j / ny;
    const dome = Math.sin(Math.PI * x) * Math.sin(Math.PI * y);
    const ridge = Math.cos((x - y * 0.37) * Math.PI * 6) * 0.6 + 0.4;
    return [w * x, h * y, (0.9 + ridge) * dome ** 1.45 * 3.8];
  };
  for (let j = 0; j < ny; j++) {
    for (let i = 0; i < nx; i++) {
      const a = vertex(i, j), b = vertex(i + 1, j), c = vertex(i + 1, j + 1), d = vertex(i, j + 1);
      faces.push([...a, ...b, ...c], [...a, ...c, ...d]);
    }
  }
  return fitRelief(faces, 'Dune surface', stock);
}
