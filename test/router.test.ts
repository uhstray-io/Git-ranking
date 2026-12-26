import { describe, expect, it } from "vitest";
import { matchRoute, wwwRedirectTarget } from "../src/router";

const route = (path: string) => matchRoute(new URL(path, "https://example.test"));

describe("matchRoute", () => {
  it("matches the home page", () => {
    expect(route("/")).toEqual({ kind: "home" });
  });

  it("ignores the query string", () => {
    expect(route("/?utm=x")).toEqual({ kind: "home" });
    expect(route("/octocat/hello-world?tab=readme")).toEqual({
      kind: "repo",
      repo: { owner: "octocat", repo: "hello-world" },
    });
  });

  it("matches a repo page", () => {
    expect(route("/octocat/hello-world")).toEqual({
      kind: "repo",
      repo: { owner: "octocat", repo: "hello-world" },
    });
  });

  it("matches the lookup route and parses the query", () => {
    expect(route("/lookup?q=https%3A%2F%2Fgithub.com%2Foctocat%2Fhello-world")).toEqual({
      kind: "lookup",
      query: "https://github.com/octocat/hello-world",
      repo: { owner: "octocat", repo: "hello-world" },
    });
  });

  it("matches the lookup route with a missing or invalid query", () => {
    expect(route("/lookup")).toEqual({ kind: "lookup", query: "", repo: null });
    expect(route("/lookup?q=nope")).toEqual({ kind: "lookup", query: "nope", repo: null });
  });

  it("still treats /lookup/<repo> as a repo page", () => {
    expect(route("/lookup/tool")).toEqual({
      kind: "repo",
      repo: { owner: "lookup", repo: "tool" },
    });
  });

  it.each([
    ["/octocat/hello-world/issues", "octocat", "hello-world"],
    ["/octocat/hello-world/issues/12", "octocat", "hello-world"],
    ["/octocat/hello-world/tree/main/docs/a%20b.md", "octocat", "hello-world"],
    ["/octocat/hello-world/blob/main/README.md?plain=1", "octocat", "hello-world"],
    ["/OctoCat/Hello-World/pulls", "OctoCat", "Hello-World"],
    ["/octocat/hello-world.git/info/refs", "octocat", "hello-world"],
    ["/octocat/hello-world//", "octocat", "hello-world"],
    ["/lookup/tool/issues", "lookup", "tool"],
    ["/a/b/c/d", "a", "b"],
  ])("sends the deeper GitHub path %j to its repo page", (path, owner, repo) => {
    expect(route(path)).toEqual({ kind: "repo-redirect", repo: { owner, repo } });
  });

  it("matches robots.txt exactly", () => {
    expect(route("/robots.txt")).toEqual({ kind: "robots" });
    expect(route("/robots.txt?x=1")).toEqual({ kind: "robots" });
    expect(route("/robots.txt/")).toEqual({ kind: "not-found" });
  });

  it.each([
    "/octocat",
    "/bad--owner/repo",
    "/bad--owner/repo/issues",
    "/octocat/hello%20world/issues",
    "/octocat//issues",
    "/styles.css",
    "/favicon.svg",
    "/__preview/results/popular",
    "/__preview/results/popular/x",
    "/.well-known/security.txt",
    "/lookup",
  ])("never redirects %j as a deep repo path", (path) => {
    expect(route(path).kind).not.toBe("repo-redirect");
  });

  it.each(["/octocat", "/bad--owner/repo", "/bad--owner/repo/issues", "/styles.css"])(
    "returns not-found for %j",
    (path) => {
      expect(route(path)).toEqual({ kind: "not-found" });
    },
  );
});

describe("wwwRedirectTarget", () => {
  const ORIGIN = "https://example.test";
  const target = (url: string) => wwwRedirectTarget(new URL(url), ORIGIN)?.href ?? null;

  it("sends www.<origin host> to the origin, keeping path and query", () => {
    expect(target("https://www.example.test/")).toBe("https://example.test/");
    expect(target("https://www.example.test/octocat/hello-world?tab=x&y=1")).toBe(
      "https://example.test/octocat/hello-world?tab=x&y=1",
    );
    expect(target("https://www.example.test/styles.css")).toBe("https://example.test/styles.css");
  });

  it("upgrades http and drops the port and fragment", () => {
    expect(target("http://www.example.test:8787/a/b#frag")).toBe("https://example.test/a/b");
  });

  it("matches the host case-insensitively", () => {
    expect(target("https://WWW.Example.TEST/x")).toBe("https://example.test/x");
  });

  it.each([
    "https://example.test/",
    "http://localhost:8787/",
    "http://127.0.0.1:8787/styles.css",
    "https://www.other.test/",
    "https://www.www.example.test/",
    "https://api.example.test/",
    "https://wwwexample.test/",
  ])("leaves %s alone", (url) => {
    expect(target(url)).toBeNull();
  });
});
