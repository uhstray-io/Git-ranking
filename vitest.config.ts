import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// Tests run inside the real Workers runtime (workerd) via the Cloudflare
// Vitest plugin, using the bindings and vars declared in wrangler.jsonc.
// Docs: https://developers.cloudflare.com/workers/testing/vitest-integration/
export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.jsonc" },
    }),
  ],
  test: {
    // Only this checkout's tests: agent worktrees nested at .claude/worktrees/<name>/
    // carry their own copies of test/.
    include: ["test/**/*.test.ts"],
  },
});
