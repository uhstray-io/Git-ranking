/**
 * Dev-only design previews of the results page, built from SAMPLE fixtures
 * (src/preview/fixtures.ts). Served only when `PREVIEW_ROUTES` is "true" (see src/router.ts);
 * production keeps it "false", so these paths 404 there.
 */
import { escapeHtml } from "../html";
import { layout, SITE_NAME } from "../pages";
import { renderResultsPage, renderSampleBanner } from "../results/render";
import { PREVIEW_RESULTS_PATH } from "../router";
import { findPreviewVariant, type PreviewVariant } from "./fixtures";

export function previewResultsPath(variant: PreviewVariant): string {
  return `${PREVIEW_RESULTS_PATH}/${variant.id}`;
}

/** The /__preview index: one link per variant. */
export function renderPreviewIndex(variants: readonly PreviewVariant[]): string {
  const items = variants
    .map(
      (v) =>
        `<li><a class="preview-link" href="${escapeHtml(previewResultsPath(v))}"><span class="preview-link-title">${escapeHtml(v.title)} <span class="example-arrow" aria-hidden="true">&rarr;</span></span><code class="preview-link-path">${escapeHtml(previewResultsPath(v))}</code><span class="preview-link-description">${escapeHtml(v.description)}</span></a></li>`,
    )
    .join("\n");
  return layout(
    { title: `Design previews · ${SITE_NAME}`, noindex: true },
    `${renderSampleBanner()}
<section class="page-head" aria-labelledby="preview-title">
<p class="smallcaps">Dev only</p>
<h1 id="preview-title">Design previews</h1>
<p class="page-lede">Sample-data previews of every repository page state. Enabled only when <code>PREVIEW_ROUTES</code> is <code>"true"</code>; production returns 404.</p>
</section>
<section class="section" aria-labelledby="variants-title">
<div class="section-head">
<h2 id="variants-title">Results page</h2>
<p>Every layout state the page renders.</p>
</div>
<ul class="preview-list" role="list">
${items}
</ul>
</section>`,
  );
}

/** HTML for one preview variant, or `null` if `id` names none. */
export function renderPreviewResults(id: string): string | null {
  const variant = findPreviewVariant(id);
  return variant === undefined ? null : renderResultsPage(variant.model);
}
