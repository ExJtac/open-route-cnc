import { test, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { buildDirectory } from '../scripts/build-paths.js';

const step = (page, name) => page.getByRole('navigation', { name: 'Workflow' }).getByRole('button', { name, exact: true });
const stage = page => page.locator('#drawing');

test('sample job previews actual moves and exports a reviewed Grbl file', async ({ page }) => {
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Design workspace' })).toBeVisible();
  await expect(stage(page).locator('[data-vector]')).toHaveCount(10);
  await step(page, 'Toolpaths').click();
  await expect(page.getByRole('heading', { name: 'Toolpath planner' })).toBeVisible();
  await expect(page.getByRole('button', { name: /Carve maker’s mark/ })).toContainText('Ready');
  await step(page, 'Preview').click();
  await page.getByRole('button', { name: 'Go to start' }).click();
  await expect(page.locator('#playback-label')).toHaveText('0%');
  await page.getByRole('button', { name: 'Play', exact: true }).click();
  await expect.poll(async () => Number((await page.locator('#playback-label').textContent()).replace('%', ''))).toBeGreaterThan(0);
  await page.getByRole('button', { name: 'Pause', exact: true }).click();
  await page.getByRole('slider', { name: 'Playback position' }).fill('1000');
  await page.getByRole('button', { name: '3D stock' }).click();
  await expect(page.getByLabel('Approximate isometric stock removal')).toBeVisible();
  await expect(page.locator('#preview-error')).toBeHidden();
  await step(page, 'Export').click();
  await page.getByRole('button', { name: 'Review G-code' }).click();
  await expect(page.getByLabel('Generated G-code')).toContainText('G0 Z6.0000');
  await expect(page.getByRole('button', { name: 'Download selected file' })).toBeDisabled();
  await page.getByLabel('I checked these job settings for my machine.').check();
  const downloadEvent = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download selected file' }).click();
  const file = await downloadEvent;
  expect(file.suggestedFilename()).toBe('contour-tray-01-clear-tray-recess.nc');
  expect(await readFile(await file.path(), 'utf8')).toMatch(/G0 Z6.0000\nM5\nM2\n$/);
  expect(errors).toEqual([]);
});

test('review can combine adjacent same-tool toolpaths and downloads the ordered Grbl program', async ({ page }) => {
  await page.goto('/');
  await step(page, 'Export').click();
  await page.getByRole('button', { name: 'Review G-code' }).click();
  const filePicker = page.getByLabel('Toolpath file');
  await expect(filePicker.locator('option')).toHaveCount(4);
  await page.getByLabel('I checked these job settings for my machine.').check();
  await page.getByLabel('Program layout').selectOption('combined');
  await expect(filePicker.locator('option')).toHaveCount(3);
  await expect(page.getByRole('button', { name: 'Download selected file' })).toBeDisabled();
  await filePicker.selectOption('1');
  const preview = page.getByLabel('Generated G-code');
  await expect(preview).toContainText('(02 Engrave contour lines)');
  await expect(preview).toContainText('(03 Carve makers mark)');
  await page.getByLabel('I checked these job settings for my machine.').check();
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download selected file' }).click();
  const file = await download;
  expect(file.suggestedFilename()).toBe('contour-tray-02-03-60-v-bit.nc');
  expect(await readFile(await file.path(), 'utf8')).toBe(await preview.textContent());
  await page.getByLabel('Program layout').selectOption('separate');
  await expect(filePicker.locator('option')).toHaveCount(4);
});

test('EdingCNC dwell persists and Centroid review identifies large relief files', async ({ page }) => {
  await page.goto('/');
  const machineSetup = page.getByRole('button', { name: 'Machine setup' });
  const settings = page.getByRole('dialog', { name: 'Machine setup' });
  await machineSetup.click();
  await settings.getByLabel('Post processor').selectOption('eding');
  await settings.getByLabel('EdingCNC G04 dwell units').selectOption('ms');
  await settings.getByLabel('Spindle control').selectOption('controlled');
  await settings.getByLabel('Controlled spindle start delay').fill('1.25');
  await settings.getByRole('button', { name: 'Apply settings' }).click();
  await page.reload();
  await step(page, 'Export').click();
  await page.getByRole('button', { name: 'Review G-code' }).click();
  const review = page.getByRole('dialog', { name: 'Review machine files' });
  await expect(review.getByLabel('Generated G-code')).toContainText('G4 P1250');
  await review.getByLabel('I checked these job settings for my machine.').check();
  const download = page.waitForEvent('download');
  await review.getByRole('button', { name: 'Download selected file' }).click();
  expect((await download).suggestedFilename()).toBe('contour-tray-01-clear-tray-recess.cnc');
  await review.getByRole('button', { name: 'Close dialog' }).click();

  await page.getByRole('button', { name: 'New', exact: true }).click();
  await page.getByRole('button', { name: 'Sample relief' }).click();
  await machineSetup.click();
  await settings.getByLabel('Post processor').selectOption('centroid');
  await expect(settings.getByLabel('EdingCNC G04 dwell units')).toBeHidden();
  await settings.getByRole('button', { name: 'Apply settings' }).click();
  await step(page, 'Export').click();
  await page.getByRole('button', { name: 'Review G-code' }).click();
  await expect(review.getByText(/files are larger than 50 kB/)).toBeVisible();
  await expect(review.getByLabel('Generated G-code')).toContainText('G52 X0 Y0 Z0');
});

test('a new project draws, edits, saves, and reloads a vector without losing drafts', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'New', exact: true }).click();
  await page.getByRole('button', { name: 'Blank job' }).click();
  await expect(stage(page).locator('[data-vector]')).toHaveCount(0);
  await page.getByRole('button', { name: 'Rectangle (R)' }).click();
  const box = await stage(page).boundingBox();
  await page.mouse.move(box.x + box.width * 0.44, box.y + box.height * 0.4);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.63, box.y + box.height * 0.58, { steps: 8 });
  await page.mouse.up();
  await expect(stage(page).locator('[data-vector]')).toHaveCount(1);
  await page.getByLabel('Left X', { exact: true }).fill('60');
  await page.getByLabel('Width', { exact: true }).click();
  await expect(page.getByLabel('Left X', { exact: true })).toHaveValue('60');
  const save = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Save project' }).click();
  const projectPath = await (await save).path();
  const saved = JSON.parse(await readFile(projectPath, 'utf8'));
  expect(Math.min(...saved.shapes[0].points.map(pt => pt.x))).toBeCloseTo(60);
  await page.reload();
  await expect(stage(page).locator('[data-vector]')).toHaveCount(1);
  await page.locator('#file-picker').setInputFiles({ name: 'saved.oroute', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(saved)) });
  await page.getByRole('dialog').getByRole('button', { name: 'Open project' }).click();
  await expect(stage(page).locator('[data-vector]')).toHaveCount(1);
});

