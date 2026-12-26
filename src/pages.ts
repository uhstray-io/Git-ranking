/**
 * Server-rendered HTML pages. Deliberately framework-free: the UI approach is
 * an open decision (see docs/architecture.md). Every interpolated value must
 * go through `escapeHtml`.
 *
 * Look: "Broadsheet" (editorial: Fraunces headlines, IBM Plex Sans text, IBM Plex Mono for
 * paths, one vermilion accent, light and dark). Styling lives in public/styles.css, fonts are
 * self-hosted WOFF2 files at the top level of public/. Pages share `layout()` (masthead,
 * footer) and a small set of classes (`wrap`, `section`, `section-head`, `smallcaps`, `btn`,
 * `tag`, ...) that the repo results page (src/results/render.ts) reuses.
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
export const STYLES_VERSION = "broadsheet-3";

/** The stylesheet URL every page links. */
export const STYLESHEET_HREF = `/styles.css?v=${STYLES_VERSION}`;

/**
 * Fonts preloaded on every page: the two files almost every page paints first (Fraunces
 * upright for headlines, IBM Plex Sans for text). The rest load on demand through @font-face.
 * Paths must match the `url()`s in public/styles.css exactly, or the preload is wasted.
 */
export const PRELOADED_FONTS: readonly string[] = [
  "/fraunces-latin-var.woff2",
  "/ibm-plex-sans-latin-var.woff2",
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

/** The brand mark: a vermilion square with a numero sign. Decorative; the wordmark names it. */
const MARK_SVG = `<svg class="brand-mark" viewBox="0 0 30 30" width="30" height="30" aria-hidden="true" focusable="false"><rect class="brand-mark-box" width="30" height="30"/><text class="brand-mark-num" x="15" y="22" text-anchor="middle">&#8470;</text></svg>`;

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
<a class="nav-live" href="${SOURCES_HREF}"><span class="live-long">${escapeHtml(live.long)}</span><span class="live-short">${escapeHtml(live.short)}</span></a>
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
<meta name="theme-color" media="(prefers-color-scheme: light)" content="#faf8f4">
<meta name="theme-color" media="(prefers-color-scheme: dark)" content="#131211">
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
<div>${brand()}</div>
<p class="footer-about"><strong>About ${SITE_NAME}.</strong> An independent project that will gather where a GitHub repository appears on public ranking sites and lists, and credit each one. More ranking sources are coming soon.</p>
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
  return `${escapeHtml(host.slice(0, at))}<span class="${className}">${escapeHtml(word)}</span>${escapeHtml(host.slice(at + word.length))}`;
}

/**
 * The URL trick as a proofreader's correction: "hub" struck through in github.com, "ranking"
 * written above it with a caret, and the result underneath. The drawn line is decorative
 * (`aria-hidden`); the group's label says the same in words.
 */
function renderProof(host: string): string {
  return `<div class="proof" role="group" aria-label="Change github.com/owner/repo to ${escapeHtml(host)}/owner/repo">
<p class="proof-label smallcaps">One edit to any repository address</p>
<p class="proof-line" aria-hidden="true">git<del>hub</del><ins>ranking</ins><svg class="caret" viewBox="0 0 14 10" aria-hidden="true" focusable="false"><path d="M1 9 7 1l6 8"/></svg>.com/owner/repo</p>
<p class="proof-result">reads as <b>${highlightIn(host, "ranking", "swap-in")}/owner/repo</b></p>
</div>`;
}

