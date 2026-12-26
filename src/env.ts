/**
 * The Worker's environment: the generated `Env` (worker-configuration.d.ts, from the bindings
 * and `vars` in wrangler.jsonc) plus the secrets the Worker can use.
 *
 * Secrets are typed here, not in wrangler.jsonc: they are all optional (without any, the site
 * works as in Phase 1), and Cloudflare's docs say to "Declare optional secrets in your own
 * interface that extends your generated `Env`" rather than listing them in
 * `secrets.required`, which would make `wrangler deploy` fail while the secret is unset and
 * would stop `wrangler dev` loading undeclared `.dev.vars` keys
 * (https://developers.cloudflare.com/workers/configuration/secrets/, read 2026-12-26).
 *
 * GitHub credentials, in order of preference (src/github-api.ts, src/github-app.ts): the
 * GitHub App (all three GITHUB_APP_* secrets set and well-formed), else GITHUB_TOKEN, else no
 * GitHub call. None of them is ever logged, cached or rendered; they go only to
 * api.github.com (the private key goes nowhere: it only signs the App's JWT).
 */
export interface WorkerEnv extends Env {
  /**
   * Fine-grained GitHub personal access token, read-only access to public repositories
   * (decision D5). Set with `npx wrangler secret put GITHUB_TOKEN` (README "GitHub token"),
   * locally in `.dev.vars`. Used only by src/github-api.ts, sent only to api.github.com, and
   * never logged, cached or rendered. The fallback when the GitHub App is not configured.
   */
  readonly GITHUB_TOKEN?: string;
  /**
   * The GitHub App's numeric App ID or its Client ID (the JWT `iss`; GitHub recommends the
   * Client ID). README "GitHub App".
   */
  readonly GITHUB_APP_ID?: string;
  /** The numeric id of the App's installation (the account it is installed on). */
  readonly GITHUB_APP_INSTALLATION_ID?: string;
  /**
   * The App's private key, PEM (PKCS#8 `BEGIN PRIVATE KEY` or PKCS#1 `BEGIN RSA PRIVATE KEY`,
   * as GitHub downloads it). Used only to sign the App's JWT in src/github-app.ts.
   */
  readonly GITHUB_APP_PRIVATE_KEY?: string;
}
