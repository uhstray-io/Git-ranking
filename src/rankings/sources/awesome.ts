/**
 * Ecosyste.ms Awesome (https://awesome.ecosyste.ms): an index of curated "awesome" lists and
 * the projects they include. Presence only: whether at least one list includes the repo, and
 * the most-starred such list.
 *
 *   GET https://awesome.ecosyste.ms/api/v1/projects/github.com%2F<owner>%2F<name>/lists?per_page=1
 *     200  [ { "name", "url", "projects_count", "repository": { "stargazers_count", ... },
 *            "readme", ... } ]   the most-starred displayable list that includes it, or []
 *     404  {"error":"not found"}: no project, or no displayable list
 *
 * Facts checked on 2026-12-26 (and the API's OpenAPI document, /docs/api/v1/openapi.yaml):
 * this endpoint is read-only ("Get displayable lists that include a project"), the slug is
 * "matched regardless of letter case", and lists come most-starred first by default. Answers
 * carry no total count (the Link header has first and next only), and each list includes its
 * README, so `per_page=1` keeps the answer small (28.5 KB for facebook/react) and the card
 * says "in at least one", never a count. A project record created only by a lookup has no
 * lists here (404 for octocat/gr-nonexistent-probe-1), so a listed answer means a real list.
 * It is not rename-aware (facebook/react and react/react are separate projects); the name asked
 * is the page path, GitHub's spelling whenever GitHub answered.
 *
 * NEVER call `/api/v1/projects/lookup`: it creates a project record for any URL it is given.
 *
 * No email is sent (the "polite pool" asks for one); the User-Agent identifies the site. Data
 * license: CC BY-SA 4.0 (OpenAPI `info.license`), so cards and notes carry the attribution.
 * Only the list's name, URL and stars are cached. Recorded answers live in
 * test/fixtures/awesome-ecosystems/; tests stub the network.
 */
import type { RepoRef } from "../../github";
import type { ListItem } from "../../results/model";
import { PRESENCE_TTL_SECONDS, readCached, writeCached, type CachedAnswer } from "../cache";
import type { RankingLookup, RankingSource, RankingSourceInfo } from "../types";
import {
  discardBody,
  readText,
  requestUpstream,
  unavailableForStatus,
  unreadable,
} from "../upstream";

export const AWESOME_ORIGIN = "https://awesome.ecosyste.ms";

/** Largest answer read: one list, with its README. */
const MAX_BODY_CHARS = 2 * 1024 * 1024;

export const AWESOME_INFO: RankingSourceInfo = {
  id: "awesome-ecosystems",
  name: "Ecosyste.ms Awesome",
  homepage: `${AWESOME_ORIGIN}/`,
  measured: "Curated awesome lists that include the repository",
  license: {
    kind: "license",
    name: "CC BY-SA 4.0",
    url: "https://creativecommons.org/licenses/by-sa/4.0/",
  },
  attribution: "Data from ecosyste.ms (awesome.ecosyste.ms), CC BY-SA 4.0",
};

