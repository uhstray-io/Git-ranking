/**
 * Placeholder HTML pages. Deliberately framework-free: the UI approach is an
 * open decision (see docs/architecture.md). Every interpolated value must go
 * through `escapeHtml`.
 */
import { githubUrl, type RepoRef } from "./github";
import { escapeHtml } from "./html";
import type { RankingOutcome } from "./rankings/types";

function layout(title: string, body: string): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<link rel="stylesheet" href="/styles.css">
</head>
<body>
<main>
${body}
</main>
</body>
</html>
`;
}

export function renderHome(publicOrigin: string): string {
  const host = new URL(publicOrigin).host;
  const example = `${publicOrigin}/<owner>/<repo>`;
  return layout(
    "Git Ranking",
    `<h1>Git Ranking</h1>
<p>See where a GitHub repository ranks across the web.</p>
<p>On any repository page, change <code>github.com</code> to <code>${escapeHtml(host)}</code>:</p>
<p><code>${escapeHtml(example)}</code></p>
<p><em>Work in progress: no ranking sources are connected yet.</em></p>`,
  );
}

function renderOutcome(outcome: RankingOutcome): string {
  const name = `<a href="${escapeHtml(outcome.source.homepage)}">${escapeHtml(outcome.source.name)}</a>`;
  switch (outcome.status) {
    case "ranked": {
      const outOf = outcome.entry.outOf === undefined ? "" : ` of ${outcome.entry.outOf}`;
      return `<li>${name}: #${outcome.entry.rank}${outOf}</li>`;
    }
    case "unranked":
      return `<li>${name}: not listed</li>`;
    case "error":
      return `<li>${name}: unavailable</li>`;
  }
}

export function renderRepo(repo: RepoRef, outcomes: readonly RankingOutcome[]): string {
  const fullName = `${repo.owner}/${repo.repo}`;
  const list =
    outcomes.length === 0
      ? `<p><em>No ranking sources are connected yet.</em></p>`
      : `<ul>\n${outcomes.map(renderOutcome).join("\n")}\n</ul>`;
  return layout(
    `${fullName} · Git Ranking`,
    `<h1>${escapeHtml(fullName)}</h1>
<p>Rankings for <a href="${escapeHtml(githubUrl(repo))}">${escapeHtml(fullName)}</a> on GitHub.</p>
${list}`,
  );
}

export function renderNotFound(): string {
  return layout(
    "Not found · Git Ranking",
    `<h1>Not found</h1>
<p>Expected a path like <code>/&lt;owner&gt;/&lt;repo&gt;</code>.</p>
<p><a href="/">Back to Git Ranking</a></p>`,
  );
}