test('SVG import applies the viewBox and group transforms and preserves the job after unsupported input', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'New', exact: true }).click();
  await page.getByRole('button', { name: 'Blank job' }).click();
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="100mm" height="80mm" viewBox="0 0 100 80"><g transform="translate(10 5)"><path id="Fixture" d="M10 10H40V30H10Z"/><circle id="Bore" cx="55" cy="25" r="8"/></g></svg>';
  const picker = page.locator('#file-picker');
  await picker.setInputFiles({ name: 'fixture.svg', mimeType: 'image/svg+xml', buffer: Buffer.from(svg) });
  await expect(stage(page).locator('[data-vector]')).toHaveCount(2);
  await page.getByRole('button', { name: /Fixture Closed/ }).click();
  await expect(page.getByLabel('Left X', { exact: true })).toHaveValue('20');
  await expect(page.getByLabel('Bottom Y', { exact: true })).toHaveValue('45');
  await expect(page.getByLabel('Width', { exact: true })).toHaveValue('30');
  await page.getByRole('button', { name: /Bore Closed/ }).click();
  await expect(page.getByLabel('Width', { exact: true })).toHaveValue('16');
  await picker.setInputFiles({ name: 'invalid.svg', mimeType: 'image/svg+xml', buffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><text x="10" y="10">Unsupported</text></svg>') });
  await expect(page.getByRole('status')).toContainText('Convert text');
  await expect(stage(page).locator('[data-vector]')).toHaveCount(2);
  await step(page, 'Toolpaths').click();
  await page.getByRole('button', { name: 'Add toolpath' }).click();
  await page.getByRole('button', { name: /Pocket Clear a flat-bottom recess/ }).click();
  await expect(page.getByRole('button', { name: 'Pocket Ready' })).toBeVisible();
});

