export const defaultRotary = Object.freeze({ diameter: 60, direction: 'positive', maxAngle: 360, maxAngularFeed: 600 });

export const circumference = rotary => Math.PI * rotary.diameter;
export const degreesPerMm = rotary => 360 / circumference(rotary);
export const rotaryTravel = rotary => circumference(rotary) * rotary.maxAngle / 360;

export function workStock(project) {
  return project.rotary ? { ...project.stock, height: circumference(project.rotary) } : project.stock;
}

export function angleAt(y, rotary) {
  const sign = rotary.direction === 'negative' ? -1 : 1;
  return y * sign * degreesPerMm(rotary);
}
