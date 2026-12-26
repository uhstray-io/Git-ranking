/**
 * Shared test doubles: an in-memory `ResponseCache`, stub `fetch` functions and the recorded
 * answers of Rising Repos (test/fixtures/risingrepos/) and the GitHub API
 * (test/fixtures/github/). Nothing here touches the network or the real edge cache.
 */
import ghAppToken from "./fixtures/github/app-token-201.json";
import ghAppTokenUnauthorized from "./fixtures/github/app-token-401.json";
import ghFound from "./fixtures/github/found.json";
import ghFoundOtherCasing from "./fixtures/github/found-other-casing.json";
import ghMalformed from "./fixtures/github/malformed-200.json";
import ghNotFound from "./fixtures/github/not-found.json";
import ghNotModified from "./fixtures/github/not-modified.json";
import ghRateLimited from "./fixtures/github/rate-limited-403.json";
import ghRenamed from "./fixtures/github/renamed-301.json";
import ghRenamedTarget from "./fixtures/github/renamed-target.json";
import ghSecondaryLimit from "./fixtures/github/secondary-limit-429.json";
import ghServerError from "./fixtures/github/server-error-503.json";
import notOnBoard from "./fixtures/risingrepos/not-on-board.json";
import oddCasing from "./fixtures/risingrepos/odd-casing.json";
import onBoardHistory from "./fixtures/risingrepos/on-board-history.json";
import onBoardSingle from "./fixtures/risingrepos/on-board-single.json";
import onBoardTop from "./fixtures/risingrepos/on-board-top.json";
import type { ResponseCache } from "../src/rankings/types";

/** One recorded upstream exchange (see the "note" in each file). */
export interface Recording {
  readonly note: string;
  readonly recordedAt: string;
  readonly request: { readonly url: string };
  readonly response: {
    readonly status: number;
    readonly headers: Readonly<Record<string, string>>;
    readonly body: string;
  };
}

export const RECORDINGS = {
  onBoardSingle,
  onBoardHistory,
  onBoardTop,
  oddCasing,
  notOnBoard,
} satisfies Record<string, Recording>;

/** Recorded (or, where the note says so, constructed) GitHub REST API answers. */
export const GITHUB_RECORDINGS = {
  found: ghFound,
  foundOtherCasing: ghFoundOtherCasing,
  renamed: ghRenamed,
  renamedTarget: ghRenamedTarget,
  notFound: ghNotFound,
  notModified: ghNotModified,
  rateLimited: ghRateLimited,
  secondaryLimit: ghSecondaryLimit,
  serverError: ghServerError,
  malformed: ghMalformed,
  appToken: ghAppToken,
  appTokenUnauthorized: ghAppTokenUnauthorized,
} satisfies Record<string, Recording>;

/**
 * A stub GitHub API: answers each lowercased request URL from `routes` (a recording, or a
 * function for custom answers) and anything else with a 599, and records every call.
 */
export function stubGitHub(
  routes: Readonly<Record<string, Recording | ((init: RequestInit | undefined) => Response)>>,
): { fetch: typeof fetch; calls: FetchCall[] } {
  const lowered = new Map(Object.entries(routes).map(([url, r]) => [url.toLowerCase(), r]));
  return stubFetch((url, init) => {
    const route = lowered.get(url.toLowerCase());
    if (route === undefined) return new Response("no stub for this URL", { status: 599 });
    return typeof route === "function" ? route(init) : replay(route);
  });
}

/** A recording's body with some fields replaced (e.g. `{ private: true }`). */
export function withFields(recording: Recording, fields: Record<string, unknown>): Recording {
  const body = JSON.parse(recording.response.body) as Record<string, unknown>;
  return {
    ...recording,
    response: { ...recording.response, body: JSON.stringify({ ...body, ...fields }) },
  };
}

/** A fresh Response for a recording (bodies can only be read once). */
export function replay(recording: Recording, extraHeaders: Record<string, string> = {}): Response {
  // 204, 205 and 304 answers have no body at all (not an empty one).
  const nullBody = [204, 205, 304].includes(recording.response.status);
  return new Response(nullBody ? null : recording.response.body, {
    status: recording.response.status,
    headers: { ...recording.response.headers, ...extraHeaders },
  });
}

export interface FetchCall {
  readonly url: string;
  readonly init: RequestInit | undefined;
}

/** A stub fetch that records its calls and answers with `respond`. */
export function stubFetch(
  respond: (url: string, init: RequestInit | undefined) => Response | Promise<Response>,
): { fetch: typeof fetch; calls: FetchCall[] } {
  const calls: FetchCall[] = [];
  const stub = (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = input instanceof Request ? input.url : input.toString();
    calls.push({ url, init });
    return Promise.resolve(respond(url, init));
  };
  return { fetch: stub, calls };
}

/** A fetch that never answers until its signal aborts (a hung upstream). */
export function hangingFetch(): typeof fetch {
  const stub = (_input: RequestInfo | URL, init?: RequestInit): Promise<Response> =>
    new Promise((_resolve, reject) => {
      const signal = init?.signal;
      if (signal === undefined || signal === null) return;
      signal.addEventListener("abort", () => {
        reject(signal.reason instanceof Error ? signal.reason : new Error("aborted"));
      });
    });
  return stub;
}

/** A fetch that fails like a DNS or connection error. */
export function failingFetch(): typeof fetch {
  const stub = (): Promise<Response> => Promise.reject(new TypeError("Network connection lost."));
  return stub;
}

