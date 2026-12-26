/**
 * GitHub App authentication (src/github-app.ts) and how the identity client uses it
 * (src/github-api.ts): key parsing (PKCS#1 and PKCS#8, however pasted), the JWT, minting and
 * its failures, the per-isolate token store (reuse, refresh, one shared mint, backoff), the
 * credential choice (App over GITHUB_TOKEN, fallbacks), the 401 re-mint and per-credential
 * budgets. The key is generated per run; no key file exists in the repository. No network.
 */
import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import {
  accessTokensUrl,
  appCredential,
  derLength,
  InstallationTokens,
  JWT_BACKDATE_SECONDS,
  JWT_LIFETIME_SECONDS,
  MINT_BACKOFF_MS,
  MINT_REQUEST_BODY,
  mintInstallationToken,
  normalizePem,
  parseAppConfig,
  parsePrivateKeyPem,
  pkcs1ToPkcs8,
  signAppJwt,
  TOKEN_REFRESH_MARGIN_MS,
  importAppKey,
  type AppConfig,
  type AppSecrets,
  type MintContext,
} from "../src/github-app";
import {
  budgetCacheKey,
  GITHUB_API_VERSION,
  repoApiUrl,
  resolveRepo,
  UNAUTHORIZED_PAUSE_SECONDS,
  type AppCredential,
  type IdentityContext,
  type RateBudget,
} from "../src/github-api";
import {
  failingFetch,
  fixedClock,
  generateTestAppKey,
  GITHUB_RECORDINGS as GH,
  hangingFetch,
  MemoryCache,
  replay,
  stubFetch,
  stubGitHub,
  toPem,
  type FetchCall,
  type Recording,
  type TestAppKey,
} from "./support";

const NOW = "2026-12-26T04:00:00.000Z";
const NOW_MS = Date.parse(NOW);
const NOW_S = NOW_MS / 1000;
const APP_ID = "123456";
const INSTALLATION_ID = "12345678";
const MINT_URL = accessTokensUrl(INSTALLATION_ID);
/** Made up; tests check none of these ever leaks. */
const APP_TOKEN = "ghs_TEST_ONLY_not_a_real_installation_token";
const PAT = "github_pat_TEST_ONLY_not_a_real_token";

const hello = { owner: "octocat", repo: "Hello-World" };
const HELLO_URL = repoApiUrl(hello);

let key: TestAppKey;
let secrets: AppSecrets;
let config: AppConfig;

beforeAll(async () => {
  key = await generateTestAppKey();
  secrets = {
    GITHUB_APP_ID: APP_ID,
    GITHUB_APP_INSTALLATION_ID: INSTALLATION_ID,
    GITHUB_APP_PRIVATE_KEY: key.pkcs1Pem,
  };
  const parsed = parseAppConfig(secrets);
  if (parsed === undefined) throw new Error("test key did not parse");
  config = parsed;
});

function bytesEqual(a: Uint8Array | undefined, b: Uint8Array): boolean {
  return a !== undefined && a.length === b.length && a.every((byte, i) => byte === b[i]);
}

/** A PEM marker line, built so no full marker string sits in this file. */
function marker(edge: "BEGIN" | "END", label: string): string {
  return `-----${edge} ${label}-----`;
}

/** A mint answer with a token expiring `minutes` after `fromMs`. */
function minted(token = APP_TOKEN, minutes = 60, fromMs = NOW_MS): Response {
  return new Response(
    JSON.stringify({
      token,
      expires_at: new Date(fromMs + minutes * 60_000).toISOString().replace(".000", ""),
    }),
    { status: 201, headers: { "content-type": "application/json; charset=utf-8" } },
  );
}

function mintContext(fetchImpl: typeof fetch, now = NOW): MintContext {
  return { publicOrigin: env.PUBLIC_ORIGIN, fetch: fetchImpl, now: fixedClock(now) };
}

function authorization(call: FetchCall | undefined): string | null {
  return new Headers(call?.init?.headers).get("authorization");
}

function decodeSegment(segment: string): unknown {
  const base64 = segment.replace(/-/g, "+").replace(/_/g, "/");
  return JSON.parse(atob(base64.padEnd(Math.ceil(base64.length / 4) * 4, "=")));
}

function base64urlBytes(segment: string): Uint8Array<ArrayBuffer> {
  const base64 = segment.replace(/-/g, "+").replace(/_/g, "/");
  const binary = atob(base64.padEnd(Math.ceil(base64.length / 4) * 4, "="));
  return Uint8Array.from(binary, (c) => c.charCodeAt(0));
}

