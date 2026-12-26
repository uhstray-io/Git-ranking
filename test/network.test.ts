import { describe, expect, it } from "vitest";

describe("test network guard", () => {
  it("answers every real outbound request with 599 instead of the network", async () => {
    const res = await fetch("https://risingrepos.com/api/repo/pallets/flask?format=json");
    expect(res.status).toBe(599);
    expect(await res.text()).toBe("network disabled in tests");
  });
});
