/**
 * Server-rendered repository results page, from a `ResultsPageModel` (src/results/model.ts).
 *
 * Used by the live repo page (model from `buildResultsPage`, src/results/build.ts) and the
 * dev-only previews (src/preview/). Same rules as src/pages.ts: no framework, every
 * interpolated value goes through `escapeHtml`, and nothing the CSP would block (no scripts,
 * no inline styles; the score bar is an SVG with plain attributes). What to highlight, the card
 * order and staleness come from the pure rules in src/results/rules.ts, measured against the
 * model's `generatedAt`. Styles: the "Results page" section of public/styles.css.
 */
import { githubUrl } from "../github";
import { escapeHtml } from "../html";
import { classify } from "../outcome";
import { layout, SITE_NAME } from "../pages";
import type {
  CardResult,
  Freshness,
  Metric,
  RankedResult,
  ResultsPageModel,
  RepoSummary,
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

/** Anchor id of a source's card. Source ids are URL-safe slugs; escaped anyway. */
function cardId(sourceId: string): string {
  return `source-${sourceId}`;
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
 */
function externalLink(href: string, text: string, className?: string): string {
  const cls = className === undefined ? "" : ` class="${className}"`;
  if (!/^https?:\/\//i.test(href)) return `<span${cls}>${escapeHtml(text)}</span>`;
  return `<a${cls} href="${escapeHtml(href)}">${escapeHtml(text)}</a>`;
}

// ---------- Header and summary ----------

export function renderSampleBanner(): string {
  return `<p class="sample-banner" role="note"><span class="badge badge-sample">Sample data</span> <span>Not real rankings. Every value on this page is made up to preview the design.</span></p>`;
}

function renderRepoHead(repo: RepoSummary): string {
  const fullName = `${repo.owner}/${repo.repo}`;
  const meta: string[] = [];
  if (repo.language !== undefined) {
    meta.push(`<li><span class="tag">${escapeHtml(repo.language)}</span></li>`);
  }
  if (repo.stars !== undefined) {
    meta.push(
      `<li class="repo-stars"><span aria-hidden="true">&#9733;</span> ${integer.format(repo.stars)} stars</li>`,
    );
  }
  meta.push(`<li>${externalLink(githubUrl(repo), "View on GitHub")}</li>`);
  const topics =
    repo.topics === undefined || repo.topics.length === 0
      ? ""
      : `\n<ul class="topic-list" role="list" aria-label="Topics">${repo.topics.map((t) => `<li><span class="tag tag-topic">${escapeHtml(t)}</span></li>`).join("")}</ul>`;
  const description =
    repo.description === undefined
      ? ""
      : `\n<p class="page-lede">${escapeHtml(repo.description)}</p>`;
  return `<section class="page-head repo-head" aria-labelledby="repo-title">
<p class="eyebrow">Repository rankings</p>
<h1 id="repo-title"><span class="repo-owner">${escapeHtml(repo.owner)}/</span>${escapeHtml(repo.repo)}</h1>${description}
<ul class="repo-meta" role="list" aria-label="About ${escapeHtml(fullName)}">${meta.join("")}</ul>${topics}
</section>`;
}

function countBy(results: readonly SourceResult[], status: SourceResult["status"]): number {
  return results.filter((r) => r.status === status).length;
}

function renderSummaryLine(model: ResultsPageModel): string {
  const total = model.results.length;
  const ranked = countBy(model.results, "ranked");
  const parts = [
    `Ranked in <strong>${integer.format(ranked)}</strong> of ${integer.format(total)} ${total === 1 ? "source" : "sources"}`,
  ];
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

function renderHighlight(h: Highlight): string {
  const { value, label } = metricParts(h.metric);
  return `<li><a class="card card-link highlight" href="#${escapeHtml(cardId(h.sourceId))}"><span class="highlight-value">${value}</span><span class="highlight-label">${label}</span><span class="highlight-source">${escapeHtml(h.sourceName)}</span></a></li>`;
}

function renderSummary(model: ResultsPageModel): string {
  const highlights = selectHighlights(model.results, model.generatedAt);
  const tiles =
    highlights.length === 0
      ? ""
      : `\n<ul class="highlights" role="list">\n${highlights.map(renderHighlight).join("\n")}\n</ul>`;
  return `<section class="summary" aria-labelledby="summary-title">
<h2 id="summary-title" class="eyebrow">At a glance</h2>
${renderSummaryLine(model)}${tiles}
</section>`;
}

// ---------- Metrics ----------

/** Score bar: an SVG sized by attributes, so it needs no inline style under the CSP. */
function scoreBar(value: number, max: number): string {
  const width = Math.max(0, Math.min(100, (value / max) * 100));
  return `<svg class="score-bar" viewBox="0 0 100 4" preserveAspectRatio="none" aria-hidden="true" focusable="false"><rect class="score-bar-track" width="100" height="4"/><rect class="score-bar-fill" width="${decimal.format(width)}" height="4"/></svg>`;
}

/** A metric's value and label as HTML (already escaped), shared by cards and highlight tiles. */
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
      return { value: integer.format(metric.count), label: escapeHtml(metric.noun), extra: "" };
    case "count":
      return {
        value: escapeHtml(compact.format(metric.value)),
        label: escapeHtml(metric.label),
        extra: "",
      };
  }
}

function renderMetric(metric: Metric): string {
  const { value, label, extra } = metricParts(metric);
  return `<li class="metric metric-${metric.kind}"><span class="metric-value">${value}</span><span class="metric-label">${label}</span>${extra}</li>`;
}

/** The largest lists and the categories, under the metrics, for membership metrics. */
function renderMembershipDetails(metrics: readonly Metric[]): string {
  return metrics
    .map((m) => {
      if (m.kind !== "membership") return "";
      const items =
        m.items.length === 0
          ? ""
          : `<p class="detail-label">Largest ${escapeHtml(m.noun)}</p>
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
          : `<p class="detail-label">Listed under</p>
<ul class="tag-list" role="list">${m.categories.map((c) => `<li><span class="tag">${escapeHtml(c)}</span></li>`).join("")}</ul>`;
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

/** Per-card footer credit: the attribution (if any) and the license or terms. */
function renderCredit(source: SourceInfo): string {
  const attribution = attributionText(source);
  const credit = attribution === undefined ? "" : `${escapeHtml(attribution)} &middot; `;
  return `<span class="credit">${credit}${licenseHtml(source)}</span>`;
}

function creditFact(term: string, value: string): string {
  return `<div><dt>${term}</dt><dd>${value}</dd></div>`;
}

/** The license (or, for computed data, the terms) row of a "Sources & licenses" entry. */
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

function renderSourceCredit(result: SourceResult): string {
  const { source } = result;
  const attribution = attributionText(source);
  // Computed data already credits itself in its terms row.
  const credit =
    attribution !== undefined
      ? creditFact("Attribution", escapeHtml(attribution))
      : source.license.kind === "computed"
        ? ""
        : creditFact("Attribution", "None required");
  return `<li class="source-credit">
<p class="source-credit-name">${externalLink(source.homepage, source.name)}</p>
<dl class="source-credit-facts">${creditFact("Provides", escapeHtml(result.measured))}${licenseFact(source)}${credit}</dl>
</li>`;
}

/** "Sources & licenses": every source on the page, in page order, each once. */
function renderSourcesSection(results: readonly SourceResult[]): string {
  if (results.length === 0) return "";
  const seen = new Set<string>();
  const unique: SourceResult[] = [];
  for (const r of results) {
    if (seen.has(r.source.id)) continue;
    seen.add(r.source.id);
    unique.push(r);
  }
  return `<section class="section sources-section" aria-labelledby="sources-title">
<h2 id="sources-title" class="section-title">Sources &amp; licenses</h2>
<p class="sources-intro">Every source on this page, what it provides and the terms its data comes under.</p>
<ul class="source-credits" role="list">
${unique.map(renderSourceCredit).join("\n")}
</ul>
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

const STATUS_BADGES: Readonly<Record<SourceResult["status"], string>> = {
  ranked: "",
  unranked: `<span class="badge badge-muted">Not ranked</span>`,
  error: `<span class="badge badge-danger">Unavailable</span>`,
  pending: `<span class="badge badge-soon">Checking</span>`,
};

function renderCardHead(result: CardResult, headingId: string, stale: boolean): string {
  const badge = `${STATUS_BADGES[result.status]}${stale ? `<span class="badge badge-warning">Stale data</span>` : ""}`;
  return `<header class="result-head">
<div class="result-title">
<h3 class="result-source" id="${escapeHtml(headingId)}">${externalLink(result.source.homepage, result.source.name)}</h3>
<p class="result-measured">${escapeHtml(result.measured)}</p>
</div>${badge === "" ? "" : `\n<div class="result-badges">${badge}</div>`}
</header>`;
}

function renderRankedBody(result: RankedResult, now: string, stale: boolean): string {
  const staleNote =
    stale && result.source.cadence !== undefined
      ? `\n<p class="result-stale-note">${escapeHtml(staleMessage(result.freshness.asOf, result.source.cadence, now))} The position may have changed.</p>`
      : "";
  const note =
    result.note === undefined ? "" : `\n<p class="result-note">${escapeHtml(result.note)}</p>`;
  const entry =
    result.entryUrl === undefined
      ? ""
      : externalLink(result.entryUrl, "View on source", "result-entry");
  return `<ul class="metrics" role="list">
${result.metrics.map(renderMetric).join("\n")}
</ul>${renderMembershipDetails(result.metrics)}${staleNote}${note}
<footer class="result-foot">${renderFreshness(result.freshness, result.source, now, stale)}${renderCredit(result.source)}${entry}</footer>`;
}

function renderCardBody(
  result: CardResult,
  now: string,
  stale: boolean,
  otherSources: boolean,
): string {
  switch (result.status) {
    case "ranked":
      return renderRankedBody(result, now, stale);
    case "error": {
      const unaffected = otherSources
        ? "<span>Other sources on this page are unaffected.</span>"
        : "<span>Try again later.</span>";
      return `<p class="result-message result-message-error">${escapeHtml(result.message)}</p>
<footer class="result-foot">${unaffected}${renderCredit(result.source)}</footer>`;
    }
    case "pending": {
      const note =
        result.note === undefined
          ? ""
          : `\n<p class="result-message">${escapeHtml(result.note)}</p>`;
      return `<div class="skeleton" aria-hidden="true"><span class="skeleton-block"></span><span class="skeleton-block"></span><span class="skeleton-block"></span></div>
<p class="visually-hidden">Still checking this source.</p>${note}
<footer class="result-foot">${renderCredit(result.source)}</footer>`;
    }
  }
}

function renderCard(result: CardResult, now: string, otherSources: boolean): string {
  const id = cardId(result.source.id);
  const headingId = `${id}-name`;
  const stale = isStaleResult(result, now);
  const busy = result.status === "pending" ? ` aria-busy="true"` : "";
  return `<li><article class="card result-card result-${result.status}${stale ? " result-stale" : ""}" id="${escapeHtml(id)}" aria-labelledby="${escapeHtml(headingId)}"${busy}>
${renderCardHead(result, headingId, stale)}
${renderCardBody(result, now, stale, otherSources)}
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
  return `<li><article class="card not-listed" aria-labelledby="not-listed-title">
<p class="not-listed-line"><span class="badge badge-muted">Not ranked</span> <span id="not-listed-title" class="not-listed-label">Not listed in:</span> ${names}</p>${renderCheckedLine(unranked, now)}
</article></li>`;
}

/** The headline of a page where every source answered and none ranks the repo (decision D1). */
export const NOT_RANKED_HEADLINE = "Sorry, this repository has not been ranked yet.";

/** "Rising Repos (checked Dec 26, 2026)", or the bare name when the check time is unknown. */
function checkedSource(result: UnrankedResult): string {
  const name = escapeHtml(result.source.name);
  return result.freshness === undefined
    ? name
    : `${name} (checked ${timeElement(result.freshness.asOf)})`;
}

/**
 * Every source answered and none lists the repo: the "Sorry" headline, the sources checked
 * with dates, why that is normal, and a link to the repo on GitHub. Until GitHub confirms the
 * repo exists (`verified`), it says so instead of implying a typo is a real repository (D2).
 */
function renderNotRanked(model: ResultsPageModel, unranked: readonly UnrankedResult[]): string {
  const fullName = `${model.repo.owner}/${model.repo.repo}`;
  const count = unranked.length;
  const sources = `${integer.format(count)} ranking ${count === 1 ? "source" : "sources"}`;
  const unconfirmed =
    model.repo.verified === true
      ? ""
      : `\n<p class="empty-state-unconfirmed">We haven’t confirmed that github.com/${escapeHtml(fullName)} exists; check the spelling if you expected a page.</p>`;
  return `<div class="card empty-state empty-state-not-ranked">
<p class="empty-state-title">${NOT_RANKED_HEADLINE}</p>
<p class="empty-state-checked">We checked ${sources}: ${unranked.map(checkedSource).join(", ")}. Most rankings cover only the top few hundred or thousand repositories, so this is normal for smaller or newer projects.</p>${unconfirmed}
<p class="empty-state-github">${externalLink(githubUrl(model.repo), `View ${fullName} on GitHub`)}</p>
</div>\n`;
}

/** Nothing ranks the repo but not every source answered: never say "not ranked" then (B″). */
function renderUnavailable(model: ResultsPageModel, ordered: OrderedResults): string {
  const fullName = `${model.repo.owner}/${model.repo.repo}`;
  const total = model.results.length;
  const text =
    total === 0
      ? "No ranking sources were checked."
      : ordered.unranked.length > 0
        ? "Not every source could be checked right now, so this is not a final answer yet."
        : total === 1
          ? "The only source could not be checked right now, so this says nothing about the repository yet."
          : "None of the sources could be checked right now, so this says nothing about the repository yet.";
  return `<div class="card empty-state empty-state-unavailable">
<p class="empty-state-title">${escapeHtml(fullName)} couldn’t be checked right now.</p>
<p>${text}</p>
</div>\n`;
}

function renderResults(model: ResultsPageModel, ordered: OrderedResults): string {
  const now = model.generatedAt;
  const anyRanked = ordered.ranked.length + ordered.stale.length > 0;
  const total = model.results.length;
  const { outcome } = classify(model.results);
  const empty =
    outcome === "ranked"
      ? ""
      : outcome === "unavailable"
        ? renderUnavailable(model, ordered)
        : renderNotRanked(model, ordered.unranked);
  const cards = [...ordered.ranked, ...ordered.stale, ...ordered.other].map((r) =>
    renderCard(r, now, total > 1),
  );
  const notListed = renderNotListed(ordered.unranked, now);
  if (notListed !== "") cards.push(notListed);
  const list =
    cards.length === 0 ? "" : `<ol class="result-list" role="list">\n${cards.join("\n")}\n</ol>`;
  return `<section class="section results-section" aria-labelledby="results-title">
<div class="section-head">
<h2 id="results-title" class="section-title">${anyRanked ? "Rankings by source" : "Sources checked"}</h2>
</div>
${empty}${list}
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
  const pageOrder = [...ordered.ranked, ...ordered.stale, ...ordered.other, ...ordered.unranked];
  return layout(
    {
      title: `${model.sample ? "Sample · " : ""}${fullName} · ${SITE_NAME}`,
      description: `Where ${fullName} ranks across the web.`,
      noindex: model.sample || noindex,
      ...(canonicalUrl === undefined || model.sample ? {} : { canonicalUrl }),
    },
    `${banner}${renderRepoHead(model.repo)}
${renderSummary(model)}
${renderResults(model, ordered)}
${renderSourcesSection(pageOrder)}`,
  );
}
