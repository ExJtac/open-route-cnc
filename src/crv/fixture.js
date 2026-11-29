import CFB from 'cfb';

const gif = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');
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

function fixtureVectors(material, { multiSheet, unknownFirst, wrongOwner, gap, outsideStock }) {
  const generatedId = Buffer.from('437266850213854ab3acc7bf39b332ec', 'hex');
  const layerId = Buffer.alloc(16, 17);
  const layer = (tag, name, id, objects) => [tag, words(4), id, wideString(name), Buffer.alloc(10), words(objects.length), ...objects];
  const scale = material[4] ? 1 : 1 / 25.4;
  const open = [[0, [45, 20], [outsideStock ? 260 : 55, 20]]];
  const outline = [[Math.SQRT2 - 1, [10, 10], [30, 10]], [0, [30, 10], [30, 35]],
    [0, [30, gap ? 36 : 35], [10, 35]], [0, [10, 35], [10, 10]]];
  const contour = (tag, idByte, spans, owner, hasTab = false) => {
    const id = Buffer.alloc(16, idByte);
    const records = spans.map(([bulge, [x1, y1], [x2, y2]]) => Buffer.concat([
      bytes(Number(Boolean(bulge))), words(2, Number(!bulge)), doubles([x1 * scale, y1 * scale, 0, x2 * scale, y2 * scale, 0]), words(1),
      bulge ? doubles([bulge]) : Buffer.alloc(0),
    ]));
    return Buffer.concat([tag, words(10), id, owner, Buffer.alloc(120), doubles([1, 0, 0, 0, 1, 0, 0, 0, 1]),
      versionRecord, words(2), bytes(7, 128), words(7, 0xffffffff), doubles([0.00004]), Buffer.alloc(10),
      words(spans.length), ...records, id, words(0xffffffff), bytes(Number(hasTab), 0),
      Buffer.alloc(hasTab ? 16 : 0, 7), words(0)]);
  };
  const literal = declaration('vcCadContour');
  const group = Buffer.concat([declaration('vcCadObjectGroup'), contour(literal, 18, open, layerId)]);
  const objects = [contour(literal, 21, outline, wrongOwner ? generatedId : layerId, true),
    contour(bytes(33, 128), 22, open, layerId), group];
  if (unknownFirst) objects.unshift(objects.pop());
  return Buffer.concat([words(2, 5, 2),
    ...layer(declaration('vcCadLayer'), 'Toolpath Previews', generatedId, [contour(literal, 20, open, generatedId)]),
    ...layer(bytes(1, 128), 'Parts', layerId, objects), words(2, multiSheet ? 2 : 1), declaration('vcCadSheet'),
    words(3), versionRecord, wideString('Sheet 1'), material, versionRecord]);
}

export function fixtureCrv({ product = 'VCarve Pro', version = '12.000', inches = false, withPreview = true, contours } = {}) {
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
  CFB.utils.cfb_add(file, 'Toolpaths/ToolpathData', Buffer.from([1, 3, 5]));
  if (withPreview) CFB.utils.cfb_add(file, 'PreviewData/Preview2D_GIF', gif);
  return Buffer.from(CFB.write(file, { type: 'buffer' }));
}

export function arrayBuffer(bytes) {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
}