test('mobile stays within the viewport and machine limits produce an export blocker', async ({ page }) => {
  await page.setViewportSize({ width: 393, height: 852 });
  await page.goto('/');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(393);
  await page.getByRole('button', { name: 'Machine setup' }).click();
  await page.getByLabel('Usable X', { exact: true }).fill('90');
  await page.getByRole('button', { name: 'Apply settings' }).click();
  await step(page, 'Export').click();
  await expect(page.getByText('Stock exceeds the configured XY work envelope.', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Review G-code' })).toBeDisabled();
});

test('the production HTML opens directly with network disabled', async ({ page, context }) => {
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await context.setOffline(true);
  await page.goto(pathToFileURL(join(buildDirectory, 'index.html')).href);
  await expect(page.getByRole('heading', { name: 'Design workspace' })).toBeVisible();
  await expect(stage(page).locator('[data-vector]')).toHaveCount(10);
  expect(errors).toEqual([]);
});

test('sample relief displays a target and machined stock, then exports varying-Z finishing for MASSO', async ({ page }) => {
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto('/');
  await page.getByRole('button', { name: 'New', exact: true }).click();
  await page.getByRole('button', { name: 'Sample relief' }).click();
  await expect(page.getByLabel('Project name')).toHaveValue('Dune relief');
  await expect(page.locator('svg .relief-footprint')).toHaveCount(1);
  await page.getByRole('button', { name: 'Preview target relief' }).click();
  await expect(page.getByLabel('Target relief surface')).toBeVisible();
  await expect(page.locator('#preview-error')).toBeHidden();
  await page.getByRole('button', { name: '3D stock', exact: true }).click();
  await expect(page.getByLabel('Approximate isometric stock removal')).toBeVisible();
  await expect(page.locator('#preview-error')).toBeHidden();
  await step(page, 'Toolpaths').click();
  await expect(page.getByRole('button', { name: '3D roughing Ready' })).toBeVisible();
  await expect(page.getByRole('button', { name: '3D finishing Ready' })).toBeVisible();
  await page.getByRole('button', { name: '3D finishing Ready' }).click();
  await expect(page.getByLabel('Raster direction')).toHaveValue('y');
  await expect(page.getByLabel('Tool', { exact: true })).toHaveValue('ball-3');

  await page.getByRole('button', { name: 'Machine setup' }).click();
  await page.getByLabel('Post processor').selectOption('masso');
  await page.getByLabel('Spindle control').selectOption('controlled');
  await page.getByLabel('Controlled spindle start delay').fill('1.25');
  await page.getByRole('button', { name: 'Apply settings' }).click();
  await step(page, 'Export').click();
  await page.getByRole('button', { name: 'Review G-code' }).click();
  await page.getByLabel('Toolpath file').selectOption('1');
  await expect(page.getByLabel('Generated G-code')).toContainText('G4 P1250');
  await expect(page.getByLabel('Generated G-code')).toContainText('M30');
  await expect(page.getByLabel('Generated G-code')).not.toContainText('G49');
  await page.getByLabel('I checked these job settings for my machine.').check();
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download selected file' }).click();
  const file = await download;
  expect(file.suggestedFilename()).toBe('dune-relief-02-3d-finishing.nc');
  const code = await readFile(await file.path(), 'utf8');
  const depths = new Set([...code.matchAll(/^G1 X[^\n]+Z(-\d+\.\d+) F/gm)].map(match => match[1]));
  expect(depths.size).toBeGreaterThan(20);
  expect(errors).toEqual([]);
});

test('a finishing scallop target tightens the shown spacing and persists into reviewed G-code', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'New', exact: true }).click();
  await page.getByRole('button', { name: 'Sample relief' }).click();
  await step(page, 'Toolpaths').click();
  const finishing = page.getByRole('button', { name: '3D finishing Ready' });
  await finishing.click();
  await expect(page.getByText('Raster row spacing 0.5478 mm')).toBeVisible();
  const target = page.getByLabel('Flat-surface scallop target (0 for tool stepover)');
  await target.fill('0.014');
  await target.press('Tab');
  await expect(page.getByText('Raster row spacing 0.42 mm')).toBeVisible();
  await page.reload();
  await step(page, 'Toolpaths').click();
  await finishing.click();
  await expect(target).toHaveValue('0.014');
  await step(page, 'Export').click();
  await page.getByRole('button', { name: 'Review G-code' }).click();
  await page.getByLabel('Toolpath file').selectOption('1');
  const code = await page.getByLabel('Generated G-code').textContent();
  const rows = [...new Set([...code.matchAll(/^G0 X([\d.]+) Y/gm)].map(match => Number(match[1])))].sort((a, b) => a - b);
  expect(rows.length).toBeGreaterThan(100);
  expect(Math.max(...rows.slice(1).map((x, index) => x - rows[index]))).toBeCloseTo(0.42, 4);
});

test('an imported STL creates a relief, can be machined without vectors, and survives an invalid replacement', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'New', exact: true }).click();
  await page.getByRole('button', { name: 'Blank job' }).click();
  const vertices = [
    [[0, 0, 0], [20, 0, 4], [20, 10, 4]],
    [[0, 0, 0], [20, 10, 4], [0, 10, 0]],
  ];
  const stl = ['solid Ramp', ...vertices.flatMap(face => [
    'facet normal 0 0 1', 'outer loop', ...face.map(v => `vertex ${v.join(' ')}`), 'endloop', 'endfacet',
  ]), 'endsolid Ramp'].join('\n');
  const picker = page.locator('#file-picker');
  await picker.setInputFiles({ name: 'Ramp.stl', mimeType: 'model/stl', buffer: Buffer.from(stl) });
  await expect(page.getByLabel('Model name')).toHaveValue('Ramp');
  await expect(page.getByLabel('Width', { exact: true })).toHaveValue('20');
  await expect(page.getByLabel('Length', { exact: true })).toHaveValue('10');
  await expect(page.getByLabel('Relief depth', { exact: true })).toHaveValue('4');
  await picker.setInputFiles({ name: 'Broken.stl', mimeType: 'model/stl', buffer: Buffer.from('solid Broken') });
  await expect(page.getByRole('status')).toContainText('Invalid ASCII STL end of solid');
  await expect(page.getByLabel('Model name')).toHaveValue('Ramp');
  await step(page, 'Toolpaths').click();
  await page.getByRole('button', { name: 'Add toolpath' }).click();
  await page.getByRole('button', { name: /3D roughing Clear a relief/ }).click();
  await expect(page.getByRole('button', { name: '3D roughing Ready' })).toBeVisible();
  await page.reload();
  await expect(page.locator('svg .relief-footprint')).toHaveCount(1);
  await step(page, 'Toolpaths').click();
  await expect(page.getByRole('button', { name: '3D roughing Ready' })).toBeVisible();
});

