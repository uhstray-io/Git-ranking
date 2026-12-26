import { describe, expect, it } from "vitest";
import { parseRepoPath } from "../src/github";
import { renderRobotsTxt } from "../src/seo";

describe("renderRobotsTxt", () => {
  const body = renderRobotsTxt();

  it("allows everything except /lookup and /__preview, with no sitemap yet", () => {
    expect(body).toBe(
      "User-agent: *\nDisallow: /lookup$\nDisallow: /lookup?\nDisallow: /__preview\nAllow: /\n",
    );
    expect(body).not.toContain("Sitemap:");
  });

  it("has no rule that could match a repo page", () => {
    // Google-style matching: a rule is a path prefix; `$` anchors the end. Repo pages of owners
    // named like the blocked paths must stay crawlable so their noindex can be seen.
    const rules = body
      .split("\n")
      .filter((l) => l.startsWith("Disallow: "))
      .map((l) => l.slice("Disallow: ".length));
    const matches = (rule: string, path: string) =>
      rule.endsWith("$") ? path === rule.slice(0, -1) : path.startsWith(rule);
    for (const path of ["/lookup/tool", "/lookups/x", "/lookup-x/y", "/octocat/hello-world"]) {
      expect(parseRepoPath(path), path).not.toBeNull();
      for (const rule of rules) expect(matches(rule, path), `${rule} vs ${path}`).toBe(false);
    }
    expect(rules.some((rule) => matches(rule, "/lookup?q=a/b"))).toBe(true);
    expect(rules.some((rule) => matches(rule, "/lookup"))).toBe(true);
    expect(rules.some((rule) => matches(rule, "/__preview/results/popular"))).toBe(true);
  });
});