// ---------- Key parsing ----------

describe("parsePrivateKeyPem", () => {
  it("wraps a PKCS#1 key in exactly the PKCS#8 envelope Web Crypto exports", () => {
    expect(bytesEqual(pkcs1ToPkcs8(key.pkcs1), key.pkcs8)).toBe(true);
    expect(bytesEqual(parsePrivateKeyPem(key.pkcs1Pem), key.pkcs8)).toBe(true);
  });

  it("takes a PKCS#8 key as it is", () => {
    expect(bytesEqual(parsePrivateKeyPem(key.pkcs8Pem), key.pkcs8)).toBe(true);
  });

  it.each([
    ["CRLF line breaks", (pem: string) => pem.replace(/\n/g, "\r\n")],
    ["literal \\n escapes", (pem: string) => pem.replace(/\n/g, "\\n")],
    ["literal \\r\\n escapes", (pem: string) => pem.replace(/\n/g, "\\r\\n")],
    ["spaces instead of line breaks", (pem: string) => pem.replace(/\n/g, " ")],
    ["no line breaks at all (one line)", (pem: string) => pem.replace(/\n/g, "")],
    ["surrounding whitespace", (pem: string) => `\n\t  ${pem}  \n\n`],
    ["surrounding double quotes", (pem: string) => `"${pem.trim()}"`],
    ["a trailing newline trimmed off", (pem: string) => pem.trimEnd()],
  ])("PKCS#1 with %s", (_, mangle) => {
    expect(bytesEqual(parsePrivateKeyPem(mangle(key.pkcs1Pem)), key.pkcs8)).toBe(true);
  });

  it("PKCS#8 with spaces instead of line breaks", () => {
    expect(bytesEqual(parsePrivateKeyPem(key.pkcs8Pem.replace(/\n/g, " ")), key.pkcs8)).toBe(true);
  });

  it("normalizePem turns escapes and CRLF into LF", () => {
    expect(normalizePem('  "a\\nb\\r\\nc\r\nd"  ')).toBe("a\nb\nc\nd");
  });

  it.each([
    ["empty", ""],
    ["not a PEM", "hello"],
    ["a public key", toPem("PUBLIC KEY", new Uint8Array(300).fill(0x30))],
    ["an encrypted PKCS#8 key", toPem("ENCRYPTED PRIVATE KEY", new Uint8Array(300).fill(0x30))],
    ["mismatched markers", ""],
    ["an encrypted PKCS#1 key", ""],
    [
      "broken base64",
      `${marker("BEGIN", "RSA PRIVATE KEY")}\n@@@@\n${marker("END", "RSA PRIVATE KEY")}`,
    ],
    ["too short", toPem("RSA PRIVATE KEY", new Uint8Array([0x30, 0x03, 0x02, 0x01, 0x00]))],
    ["not a DER sequence", toPem("RSA PRIVATE KEY", new Uint8Array(300).fill(0x04))],
  ])("rejects %s", (name, value) => {
    let pem = value;
    if (name === "mismatched markers") {
      pem = key.pkcs1Pem.replace(marker("END", "RSA PRIVATE KEY"), marker("END", "PRIVATE KEY"));
    }
    if (name === "an encrypted PKCS#1 key") {
      pem = key.pkcs1Pem.replace(
        "KEY-----\n",
        "KEY-----\nProc-Type: 4,ENCRYPTED\nDEK-Info: AES-128-CBC,00112233445566778899AABBCCDDEEFF\n\n",
      );
    }
    expect(parsePrivateKeyPem(pem)).toBeUndefined();
  });

  it("derLength uses short and long forms", () => {
    expect(derLength(0)).toEqual([0]);
    expect(derLength(0x7f)).toEqual([0x7f]);
    expect(derLength(0x80)).toEqual([0x81, 0x80]);
    expect(derLength(0xff)).toEqual([0x81, 0xff]);
    expect(derLength(0x100)).toEqual([0x82, 0x01, 0x00]);
    expect(derLength(0x1234)).toEqual([0x82, 0x12, 0x34]);
    expect(derLength(0x10000)).toEqual([0x83, 0x01, 0x00, 0x00]);
  });

  it("imports the wrapped PKCS#1 key for RS256 signing", async () => {
    const imported = await importAppKey(config.pkcs8);
    expect(imported.algorithm).toMatchObject({ name: "RSASSA-PKCS1-v1_5" });
    expect(imported.extractable).toBe(false);
  });
});

