/**
 * Server-rendered repository results page, from a `ResultsPageModel` (src/results/model.ts).
 *
 * Used by the live repo page (model from `buildResultsPage`, src/results/build.ts) and the
 * dev-only previews (src/preview/). Same rules as src/pages.ts: no framework, every
 * interpolated value goes through `escapeHtml`, and nothing the CSP would block (no scripts,
 * no inline styles; the score bar is an SVG with plain attributes). What to highlight, the card
 * order and staleness come from the pure rules in src/results/rules.ts, measured against the
 * model's `generatedAt`. Styles: the "Results page" section of public/styles.css.
 *
 * Layout: every repo page opens with a compact repository header (name, GitHub metadata when
 * available, and quick actions). A ranked page adds a summary strip, an adaptive "At a glance"
 * row when fresh highlights exist, one card per source (with footnote numbers), "See also",
 * a lookup form, and "Sources & licenses" as numbered notes. A page where nothing ranks the
 * repo shows an outcome status panel right below the repository header.
 */
import { githubUrl } from "../github";
import { escapeHtml } from "../html";
import { classify, ranksRepo } from "../outcome";
import { layout, renderLookupForm, SITE_NAME } from "../pages";
import type {
  CardResult,
  Freshness,
  Metric,
  RankedResult,
  ResultsPageModel,
  RepoSummary,
  SeeAlsoLink,
  SourceInfo,
  SourceResult,
  UnrankedResult,
} from "./model";
import {
  cadenceLabel,
  isStaleResult,
  orderResults,
  type OrderedResults,
  selectHighlights,
  staleMessage,
  type Highlight,
} from "./rules";

const LOCALE = "en-US";
const integer = new Intl.NumberFormat(LOCALE, { maximumFractionDigits: 0 });
const compact = new Intl.NumberFormat(LOCALE, { notation: "compact", maximumFractionDigits: 1 });
const decimal = new Intl.NumberFormat(LOCALE, { maximumFractionDigits: 1 });
const percent = new Intl.NumberFormat(LOCALE, { maximumSignificantDigits: 2 });
const dateFormat = new Intl.DateTimeFormat(LOCALE, {
  year: "numeric",
  month: "short",
  day: "numeric",
  timeZone: "UTC",
});

const DAY_MS = 86_400_000;

/** Ranks up to this position get the "Top 3" marker. */
export const TOP_RANK_MARKER_MAX = 3;

/** Anchor id of a source's card. Source ids are URL-safe slugs; escaped anyway. */
function cardId(sourceId: string): string {
  return `source-${sourceId}`;
}

/** Anchor id of a source's note under "Sources & licenses". */
function noteId(sourceId: string): string {
  return `note-${sourceId}`;
}

function formatDate(iso: string): string {
  const time = Date.parse(iso);
  return Number.isNaN(time) ? iso : dateFormat.format(time);
}

/** Start of the UTC calendar day of `iso`, in ms (NaN if unparseable). */
function utcDay(iso: string): number {
  return Math.floor(Date.parse(iso) / DAY_MS) * DAY_MS;
}

/** "today", "1 day ago", "52 days ago", in UTC calendar days; empty if a date is unparseable. */
function formatAge(iso: string, now: string): string {
  const days = Math.round((utcDay(now) - utcDay(iso)) / DAY_MS);
  if (Number.isNaN(days) || days < 0) return "";
  if (days === 0) return "today";
  return days === 1 ? "1 day ago" : `${integer.format(days)} days ago`;
}

/** `<time>` element for an ISO date, shown as "Dec 24, 2026". */
function timeElement(iso: string): string {
  return `<time datetime="${escapeHtml(iso)}">${escapeHtml(formatDate(iso))}</time>`;
}

/**
 * Link to an outside page. URLs may come from source data, so only http(s) URLs become links
 * (escaping alone would not stop `javascript:`); anything else renders as plain text.
 * `suffix` is trusted HTML appended inside the link (e.g. an `aria-hidden` arrow).
 */
