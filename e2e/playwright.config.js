// Browser tests. They run the real site against the local server (in-memory data, dev sign-in).
// First time: cd e2e && npm install && npm run install-browser. Then: npm test.
// To point them at a deployed staging stack instead, the sign-in step would need Cognito test users; the local
// server keeps these tests fast and free.
import { defineConfig, devices } from '@playwright/test';

const PORT = 8791;
export default defineConfig({
  testDir: './tests',
  timeout: 60_000,
  fullyParallel: false,
  retries: process.env.CI ? 1 : 0,
  reporter: [['list']],
  use: { baseURL: `http://localhost:${PORT}`, trace: 'retain-on-failure' },
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'] } },
    { name: 'phone', use: { ...devices['Pixel 7'] } },
  ],
  webServer: {
    command: 'node ../scripts/local-server.js',
    url: `http://localhost:${PORT}`,
    env: { PORT: String(PORT) },
    reuseExistingServer: !process.env.CI,
  },
});