// ---------- Configuration ----------

describe("parseAppConfig", () => {
  it("accepts all three secrets, a numeric App ID or a Client ID as the issuer", () => {
    expect(config).toMatchObject({ issuer: APP_ID, installationId: INSTALLATION_ID });
    expect(parseAppConfig({ ...secrets, GITHUB_APP_ID: "Iv23liTESTONLY0000" })).toMatchObject({
      issuer: "Iv23liTESTONLY0000",
    });
    expect(parseAppConfig({ ...secrets, GITHUB_APP_ID: "Iv1.0123456789abcdef" })).toMatchObject({
      issuer: "Iv1.0123456789abcdef",
    });
    expect(parseAppConfig({ ...secrets, GITHUB_APP_ID: ` ${APP_ID}\n` })).toMatchObject({
      issuer: APP_ID,
    });
  });

  it.each([
    ["no App ID", { GITHUB_APP_ID: undefined }],
    ["no installation id", { GITHUB_APP_INSTALLATION_ID: undefined }],
    ["no key", { GITHUB_APP_PRIVATE_KEY: undefined }],
    ["a blank App ID", { GITHUB_APP_ID: "  " }],
    ["an App ID with spaces inside", { GITHUB_APP_ID: "12 34" }],
    ["an App ID with odd characters", { GITHUB_APP_ID: "123/456" }],
    ["a non-numeric installation id", { GITHUB_APP_INSTALLATION_ID: "abc" }],
    ["an installation id of 0", { GITHUB_APP_INSTALLATION_ID: "0" }],
    ["a key that is not a PEM", { GITHUB_APP_PRIVATE_KEY: "not a key" }],
  ])("ignores the App with %s", (_, override) => {
    expect(parseAppConfig({ ...secrets, ...override })).toBeUndefined();
  });

  it("appCredential is undefined unless the App is fully and validly configured", () => {
    const store = new InstallationTokens();
    const ctx = mintContext(failingFetch());
    expect(appCredential({}, store, ctx)).toBeUndefined();
    expect(appCredential({ GITHUB_APP_ID: APP_ID }, store, ctx)).toBeUndefined();
    expect(appCredential(secrets, store, ctx)).toBeDefined();
  });
});

// ---------- JWT ----------

describe("signAppJwt", () => {
  it("signs an RS256 JWT with iat 60 s back, exp 9 min ahead and iss the App ID", async () => {
    const jwt = await signAppJwt(await importAppKey(config.pkcs8), APP_ID, NOW_MS + 999);
    const [header = "", payload = "", signature = ""] = jwt.split(".");
    expect(jwt.split(".")).toHaveLength(3);
    expect(jwt).not.toMatch(/[+/=]/);
    expect(decodeSegment(header)).toEqual({ alg: "RS256", typ: "JWT" });
    expect(decodeSegment(payload)).toEqual({
      iat: NOW_S - JWT_BACKDATE_SECONDS,
      exp: NOW_S + JWT_LIFETIME_SECONDS,
      iss: APP_ID,
    });
    expect(JWT_LIFETIME_SECONDS).toBeLessThanOrEqual(600);
    const verified = await crypto.subtle.verify(
      { name: "RSASSA-PKCS1-v1_5" },
      key.publicKey,
      base64urlBytes(signature),
      new TextEncoder().encode(`${header}.${payload}`),
    );
    expect(verified).toBe(true);
  });

  it("sends a Client ID as given", async () => {
    const jwt = await signAppJwt(await importAppKey(config.pkcs8), "Iv23liTESTONLY0000", NOW_MS);
    expect(decodeSegment(jwt.split(".")[1] ?? "")).toMatchObject({ iss: "Iv23liTESTONLY0000" });
  });
});

// ---------- Minting ----------

