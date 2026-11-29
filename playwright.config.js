import { defineConfig } from '@playwright/test';
import { testDirectory } from './scripts/build-paths.js';

export default defineConfig({
  testDir: './src',
  testMatch: '**/*.spec.js',
  outputDir: testDirectory,
  workers: 1,
  timeout: 15000,
  use: {
    channel: process.env.OPENROUTE_BROWSER || 'chromium',
    viewport: { width: 1440, height: 940 },
    baseURL: 'http://127.0.0.1:4186',
    headless: true,
  },
  webServer: {
    command: 'npm run dev -- --port 4186 --strictPort',
    url: 'http://127.0.0.1:4186',
    reuseExistingServer: false,
    timeout: 12000,
  },
});
