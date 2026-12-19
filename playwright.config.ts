import { randomUUID } from "node:crypto";
import { defineConfig } from "@playwright/test";

// Keep mutable demo data, temporary credentials and the catalog off the user's server.
process.env.QA_OPERATOR ??= randomUUID();
process.env.QA_ADMIN ??= randomUUID();
const local = {
  NODE_ENV: "test",
  DATABASE_URL: "",
  ORS_KEY: "",
  PARTNER_SECRET: "",
  OPERATOR_TOKEN: "",
  ADMIN_TOKEN: "",
  LOCAL_DB_PATH: ".local/qa-4191",
  PORT: "4191",
};
export default defineConfig({
  testDir: "./tests",
  testMatch: "**/*.spec.ts",
  workers: 3,
  timeout: 45_000,
  expect: { timeout: 8_000 },
  use: {
    baseURL: "http://127.0.0.1:4191",
    locale: "ru-RU",
    colorScheme: "light",
    hasTouch: true,
    viewport: { width: 390, height: 844 },
    actionTimeout: 9_000,
    navigationTimeout: 12_000,
    reducedMotion: "reduce",
    serviceWorkers: "block",
    screenshot: "only-on-failure",
    trace: "off",
  },
  projects: [
    { name: "chromium", use: { browserName: "chromium", isMobile: true } },
    { name: "webkit", use: { browserName: "webkit", isMobile: true } },
    { name: "firefox", use: { browserName: "firefox" }, grep: /smoke/ },
  ],
  webServer: [
    {
      command: "npm run start",
      url: "http://127.0.0.1:4191/health/ready",
      timeout: 120_000,
      env: local,
    },
    {
      command: "npm run start -- --demo",
      url: "http://127.0.0.1:4192/health/ready",
      timeout: 120_000,
      env: {
        ...local,
        DEMO_PORT: "4192",
        OPERATOR_TOKEN: process.env.QA_OPERATOR,
        ADMIN_TOKEN: process.env.QA_ADMIN,
        OPERATOR_STATIONS: "demo-1",
      },
    },
  ],
});