describe("mintInstallationToken", () => {
  async function mint(fetchImpl: typeof fetch, timeoutMs?: number) {
    return mintInstallationToken(
      config,
      await importAppKey(config.pkcs8),
      mintContext(fetchImpl),
      timeoutMs === undefined ? {} : { timeoutMs },
    );
  }

  it("POSTs to the installation's access_tokens URL with the JWT, no body, no redirects", async () => {
    const gh = stubGitHub({ [MINT_URL]: GH.appToken });
    const result = await mint(gh.fetch);
    expect(result).toEqual({
      ok: true,
      status: 201,
      token: APP_TOKEN,
      expiresAtMs: Date.parse("2026-12-26T05:00:00Z"),
    });
    expect(gh.calls).toHaveLength(1);
    const [call] = gh.calls;
    expect(call?.url).toBe("https://api.github.com/app/installations/12345678/access_tokens");
    expect(call?.init?.method).toBe("POST");
    expect(call?.init?.redirect).toBe("manual");
    expect(MINT_REQUEST_BODY).toBeUndefined();
    expect(call?.init?.body).toBeUndefined();
    const headers = new Headers(call?.init?.headers);
    expect(headers.get("accept")).toBe("application/vnd.github+json");
    expect(headers.get("x-github-api-version")).toBe(GITHUB_API_VERSION);
    expect(headers.get("user-agent")).toMatch(/^GitRanking\//);
    expect(headers.get("content-type")).toBeNull();
    const jwt = (headers.get("authorization") ?? "").replace(/^Bearer /, "");
    expect(decodeSegment(jwt.split(".")[1] ?? "")).toMatchObject({ iss: APP_ID });
  });

  it("accepts long opaque tokens (no prefix or length assumed)", async () => {
    const long = `TEST_ONLY_${"x".repeat(600)}`;
    const result = await mint(stubFetch(() => minted(long)).fetch);
    expect(result).toMatchObject({ ok: true, token: long });
  });

  it("caps a token's lifetime at one hour whatever expires_at says", async () => {
    const result = await mint(stubFetch(() => minted(APP_TOKEN, 24 * 60)).fetch);
    expect(result).toMatchObject({ ok: true, expiresAtMs: NOW_MS + 60 * 60_000 });
  });

  it.each([
    [401, "unauthorized"],
    [403, "forbidden"],
    [404, "not-found"],
    [422, "unprocessable"],
    [429, "forbidden"],
    [500, "server-error"],
    [503, "server-error"],
    [400, "unexpected"],
  ])("a %i is a failure (%s)", async (status, reason) => {
    const result = await mint(stubFetch(() => new Response('{"message":"no"}', { status })).fetch);
    expect(result).toEqual({ ok: false, reason, status });
  });

  it("the recorded-shape 401 is unauthorized", async () => {
    const result = await mint(stubGitHub({ [MINT_URL]: GH.appTokenUnauthorized }).fetch);
    expect(result).toEqual({ ok: false, reason: "unauthorized", status: 401 });
  });

  it.each([301, 302, 307, 308])(
    "a %i redirect is a failure and is not followed",
    async (status) => {
      const gh = stubFetch(
        () =>
          new Response(null, {
            status,
            headers: { location: "https://api.github.com/app/installations/1/access_tokens" },
          }),
      );
      const result = await mint(gh.fetch);
      expect(result).toEqual({ ok: false, reason: "redirect", status });
      expect(gh.calls).toHaveLength(1);
    },
  );

  it("times out", async () => {
    expect(await mint(hangingFetch(), 10)).toEqual({ ok: false, reason: "timeout" });
  });

  it("a network error is a failure", async () => {
    expect(await mint(failingFetch())).toEqual({ ok: false, reason: "network" });
  });

  it.each([
    ["not JSON", "<html>oops</html>"],
    ["a JSON array", "[]"],
    ["no token", JSON.stringify({ expires_at: "2026-12-26T05:00:00Z" })],
    ["an empty token", JSON.stringify({ token: "", expires_at: "2026-12-26T05:00:00Z" })],
    [
      "a token with a line break",
      JSON.stringify({ token: "abc\ndef", expires_at: "2026-12-26T05:00:00Z" }),
    ],
    ["no expires_at", JSON.stringify({ token: APP_TOKEN })],
    ["a bad expires_at", JSON.stringify({ token: APP_TOKEN, expires_at: "soon" })],
    [
      "an expires_at in the past",
      JSON.stringify({ token: APP_TOKEN, expires_at: "2026-01-01T00:00:00Z" }),
    ],
  ])("a 201 with %s is malformed", async (_, body) => {
    const result = await mint(stubFetch(() => new Response(body, { status: 201 })).fetch);
    expect(result).toEqual({ ok: false, reason: "malformed", status: 201 });
  });

  it("failures never carry the JWT, the key or a token", async () => {
    const result = await mint(stubGitHub({ [MINT_URL]: GH.appTokenUnauthorized }).fetch);
    expect(Object.keys(result).sort()).toEqual(["ok", "reason", "status"]);
  });
});

// ---------- The per-isolate token store ----------

/** A clock the test moves. */
function movableClock(startMs = NOW_MS): { now: () => Date; advance: (ms: number) => void } {
  let current = startMs;
  return {
    now: () => new Date(current),
    advance: (ms) => {
      current += ms;
    },
  };
}

describe("InstallationTokens", () => {
  it("mints once and reuses the token until 5 minutes before it expires", async () => {
    const store = new InstallationTokens();
    const clock = movableClock();
    let n = 0;
    const gh = stubFetch(() => {
      n += 1;
      return minted(`${APP_TOKEN}_${String(n)}`, 60, clock.now().getTime());
    });
    const ctx = { publicOrigin: env.PUBLIC_ORIGIN, fetch: gh.fetch, now: clock.now };
    expect(await store.token(config, ctx)).toBe(`${APP_TOKEN}_1`);
    clock.advance(60 * 60_000 - TOKEN_REFRESH_MARGIN_MS - 1000);
    expect(await store.token(config, ctx)).toBe(`${APP_TOKEN}_1`);
    expect(gh.calls).toHaveLength(1);
    clock.advance(2000);
    expect(await store.token(config, ctx)).toBe(`${APP_TOKEN}_2`);
    expect(gh.calls).toHaveLength(2);
    expect(store.mints).toBe(2);
  });

  it("concurrent requests share one mint", async () => {
    const store = new InstallationTokens();
    let release: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const gh = stubFetch(async () => {
      await gate;
      return minted();
    });
    const ctx = mintContext(gh.fetch);
    const pending = Promise.all([1, 2, 3, 4, 5].map(() => store.token(config, ctx)));
    await Promise.resolve();
    release?.();
    expect(await pending).toEqual([APP_TOKEN, APP_TOKEN, APP_TOKEN, APP_TOKEN, APP_TOKEN]);
    expect(gh.calls).toHaveLength(1);
  });

  it.each([
    ["a 401", () => replay(GH.appTokenUnauthorized)],
    ["a 403", () => new Response("{}", { status: 403 })],
    ["a 404", () => new Response("{}", { status: 404 })],
    ["a 422", () => new Response("{}", { status: 422 })],
    ["a 502", () => new Response("{}", { status: 502 })],
    ["a malformed body", () => new Response("nope", { status: 201 })],
    [
      "a redirect",
      () => new Response(null, { status: 302, headers: { location: "https://evil.example/" } }),
    ],
  ])("after %s, backs off for a minute, then tries again", async (_, answer) => {
    const store = new InstallationTokens();
    const clock = movableClock();
    let fail = true;
    const gh = stubFetch(() => (fail ? answer() : minted(APP_TOKEN, 60, clock.now().getTime())));
    const ctx = { publicOrigin: env.PUBLIC_ORIGIN, fetch: gh.fetch, now: clock.now };
    expect(await store.token(config, ctx)).toBeUndefined();
    clock.advance(MINT_BACKOFF_MS - 1000);
    expect(await store.token(config, ctx)).toBeUndefined();
    expect(gh.calls).toHaveLength(1);
    fail = false;
    clock.advance(2000);
    expect(await store.token(config, ctx)).toBe(APP_TOKEN);
    expect(gh.calls).toHaveLength(2);
    expect(gh.calls.every((c) => !c.url.startsWith("https://evil.example"))).toBe(true);
  });

  it("a timed-out mint backs off too", async () => {
    const store = new InstallationTokens();
    const ctx = mintContext(hangingFetch());
    // MINT_TIMEOUT_MS is 1.5 s; this waits for it once.
    expect(await store.token(config, ctx)).toBeUndefined();
    expect(await store.token(config, ctx)).toBeUndefined();
    expect(store.mints).toBe(1);
  });

  it("a key that is not an RSA key fails without throwing, and backs off", async () => {
    const ec = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, [
      "sign",
    ])) as CryptoKeyPair;
    const ecPkcs8 = new Uint8Array(
      (await crypto.subtle.exportKey("pkcs8", ec.privateKey)) as ArrayBuffer,
    );
    const ecConfig = parseAppConfig({
      ...secrets,
      GITHUB_APP_PRIVATE_KEY: toPem("PRIVATE KEY", ecPkcs8),
    });
    expect(ecConfig).toBeDefined();
    const store = new InstallationTokens();
    const gh = stubFetch(() => minted());
    if (ecConfig === undefined) return;
    expect(await store.token(ecConfig, mintContext(gh.fetch))).toBeUndefined();
    expect(await store.token(ecConfig, mintContext(gh.fetch))).toBeUndefined();
    expect(gh.calls).toEqual([]);
    expect(store.mints).toBe(1);
  });

  it("keeps using a still-valid token while a refresh fails", async () => {
    const store = new InstallationTokens();
    const clock = movableClock();
    let fail = false;
    const gh = stubFetch(() =>
      fail ? new Response("{}", { status: 503 }) : minted(APP_TOKEN, 60, clock.now().getTime()),
    );
    const ctx = { publicOrigin: env.PUBLIC_ORIGIN, fetch: gh.fetch, now: clock.now };
    expect(await store.token(config, ctx)).toBe(APP_TOKEN);
    fail = true;
    clock.advance(57 * 60_000); // inside the refresh margin, 3 minutes before expiry
    expect(await store.token(config, ctx)).toBe(APP_TOKEN);
    clock.advance(2.5 * 60_000); // 30 s before expiry: too close to use
    expect(await store.token(config, ctx)).toBeUndefined();
  });

  it("invalidate drops only the given token", async () => {
    const store = new InstallationTokens();
    let n = 0;
    const gh = stubFetch(() => {
      n += 1;
      return minted(`${APP_TOKEN}_${String(n)}`);
    });
    const ctx = mintContext(gh.fetch);
    expect(await store.token(config, ctx)).toBe(`${APP_TOKEN}_1`);
    store.invalidate("some-other-token");
    expect(await store.token(config, ctx)).toBe(`${APP_TOKEN}_1`);
    store.invalidate(`${APP_TOKEN}_1`);
    expect(await store.token(config, ctx)).toBe(`${APP_TOKEN}_2`);
  });

  it("changed secrets drop the stored token and the backoff", async () => {
    const store = new InstallationTokens();
    const fail = stubFetch(() => new Response("{}", { status: 401 }));
    expect(await store.token(config, mintContext(fail.fetch))).toBeUndefined();
    const other = parseAppConfig({ ...secrets, GITHUB_APP_ID: "Iv23liTESTONLY0000" });
    if (other === undefined) throw new Error("config did not parse");
    const ok = stubFetch(() => minted());
    expect(await store.token(other, mintContext(ok.fetch))).toBe(APP_TOKEN);
  });
});