test('an SVG outline with a hole can use automatic raster V-carving', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'New', exact: true }).click();
  await page.getByRole('button', { name: 'Blank job' }).click();
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="100mm" height="80mm" viewBox="0 0 100 80"><path d="M10 10H50V42H10Z M24 21H36V31H24Z"/></svg>';
  await page.locator('#file-picker').setInputFiles({ name: 'Letter.svg', mimeType: 'image/svg+xml', buffer: Buffer.from(svg) });
  await expect(stage(page).locator('[data-vector]')).toHaveCount(2);
  await step(page, 'Toolpaths').click();
  await page.getByRole('button', { name: 'Add toolpath' }).click();
  await page.getByRole('button', { name: /V-carve Vary depth/ }).click();
  await expect(page.getByRole('button', { name: 'V-carve Ready' })).toBeVisible();
  await expect(page.getByText('Automatic uses raster carving for these outlines.')).toBeVisible();
  await page.getByLabel('V-carve strategy').selectOption('medial');
  await expect(page.getByText(/Medial V-carving needs separate/)).toBeVisible();
  await page.getByLabel('V-carve strategy').selectOption('raster');
  await expect(page.getByRole('button', { name: 'V-carve Ready' })).toBeVisible();
});

test('selected vector boundaries constrain a 3D operation and are editable in the planner', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'New', exact: true }).click();
  await page.getByRole('button', { name: 'Sample relief' }).click();
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="85mm" height="65mm" viewBox="0 0 85 65"><path id="Window" d="M20 20H65V45H20Z"/></svg>';
  await page.locator('#file-picker').setInputFiles({ name: 'Window.svg', mimeType: 'image/svg+xml', buffer: Buffer.from(svg) });
  await expect(stage(page).locator('.vector.chosen')).toHaveCount(1);
  await step(page, 'Toolpaths').click();
  await page.getByRole('button', { name: 'Add toolpath' }).click();
  await page.getByRole('button', { name: /3D finishing Finish a relief/ }).click();
  await expect(page.getByLabel('Machining boundary')).toHaveValue('vectors');
  await expect(page.getByText('1 assigned vector', { exact: true })).toBeVisible();
  await expect(stage(page).locator('path.relief-margin')).toHaveCount(1);
  await page.getByLabel('Machining boundary').selectOption('stock');
  await expect(stage(page).locator('rect.relief-margin')).toHaveCount(1);
  await page.getByLabel('Machining boundary').selectOption('vectors');
  await expect(stage(page).locator('path.relief-margin')).toHaveCount(1);
});

test('the nesting preview interlocks concave parts and applying it is undoable', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'New', exact: true }).click();
  await page.getByRole('button', { name: 'Blank job' }).click();
  await page.getByLabel('Width (X)', { exact: true }).fill('28');
  await page.getByLabel('Width (X)', { exact: true }).press('Tab');
  await page.getByLabel('Length (Y)', { exact: true }).fill('28');
  await page.getByLabel('Length (Y)', { exact: true }).press('Tab');
  const data = '<svg xmlns="http://www.w3.org/2000/svg" width="45mm" height="28mm" viewBox="0 0 45 28"><path id="Bracket" d="M0 28H25V21H7V3H0Z"/><path id="Tile" d="M28 28H43V13H28Z"/></svg>';
  await page.locator('#file-picker').setInputFiles({ name: 'Parts.svg', mimeType: 'image/svg+xml', buffer: Buffer.from(data) });
  const tile = page.locator('#drawing [data-vector]').nth(1).locator('.geometry');
  await expect(tile).toHaveAttribute('d', /^M28,/);
  await page.getByRole('button', { name: 'Nest parts' }).click();
  await page.getByLabel('Part spacing').fill('1');
  await page.getByLabel('Stock border').fill('1');
  await page.getByLabel('Rotation increment').selectOption('0');
  await page.getByRole('button', { name: 'Calculate layout' }).click();
  await expect(page.getByText('2 of 2 parts placed.')).toBeVisible();
  await expect(tile).toHaveAttribute('d', /^M28,/);
  await page.getByRole('button', { name: 'Apply layout' }).click();
  await expect(tile).not.toHaveAttribute('d', /^M28,/);
  await page.getByRole('button', { name: 'Undo (⌘/Ctrl+Z)' }).click();
  await expect(tile).toHaveAttribute('d', /^M28,/);
});

