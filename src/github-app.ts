/**
 * GitHub App installation tokens: the Worker authenticates to the REST API as an installation
 * of the site's own GitHub App, so repo pages draw on the App's allowance rather than the
 * owner's personal one (`GITHUB_TOKEN`, src/github-api.ts).
 *
 *   1. A JWT, RS256 (RSASSA-PKCS1-v1_5 with SHA-256, Web Crypto), `iat` 60 s in the past,
 *      `exp` 9 minutes ahead (GitHub's maximum is 10), `iss` the App ID or Client ID.
 *   2. POST https://api.github.com/app/installations/{id}/access_tokens with that JWT:
 *      201 with `token` and `expires_at` (an hour later). No redirect is ever followed.
 *   3. The installation token is sent as `Authorization: Bearer` to api.github.com only.
 *
 * Secrets (all optional, src/env.ts): GITHUB_APP_ID, GITHUB_APP_INSTALLATION_ID and
 * GITHUB_APP_PRIVATE_KEY (PEM, PKCS#8 or PKCS#1). The App is used only when all three are set
 * and well-formed; anything else is ignored and the site falls back to GITHUB_TOKEN, or to no
 * GitHub call at all. Nothing here throws into the page.
 *
 * Storage: the installation token lives only in this module's memory (one per isolate), reused
 * until TOKEN_REFRESH_MARGIN_MS before it expires. It never goes into the Cache API, a
 * response, a log or an error message; neither do the JWT or the key. Concurrent requests in
 * one isolate share one mint. After a failed mint the isolate waits MINT_BACKOFF_MS before
 * minting again, so a bad key cannot cause a mint storm. Pacing: GitHub may apply a secondary
 * limit to token requests (reportedly about 2,000 an hour per App; unverified). One mint per
 * isolate per ~55 minutes, and at most one a minute per isolate while minting fails, keeps
 * the site far below that unless it runs in hundreds of isolates at once.
 *
 * Sources (read 2026-12-26):
 * https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/generating-a-json-web-token-jwt-for-a-github-app
 * (claims; "Use of the client ID is recommended" for `iss`; RS256; `exp` "no more than 10
 * minutes into the future"; `iat` "60 seconds in the past"),
 * https://docs.github.com/en/rest/apps/apps#create-an-installation-access-token-for-an-app
 * (POST, JWT required, statuses 201/401/403/404/422, `token` and `expires_at`, the optional
 * `permissions` body, "Installation tokens expire one hour from the time you create them"),
 * https://docs.github.com/en/apps/using-github-apps/installing-your-own-github-app ("The app
 * will always have at least read-only access to all public repositories on GitHub").
 * Installation tokens are opaque (about 520 characters since GitHub's 2026-10-02 change), so
 * only "non-empty and safe in a header" is checked, never a prefix or length.
 */
import {
  GITHUB_API_ORIGIN,
  GITHUB_API_VERSION,
  IDENTITY_TIMEOUT_MS,
  type AppCredential,
} from "./github-api";
import { userAgent } from "./user-agent";

/** Longest a mint may take (same budget as the identity lookup). */
export const MINT_TIMEOUT_MS = IDENTITY_TIMEOUT_MS;

/** A token is replaced this long before its `expires_at`. */
export const TOKEN_REFRESH_MARGIN_MS = 5 * 60 * 1000;

/** No new mint for this long after a failed one (per isolate). */
export const MINT_BACKOFF_MS = 60 * 1000;

/** JWT `iat` is set this far in the past (clock drift, as GitHub recommends). */
export const JWT_BACKDATE_SECONDS = 60;

/** JWT lifetime after now. GitHub allows at most 10 minutes. */
export const JWT_LIFETIME_SECONDS = 9 * 60;

/** Longest an installation token is trusted, whatever `expires_at` says (GitHub: one hour). */
export const MAX_TOKEN_LIFETIME_MS = 60 * 60 * 1000;

/**
 * Body of the mint request; `undefined` sends none. Off on purpose: the site's App is
 * installed with no repository permissions and no selected repositories (it reads public
 * repositories only, which every App can), so asking to narrow the token to
 * `{"permissions":{"metadata":"read"}}` would ask for a permission the installation was never
 * granted and would likely be refused (422). A token minted without a body has exactly the
 * installation's permissions, which are none beyond public read access.
 */
