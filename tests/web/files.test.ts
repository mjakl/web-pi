import {
  assistantEntry,
  createFakeWorld,
  userEntry,
} from "@adapters/fake/index";
import { createFileTree } from "@adapters/fs/file-tree";
import { createPiSessionCatalog } from "@adapters/pi/session-catalog";
import { createWorkspace } from "@core/workspace";
import { parseHtml } from "#/web/helpers";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { createWebApp } from "@web/app";
import { execFileSync } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  rm,
  symlink,
  truncate,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

// The file routes against a real checkout: a temporary Git repository is
// simpler than a fake file system, and it is the only way a diff means
// anything.

let repo = "";
let outside = "";
let pickable = "";
let app: ReturnType<typeof createWebApp>;
let streams = 0;
let watches = 0;
let stoppedWatches = 0;
let statted: string[] = [];

function git(...args: string[]): void {
  execFileSync("git", args, { cwd: repo, stdio: "ignore" });
}

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

beforeAll(async () => {
  repo = await mkdtemp(join(tmpdir(), "web-pi-panel-"));
  // Never validated: it is what "outside every root" means in these tests.
  outside = await mkdtemp(join(tmpdir(), "web-pi-outside-"));
  pickable = await mkdtemp(join(tmpdir(), "web-pi-pickable-"));
  await writeFile(join(outside, "secret.txt"), "not yours\n");
  await writeFile(join(outside, "secret2.txt"), "nope\n");
  await mkdir(join(repo, "src"), { recursive: true });
  await writeFile(join(repo, "src", "main.ts"), "const a = 1;\nexport {};\n");
  await writeFile(
    join(repo, "notes.md"),
    "---\ntitle: Notes\ntags: [one, two]\n---\n\n# Heading\n\ntext\n",
  );
  await writeFile(join(repo, "logo.png"), PNG);
  await writeFile(join(repo, "report.pdf"), "%PDF-1.7\n");
  await writeFile(join(repo, "a.svg"), "<svg xmlns='x'/>");
  await writeFile(
    join(repo, "App.vue"),
    "<template><p>{{ msg }}</p></template>\n<script>export default {};</script>\n",
  );
  await symlink(outside, join(repo, "escape"));
  await writeFile(
    join(repo, "large.ts"),
    `${`// ${"x".repeat(253)}\n`.repeat(1025)}const lastLine = true;`,
  );
  for (const length of [100_001, 262_145]) {
    await writeFile(
      join(repo, `large-${String(length)}.md`),
      `---\ntitle: Large preview\n---\n\n# Start\n\n${"x".repeat(length)}\n\n**End of file**\n`,
    );
  }
  await writeFile(
    join(repo, "large.html"),
    `<p>${"x".repeat(262_145)}</p><b>End of file</b>`,
  );
  await writeFile(join(repo, "large.png"), PNG);
  await truncate(join(repo, "large.png"), 10 * 1024 * 1024 + 1);
  // Committed, then deleted together with its folder below.
  await mkdir(join(repo, "gone"));
  await writeFile(join(repo, "gone", "old.ts"), "export const old = 1;\n");
  git("init", "-q", "-b", "main");
  git("config", "user.email", "test@example.com");
  git("config", "user.name", "Test");
  git("add", "-A");
  git("commit", "-qm", "first");
  await writeFile(join(repo, "src", "main.ts"), "const a = 2;\nexport {};\n");
  await writeFile(join(repo, "fresh.txt"), "new\n");
  await rm(join(repo, "gone"), { recursive: true });

  await writeFile(
    join(repo, "report.docx"),
    Buffer.from([0x50, 0x4b, 3, 4, 0, 0xff]),
  );

  const world = createFakeWorld({
    delayMs: 1,
    sessions: [
      {
        summary: {
          id: "s1",
          cwd: repo,
          name: "Panel",
          createdAt: "2026-09-01T00:00:00.000Z",
          modifiedAt: "2026-09-02T00:00:00.000Z",
          fileSize: 10,
        },
        entries: [
          userEntry("u1", null, `look at ${join(outside, "secret.txt")}`),
          assistantEntry("a1", "u1", "done", 100),
        ],
      },
    ],
  });
  // Every stream this port hands out is a file descriptor; the raw route
  // must open exactly one per request, whatever the Range header says.
  const opened = world.files.stream.bind(world.files);
  world.files.stream = (path, range) => {
    streams += 1;
    return opened(path, range);
  };
  const watch = world.watcher.watch.bind(world.watcher);
  world.watcher.watch = (path, handlers) => {
    const stop = watch(path, handlers);
    watches += 1;
    return () => {
      stop();
      stoppedWatches += 1;
    };
  };
  // `authorize` stats the path it checks once per call.
  const stat = world.files.stat.bind(world.files);
  world.files.stat = (path) => {
    statted.push(path);
    return stat(path);
  };
  app = createWebApp({
    workspace: createWorkspace(world),
    staticRoot: "/nonexistent",
    defaultCwd: repo,
    renderIntervalMs: 1,
  });
});

