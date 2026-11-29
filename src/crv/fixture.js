import CFB from 'cfb';

const gif = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');
const wideString = value => Buffer.concat([Buffer.from([255, 254, 255, value.length]), Buffer.from(value, 'utf16le')]);

export function fixtureCrv({ product = 'VCarve Pro', version = '12.000', inches = false, withPreview = true } = {}) {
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
  CFB.utils.cfb_add(file, 'VectorData/2dDataV2', Buffer.alloc(4097, 14));
  CFB.utils.cfb_add(file, 'Toolpaths/ToolpathData', Buffer.from([1, 3, 5]));
  if (withPreview) CFB.utils.cfb_add(file, 'PreviewData/Preview2D_GIF', gif);
  return Buffer.from(CFB.write(file, { type: 'buffer' }));
}

export function arrayBuffer(bytes) {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
}