test('the rotary sample previews wrapped paths and exports a LinuxCNC A-axis program', async ({ page }) => {
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto('/');
  await page.getByRole('button', { name: 'New', exact: true }).click();
  await page.getByRole('button', { name: 'Sample rotary', exact: true }).click();
  await expect(page.getByLabel('Project name')).toHaveValue('Rotary wave');
  await expect(page.getByLabel('Unwrapped length')).toHaveValue('188.496');
  await step(page, 'Preview').click();
  await page.getByRole('button', { name: 'Rotary view' }).click();
  await expect(page.getByLabel('Wrapped A-axis toolpaths')).toBeVisible();
  await expect(page.getByText(/dashed lines are on the far half/)).toBeVisible();
  await expect(page.locator('#preview-error')).toBeHidden();
  await step(page, 'Export').click();
  await page.getByRole('button', { name: 'Review G-code' }).click();
  const code = await page.getByLabel('Generated G-code').textContent();
  expect(code).toMatch(/G0 Y0\.0000/);
  expect(code).toMatch(/G0 X12\.0000 A58\.50000/);
  expect(code).toMatch(/G93\nG1 X[\d.]+ A[\d.]+ Z-0\.5000 F[\d.]+/);
  expect(errors).toEqual([]);
});

test('rotary relief previews the wrapped cutter and exports separate LinuxCNC roughing and finishing', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'New', exact: true }).click();
  await page.getByRole('button', { name: 'Sample rotary relief', exact: true }).click();
  await expect(page.getByLabel('Project name')).toHaveValue('Rotary dune');
  await step(page, 'Toolpaths').click();
  await expect(page.getByRole('button', { name: '3D roughing Ready' })).toBeVisible();
  await expect(page.getByRole('button', { name: '3D finishing Ready' })).toBeVisible();
  await step(page, 'Preview').click();
  await page.getByRole('button', { name: 'Unwrapped target' }).click();
  await expect(page.getByLabel('Target relief surface')).toBeVisible();
  await page.getByRole('button', { name: 'Rotary view' }).click();
  await expect(page.getByLabel('Wrapped A-axis toolpaths')).toBeVisible();
  await expect(page.locator('#preview-error')).toBeHidden();
  await step(page, 'Export').click();
  await page.getByRole('button', { name: 'Review G-code' }).click();
  await page.getByLabel('Toolpath file').selectOption('1');
  const code = await page.getByLabel('Generated G-code').textContent();
  expect(code).toMatch(/G93\nG1 X\S+ A\S+ Z-\S+ F/);
  expect(code).toMatch(/G94\nM5\nM2\n$/);
});

test('native CRV inspection shows the stored image and can transfer stock into a blank job', async ({ page }) => {
  const { fixtureCrv } = await import('./crv/fixture.js');
  await page.goto('/');
  const picker = page.locator('#file-picker');
  await picker.setInputFiles({ name: 'Fixture.crv', mimeType: 'application/octet-stream', buffer: fixtureCrv() });
  const modal = page.getByRole('dialog', { name: 'Vectric project inspection' });
  await expect(modal).toBeVisible();
  await expect(modal.getByRole('img', { name: 'Embedded Vectric drawing preview' })).toBeVisible();
  await expect(modal.locator('img')).toHaveJSProperty('naturalWidth', 1);
  await expect(modal.getByText('230 mm', { exact: true })).toBeVisible();
  await expect(page.getByLabel('Project name')).toHaveValue('Contour tray');
  await modal.getByRole('button', { name: 'Start job with this stock' }).click();
  await expect(page.getByLabel('Project name')).toHaveValue('Fixture');
  await expect(page.getByLabel('Width (X)', { exact: true })).toHaveValue('230');
  await expect(stage(page).locator('[data-vector]')).toHaveCount(0);
  await picker.setInputFiles({ name: 'Broken.crv', mimeType: 'application/octet-stream', buffer: Buffer.from('broken') });
  await expect(page.getByRole('status')).toContainText('Choose a Vectric .crv file');
  await expect(page.getByLabel('Project name')).toHaveValue('Fixture');
});

test('native CRV contours become editable vectors and produce a fresh reviewed program', async ({ page }) => {
  const { fixtureCrv } = await import('./crv/fixture.js');
  await page.goto('/');
  await page.locator('#file-picker').setInputFiles({ name: 'Imported.crv', mimeType: 'application/octet-stream',
    buffer: fixtureCrv({ contours: {} }) });
  const modal = page.getByRole('dialog', { name: 'Vectric project inspection' });
  await expect(modal.getByText('2 editable contours available.', { exact: false })).toBeVisible();
  await expect(modal.getByText('1 source object requires SVG or DXF transfer.', { exact: false })).toBeVisible();
  await modal.getByRole('button', { name: 'Import editable contours' }).click();
  await expect(page.getByLabel('Project name')).toHaveValue('Imported');
  await expect(stage(page).locator('[data-vector]')).toHaveCount(2);
  await page.getByRole('button', { name: 'Vectors', exact: true }).click();
  await page.getByRole('button', { name: 'Parts · 1 Closed' }).click();
  await expect(page.getByLabel('Left X', { exact: true })).toHaveValue('10');
  await page.getByLabel('Left X', { exact: true }).fill('12');
  await page.getByLabel('Left X', { exact: true }).press('Tab');
  await expect(page.getByLabel('Left X', { exact: true })).toHaveValue('12');

  await step(page, 'Toolpaths').click();
  await page.getByRole('button', { name: 'Add toolpath' }).click();
  await page.getByRole('button', { name: /Profile Follow an edge/ }).click();
  await expect(page.getByRole('button', { name: 'Profile Ready' })).toBeVisible();
  await step(page, 'Preview').click();
  await expect(page.locator('#preview-error')).toBeHidden();
  await step(page, 'Export').click();
  await page.getByRole('button', { name: 'Review G-code' }).click();
  await expect(page.getByLabel('Generated G-code')).toContainText('G1 Z-2.0000');
  await page.getByLabel('I checked these job settings for my machine.').check();
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download selected file' }).click();
  const file = await download;
  expect(file.suggestedFilename()).toBe('imported-01-profile.nc');
  expect(await readFile(await file.path(), 'utf8')).toMatch(/G1 Z-2\.0000 F150\.00/);
});

