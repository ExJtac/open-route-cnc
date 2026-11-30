import CFB from 'cfb';

const gif = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGOQ8qsHAAFtAOj4N36cAAAAAElFTkSuQmCC', 'base64');
const wideString = value => Buffer.concat([Buffer.from([255, 254, 255, value.length]), Buffer.from(value, 'utf16le')]);
const bytes = (...values) => Buffer.from(values);
const words = (...values) => {
  const buffer = Buffer.alloc(values.length * 4);
  values.forEach((value, index) => buffer.writeUInt32LE(value, index * 4));
  return buffer;
};
const doubles = values => {
  const buffer = Buffer.alloc(values.length * 8);
  values.forEach((value, index) => buffer.writeDoubleLE(value, index * 8));
  return buffer;
};
const declaration = name => Buffer.concat([bytes(255, 255, 1, 0, name.length, 0), Buffer.from(name)]);
const versionRecord = Buffer.concat([words(16), Buffer.from('Vectric__Version'), words(1, 36),
  Buffer.from('afac5bad-c414-444a-8ae0-ab00c953fc25')]);

function parameter(tag, name, type, value) {
  const encoded = type === 3 ? wideString(value) : type === 0 ? doubles([value]) : type === 1 ? words(value) : bytes(value);
  return Buffer.concat([bytes(tag, 128), words(2), wideString(name), words(type), encoded]);
}

function textFixture(owner, broken, inMM, scale) {
  const params = [['_txtAL_Version', 1, 1], ['_txtAL_Text', 3, 'HELLO SHOP'], ['_txtAL_font_name', 3, 'Fixture Serif'], ['_txtblkIsOnCurve', 2, 0], ['_txtAL_height', 0, 8 * scale], ['_txtAL_InMM', 2, inMM]];
  const baseCurve = Buffer.concat([words(1), bytes(7, 128), words(7, 0xffffffff), doubles([0.001]), Buffer.alloc(10), words(1),
    bytes(0), words(2, 1), doubles([40 * scale, 40 * scale, 0, 60 * scale, 40 * scale, 0]), words(1)]);
  return Buffer.concat([declaration('txtBlock'), words(10), Buffer.alloc(16, 29), owner, Buffer.alloc(24), bytes(57, 128), words(1, params.length),
    ...params.map(args => parameter(59, ...args)), Buffer.alloc(20), versionRecord, Buffer.alloc(108), versionRecord,
    words(6, 1), declaration('txtLine'), words(2), Buffer.alloc(36), declaration('txtBaseCurve'), baseCurve, Buffer.alloc(272 - baseCurve.length),
    declaration('txtArcText'), words(broken ? 0 : 1), Buffer.alloc(63)]);
}

function fixtureTool(kind, { rateUnits = 4, corrupted, reference = false } = {}) {
  const vbit = kind === 'vcarve', ball = kind === 'finish3d';
  const header = Buffer.alloc(77);
  header.writeUInt32LE(corrupted ? 99 : 2, 0);
  header.writeUInt32LE(vbit ? 3 : ball ? 0 : 1, 4);
  header.writeUInt32LE(7, 16);
  [0.125, 0.05, 0.04, 15, 4].forEach((value, index) => header.writeDoubleLE(value, 21 + 8 * index));
  header.writeUInt32LE(rateUnits, 61);
  header.writeUInt32LE(12000, 65);
  const name = Buffer.from(vbit ? 'Fixture V-bit\0' : ball ? 'Fixture ball nose\0' : 'Fixture end mill\0');
  header.writeUInt32LE(name.length, 73);
  return Buffer.concat([reference ? bytes(7, 128) : declaration(vbit ? 'mcVBitTool' : ball ? 'mcBallNoseTool' : 'mcEndMillTool'), header,
    name, doubles([0]), words(1, 1, 0), ...(vbit ? [words(1), doubles([75])] : []),
    words(3), bytes(0), doubles([0.2, 0.2, 0, 0.4])]);
}

