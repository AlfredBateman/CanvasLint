import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: 'e2e',
  testMatch: '*.e2e.ts',
  globalSetup: './e2e/global-setup.ts',
  workers: 1, // each test launches its own Chromium with the extension
  timeout: 30_000,
  reporter: 'list',
});