// ---------- resolveRepo with the App ----------

/** An App credential over a fresh store, minting through `fetchImpl`. */
function app(fetchImpl: typeof fetch, store = new InstallationTokens(), now = NOW): AppCredential {
  const credential = appCredential(secrets, store, mintContext(fetchImpl, now));
  if (credential === undefined) throw new Error("App not configured");
  return credential;
}

function identityContext(
  fetchImpl: typeof fetch,
  options: { app?: AppCredential; token?: string; cache?: MemoryCache } = {},
): IdentityContext {
  return {
    token: options.token,
    app: options.app,
    publicOrigin: env.PUBLIC_ORIGIN,
    fetch: fetchImpl,
    cache: options.cache ?? new MemoryCache(),
    now: fixedClock(NOW),
  };
}

function withBudget(recording: Recording, remaining: number, limit = 5000): Recording {
  return {
    ...recording,
    response: {
      ...recording.response,
      headers: {
        ...recording.response.headers,
        "x-ratelimit-limit": String(limit),
        "x-ratelimit-remaining": String(remaining),
        "x-ratelimit-reset": String(NOW_S + 1800),
      },
    },
  };
}

async function storeBudget(cache: MemoryCache, kind: "app" | "pat", budget: RateBudget) {
  await cache.put(
    budgetCacheKey(kind),
    new Response(JSON.stringify(budget), { headers: { "cache-control": "max-age=1800" } }),
  );
}

