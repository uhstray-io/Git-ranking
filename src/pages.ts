/**
 * Server-rendered HTML pages. Deliberately framework-free: the UI approach is
 * an open decision (see docs/architecture.md). Every interpolated value must
 * go through `escapeHtml`.
 *
 * Styling lives in public/styles.css. Pages share `layout()` (header, footer)
 * and a small set of classes (`card`, `badge`, `eyebrow`, ...) so the future
 * repo results page can reuse the homepage's visual language.
 */
import { githubUrl, type RepoRef } from "./github";
import { escapeHtml } from "./html";
import type { RankingOutcome } from "./rankings/types";
import { LOOKUP_PARAM, LOOKUP_PATH } from "./router";

export const SITE_NAME = "Git Ranking";
const TAGLINE = "See where any GitHub repository ranks across the web.";

/** Original mark: three rising bars. Decorative; the wordmark carries the name. */
const LOGO_SVG = `<svg class="brand-mark" viewBox="0 0 24 24" width="28" height="28" aria-hidden="true" focusable="false"><rect x="1" y="1" width="22" height="22" rx="6" class="brand-mark-bg"/><rect x="6" y="13" width="3" height="5" rx="1" class="brand-mark-bar"/><rect x="10.5" y="9.5" width="3" height="8.5" rx="1" class="brand-mark-bar"/><rect x="15" y="6" width="3" height="12" rx="1" class="brand-mark-bar"/></svg>`;

export interface LayoutOptions {
  readonly title: string;
  readonly description?: string;
  /** Ask search engines not to index the page (dev-only previews). */
  readonly noindex?: boolean;
}

/** Shared page shell: head, header, `<main>` around `body` (trusted HTML), footer. */
export function layout(
  { title, description = TAGLINE, noindex = false }: LayoutOptions,
  body: string,
): string {
  const robots = noindex ? `\n<meta name="robots" content="noindex">` : "";
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<meta name="description" content="${escapeHtml(description)}">
<meta name="color-scheme" content="light dark">${robots}
<meta name="theme-color" media="(prefers-color-scheme: light)" content="#f7f7fb">
<meta name="theme-color" media="(prefers-color-scheme: dark)" content="#0e0f14">
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<link rel="stylesheet" href="/styles.css">
</head>
<body>
<a class="skip-link" href="#main">Skip to content</a>
<header class="site-header">
<div class="container site-header-inner">
<a class="brand" href="/">${LOGO_SVG}<span class="brand-name">${SITE_NAME}</span></a>
<span class="badge badge-soon">Preview</span>
</div>
</header>
<main id="main" class="container" tabindex="-1">
${body}
</main>
<footer class="site-footer">
<div class="container site-footer-inner">
<p class="footer-about"><strong>About ${SITE_NAME}.</strong> An independent project that will gather where a GitHub repository appears on public ranking sites and lists, and credit each one. Rankings are coming soon.</p>
<p class="footer-legal">Not affiliated with or endorsed by GitHub. Rankings belong to the sites that publish them.</p>
</div>
</footer>
</body>
</html>
`;
}

/** Highlight `word` inside `host` (e.g. "ranking" in "gitranking.com"), escaping the rest. */
function highlightIn(host: string, word: string, className: string): string {
  const at = host.indexOf(word);
  if (at === -1) return escapeHtml(host);
  return `${escapeHtml(host.slice(0, at))}<mark class="${className}">${escapeHtml(word)}</mark>${escapeHtml(host.slice(at + word.length))}`;
}

function renderUrlSwap(host: string): string {
  return `<figure class="url-swap card">
<figcaption class="url-swap-caption">On any repository page, swap <strong>hub</strong> for <strong>ranking</strong>:</figcaption>
<div class="url-swap-rows">
<p class="address"><span class="address-label">From</span><code class="address-url">git<mark class="swap-out">hub</mark>.com/owner/repo</code></p>
<span class="url-swap-arrow" aria-hidden="true">&darr;</span>
<p class="address address-to"><span class="address-label">To</span><code class="address-url">${highlightIn(host, "ranking", "swap-in")}/owner/repo</code></p>
</div>
</figure>`;
}

interface LookupFormState {
  /** What the visitor submitted, echoed back into the input. */
  readonly query?: string;
  /** Inline error shown under the input. Plain text; escaped here. */
  readonly error?: string;
}

/** Longest submitted value echoed back, so a huge query cannot bloat the page. */
const MAX_ECHO_LENGTH = 500;

function renderLookupForm({ query = "", error }: LookupFormState = {}): string {
  const describedBy = error === undefined ? "q-hint" : "q-error q-hint";
  const invalid = error === undefined ? "" : ` aria-invalid="true" autofocus`;
  const errorHtml =
    error === undefined
      ? ""
      : `\n<p id="q-error" class="field-error" role="alert">${escapeHtml(error)}</p>`;
  return `<form class="lookup card" action="${LOOKUP_PATH}" method="get" role="search" aria-label="Look up a repository">
<label class="field-label" for="q">GitHub repository link</label>
<div class="lookup-row">
<input class="field-input" id="q" name="${LOOKUP_PARAM}" type="text" inputmode="url" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" required placeholder="https://github.com/owner/repo" value="${escapeHtml(query.slice(0, MAX_ECHO_LENGTH))}" aria-describedby="${describedBy}"${invalid}>
<button class="button" type="submit">Show rankings</button>
</div>${errorHtml}
<p id="q-hint" class="field-hint">Paste a link like <code>https://github.com/owner/repo</code>, or type <code>owner/repo</code>.</p>
</form>`;
}

interface ExampleRepo extends RepoRef {
  readonly language: string;
}

/** Well-known repositories across languages, linked as examples. */
const EXAMPLE_REPOS: readonly ExampleRepo[] = [
  { owner: "torvalds", repo: "linux", language: "C" },
  { owner: "python", repo: "cpython", language: "Python" },
  { owner: "rust-lang", repo: "rust", language: "Rust" },
  { owner: "golang", repo: "go", language: "Go" },
  { owner: "react", repo: "react", language: "JavaScript" },
  { owner: "microsoft", repo: "vscode", language: "TypeScript" },
];

function renderExamples(): string {
  const items = EXAMPLE_REPOS.map((ex) => {
    const path = `/${ex.owner}/${ex.repo}`;
    return `<li><a class="card card-link example" href="${escapeHtml(path)}"><span class="example-name"><span class="example-owner">${escapeHtml(ex.owner)}/</span>${escapeHtml(ex.repo)}</span><span class="tag">${escapeHtml(ex.language)}</span></a></li>`;
  }).join("\n");
  return `<section class="section" aria-labelledby="examples-title">
<h2 id="examples-title" class="section-title">Try an example</h2>
<ul class="example-grid" role="list">
${items}
</ul>
</section>`;
}

function renderHowItWorks(): string {
  return `<section class="section" aria-labelledby="how-title">
<div class="section-head">
<h2 id="how-title" class="section-title">How it works</h2>
<span class="badge badge-soon">Rankings coming soon</span>
</div>
<ol class="steps" role="list">
<li class="card step">
<span class="step-number" aria-hidden="true">1</span>
<h3 class="step-title">Swap the address</h3>
<p>Change <strong>hub</strong> to <strong>ranking</strong> in a GitHub repository URL, or paste the link above.</p>
</li>
<li class="card step">
<span class="step-number" aria-hidden="true">2</span>
<h3 class="step-title">We check ranking sites</h3>
<p>Git Ranking will look the repository up on external sites and lists that rank GitHub projects.</p>
</li>
<li class="card step">
<span class="step-number" aria-hidden="true">3</span>
<h3 class="step-title">See each rank, credited</h3>
<p>Every position will name and link the site that published it, so you can check the source.</p>
</li>
</ol>
<p class="notice">No ranking sites are connected yet. Repository pages work today, but show no rankings until the first sources are added.</p>
</section>`;
}

export function renderHome(publicOrigin: string, form: LookupFormState = {}): string {
  const host = new URL(publicOrigin).host;
  return layout(
    { title: form.error === undefined ? SITE_NAME : `Check the link · ${SITE_NAME}` },
    `<section class="hero" aria-labelledby="hero-title">
<h1 id="hero-title" class="hero-title">${SITE_NAME}</h1>
<p class="hero-lede">${escapeHtml(TAGLINE)}</p>
${renderUrlSwap(host)}
</section>
${renderLookupForm(form)}
${renderExamples()}
${renderHowItWorks()}`,
  );
}

/** Error text for a lookup query that is not a recognizable GitHub repository. */
export function lookupErrorMessage(query: string): string {
  const trimmed = query.trim();
  if (trimmed === "") return "Enter a GitHub repository link, like https://github.com/owner/repo.";
  const shown = trimmed.length > 100 ? `${trimmed.slice(0, 100)}…` : trimmed;
  return `“${shown}” doesn’t look like a GitHub repository. Use a link like https://github.com/owner/repo, or owner/repo.`;
}