function externalLink(href: string, text: string, className?: string, suffix = ""): string {
  const cls = className === undefined ? "" : ` class="${className}"`;
  if (!/^https?:\/\//i.test(href)) return `<span${cls}>${escapeHtml(text)}</span>`;
  return `<a${cls} href="${escapeHtml(href)}">${escapeHtml(text)}${suffix}</a>`;
}

const ARROW_OUT = ` <span aria-hidden="true">&#8599;</span>`;

// ---------- Header and summary ----------

export function renderSampleBanner(): string {
  return `<p class="sample-banner" role="note"><span class="sample-banner-label">Sample data</span> <span>Not real rankings. Every value on this page is made up to preview the design.</span></p>`;
}

function countBy(results: readonly SourceResult[], status: SourceResult["status"]): number {
  return results.filter((r) => r.status === status).length;
}

/** Sources that rank the repo (a position metric, src/outcome.ts `ranksRepo`). */
function countRanking(results: readonly SourceResult[]): number {
  return results.filter(ranksRepo).length;
}

/** Sources with a card that does not rank the repo: they list or score it. */
function listingOnly(results: readonly SourceResult[]): RankedResult[] {
  return results.filter((r): r is RankedResult => r.status === "ranked" && !ranksRepo(r));
}

function renderRepoHead(model: ResultsPageModel, asHeading: boolean): string {
  const repo: RepoSummary = model.repo;
  const fullName = `${repo.owner}/${repo.repo}`;
  const tag = asHeading ? "h1" : "p";
  const title = `<${tag} id="repo-title" class="repo-title"><span class="repo-owner">${escapeHtml(repo.owner)}/</span>${escapeHtml(repo.repo)}</${tag}>`;
  const archived = repo.archived === true ? `\n<span class="tag tag-warning">Archived</span>` : "";
  const description =
    repo.description === undefined ? "" : `\n<p class="deck">${escapeHtml(repo.description)}</p>`;
  const meta: string[] = [];
  if (repo.language !== undefined) {
    meta.push(`<li class="repo-language">${escapeHtml(repo.language)}</li>`);
  }
  if (repo.stars !== undefined) {
    meta.push(
      `<li class="repo-stars"><span aria-hidden="true">&#9733;</span> ${integer.format(repo.stars)} stars</li>`,
    );
  }
  const byline =
    meta.length === 0
      ? ""
      : `\n<ul class="byline" role="list" aria-label="About ${escapeHtml(fullName)}">${meta.join("")}</ul>`;
  const topics =
    repo.topics === undefined || repo.topics.length === 0
      ? ""
      : `\n<ul class="topic-list" role="list" aria-label="Topics">${repo.topics.map((t) => `<li class="topic-chip">${escapeHtml(t)}</li>`).join("")}</ul>`;
  const summaryStrip = asHeading
    ? `\n<div class="summary-strip">\n${renderSummaryLine(model)}\n</div>`
    : "";
  return `<section class="repo-head" aria-labelledby="repo-title">
<div class="repo-head-top">
<div class="repo-head-title-group">
${title}${archived}
</div>
<div class="repo-actions">
${externalLink(repo.url ?? githubUrl(repo), "View on GitHub", "btn btn-line", ARROW_OUT)}<a class="btn btn-line" href="#q">Look up another <span aria-hidden="true">&darr;</span></a>
</div>
</div>${description}${byline}${topics}${summaryStrip}
</section>`;
}

function renderSummaryLine(model: ResultsPageModel): string {
  const total = model.results.length;
  const ranked = countRanking(model.results);
  const parts = [
    `Ranked in <strong>${integer.format(ranked)}</strong> of ${integer.format(total)} ${total === 1 ? "source" : "sources"}`,
  ];
  const listed = listingOnly(model.results).length;
  if (listed > 0)
    parts.push(
      `${integer.format(listed)} ${listed === 1 ? "lists or scores" : "list or score"} it`,
    );
  const unranked = countBy(model.results, "unranked");
  const pending = countBy(model.results, "pending");
  const errors = countBy(model.results, "error");
  if (unranked > 0) parts.push(`${integer.format(unranked)} not ranked`);
  if (pending > 0) parts.push(`${integer.format(pending)} still checking`);
  if (errors > 0) parts.push(`${integer.format(errors)} unavailable`);
  const note =
    model.coverageNote === undefined
      ? ""
      : `\n<p class="summary-line summary-coverage">${escapeHtml(model.coverageNote)}</p>`;
  return `<p class="summary-line">${parts.join(" &middot; ")} &middot; checked ${timeElement(model.generatedAt)}</p>${note}`;
}

/** The small-caps kind above a figure: the first rank figure is the page's best rank. */
function figureKind(metric: Metric, firstRank: boolean): string {
  switch (metric.kind) {
    case "rank":
      return firstRank ? "Best rank" : "Rank";
    case "percentile":
      return "Percentile";
    case "membership":
      return "Lists";
    case "score":
      return "Score";
    case "count":
      return "Count";
  }
}

function renderHighlights(highlights: readonly Highlight[]): string {
  const firstRank = highlights.findIndex((h) => h.metric.kind === "rank");
  const items = highlights.map((h, i) => {
    const { value, label, extra } = metricParts(h.metric);
    return `<li><a class="figure" href="#${escapeHtml(cardId(h.sourceId))}"><span class="figure-kind">${figureKind(h.metric, i === firstRank)}</span><span class="figure-value">${value}</span><span class="figure-label">${label}</span>${extra}<span class="figure-source">${escapeHtml(h.sourceName)} <span class="figure-jump" aria-hidden="true">&darr;</span></span></a></li>`;
  });
  return `<ul class="figures" role="list">\n${items.join("\n")}\n</ul>`;
}

function renderSummary(model: ResultsPageModel): string {
  const highlights = selectHighlights(model.results, model.generatedAt);
  if (highlights.length === 0) return "";
  return `<section class="glance" aria-labelledby="summary-title">
<h2 id="summary-title" class="section-kicker">At a glance</h2>
${renderHighlights(highlights)}
</section>`;
}

// ---------- Metrics ----------

/** Score bar: an SVG sized by attributes, so it needs no inline style under the CSP. */
function scoreBar(value: number, max: number): string {
  const width = Math.max(0, Math.min(100, (value / max) * 100));
  return `<span class="rule-bar"><svg viewBox="0 0 100 6" preserveAspectRatio="none" aria-hidden="true" focusable="false"><rect class="rule-bar-track" width="100" height="6" rx="3"/><rect class="rule-bar-fill" width="${decimal.format(width)}" height="6" rx="3"/></svg></span>`;
}

/** A metric's value and label as HTML (already escaped), shared by entries and figures. */
interface MetricParts {
  readonly value: string;
  readonly label: string;
  /** Extra markup under the label (the score bar). */
  readonly extra: string;
}

function metricParts(metric: Metric): MetricParts {
  switch (metric.kind) {
    case "rank": {
      const label =
        metric.outOf === undefined
          ? metric.scope.label
          : `of ${integer.format(metric.outOf)} · ${metric.scope.label}`;
      return {
        value: `<span class="metric-hash">#</span>${integer.format(metric.rank)}`,
        label: escapeHtml(label),
        extra: "",
      };
    }
    case "percentile":
      return {
        value: `Top ${escapeHtml(percent.format(metric.topPercent))}%`,
        label: `by ${escapeHtml(metric.basis)} · ${escapeHtml(metric.scope.label)}`,
        extra: "",
      };
    case "score": {
      const max =
        metric.max === undefined
          ? ""
          : `<span class="metric-max"> / ${escapeHtml(decimal.format(metric.max))}</span>`;
      const scope = metric.scope === undefined ? "" : ` · ${escapeHtml(metric.scope.label)}`;
      return {
        value: `${escapeHtml(decimal.format(metric.value))}${max}`,
        label: `${escapeHtml(metric.label)}${scope}`,
        extra: metric.max === undefined ? "" : scoreBar(metric.value, metric.max),
      };
    }
    case "membership":
      return metric.presence === undefined
        ? { value: integer.format(metric.count), label: escapeHtml(metric.noun), extra: "" }
        : { value: "Listed", label: escapeHtml(metric.presence), extra: "" };
    case "count":
      return {
        value: escapeHtml(compact.format(metric.value)),
        label: escapeHtml(metric.label),
        extra: "",
      };
  }
}

/** Whether a metric is a position in the top three (it gets the "Top 3" marker). */
export function isTopRank(metric: Metric): boolean {
  return metric.kind === "rank" && metric.rank >= 1 && metric.rank <= TOP_RANK_MARKER_MAX;
}

function renderMetric(metric: Metric): string {
  const { value, label, extra } = metricParts(metric);
  const top = isTopRank(metric);
  const marker = top ? ` <span class="top-marker">Top 3</span>` : "";
  const presence = metric.kind === "membership" && metric.presence !== undefined;
  return `<li class="metric metric-${metric.kind}${presence ? " metric-presence" : ""}${top ? " metric-top" : ""}"><span class="metric-value">${value}</span><span class="metric-label">${label}${marker}</span>${extra}</li>`;
}

/** The largest lists and the categories, under the metrics, for membership metrics. */
function renderMembershipDetails(metrics: readonly Metric[]): string {
  return metrics
    .map((m) => {
      if (m.kind !== "membership") return "";
      const items =
        m.items.length === 0
          ? ""
          : `<p class="detail-label smallcaps">${m.presence === undefined ? `Largest ${escapeHtml(m.noun)}` : "Including"}</p>
<ul class="list-items" role="list">${m.items
              .map((item) => {
                const name =
                  item.url === undefined
                    ? `<span class="list-item-name">${escapeHtml(item.name)}</span>`
                    : externalLink(item.url, item.name, "list-item-name");
                const detail =
                  item.detail === undefined
                    ? ""
                    : `<span class="list-item-detail">${escapeHtml(item.detail)}</span>`;
                return `<li>${name}${detail}</li>`;
              })
              .join("")}</ul>`;
      const categories =
        m.categories === undefined || m.categories.length === 0
          ? ""
          : `<p class="detail-label smallcaps">Listed under</p>
<p class="category-list">${m.categories.map((c) => escapeHtml(c)).join(", ")}</p>`;
      return items === "" && categories === ""
        ? ""
        : `\n<div class="membership-details">${items}${categories}</div>`;
    })
    .join("");
}

// ---------- Credits ----------

/** The credit line a source needs, if any. Sources with no stated license are always credited. */
function attributionText(source: SourceInfo): string | undefined {
  if (source.attribution !== undefined) return source.attribution;
  return source.license.kind === "not-stated" ? `Data from ${source.name}` : undefined;
}

/** "License: CC BY-SA 4.0", "Computed by ... · GitHub Terms of Service" or "License not stated". */
function licenseHtml(source: SourceInfo): string {
  const license = source.license;
  switch (license.kind) {
    case "license":
      return `License: ${license.url === undefined ? escapeHtml(license.name) : externalLink(license.url, license.name)}`;
    case "computed":
      return `${escapeHtml(license.text)} &middot; ${externalLink(license.terms.url, license.terms.name)}`;
    case "not-stated":
      return "License not stated";
  }
}

/** Per-card credit: the attribution (if any) and the license or terms. */
function renderCredit(source: SourceInfo): string {
  const attribution = attributionText(source);
  if (
    source.license.kind === "license" &&
    attribution !== undefined &&
    source.license.name !== "" &&
    attribution.includes(source.license.name)
  ) {
    const link =
      source.license.url === undefined
        ? ""
        : ` &middot; ${externalLink(source.license.url, "License terms")}`;
    return `<span class="credit">${escapeHtml(attribution)}${link}</span>`;
  }
  const credit = attribution === undefined ? "" : `${escapeHtml(attribution)} &middot; `;
  return `<span class="credit">${credit}${licenseHtml(source)}</span>`;
}

function creditFact(term: string, value: string): string {
  return `<div><dt>${term}</dt><dd>${value}</dd></div>`;
}

/** The license (or, for computed data, the terms) row of a "Sources & licenses" note. */
function licenseFact(source: SourceInfo): string {
  const license = source.license;
  switch (license.kind) {
    case "license":
      return creditFact(
        "License",
        license.url === undefined
          ? escapeHtml(license.name)
          : externalLink(license.url, license.name),
      );
    case "computed":
      return creditFact(
        "Terms",
        `${escapeHtml(license.text)}. Not a data license: see the ${externalLink(license.terms.url, license.terms.name)}.`,
      );
    case "not-stated":
      return creditFact("License", "License not stated");
  }
}

/** The sources on the page, in page order, each once: the order of the numbered notes. */
function uniqueSources(results: readonly SourceResult[]): SourceResult[] {
  const seen = new Set<string>();
  const unique: SourceResult[] = [];
  for (const r of results) {
    if (seen.has(r.source.id)) continue;
    seen.add(r.source.id);
    unique.push(r);
  }
  return unique;
}

/** Note number (1-based) of every source on the page, by source id. */
type NoteNumbers = ReadonlyMap<string, number>;

/**
 * Credit for the repository details GitHub provides on a verified page (that the repo exists,
 * its name, description, stars, archived state). Same wording as computed GitHub data:
 * GitHub's API terms, never a data license.
 */
export const GITHUB_DATA_NOTE: { readonly source: SourceInfo; readonly measured: string } = {
  source: {
    id: "github",
    name: "GitHub",
    homepage: "https://github.com/",
    license: {
      kind: "computed",
      text: "Repository details from GitHub API data",
      terms: {
        name: "GitHub Terms of Service",
        url: "https://docs.github.com/en/site-policy/github-terms/github-terms-of-service",
      },
    },
  },
  measured: "Repository details: that it exists, its name, description, stars and archived status",
};

function renderSourceNote(
  { source, measured }: { readonly source: SourceInfo; readonly measured: string },
  n: number,
  hasCard: boolean,
): string {
  const attribution = attributionText(source);
  // Computed data already credits itself in its terms row.
  const credit =
    attribution !== undefined
      ? creditFact("Attribution", escapeHtml(attribution))
      : source.license.kind === "computed"
        ? ""
        : creditFact("Attribution", "None required");
  // Back to the entry whose footnote points here (sources without an entry have no footnote).
  const back = hasCard
    ? `<a class="note-back" href="#${escapeHtml(cardId(source.id))}"><span aria-hidden="true">&#8617;</span><span class="visually-hidden">Back to the ${escapeHtml(source.name)} entry</span></a>`
    : "";
  return `<li class="source-note" id="${escapeHtml(noteId(source.id))}">
<span class="note-margin"><span class="note-number">${integer.format(n)}</span>${back}</span>
<div class="note-body">
<h3 class="note-name">${externalLink(source.homepage, source.name)}</h3>
<dl class="note-facts">${creditFact("Provides", escapeHtml(measured))}${licenseFact(source)}${credit}</dl>
</div>
</li>`;
}

/**
 * "Sources & licenses": every source on the page, in page order, each once, numbered; then
 * GitHub, when the page shows what GitHub said about the repository.
 */
function renderSourcesSection(
  unique: readonly SourceResult[],
  numbers: NoteNumbers,
  withCards: ReadonlySet<string>,
  github: boolean,
): string {
  if (unique.length === 0 && !github) return "";
  const githubNote = github
    ? `\n${renderSourceNote(GITHUB_DATA_NOTE, unique.length + 1, false)}`
    : "";
  return `<section class="section sources-section" id="sources-licenses" aria-labelledby="sources-title">
<div class="section-head">
<h2 id="sources-title">Sources &amp; licenses</h2>
<p class="sources-intro">Every source on this page, what it provides and the terms its data comes under.</p>
</div>
<ol class="source-notes" role="list">
${unique.map((r) => renderSourceNote(r, numbers.get(r.source.id) ?? 0, withCards.has(r.source.id))).join("\n")}${githubNote}
</ol>
</section>`;
}

// ---------- Cards ----------

function renderFreshness(
  freshness: Freshness,
  source: SourceInfo,
  now: string,
  stale: boolean,
): string {
  const age = formatAge(freshness.asOf, now);
  const cadence =
    source.cadence === undefined
      ? ""
      : ` &middot; updated ${escapeHtml(cadenceLabel(source.cadence))}`;
  return `<span class="freshness${stale ? " freshness-stale" : ""}">As of ${timeElement(freshness.asOf)}${age === "" ? "" : ` (${escapeHtml(age)})`}${cadence}</span>`;
}

const STATUS_TAGS: Readonly<Record<SourceResult["status"], string>> = {
  ranked: "",
  unranked: `<span class="tag tag-muted">Not listed</span>`,
  error: `<span class="tag tag-danger">Unavailable</span>`,
  pending: `<span class="tag tag-muted">Checking</span>`,
};

/** The footnote after a source's name: its number under "Sources & licenses". */
function footnote(sourceId: string, n: number | undefined): string {
  if (n === undefined) return "";
  return `<a class="fn" href="#${escapeHtml(noteId(sourceId))}"><span class="visually-hidden">Sources &amp; licenses, note </span>${integer.format(n)}</a>`;
}

/** The header-left of an entry: name, footnote, what it measures, and state/role tags. */
function renderEntrySide(
  result: CardResult,
  headingId: string,
  n: number | undefined,
  stale: boolean,
): string {
  const roleTag =
    result.status === "ranked" && !ranksRepo(result)
      ? `<span class="tag tag-info">${result.metrics.some((m) => m.kind === "score") ? "Score" : "Listed"}</span>`
      : "";
  const tags = `${STATUS_TAGS[result.status]}${roleTag}${stale ? `<span class="tag tag-warning">Stale data</span>` : ""}`;
  return `<div class="entry-side">
<h3 class="entry-name"><span id="${escapeHtml(headingId)}">${externalLink(result.source.homepage, result.source.name)}</span>${footnote(result.source.id, n)}</h3>
<p class="entry-measured">${escapeHtml(result.measured)}</p>${tags === "" ? "" : `\n<p class="entry-tags">${tags}</p>`}
</div>`;
}

function renderRankedBody(result: RankedResult, now: string, stale: boolean): string {
  const staleNote =
    stale && result.source.cadence !== undefined
      ? `\n<p class="aside result-stale-note">${escapeHtml(staleMessage(result.freshness.asOf, result.source.cadence, now))} The position may have changed.</p>`
      : "";
  const note =
    result.note === undefined
      ? ""
      : `\n<p class="aside result-note">${escapeHtml(result.note)}</p>`;
  return `<ul class="metrics" role="list">
${result.metrics.map(renderMetric).join("\n")}
</ul>${renderMembershipDetails(result.metrics)}${staleNote}${note}`;
}

function renderCardBody(
  result: CardResult,
  now: string,
  stale: boolean,
  hasOtherAnswers: boolean,
): string {
  switch (result.status) {
    case "ranked":
      return renderRankedBody(result, now, stale);
    case "error": {
      const unaffected = hasOtherAnswers
        ? "Other sources on this page are unaffected."
        : "Try again in a moment.";
      return `<p class="result-message result-message-error">${escapeHtml(result.message)}</p>
<p class="result-message-aside">${unaffected}</p>`;
    }
    case "pending": {
      const note =
        result.note === undefined
          ? ""
          : `\n<p class="result-message">${escapeHtml(result.note)}</p>`;
      return `<div class="skeleton" aria-hidden="true"><span class="skeleton-line"></span><span class="skeleton-line"></span><span class="skeleton-line"></span></div>
<p class="visually-hidden">Still checking this source.</p>${note}`;
    }
  }
}

function renderCard(
  result: CardResult,
  now: string,
  hasOtherAnswers: boolean,
  numbers: NoteNumbers,
): string {
  const id = cardId(result.source.id);
  const headingId = `${id}-name`;
  const stale = isStaleResult(result, now);
  const busy = result.status === "pending" ? ` aria-busy="true"` : "";
  const meta =
    result.status === "ranked"
      ? `${renderFreshness(result.freshness, result.source, now, stale)}${renderCredit(result.source)}`
      : renderCredit(result.source);
  const entryLink =
    result.status === "ranked" && result.entryUrl !== undefined
      ? `\n${externalLink(result.entryUrl, `View on ${result.source.name}`, "result-entry", ARROW_OUT)}`
      : "";
  return `<li><article class="entry result-card result-${result.status}${stale ? " result-stale" : ""}" id="${escapeHtml(id)}" aria-labelledby="${escapeHtml(headingId)}"${busy}>
<div class="entry-top">
${renderEntrySide(result, headingId, numbers.get(result.source.id), stale)}${entryLink}
</div>
<div class="entry-body">
${renderCardBody(result, now, stale, hasOtherAnswers)}
</div>
<div class="entry-footer">
<p class="entry-meta">${meta}</p>
</div>
</article></li>`;
}

/** When the not-listed sources were checked: one date if they share it, else one per source. */
function renderCheckedLine(unranked: readonly UnrankedResult[], now: string): string {
  const dated = unranked.flatMap((r) =>
    r.freshness !== undefined ? [{ name: r.source.name, asOf: r.freshness.asOf }] : [],
  );
  if (dated.length === 0) return "";
  const days = new Set(dated.map((d) => formatDate(d.asOf)));
  const [first] = dated;
  if (days.size === 1 && first !== undefined) {
    const age = formatAge(first.asOf, now);
    return `\n<p class="not-listed-checked">Checked ${timeElement(first.asOf)}${age === "" ? "" : ` (${escapeHtml(age)})`}</p>`;
  }
  return `\n<p class="not-listed-checked">Checked: ${dated.map((d) => `${escapeHtml(d.name)} ${timeElement(d.asOf)}`).join(" &middot; ")}</p>`;
}

/** All not-ranked sources as one compact line: "Not listed in: A, B, C". */
function renderNotListed(unranked: readonly UnrankedResult[], now: string): string {
  if (unranked.length === 0) return "";
  const names = unranked.map((r) => externalLink(r.source.homepage, r.source.name)).join(", ");
  return `<li><article class="entry not-listed" aria-labelledby="not-listed-title">
<div class="entry-side">
<p class="entry-tags">${STATUS_TAGS.unranked}</p>
</div>
<div class="entry-body">
<p class="not-listed-line"><span id="not-listed-title" class="not-listed-label">Not listed in:</span> ${names}</p>${renderCheckedLine(unranked, now)}
</div>
</article></li>`;
}

/** The headline of a page where every source answered and none ranks the repo (decision D1). */
export const NOT_RANKED_HEADLINE = "Sorry, this repository has not been ranked yet.";

/** The headline as markup: the same words, with the closing "yet" set in the accent italic. */
const NOT_RANKED_HEADLINE_HTML = "Sorry, this repository has not been ranked <em>yet</em>.";

/** "Rising Repos (checked Dec 26, 2026)", or the bare name when the check time is unknown. */
function checkedSource(result: UnrankedResult): string {
  const name = escapeHtml(result.source.name);
  return result.freshness === undefined
    ? name
    : `${name} (checked ${timeElement(result.freshness.asOf)})`;
}

/**
 * Every source answered and none ranks the repo: the "Sorry" headline, the sources checked
 * with dates, why that is normal, and a link to the repo on GitHub. Until GitHub confirms the
 * repo exists (`verified`), it says so instead of implying a typo is a real repository (D2).
 */
function renderNotRanked(model: ResultsPageModel, unranked: readonly UnrankedResult[]): string {
  const fullName = `${model.repo.owner}/${model.repo.repo}`;
  const count = unranked.length;
  const sources = `${integer.format(count)} ${count === 1 ? "source" : "sources"}`;
  const unconfirmed =
    model.repo.verified === true
      ? ""
      : `\n<p class="empty-state-unconfirmed">We haven’t confirmed that github.com/${escapeHtml(fullName)} exists; check the spelling if you expected a page.</p>`;
  const listing = listingOnly(model.results);
  const listed =
    listing.length === 0
      ? ""
      : `\n<p class="empty-state-listed">${listing.length === 1 ? "One more source lists or scores it" : `${integer.format(listing.length)} more sources list or score it`} without ranking it: ${listing.map((r) => escapeHtml(r.source.name)).join(", ")}. <a href="#results">See below <span aria-hidden="true">&darr;</span></a></p>`;
  return `<section class="outcome empty-state empty-state-not-ranked" aria-labelledby="outcome-title">
<h1 id="outcome-title" class="empty-state-title">${NOT_RANKED_HEADLINE_HTML}</h1>
<div class="outcome-body">
<p class="empty-state-checked">${count === 0 ? "None of the sources we checked ranks it." : `We checked ${sources}: ${unranked.map(checkedSource).join(", ")}.`} Most rankings cover only the top few hundred or thousand repositories, so this is normal for smaller or newer projects.</p>${listed}${unconfirmed}
</div>
<p class="outcome-actions empty-state-github">${externalLink(githubUrl(model.repo), `View ${fullName} on GitHub`, "btn", ARROW_OUT)}<a class="btn btn-line" href="#q">Look up another <span aria-hidden="true">&darr;</span></a></p>
</section>`;
}

/** Nothing ranks the repo but not every source answered: never say "not ranked" then (B″). */
function renderUnavailable(model: ResultsPageModel, ordered: OrderedResults): string {
  const fullName = `${model.repo.owner}/${model.repo.repo}`;
  const total = model.results.length;
  const text =
    total === 0
      ? "No ranking sources were checked."
      : ordered.unranked.length + listingOnly(model.results).length > 0
        ? "Not every source could be checked right now, so this is not a final answer yet."
        : total === 1
          ? "The only source could not be checked right now, so this says nothing about the repository yet."
          : "None of the sources could be checked right now, so this says nothing about the repository yet.";
  return `<section class="outcome empty-state empty-state-unavailable" aria-labelledby="outcome-title">
<h1 id="outcome-title" class="empty-state-title">${escapeHtml(fullName)} couldn’t be checked right now.</h1>
<div class="outcome-body">
<p>${text}</p>
</div>
<p class="outcome-actions"><a class="btn" href="${escapeHtml(`/${model.repo.owner}/${model.repo.repo}`)}">Try again</a>${externalLink(githubUrl(model.repo), `View ${fullName} on GitHub`, "btn btn-line", ARROW_OUT)}<a class="btn btn-line" href="#q">Look up another <span aria-hidden="true">&darr;</span></a></p>
</section>`;
}

/**
 * The entries, one per source with a card, then the not-listed line. On a page without a
 * ranking there is no "At a glance": its summary lines (`summary`) head this section instead.
 */
function renderResults(
  model: ResultsPageModel,
  ordered: OrderedResults,
  numbers: NoteNumbers,
  summary?: string,
): string {
  const now = model.generatedAt;
  const anyRanked = [...ordered.ranked, ...ordered.stale].some(ranksRepo);
  const hasOtherAnswers = model.results.some(
    (r) => r.status === "ranked" || r.status === "unranked",
  );
  const cards = [...ordered.ranked, ...ordered.stale, ...ordered.other].map((r) =>
    renderCard(r, now, hasOtherAnswers, numbers),
  );
  const notListed = renderNotListed(ordered.unranked, now);
  if (notListed !== "") cards.push(notListed);
  if (cards.length === 0 && summary === undefined) return "";
  const footnotes =
    ordered.ranked.length + ordered.stale.length + ordered.other.length > 0
      ? `\n<p>${anyRanked ? "Best position first. " : ""}The number after each source points to its note under Sources &amp; licenses.</p>`
      : "";
  const intro =
    summary === undefined
      ? footnotes
      : `\n<div class="section-intro">\n${summary}${footnotes}\n</div>`;
  const list =
    cards.length === 0 ? "" : `\n<ol class="entries" role="list">\n${cards.join("\n")}\n</ol>`;
  return `<section class="section results-section" id="results" aria-labelledby="results-title">
<div class="section-head">
<h2 id="results-title">${anyRanked ? "Rankings by source" : "Sources checked"}</h2>${intro}
</div>${list}
</section>`;
}

/**
 * "See also": links that exist for every repository (src/results/see-also.ts). Plain links,
 * worded as pointers: nothing behind them was checked.
 */
function renderSeeAlso(links: readonly SeeAlsoLink[] | undefined): string {
  if (links === undefined || links.length === 0) return "";
  const items = links.map(
    (link) =>
      `<li>${externalLink(link.url, link.name, "see-also-name", ARROW_OUT)}<span class="list-item-detail">${escapeHtml(link.note)}</span></li>`,
  );
  return `\n<section class="section see-also" aria-labelledby="see-also-title">
<div class="section-head">
<h2 id="see-also-title">See also</h2>
<p>Pages every repository has. They are pointers, not rankings: Git Ranking did not check them.</p>
</div>
<div class="section-body">
<ul class="list-items see-also-list" role="list">
${items.join("\n")}
</ul>
</div>
</section>`;
}

/** Page-level options the live repo page sets from its outcome (src/outcome.ts). */
export interface ResultsPageOptions {
  /** Absolute canonical URL (ranked pages). */
  readonly canonicalUrl?: string;
  /** Ask search engines not to index the page. Sample pages are never indexable. */
  readonly noindex?: boolean;
}

/** Full results page for one repository. Pure: "now" is the model's `generatedAt`. */
export function renderResultsPage(
  model: ResultsPageModel,
  { canonicalUrl, noindex = false }: ResultsPageOptions = {},
): string {
  const fullName = `${model.repo.owner}/${model.repo.repo}`;
  const banner = model.sample ? `${renderSampleBanner()}\n` : "";
  const ordered = orderResults(model.results, model.generatedAt);
  const unique = uniqueSources([
    ...ordered.ranked,
    ...ordered.stale,
    ...ordered.other,
    ...ordered.unranked,
  ]);
  const numbers: NoteNumbers = new Map(unique.map((r, i) => [r.source.id, i + 1]));
  const withCards = new Set(
    [...ordered.ranked, ...ordered.stale, ...ordered.other].map((r) => r.source.id),
  );
  const { outcome } = classify(model.results);
  const head =
    outcome === "ranked"
      ? renderRepoHead(model, true)
      : `${renderRepoHead(model, false)}\n${
          outcome === "unavailable"
            ? renderUnavailable(model, ordered)
            : renderNotRanked(model, ordered.unranked)
        }`;
  const summary = outcome === "ranked" ? renderSummary(model) : "";
  const results =
    outcome === "ranked"
      ? renderResults(model, ordered, numbers)
      : renderResults(model, ordered, numbers, renderSummaryLine(model));
  const bodySections = [
    ...(summary === "" ? [] : [summary]),
    ...(results === "" ? [] : [results]),
  ].join("\n");
  const lookup = `\n<section class="section lookup-section">\n${renderLookupForm({ label: "Look up another repository" })}\n</section>`;
  const sources = renderSourcesSection(
    unique,
    numbers,
    withCards,
    model.repo.verified === true && !model.sample,
  );
  return layout(
    {
      title: `${model.sample ? "Sample · " : ""}${fullName} · ${SITE_NAME}`,
      description: `Where ${fullName} ranks across the web.`,
      noindex: model.sample || noindex,
      ...(canonicalUrl === undefined || model.sample ? {} : { canonicalUrl }),
    },
    `${banner}${head}${bodySections === "" ? "" : `\n${bodySections}`}${renderSeeAlso(model.seeAlso)}${lookup}${sources === "" ? "" : `\n${sources}`}`,
  );
}
