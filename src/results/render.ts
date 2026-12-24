/**
 * Server-rendered repository results page, from a `ResultsPageModel` (src/results/model.ts).
 *
 * Design draft: only the dev-only previews (src/preview/) use it so far. Same rules as
 * src/pages.ts: no framework, every interpolated value goes through `escapeHtml`, and nothing
 * the CSP would block (no scripts, no inline styles; the score bar is an SVG with plain
 * attributes). Styles: the "Results page" section of public/styles.css.
 */
import { githubUrl } from "../github";
import { escapeHtml } from "../html";
import { layout, SITE_NAME } from "../pages";
import type {
  Freshness,
  Highlight,
  Metric,
  ResultsPageModel,
  RepoSummary,
  SourceInfo,
  SourceResult,
} from "./model";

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
  const checked = `<time datetime="${escapeHtml(model.generatedAt)}">${escapeHtml(formatDate(model.generatedAt))}</time>`;
  return `<p class="summary-line">${parts.join(" &middot; ")} &middot; checked ${checked}</p>`;
}

function renderHighlight(h: Highlight, sources: ReadonlyMap<string, SourceInfo>): string {
  const source = sources.get(h.sourceId);
  const from =
    source === undefined ? "" : `<span class="highlight-source">${escapeHtml(source.name)}</span>`;
  return `<li><a class="card card-link highlight" href="#${escapeHtml(cardId(h.sourceId))}"><span class="highlight-value">${escapeHtml(h.value)}</span><span class="highlight-label">${escapeHtml(h.label)}</span>${from}</a></li>`;
}

function renderSummary(model: ResultsPageModel): string {
  const sources = new Map(model.results.map((r) => [r.source.id, r.source]));
  const highlights =
    model.highlights.length === 0
      ? ""
      : `\n<ul class="highlights" role="list">\n${model.highlights.map((h) => renderHighlight(h, sources)).join("\n")}\n</ul>`;
  return `<section class="summary" aria-labelledby="summary-title">
<h2 id="summary-title" class="eyebrow">At a glance</h2>
${renderSummaryLine(model)}${highlights}
</section>`;
}

// ---------- Metrics ----------

/** Score bar: an SVG sized by attributes, so it needs no inline style under the CSP. */
function scoreBar(value: number, max: number): string {
  const width = Math.max(0, Math.min(100, (value / max) * 100));
  return `<svg class="score-bar" viewBox="0 0 100 4" preserveAspectRatio="none" aria-hidden="true" focusable="false"><rect class="score-bar-track" width="100" height="4"/><rect class="score-bar-fill" width="${decimal.format(width)}" height="4"/></svg>`;
}

function metricItem(kind: string, value: string, label: string, extra = ""): string {
  return `<li class="metric metric-${kind}"><span class="metric-value">${value}</span><span class="metric-label">${label}</span>${extra}</li>`;
}

