/**
 * Server-rendered HTML pages. Deliberately framework-free: the UI approach is
 * an open decision (see docs/architecture.md). Every interpolated value must
 * go through `escapeHtml`.
 *
 * Look: "Clarity" (clean modern utility: IBM Plex Sans text, IBM Plex Mono for paths and
 * metrics, light and dark via prefers-color-scheme). Styling lives in public/styles.css, fonts
 * are self-hosted WOFF2 files at the top level of public/. Pages share `layout()` (masthead,
 * footer) and a small set of classes (`wrap`, `section`, `section-head`, `btn`, `tag`, ...)
 * that the repo results page (src/results/render.ts) reuses.
 */
import type { RepoRef } from "./github";
import { escapeHtml } from "./html";
import { rankingSources } from "./rankings/registry";
import { LOOKUP_PARAM, LOOKUP_PATH } from "./router";

export const SITE_NAME = "Git Ranking";
const TAGLINE = "See where any GitHub repository ranks across the web.";

/**
 * Version of public/styles.css, sent as `?v=` on the stylesheet link. Static assets are
 * matched by path only (the query is ignored), so the file needs no rename; bump this whenever
 * the markup needs a new stylesheet, so no cache can pair new markup with an old copy.
 */
export const STYLES_VERSION = "clarity-1";

/** The stylesheet URL every page links. */
export const STYLESHEET_HREF = `/styles.css?v=${STYLES_VERSION}`;

/**
 * Fonts preloaded on every page: the two files almost every page paints first (IBM Plex Sans
 * for UI text, IBM Plex Mono 400 for paths and metrics). The rest load on demand through
 * `@font-face`. Paths must match the `url()`s in public/styles.css exactly, or the preload is
 * wasted.
 */
export const PRELOADED_FONTS: readonly string[] = [
  "/ibm-plex-sans-latin-var.woff2",
  "/ibm-plex-mono-latin-400.woff2",
];

/** Anchors on the homepage the masthead links to (they work from every page). */
export const HOW_IT_WORKS_HREF = "/#how";
export const SOURCES_HREF = "/#sources";

/** The masthead's live-source indicator, e.g. "1 source live" (`short`: "1 live"). */
export function liveSourcesLabel(count: number): { readonly long: string; readonly short: string } {
  return {
    long: `${String(count)} ${count === 1 ? "source" : "sources"} live`,
    short: `${String(count)} live`,
  };
}

/** The brand mark: a 3-bar ranking podium silhouette. Decorative; the wordmark names it. */
const MARK_SVG = `<svg class="brand-mark" viewBox="0 0 28 28" width="28" height="28" aria-hidden="true" focusable="false"><rect class="brand-mark-box" width="28" height="28" rx="6"/><rect class="brand-mark-bar" x="6" y="12" width="4" height="9" rx="1.5"/><rect class="brand-mark-bar" x="12" y="7" width="4" height="14" rx="1.5"/><rect class="brand-mark-bar" x="18" y="15" width="4" height="6" rx="1.5"/></svg>`;

function brand(): string {
  return `<a class="brand" href="/">${MARK_SVG}<span class="brand-name">${SITE_NAME}</span></a>`;
}

function renderMasthead(): string {
  const live = liveSourcesLabel(rankingSources.length);
  return `<header class="masthead">
<div class="wrap masthead-inner">
${brand()}<span class="tag tag-preview">Preview</span>
<nav class="nav" aria-label="Site">
<a href="${HOW_IT_WORKS_HREF}">How it works</a>
<a href="${SOURCES_HREF}">Sources</a>
<a class="nav-live" href="${SOURCES_HREF}"><span class="live-dot" aria-hidden="true"></span><span class="live-long">${escapeHtml(live.long)}</span><span class="live-short">${escapeHtml(live.short)}</span></a>
</nav>
</div>
</header>`;
}

export interface LayoutOptions {
  readonly title: string;
  readonly description?: string;
  /** Ask search engines not to index the page (previews, not-ranked and 404 pages). */
  readonly noindex?: boolean;
  /** Absolute URL for `<link rel="canonical">` (ranked repo pages). */
  readonly canonicalUrl?: string;
}

