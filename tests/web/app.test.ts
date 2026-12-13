// What createWebApp itself answers for, whatever the route: documents
// against HTMX fragments, page caching, and session ids that cannot be one.

import { gunzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { testApp } from "#/web/fixtures/test-app";

describe("dynamic page responses", () => {
  describe.each(["/", "/new", "/sessions/s1", "/settings?section=general"])(
    "%s",
    (path) => {
      it.each<{ variant: string; headers: Record<string, string> }>([
        { variant: "document", headers: {} },
        { variant: "HTMX fragment", headers: { "HX-Request": "true" } },
        {
          variant: "history restoration",
          headers: {
            "HX-Request": "true",
            "HX-History-Restore-Request": "true",
          },
        },
      ])("does not store the $variant response", async ({ headers }) => {
        const { app } = testApp();
        const response = await app.request(path, { headers });
        const html = await response.text();
        expect(response.status).toBe(200);
        expect(response.headers.get("content-type")).toContain("text/html");
        if (path.startsWith("/settings")) {
          expect(html).toContain('class="settings-page"');
          expect(html).not.toContain('id="session-region"');
        } else {
          expect(html).toContain('id="session-region"');
          expect(html).toContain('id="session-sidebar"');
        }
        expect(response.headers.get("content-security-policy")).toBe(
          "HX-Request" in headers ? null : "frame-src 'self'",
        );
        if ("HX-Request" in headers) {
          expect(html).not.toContain("<html");
          expect(html).not.toContain('<link rel="stylesheet"');
        } else {
          expect(html).toContain("<html");
          expect(html).toContain('<link rel="stylesheet"');
        }
        expect(response.headers.get("cache-control")).toBe("no-store");
      });
    },
  );

  describe.each(["/new", "/sessions/s1"])("%s navigation", (path) => {
    it.each([false, true])(
      "does not store a session-region fragment (history restoration: %s)",
      async (restore) => {
        const { app } = testApp();
        const response = await app.request(path, {
          headers: {
            "HX-Request": "true",
            "HX-Target": "div#session-region",
            ...(restore ? { "HX-History-Restore-Request": "true" } : {}),
          },
        });
        const html = await response.text();
        expect(response.status).toBe(200);
        expect(response.headers.get("content-type")).toContain("text/html");
        expect(html).toContain('id="session-region"');
        expect(html).not.toContain('id="session-sidebar"');
        expect(html).not.toContain("<html");
        expect(html).not.toContain('<link rel="stylesheet"');
        expect(response.headers.get("cache-control")).toBe("no-store");
      },
    );
  });
});

describe("web app", () => {
  it("returns a fragment for HTMX requests and 404 for unknown ids", async () => {
    const { app } = testApp();
    const fragment = await (
      await app.request("/sessions/s1", { headers: { "HX-Request": "true" } })
    ).text();
    expect(fragment).not.toContain("<html");
    expect((await app.request("/sessions/nope")).status).toBe(404);
    expect((await app.request("/sessions/..%2Fetc")).status).toBe(404);
  });

  it.each([
    ["GET", "last-assistant-text"],
    ["POST", "prompt"],
  ])(
    "answers %s %s for a malformed session id with 404",
    async (method, action) => {
      const { app } = testApp();
      const response = await app.request(`/sessions/..%2Fetc/${action}`, {
        method,
      });
      expect(response.status).toBe(404);
    },
  );
});

describe("response compression", () => {
  it.each([false, true])(
    "negotiates HTML without changing its cache policy (fragment: %s)",
    async (fragment) => {
      const { app } = testApp({ sessions: [] }, { staticRoot: "static" });
      const headers: Record<string, string> = fragment
        ? { "HX-Request": "true", "HX-Target": "div#session-region" }
        : {};
      const plain = await app.request("/new", { headers });
      const encoded = await app.request("/new", {
        headers: { ...headers, "Accept-Encoding": "br, gzip, deflate" },
      });
      for (const response of [plain, encoded]) {
        expect(response.headers.get("vary")).toBe("Accept-Encoding");
        expect(response.headers.get("cache-control")).toBe("no-store");
      }
      expect(plain.headers.has("content-encoding")).toBe(false);
      expect(encoded.headers.get("content-encoding")).toBe("gzip");
      expect(encoded.headers.has("content-length")).toBe(false);
      expect(gunzipSync(await encoded.arrayBuffer()).toString()).toBe(
        await plain.text(),
      );
    },
  );

  it("respects refused encodings and existing Vary entries", async () => {
    const { app } = testApp({}, { staticRoot: "static" });
    app.get("/vary", (c) =>
      c.html("<p>hello</p>", 200, { Vary: "HX-Request" }),
    );
    const response = await app.request("/vary", {
      headers: { "Accept-Encoding": "br, gzip;q=0, deflate;q=0" },
    });
    expect(response.headers.get("vary")).toBe("HX-Request, Accept-Encoding");
    expect(response.headers.has("content-encoding")).toBe(false);
    expect(await response.text()).toBe("<p>hello</p>");
  });

  it.each([
    "/events",
    "/sessions/s1/events",
    "/sw.js",
    "/settings/web",
    "/sessions/s1/entries/u1/image/0",
  ])("keeps %s unencoded", async (path) => {
    const { app, workspace } = testApp({}, { staticRoot: "static" });
    workspace.entryImage = () =>
      Promise.resolve({
        data: "AAAA".repeat(500),
        mimeType: "text/html",
      });
    const response = await app.request(path, {
      headers: { "Accept-Encoding": "gzip" },
    });
    expect(response.status).toBe(200);
    expect(response.headers.has("content-encoding")).toBe(false);
    expect(response.headers.has("vary")).toBe(false);
    if (path.endsWith("/image/0"))
      expect(response.headers.get("content-security-policy")).toBe(
        "sandbox; default-src 'none'",
      );
    await response.body?.cancel();
  });
});
