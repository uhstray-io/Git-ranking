/**
 * The Worker's environment: the generated `Env` (worker-configuration.d.ts, from the bindings
 * and `vars` in wrangler.jsonc) plus the secrets the Worker can use.
 *
 * Secrets are typed here, not in wrangler.jsonc: `GITHUB_TOKEN` is optional (without it the
 * site works as in Phase 1), and Cloudflare's docs say to "Declare optional secrets in your own
 * interface that extends your generated `Env`" rather than listing them in
 * `secrets.required`, which would make `wrangler deploy` fail while the secret is unset and
 * would stop `wrangler dev` loading undeclared `.dev.vars` keys
 * (https://developers.cloudflare.com/workers/configuration/secrets/, read 2026-12-26).
 */
export interface WorkerEnv extends Env {
  /**
   * Fine-grained GitHub personal access token, read-only access to public repositories
   * (decision D5). Set with `npx wrangler secret put GITHUB_TOKEN` (README "GitHub token"),
   * locally in `.dev.vars`. Used only by src/github-api.ts, sent only to api.github.com, and
   * never logged, cached or rendered.
   */
  readonly GITHUB_TOKEN?: string;
}