test('a profile ramp is saved and posts a sloped Z entry', async ({ page }) => {
  await page.goto('/');
  await step(page, 'Toolpaths').click();
  await page.getByRole('button', { name: /Release tray with tabs Ready/ }).click();
  const ramp = page.getByLabel('Ramp length (0 for plunge)', { exact: true });
  await ramp.fill('10');
  await ramp.press('Tab');
  await expect(ramp).toHaveValue('10');
  await page.reload();
  await step(page, 'Toolpaths').click();
  await page.getByRole('button', { name: /Release tray with tabs Ready/ }).click();
  await expect(ramp).toHaveValue('10');
  await step(page, 'Preview').click();
  await expect(page.locator('#preview-error')).toBeHidden();
  await step(page, 'Export').click();
  await page.getByRole('button', { name: 'Review G-code' }).click();
  await page.getByLabel('Toolpath file').selectOption('3');
  const code = await page.getByLabel('Generated G-code').textContent();
  expect(code).toMatch(/G1 Z0\.0000 F150\.0000\nG1 X[^\n]+ Z-[\d.]+ F[\d.]+/);
});

test('a native CRV group stays selectable after reopening and supplies all its curves to V-carve', async ({ page }) => {
  const { fixtureCrv } = await import('./crv/fixture.js');
  await page.goto('/');
  await page.locator('#file-picker').setInputFiles({ name: 'Grouped.crv', mimeType: 'application/octet-stream',
    buffer: fixtureCrv({ contours: { grouped: true } }) });
  const modal = page.getByRole('dialog', { name: 'Vectric project inspection' });
  await expect(modal.getByText('4 editable contours available.', { exact: false })).toBeVisible();
  await modal.getByRole('button', { name: 'Import editable contours' }).click();
  await page.reload();
  await page.getByRole('button', { name: 'Vectors', exact: true }).click();
  await page.getByRole('button', { name: 'Parts · 2.1.1 Closed', exact: true }).click();
  await page.getByRole('button', { name: 'Select source group' }).click();
  await expect(page.getByText('2 selected', { exact: true })).toBeVisible();
  await step(page, 'Toolpaths').click();
  await page.getByRole('button', { name: 'Add toolpath' }).click();
  await page.getByRole('button', { name: /V-carve Vary depth/ }).click();
  await expect(page.getByText('2 assigned vectors', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'V-carve Ready' })).toBeVisible();
  await step(page, 'Preview').click();
  await expect(page.locator('#preview-error')).toBeHidden();
  await step(page, 'Export').click();
  await page.getByRole('button', { name: 'Review G-code' }).click();
  await expect(page.getByLabel('Generated G-code')).toContainText('G1');
});

test('CRV inspection reads live text and saved profiles and imports an opt-in disabled draft', async ({ page }) => {
  const { fixtureCrv } = await import('./crv/fixture.js');
  await page.goto('/');
  await page.locator('#file-picker').setInputFiles({ name: 'Drafts.crv', mimeType: 'application/octet-stream',
    buffer: fixtureCrv({ contours: { liveText: true }, savedToolpaths: {} }) });
  const modal = page.getByRole('dialog', { name: 'Vectric project inspection' });
  await modal.getByText('Live text (1)', { exact: true }).click();
  await expect(modal.getByText(/HELLO SHOP/)).toBeVisible();
  await expect(modal.getByText(/Fixture Serif/)).toBeVisible();
  await modal.getByText('Saved toolpaths (1)', { exact: true }).click();
  await expect(modal.getByText(/Profile Outside · 3 mm cut depth/)).toBeVisible();
  const drafts = modal.getByLabel('Include disabled profile drafts (1)');
  await expect(drafts).not.toBeChecked();
  await drafts.check();
  await modal.getByRole('button', { name: 'Import editable contours' }).click();
  await expect(stage(page).locator('[data-vector]')).toHaveCount(2);
  await step(page, 'Export').click();
  await expect(page.getByRole('button', { name: 'Review G-code' })).toBeDisabled();
  await step(page, 'Toolpaths').click();
  await page.getByRole('button', { name: 'Fixture cutout Off' }).click();
  await expect(page.getByText('1 assigned vector', { exact: true })).toBeVisible();
  await expect(page.getByLabel('Tab width', { exact: true })).toHaveValue('4');
  await expect(page.getByLabel('Cut depth', { exact: true })).toHaveValue('3');
  await page.getByLabel('Include in export').check();
  await expect(page.getByRole('button', { name: 'Fixture cutout Ready' })).toBeVisible();
  await step(page, 'Export').click();
  await page.getByRole('button', { name: 'Review G-code' }).click();
  await expect(page.getByLabel('Generated G-code')).toContainText('Z-3.0000');
});