afterAll(async () => {
  await rm(repo, { recursive: true, force: true });
  await rm(outside, { recursive: true, force: true });
  await rm(pickable, { recursive: true, force: true });
});

describe("explorer", () => {
  it("lists the root on pi-web's tree rows", async () => {
    const html = await (await app.request("/files/explorer?session=s1")).text();
    expect(html).toContain('role="tree"');
    expect(html).toContain('data-name="src"');
    expect(html).toContain('data-name="notes.md"');
    // The hover actions: a mention button and a download link per row.
    expect(html).toContain('data-mention="notes.md"');
    expect(html).toContain("Insert path into chat");
    // The modified file sits under src/, so the folder carries the dot.
    expect(html).toContain("Contains changed files");
    // The count travels with the fragment: the sidebar toggle needs it.
    expect(html).toMatch(/data-changes="[1-9]/);
  });

  it("swaps the changes list in for the tree when asked", async () => {
    const html = await (
      await app.request("/files/explorer?session=s1&changes=1")
    ).text();
    expect(html).toContain("file-explorer-change-row");
    expect(html).toMatch(/>[1-9]\d* files</);
    expect(html).toContain(">+2<");
    expect(html).toContain(">-2<");
    expect(html).toContain(">src/main.ts<");
    expect(html).toContain('title="Modified"');
    expect(html).toContain('title="Untracked"');
    expect(html).toContain('data-file-mode="diff"');
    // pi-web shows one or the other, never both.
    expect(html).not.toContain('data-name="notes.md"');
  });

  it("expands one directory at a time", async () => {
    const url = `/files/tree?session=s1&depth=1&path=${encodeURIComponent(join(repo, "src"))}`;
    const html = await (await app.request(url)).text();
    expect(html).toContain('data-name="main.ts"');
    expect(html).toContain(">M<");
    expect(html).not.toContain('data-name="notes.md"');
  });

  it("gives a folder both icons, for the stylesheet to pick by aria-expanded", async () => {
    const url = `/files/tree?session=s1&depth=0&path=${encodeURIComponent(repo)}`;
    const html = await (await app.request(url)).text();
    expect(html).toContain('data-name="src"');
    expect(html).toContain(
      "--catppuccin-icon: url(/static/icons/catppuccin/latte/_folder.svg); --catppuccin-icon-open: url(/static/icons/catppuccin/latte/_folder_open.svg)",
    );
  });

  it("searches the index and puts the tree back on an empty query", async () => {
    const found = await (
      await app.request("/files/search?session=s1&q=main")
    ).text();
    // Hits come back as a tree: the folder row, then the file inside it.
    expect(found).toContain('data-name="src"');
    expect(found).toContain('data-name="main.ts"');
    expect(found).toContain('aria-expanded="true"');
    expect(found).not.toContain('data-name="notes.md"');
    const missing = await (
      await app.request("/files/search?session=s1&q=zzzz")
    ).text();
    expect(missing).toContain("No matching files");
    const cleared = await (
      await app.request("/files/search?session=s1&q=")
    ).text();
    expect(cleared).toContain('data-name="notes.md"');
    // With the changes toggle on, clearing goes back to the changes.
    const changes = await (
      await app.request("/files/search?session=s1&q=&changes=1")
    ).text();
    expect(changes).toContain("file-explorer-change-row");
    expect(changes).not.toContain('data-name="notes.md"');
  });
});

describe("a folder with more files than the browser's index", () => {
  let big = "";
  let bigApp: ReturnType<typeof createWebApp>;

  beforeAll(async () => {
    big = await mkdtemp(join(tmpdir(), "web-pi-big-"));
    // One at a time: thousands of parallel writes can run out of handles.
    for (let index = 0; index < 5_000; index += 1) {
      await writeFile(join(big, `f${String(index)}.txt`), "");
    }
    await mkdir(join(big, "zebra"));
    await writeFile(join(big, "zebra", "late.ts"), "");
    const world = createFakeWorld({
      sessions: [
        {
          summary: {
            id: "big",
            cwd: big,
            createdAt: "2026-09-01T00:00:00.000Z",
            modifiedAt: "2026-09-02T00:00:00.000Z",
            fileSize: 0,
          },
          entries: [],
        },
      ],
    });
    bigApp = createWebApp({
      workspace: createWorkspace({ ...world, files: createFileTree() }),
      staticRoot: "/nonexistent",
      defaultCwd: big,
    });
  });

  afterAll(async () => {
    await rm(big, { recursive: true, force: true });
  });

  it("finds a file past the first 5,000 paths by @ and by the file search", async () => {
    const index = (await (
      await bigApp.request("/sessions/big/file-index?q=")
    ).json()) as { files: string[]; truncated: boolean };
    expect(index.truncated).toBe(true);
    expect(index.files).not.toContain("zebra/late.ts");
    const at = await bigApp.request("/sessions/big/file-index?q=late");
    expect(await at.json()).toEqual({
      matches: [{ path: "zebra/late.ts", isDir: false }],
    });
    const search = await bigApp.request("/files/search?session=big&q=late");
    expect(await search.text()).toContain('data-name="late.ts"');
  });
});

describe("stored-session file requests", () => {
  let agentDir = "";
  let sessionId = "";
  let catalog: ReturnType<typeof createPiSessionCatalog>;
  let storedApp: ReturnType<typeof createWebApp>;

  beforeAll(async () => {
    agentDir = await mkdtemp(join(tmpdir(), "web-pi-panel-agent-"));
    const manager = SessionManager.create(
      repo,
      join(agentDir, "sessions", "fixture"),
    );
    manager.appendMessage({
      role: "user",
      content: `look at ${join(outside, "secret.txt")}`,
      timestamp: 1,
    });
    const answer = assistantEntry("answer", null, "done", 100);
    if (answer.type !== "message" || answer.message.role !== "assistant") {
      throw new Error("Expected assistant message");
    }
    manager.appendMessage(answer.message);
    manager.appendSessionInfo("Stored panel");
    sessionId = manager.getSessionId();
    catalog = createPiSessionCatalog({ agentDir });
    const world = createFakeWorld();
    storedApp = createWebApp({
      workspace: createWorkspace({ ...world, sessions: catalog }),
      staticRoot: "/nonexistent",
      defaultCwd: repo,
    });
  });

  afterAll(async () => {
    await rm(agentDir, { recursive: true, force: true });
  });

  it.each([
    ["tree", "&path=", 'data-name="main.ts"'],
    ["explorer", "", 'data-name="src"'],
    ["explorer", "&changes=1", "file-explorer-change-row"],
    ["search", "&q=main", 'data-name="main.ts"'],
    ["search", "&q=", 'data-name="src"'],
    ["view", "&path=", "const"],
  ])(
    "resolves %s%s with one folder lookup, without opening the transcript",
    async (route, suffix, expected) => {
      const folder = vi.spyOn(catalog, "folder");
      const read = vi.spyOn(catalog, "read");
      const readSaved = vi.spyOn(catalog, "readSaved");
      const open = vi.spyOn(SessionManager, "open");
      try {
        const path =
          route === "view" ? join(repo, "src", "main.ts") : join(repo, "src");
        const query = suffix.endsWith("path=")
          ? suffix + encodeURIComponent(path)
          : suffix;
        const response = await storedApp.request(
          `/files/${route}?session=${sessionId}${query}`,
        );
        expect(response.status).toBe(200);
        expect(await response.text()).toContain(expected);
        expect(folder).toHaveBeenCalledTimes(1);
        expect(read).not.toHaveBeenCalled();
        expect(readSaved).not.toHaveBeenCalled();
        expect(open).not.toHaveBeenCalled();
      } finally {
        vi.restoreAllMocks();
      }
    },
  );

  it("uses the live folder even when the session has no catalog file", async () => {
    const world = createFakeWorld();
    const live = await world.runtime.open({ cwd: repo });
    const liveApp = createWebApp({
      workspace: createWorkspace({ ...world, sessions: catalog }),
      staticRoot: "/nonexistent",
      defaultCwd: repo,
    });
    const folder = vi.spyOn(catalog, "folder");
    const read = vi.spyOn(catalog, "read");
    try {
      const response = await liveApp.request(
        `/files/tree?session=${live.id}&path=${encodeURIComponent(join(repo, "src"))}`,
      );
      expect(response.status).toBe(200);
      expect(await response.text()).toContain('data-name="main.ts"');
      expect(folder).not.toHaveBeenCalled();
      expect(read).not.toHaveBeenCalled();
    } finally {
      await live.stop();
      vi.restoreAllMocks();
    }
  });

  it("still reads the transcript for an outside file, but never grants directory listings or symlink escapes", async () => {
    // A stopped session's transcript is parsed once and then checked against
    // the file's stat, so both ways of reading it count.
    const read = vi.spyOn(catalog, "read");
    const readSaved = vi.spyOn(catalog, "readSaved");
    const transcriptReads = () =>
      read.mock.calls.length + readSaved.mock.calls.length;
    try {
      const request = (route: string, path: string) =>
        storedApp.request(
          `/files/${route}?session=${sessionId}&path=${encodeURIComponent(path)}`,
        );
      const referenced = await request("view", join(outside, "secret.txt"));
      expect(referenced.status).toBe(200);
      expect(await referenced.text()).toContain("not yours");
      expect(transcriptReads()).toBe(1);
      read.mockClear();
      readSaved.mockClear();
      expect((await request("tree", outside)).status).toBe(403);
      expect((await request("tree", join(repo, "escape"))).status).toBe(403);
      expect(transcriptReads()).toBe(0);
      expect((await request("view", join(outside, "secret2.txt"))).status).toBe(
        403,
      );
      expect(transcriptReads()).toBe(1);
    } finally {
      vi.restoreAllMocks();
    }
  });
});

describe("viewer", () => {
  it("keeps collapsed panel controls and its separator inert even before client setup", async () => {
    const document = parseHtml(
      await (await app.request("/sessions/s1")).text(),
    );
    expect(
      document.querySelector("#file-panel[inert] #file-panel-close"),
    ).not.toBeNull();
    expect(
      document.querySelector(
        '.right-panel-resize-handle[inert][aria-controls="file-panel"]',
      ),
    ).not.toBeNull();
  });
  it("numbers the lines of a source file without adding markup to the code", async () => {
    const url = `/files/view?session=s1&mode=source&path=${encodeURIComponent(join(repo, "src", "main.ts"))}`;
    const response = await app.request(url);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const html = await response.text();
    expect(html).toContain('data-mode="source"');
    expect(html).toContain('class="file-source-line" data-line-number="1"');
    expect(html).toContain(
      'class="file-source-line-content">const a = 2;</span>',
    );
    // The gutter is separate from selectable source text.
    expect(html).toContain(
      'aria-hidden="true" class="file-line-number">1</span>',
    );
    expect(html).toContain("3 lines");
    expect(html).toContain("Enable word wrap");
  });

  it("renders all source above 256 KiB", async () => {
    const path = join(repo, "large.ts");
    const line = `// ${"x".repeat(253)}\n`;
    const res = await app.request(
      `/files/view?session=s1&mode=source&path=${encodeURIComponent(path)}`,
    );
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain('data-line-number="1026"');
    expect(html).toContain("const lastLine = true;");
    expect(html.split(line.trimEnd()).length - 1).toBe(1025);
  });

  it.each([
    [
      "one MiB on one line",
      "function f(x){return x+1;}".repeat(43_691).slice(0, 1024 * 1024),
    ],
    [
      "large input below the line limit",
      `${"const x=1;".repeat(64)}\n`.repeat(200),
    ],
    ["a long line below the total-size limit", "const x=1;".repeat(1000)],
  ])(
    "keeps %s as complete plain source with a working download",
    async (_name, text) => {
      const path = join(repo, "generated.js");
      await writeFile(path, text);
      try {
        const res = await app.request(
          `/files/view?session=s1&mode=source&path=${encodeURIComponent(path)}`,
        );
        expect(res.status).toBe(200);
        const html = await res.text();
        const source = [
          ...html.matchAll(/class="file-source-line-content">([^<]*)<\/span>/g),
        ]
          .map((match) => match[1])
          .join("\n");
        expect(source).toBe(text);
        const download = await app.request(
          `/files/raw?session=s1&download=1&path=${encodeURIComponent(path)}`,
        );
        expect(download.status).toBe(200);
        expect(await download.text()).toBe(text);
      } finally {
        await rm(path);
      }
    },
  );

  it.each([100_001, 262_145])(
    "renders Markdown previews with %i characters in full",
    async (length) => {
      const path = join(repo, `large-${String(length)}.md`);
      const body = "x".repeat(length);
      const res = await app.request(
        `/files/view?session=s1&path=${encodeURIComponent(path)}`,
      );
      expect(res.status).toBe(200);
      const html = await res.text();
      expect(html).toContain("markdown-frontmatter-title");
      expect(html).toContain('<h1 id="user-content-start">Start</h1>');
      expect(html).toContain(`<p>${body}</p>`);
      expect(html).toContain("<strong>End of file</strong>");
      expect(html).not.toContain("markdown-oversized");
    },
  );

  it("renders HTML previews above 256 KiB in a static sandbox", async () => {
    const path = join(repo, "large.html");
    const body = "x".repeat(262_145);
    const res = await app.request(
      `/files/view?session=s1&mode=preview&path=${encodeURIComponent(path)}`,
    );
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain(
      `srcdoc="&lt;p&gt;${body}&lt;/p&gt;&lt;b&gt;End of file&lt;/b&gt;"`,
    );
    // No allow-* token: the file can neither run script nor submit a form.
    expect(html).toContain('sandbox=""');
  });

  it("opens a Vue component as escaped source, with no preview", async () => {
    const url = `/files/view?session=s1&path=${encodeURIComponent(join(repo, "App.vue"))}`;
    const html = await (await app.request(url)).text();
    expect(html).toContain('data-mode="source"');
    expect(html).toContain(
      'class="file-source-line-content">&lt;script&gt;export default {};&lt;/script&gt;</span>',
    );
    expect(html).toContain("vue · 3 lines");
    expect(html).not.toContain("mode=preview");
    expect(html).not.toContain("<iframe");
  });

  it("defaults markdown to the rendered preview with its frontmatter", async () => {
    const url = `/files/view?session=s1&path=${encodeURIComponent(join(repo, "notes.md"))}`;
    const html = await (await app.request(url)).text();
    expect(html).toContain('data-mode="preview"');
    expect(html).toContain("markdown-file-preview-shell");
    expect(html).toContain("markdown-frontmatter-tag");
    expect(html).toContain("markdown-frontmatter-title");
    expect(html).toContain("<h1 id=");
    // The block itself never reaches the rendered body.
    expect(html).not.toContain("tags: [one, two]");
  });

  it("shows the diff of a changed file", async () => {
    const url = `/files/view?session=s1&mode=diff&path=${encodeURIComponent(join(repo, "src", "main.ts"))}`;
    const html = await (await app.request(url)).text();
    expect(html).toContain('data-mode="diff"');
    expect(html).toContain("file-diff-view");
    expect(html).toContain('class="file-diff-line is-removed"');
    expect(html).toContain('class="file-diff-line is-added"');
    expect(html).toContain("const a = 2;");
    // pi-web renders no @@ headers; the collapsed spans say what was skipped.
    expect(html).not.toContain("@@");
  });

  it("opens a file deleted with its folder at its diff, and nothing outside", async () => {
    const view = (path: string) =>
      app.request(`/files/view?session=s1&path=${encodeURIComponent(path)}`);
    const res = await view(join(repo, "gone", "old.ts"));
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain('data-mode="diff"');
    expect(html).toContain(">Deleted<");
    expect(html).toContain('class="file-diff-line is-removed"');
    expect(html).toContain("export const old = 1;");
    // Git's word is only taken for what it lists, and never outside the roots.
    expect((await view(join(repo, "never", "there.ts"))).status).toBe(404);
    expect((await view(join(outside, "gone", "old.ts"))).status).toBe(403);
  });

  it("falls back to source when the requested diff does not exist", async () => {
    const url = `/files/view?session=s1&mode=diff&path=${encodeURIComponent(join(repo, "notes.md"))}`;
    const html = await (await app.request(url)).text();
    expect(html).toContain('data-mode="source"');
  });

  it("reads a file against the picked folder when no session is open", async () => {
    const url =
      `/files/view?cwd=${encodeURIComponent(repo)}&mode=diff` +
      `&path=${encodeURIComponent(join(repo, "src", "main.ts"))}`;
    const html = await (await app.request(url)).text();
    // Without the folder there is no git status, so no diff and no relative
    // path: the toolbar would spell the whole absolute path instead.
    expect(html).toContain('data-mode="diff"');
    expect(html).toContain("file-diff-view");
    expect(html).toContain(">src/main.ts<");
    // Every mode button has to keep naming the folder, or the next switch
    // loses the diff again.
    expect(html).toContain(`cwd=${encodeURIComponent(repo)}&amp;mode=source`);
  });

  it("keeps the PDF iframe pointed at the raw file", async () => {
    const path = encodeURIComponent(join(repo, "report.pdf"));
    const res = await app.request(`/files/view?session=s1&path=${path}`);
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain(
      `<iframe src="/files/raw?path=${path}&amp;session=s1"`,
    );
    expect(html).toContain(">pdf<");
    expect(html).not.toContain("sandbox=");
    const raw = await app.request(`/files/raw?session=s1&path=${path}`);
    expect(raw.headers.get("content-type")).toBe("application/pdf");
    expect(await raw.text()).toBe("%PDF-1.7\n");
  });

  it("renders an image on the checkerboard with its own toolbar", async () => {
    const url = `/files/view?session=s1&path=${encodeURIComponent(join(repo, "logo.png"))}`;
    const html = await (await app.request(url)).text();
    expect(html).toContain("file-viewer-media-body");
    expect(html).toContain('class="file-viewer-image"');
    expect(html).toContain("/files/raw?path=");
    expect(html).toContain(">png<");
    expect(html).toContain(">static<");
    // No mode switch or wrap toggle: an image has one way of being shown.
    expect(html).not.toContain("file-viewer-mode-switch");
  });
});

describe("raw bytes", () => {
  const url = (extra = "") =>
    `/files/raw?session=s1&path=${encodeURIComponent(join(repo, "logo.png"))}${extra}`;

  it("serves images above 10 MiB inline, as downloads, and as byte ranges", async () => {
    const path = join(repo, "large.png");
    const size = 10 * 1024 * 1024 + 1;
    const largeUrl = `/files/raw?session=s1&path=${encodeURIComponent(path)}`;
    for (const download of [false, true]) {
      const res = await app.request(
        `${largeUrl}${download ? "&download=1" : ""}`,
        { headers: { "Accept-Encoding": "gzip" } },
      );
      expect(res.headers.has("content-encoding")).toBe(false);
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toBe(
        download ? "application/octet-stream" : "image/png",
      );
      expect(res.headers.get("content-disposition")).toContain(
        download ? "attachment" : "inline",
      );
      expect((await res.arrayBuffer()).byteLength).toBe(size);
    }
    const res = await app.request(largeUrl, {
      headers: { Range: "bytes=0-3" },
    });
    expect(res.status).toBe(206);
    expect(res.headers.get("content-range")).toBe(`bytes 0-3/${String(size)}`);
    expect(Buffer.from(await res.arrayBuffer())).toEqual(PNG.subarray(0, 4));
  });

  it("authorizes once and opens one stream per request, whatever the range", async () => {
    streams = 0;
    statted = [];
    await (await app.request(url())).arrayBuffer();
    expect(streams).toBe(1);
    await (
      await app.request(url(), { headers: { Range: "bytes=0-3" } })
    ).arrayBuffer();
    expect(streams).toBe(2);
    // An unsatisfiable range answers from the size alone.
    await app.request(url(), { headers: { Range: "bytes=99-1" } });
    expect(streams).toBe(2);
    const logo = join(repo, "logo.png");
    expect(statted.filter((path) => path === logo)).toHaveLength(3);
  });

  it("streams with range headers and the right type", async () => {
    const res = await app.request(url());
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/png");
    expect(res.headers.get("accept-ranges")).toBe("bytes");
    expect(res.headers.get("content-disposition")).toContain(
      'inline; filename="logo.png"',
    );
    expect((await res.arrayBuffer()).byteLength).toBe(PNG.length);
  });

  it("answers a byte range with 206 and the slice", async () => {
    const res = await app.request(url(), {
      headers: { Range: "bytes=0-3" },
    });
    expect(res.status).toBe(206);
    expect(res.headers.get("content-range")).toBe(
      `bytes 0-3/${String(PNG.length)}`,
    );
    expect((await res.arrayBuffer()).byteLength).toBe(4);
  });

  it("rejects a range it cannot satisfy", async () => {
    const res = await app.request(url(), {
      headers: { Range: "bytes=99999-" },
    });
    expect(res.status).toBe(416);
    expect(res.headers.get("content-range")).toBe(
      `bytes */${String(PNG.length)}`,
    );
  });

  it("downloads as an attachment", async () => {
    const res = await app.request(url("&download=1"));
    expect(res.headers.get("content-type")).toBe("application/octet-stream");
    expect(res.headers.get("content-disposition")).toContain("attachment");
  });

  it("locks an SVG down so it cannot run in this origin", async () => {
    const res = await app.request(
      `/files/raw?session=s1&path=${encodeURIComponent(join(repo, "a.svg"))}`,
    );
    expect(res.headers.get("content-security-policy")).toContain(
      "default-src 'none'",
    );
  });
});

describe("containment", () => {
  it("maps a relative path to 400, a missing file to 404, and an outsider to 403", async () => {
    expect((await app.request("/files/view?session=s1&path=src")).status).toBe(
      400,
    );
    expect(
      (
        await app.request(
          `/files/view?session=s1&path=${encodeURIComponent(join(repo, "nope.ts"))}`,
        )
      ).status,
    ).toBe(404);
    expect(
      (
        await app.request(
          `/files/view?session=s1&path=${encodeURIComponent(join(outside, "other.txt"))}`,
        )
      ).status,
    ).toBe(403);
  });

  it("lets a file the transcript names be read, but never listed", async () => {
    const path = join(outside, "secret.txt");
    const view = await app.request(
      `/files/view?session=s1&path=${encodeURIComponent(path)}`,
    );
    expect(view.status).toBe(200);
    expect(await view.text()).toContain("not yours");
    const listed = await app.request(
      `/files/tree?session=s1&depth=1&path=${encodeURIComponent(outside)}`,
    );
    expect(listed.status).toBe(403);
  });

  it("refuses a path that escapes through a symlink", async () => {
    // Lexically inside the repository, but it resolves outside it.
    const res = await app.request(
      `/files/view?session=s1&path=${encodeURIComponent(join(repo, "escape", "secret2.txt"))}`,
    );
    expect(res.status).toBe(403);
  });

  it("refuses a missing file behind that symlink, to the viewer and the watch", async () => {
    // Missing files are proved through their parent, which resolves outside.
    const path = encodeURIComponent(join(repo, "escape", "missing.txt"));
    for (const route of ["view", "watch"]) {
      const res = await app.request(`/files/${route}?session=s1&path=${path}`);
      expect(res.status).toBe(403);
    }
  });

  it("answers 400 when asked to list a regular file", async () => {
    const res = await app.request(
      `/files/tree?session=s1&depth=1&path=${encodeURIComponent(join(repo, "notes.md"))}`,
    );
    expect(res.status).toBe(400);
  });
});

describe("@ completion in the checkout", () => {
  let real: ReturnType<typeof createWebApp>;

  beforeAll(() => {
    const world = createFakeWorld({
      sessions: [
        {
          summary: {
            id: "s1",
            cwd: repo,
            createdAt: "2026-09-01T00:00:00.000Z",
            modifiedAt: "2026-09-02T00:00:00.000Z",
            fileSize: 0,
          },
          entries: [],
        },
      ],
    });
    real = createWebApp({
      workspace: createWorkspace({ ...world, files: createFileTree() }),
      staticRoot: "/nonexistent",
      defaultCwd: repo,
    });
  });

  it.each([
    ["the session's folder", () => "/sessions/s1/file-completion?q=.%2Fsrc%2F"],
    [
      "a folder before any session",
      () =>
        `/workspaces/file-completion?cwd=${encodeURIComponent(repo)}&q=.%2Fsrc%2F`,
    ],
  ])("completes a path inside %s", async (_scope, url) => {
    const res = await real.request(url());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      matches: [{ path: join(repo, "src", "main.ts"), isDir: false }],
    });
  });
});

