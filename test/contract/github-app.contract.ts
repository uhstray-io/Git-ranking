/**
 * Live check of the GitHub App credentials (`npm run contract:github-app`, never in
 * `npm run check`). Answers the open questions about the App before it carries production
 * traffic, with about a dozen requests:
 *
 *   (a) minting an installation token (no body) works, and what rate-limit headers it shows;
 *   (b) the App token reads a public repository the App is not installed on
 *       (torvalds/linux), and which rate-limit bucket that counts against;
 *   (c) a conditional repeat (If-None-Match) answers 304, and whether `used` moved;
 *   (d) with GITHUB_TOKEN also set: whether App calls move the personal token's counter
 *       (GET /rate_limit before and after three App calls; /rate_limit itself is free);
 *   (e) a missing repository is a 404, a renamed one a 301 (not followed);
 *   (f) whether ETags differ between the App token, a second App token and the PAT.
 *
 * Reads GITHUB_APP_ID, GITHUB_APP_INSTALLATION_ID and GITHUB_APP_PRIVATE_KEY (and optionally
 * GITHUB_TOKEN) from the environment (vitest.contract.config.ts) or .dev.vars, and skips with
 * a message when the App is not configured. Prints statuses, rate-limit headers, ETag
 * comparisons and token lengths only: never a token, the JWT or the key.
 */
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import type { WorkerEnv } from "../../src/env";
import {
  accessTokensUrl,
  importAppKey,
  mintInstallationToken,
  parseAppConfig,
  signAppJwt,
} from "../../src/github-app";
import {
  GITHUB_API_ORIGIN,
  GITHUB_API_VERSION,
  repoApiUrl,
  usableToken,
} from "../../src/github-api";
import { userAgent } from "../../src/user-agent";

const workerEnv = env as WorkerEnv;
const config = parseAppConfig(workerEnv);
const pat = usableToken(workerEnv.GITHUB_TOKEN);
const someAppSecret =
  workerEnv.GITHUB_APP_ID !== undefined ||
  workerEnv.GITHUB_APP_INSTALLATION_ID !== undefined ||
  workerEnv.GITHUB_APP_PRIVATE_KEY !== undefined;

/** Why the check does not run, or undefined when it does. */
const skipReason =
  config !== undefined
    ? undefined
    : someAppSecret
      ? "some GITHUB_APP_* secrets are set, but not all three are present and well-formed (the Worker would ignore the App too)"
      : "set GITHUB_APP_ID, GITHUB_APP_INSTALLATION_ID and GITHUB_APP_PRIVATE_KEY (environment or .dev.vars) to run it";

const RATE_HEADERS = [
  "x-ratelimit-limit",
  "x-ratelimit-remaining",
  "x-ratelimit-used",
  "x-ratelimit-resource",
  "x-ratelimit-reset",
] as const;

function rateHeaders(res: Response): Record<string, string | null> {
  return Object.fromEntries(RATE_HEADERS.map((name) => [name, res.headers.get(name)]));
}

function headersFor(token: string, etag?: string): Headers {
  const headers = new Headers({
    accept: "application/vnd.github+json",
    "x-github-api-version": GITHUB_API_VERSION,
    "user-agent": userAgent(env.PUBLIC_ORIGIN),
    authorization: `Bearer ${token}`,
  });
  if (etag !== undefined) headers.set("if-none-match", etag);
  return headers;
}

/** One GET; the body is dropped (only status and headers are reported). */
async function get(url: string, token: string, etag?: string): Promise<Response> {
  const res = await fetch(url, { headers: headersFor(token, etag), redirect: "manual" });
  await res.body?.cancel();
  return res;
}

/** `resources.core` from GET /rate_limit (which does not count against the limit). */
async function coreUsage(token: string): Promise<Record<string, unknown> | undefined> {
  const res = await fetch(`${GITHUB_API_ORIGIN}/rate_limit`, { headers: headersFor(token) });
  if (res.status !== 200) {
    await res.body?.cancel();
    return { status: res.status };
  }
  const json: { resources?: { core?: Record<string, unknown> } } = await res.json();
  return json.resources?.core;
}

function report(label: string, value: unknown): void {
  console.log(`GitHub App contract: ${label}: ${JSON.stringify(value)}`);
}

const linux = repoApiUrl({ owner: "torvalds", repo: "linux" });
const hello = repoApiUrl({ owner: "octocat", repo: "Hello-World" });
const missing = repoApiUrl({ owner: "octocat", repo: "this-repo-does-not-exist-xyz" });
const renamed = repoApiUrl({ owner: "facebook", repo: "react" });