function toolpathFixture(material, { missingVector, advanced, kind = 'profile', flat, tool, repeat = false, folders = false, incomplete = false } = {}) {
  const node = (tag, name, digest, suffix) => {
    const version = Buffer.from(versionRecord);
    version[63] = digest.charCodeAt(0);
    return [tag, words(3), wideString(name), version, suffix];
  };
  const children = count => Buffer.concat([bytes(1, 0, 0), words(count)]);
  const ref = bytes(1, 128);
  const scale = material[4] ? 1 : 1 / 25.4;
  const profile = [['ToolpathType', 3, 'Profile Outside'], ['_ppdInMM', 2, material[4]], ['_ppdStartDepth', 0, 0],
    ['_ppdCutDepth', 0, 3 * scale], ['_ppdAllowance', 0, advanced ? 0.2 : 0], ['_ppdProfileMode', 1, 0],
    ['_ppdDoFluting', 2, 0], ['_ppdProjectToolpath', 2, 0], ['_ppd3dTabs', 2, 0],
    ['_ppdUseTabs', 2, 1], ['_ppdTabLength', 0, 4 * scale], ['_ppdTabThickness', 0, 1 * scale]];
  const vcarve = [['ToolpathType', 3, 'VCarveToolpath'], ['_vcpdVersion', 1, 6], ['_vcpdInMM', 2, material[4]],
    ['_vcpdStartDepth', 0, 0], ['_vcpdFlatDepth', 0, flat ? 2 * scale : 0], ['_vcpdDoFlatBottom', 2, Number(Boolean(flat))],
    ['_vcpdUseAreClearTool', 2, Number(Boolean(advanced))], ['_vcpdProjectToolpath', 2, 0], ['_vcpdUseSelectionOrder', 2, 0],
    ['_vcpdUseStartPoint', 2, 0], ['_vcpdStartDepthFormula', 3, ''], ['_vcpdFlatDepthFormula', 3, '']];
  const pocket = [['ToolpathType', 3, 'Pocket'], ['_mtpkpdVersion', 1, 1], ['_mtpkpdInMM', 2, material[4]],
    ['_mtpkpdStartDepth', 0, 1 * scale], ['_mtpkpdCutDepth', 0, 3 * scale], ['_mtpkpdAllowance', 0, 0],
    ['_mtpkpdStartDepthFormula', 3, ''], ['_mtpkpdCutDepthFormula', 3, ''], ['_mtpkpdAllowanceFormula', 3, ''],
    ['_mtpkpdDoRaster', 2, Number(Boolean(advanced))], ['_mtpkpdProjectToolpath', 2, 0], ['_mtpkpdUseSelectionOrder', 2, 0],
    ['_mtpkpdPocketMode', 1, 0], ['_mtpkptpdVersion', 1, 1], ['_mtpkptpdDoRamping', 2, 0],
    ['_vcgfFilterUsed', 2, 0], ['_vcgfSetDepthFromGeometry', 2, 0]];
  const finish3d = [['ToolpathType', 3, 'FinishMachine']];
  const name = { profile: 'Fixture cutout', vcarve: 'Fixture lettering', pocket: 'Fixture pocket', finish3d: 'Fixture finishing' }[kind];
  const selection = kind === 'pocket' ? [18] : kind === 'vcarve' ? [21, 29] : [21];
  if (missingVector) selection[selection.length - 1] = 90;
  const geometryId = parameter(11, 'db_geom_id', 3, '720b7436-e02b-4a45-9d43-243ebddf314b');
  const metadata = [declaration('utParameter'), geometryId.subarray(2), parameter(11, 'db_version', 1, 1)];
  const operation = (label, reference) => Buffer.concat([bytes(Number(!folders || !reference)), declaration(kind === 'profile' ? 'mcProfileToolpath' : 'mcCompositeToolpath'),
    words(10), Buffer.alloc(16, 45), wideString(label), tool ? fixtureTool(kind, { ...tool, reference }) : Buffer.alloc(90),
    ...(folders && !reference ? metadata : []), bytes(1), declaration('veEntityGroup'), words(2), bytes(0),
    words(selection.length), ...selection.map(id => Buffer.alloc(16, id)),
    ...{ profile, vcarve, pocket, finish3d }[kind].map(args => parameter(folders ? 11 : 9, ...args))]);
  const duplicate = `${name} 2`;
  const start = [words(6, 1), ...node(declaration('mcToolpathNode'), 'Root', '1', children(2))];
  const first = node(ref, name, '3', operation(name, false));
  const second = node(ref, duplicate, '5', operation(duplicate, true));
  const end = node(ref, 'Bottom', '4', children(0));
  if (!folders) return Buffer.concat([...start, ...node(ref, 'Top', '2', children(repeat ? 2 : 1)), ...first, ...(repeat ? second : []), ...end]);
  return Buffer.concat([...start, ...node(ref, 'Top', '2', children(1)),
    ...node(declaration('mcToolpathGroupNode'), 'Carving', '6', children(incomplete ? 3 : 2)), ...first,
    ...node(bytes(4, 128), 'Options', '7', children(1)), ...second, ...end]);
}

