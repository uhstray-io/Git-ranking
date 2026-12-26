/**
 * LibHunt (https://www.libhunt.com): open-source projects with alternatives, mentions and
 * reviews. Presence only: whether LibHunt tracks the repo. Tracked is not ranked.
 *
 *   HEAD https://www.libhunt.com/r/<owner>/<name>
 *     200  LibHunt has a page for the repo: tracked
 *     404  LibHunt does not track it
 *
 * Facts checked on 2026-12-26: HEAD answers exactly like GET (200 for facebook/react, 404 for
 * an unknown repo), so no page body is ever downloaded; lookups ignore case
 * ("Microsoft/TypeScript" is 200) and older names still answer (facebook/react and react/react
 * are both 200); it sends `Cache-Control: max-age=0, private` (a page), so presence is kept for
 * PRESENCE_TTL_SECONDS instead. Its terms (https://www.libhunt.com/terms) put the content and
 * data under CC BY-SA 4.0, so every card and note carries the attribution.
 *
 * Recorded answers live in test/fixtures/libhunt/; tests stub the network.
 */
import type { RepoRef } from "../../github";
import { PRESENCE_TTL_SECONDS, readCached, writeCached, type CachedAnswer } from "../cache";
import type { RankingLookup, RankingSource, RankingSourceInfo } from "../types";
import { discardBody, requestUpstream, unavailableForStatus } from "../upstream";

export const LIBHUNT_ORIGIN = "https://www.libhunt.com";

export const LIBHUNT_INFO: RankingSourceInfo = {
  id: "libhunt",
  name: "LibHunt",
  homepage: `${LIBHUNT_ORIGIN}/`,
  measured: "Open-source projects it tracks, with alternatives, mentions and reviews",
  license: {
    kind: "license",
    name: "CC BY-SA 4.0",
    url: "https://creativecommons.org/licenses/by-sa/4.0/",
  },
  attribution: "Listing from LibHunt (libhunt.com), CC BY-SA 4.0",
};

/** The repo's page on LibHunt, as typed (LibHunt ignores case). Also the cache key. */
export function pageUrl(repo: RepoRef): string {
  return `${LIBHUNT_ORIGIN}/r/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.repo)}`;
}

/** The lookup result for a stored or fresh answer (200: tracked, 404: not listed). */
export function interpretAnswer(repo: RepoRef, answer: CachedAnswer): RankingLookup {
  if (answer.status === 404) return { status: "unranked", checkedAt: answer.fetchedAt };
  if (answer.status !== 200) throw unavailableForStatus(LIBHUNT_INFO.name, answer.status);
  return {
    status: "ranked",
    entry: {
      metrics: [
        {
          kind: "membership",
          count: 1,
          noun: "LibHunt pages",
          items: [],
          presence: "Tracked on LibHunt",
        },
      ],
      entryUrl: pageUrl(repo),
      asOf: answer.fetchedAt,
      note: "Tracked means LibHunt has a page for it, not that it ranks it.",
    },
  };
}

export interface LibHuntOptions {
  readonly timeoutMs?: number;
}

/** Build the LibHunt source. `libHunt` below is the registered instance. */
export function createLibHuntSource(options: LibHuntOptions = {}): RankingSource {
  const name = LIBHUNT_INFO.name;
  return {
    ...LIBHUNT_INFO,
    async lookup(repo, ctx) {
      const url = pageUrl(repo);
      // Names are case-insensitive on LibHunt: one cache entry per repo, whatever the casing.
      const key = url.toLowerCase();
      const cached = await readCached(ctx.cache, key);
      if (cached !== undefined) return interpretAnswer(repo, cached);

      const { response } = await requestUpstream(ctx, {
        name,
        url,
        method: "HEAD",
        accept: "text/html",
        ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
      });
      await discardBody(response);
      const answer: CachedAnswer = {
        status: response.status,
        body: "",
        fetchedAt: ctx.now().toISOString(),
      };
      // Throws for anything but 200 or 404, so errors are never cached.
      const result = interpretAnswer(repo, answer);
      await writeCached(ctx.cache, key, answer, PRESENCE_TTL_SECONDS);
      return result;
    },
  };
}

export const libHunt: RankingSource = createLibHuntSource();
