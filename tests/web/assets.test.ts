import { createFakeWorld } from "@adapters/fake/index";
import { createWorkspace } from "@core/workspace";
import { createWebApp } from "@web/app";
import { staticAssets } from "@web/assets";
import { HTMX_SRC, HTMX_SSE_SRC } from "@web/HtmlLayout";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { execFileSync } from "node:child_process";
import { transformSync } from "esbuild";
import { inflateSync } from "node:zlib";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

let root = "";

afterEach(() => {
  if (root) rmSync(root, { recursive: true, force: true });
  root = "";
});

function staticRoot(css: string, js: string): string {
  root = mkdtempSync(join(tmpdir(), "web-pi-static-"));
  writeFileSync(join(root, "app.css"), css);
  writeFileSync(join(root, "client.js"), js);
  writeFileSync(
    join(root, "icon.svg"),
    '<svg xmlns="http://www.w3.org/2000/svg"/>',
  );
  return root;
}

describe("static asset URLs", () => {
  it("stamps each asset with a hash of its content", () => {
    const first = staticAssets(staticRoot("a{}", "let a"));
    expect(first.css).toMatch(/^\/static\/app\.css\?v=[0-9a-f]{8}$/);
    expect(first.js).toMatch(/^\/static\/client\.js\?v=[0-9a-f]{8}$/);
    expect(staticAssets(root).css).toBe(first.css);
    expect(staticAssets(staticRoot("b{}", "let a")).css).not.toBe(first.css);
  });

  it("still produces a URL when nothing is built yet", () => {
    expect(staticAssets("/nonexistent")).toEqual({
      css: "/static/app.css?v=dev",
      js: "/static/client.js?v=dev",
    });
  });
});

describe("static asset caching", () => {
  function serve(path: string) {
    const app = createWebApp({
      workspace: createWorkspace(createFakeWorld()),
      staticRoot: staticRoot("a{}", "let a"),
      defaultCwd: "/repo",
      renderIntervalMs: 1,
    });
    return app.request(path);
  }

  it.each(["app.css", "client.js"])(
    "compresses %s without changing cache lifetimes or byte ranges",
    async (asset) => {
      const source = "/* example asset */\n".repeat(100);
      const app = createWebApp({
        workspace: createWorkspace(createFakeWorld()),
        staticRoot: staticRoot(source, source),
        defaultCwd: "/repo",
      });
      const path = `/static/${asset}?v=0123abcd`;
      const headers = { "Accept-Encoding": "gzip;q=0, deflate" };
      const response = await app.request(path, { headers });
      expect(response.headers.get("content-encoding")).toBe("deflate");
      expect(response.headers.get("vary")).toBe("Accept-Encoding");
      expect(response.headers.get("cache-control")).toBe(
        "public, max-age=31536000, immutable",
      );
      expect(response.headers.has("content-length")).toBe(false);
      expect(inflateSync(await response.arrayBuffer()).toString()).toBe(source);
      const range = await app.request(path, {
        headers: { ...headers, Range: "bytes=0-1023" },
      });
      expect(range.status).toBe(206);
      expect(range.headers.has("content-encoding")).toBe(false);
      expect(range.headers.get("content-length")).toBe("1024");
      expect(await range.text()).toBe(source.slice(0, 1024));
    },
  );

  it.each(["app.css", "client.js", "icon.svg"])(
    "lets the browser keep hashed %s forever",
    async (asset) => {
      const res = await serve(`/static/${asset}?v=0123abcd`);
      expect(res.status).toBe(200);
      expect(res.headers.get("cache-control")).toBe(
        "public, max-age=31536000, immutable",
      );
    },
  );

  it.each(["app.css", "client.js", "icon.svg", "client.js?v=dev"])(
    "caches unhashed or unbuilt %s for a day only",
    async (asset) => {
      const res = await serve(`/static/${asset}`);
      expect(res.status).toBe(200);
      expect(res.headers.get("cache-control")).toBe("public, max-age=86400");
    },
  );
});

describe("vendored htmx", () => {
  // The client compiles against the htmx.org package, but the browser runs
  // these copies: an upgrade has to replace them too.
  it("serves the installed htmx.org release with only the recorded cancellation fixes", () => {
    const htmx = join("node_modules", "htmx.org");
    const { version } = JSON.parse(
      readFileSync(join(htmx, "package.json"), "utf8"),
    ) as { version: string };
    root = mkdtempSync(join(tmpdir(), "web-pi-vendor-"));
    mkdirSync(join(root, "dist"));
    copyFileSync(join(htmx, "dist/htmx.js"), join(root, "dist/htmx.js"));
    execFileSync("git", [
      "apply",
      "--unsafe-paths",
      "--directory",
      root,
      resolve(`patches/htmx-${version}.patch`),
    ]);
    for (const [src, original, revision] of [
      [HTMX_SRC, join(root, "dist/htmx.js"), "-web-pi.1"],
      [HTMX_SSE_SRC, join(htmx, "dist/ext/hx-sse.js"), ""],
    ] as const) {
      expect(src).toContain(`.min-${version}${revision}.js`);
      const vendored = readFileSync(
        join("static", src.replace("/static/", "")),
      );
      const expected = transformSync(readFileSync(original, "utf8"), {
        minify: true,
        target: "es2022",
      }).code;
      expect(vendored.toString(), src).toBe(expected);
    }
  });
});
