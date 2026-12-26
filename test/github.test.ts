import { describe, expect, it } from "vitest";
import {
  githubUrl,
  isValidOwner,
  isValidRepoName,
  parseDeepRepoPath,
  parseRepoInput,
  parseRepoPath,
  repoKey,
} from "../src/github";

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

describe("parseRepoInput", () => {
  const ref = { owner: "octocat", repo: "hello-world" };

  it.each([
    "https://github.com/octocat/hello-world",
    "http://github.com/octocat/hello-world",
    "HTTPS://GitHub.com/octocat/hello-world",
    "https://www.github.com/octocat/hello-world",
    "github.com/octocat/hello-world",
    "www.github.com/octocat/hello-world",
    "octocat/hello-world",
    "  octocat/hello-world  ",
    "octocat/hello-world/",
    "octocat/hello-world.git",
    "https://github.com/octocat/hello-world.git",
    "https://github.com/octocat/hello-world/",
    "https://github.com/octocat/hello-world/tree/main/src",
    "github.com/octocat/hello-world/issues/1",
    "https://github.com/octocat/hello-world?tab=readme-ov-file",
    "https://github.com/octocat/hello-world#readme",
    "octocat/hello-world?x=1#y",
  ])("parses %j", (input) => {
    expect(parseRepoInput(input)).toEqual(ref);
  });

  it("preserves casing", () => {
    expect(parseRepoInput("github.com/OctoCat/Hello-World")).toEqual({
      owner: "OctoCat",
      repo: "Hello-World",
    });
  });

  it.each([
    ["empty", ""],
    ["whitespace only", "   "],
    ["owner only", "octocat"],
    ["owner with slash", "octocat/"],
    ["host only", "https://github.com"],
    ["host and owner", "https://github.com/octocat"],
    ["other host", "https://gitlab.com/octocat/hello-world"],
    ["lookalike host", "https://github.com.evil.example/octocat/hello-world"],
    ["scheme without github host", "https://octocat/hello-world"],
    ["other scheme", "ftp://github.com/octocat/hello-world"],
    ["inner space", "octo cat/hello-world"],
    ["invalid owner", "-octocat/hello-world"],
    ["invalid repo", "octocat/.."],
    ["percent-encoded", "octocat/hello%20world"],
    ["markup", "<script>alert(1)</script>"],
  ])("rejects %s", (_label, input) => {
    expect(parseRepoInput(input)).toBeNull();
  });
});

describe("parseDeepRepoPath", () => {
  it.each([
    ["/octocat/hello-world/issues", { owner: "octocat", repo: "hello-world" }],
    ["/octocat/hello-world/tree/main/src/index.ts", { owner: "octocat", repo: "hello-world" }],
    ["/octocat/hello-world/blob/main/a%20b.md", { owner: "octocat", repo: "hello-world" }],
    ["/octocat/hello-world/issues/", { owner: "octocat", repo: "hello-world" }],
    ["/octocat/hello-world//", { owner: "octocat", repo: "hello-world" }],
    ["/Octo-Cat/Hello.World/pulls", { owner: "Octo-Cat", repo: "Hello.World" }],
    ["/octocat/hello-world.git/info/refs", { owner: "octocat", repo: "hello-world" }],
  ])("maps %j to its repository", (path, expected) => {
    expect(parseDeepRepoPath(path)).toEqual(expected);
  });

  it.each([
    "/",
    "/octocat",
    "/octocat/hello-world",
    "/octocat/hello-world/",
    "/-bad/repo/issues",
    "/octocat/../issues",
    "/octocat/hello%20world/issues",
    "/octocat//issues",
    "octocat/hello-world/issues",
    "/__preview/results/popular",
  ])("rejects %j", (path) => {
    expect(parseDeepRepoPath(path)).toBeNull();
  });
});

describe("repoKey", () => {
  it("lowercases owner and repo", () => {
    expect(repoKey({ owner: "PALLETS", repo: "Flask" })).toBe("pallets/flask");
    expect(repoKey({ owner: "pallets", repo: "flask" })).toBe("pallets/flask");
  });
});