export interface LookupFormState {
  /** What the visitor submitted, echoed back into the input. */
  readonly query?: string;
  /** Inline error shown under the input. Plain text; escaped here. */
  readonly error?: string;
  /** The form's visible label (a serif heading-sized label on the left). */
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
<div class="lookup-field">
<div class="lookup-row">
<input class="lookup-input" id="q" name="${LOOKUP_PARAM}" type="text" inputmode="url" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" required placeholder="https://github.com/owner/repo" value="${escapeHtml(query.slice(0, MAX_ECHO_LENGTH))}" aria-describedby="${describedBy}"${invalid}>
<button class="btn" type="submit">Show rankings <span aria-hidden="true">&rarr;</span></button>
</div>${errorHtml}
<p id="q-hint" class="hint">Paste a link like <code>https://github.com/owner/repo</code>, or type <code>owner/repo</code>.</p>
</div>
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

/** The examples as a two-column index with dotted leaders. */
function renderExamples(title: string): string {
  const items = EXAMPLE_REPOS.map((ex) => {
    const path = `/${ex.owner}/${ex.repo}`;
    return `<li><a href="${escapeHtml(path)}"><span class="index-name"><span class="index-owner">${escapeHtml(ex.owner)}/</span>${escapeHtml(ex.repo)}</span><span class="index-lang">${escapeHtml(ex.language)}</span></a></li>`;
  }).join("\n");
  return `<section class="section" aria-labelledby="examples-title">
<div class="section-head">
<h2 id="examples-title">${escapeHtml(title)}</h2>
<p>Six well-known repositories, one per language.</p>
</div>
<div class="section-body">
<ul class="index" role="list">
${items}
</ul>
</div>
</section>`;
}

function renderHowItWorks(): string {
  return `<section class="section" id="how" aria-labelledby="how-title">
<div class="section-head">
<h2 id="how-title">How it works</h2>
<p>Three steps, and a credit line for every number.</p>
</div>
<div class="section-body">
<div>
<ol class="steps" role="list">
<li class="step">
<span class="step-n" aria-hidden="true">1.</span>
<h3>Swap the address</h3>
<p>Change <strong>hub</strong> to <strong>ranking</strong> in a GitHub repository URL, or paste the link above.</p>
</li>
<li class="step">
<span class="step-n" aria-hidden="true">2.</span>
<h3>We check ranking sites</h3>
<p>Git Ranking will look the repository up on external sites and lists that rank GitHub projects.</p>
</li>
<li class="step">
<span class="step-n" aria-hidden="true">3.</span>
<h3>See each rank, credited</h3>
<p>Every position will name and link the site that published it, so you can check the source.</p>
</li>
</ol>
<div class="dispatch" id="sources">
<h3 class="smallcaps">Sources</h3>
<p>${connectedSourcesHtml()}</p>
</div>
</div>
</div>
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

export function renderHome(publicOrigin: string, form: LookupFormState = {}): string {
  const host = new URL(publicOrigin).host;
  return layout(
    { title: form.error === undefined ? SITE_NAME : `Check the link · ${SITE_NAME}` },
    `<section class="hero" aria-labelledby="hero-title">
<p class="hero-kicker smallcaps">Rankings for any GitHub repository, credited</p>
<h1 id="hero-title">Where a repository <em>stands</em>, across the web.</h1>
<p class="hero-deck">${escapeHtml(TAGLINE)}</p>
${renderProof(host)}
</section>
${renderLookupForm(form)}
${renderExamples("Try an example")}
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
    `<section class="nf" aria-labelledby="nf-title">
<p class="nf-code" aria-hidden="true">404</p>
<div class="nf-text">
<p class="smallcaps">Error 404</p>
<h1 id="nf-title">Not found</h1>
<p class="nf-lede">We couldn’t find <code>${escapeHtml(fullName)}</code> on GitHub. It may be misspelled, private or deleted.</p>${listed}
</div>
</section>
${renderLookupForm({ query: fullName, label: "Check the spelling" })}
${renderExamples("Or try an example")}`,
  );
}

export function renderNotFound(): string {
  return layout(
    { title: `Not found · ${SITE_NAME}`, noindex: true },
    `<section class="nf" aria-labelledby="nf-title">
<p class="nf-code" aria-hidden="true">404</p>
<div class="nf-text">
<p class="smallcaps">Error 404</p>
<h1 id="nf-title">Not found</h1>
<p class="nf-lede">Expected a path like <code>/&lt;owner&gt;/&lt;repo&gt;</code>. <a href="/">Back to ${SITE_NAME}</a></p>
</div>
</section>
${renderLookupForm()}
${renderExamples("Or try an example")}`,
  );
}