describe("unsupported documents", () => {
  it("offers a binary file for download instead of printing it", async () => {
    const path = encodeURIComponent(join(repo, "report.docx"));
    const view = await app.request(`/files/view?session=s1&path=${path}`);
    expect(view.status).toBe(200);
    const html = await view.text();
    expect(html).toContain("Binary file · 6 B");
    expect(html).toContain(
      `href="/files/raw?path=${path}&amp;session=s1&amp;download=1"`,
    );
    expect(html).toContain('download="report.docx"');
    expect(html).not.toContain("file-source-line");
    expect(html).not.toContain("<iframe");
    const download = await app.request(
      `/files/raw?session=s1&path=${path}&download=1`,
    );
    expect(download.status).toBe(200);
    expect(download.headers.get("content-type")).toBe(
      "application/octet-stream",
    );
    expect(download.headers.get("content-disposition")).toContain(
      "attachment;",
    );
    expect(download.headers.get("content-disposition")).toContain(
      "report.docx",
    );
    expect(new Uint8Array(await download.arrayBuffer())).toEqual(
      new Uint8Array([0x50, 0x4b, 3, 4, 0, 0xff]),
    );
  });
});

describe("watching", () => {
  it("announces each established watch so the client can reconcile edits made while disconnected", async () => {
    const path = join(repo, "reconnect.txt");
    const query = new URLSearchParams({ session: "s1", path });
    try {
      for (const revision of ["revision A", "revision B"]) {
        // The second write happens after the previous transport was closed.
        await writeFile(path, revision);
        const started = watches;
        const stopped = stoppedWatches;
        const res = await app.request(`/files/watch?${query}`, {
          headers: { "Accept-Encoding": "gzip" },
        });
        expect(res.headers.has("content-encoding")).toBe(false);
        expect(res.headers.get("content-type")).toContain("text/event-stream");
        const reader = res.body?.getReader();
        if (!reader) throw new Error("No stream");
        try {
          const chunk = await reader.read();
          expect(new TextDecoder().decode(chunk.value)).toContain(
            "event: connected",
          );
          expect(watches).toBe(started + 1);
          // This is the read the client's connected handler must request.
          const viewer = await app.request(`/files/view?${query}`);
          expect(viewer.status).toBe(200);
          expect(await viewer.text()).toContain(revision);
        } finally {
          await reader.cancel();
        }
        await vi.waitFor(() => {
          expect(stoppedWatches).toBe(stopped + 1);
        });
      }
    } finally {
      await rm(path);
    }
  });

  it("refuses a file it may not watch with a status EventSource does not retry", async () => {
    const res = await app.request(
      `/files/watch?session=s1&path=${encodeURIComponent(join(outside, "other.txt"))}`,
    );
    expect(res.status).toBe(403);
    expect(res.headers.get("content-type")).not.toContain("text/event-stream");
  });

  it("ends the stream with watch-error and stops the watcher when it fails", async () => {
    let fail = () => {};
    let stopped = false;
    const world = createFakeWorld({
      sessions: [
        {
          summary: {
            id: "s1",
            cwd: repo,
            createdAt: "2026-09-01T00:00:00.000Z",
            modifiedAt: "2026-09-02T00:00:00.000Z",
            fileSize: 0,
          },
          entries: [],
        },
      ],
    });
    const failing = createWebApp({
      workspace: createWorkspace({
        ...world,
        watcher: {
          watch: (_path, handlers) => {
            fail = () => {
              handlers.error();
            };
            return () => {
              stopped = true;
            };
          },
        },
      }),
      staticRoot: "/nonexistent",
      defaultCwd: repo,
    });
    const res = await failing.request(
      `/files/watch?session=s1&path=${encodeURIComponent(join(repo, "notes.md"))}`,
    );
    const reader = res.body?.getReader();
    if (!reader) throw new Error("No stream");
    const decoder = new TextDecoder();
    const first = await reader.read();
    expect(decoder.decode(first.value)).toContain("event: connected");
    fail();
    let rest = "";
    for (let chunk = await reader.read(); !chunk.done;) {
      rest += decoder.decode(chunk.value);
      chunk = await reader.read();
    }
    expect(rest).toContain("event: watch-error");
    expect(stopped).toBe(true);
  });
});

