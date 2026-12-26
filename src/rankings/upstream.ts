/**
 * Shared upstream plumbing for ranking sources (src/rankings/sources/): one request through
 * the injected `ctx.fetch` with Git Ranking's User-Agent, `redirect: "manual"` and a timeout,
 * bounded body reads, and visitor-safe failure messages (`SourceUnavailableError`). Rising
 * Repos predates this module and keeps its own copy of the same rules.
 */
import { userAgent } from "../user-agent";
import { SourceUnavailableError } from "./errors";
import type { RankingLookupContext } from "./types";

/** How long one upstream request may take (the page deadline, 2.5 s, cuts in first). */
export const UPSTREAM_TIMEOUT_MS = 3000;

export interface UpstreamRequest {
  /** The source's name, for messages: "<name> did not answer in time." */
  readonly name: string;
  readonly url: string;
  readonly method?: "GET" | "HEAD";
  readonly accept: string;
  readonly timeoutMs?: number;
}

/** An answered request; `signal` keeps running while the body is read. */
export interface UpstreamResponse {
  readonly response: Response;
  readonly signal: AbortSignal;
}

/** Ask the upstream once. Network failures and timeouts become `SourceUnavailableError`. */
export async function requestUpstream(
  ctx: RankingLookupContext,
  request: UpstreamRequest,
): Promise<UpstreamResponse> {
  const signal = AbortSignal.timeout(request.timeoutMs ?? UPSTREAM_TIMEOUT_MS);
  try {
    const response = await ctx.fetch(request.url, {
      method: request.method ?? "GET",
      headers: { "user-agent": userAgent(ctx.env.PUBLIC_ORIGIN), accept: request.accept },
      // Redirects are never followed: a 3xx is an unexpected answer (never off the host).
      redirect: "manual",
      signal,
    });
    return { response, signal };
  } catch {
    throw failedRequest(request.name, signal);
  }
}

function failedRequest(name: string, signal: AbortSignal): SourceUnavailableError {
  return signal.aborted
    ? new SourceUnavailableError(`${name} did not answer in time.`)
    : new SourceUnavailableError(`${name} could not be reached right now.`);
}

/** "<name> gave an answer Git Ranking could not read." */
export function unreadable(name: string): SourceUnavailableError {
  return new SourceUnavailableError(`${name} gave an answer Git Ranking could not read.`);
}

/** The visitor-facing failure for an HTTP status the source does not expect. */
export function unavailableForStatus(name: string, status: number): SourceUnavailableError {
  const code = `(HTTP ${String(status)})`;
  if (status === 403) return new SourceUnavailableError(`${name} refused the request ${code}.`);
  if (status === 429) {
    return new SourceUnavailableError(`${name} is limiting requests right now ${code}.`);
  }
  if (status >= 500) {
    return new SourceUnavailableError(`${name} is having trouble right now ${code}.`);
  }
  return new SourceUnavailableError(`${name} gave an unexpected answer ${code}.`);
}

/** Drop a body we do not read, so the connection is released. Never throws. */
export async function discardBody(response: Response): Promise<void> {
  try {
    await response.body?.cancel();
  } catch {
    // Nothing to release.
  }
}

/** The whole body as text, or `unreadable` when it is longer than `maxChars` or breaks off. */
export async function readText(
  name: string,
  { response, signal }: UpstreamResponse,
  maxChars: number,
): Promise<string> {
  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > maxChars * 4) {
    await discardBody(response);
    throw unreadable(name);
  }
  let text: string;
  try {
    text = await response.text();
  } catch {
    throw failedRequest(name, signal);
  }
  if (text.length > maxChars) throw unreadable(name);
  return text;
}

/**
 * The start of a body: read until `marker` has been seen (case-insensitive) or `maxBytes`
 * bytes have arrived, then cancel the rest. Returns the text read so far (decoded as UTF-8).
 */
export async function readHead(
  name: string,
  { response, signal }: UpstreamResponse,
  marker: string,
  maxBytes: number,
): Promise<string> {
  // Response bodies are byte streams (the generated types say ReadableStream<any>).
  const body = response.body as ReadableStream<Uint8Array> | null;
  if (body === null) return "";
  const reader = body.getReader();
  const decoder = new TextDecoder();
  const wanted = marker.toLowerCase();
  let text = "";
  let bytes = 0;
  try {
    while (bytes < maxBytes) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      text += decoder.decode(value, { stream: true });
      if (text.toLowerCase().includes(wanted)) break;
    }
  } catch {
    throw failedRequest(name, signal);
  } finally {
    try {
      await reader.cancel();
    } catch {
      // Already closed.
    }
  }
  return text;
}
