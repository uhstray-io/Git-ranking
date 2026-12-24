import { env, exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { handleRequest } from "../src/index";
import type { RankingSource } from "../src/rankings/types";

const ORIGIN = "https://example.test";

/** Calls the Worker's default export, as the runtime would. */
function get(path: string, init?: RequestInit): Promise<Response> {
  return exports.default.fetch(new Request(`${ORIGIN}${path}`, init));
}

describe("worker", () => {
  it("serves the landing page at /", async () => {
    const res = await get("/");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("text/html; charset=utf-8");
    const body = await res.text();
    expect(body).toContain("<h1>Git Ranking</h1>");
    expect(body).toContain(env.PUBLIC_ORIGIN);
  });

  it("serves a placeholder page for /<owner>/<repo>", async () => {
    const res = await get("/octocat/hello-world");
    expect(res.status).toBe(200);
    const body = await res.text();
    expect(body).toContain("<h1>octocat/hello-world</h1>");
    expect(body).toContain('href="https://github.com/octocat/hello-world"');
    expect(body).toContain("No ranking sources are connected yet.");
  });

  it("returns JSON when asked", async () => {
    const res = await get("/octocat/hello-world", { headers: { accept: "application/json" } });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/json; charset=utf-8");
    expect(await res.json()).toEqual({
      repo: {
        owner: "octocat",
        repo: "hello-world",
        githubUrl: "https://github.com/octocat/hello-world",
      },
      rankings: [],
    });
  });

  it.each(["/octocat", "/octocat/hello-world/issues", "/-bad/repo", "/octocat/hello%20world"])(
    "returns 404 for %j",
    async (path) => {
      const res = await get(path);
      expect(res.status).toBe(404);
      expect(await res.text()).toContain("Not found");
    },
  );

  it("returns a JSON 404 when asked", async () => {
    const res = await get("/nope", { headers: { accept: "application/json" } });
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "not_found" });
  });

  it("rejects non-GET methods with 405", async () => {
    const res = await get("/octocat/hello-world", { method: "POST" });
    expect(res.status).toBe(405);
    expect(res.headers.get("allow")).toBe("GET, HEAD");
  });

  it("answers HEAD without a body", async () => {
    const res = await get("/octocat/hello-world", { method: "HEAD" });
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("");
  });

  it("renders outcomes from injected ranking sources", async () => {
    const sources: RankingSource[] = [
      {
        id: "fake",
        name: "Fake <List>",
        homepage: "https://fake.example",
        lookup: () => Promise.resolve({ rank: 7, outOf: 50 }),
      },
    ];
    const res = await handleRequest(new Request(`${ORIGIN}/octocat/hello-world`), env, sources);
    const body = await res.text();
    expect(body).toContain('<a href="https://fake.example">Fake &lt;List&gt;</a>: #7 of 50');
  });
});
