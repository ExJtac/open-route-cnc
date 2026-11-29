import { EPS } from './geometry.js';

// Each line segment has a clearance bound. Its neighbors share vertices,
// so both endpoints must clear the highest of their adjoining segments.
export function* variableRasterStrokes(points, safeHeights, z, top = 0) {
  let stroke = [];
  for (let i = 0; i < points.length; i++) {
    const a = safeHeights[i - 1] ?? z, b = safeHeights[i] ?? z;
    const next = { ...points[i], z: Math.max(z, a, b) };
    if (stroke.length >= 2 && stroke.at(-2).z === next.z && stroke.at(-1).z === next.z) stroke[stroke.length - 1] = next;
    else stroke.push(next);
    if (i === points.length - 1 || (next.z >= top - EPS && Math.max(z, b, safeHeights[i + 1] ?? z) >= top - EPS)) {
      if (stroke.length > 1 && stroke.some(point => point.z < top - EPS)) yield stroke;
      stroke = [next];
    }
  }
}