/** A fetch that must never be called. */
export function noFetch(): typeof fetch {
  const stub = (): Promise<Response> =>
    Promise.reject(new Error("network disabled in tests: unexpected fetch"));
  return stub;
}

/** In-memory `ResponseCache`. Keeps bodies as text so entries can be read many times. */
export class MemoryCache implements ResponseCache {
  readonly entries = new Map<string, { body: string; init: ResponseInit }>();
  readonly puts: string[] = [];
  readonly matches: string[] = [];

  match(key: string): Promise<Response | undefined> {
    this.matches.push(key);
    const entry = this.entries.get(key);
    return Promise.resolve(entry === undefined ? undefined : new Response(entry.body, entry.init));
  }

  async put(key: string, response: Response): Promise<void> {
    this.puts.push(key);
    const headers: Record<string, string> = {};
    response.headers.forEach((value, name) => {
      headers[name] = value;
    });
    this.entries.set(key, {
      body: await response.text(),
      init: { status: response.status, headers },
    });
  }

  /** The stored Cache-Control of `key`, if any. */
  cacheControl(key: string): string | undefined {
    const headers = this.entries.get(key)?.init.headers as Record<string, string> | undefined;
    return headers?.["cache-control"];
  }
}

/** A cache whose every call fails. */
export const brokenCache: ResponseCache = {
  match: () => Promise.reject(new Error("cache down")),
  put: () => Promise.reject(new Error("cache down")),
};

/** A fixed clock. */
export function fixedClock(iso: string): () => Date {
  return () => new Date(iso);
}

/**
 * The visible text of an HTML page: tags dropped, whitespace collapsed, the few entities the
 * renderer uses decoded. Copy checks use this, so markup inside a sentence (an `<em>`, a
 * `<time>`) cannot make a `not.toContain` pass vacuously.
 */
export function pageText(html: string): string {
  return html
    .replace(/<[^>]*>/g, "")
    .replace(/&amp;/g, "&")
    .replace(/&middot;/g, "·")
    .replace(/&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/\s+/g, " ");
}

// ---------- GitHub App test keys (generated per run; no key file is ever committed) ----------

/** A freshly generated RSA key in the formats the App secret may arrive in. */
export interface TestAppKey {
  /** PKCS#8 PEM (`BEGIN PRIVATE KEY`). */
  readonly pkcs8Pem: string;
  /** PKCS#1 PEM (`BEGIN RSA PRIVATE KEY`), the format GitHub's downloaded .pem uses. */
  readonly pkcs1Pem: string;
  readonly pkcs8: Uint8Array;
  readonly pkcs1: Uint8Array;
  /** For verifying JWT signatures. */
  readonly publicKey: CryptoKey;
}

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

/** PEM text: the base64 body in 64-character lines between the markers. */
export function toPem(label: string, der: Uint8Array): string {
  const lines = toBase64(der).match(/.{1,64}/g) ?? [];
  return [`-----BEGIN ${label}-----`, ...lines, `-----END ${label}-----`, ""].join("\n");
}

/** Read one DER TLV at `offset`: its tag, where its content starts and its length. */
function derItem(
  bytes: Uint8Array,
  offset: number,
): { tag: number; start: number; length: number } {
  const tag = bytes[offset] ?? -1;
  let length = bytes[offset + 1] ?? 0;
  let start = offset + 2;
  if (length & 0x80) {
    const count = length & 0x7f;
    length = 0;
    for (let i = 0; i < count; i += 1) length = length * 256 + (bytes[start + i] ?? 0);
    start += count;
  }
  return { tag, start, length };
}

/**
 * The PKCS#1 RSAPrivateKey inside a PKCS#8 PrivateKeyInfo, read independently of the code
 * under test: SEQUENCE { INTEGER version, SEQUENCE algorithm, OCTET STRING privateKey }.
 */
export function pkcs1FromPkcs8(pkcs8: Uint8Array): Uint8Array {
  const outer = derItem(pkcs8, 0);
  const version = derItem(pkcs8, outer.start);
  const algorithm = derItem(pkcs8, version.start + version.length);
  const key = derItem(pkcs8, algorithm.start + algorithm.length);
  if (outer.tag !== 0x30 || version.tag !== 0x02 || algorithm.tag !== 0x30 || key.tag !== 0x04) {
    throw new Error("not a PKCS#8 PrivateKeyInfo");
  }
  return pkcs8.slice(key.start, key.start + key.length);
}

/** Generate an RSA 2048 signing key (RS256) and its PEM forms. */
export async function generateTestAppKey(): Promise<TestAppKey> {
  const pair = (await crypto.subtle.generateKey(
    {
      name: "RSASSA-PKCS1-v1_5",
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: "SHA-256",
    },
    true,
    ["sign", "verify"],
  )) as CryptoKeyPair;
  const pkcs8 = new Uint8Array(
    (await crypto.subtle.exportKey("pkcs8", pair.privateKey)) as ArrayBuffer,
  );
  const pkcs1 = pkcs1FromPkcs8(pkcs8);
  return {
    pkcs8Pem: toPem("PRIVATE KEY", pkcs8),
    pkcs1Pem: toPem("RSA PRIVATE KEY", pkcs1),
    pkcs8,
    pkcs1,
    publicKey: pair.publicKey,
  };
}
