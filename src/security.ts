/**
 * Security headers added to every response the Worker returns: pages, JSON, redirects, errors
 * and static assets (with `run_worker_first`, assets are served through the Worker too).
 *
 * The pages load only same-origin CSS, same-origin web fonts (the WOFF2 files at the top level
 * of public/) and the same-origin favicon, have no scripts, no inline `style` attributes and no
 * inline `<style>`, so the policy needs no `'unsafe-inline'`.
 * Keep it that way: an inline script or style would be blocked by this policy.
 */
export const CONTENT_SECURITY_POLICY = [
  "default-src 'none'",
  "style-src 'self'",
  "font-src 'self'",
  "img-src 'self'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

export const SECURITY_HEADERS: Readonly<Record<string, string>> = {
  "content-security-policy": CONTENT_SECURITY_POLICY,
  "x-content-type-options": "nosniff",
  "referrer-policy": "strict-origin-when-cross-origin",
  // Legacy counterpart of frame-ancestors 'none' for older browsers.
  "x-frame-options": "DENY",
  "permissions-policy":
    "accelerometer=(), camera=(), geolocation=(), gyroscope=(), magnetometer=(), microphone=(), payment=(), usb=()",
  // One day, apex host only: no includeSubDomains (other gitranking.com hosts are not ours to
  // force onto HTTPS) and no preload. Browsers ignore HSTS sent over plain HTTP (localhost).
  "strict-transport-security": "max-age=86400",
};

/** Copy of `response` with the security headers set (overriding any existing values). */
export function withSecurityHeaders(response: Response): Response {
  const secured = new Response(response.body, response);
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
    secured.headers.set(name, value);
  }
  return secured;
}