/** Shared page shell: head, masthead, `<main>` around `body` (trusted HTML), footer. */
export function layout(
  { title, description = TAGLINE, noindex = false, canonicalUrl }: LayoutOptions,
  body: string,
): string {
  const robots = noindex ? `\n<meta name="robots" content="noindex">` : "";
  const canonical =
    canonicalUrl === undefined ? "" : `\n<link rel="canonical" href="${escapeHtml(canonicalUrl)}">`;
  const preloads = PRELOADED_FONTS.map(
    (href) => `\n<link rel="preload" href="${href}" as="font" type="font/woff2" crossorigin>`,
  ).join("");
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<meta name="description" content="${escapeHtml(description)}">
<meta name="color-scheme" content="light dark">${robots}
<meta name="theme-color" media="(prefers-color-scheme: light)" content="#f8f9fa">
<meta name="theme-color" media="(prefers-color-scheme: dark)" content="#0c0e12">
<link rel="icon" href="/favicon.svg" type="image/svg+xml">${preloads}
<link rel="stylesheet" href="${STYLESHEET_HREF}">${canonical}
</head>
<body>
<a class="skip-link" href="#main">Skip to content</a>
${renderMasthead()}
<main id="main" tabindex="-1">
<div class="wrap">
${body}
</div>
</main>
<footer class="site-footer">
<div class="wrap site-footer-inner">
<div class="footer-brand">${brand()}</div>
<div class="footer-copy">
<p class="footer-about"><strong>About ${SITE_NAME}.</strong> An independent project that gathers where a GitHub repository appears on public ranking sites, scorecards, and lists, and credits each one. More ranking sources are coming soon.</p>
<p class="footer-legal">Not affiliated with or endorsed by GitHub. Rankings belong to the sites that publish them.</p>
</div>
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
  return `${escapeHtml(host.slice(0, at))}<span class="${className}">${escapeHtml(word)}</span>${escapeHtml(host.slice(at + word.length))}`;
}

/**
 * The URL shortcut beneath the hero lookup form: replace `hub` with `ranking` in any GitHub
 * repository URL. The visual comparison is `aria-hidden`; the group's label says it in words.
 */
function renderUrlTrick(host: string): string {
  return `<div class="url-trick" role="group" aria-label="URL shortcut: change github.com/owner/repo to ${escapeHtml(host)}/owner/repo">
<span class="url-trick-label">URL shortcut</span>
<span class="url-trick-code" aria-hidden="true"><span class="url-before">git<del>hub</del>.com/owner/repo</span><span class="url-arrow">&rarr;</span><span class="url-after">${highlightIn(host, "ranking", "swap-in")}/owner/repo</span></span>
</div>`;
}

export interface LookupFormState {
  /** What the visitor submitted, echoed back into the input. */
  readonly query?: string;
  /** Inline error shown under the input. Plain text; escaped here. */
  readonly error?: string;
  /** The form's visible label. */
  readonly label?: string;
}

/** Longest submitted value echoed back, so a huge query cannot bloat the page. */
const MAX_ECHO_LENGTH = 500;

/** The GET lookup form (works without JavaScript). Its input is `#q`. */
export function renderLookupForm({
  query = "",
  error,
  label = "Look up a repository",
}: LookupFormState = {}): string {
  const describedBy = error === undefined ? "q-hint" : "q-error q-hint";
  const invalid = error === undefined ? "" : ` aria-invalid="true" autofocus`;
  const errorHtml =
    error === undefined
      ? ""
      : `\n<p id="q-error" class="field-error" role="alert">${escapeHtml(error)}</p>`;
  return `<form class="lookup${error === undefined ? "" : " lookup-invalid"}" action="${LOOKUP_PATH}" method="get" role="search" aria-label="Look up a repository">
<label class="lookup-label" for="q">${escapeHtml(label)}</label>
<div class="lookup-group">
<input class="lookup-input" id="q" name="${LOOKUP_PARAM}" type="text" inputmode="url" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" required placeholder="owner/repo or https://github.com/owner/repo" value="${escapeHtml(query.slice(0, MAX_ECHO_LENGTH))}" aria-describedby="${describedBy}"${invalid}>
<button class="btn" type="submit">Show rankings <span aria-hidden="true">&rarr;</span></button>
</div>${errorHtml}
<p id="q-hint" class="hint">Paste any GitHub URL (including branches, issues, or <code>.git</code>), or type <code>owner/repo</code>.</p>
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

/** The examples as a scannable card grid. */
function renderExamples(title: string): string {
  const items = EXAMPLE_REPOS.map((ex) => {
    const path = `/${ex.owner}/${ex.repo}`;
    return `<li><a class="example-card" href="${escapeHtml(path)}"><span class="example-name"><span class="example-owner">${escapeHtml(ex.owner)}/</span>${escapeHtml(ex.repo)}</span><span class="example-meta"><span class="example-lang">${escapeHtml(ex.language)}</span><span class="example-arrow" aria-hidden="true">&rarr;</span></span></a></li>`;
  }).join("\n");
  return `<section class="section" aria-labelledby="examples-title">
<div class="section-head">
<h2 id="examples-title">${escapeHtml(title)}</h2>
<p>Jump straight to a live report.</p>
</div>
<ul class="example-grid" role="list">
${items}
</ul>
</section>`;
}

function renderHowItWorks(): string {
  return `<section class="section" id="how" aria-labelledby="how-title">
<div class="section-head">
<h2 id="how-title">How it works</h2>
<p>Three steps, and a credit line for every number.</p>
</div>
<ol class="steps" role="list">
<li class="step">
<span class="step-n" aria-hidden="true">1</span>
<h3>Enter or swap the URL</h3>
<p>Change <strong>hub</strong> to <strong>ranking</strong> in any GitHub repository URL, or paste it above.</p>
</li>
<li class="step">
<span class="step-n" aria-hidden="true">2</span>
<h3>We check live sources</h3>
<p>Git Ranking queries connected ranking lists, security scorecards, and curated directories.</p>
</li>
<li class="step">
<span class="step-n" aria-hidden="true">3</span>
<h3>See every result, credited</h3>
<p>Every card links directly to the site that published it, along with its date and license.</p>
</li>
</ol>
</section>`;
}

/**
 * The homepage's "Sources" line, from the registry: every connected site, linked. Some rank
 * repositories; the others show whether one is listed, tracked or scored.
 */
export function connectedSourcesHtml(): string {
  const links = rankingSources.map(
    (s) => `<a href="${escapeHtml(s.homepage)}">${escapeHtml(s.name)}</a>`,
  );
  const list =
    links.length <= 1
      ? links.join("")
      : `${links.slice(0, -1).join(", ")} and ${links.at(-1) ?? ""}`;
  return `Connected so far: ${list}. Some rank repositories; others show whether a repository is listed, tracked or scored. More sources are coming.`;
}

function renderSources(): string {
  const items = rankingSources
    .map(
      (s) =>
        `<li><a class="source-dir-card" href="${escapeHtml(s.homepage)}"><span class="source-dir-head"><span class="source-dir-name">${escapeHtml(s.name)}</span><span class="ext-arrow" aria-hidden="true">&#8599;</span></span><span class="source-dir-measured">${escapeHtml(s.measured)}</span></a></li>`,
    )
    .join("\n");
  return `<section class="section" id="sources" aria-labelledby="sources-title">
<div class="section-head">
<h2 id="sources-title">Connected sources</h2>
<p class="sources-summary">${connectedSourcesHtml()}</p>
</div>
<ul class="source-directory" role="list">
${items}
</ul>
</section>`;
}