export const MINT_REQUEST_BODY: string | undefined = undefined;

/** Largest mint answer read (a token answer is well under 1 KB without repositories). */
const MAX_MINT_BODY_CHARS = 64 * 1024;

/** The three App secrets as they arrive in the environment. */
export interface AppSecrets {
  readonly GITHUB_APP_ID?: string | undefined;
  readonly GITHUB_APP_INSTALLATION_ID?: string | undefined;
  readonly GITHUB_APP_PRIVATE_KEY?: string | undefined;
}

/** Validated App configuration. Holds key material: never log, cache or render it. */
export interface AppConfig {
  /** JWT `iss`: the numeric App ID or the Client ID, as a string. */
  readonly issuer: string;
  /** Numeric installation id, as a string. */
  readonly installationId: string;
  /** The private key as PKCS#8 DER (PKCS#1 keys are wrapped). */
  readonly pkcs8: Uint8Array<ArrayBuffer>;
  /** Identifies this configuration in memory (compares secrets; never shown). */
  readonly fingerprint: string;
}

// ---------- Configuration and key parsing (pure) ----------

const NUMERIC_ID = /^[1-9]\d{0,19}$/;
/**
 * The JWT `iss`: a numeric App ID or a Client ID (e.g. `Iv23li...`), sent as given. GitHub
 * recommends the Client ID; either works. Checked loosely, since GitHub does not document the
 * Client ID's shape: one token of letters, digits, `.`, `_` and `-`.
 */
const ISSUER = /^[A-Za-z0-9._-]{1,128}$/;

