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

  it.each(["/octocat", "/octocat/hello-world/issues", "/bad--owner/repo", "/a/b/c/d"])(
    "returns not-found for %j",
    (path) => {
      expect(route(path)).toEqual({ kind: "not-found" });
    },
  );
});
