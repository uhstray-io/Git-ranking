/**
 * Star History (https://www.star-history.com): star charts, and a page with a global star rank
 * for each repository it tracks. Presence only: whether the repo has such a page.
 *
 *   GET https://www.star-history.com/<owner>/<name>/      (lowercased, trailing slash)
 *     200  HTML whose <title> is "<owner>/<name> - 251.6k Stars · Global Rank #22": listed
 *     200  HTML whose <title> is "404 — Star History": a soft 404, not listed
 *     404  not listed
 *
 * Facts checked on 2026-12-26: the page path is matched lowercased ("microsoft/typescript/"
 * and "octocat/spoon-knife/" are listed, "microsoft/TypeScript/" and "octocat/Spoon-Knife/"
 * are soft 404s; the title of a listed page gives the real casing), so the source always asks
 * lowercased and treats the soft 404 as not listed; it
 * is not rename-aware ("facebook/react/" is a 404, "react/react/" is listed), which is why the
 * page path is GitHub's current spelling whenever GitHub answered (other spellings get a 301
 * before any card renders); without the trailing slash it answers 308; the <title> comes
 * within the first kilobyte, so only the head of the page is read (at most HEAD_BYTES) and the
 * rest is cancelled; it sends `Cache-Control: max-age=0` (a page shell), so presence is kept
 * for PRESENCE_TTL_SECONDS instead. robots.txt only disallows /embed. No terms or data license
 * were found, so only the presence and a link are shown, never the rank number on the page
 * (not shown until the owner has asked Star History).
 *
 * Recorded answers live in test/fixtures/star-history/; tests stub the network.
 */
import { isValidOwner, isValidRepoName, type RepoRef } from "../../github";
import { STAR_HISTORY_ORIGIN } from "../../results/see-also";
import { PRESENCE_TTL_SECONDS, readCached, writeCached, type CachedAnswer } from "../cache";
import type { RankingLookup, RankingSource, RankingSourceInfo } from "../types";
import {
  discardBody,
  readHead,
  requestUpstream,
  unavailableForStatus,
  unreadable,
} from "../upstream";

/** Most of a page read while looking for its <title>. */
export const HEAD_BYTES = 16 * 1024;

export const STAR_HISTORY_INFO: RankingSourceInfo = {
  id: "star-history",
  name: "Star History",
  homepage: `${STAR_HISTORY_ORIGIN}/`,
  measured: "Pages with a star chart and a global star rank, for the repositories it tracks",
  // No terms or data license found (2026-12-26): "License not stated", credited by name.
  license: { kind: "not-stated" },
};

/** The repo's page on Star History (lowercased, as Star History matches it). Also the cache key. */
export function pageUrl(repo: RepoRef): string {
  const owner = encodeURIComponent(repo.owner.toLowerCase());
  const name = encodeURIComponent(repo.repo.toLowerCase());
  return `${STAR_HISTORY_ORIGIN}/${owner}/${name}/`;
}

/** The text of the first <title> in `html`, or `null` if there is none. */
export function titleOf(html: string): string | null {
  const match = /<title\b[^>]*>([^<]*)<\/title>/i.exec(html);
  return match === null ? null : (match[1] ?? "").trim();
}

/** A Star History soft 404: "404 — Star History". */
export function isNotFoundTitle(title: string): boolean {
  return /^404\b/.test(title);
}

/** The "owner/name" a listed page's title starts with, in Star History's casing. */
export function listedName(title: string): RepoRef | undefined {
  const match = /^([^\s/]+)\/(\S+) - /.exec(title);
  const owner = match?.[1] ?? "";
  const repo = match?.[2] ?? "";
  return isValidOwner(owner) && isValidRepoName(repo) ? { owner, repo } : undefined;
}

/** The lookup result for a stored or fresh answer (200: listed, 404: not listed). */
export function interpretAnswer(repo: RepoRef, answer: CachedAnswer): RankingLookup {
  if (answer.status === 404) return { status: "unranked", checkedAt: answer.fetchedAt };
  if (answer.status !== 200) throw unavailableForStatus(STAR_HISTORY_INFO.name, answer.status);
  const listedAs = listedName(answer.body);
  return {
    status: "ranked",
    entry: {
      metrics: [
        {
          kind: "membership",
          count: 1,
          noun: "Star History pages",
          items: [],
          presence: "Has a Star History page",
        },
      ],
      entryUrl: pageUrl(repo),
      asOf: answer.fetchedAt,
      note: "Git Ranking checks only that the page exists; its chart and rank are on Star History.",
      ...(listedAs === undefined ? {} : { listedAs }),
    },
  };
}

export interface StarHistoryOptions {
  readonly timeoutMs?: number;
}

/** Build the Star History source. `starHistory` below is the registered instance. */
export function createStarHistorySource(options: StarHistoryOptions = {}): RankingSource {
  const name = STAR_HISTORY_INFO.name;
  return {
    ...STAR_HISTORY_INFO,
    async lookup(repo, ctx) {
      const url = pageUrl(repo);
      const cached = await readCached(ctx.cache, url);
      if (cached !== undefined) return interpretAnswer(repo, cached);

      const upstream = await requestUpstream(ctx, {
        name,
        url,
        accept: "text/html",
        ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
      });
      const { status } = upstream.response;
      const fetchedAt = ctx.now().toISOString();
      let answer: CachedAnswer;
      if (status === 404) {
        await discardBody(upstream.response);
        answer = { status: 404, body: "", fetchedAt };
      } else if (status === 200) {
        const title = titleOf(await readHead(name, upstream, "</title>", HEAD_BYTES));
        if (title === null) throw unreadable(name);
        // A soft 404 is stored as a 404; a listed page keeps its title (the listed spelling).
        answer = isNotFoundTitle(title)
          ? { status: 404, body: "", fetchedAt }
          : { status: 200, body: title, fetchedAt };
      } else {
        await discardBody(upstream.response);
        throw unavailableForStatus(name, status);
      }
      const result = interpretAnswer(repo, answer);
      await writeCached(ctx.cache, url, answer, PRESENCE_TTL_SECONDS);
      return result;
    },
  };
}

export const starHistory: RankingSource = createStarHistorySource();