function renderOutcome(outcome: RankingOutcome): string {
  const name = `<a href="${escapeHtml(outcome.source.homepage)}">${escapeHtml(outcome.source.name)}</a>`;
  switch (outcome.status) {
    case "ranked": {
      const outOf = outcome.entry.outOf === undefined ? "" : ` of ${outcome.entry.outOf}`;
      return `<li class="card result">${name}: #${outcome.entry.rank}${outOf}</li>`;
    }
    case "unranked":
      return `<li class="card result">${name}: not listed</li>`;
    case "error":
      return `<li class="card result">${name}: unavailable</li>`;
  }
}

export function renderRepo(repo: RepoRef, outcomes: readonly RankingOutcome[]): string {
  const fullName = `${repo.owner}/${repo.repo}`;
  const list =
    outcomes.length === 0
      ? `<div class="card empty-state">
<span class="badge badge-soon">Coming soon</span>
<p class="empty-state-title">No ranking sources are connected yet.</p>
<p>When they are, this page will list each ranking site, this repository's position on it, and a link to the source.</p>
</div>`
      : `<ul class="results" role="list">\n${outcomes.map(renderOutcome).join("\n")}\n</ul>`;
  return layout(
    { title: `${fullName} · ${SITE_NAME}`, description: `Where ${fullName} ranks across the web.` },
    `<section class="page-head">
<p class="eyebrow">Repository</p>
<h1>${escapeHtml(fullName)}</h1>
<p class="page-lede">Rankings for <a href="${escapeHtml(githubUrl(repo))}">${escapeHtml(fullName)}</a> on GitHub.</p>
</section>
${list}`,
  );
}

export function renderNotFound(): string {
  return layout(
    { title: `Not found · ${SITE_NAME}` },
    `<section class="page-head">
<p class="eyebrow">404</p>
<h1>Not found</h1>
<p class="page-lede">Expected a path like <code>/&lt;owner&gt;/&lt;repo&gt;</code>. <a href="/">Back to ${SITE_NAME}</a></p>
</section>
${renderLookupForm()}`,
  );
}
