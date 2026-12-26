import type { RepoRef } from "../github";
import { SourceUnavailableError, unavailableMessage } from "./errors";
import { awesomeEcosystems } from "./sources/awesome";
import { evanLi } from "./sources/evanli";
import { risingRepos } from "./sources/risingrepos";
import { scorecard } from "./sources/scorecard";
import { starHistory } from "./sources/starhistory";
import type {
  RankingLookup,
  RankingLookupContext,
  RankingOutcome,
  RankingSource,
  RankingSourceInfo,
} from "./types";

/**
 * All ranking sources the site queries. Display order comes from the results-page rules
 * (src/results/rules.ts), not from this list.
 *
 * To add one (only once the user has chosen it), create `src/rankings/sources/<id>.ts`
 * exporting a `RankingSource`, add it here, and add tests under `test/`. Each source costs
 * up to three subrequests on an uncached page (cache match, fetch, cache put; EvanLi four),
 * inside the 50 a request the Free plan allows: test/external-sources-page.test.ts keeps count.
 *
 * LibHunt (src/rankings/sources/libhunt.ts) is integrated but not registered: since 2026-12-26
 * it answers HTTP 403 to every request from the Worker (LibHunt's own access control), so the
 * user took it off the live site. Its code, tests, fixtures and `npm run contract:libhunt`
 * stay so it can come back; re-registering it needs the user's OK.
 */
export const rankingSources: readonly RankingSource[] = [
  risingRepos,
  evanLi,
  starHistory,
  scorecard,
  awesomeEcosystems,
];

/** A source's public metadata: everything but `lookup`, safe to serialize. */
export function sourceInfo(source: RankingSource): RankingSourceInfo {
  return {
    id: source.id,
    name: source.name,
    homepage: source.homepage,
    measured: source.measured,
    license: source.license,
    ...(source.attribution === undefined ? {} : { attribution: source.attribution }),
    ...(source.cadence === undefined ? {} : { cadence: source.cadence }),
  };
}

/**
 * Longest a repo page waits for its sources, in ms (docs/plans/every-repo-page.md §3.1). The
 * Worker passes a deadline of this length to `lookupAll`.
 */
export const PAGE_DEADLINE_MS = 2500;

export interface LookupOptions {
  /**
   * Settles when the page can wait no longer (the page deadline, src/index.ts). A source that
   * has not answered by then becomes an "error" outcome, "<name> did not answer in time.", and
   * the page renders without it. Without a deadline, every source is awaited.
   */
  readonly deadline?: Promise<void>;
}

/** `source.lookup`, as a promise even if it throws synchronously, raced against `deadline`. */
function lookupBefore(
  source: RankingSource,
  repo: RepoRef,
  ctx: RankingLookupContext,
  deadline: Promise<void> | undefined,
): Promise<RankingLookup> {
  const lookup = new Promise<RankingLookup>((resolve) => {
    resolve(source.lookup(repo, ctx));
  });
  if (deadline === undefined) return lookup;
  const late = deadline.then((): never => {
    throw new SourceUnavailableError(`${source.name} did not answer in time.`);
  });
  return Promise.race([lookup, late]);
}

/**
 * Query every source for `repo` concurrently. A source that throws (or misses the deadline)
 * produces an "error" outcome instead of failing the whole lookup; its message is visitor-safe
 * (`unavailableMessage`).
 */
export async function lookupAll(
  repo: RepoRef,
  sources: readonly RankingSource[],
  ctx: RankingLookupContext,
  { deadline }: LookupOptions = {},
): Promise<RankingOutcome[]> {
  const settled = await Promise.allSettled(
    sources.map((source) => lookupBefore(source, repo, ctx, deadline)),
  );

  return settled.map((result, i): RankingOutcome => {
    // Promise.allSettled returns exactly one result per input, in order.
    const source = sourceInfo(sources[i] as RankingSource);
    if (result.status === "rejected") {
      return { source, status: "error", message: unavailableMessage(result.reason) };
    }
    const found = result.value;
    switch (found.status) {
      case "ranked":
        return { source, status: "ranked", entry: found.entry };
      case "unranked":
        return { source, status: "unranked", checkedAt: found.checkedAt };
      case "pending":
        return found.note === undefined
          ? { source, status: "pending" }
          : { source, status: "pending", note: found.note };
    }
  });
}