test('edits recovered CRV text and generates persistent cutter-ready outlines from a local font', async ({ page }) => {
  const { fixtureCrv } = await import('./crv/fixture.js');
  const { fixtureFont } = await import('./text/fixture.js');
  await page.goto('/');
  await page.locator('#file-picker').setInputFiles({ name: 'Lettering.crv', mimeType: 'application/octet-stream',
    buffer: fixtureCrv({ contours: { liveText: true } }) });
  await page.getByRole('button', { name: 'Import editable contours' }).click();
  await page.getByRole('button', { name: 'HELLO SHOP' }).click();
  const editor = page.getByRole('dialog', { name: 'Edit live text' });
  await expect(editor.getByLabel('Baseline X')).toHaveValue('40');
  await expect(editor.getByLabel('Cap height')).toHaveValue('8');
  await editor.getByLabel('Text content').fill('O');
  await editor.getByRole('button', { name: 'Save text' }).click();
  await page.getByRole('button', { name: 'O', exact: true }).click();
  await editor.getByLabel('Outline font (.ttf or .otf)').setInputFiles({
    name: 'fixture.otf', mimeType: 'font/otf', buffer: Buffer.from(fixtureFont()),
  });
  await editor.getByRole('button', { name: 'Generate outlines' }).click();
  await expect(editor).toBeHidden();
  await expect(stage(page).locator('[data-vector]')).toHaveCount(4);
  await page.reload();
  await page.getByRole('button', { name: 'Text', exact: true }).click();
  await page.getByRole('button', { name: 'O', exact: true }).click();
  await expect(editor.getByLabel('Text content')).toHaveValue('O');
  await editor.getByRole('button', { name: 'Select outlines' }).click();
  await expect(page.getByText('2 selected', { exact: true })).toBeVisible();
  await step(page, 'Toolpaths').click();
  await page.getByRole('button', { name: 'Add toolpath' }).click();
  await page.getByRole('button', { name: /V-carve Vary depth/ }).click();
  await expect(page.getByRole('button', { name: 'V-carve Ready' })).toBeVisible();
  await step(page, 'Export').click();
  await page.getByRole('button', { name: 'Review G-code' }).click();
  await expect(page.getByLabel('Generated G-code')).toContainText('G1');
});

test('a saved V-carve draft waits for linked text and follows updated outlines', async ({ page }) => {
  const { fixtureCrv } = await import('./crv/fixture.js');
  const { fixtureFont } = await import('./text/fixture.js');
  await page.goto('/');
  await page.locator('#file-picker').setInputFiles({ name: 'Lettering drafts.crv', mimeType: 'application/octet-stream',
    buffer: fixtureCrv({ contours: { liveText: true }, savedToolpaths: { kind: 'vcarve' } }) });
  const draft = page.getByLabel('Include disabled toolpath drafts (1)');
  await expect(draft).not.toBeChecked();
  await draft.check();
  await page.getByRole('button', { name: 'Import editable contours' }).click();
  await step(page, 'Toolpaths').click();
  await page.getByRole('button', { name: 'Fixture lettering Off' }).click();
  await expect(page.getByText('1 linked text block', { exact: true })).toBeVisible();
  await page.getByLabel('Include in export').check();
  await expect(page.getByText(/Generate outlines for all linked text blocks/)).toBeVisible();
  await step(page, 'Export').click();
  await expect(page.getByRole('button', { name: 'Review G-code' })).toBeDisabled();
  await step(page, 'Design').click();
  await page.getByRole('button', { name: 'HELLO SHOP' }).click();
  const editor = page.getByRole('dialog', { name: 'Edit live text' });
  await editor.getByLabel('Text content').fill('O');
  await editor.getByLabel('Outline font (.ttf or .otf)').setInputFiles({
    name: 'fixture.otf', mimeType: 'font/otf', buffer: Buffer.from(fixtureFont()),
  });
  await editor.getByRole('button', { name: 'Generate outlines' }).click();
  await expect(editor).toBeHidden();
  await step(page, 'Toolpaths').click();
  await page.getByRole('button', { name: 'Fixture lettering Off' }).click();
  await page.getByRole('button', { name: 'Select assigned' }).click();
  await expect(stage(page).locator('.vector.chosen')).toHaveCount(3);
  await page.getByLabel('Include in export').check();
  await expect(page.getByRole('button', { name: 'Fixture lettering Ready' })).toBeVisible();
  await step(page, 'Preview').click();
  await expect(page.locator('.cut-motion')).toHaveCount(1);
  await step(page, 'Export').click();
  await page.getByRole('button', { name: 'Review G-code' }).click();
  await expect(page.getByLabel('Generated G-code')).toContainText('G1');
});

