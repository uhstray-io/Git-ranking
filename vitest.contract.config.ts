import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// Live contract checks against real upstreams: `npm run contract:risingrepos`.
// NOT part of `npm run check` or CI: it needs the network and depends on live data.
// Unlike vitest.config.ts, outbound requests reach the real network here.
export default defineConfig({
  plugins: [cloudflareTest({ wrangler: { configPath: "./wrangler.jsonc" } })],
  test: {
    include: ["test/contract/**/*.contract.ts"],
    testTimeout: 20_000,
  },
});
