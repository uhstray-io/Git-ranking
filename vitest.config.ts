import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// Tests run inside the real Workers runtime (workerd) via the Cloudflare
// Vitest plugin, using the bindings and vars declared in wrangler.jsonc.
// Docs: https://developers.cloudflare.com/workers/testing/vitest-integration/
export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.jsonc" },
      miniflare: {
        // Every global fetch() from the Worker under test is answered here with a 599, never by
        // the network (test/network.test.ts checks this). Tests that need upstream answers
        // inject a stub fetch instead.
        outboundService: () => new Response("network disabled in tests", { status: 599 }),
      },
    }),
  ],
  test: {
    // Only this checkout's tests: agent worktrees nested at .claude/worktrees/<name>/
    // carry their own copies of test/.
    include: ["test/**/*.test.ts"],
  },
});