export function renderHome(publicOrigin: string, form: LookupFormState = {}): string {
  const host = new URL(publicOrigin).host;
  return layout(
    { title: form.error === undefined ? SITE_NAME : `Check the link · ${SITE_NAME}` },
    `<section class="hero" aria-labelledby="hero-title">
<h1 id="hero-title">See where any GitHub repository ranks.</h1>
<p class="hero-deck">Check public ranking lists, security scores, and curated directories in one place &mdash; every source linked and credited.</p>
${renderLookupForm(form)}
${renderUrlTrick(host)}
</section>
${renderExamples("Try an example")}
${renderHowItWorks()}
${renderSources()}`,
  );
}

/** Error text for a lookup query that is not a recognizable GitHub repository. */
export function lookupErrorMessage(query: string): string {
  const trimmed = query.trim();
  if (trimmed === "") {
    return "Enter a GitHub repository link like https://github.com/owner/repo, or type owner/repo.";
  }
  const shown = trimmed.length > 100 ? `${trimmed.slice(0, 100)}…` : trimmed;
  return `“${shown}” doesn’t look like a GitHub repository. Use a link like https://github.com/owner/repo, or owner/repo.`;
}

/**
 * GitHub answered 404 for a well-formed name (outcome C), or the repository is private. If a
 * ranking source still lists it under this name (decision D6), say so: that listing is stale.
 * `previouslyListedBy`: those sources' names (plain text, escaped here).
 */
export function renderRepoNotFound(
  repo: RepoRef,
  previouslyListedBy: readonly string[] = [],
): string {
  const fullName = `${repo.owner}/${repo.repo}`;
  const listed =
    previouslyListedBy.length === 0
      ? ""
      : `\n<p class="nf-note">Previously listed by ${previouslyListedBy.map((name) => escapeHtml(name)).join(", ")}.</p>`;
  return layout(
    { title: `${fullName} not found · ${SITE_NAME}`, noindex: true },
    `<section class="status-panel nf" aria-labelledby="nf-title">
<p class="status-eyebrow"><span class="tag tag-muted">Error 404</span></p>
<h1 id="nf-title">Not found</h1>
<p class="nf-lede">We couldn’t find <code>${escapeHtml(fullName)}</code> on GitHub. It may be misspelled, private or deleted.</p>${listed}
</section>
<section class="section lookup-section">
${renderLookupForm({ query: fullName, label: "Check the spelling" })}
</section>
${renderExamples("Or try an example")}`,
  );
}

export function renderNotFound(): string {
  return layout(
    { title: `Not found · ${SITE_NAME}`, noindex: true },
    `<section class="status-panel nf" aria-labelledby="nf-title">
<p class="status-eyebrow"><span class="tag tag-muted">Error 404</span></p>
<h1 id="nf-title">Not found</h1>
<p class="nf-lede">That address isn’t a repository path. Use <code>/&lt;owner&gt;/&lt;repo&gt;</code>, or look up a repository below.</p>
<div class="status-actions"><a class="btn btn-line" href="/">Back to ${SITE_NAME}</a></div>
</section>
<section class="section lookup-section">
${renderLookupForm()}
</section>
${renderExamples("Or try an example")}`,
  );
}
