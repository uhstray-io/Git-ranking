/**
 * A source failure whose message is safe to show visitors, e.g. "Rising Repos did not answer in
 * time." Sources throw this to choose the reason shown on the "Unavailable" card; any other
 * error is shown as `GENERIC_UNAVAILABLE`, so internal messages never reach the page.
 */
export class SourceUnavailableError extends Error {
  override readonly name = "SourceUnavailableError";
}

/** Shown for a source failure that is not a `SourceUnavailableError`. */
export const GENERIC_UNAVAILABLE = "This source could not be checked right now.";

/** The visitor-facing message for a failure thrown by a source. */
export function unavailableMessage(reason: unknown): string {
  return reason instanceof SourceUnavailableError ? reason.message : GENERIC_UNAVAILABLE;
}