function renderMetric(metric: Metric): string {
  switch (metric.kind) {
    case "rank": {
      const label =
        metric.outOf === undefined
          ? metric.scope.label
          : `of ${integer.format(metric.outOf)} · ${metric.scope.label}`;
      return metricItem(
        "rank",
        `<span class="metric-hash">#</span>${integer.format(metric.rank)}`,
        escapeHtml(label),
      );
    }
    case "percentile":
      return metricItem(
        "percentile",
        `Top ${escapeHtml(percent.format(metric.topPercent))}%`,
        `by ${escapeHtml(metric.basis)} · ${escapeHtml(metric.scope.label)}`,
      );
    case "score": {
      const max =
        metric.max === undefined
          ? ""
          : `<span class="metric-max"> / ${escapeHtml(decimal.format(metric.max))}</span>`;
      const scope = metric.scope === undefined ? "" : ` · ${escapeHtml(metric.scope.label)}`;
      return metricItem(
        "score",
        `${escapeHtml(decimal.format(metric.value))}${max}`,
        `${escapeHtml(metric.label)}${scope}`,
        metric.max === undefined ? "" : scoreBar(metric.value, metric.max),
      );
    }
    case "membership":
      return metricItem("membership", integer.format(metric.count), escapeHtml(metric.noun));
    case "count":
      return metricItem(
        "count",
        escapeHtml(compact.format(metric.value)),
        escapeHtml(metric.label),
      );
  }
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

// ---------- Cards ----------

function renderFreshness(
  freshness: Freshness,
  source: SourceInfo,
  now: string,
  prefix = "As of",
): string {
  const age = formatAge(freshness.asOf, now);
  const cadence =
    source.cadence === undefined ? "" : ` &middot; updated ${escapeHtml(source.cadence)}`;
  const stale = freshness.stale === true ? ` freshness-stale` : "";
  return `<span class="freshness${stale}">${prefix} <time datetime="${escapeHtml(freshness.asOf)}">${escapeHtml(formatDate(freshness.asOf))}</time>${age === "" ? "" : ` (${escapeHtml(age)})`}${cadence}</span>`;
}

function renderCredit(source: SourceInfo): string {
  const license =
    source.license === undefined
      ? "License not stated"
      : source.license.url === undefined
        ? `License: ${escapeHtml(source.license.name)}`
        : `License: ${externalLink(source.license.url, source.license.name)}`;
  const attribution =
    source.attribution === undefined ? "" : `${escapeHtml(source.attribution)} &middot; `;
  return `<span class="credit">${attribution}${license}</span>`;
}

const STATUS_BADGES: Readonly<Record<SourceResult["status"], string>> = {
  ranked: "",
  unranked: `<span class="badge badge-muted">Not ranked</span>`,
  error: `<span class="badge badge-danger">Unavailable</span>`,
  pending: `<span class="badge badge-soon">Checking</span>`,
};

function renderCardHead(result: SourceResult, headingId: string): string {
  const stale =
    result.status === "ranked" && result.freshness.stale === true
      ? `<span class="badge badge-warning">Stale data</span>`
      : "";
  const badge = `${STATUS_BADGES[result.status]}${stale}`;
  return `<header class="result-head">
<div class="result-title">
<h3 class="result-source" id="${escapeHtml(headingId)}">${externalLink(result.source.homepage, result.source.name)}</h3>
<p class="result-measured">${escapeHtml(result.measured)}</p>
</div>${badge === "" ? "" : `\n<div class="result-badges">${badge}</div>`}
</header>`;
}

function renderCardBody(result: SourceResult, now: string): string {
  switch (result.status) {
    case "ranked": {
      const note =
        result.note === undefined ? "" : `\n<p class="result-note">${escapeHtml(result.note)}</p>`;
      const entry =
        result.entryUrl === undefined
          ? ""
          : externalLink(result.entryUrl, "View on source", "result-entry");
      return `<ul class="metrics" role="list">
${result.metrics.map(renderMetric).join("\n")}
</ul>${renderMembershipDetails(result.metrics)}${note}
<footer class="result-foot">${renderFreshness(result.freshness, result.source, now)}${renderCredit(result.source)}${entry}</footer>`;
    }
    case "unranked": {
      const note = result.note === undefined ? "" : ` ${escapeHtml(result.note)}`;
      const checked =
        result.freshness === undefined
          ? ""
          : renderFreshness(result.freshness, result.source, now, "Checked");
      return `<p class="result-message">Not listed in this source.${note}</p>
<footer class="result-foot">${checked}${renderCredit(result.source)}</footer>`;
    }
    case "error":
      return `<p class="result-message result-message-error">${escapeHtml(result.message)}</p>
<footer class="result-foot"><span>Other sources on this page are unaffected.</span>${renderCredit(result.source)}</footer>`;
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

function renderCard(result: SourceResult, now: string): string {
  const id = cardId(result.source.id);
  const headingId = `${id}-name`;
  const busy = result.status === "pending" ? ` aria-busy="true"` : "";
  const stale =
    result.status === "ranked" && result.freshness.stale === true ? " result-stale" : "";
  return `<li><article class="card result-card result-${result.status}${stale}" id="${escapeHtml(id)}" aria-labelledby="${escapeHtml(headingId)}"${busy}>
${renderCardHead(result, headingId)}
${renderCardBody(result, now)}
</article></li>`;
}

function renderResults(model: ResultsPageModel): string {
  const fullName = `${model.repo.owner}/${model.repo.repo}`;
  const anyRanked = model.results.some((r) => r.status === "ranked");
  const empty = anyRanked
    ? ""
    : `<div class="card empty-state">
<p class="empty-state-title">${escapeHtml(fullName)} isn’t ranked by any source yet.</p>
<p>${model.results.length === 0 ? "No ranking sources were checked." : `We checked ${integer.format(model.results.length)} ${model.results.length === 1 ? "source" : "sources"} and none of them list it. That is normal for smaller or newer projects: most rankings only cover the top few hundred or thousand repositories.`}</p>
</div>\n`;
  const cards =
    model.results.length === 0
      ? ""
      : `<ol class="result-list" role="list">
${model.results.map((r) => renderCard(r, model.generatedAt)).join("\n")}
</ol>`;
  return `<section class="section results-section" aria-labelledby="results-title">
<div class="section-head">
<h2 id="results-title" class="section-title">${anyRanked ? "Rankings by source" : "Sources checked"}</h2>
</div>
${empty}${cards}
</section>`;
}

/** Full results page for one repository. */
export function renderResultsPage(model: ResultsPageModel): string {
  const fullName = `${model.repo.owner}/${model.repo.repo}`;
  const banner = model.sample ? `${renderSampleBanner()}\n` : "";
  return layout(
    {
      title: `${model.sample ? "Sample · " : ""}${fullName} · ${SITE_NAME}`,
      description: `Where ${fullName} ranks across the web.`,
      noindex: model.sample,
    },
    `${banner}${renderRepoHead(model.repo)}
${renderSummary(model)}
${renderResults(model)}`,
  );
}
