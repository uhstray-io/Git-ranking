import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// Live contract checks against real upstreams: `npm run contract:risingrepos`, `contract:evanli`,
// `contract:star-history`, `contract:libhunt`, `contract:scorecard`, `contract:awesome`,
// `npm run contract:github` and `npm run contract:github-app`. NOT part of `npm run check` or
// CI: they need the network and depend on live data. Unlike vitest.config.ts, outbound
// requests reach the real network here.
//
// GitHub credentials from the environment (when set) are handed to the Worker under test as
// bindings, so the GitHub checks run authenticated; they are never printed. GITHUB_TOKEN:
// without it `contract:github` runs unauthenticated (a few requests, far under the anonymous
// 60 an hour). GITHUB_APP_ID, GITHUB_APP_INSTALLATION_ID and GITHUB_APP_PRIVATE_KEY: without
// all three `contract:github-app` skips. Values in .dev.vars reach the Worker as well.
const SECRET_NAMES = [
  "GITHUB_TOKEN",
  "GITHUB_APP_ID",
  "GITHUB_APP_INSTALLATION_ID",
  "GITHUB_APP_PRIVATE_KEY",
] as const;

const bindings: Record<string, string> = {};
for (const name of SECRET_NAMES) {
  const value = process.env[name];
  if (value !== undefined && value !== "") bindings[name] = value;
}

export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.jsonc" },
      ...(Object.keys(bindings).length === 0 ? {} : { miniflare: { bindings } }),
    }),
  ],
  test: {
    include: ["test/contract/**/*.contract.ts"],
    testTimeout: 20_000,
  },
});