/** Trim whitespace and one pair of surrounding quotes. */
function cleanValue(raw: string | undefined): string | undefined {
  if (raw === undefined) return undefined;
  let value = raw.trim();
  if (value.length >= 2 && /^(["']).*\1$/s.test(value)) value = value.slice(1, -1).trim();
  return value === "" ? undefined : value;
}

/**
 * A PEM as pasted into a secret: literal `\n` (and `\r`) escapes become line breaks, CRLF
 * becomes LF, surrounding whitespace and quotes go.
 */
export function normalizePem(raw: string): string {
  const unquoted = cleanValue(raw) ?? "";
  return unquoted.replace(/\\r/g, "").replace(/\\n/g, "\n").replace(/\r\n?/g, "\n").trim();
}

/**
 * The BEGIN and END markers anywhere in the value, with any whitespace (or none) between and
 * inside them: a secret pasted into a form may have its line breaks turned into spaces or
 * dropped. Group 1 and 3: "RSA" for PKCS#1; group 2: what lies between.
 */
const PEM_PATTERN =
  /-----\s*BEGIN\s+(RSA\s+)?PRIVATE\s+KEY\s*-----([\s\S]*?)-----\s*END\s+(RSA\s+)?PRIVATE\s+KEY\s*-----/;

function base64ToBytes(base64: string): Uint8Array<ArrayBuffer> | undefined {
  if (base64.length === 0 || base64.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(base64)) {
    return undefined;
  }
  let binary: string;
  try {
    binary = atob(base64);
  } catch {
    return undefined;
  }
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/** DER length octets. */
export function derLength(length: number): number[] {
  if (length < 0x80) return [length];
  const bytes: number[] = [];
  for (let n = length; n > 0; n = Math.floor(n / 256)) bytes.unshift(n % 256);
  return [0x80 | bytes.length, ...bytes];
}

/** `version 0` and the AlgorithmIdentifier of rsaEncryption (1.2.840.113549.1.1.1, NULL). */
const PKCS8_RSA_PREFIX = [
  0x02, 0x01, 0x00, 0x30, 0x0d, 0x06, 0x09, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x01,
  0x05, 0x00,
];

/**
 * Wrap a PKCS#1 RSAPrivateKey (DER) in a PKCS#8 PrivateKeyInfo, the only private-key format
 * Web Crypto imports: SEQUENCE { INTEGER 0, AlgorithmIdentifier, OCTET STRING { pkcs1 } }.
 */
export function pkcs1ToPkcs8(pkcs1: Uint8Array): Uint8Array<ArrayBuffer> {
  const octetHeader = [0x04, ...derLength(pkcs1.length)];
  const contentLength = PKCS8_RSA_PREFIX.length + octetHeader.length + pkcs1.length;
  const header = [0x30, ...derLength(contentLength), ...PKCS8_RSA_PREFIX, ...octetHeader];
  const out = new Uint8Array(header.length + pkcs1.length);
  out.set(header, 0);
  out.set(pkcs1, header.length);
  return out;
}

/**
 * The private key as PKCS#8 DER, from a PKCS#1 (`BEGIN RSA PRIVATE KEY`, the format of the
 * .pem GitHub downloads) or PKCS#8 (`BEGIN PRIVATE KEY`) PEM, wrapping PKCS#1 in a PKCS#8
 * envelope (workerd's `importKey` has no "pkcs1" format, and passing PKCS#1 bytes as "pkcs8"
 * is undocumented, so it is not relied on). Line breaks may be real, CRLF, literal `\n`,
 * spaces or missing; everything between the markers that is not base64 is dropped.
 * `undefined` for anything else: encrypted keys (`Proc-Type`/`ENCRYPTED`), mismatched or other
 * markers, broken base64, or bytes that are not a DER SEQUENCE.
 */
export function parsePrivateKeyPem(raw: string): Uint8Array<ArrayBuffer> | undefined {
  const match = PEM_PATTERN.exec(normalizePem(raw));
  if (match === null) return undefined;
  const pkcs1 = match[1] !== undefined;
  if (pkcs1 !== (match[3] !== undefined)) return undefined;
  const between = match[2] ?? "";
  if (/ENCRYPTED|Proc-Type|DEK-Info/i.test(between)) return undefined;
  const der = base64ToBytes(between.replace(/[^A-Za-z0-9+/=]/g, ""));
  if (der === undefined || der.length < 64 || der[0] !== 0x30) return undefined;
  return pkcs1 ? pkcs1ToPkcs8(der) : der;
}

/**
 * The App configuration when all three secrets are present and well-formed, else `undefined`
 * (then the App is ignored). Whether the key really is an RSA key is known only on import.
 */
export function parseAppConfig(secrets: AppSecrets): AppConfig | undefined {
  const issuer = cleanValue(secrets.GITHUB_APP_ID);
  const installationId = cleanValue(secrets.GITHUB_APP_INSTALLATION_ID);
  const rawKey = secrets.GITHUB_APP_PRIVATE_KEY;
  if (issuer === undefined || installationId === undefined || rawKey === undefined) {
    return undefined;
  }
  if (!ISSUER.test(issuer)) return undefined;
  if (!NUMERIC_ID.test(installationId)) return undefined;
  const pkcs8 = parsePrivateKeyPem(rawKey);
  if (pkcs8 === undefined) return undefined;
  return {
    issuer,
    installationId,
    pkcs8,
    fingerprint: `${issuer}\n${installationId}\n${normalizePem(rawKey)}`,
  };
}

// ---------- JWT ----------

const RSA_ALGORITHM = { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" } as const;

/** Import the App key for signing (non-extractable). Rejects when it is not a usable RSA key. */
export function importAppKey(pkcs8: Uint8Array<ArrayBuffer>): Promise<CryptoKey> {
  return crypto.subtle.importKey("pkcs8", pkcs8, RSA_ALGORITHM, false, ["sign"]);
}

function base64url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function base64urlJson(value: unknown): string {
  return base64url(new TextEncoder().encode(JSON.stringify(value)));
}

/** The App JWT for `nowMs`: `iat` = now - 60 s, `exp` = now + 9 min, `iss` = the issuer. */
export async function signAppJwt(key: CryptoKey, issuer: string, nowMs: number): Promise<string> {
  const now = Math.floor(nowMs / 1000);
  const signingInput = `${base64urlJson({ alg: "RS256", typ: "JWT" })}.${base64urlJson({
    iat: now - JWT_BACKDATE_SECONDS,
    exp: now + JWT_LIFETIME_SECONDS,
    iss: issuer,
  })}`;
  const signature = await crypto.subtle.sign(
    RSA_ALGORITHM,
    key,
    new TextEncoder().encode(signingInput),
  );
  return `${signingInput}.${base64url(new Uint8Array(signature))}`;
}

// ---------- Minting ----------

/** Why a mint failed. Safe to show in a test report (no secret material). */
export type MintFailure =
  | "key"
  | "timeout"
  | "network"
  | "redirect"
  | "unauthorized"
  | "forbidden"
  | "not-found"
  | "unprocessable"
  | "server-error"
  | "unexpected"
  | "malformed";

export type MintResult =
  | {
      readonly ok: true;
      readonly status: number;
      readonly token: string;
      readonly expiresAtMs: number;
    }
  | { readonly ok: false; readonly reason: MintFailure; readonly status?: number };

export interface MintContext {
  readonly publicOrigin: string;
  readonly fetch: typeof fetch;
  readonly now: () => Date;
}

/** The mint endpoint of an installation. */
export function accessTokensUrl(installationId: string): string {
  return `${GITHUB_API_ORIGIN}/app/installations/${encodeURIComponent(installationId)}/access_tokens`;
}

/**
 * A token worth sending: non-empty, and only visible ASCII so it is safe in an
 * `Authorization` header (a control character there would make `Headers` throw). Tokens are
 * opaque: no prefix or length is assumed.
 */
function isTokenString(value: unknown): value is string {
  return typeof value === "string" && /^[\x21-\x7e]+$/.test(value);
}

function statusFailure(status: number): MintFailure {
  if (status >= 300 && status < 400) return "redirect";
  if (status === 401) return "unauthorized";
  if (status === 403 || status === 429) return "forbidden";
  if (status === 404) return "not-found";
  if (status === 422) return "unprocessable";
  if (status >= 500) return "server-error";
  return "unexpected";
}

async function discard(response: Response): Promise<void> {
  try {
    await response.body?.cancel();
  } catch {
    // Nothing to clean up.
  }
}

/**
 * Mint an installation token: one POST, no redirect followed, under one timeout. Never throws,
 * and never puts the JWT or the token in a failure. Exported for the live contract check.
 */
export async function mintInstallationToken(
  config: AppConfig,
  key: CryptoKey,
  ctx: MintContext,
  { timeoutMs = MINT_TIMEOUT_MS }: { readonly timeoutMs?: number } = {},
): Promise<MintResult> {
  let jwt: string;
  try {
    jwt = await signAppJwt(key, config.issuer, ctx.now().getTime());
  } catch {
    return { ok: false, reason: "key" };
  }
  const headers = new Headers({
    accept: "application/vnd.github+json",
    authorization: `Bearer ${jwt}`,
    "x-github-api-version": GITHUB_API_VERSION,
    "user-agent": userAgent(ctx.publicOrigin),
  });
  if (MINT_REQUEST_BODY !== undefined) headers.set("content-type", "application/json");
  const signal = AbortSignal.timeout(timeoutMs);
  let response: Response;
  try {
    response = await ctx.fetch(accessTokensUrl(config.installationId), {
      method: "POST",
      headers,
      ...(MINT_REQUEST_BODY === undefined ? {} : { body: MINT_REQUEST_BODY }),
      redirect: "manual",
      signal,
    });
  } catch {
    return { ok: false, reason: signal.aborted ? "timeout" : "network" };
  }
  const status = response.status;
  if (status !== 201) {
    await discard(response);
    return { ok: false, reason: statusFailure(status), status };
  }
  let text: string;
  try {
    text = await response.text();
  } catch {
    return { ok: false, reason: signal.aborted ? "timeout" : "network", status };
  }
  if (text.length > MAX_MINT_BODY_CHARS) return { ok: false, reason: "malformed", status };
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return { ok: false, reason: "malformed", status };
  }
  if (typeof json !== "object" || json === null) return { ok: false, reason: "malformed", status };
  const { token, expires_at: expiresAt } = json as Record<string, unknown>;
  const expiresAtMs = typeof expiresAt === "string" ? Date.parse(expiresAt) : Number.NaN;
  const nowMs = ctx.now().getTime();
  if (!isTokenString(token) || Number.isNaN(expiresAtMs) || expiresAtMs <= nowMs) {
    return { ok: false, reason: "malformed", status };
  }
  return {
    ok: true,
    status,
    token,
    expiresAtMs: Math.min(expiresAtMs, nowMs + MAX_TOKEN_LIFETIME_MS),
  };
}

// ---------- The per-isolate token store ----------

/** Resolves with `promise`, or with `undefined` after `ms` (bounded wait on a shared mint). */
function within<T>(promise: Promise<T>, ms: number): Promise<T | undefined> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      resolve(undefined);
    }, ms);
    void promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      () => {
        clearTimeout(timer);
        resolve(undefined);
      },
    );
  });
}