describe("GitHub App live contract", () => {
  // Shown as the test name, so the reason is visible however quiet the reporter is.
  it.runIf(skipReason !== undefined)(`SKIPPED: ${skipReason ?? ""}`, () => {
    console.log(`GitHub App contract: SKIPPED: ${skipReason ?? ""}`);
  });

  it.runIf(config !== undefined)(
    "mints a token, reads public repositories with it, and keeps its own allowance",
    async () => {
      if (config === undefined) return;
      const key = await importAppKey(config.pkcs8);
      const issuerKind = /^\d+$/.test(config.issuer) ? "App ID" : "Client ID";

      // (a) Mint, by hand so the answer's headers can be reported (same JWT code as the Worker).
      const jwt = await signAppJwt(key, config.issuer, Date.now());
      const mintRes = await fetch(accessTokensUrl(config.installationId), {
        method: "POST",
        headers: headersFor(jwt),
        redirect: "manual",
      });
      const mintBody: { token?: unknown; expires_at?: unknown } =
        mintRes.status === 201 ? await mintRes.json() : {};
      if (mintRes.status !== 201) await mintRes.body?.cancel();
      const token = typeof mintBody.token === "string" ? mintBody.token : "";
      report("(a) mint", {
        iss: issuerKind,
        status: mintRes.status,
        tokenLength: token.length,
        expiresAt: mintBody.expires_at,
        rateLimit: rateHeaders(mintRes),
      });
      expect(mintRes.status).toBe(201);
      expect(token).not.toBe("");

      const patBefore = pat === undefined ? undefined : await coreUsage(pat);

      // (b) A public repository the App is not installed on.
      const first = await get(linux, token);
      report("(b) GET torvalds/linux with the App token", {
        status: first.status,
        rateLimit: rateHeaders(first),
      });

      // (c) The same, conditional.
      const linuxEtag = first.headers.get("etag") ?? undefined;
      const again = await get(linux, token, linuxEtag);
      report("(c) conditional repeat", {
        status: again.status,
        is304: again.status === 304,
        usedBefore: first.headers.get("x-ratelimit-used"),
        usedAfter: again.headers.get("x-ratelimit-used"),
        usedUnchanged:
          first.headers.get("x-ratelimit-used") === again.headers.get("x-ratelimit-used"),
      });

      const helloApp = await get(hello, token);
      report("GET octocat/Hello-World with the App token", {
        status: helloApp.status,
        rateLimit: rateHeaders(helloApp),
      });

      // (d) Did three App calls move the personal token's counter?
      if (pat !== undefined) {
        const patAfter = await coreUsage(pat);
        report("(d) PAT core usage before and after three App calls", {
          before: patBefore,
          after: patAfter,
          separateBuckets: patBefore?.used === patAfter?.used,
        });
        report("(d) App token core usage", await coreUsage(token));
      } else {
        report("(d) skipped", "GITHUB_TOKEN is not set, so the two allowances cannot be compared");
      }

      // (e) Missing and renamed repositories.
      const notFound = await get(missing, token);
      const moved = await get(renamed, token);
      report("(e) missing and renamed", {
        missingStatus: notFound.status,
        renamedStatus: moved.status,
        renamedLocation: moved.headers.get("location"),
      });

      // (f) ETags per credential: a second App token (minted by the Worker's own code), the PAT.
      const second = await mintInstallationToken(config, key, {
        publicOrigin: env.PUBLIC_ORIGIN,
        fetch: fetch.bind(globalThis),
        now: () => new Date(),
      });
      const secondToken = second.ok ? second.token : undefined;
      const helloSecond = secondToken === undefined ? undefined : await get(hello, secondToken);
      const helloPat = pat === undefined ? undefined : await get(hello, pat);
      const appEtag = helloApp.headers.get("etag");
      report("(f) ETags of octocat/Hello-World", {
        secondMint: second.ok ? { ok: true, tokenLength: second.token.length } : second,
        secondTokenDiffers: secondToken === undefined ? null : secondToken !== token,
        sameAsSecondAppToken:
          helloSecond === undefined ? null : helloSecond.headers.get("etag") === appEtag,
        sameAsPat: helloPat === undefined ? null : helloPat.headers.get("etag") === appEtag,
      });

      expect(first.status).toBe(200);
      expect(helloApp.status).toBe(200);
      expect(notFound.status).toBe(404);
      expect(moved.status).toBe(301);
      expect(second.ok).toBe(true);
    },
  );
});
