import { join } from 'node:path';
import { tmpdir } from 'node:os';

export const workDirectory = join(tmpdir(), 'openroute-cnc');
export const buildDirectory = join(workDirectory, 'build');
export const testDirectory = join(workDirectory, 'test-results');