describe("workspace validation", () => {
  it("accepts a folder and refuses a file", async () => {
    const form = new FormData();
    form.set("cwd", pickable);
    const res = await app.request("/workspaces/validate", {
      method: "POST",
      body: form,
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      cwd: pickable,
      projectRoot: pickable,
      projectKey: pickable,
    });
    // Validating it is what makes it reachable.
    const listed = await app.request(
      `/files/tree?session=s1&depth=1&path=${encodeURIComponent(pickable)}`,
    );
    expect(listed.status).toBe(200);
  });

  it("refuses a path that is not a folder", async () => {
    const form = new FormData();
    form.set("cwd", join(repo, "notes.md"));
    const res = await app.request("/workspaces/validate", {
      method: "POST",
      body: form,
    });
    expect(res.status).toBe(400);
  });
});

describe("files in other sessions' folders", () => {
  let home = "";
  const folder = (name: string) => join(home, name);
  const session = (id: string, cwd: string) => ({
    summary: {
      id,
      cwd,
      createdAt: "2026-09-01T00:00:00.000Z",
      modifiedAt: "2026-09-01T00:00:00.000Z",
      fileSize: 2,
    },
    entries: [userEntry(`${id}-u`, null, "question")],
  });

  beforeAll(async () => {
    home = await mkdtemp(join(tmpdir(), "web-pi-other-folders-"));
    for (const name of ["own", "other", "main", "wt", "late", "pick", "out"])
      await mkdir(folder(name));
    await writeFile(join(folder("other"), "one.txt"), "one\n");
    await writeFile(join(folder("main"), "two.txt"), "two\n");
    await writeFile(join(folder("late"), "three.txt"), "three\n");
    await writeFile(join(folder("out"), "secret.txt"), "secret\n");
    await symlink(folder("out"), join(folder("other"), "escape"));
  });

  afterAll(async () => {
    await rm(home, { recursive: true, force: true });
  });

  function otherApp() {
    const world = createFakeWorld({
      sessions: [
        session("s1", folder("own")),
        session("s2", folder("other")),
        session("s3", folder("wt")),
      ],
      // wt is a linked worktree of the checkout in main.
      projects: (cwd) => ({
        root: cwd === folder("wt") ? folder("main") : cwd,
        branch: null,
        isWorktree: cwd === folder("wt"),
        isTopLevel: true,
      }),
    });
    const list = vi.spyOn(world.sessions, "list");
    const resolve = vi.spyOn(world.projects, "resolve");
    const app = createWebApp({
      workspace: createWorkspace(world),
      staticRoot: "/nonexistent",
      defaultCwd: folder("own"),
    });
    const view = async (path: string) =>
      (
        await app.request(
          `/files/view?session=s1&path=${encodeURIComponent(path)}`,
        )
      ).status;
    return { app, world, list, resolve, view };
  }

  it("reads another session's folder and repository, and nothing beyond", async () => {
    const { app, view } = otherApp();
    expect(await view(join(folder("other"), "one.txt"))).toBe(200);
    expect(await view(join(folder("main"), "two.txt"))).toBe(200);
    expect(await view(join(folder("out"), "secret.txt"))).toBe(403);
    expect(await view(join(folder("other"), "escape", "secret.txt"))).toBe(403);
    const listed = await app.request(
      `/files/tree?session=s1&path=${encodeURIComponent(folder("other"))}`,
    );
    expect(listed.status).toBe(200);
  });

  it("shares one listing and asks for repositories only when no folder holds the file", async () => {
    const { list, resolve, view } = otherApp();
    const one = join(folder("other"), "one.txt");
    expect(await Promise.all([view(one), view(one)])).toEqual([200, 200]);
    expect(await view(one)).toBe(200);
    expect(list).toHaveBeenCalledOnce();
    // Only the session's own folder had its repository looked up.
    expect(new Set(resolve.mock.calls.map(([cwd]) => cwd))).toEqual(
      new Set([folder("own")]),
    );
    expect(await view(join(folder("main"), "two.txt"))).toBe(200);
    expect(resolve).toHaveBeenCalledWith(folder("wt"));
  });

  it("refuses a deleted session's folder at once", async () => {
    const { app, view } = otherApp();
    const one = join(folder("other"), "one.txt");
    expect(await view(one)).toBe(200);
    const deleted = await app.request("/sessions/s2/delete", {
      method: "POST",
    });
    expect(deleted.status).toBe(200);
    expect(await view(one)).toBe(403);
  });

  it("lists the folders again for a new session, a chosen folder, or after a few seconds", async () => {
    const { app, world, list, view } = otherApp();
    const three = join(folder("late"), "three.txt");
    expect(await view(join(folder("other"), "one.txt"))).toBe(200);
    // A session another process started in a new folder.
    world.store.set("s4", session("s4", folder("late")));
    expect(await view(three)).toBe(403);
    const created = new FormData();
    created.set("cwd", folder("own"));
    created.set("text", "/name Draft");
    await app.request("/sessions", { method: "POST", body: created });
    expect(await view(three)).toBe(200);
    expect(list).toHaveBeenCalledTimes(2);

    world.store.delete("s4");
    const chosen = new FormData();
    chosen.set("cwd", folder("pick"));
    await app.request("/workspaces/validate", {
      method: "POST",
      body: chosen,
    });
    expect(await view(three)).toBe(403);
    expect(list).toHaveBeenCalledTimes(3);

    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      world.store.set("s4", session("s4", folder("late")));
      expect(await view(three)).toBe(403);
      vi.setSystemTime(Date.now() + 6_000);
      expect(await view(three)).toBe(200);
      expect(list).toHaveBeenCalledTimes(4);
    } finally {
      vi.useRealTimers();
    }
  });
});
