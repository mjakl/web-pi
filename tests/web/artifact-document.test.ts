import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { runInNewContext } from "node:vm";
import { afterEach, expect, it, vi } from "vitest";

// Only execute our built-ins and fixed fixtures, never session content.
function scripts(html: string): string[] {
  return [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(
    (match) => match[1] ?? "",
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

it("puts the policy before the fragment, without loading assets or interpreting the source", async () => {
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  const { artifactDocument } = await import("@web/client/artifact-document");
  const source = `<style>body{color:red}</style>\n<script>throw new Error("$& < & >")</script>`;
  const html = await artifactDocument(source, true);
  expect(fetch).not.toHaveBeenCalled();
  expect(html).toContain(source);
  const head = html.slice(0, html.indexOf("<script>"));
  expect(head).toContain('name="referrer" content="no-referrer"');
  expect(head).toContain("color-scheme: dark");
  const policy = /http-equiv="Content-Security-Policy" content="([^"]+)"/.exec(
    head,
  )?.[1];
  expect(policy?.split("; ")).toEqual([
    "default-src 'none'",
    "script-src 'unsafe-inline'",
    "style-src 'unsafe-inline'",
    "img-src data:",
    "font-src data:",
    "connect-src 'none'",
    "form-action 'none'",
    "base-uri 'none'",
    "frame-src 'none'",
    "worker-src 'none'",
    "object-src 'none'",
  ]);
});

it("reports initial and shrinking flow heights without echoing viewport changes, and shows errors locally", async () => {
  const { artifactDocument } = await import("@web/client/artifact-document");
  const [bootstrap] = scripts(await artifactDocument("", false));
  const postMessage = vi.fn();
  const append = vi.fn();
  const handlers = new Map<string, (event?: unknown) => void>();
  let height = 80.5;
  runInNewContext(bootstrap ?? "", {
    document: {
      body: { append, getBoundingClientRect: () => ({ height }) },
      createElement: () => ({ setAttribute: vi.fn() }),
    },
    innerWidth: 320,
    window: {},
    parent: { postMessage },
    addEventListener: (key: string, handler: () => void) =>
      handlers.set(key, handler),
    ResizeObserver: class {
      constructor(callback: () => void) {
        handlers.set("measure", callback);
      }
      observe() {
        handlers.get("measure")?.();
      }
    },
  });
  handlers.get("DOMContentLoaded")?.();
  height = 105;
  handlers.get("resize")?.();
  handlers.get("measure")?.();
  height = 40;
  handlers.get("measure")?.();
  handlers.get("measure")?.();
  handlers.get("error")?.({ message: "<bad>" });
  expect(append).toHaveBeenCalledWith(
    expect.objectContaining({ textContent: "<bad>" }),
  );
  expect(postMessage.mock.calls).toEqual(
    [81, 40].map((height) => [{ type: "web-pi:artifact-height", height }, "*"]),
  );
});

it("loads the referenced libraries once and exposes real inline globals and standalone fonts", async () => {
  const root = mkdtempSync(join(tmpdir(), "web-pi-artifacts-"));
  try {
    execFileSync(process.execPath, [resolve("scripts/build-artifacts.ts")], {
      cwd: root,
    });
    const fetch = vi.fn((path: string) => {
      expect(path).toMatch(/^\/static\/artifacts\/[\w.-]+\.(js|css)$/);
      return Promise.resolve(
        new Response(readFileSync(join(root, path)), {
          headers: {
            "Content-Type": path.endsWith(".css")
              ? "text/css"
              : "text/javascript",
          },
        }),
      );
    });
    vi.stubGlobal("fetch", fetch);
    const { artifactDocument } = await import("@web/client/artifact-document");
    const source = `<script>[typeof Chart, d3.sum([2,3]), katex.renderToString("x")]</script>`;
    await Promise.all([
      artifactDocument('window["d3"]', true),
      artifactDocument("d3.sum", false),
    ]);
    expect(fetch).toHaveBeenCalledTimes(1);
    const html = await artifactDocument(source, false);
    expect(fetch).toHaveBeenCalledTimes(4);
    expect(html).toContain("color-scheme: light");
    expect(html).not.toMatch(/<script src=|sourceMappingURL|\burl\((?!data:)/i);
    expect(html.match(/url\(data:font\/woff2;base64,d09GM/g)).toHaveLength(20);
    for (const notice of [
      "Chart.js Contributors",
      "Jukka Kurkela",
      "Mike Bostock",
      "Khan Academy",
      "SIL OPEN FONT LICENSE",
    ])
      expect(html).toContain(notice);
    const inline = scripts(html);
    expect(inline).toHaveLength(5);
    const context = {};
    for (const script of inline.slice(0, 3)) runInNewContext(script, context);
    expect(runInNewContext(inline[4] ?? "", context)).toEqual([
      "function",
      5,
      expect.stringContaining('class="katex"'),
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it("rejects failed or invalid assets and allows another attempt", async () => {
  const headers = { "Content-Type": "text/javascript" };
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockResolvedValueOnce(new Response(null, { status: 404 }))
      .mockResolvedValueOnce(new Response("</ScRiPt>", { headers }))
      .mockResolvedValueOnce(new Response("window.Chart = {}", { headers })),
  );
  const { artifactDocument } = await import("@web/client/artifact-document");
  await expect(artifactDocument("Chart", false)).rejects.toThrow(
    "Could not load",
  );
  await expect(artifactDocument("Chart", false)).rejects.toThrow(
    "Invalid artifact asset",
  );
  expect(await artifactDocument("Chart", false)).toContain(
    "<script>window.Chart = {}",
  );
});