function fixtureVectors(material, { multiSheet, unknownFirst, wrongOwner, gap, outsideStock, grouped, badSheet, badControl, liveText, brokenText }) {
  const generatedId = Buffer.from('437266850213854ab3acc7bf39b332ec', 'hex');
  const layerId = Buffer.alloc(16, 17);
  const layer = (tag, name, id, objects) => [tag, words(4), id, wideString(name), Buffer.alloc(10), words(objects.length), ...objects];
  const scale = material[4] ? 1 : 1 / 25.4;
  const open = [[0, [45, 20], [outsideStock ? 260 : 55, 20]]];
  const outline = [[Math.SQRT2 - 1, [10, 10], [30, 10]], [0, [30, 10], [30, 35]],
    [0, [30, gap ? 36 : 35], [10, 35]], [0, [10, 35], [10, 10]]];
  const identity = doubles([1, 0, 0, 0, 1, 0, 0, 0, 1]);
  const tab = (tag, span) => Buffer.concat([tag, words(1, span), doubles([0.5]), words(1)]);
  const contour = (tag, idByte, spans, owner, { hasTab, circle, tabs = [] } = {}) => {
    const id = Buffer.alloc(16, idByte);
    const records = spans.map(([curve, [x1, y1], [x2, y2]]) => {
      const type = Array.isArray(curve) ? 2 : Number(Boolean(curve));
      const extra = type === 2 ? curve.map(value => value * scale) : type === 1 ? [curve] : [];
      return Buffer.concat([bytes(type), words(2, [1, 0, 6][type]),
        doubles([x1 * scale, y1 * scale, 0, x2 * scale, y2 * scale, 0]), words(1), doubles(extra)]);
    });
    const matrix = circle ? doubles([-1, 0, 100 * scale, 0, 1, 0, 0, 0, 1]) : identity;
    return Buffer.concat([tag, words(10), id, owner, Buffer.alloc(120), matrix,
      versionRecord, words(2), bytes(7, 128), words(7, circle || tabs.length ? 0 : 0xffffffff), doubles([0.00004]), Buffer.alloc(10),
      words(spans.length), ...records, id, words(0xffffffff), bytes(Number(Boolean(hasTab)), 0),
      Buffer.alloc(hasTab ? 16 : 0, 7), words(tabs.length), ...tabs]);
  };
  const literal = declaration('vcCadContour');
  const groupLiteral = declaration('vcCadObjectGroup');
  const contourRef = bytes(33, 128);
  const group = (tag, id, children, sheet = versionRecord) => Buffer.concat([tag, words(10), Buffer.alloc(16, id), layerId,
    Buffer.alloc(46), versionRecord, Buffer.alloc(36), doubles([1.2, 0, 4, 0, 1.200000000000002, 5, 0, 0, 1]),
    sheet, words(1, children.length), ...children]);
  const malformedGroup = Buffer.concat([groupLiteral, contour(literal, 18, open, layerId)]);
  const slots = grouped ? [tab(declaration('vcToolpathTab'), 0), tab(bytes(40, 128), 1)] : [];
  const objects = [contour(literal, 21, outline, wrongOwner ? generatedId : layerId, { hasTab: true, tabs: slots })];
  if (liveText) objects.push(textFixture(layerId, brokenText, material[4], scale));
  if (grouped) {
    const curved = [[[badControl ? NaN : 10, 70, 30, 70], [10, 50], [30, 50]], [0, [30, 50], [10, 50]]];
    const counter = [[0, [18, 53], [22, 53]], [0, [22, 53], [22, 57]], [0, [22, 57], [18, 57]], [0, [18, 57], [18, 53]]];
    const quarter = Math.SQRT2 - 1;
    const roundHole = [[quarter, [54, 55], [50, 59]], [quarter, [50, 59], [46, 55]],
      [quarter, [46, 55], [50, 51]], [quarter, [50, 51], [54, 55]]];
    const foreignSheet = Buffer.from(versionRecord);
    foreignSheet[28] = 98;
    const subgroup = group(bytes(35, 128), 19, [contour(contourRef, 22, curved, layerId), contour(contourRef, 23, counter, layerId)]);
    objects.push(group(groupLiteral, 18, [subgroup], badSheet ? foreignSheet : versionRecord),
      contour(contourRef, 24, roundHole, layerId, { circle: true }));
  } else objects.push(contour(contourRef, 22, open, layerId), malformedGroup);
  if (unknownFirst) objects.unshift(objects.pop());
  return Buffer.concat([words(2, 5, 2),
    ...layer(declaration('vcCadLayer'), 'Toolpath Previews', generatedId, [contour(literal, 20, open, generatedId)]),
    ...layer(bytes(1, 128), 'Parts', layerId, objects), words(2, multiSheet ? 2 : 1), declaration('vcCadSheet'),
    words(3), versionRecord, wideString('Sheet 1'), material, versionRecord]);
}