describe("resolveRepo: which credential", () => {
  it("the App wins over GITHUB_TOKEN when both are set", async () => {
    const gh = stubGitHub({ [MINT_URL]: GH.appToken, [HELLO_URL]: GH.found });
    const result = await resolveRepo(
      hello,
      identityContext(gh.fetch, { app: app(gh.fetch), token: PAT }),
    );
    expect(result).toMatchObject({ status: "found" });
    expect(gh.calls.map((c) => c.url)).toEqual([MINT_URL, HELLO_URL]);
    expect(authorization(gh.calls[1])).toBe(`Bearer ${APP_TOKEN}`);
  });

  it("the App alone is enough (no GITHUB_TOKEN)", async () => {
    const gh = stubGitHub({ [MINT_URL]: GH.appToken, [HELLO_URL]: GH.found });
    const result = await resolveRepo(hello, identityContext(gh.fetch, { app: app(gh.fetch) }));
    expect(result).toMatchObject({ status: "found", repo: { owner: "octocat" } });
  });

  it("a failed mint falls back to GITHUB_TOKEN, and the backoff keeps using it", async () => {
    const gh = stubGitHub({ [MINT_URL]: GH.appTokenUnauthorized, [HELLO_URL]: GH.found });
    const credential = app(gh.fetch);
    const cache = new MemoryCache();
    const ctx = identityContext(gh.fetch, { app: credential, token: PAT, cache });
    expect(await resolveRepo(hello, ctx)).toMatchObject({ status: "found" });
    expect(authorization(gh.calls[1])).toBe(`Bearer ${PAT}`);
    // Another repository during the backoff: no mint, the PAT straight away.
    const other = { owner: "octocat", repo: "Spoon-Knife" };
    await resolveRepo(other, ctx);
    expect(gh.calls.map((c) => c.url)).toEqual([MINT_URL, HELLO_URL, repoApiUrl(other)]);
  });

  it("a failed mint without GITHUB_TOKEN is unknown, with no repository call", async () => {
    const gh = stubGitHub({ [MINT_URL]: GH.appTokenUnauthorized, [HELLO_URL]: GH.found });
    const cache = new MemoryCache();
    const result = await resolveRepo(
      hello,
      identityContext(gh.fetch, { app: app(gh.fetch), cache }),
    );
    expect(result).toEqual({ status: "failed", reason: "unauthorized" });
    expect(gh.calls.map((c) => c.url)).toEqual([MINT_URL]);
    expect(cache.puts).toEqual([]);
  });

  it("without the App or a token: unchecked, no I/O (Phase 1)", async () => {
    const gh = stubGitHub({});
    const cache = new MemoryCache();
    expect(await resolveRepo(hello, identityContext(gh.fetch, { cache }))).toEqual({
      status: "unchecked",
    });
    expect(gh.calls).toEqual([]);
    expect(cache.matches).toEqual([]);
  });

  it("a fresh identity cache entry needs no mint", async () => {
    const cache = new MemoryCache();
    const first = stubGitHub({ [MINT_URL]: GH.appToken, [HELLO_URL]: GH.found });
    await resolveRepo(hello, identityContext(first.fetch, { app: app(first.fetch), cache }));
    const second = stubGitHub({});
    const result = await resolveRepo(
      hello,
      identityContext(second.fetch, { app: app(second.fetch), cache }),
    );
    expect(result).toMatchObject({ status: "found" });
    expect(second.calls).toEqual([]);
  });
});