test('a saved pocket draft imports its nested contours and produces reviewed G-code', async ({ page }) => {
  const { fixtureCrv } = await import('./crv/fixture.js');
  await page.goto('/');
  await page.locator('#file-picker').setInputFiles({ name: 'Pocket draft.crv', mimeType: 'application/octet-stream',
    buffer: fixtureCrv({ inches: true, contours: { grouped: true }, savedToolpaths: { kind: 'pocket' } }) });
  const modal = page.getByRole('dialog', { name: 'Vectric project inspection' });
  await modal.getByText('Saved toolpaths (1)').click();
  await expect(modal.getByText('Pocket · 3 mm cut depth')).toBeVisible();
  await modal.getByLabel('Include disabled toolpath drafts (1)').check();
  await modal.getByRole('button', { name: 'Import editable contours' }).click();
  await step(page, 'Toolpaths').click();
  await page.getByRole('button', { name: 'Fixture pocket Off' }).click();
  await expect(page.getByText('2 assigned vectors', { exact: true })).toBeVisible();
  await expect(page.getByLabel('Start depth', { exact: true })).toHaveValue('1');
  await expect(page.getByLabel('Cut depth', { exact: true })).toHaveValue('3');
  await page.getByLabel('Include in export').check();
  await expect(page.getByRole('button', { name: 'Fixture pocket Ready' })).toBeVisible();
  await step(page, 'Export').click();
  await page.getByRole('button', { name: 'Review G-code' }).click();
  await expect(page.getByLabel('Generated G-code')).toContainText('Z-4.0000');
});

test('an imported cutter with unknown feed units waits for explicit rates before export', async ({ page }) => {
  const { fixtureCrv } = await import('./crv/fixture.js');
  await page.goto('/');
  await page.locator('#file-picker').setInputFiles({ name: 'Pocket cutter.crv', mimeType: 'application/octet-stream',
    buffer: fixtureCrv({ contours: { grouped: true }, savedToolpaths: { kind: 'pocket', tool: { rateUnits: 0 } } }) });
  await page.getByText('Saved toolpaths (1)').click();
  await expect(page.getByText(/Fixture end mill · 3.175 mm · Feed units unverified/)).toBeVisible();
  await page.getByLabel('Include disabled toolpath drafts (1)').check();
  await page.getByRole('button', { name: 'Import editable contours' }).click();
  await step(page, 'Toolpaths').click();
  await page.getByRole('button', { name: 'Fixture pocket Off' }).click();
  await expect(page.getByLabel('Tool', { exact: true }).locator('option:checked')).toHaveText('Fixture end mill');
  await page.getByLabel('Include in export').check();
  await expect(page.getByText(/Set cut and plunge feeds for the selected cutter/)).toBeVisible();
  await step(page, 'Export').click();
  await expect(page.getByRole('button', { name: 'Review G-code' })).toBeDisabled();
  await step(page, 'Toolpaths').click();
  await page.getByRole('button', { name: 'Set cutter feeds' }).click();
  await expect(page.getByLabel('Cut feed', { exact: true })).toHaveValue('');
  await expect(page.getByLabel('Plunge feed', { exact: true })).toHaveValue('');
  await expect(page.getByLabel('Diameter', { exact: true })).toHaveValue('3.175');
  await page.getByLabel('Cut feed', { exact: true }).fill('500');
  await page.getByLabel('Plunge feed', { exact: true }).fill('100');
  await page.getByRole('button', { name: 'Apply settings' }).click();
  await expect(page.getByRole('button', { name: 'Fixture pocket Ready' })).toBeVisible();
  await step(page, 'Export').click();
  await page.getByRole('button', { name: 'Review G-code' }).click();
  await expect(page.getByLabel('Generated G-code')).toContainText('F100');
});

test('a CRV relief can display its saved 3D preview and carry the ball nose into a new job', async ({ page }) => {
  const { fixtureCrv } = await import('./crv/fixture.js');
  await page.goto('/');
  await page.locator('#file-picker').setInputFiles({ name: 'Relief tool library.crv', mimeType: 'application/octet-stream',
    buffer: fixtureCrv({ savedToolpaths: { kind: 'finish3d', tool: {}, folders: true }, withPreview3d: true }) });
  const modal = page.getByRole('dialog', { name: 'Vectric project inspection' });
  await modal.getByText('3D preview', { exact: true }).click();
  const photo = modal.getByRole('img', { name: 'Embedded Vectric 3D preview' });
  await expect(photo).toBeVisible();
  await expect(photo).toHaveJSProperty('naturalWidth', 1);
  await modal.getByText('Saved toolpaths (2)', { exact: true }).click();
  await expect(modal.getByText('Carving / Options /', { exact: true })).toBeVisible();
  await modal.getByLabel('Keep all recovered cutters').check();
  await modal.getByRole('button', { name: 'Start job with this stock' }).click();
  await step(page, 'Toolpaths').click();
  await page.getByRole('button', { name: 'Tool library', exact: true }).click();
  await page.getByRole('button', { name: 'Fixture ball nose 3.175 mm' }).click();
  await expect(page.getByLabel('Cut feed', { exact: true })).toHaveValue('381');
});
