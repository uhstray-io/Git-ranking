import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// Live contract checks against real upstreams: `npm run contract:risingrepos` and
// `npm run contract:github`. NOT part of `npm run check` or CI: they need the network and
// depend on live data. Unlike vitest.config.ts, outbound requests reach the real network here.
//
// GITHUB_TOKEN from the environment (if set) is handed to the Worker under test as a binding,
// so `npm run contract:github` runs authenticated; it is never printed. Without it the GitHub
// check runs unauthenticated (a few requests, far under the anonymous 60 an hour).
const githubToken = process.env.GITHUB_TOKEN;

export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.jsonc" },
      ...(githubToken === undefined || githubToken === ""
        ? {}
        : { miniflare: { bindings: { GITHUB_TOKEN: githubToken } } }),
    }),
  ],
  test: {
    include: ["test/contract/**/*.contract.ts"],
    testTimeout: 20_000,
  },
});