/** The most-starred list that includes the repo. */
export interface AwesomeList {
  readonly name: string;
  /** The list on GitHub (an http(s) URL). */
  readonly url: string;
  readonly stars?: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Validate a parsed `/lists` answer: the first list, `null` for an empty array, `undefined`
 * when the answer is not a list of lists.
 */
export function parseLists(json: unknown): AwesomeList | null | undefined {
  if (!Array.isArray(json)) return undefined;
  const first: unknown = json[0];
  if (first === undefined) return null;
  if (!isRecord(first)) return undefined;
  const { name, url } = first;
  if (typeof name !== "string" || name.trim() === "" || name.length > 200) return undefined;
  if (typeof url !== "string" || !/^https?:\/\//i.test(url)) return undefined;
  const stars = isRecord(first.repository) ? first.repository.stargazers_count : undefined;
  return {
    name: name.trim(),
    url,
    ...(typeof stars === "number" && Number.isSafeInteger(stars) && stars >= 0 ? { stars } : {}),
  };
}

/** Parse an answer's text; `undefined` if it is not JSON or not valid. */
export function parseListsText(text: string): AwesomeList | null | undefined {
  try {
    return parseLists(JSON.parse(text));
  } catch {
    return undefined;
  }
}

/** The project slug, lowercased (matched regardless of case) and percent-encoded. */
function slug(repo: RepoRef): string {
  return encodeURIComponent(`github.com/${repo.owner}/${repo.repo}`.toLowerCase());
}

/** The read-only lists endpoint for a repo (one list). Also the cache key. */
export function listsUrl(repo: RepoRef): string {
  return `${AWESOME_ORIGIN}/api/v1/projects/${slug(repo)}/lists?per_page=1`;
}

/** The repo's page on awesome.ecosyste.ms. */
export function projectPageUrl(repo: RepoRef): string {
  return `${AWESOME_ORIGIN}/projects/github.com/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.repo)}`;
}

const compact = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 });

function listItem(list: AwesomeList): ListItem {
  return {
    name: list.name,
    url: list.url,
    ...(list.stars === undefined ? {} : { detail: `${compact.format(list.stars)} stars` }),
  };
}

/** The lookup result for a stored or fresh answer. */
export function interpretAnswer(repo: RepoRef, answer: CachedAnswer): RankingLookup {
  const name = AWESOME_INFO.name;
  if (answer.status === 404) return { status: "unranked", checkedAt: answer.fetchedAt };
  if (answer.status !== 200) throw unavailableForStatus(name, answer.status);
  const list = parseListsText(answer.body);
  if (list === undefined) throw unreadable(name);
  if (list === null) return { status: "unranked", checkedAt: answer.fetchedAt };
  return {
    status: "ranked",
    entry: {
      metrics: [
        {
          kind: "membership",
          count: 1,
          noun: "awesome lists",
          items: [listItem(list)],
          presence: "In at least one awesome list",
        },
      ],
      entryUrl: projectPageUrl(repo),
      asOf: answer.fetchedAt,
      note: "The list shown is the most-starred one that includes it; ecosyste.ms has them all.",
    },
  };
}

export interface AwesomeOptions {
  readonly timeoutMs?: number;
}

/** Build the Ecosyste.ms Awesome source. `awesomeEcosystems` below is the registered instance. */
export function createAwesomeSource(options: AwesomeOptions = {}): RankingSource {
  const name = AWESOME_INFO.name;
  return {
    ...AWESOME_INFO,
    async lookup(repo, ctx) {
      const url = listsUrl(repo);
      const cached = await readCached(ctx.cache, url);
      if (cached !== undefined) return interpretAnswer(repo, cached);

      const upstream = await requestUpstream(ctx, {
        name,
        url,
        accept: "application/json",
        ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
      });
      const { status } = upstream.response;
      const fetchedAt = ctx.now().toISOString();
      let answer: CachedAnswer;
      if (status === 200) {
        const list = parseListsText(await readText(name, upstream, MAX_BODY_CHARS));
        if (list === undefined) throw unreadable(name);
        // Only the list's name, URL and stars are kept, in the upstream's own shape.
        const kept =
          list === null
            ? []
            : [
                {
                  name: list.name,
                  url: list.url,
                  ...(list.stars === undefined
                    ? {}
                    : { repository: { stargazers_count: list.stars } }),
                },
              ];
        answer = { status, body: JSON.stringify(kept), fetchedAt };
      } else {
        await discardBody(upstream.response);
        answer = { status, body: "", fetchedAt };
      }
      // Throws for anything but a usable answer, so errors are never cached.
      const result = interpretAnswer(repo, answer);
      await writeCached(ctx.cache, url, answer, PRESENCE_TTL_SECONDS);
      return result;
    },
  };
}

export const awesomeEcosystems: RankingSource = createAwesomeSource();
