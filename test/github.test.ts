import { describe, expect, it } from "vitest";
import { githubUrl, isValidOwner, isValidRepoName, parseRepoPath } from "../src/github";

describe("isValidOwner", () => {
  it.each(["a", "octocat", "Octo-Cat", "a1-b2-c3", "0", "a".repeat(39)])("accepts %j", (owner) => {
    expect(isValidOwner(owner)).toBe(true);
  });

  it.each([
    ["empty", ""],
    ["too long", "a".repeat(40)],
    ["leading hyphen", "-octocat"],
    ["trailing hyphen", "octocat-"],
    ["consecutive hyphens", "octo--cat"],
    ["dot", "octo.cat"],
    ["underscore", "octo_cat"],
    ["non-ASCII", "octocät"],
    ["space", "octo cat"],
  ])("rejects %s", (_label, owner) => {
    expect(isValidOwner(owner)).toBe(false);
  });
});

describe("isValidRepoName", () => {
  it.each(["r", "hello-world", "hello_world", "hello.world", ".github", "...", "a".repeat(100)])(
    "accepts %j",
    (repo) => {
      expect(isValidRepoName(repo)).toBe(true);
    },
  );

  it.each([
    ["empty", ""],
    ["too long", "a".repeat(101)],
    ["dot", "."],
    ["dot-dot", ".."],
    ["space", "hello world"],
    ["percent", "hello%20world"],
    ["slash", "a/b"],
  ])("rejects %s", (_label, repo) => {
    expect(isValidRepoName(repo)).toBe(false);
  });
});

describe("parseRepoPath", () => {
  it("parses /owner/repo", () => {
    expect(parseRepoPath("/octocat/hello-world")).toEqual({
      owner: "octocat",
      repo: "hello-world",
    });
  });

  it("allows one trailing slash", () => {
    expect(parseRepoPath("/octocat/hello-world/")).toEqual({
      owner: "octocat",
      repo: "hello-world",
    });
  });

  it("preserves casing", () => {
    expect(parseRepoPath("/OctoCat/Hello-World")).toEqual({
      owner: "OctoCat",
      repo: "Hello-World",
    });
  });

  it("strips a .git suffix from clone URLs", () => {
    expect(parseRepoPath("/octocat/hello-world.git")).toEqual({
      owner: "octocat",
      repo: "hello-world",
    });
    expect(parseRepoPath("/octocat/hello-world.GIT")).toEqual({
      owner: "octocat",
      repo: "hello-world",
    });
  });

  it.each([
    "/",
    "",
    "/octocat",
    "/octocat/",
    "/octocat/hello-world/tree/main",
    "/octocat/hello-world//",
    "//hello-world",
    "/octocat//",
    "/-bad/hello-world",
    "/octocat/..",
    "/octocat/.git",
    "/octocat/hello%20world",
    "octocat/hello-world",
  ])("rejects %j", (path) => {
    expect(parseRepoPath(path)).toBeNull();
  });
});

describe("githubUrl", () => {
  it("builds the github.com URL", () => {
    expect(githubUrl({ owner: "octocat", repo: "hello-world" })).toBe(
      "https://github.com/octocat/hello-world",
    );
  });
});