export function fixtureCrv({ product = 'VCarve Pro', version = '12.000', inches = false, withPreview = true, withPreview3d, contours, savedToolpaths } = {}) {
  const file = CFB.utils.cfb_new();
  const material = Buffer.alloc(434);
  material.writeUInt32LE(8, 0);
  material[4] = inches ? 0 : 1;
  material[5] = 1;
  material.writeDoubleLE(inches ? -0.75 : -12.75, 22);
  material.writeDoubleLE(inches ? 10 : 230, 30);
  material.writeDoubleLE(inches ? 4.5 : 160, 38);
  material.writeUInt32LE(2, 70);
  CFB.utils.cfb_add(file, 'VersionData/Version', Buffer.concat([Buffer.from([1, 0, 0, 0]), wideString(product), wideString(version)]));
  CFB.utils.cfb_add(file, 'VectorData/MaterialSize', material);
  CFB.utils.cfb_add(file, 'VectorData/2dDataV2', contours ? fixtureVectors(material, contours) : Buffer.alloc(4097, 14));
  CFB.utils.cfb_add(file, 'Toolpaths/ToolpathData', savedToolpaths ? toolpathFixture(material, savedToolpaths) : Buffer.from([1, 3, 5]));
  if (withPreview) CFB.utils.cfb_add(file, 'PreviewData/Preview2D_GIF', gif);
  if (withPreview3d) {
    const image = Buffer.from(png);
    if (withPreview3d === 'oversized') image.writeUInt32BE(4096, 16);
    CFB.utils.cfb_add(file, 'PreviewData/Preview3D_PNG', image);
  }
  return Buffer.from(CFB.write(file, { type: 'buffer' }));
}

export function arrayBuffer(bytes) {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
}
