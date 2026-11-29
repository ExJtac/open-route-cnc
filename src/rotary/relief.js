import { pt } from '../geometry.js';
import { modelBounds } from '../relief/model.js';
import { prepareSurface } from '../relief/surface.js';

export function prepareRotaryRelief(model, rotary, toolRadius) {
  const radius = rotary.diameter / 2;
  const innerRadius = radius - model.topDepth - model.depth;
  if (!(innerRadius > 0)) throw new Error('The relief reaches the center of the blank. Reduce the relief depth or use a larger blank.');

  // At angular separation a, lateral distance from the cutter axis is r*sin(a).
  // Over the front-side contact interval, sin(a)/a and r are both bounded below
  // by these values. The unwrapped height also bounds the rotated height from above.
  const halfAngle = Math.asin(Math.min(1, toolRadius / innerRadius));
  const yScale = (innerRadius / radius) * (Math.sin(halfAngle) / halfAngle);
  const project = point => pt(point.x, point.y * yScale);
  const surface = prepareSurface({ ...model, y: model.y * yScale, aspect: model.aspect * yScale });
  return {
    bounds: modelBounds(model), yScale,
    sweptHeight(a, b, radius, ball, check) {
      return surface.sweptHeight(project(a), project(b), radius, ball, check);
    },
  };
}
