import fs from 'node:fs';
import { chromium, defineConfig, devices } from '@playwright/test';

const FRONTEND_PORT = process.env.FRONTEND_SMOKE_PORT || '4173';
const COMPANION_PORT = process.env.COMPANION_SMOKE_PORT || '4174';

function resolveChromiumExecutablePath() {
  if (process.env.PLAYWRIGHT_EXECUTABLE_PATH && fs.existsSync(process.env.PLAYWRIGHT_EXECUTABLE_PATH)) {
    return process.env.PLAYWRIGHT_EXECUTABLE_PATH;
  }
  try {
    const bundled = chromium.executablePath();
    if (bundled && fs.existsSync(bundled)) {
      return undefined;
    }
  } catch {
    // Fall through to system browser discovery when bundled Playwright binary is absent.
  }

  const candidates = [
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  ];
  return candidates.find((candidate) => fs.existsSync(candidate));
}

const fallbackExecutablePath = resolveChromiumExecutablePath();
const sharedLaunchOptions = fallbackExecutablePath ? { executablePath: fallbackExecutablePath } : undefined;

export default defineConfig({
  testDir: './tests/ui-smoke',
  timeout: 30_000,
  expect: {
    timeout: 5_000,
  },
  fullyParallel: false,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  workers: 1,
  outputDir: 'output/playwright/test-results',
  reporter: process.env.CI ? [['list'], ['html', { open: 'never', outputFolder: 'output/playwright/report' }]] : 'list',
  use: {
    trace: 'on-first-retry',
    screenshot: 'only-on-failure',
    ...(sharedLaunchOptions ? { launchOptions: sharedLaunchOptions } : {}),
  },
  projects: [
    {
      name: 'admin-desktop',
      testMatch: /admin\.spec\.js/,
      use: {
        ...devices['Desktop Chrome'],
        baseURL: `http://127.0.0.1:${FRONTEND_PORT}`,
      },
    },
    {
      name: 'companion-desktop',
      testMatch: /companion\.spec\.js/,
      use: {
        ...devices['Desktop Chrome'],
        baseURL: `http://127.0.0.1:${COMPANION_PORT}`,
      },
    },
    {
      name: 'companion-mobile',
      testMatch: /companion\.spec\.js/,
      use: {
        ...devices['Pixel 5'],
        baseURL: `http://127.0.0.1:${COMPANION_PORT}`,
      },
    },
  ],
  webServer: [
    {
      command: `npm --prefix frontend run dev -- --host 127.0.0.1 --port ${FRONTEND_PORT}`,
      url: `http://127.0.0.1:${FRONTEND_PORT}`,
      reuseExistingServer: !process.env.CI,
      timeout: 120_000,
    },
    {
      command: `npm --prefix pet-companion-web run dev -- --host 127.0.0.1 --port ${COMPANION_PORT}`,
      url: `http://127.0.0.1:${COMPANION_PORT}`,
      reuseExistingServer: !process.env.CI,
      timeout: 120_000,
    },
  ],
});