describe("resolveRepo: a 401 to an App token", () => {
  it("drops the token, re-mints once and retries", async () => {
    let mints = 0;
    let repoCalls = 0;
    const gh = stubGitHub({
      [MINT_URL]: () => {
        mints += 1;
        return minted(`${APP_TOKEN}_${String(mints)}`);
      },
      [HELLO_URL]: (init) => {
        repoCalls += 1;
        return new Headers(init?.headers).get("authorization") === `Bearer ${APP_TOKEN}_1`
          ? new Response('{"message":"Bad credentials"}', { status: 401 })
          : replay(GH.found);
      },
    });
    const result = await resolveRepo(hello, identityContext(gh.fetch, { app: app(gh.fetch) }));
    expect(result).toMatchObject({ status: "found" });
    expect(mints).toBe(2);
    expect(repoCalls).toBe(2);
    expect(authorization(gh.calls[3])).toBe(`Bearer ${APP_TOKEN}_2`);
  });

  it("re-mints at most once; a second 401 pauses the App only", async () => {
    let mints = 0;
    const gh = stubGitHub({
      [MINT_URL]: () => {
        mints += 1;
        return minted(`${APP_TOKEN}_${String(mints)}`);
      },
      [HELLO_URL]: () => new Response('{"message":"Bad credentials"}', { status: 401 }),
    });
    const cache = new MemoryCache();
    const result = await resolveRepo(
      hello,
      identityContext(gh.fetch, { app: app(gh.fetch), token: PAT, cache }),
    );
    expect(result).toEqual({ status: "failed", reason: "unauthorized" });
    expect(mints).toBe(2);
    expect(gh.calls).toHaveLength(4);
    expect(cache.cacheControl(budgetCacheKey("app"))).toBe(
      `max-age=${String(UNAUTHORIZED_PAUSE_SECONDS)}`,
    );
    expect(cache.entries.has(budgetCacheKey("pat"))).toBe(false);
  });

  it("a 401 to the PAT pauses the PAT only and never mints", async () => {
    const gh = stubGitHub({
      [HELLO_URL]: () => new Response('{"message":"Bad credentials"}', { status: 401 }),
    });
    const cache = new MemoryCache();
    await resolveRepo(hello, identityContext(gh.fetch, { token: PAT, cache }));
    expect(cache.entries.has(budgetCacheKey("pat"))).toBe(true);
    expect(cache.entries.has(budgetCacheKey("app"))).toBe(false);
  });
});

