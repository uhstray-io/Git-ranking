/**
 * OpenSSF Scorecard (https://scorecard.dev): automated checks of a repository's security
 * practices, combined into a score out of 10. A score, not a ranking.
 *
 *   GET https://api.scorecard.dev/projects/github.com/<owner>/<name>
 *     200  {"date", "repo":{"name":"github.com/<owner>/<name>", "commit"}, "scorecard":{...},
 *          "score": 7.3, "checks":[...]}   (about 57 KB for facebook/react)
 *     404  empty body: no score under this name
 *
 * Facts checked on 2026-12-26: names are case-sensitive (microsoft/TypeScript is 200,
 * microsoft/typescript 404) and not rename-aware (facebook/react is 200, its current GitHub
 * name react/react 404). The page path is GitHub's exact spelling whenever GitHub answered
 * (other spellings get a 301 before any card renders), so that is the name asked; a repo
 * Scorecard still files under an old name shows as not listed. `date` is a day
 * ("2026-12-14") or a timestamp ("2026-12-24T15:23:51Z"). The API sends `max-age=600`; the
 * data comes from a weekly scan (README "Public data": "scans more than 1.3 million
 * repositories every week"), so answers are kept SCORECARD_TTL_SECONDS. Only date, score and
 * repo.name are read, and only those are cached. Data license: CDLA-Permissive-2.0 (README:
 * "Data provided by the REST API is licensed under the CDLA Permissive 2.0").
 *
 * Recorded answers live in test/fixtures/scorecard/; tests stub the network.
 */
import { isValidOwner, isValidRepoName, type RepoRef } from "../../github";
import { readCached, writeCached, type CachedAnswer } from "../cache";
import type { RankingLookup, RankingSource, RankingSourceInfo } from "../types";
import {
  discardBody,
  readText,
  requestUpstream,
  unavailableForStatus,
  unreadable,
} from "../upstream";

export const SCORECARD_API = "https://api.scorecard.dev";

/** Weekly data: a day in the edge cache is plenty fresh (the API's own max-age is 10 min). */
export const SCORECARD_TTL_SECONDS = 86_400;

/** Largest answer read (a real one is under 100 KB). */
const MAX_BODY_CHARS = 1024 * 1024;

export const SCORECARD_INFO: RankingSourceInfo = {
  id: "openssf-scorecard",
  name: "OpenSSF Scorecard",
  homepage: "https://scorecard.dev/",
  measured: "Automated checks of security practices, scored out of 10 (not a popularity ranking)",
  license: {
    kind: "license",
    name: "CDLA-Permissive-2.0",
    url: "https://cdla.dev/permissive-2-0/",
  },
  attribution: "Data from OpenSSF Scorecard (api.scorecard.dev), CDLA-Permissive-2.0",
  cadence: { every: 1, unit: "week" },
};

/** The parts of a Scorecard answer Git Ranking uses, validated. */
export interface ScorecardAnswer {
  /** The repository as Scorecard names it. */
  readonly repo: RepoRef;
  /** 0 to 10. */
  readonly score: number;
  /** When the checks ran: a day or a timestamp, as Scorecard gives it. */
  readonly date: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** "github.com/<owner>/<name>" with valid GitHub names. */
function parseRepoName(value: unknown): RepoRef | undefined {
  if (typeof value !== "string") return undefined;
  const parts = value.split("/");
  const [host = "", owner = "", repo = ""] = parts;
  if (parts.length !== 3 || host !== "github.com") return undefined;
  return isValidOwner(owner) && isValidRepoName(repo) ? { owner, repo } : undefined;
}

/** Validate a parsed answer: a score 0-10, a parseable date and a github.com name. */
export function parseScorecard(json: unknown): ScorecardAnswer | null {
  if (!isRecord(json)) return null;
  const { score, date } = json;
  const repo = isRecord(json.repo) ? parseRepoName(json.repo.name) : undefined;
  if (typeof score !== "number" || !Number.isFinite(score) || score < 0 || score > 10) return null;
  if (typeof date !== "string" || Number.isNaN(Date.parse(date)) || repo === undefined) {
    return null;
  }
  return { repo, score, date };
}

/** Parse an answer's text; `null` if it is not JSON or not valid. */
export function parseScorecardText(text: string): ScorecardAnswer | null {
  try {
    return parseScorecard(JSON.parse(text));
  } catch {
    return null;
  }
}

/** The API URL for a repo, in the exact spelling given (Scorecard is case-sensitive). */
export function projectUrl(repo: RepoRef): string {
  return `${SCORECARD_API}/projects/github.com/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.repo)}`;
}

/** The Scorecard viewer for a repo. */
export function viewerUrl(repo: RepoRef): string {
  return `https://scorecard.dev/viewer/?uri=github.com/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.repo)}`;
}

/** The lookup result for a stored or fresh answer. */
export function interpretAnswer(answer: CachedAnswer): RankingLookup {
  const name = SCORECARD_INFO.name;
  if (answer.status === 404) return { status: "unranked", checkedAt: answer.fetchedAt };
  if (answer.status !== 200) throw unavailableForStatus(name, answer.status);
  const parsed = parseScorecardText(answer.body);
  if (parsed === null) throw unreadable(name);
  return {
    status: "ranked",
    entry: {
      metrics: [{ kind: "score", value: parsed.score, max: 10, label: "Scorecard score" }],
      entryUrl: viewerUrl(parsed.repo),
      asOf: parsed.date,
      note: "A score for security practices (automated checks), not a position in a ranking.",
      listedAs: parsed.repo,
    },
  };
}

export interface ScorecardOptions {
  readonly timeoutMs?: number;
}

/** Build the Scorecard source. `scorecard` below is the registered instance. */
export function createScorecardSource(options: ScorecardOptions = {}): RankingSource {
  const name = SCORECARD_INFO.name;
  return {
    ...SCORECARD_INFO,
    async lookup(repo, ctx) {
      const url = projectUrl(repo);
      const cached = await readCached(ctx.cache, url);
      if (cached !== undefined) return interpretAnswer(cached);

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
        const parsed = parseScorecardText(await readText(name, upstream, MAX_BODY_CHARS));
        if (parsed === null) throw unreadable(name);
        // Only what the page uses is cached, in the upstream's own shape.
        const body = JSON.stringify({
          date: parsed.date,
          repo: { name: `github.com/${parsed.repo.owner}/${parsed.repo.repo}` },
          score: parsed.score,
        });
        answer = { status, body, fetchedAt };
      } else {
        await discardBody(upstream.response);
        answer = { status, body: "", fetchedAt };
      }
      // Throws for anything but a usable answer, so errors are never cached.
      const result = interpretAnswer(answer);
      await writeCached(ctx.cache, url, answer, SCORECARD_TTL_SECONDS);
      return result;
    },
  };
}

export const scorecard: RankingSource = createScorecardSource();