/**
 * Installation tokens for one isolate, in memory only. One configuration at a time: when the
 * secrets change (a new deploy keeps the isolate's memory only if they did not), everything is
 * dropped.
 */
export class InstallationTokens {
  #fingerprint: string | undefined;
  #key: Promise<CryptoKey> | undefined;
  #token: { readonly value: string; readonly expiresAtMs: number } | undefined;
  #inflight:
    { readonly promise: Promise<string | undefined>; readonly startedMs: number } | undefined;
  #backoffUntilMs = 0;
  /** Mints started (tests read it). */
  mints = 0;

  #select(config: AppConfig): void {
    if (this.#fingerprint === config.fingerprint) return;
    this.#fingerprint = config.fingerprint;
    this.#key = undefined;
    this.#token = undefined;
    this.#inflight = undefined;
    this.#backoffUntilMs = 0;
  }

  /**
   * An installation token for `config`: the stored one while it is more than
   * TOKEN_REFRESH_MARGIN_MS from expiry, else a fresh one (one mint shared by concurrent
   * callers). `undefined` when no token can be had now (mint failed, or backing off); a stored
   * token that has not yet expired is still used then. Never throws.
   */
  async token(config: AppConfig, ctx: MintContext): Promise<string | undefined> {
    this.#select(config);
    const nowMs = ctx.now().getTime();
    const stored = this.#token;
    if (stored !== undefined && nowMs < stored.expiresAtMs - TOKEN_REFRESH_MARGIN_MS) {
      return stored.value;
    }
    const stillValid =
      stored !== undefined && nowMs < stored.expiresAtMs - 60_000 ? stored.value : undefined;

    // A mint that never settled (its request was cancelled) must not block the isolate.
    if (this.#inflight !== undefined && nowMs - this.#inflight.startedMs > 2 * MINT_TIMEOUT_MS) {
      this.#inflight = undefined;
    }
    if (this.#inflight === undefined) {
      if (nowMs < this.#backoffUntilMs) return stillValid;
      const promise = this.#mint(config, ctx);
      const inflight = { promise, startedMs: nowMs };
      this.#inflight = inflight;
      void promise.finally(() => {
        if (this.#inflight === inflight) this.#inflight = undefined;
      });
    }
    const fresh = await within(this.#inflight.promise, MINT_TIMEOUT_MS + 500);
    return fresh ?? stillValid;
  }

  /** Forget `token` (GitHub answered 401 to it), so the next `token()` mints a new one. */
  invalidate(token: string): void {
    if (this.#token?.value === token) this.#token = undefined;
  }

  async #mint(config: AppConfig, ctx: MintContext): Promise<string | undefined> {
    this.mints += 1;
    const fingerprint = config.fingerprint;
    let result: MintResult;
    try {
      this.#key ??= importAppKey(config.pkcs8);
      const key = await this.#key;
      result = await mintInstallationToken(config, key, ctx);
    } catch {
      // The key did not import (not an RSA key). Import again only after the backoff.
      this.#key = undefined;
      result = { ok: false, reason: "key" };
    }
    if (this.#fingerprint !== fingerprint) return undefined;
    if (!result.ok) {
      this.#backoffUntilMs = ctx.now().getTime() + MINT_BACKOFF_MS;
      return undefined;
    }
    this.#token = { value: result.token, expiresAtMs: result.expiresAtMs };
    return result.token;
  }
}

/** The isolate's token store, used by the Worker (tests pass their own). */
export const installationTokens = new InstallationTokens();

/**
 * The App credential for one request, or `undefined` when the App is not (fully, validly)
 * configured: then `resolveRepo` falls back to GITHUB_TOKEN.
 */
export function appCredential(
  secrets: AppSecrets,
  store: InstallationTokens,
  ctx: MintContext,
): AppCredential | undefined {
  const config = parseAppConfig(secrets);
  if (config === undefined) return undefined;
  return {
    token: () => store.token(config, ctx),
    invalidate: (token) => {
      store.invalidate(token);
    },
  };
}