describe("resolveRepo: budgets per credential", () => {
  it("keys never mix", () => {
    expect(budgetCacheKey("app")).not.toBe(budgetCacheKey("pat"));
    expect(budgetCacheKey("app")).toContain("cred=app");
    expect(budgetCacheKey("pat")).toContain("cred=pat");
  });

  it("a low App budget is recorded under the App's key", async () => {
    const gh = stubGitHub({ [MINT_URL]: GH.appToken, [HELLO_URL]: withBudget(GH.found, 10) });
    const cache = new MemoryCache();
    await resolveRepo(hello, identityContext(gh.fetch, { app: app(gh.fetch), token: PAT, cache }));
    expect(cache.puts).toContain(budgetCacheKey("app"));
    expect(cache.puts).not.toContain(budgetCacheKey("pat"));
  });

  it("an exhausted App budget uses GITHUB_TOKEN, without minting", async () => {
    const cache = new MemoryCache();
    await storeBudget(cache, "app", { limit: 5000, remaining: 0, reset: NOW_S + 1800 });
    const gh = stubGitHub({ [MINT_URL]: GH.appToken, [HELLO_URL]: GH.found });
    const result = await resolveRepo(
      hello,
      identityContext(gh.fetch, { app: app(gh.fetch), token: PAT, cache }),
    );
    expect(result).toMatchObject({ status: "found" });
    expect(gh.calls.map((c) => c.url)).toEqual([HELLO_URL]);
    expect(authorization(gh.calls[0])).toBe(`Bearer ${PAT}`);
  });

  it("an exhausted PAT budget does not stop the App", async () => {
    const cache = new MemoryCache();
    await storeBudget(cache, "pat", { limit: 5000, remaining: 0, reset: NOW_S + 1800 });
    const gh = stubGitHub({ [MINT_URL]: GH.appToken, [HELLO_URL]: GH.found });
    const result = await resolveRepo(
      hello,
      identityContext(gh.fetch, { app: app(gh.fetch), token: PAT, cache }),
    );
    expect(result).toMatchObject({ status: "found" });
    expect(authorization(gh.calls[1])).toBe(`Bearer ${APP_TOKEN}`);
  });

  it("both exhausted: the budget answer, no calls", async () => {
    const cache = new MemoryCache();
    await storeBudget(cache, "app", { limit: 5000, remaining: 0, reset: NOW_S + 1800 });
    await storeBudget(cache, "pat", { limit: 5000, remaining: 0, reset: NOW_S + 1800 });
    const gh = stubGitHub({});
    const result = await resolveRepo(
      hello,
      identityContext(gh.fetch, { app: app(gh.fetch), token: PAT, cache }),
    );
    expect(result).toEqual({ status: "failed", reason: "budget" });
    expect(gh.calls).toEqual([]);
  });

  it("low budgets ask whenBudgetLow once", async () => {
    const cache = new MemoryCache();
    await storeBudget(cache, "app", { limit: 5000, remaining: 10, reset: NOW_S + 1800 });
    await storeBudget(cache, "pat", { limit: 5000, remaining: 10, reset: NOW_S + 1800 });
    let asked = 0;
    const gh = stubGitHub({});
    const result = await resolveRepo(
      hello,
      identityContext(gh.fetch, { app: app(gh.fetch), token: PAT, cache }),
      {
        whenBudgetLow: () => {
          asked += 1;
          return Promise.resolve(false);
        },
      },
    );
    expect(result).toEqual({ status: "failed", reason: "budget" });
    expect(asked).toBe(1);
    expect(gh.calls).toEqual([]);
  });
});
