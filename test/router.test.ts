import { describe, expect, it } from "vitest";
import { matchRoute } from "../src/router";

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

  it.each(["/octocat", "/octocat/hello-world/issues", "/bad--owner/repo", "/a/b/c/d"])(
    "returns not-found for %j",
    (path) => {
      expect(route(path)).toEqual({ kind: "not-found" });
    },
  );
});
