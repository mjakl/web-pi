import { assistantEntry, createFakeWorld } from "@adapters/fake/index";
import { createWorkspace } from "@core/workspace";
import { createWebApp } from "@web/app";
import {
  createPiSessionCatalog,
  defaultSessionDir,
} from "@adapters/pi/session-catalog";
import {
  branchToNewFile,
  removeSessionFile,
  rewindSessionFile,
} from "@adapters/pi/session-files";
import { DELEGATION_TYPE } from "@core/session-delegation";
import { readStars, rowMetadata, userMessageText } from "@core/session-entries";
import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import {
  chmodSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import * as fs from "node:fs";
import * as fsp from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  return {
    ...actual,
    createReadStream: vi.fn(actual.createReadStream),
    readFileSync: vi.fn(actual.readFileSync),
    renameSync: vi.fn(actual.renameSync),
    writeFileSync: vi.fn(actual.writeFileSync),
  };
});
vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return { ...actual, open: vi.fn(actual.open), stat: vi.fn(actual.stat) };
});

// These run against real session files the Pi SDK wrote, in a throwaway agent
// directory. Never point them at ~/.pi/agent.

let root = "";
let sessionDir = "";
const cwd = "/repo/demo";

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "web-pi-test-"));
  sessionDir = join(root, "sessions", "demo");
  vi.stubEnv("HOME", root);
  vi.stubEnv("PI_CODING_AGENT_DIR", root);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

function answer(text: string) {
  const entry = assistantEntry("ignored", null, text, 1000);
  if (entry.type !== "message" || entry.message.role !== "assistant") {
    throw new Error("unreachable");
  }
  return entry.message;
}

/** A session with `count` user/assistant exchanges, written to disk. */
function makeSession(
  texts: string[],
  options: { parentSession?: string } = {},
): SessionManager {
  const manager = SessionManager.create(cwd, sessionDir, options);
  for (const text of texts) {
    manager.appendMessage({ role: "user", content: text, timestamp: 1 });
    manager.appendMessage(answer(`answer to ${text}`));
  }
  return manager;
}

function lines(filePath: string): SessionEntry[] {
  return readFileSync(filePath, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as SessionEntry);
}

function fileOf(manager: SessionManager): string {
  const file = manager.getSessionFile();
  if (!file) throw new Error("session has no file");
  return file;
}

describe("session file edits", () => {
  it("re-attaches children to the deleted session's own parent", () => {
    const grandparent = makeSession(["root"]);
    const parent = makeSession(["middle"], {
      parentSession: fileOf(grandparent),
    });
    const child = makeSession(["leaf"], { parentSession: fileOf(parent) });
    chmodSync(fileOf(child), 0o640);
    const subagent = makeSession(["subagent"], {
      parentSession: fileOf(parent),
    });
    const subagentFile = fileOf(subagent);
    writeFileSync(
      subagentFile,
      `${readFileSync(subagentFile, "utf8")}${JSON.stringify({
        type: "custom",
        customType: "web-pi:subagent",
        id: "s1",
        parentId: null,
        timestamp: "2026-01-01T00:00:00.000Z",
      })}\n`,
    );
    const before = readFileSync(subagentFile, "utf8");
    const childEntriesBefore = readFileSync(fileOf(child), "utf8")
      .split("\n")
      .slice(1)
      .join("\n");

    removeSessionFile(fileOf(parent));

    const header = lines(fileOf(child))[0] as unknown as {
      parentSession?: string;
    };
    expect(header.parentSession).toBe(fileOf(grandparent));
    expect(statSync(fileOf(child)).mode & 0o777).toBe(0o640);
    // Only the header line is rewritten.
    expect(
      readFileSync(fileOf(child), "utf8").split("\n").slice(1).join("\n"),
    ).toBe(childEntriesBefore);
    // Marked subagent transcripts are left byte for byte alone.
    expect(readFileSync(subagentFile, "utf8")).toBe(before);
  });

  it("does not treat the old subagent marker as a reparenting exemption", () => {
    const parent = makeSession(["parent"]);
    const child = makeSession(["child"], { parentSession: fileOf(parent) });
    child.appendCustomEntry("pi-web:subagent", {});
    const file = fileOf(child);
    const entriesBefore = readFileSync(file, "utf8").split("\n").slice(1);

    removeSessionFile(fileOf(parent));

    expect(
      SessionManager.open(file).getHeader()?.parentSession,
    ).toBeUndefined();
    expect(readFileSync(file, "utf8").split("\n").slice(1)).toEqual(
      entriesBefore,
    );
  });

  it("reads only the deleted session's children past their header line", () => {
    const parent = makeSession(["parent"]);
    const child = fileOf(
      makeSession(["child"], { parentSession: fileOf(parent) }),
    );
    for (const text of ["unrelated", "also unrelated"]) makeSession([text]);
    vi.mocked(fs.readFileSync).mockClear();

    removeSessionFile(fileOf(parent));

    expect(vi.mocked(fs.readFileSync).mock.calls.map(([path]) => path)).toEqual(
      [child],
    );
  });

  it("replaces a child whole, so a write that fails halfway leaves it intact", async () => {
    const actual = await vi.importActual<typeof import("node:fs")>("node:fs");
    const parent = makeSession(["parent"]);
    const file = fileOf(
      makeSession(["child"], { parentSession: fileOf(parent) }),
    );
    const before = readFileSync(file, "utf8");
    vi.mocked(fs.writeFileSync).mockImplementationOnce(
      (path, data, options) => {
        // A disk that fills up after the first few bytes.
        actual.writeFileSync(path, (data as string).slice(0, 10), options);
        throw Object.assign(new Error("no space left on device"), {
          code: "ENOSPC",
        });
      },
    );

    removeSessionFile(fileOf(parent));

    expect(readFileSync(file, "utf8")).toBe(before);
    expect(
      readdirSync(sessionDir).filter((name) => name.endsWith(".tmp")),
    ).toEqual([]);
  });

  it("rewinds again after a failed rewind or a stale temporary file", () => {
    const manager = makeSession(["first", "second", "third"]);
    const file = fileOf(manager);
    chmodSync(file, 0o640);
    // The fixed name an earlier writer left behind after a crash.
    writeFileSync(`${file}.tmp${String(process.pid)}`, "stale");
    const prompts = manager
      .getEntries()
      .filter((entry) => userMessageText(entry) !== undefined);
    const before = readFileSync(file, "utf8");
    vi.mocked(fs.renameSync).mockImplementationOnce(() => {
      throw new Error("rename failed");
    });
    expect(() => rewindSessionFile(file, prompts[2]?.id ?? "")).toThrow(
      "rename failed",
    );
    expect(readFileSync(file, "utf8")).toBe(before);
    expect(
      readdirSync(sessionDir).filter((name) => name.endsWith(".tmp")),
    ).toEqual([]);

    expect(rewindSessionFile(file, prompts[2]?.id ?? "").text).toBe("third");
    expect(rewindSessionFile(file, prompts[1]?.id ?? "").text).toBe("second");
    expect(statSync(file).mode & 0o777).toBe(0o640);
  });

  it("rewinds to a user message, keeping earlier lines verbatim", () => {
    const manager = makeSession(["first", "second"]);
    const file = fileOf(manager);
    const entries = manager.getEntries();
    const firstAnswer = entries[1];
    const secondPrompt = entries[2];
    if (!firstAnswer || !secondPrompt) throw new Error("missing entries");
    manager.appendCustomEntry("web-pi:star", {
      targetId: firstAnswer.id,
      starred: true,
    });
    manager.appendSessionInfo("Named later");
    const kept = readFileSync(file, "utf8").split("\n").slice(0, 3).join("\n");

    const removed = rewindSessionFile(file, secondPrompt.id);

    expect(removed).toEqual({ text: "second", images: [] });
    const after = lines(file);
    expect(readFileSync(file, "utf8").split("\n").slice(0, 3).join("\n")).toBe(
      kept,
    );
    expect(after.map((entry) => entry.type)).toEqual([
      "session",
      "message",
      "message",
      "custom",
      "session_info",
      "custom",
    ]);
    const reopened = SessionManager.open(file);
    expect(reopened.getSessionName()).toBe("Named later");
    expect(reopened.getEntries().at(-1)).toMatchObject({
      type: "custom",
      customType: "web-pi-rewind",
    });
    expect(readStars(reopened.getEntries())).toEqual(new Set([firstAnswer.id]));
    // The reopened branch no longer contains the removed message.
    expect(
      reopened.getBranch().some((entry) => entry.id === secondPrompt.id),
    ).toBe(false);
  });

  it("copies a branch into a new file with its stars", () => {
    const manager = makeSession(["first", "second"]);
    const file = fileOf(manager);
    const entries = manager.getEntries();
    const firstAnswer = entries[1];
    if (!firstAnswer) throw new Error("missing entry");
    manager.appendCustomEntry("web-pi:star", {
      targetId: firstAnswer.id,
      starred: true,
    });

    const forked = branchToNewFile(
      SessionManager.open(file, dirname(file)),
      firstAnswer.id,
    );

    expect(dirname(forked.file)).toBe(dirname(file));
    const copy = SessionManager.open(forked.file, dirname(forked.file));
    expect(copy.getSessionId()).toBe(forked.id);
    expect(
      copy
        .getEntries()
        .filter((entry) => entry.type === "message")
        .map((entry) => userMessageText(entry) ?? "answer"),
    ).toEqual(["first", "answer"]);
    expect(readStars(copy.getEntries()).size).toBe(1);
    const header = copy.getHeader();
    expect(header?.parentSession).toBe(file);
    // The source file is untouched.
    expect(SessionManager.open(file).getEntries()).toHaveLength(5);
  });
});

describe("Pi session catalog", () => {
  it("forks and clones, stars included, from one read of the source", async () => {
    const manager = makeSession(["first", "second"]);
    const id = manager.getSessionId();
    const answerId = manager.getEntries()[1]?.id ?? "";
    manager.appendCustomEntry("web-pi:star", {
      targetId: answerId,
      starred: true,
    });
    const catalog = createPiSessionCatalog({ agentDir: root });
    const open = vi.spyOn(SessionManager, "open");
    const forked = await catalog.fork(id, answerId);
    const cloned = await catalog.clone(id);
    expect(open).toHaveBeenCalledTimes(2);
    const reopenedCatalog = createPiSessionCatalog({ agentDir: root });
    for (const copy of [forked.id, cloned]) {
      expect(dirname((await reopenedCatalog.pathOf(copy)) ?? "")).toBe(
        sessionDir,
      );
      const entries = (await reopenedCatalog.read(copy))?.entries ?? [];
      expect(readStars(entries)).toEqual(new Set([answerId]));
    }
  });

  it("reads the current folder without opening or rewriting the transcript", async () => {
    const manager = makeSession(["folder lookup"]);
    manager.appendSessionInfo("Name still comes from the transcript");
    const file = fileOf(manager);
    // SessionManager.open would append a newline to this synthetic fixture.
    writeFileSync(file, readFileSync(file, "utf8").trimEnd());
    const before = readFileSync(file, "utf8");
    const catalog = createPiSessionCatalog({ agentDir: root });
    const open = vi.spyOn(SessionManager, "open");
    expect(await catalog.folder(manager.getSessionId())).toBe(cwd);
    expect(open).not.toHaveBeenCalled();
    expect(readFileSync(file, "utf8")).toBe(before);

    const newline = before.indexOf("\n");
    const header = JSON.parse(before.slice(0, newline)) as Record<
      string,
      unknown
    >;
    writeFileSync(
      file,
      JSON.stringify({ ...header, cwd: "/repo/moved" }) + before.slice(newline),
    );
    expect(await catalog.folder(manager.getSessionId())).toBe("/repo/moved");
    expect((await catalog.read(manager.getSessionId()))?.summary.name).toBe(
      "Name still comes from the transcript",
    );
    rmSync(file);
    expect(await catalog.folder(manager.getSessionId())).toBeUndefined();
    expect(await catalog.folder("unknown")).toBeUndefined();
  });

  it("does not trust a remembered path with a malformed or mismatched header", async () => {
    const manager = makeSession(["header"]);
    const file = fileOf(manager);
    const catalog = createPiSessionCatalog({ agentDir: root });
    await catalog.list();
    writeFileSync(file, "not json\n");
    expect(await catalog.folder(manager.getSessionId())).toBeUndefined();
    const other = makeSession(["other"]);
    writeFileSync(file, readFileSync(fileOf(other)));
    expect(await catalog.folder(manager.getSessionId())).toBeUndefined();
  });

  it("stores a new session where the bundled Pi's SessionManager would", () => {
    // The SDK reads its default store from PI_CODING_AGENT_DIR and keeps the
    // cwd encoding private, so this is the one test that sets the variable:
    // it pins the mirrored encoding to whatever Pi is on PATH.
    const previous = process.env["PI_CODING_AGENT_DIR"];
    process.env["PI_CODING_AGENT_DIR"] = root;
    try {
      expect(defaultSessionDir(root, cwd)).toBe(
        SessionManager.create(cwd).getSessionDir(),
      );
    } finally {
      if (previous === undefined) delete process.env["PI_CODING_AGENT_DIR"];
      else process.env["PI_CODING_AGENT_DIR"] = previous;
    }
  });

  it("streams row metadata that matches the in-memory derivation", async () => {
    const manager = makeSession(["hello world", "again"]);
    const answers = manager
      .getEntries()
      .filter((entry) => entry.type === "message" && entry.id);
    const target = answers[1];
    if (!target) throw new Error("missing answer");
    manager.appendCustomEntry("web-pi:star", {
      targetId: target.id,
      starred: true,
    });
    manager.appendSessionInfo("  Named  ");

    const catalog = createPiSessionCatalog({ agentDir: root });
    const listed = await catalog.list();
    expect(listed.map((session) => session.cwd)).toEqual([cwd]);
    const id = manager.getSessionId();
    const row = await catalog.rowMetadata(id);
    const stored = await catalog.read(id);
    expect(row?.summary).toMatchObject({ id, cwd, name: "Named" });
    expect(row?.metadata).toEqual(
      rowMetadata(stored?.entries ?? [], {
        modifiedAt: row?.metadata.modifiedAt ?? "",
        fileSize: row?.metadata.fileSize ?? 0,
      }),
    );
    expect(row?.metadata).toMatchObject({
      name: "Named",
      firstMessage: "hello world",
      messageCount: 4,
      starCount: 1,
    });
  });

  it("keeps the exact UTF-16 preview of a large prompt in the row cache", async () => {
    const prefix = "😀\udc00x\ud800".padEnd(299, "x");
    const manager = makeSession([prefix + "y".repeat(55_000)]);
    const catalog = createPiSessionCatalog({ agentDir: root });
    await catalog.discover({ runtime: [] });
    const cached = await catalog.rowMetadata(manager.getSessionId());
    expect(cached?.metadata.firstMessage).toBe(`${prefix}…`);
  });

  it("ignores old star metadata without rewriting it on read", async () => {
    const manager = makeSession(["old star"]);
    const reply = manager.getEntries()[1];
    if (!reply) throw new Error("missing answer");
    manager.appendCustomEntry("pi-web:star", {
      targetId: reply.id,
      starred: true,
    });
    const file = fileOf(manager);
    const before = readFileSync(file, "utf8");
    const catalog = createPiSessionCatalog({ agentDir: root });
    await catalog.list();

    expect(
      (await catalog.rowMetadata(manager.getSessionId()))?.metadata.starCount,
    ).toBe(0);
    expect(
      readStars((await catalog.read(manager.getSessionId()))?.entries ?? []),
    ).toEqual(new Set());
    expect(readFileSync(file, "utf8")).toBe(before);
  });

  it("renames, stars only answers, and deletes", async () => {
    const manager = makeSession(["hello"]);
    const catalog = createPiSessionCatalog({ agentDir: root });
    const id = manager.getSessionId();
    await catalog.list();

    await catalog.rename(id, "Renamed");
    expect((await catalog.rowMetadata(id))?.metadata.name).toBe("Renamed");

    const entries = manager.getEntries();
    const prompt = entries[0];
    const reply = entries[1];
    if (!prompt || !reply) throw new Error("missing entries");
    await expect(catalog.setStar(id, prompt.id, true)).rejects.toThrow(
      /assistant answer/,
    );
    await catalog.setStar(id, reply.id, true);
    expect((await catalog.rowMetadata(id))?.metadata.starCount).toBe(1);
    expect(
      SessionManager.open(fileOf(manager)).getEntries().at(-1),
    ).toMatchObject({
      type: "custom",
      customType: "web-pi:star",
      data: { targetId: reply.id, starred: true },
    });

    await catalog.remove(id);
    expect(await catalog.read(id)).toBeUndefined();
  });

  it("shares cold star probes across tabs and only reprobes a changed revision", async () => {
    const target = makeSession(["target"]);
    const targetId = target.getLeafId();
    for (const manager of [
      target,
      makeSession(["b"]),
      makeSession(["c"]),
      makeSession(["d"]),
    ]) {
      manager.appendCustomEntry("padding", "x".repeat(300_000));
    }
    const catalog = createPiSessionCatalog({ agentDir: root });
    const scan = () => catalog.discover({ runtime: [], starredOnly: true });
    const tabs = () => Promise.all([scan(), scan(), scan()]);
    const probes = vi.mocked(fsp.open).mockClear();
    const folds = vi.mocked(fs.createReadStream).mockClear();
    for (const result of await tabs()) expect(result.summaries).toEqual([]);
    expect(probes).toHaveBeenCalledTimes(4);
    expect(folds).not.toHaveBeenCalled();

    probes.mockClear();
    await tabs();
    expect(probes).not.toHaveBeenCalled();
    expect(folds).not.toHaveBeenCalled();

    target.appendCustomEntry("web-pi:star", { targetId, starred: true });
    for (const result of await tabs()) {
      expect(result.rows?.get(target.getSessionId())?.metadata.starCount).toBe(
        1,
      );
    }
    expect(probes).toHaveBeenCalledTimes(1);
    expect(folds).toHaveBeenCalledTimes(1);
  });

  it("does not cache a negative if the EOF revision cannot be verified", async () => {
    const manager = makeSession(["target"]);
    manager.appendCustomEntry("padding", "x".repeat(100_000));
    const catalog = createPiSessionCatalog({ agentDir: root });
    const scan = () => catalog.discover({ runtime: [], starredOnly: true });
    const stat = vi.mocked(fsp.stat);
    const original = stat.getMockImplementation();
    if (!original) throw new Error("Missing stat");
    stat
      .mockImplementationOnce(original)
      .mockRejectedValueOnce(new Error("unavailable"));
    await Promise.all([scan(), scan()]);
    stat.mockClear();
    await scan();
    expect(stat).toHaveBeenCalledTimes(2); // Inventory and another EOF check.
    stat.mockClear();
    await scan();
    expect(stat).toHaveBeenCalledTimes(1);
  });

  it.each(["star", "unstar", "remove"])(
    "does not reuse a pre-%s inventory for starred discovery",
    async (action) => {
      const manager = makeSession(["target"]);
      const id = manager.getSessionId();
      const reply = manager.getLeafId();
      if (!reply) throw new Error("Missing answer");
      // Start the star race from a cached negative, not a fully parsed row.
      manager.appendCustomEntry("padding", "x".repeat(100_000));
      const other = fileOf(makeSession(["other"]));
      const catalog = createPiSessionCatalog({ agentDir: root });
      const scan = () => catalog.discover({ runtime: [], starredOnly: true });
      if (action !== "star") await catalog.setStar(id, reply, true);
      await scan();
      // Freeze the inventory after it has seen the target but before publishing.
      const seen = Promise.withResolvers<undefined>();
      const release = Promise.withResolvers<undefined>();
      const stat = vi.mocked(fsp.stat).getMockImplementation();
      if (!stat) throw new Error("Missing stat");
      vi.mocked(fsp.stat).mockImplementation(async (...args) => {
        const info = await stat(...args);
        if (args[0] === fileOf(manager)) seen.resolve(undefined);
        if (args[0] === other) await release.promise;
        return info;
      });
      const older = catalog.list();
      await seen.promise;
      vi.mocked(fsp.stat).mockImplementation(stat);
      if (action === "remove") await catalog.remove(id);
      else await catalog.setStar(id, reply, action === "star");
      const fresh = scan();
      release.resolve(undefined);
      const result = await fresh;
      await older;
      if (action === "remove") {
        expect(result.summaries.some((s) => s.id === id)).toBe(false);
        expect(await catalog.pathOf(id)).toBeUndefined();
      } else
        expect(result.rows?.get(id)?.metadata.starCount).toBe(
          action === "star" ? 1 : 0,
        );
    },
  );

  it("says nothing rather than throwing for a file Pi has not written", async () => {
    const catalog = createPiSessionCatalog({ agentDir: root });
    // The runtime remembers where a new session will live before Pi flushes
    // it; the sidebar row must not 500 over that.
    catalog.remember(
      "01999999-9999-7999-8999-999999999999",
      join(sessionDir, "not-written-yet.jsonl"),
    );
    expect(
      await catalog.rowMetadata("01999999-9999-7999-8999-999999999999"),
    ).toBeUndefined();
  });

  it.each(["header", "stream"])(
    "omits a file removed before the %s read",
    async (phase) => {
      const removed = makeSession(["removed"]);
      const kept = makeSession(["kept"]);
      const file = fileOf(removed);
      const catalog = createPiSessionCatalog({ agentDir: root });
      await catalog.pathOf(removed.getSessionId());
      if (phase === "header") {
        const stat = fsp.stat;
        vi.spyOn(fsp, "stat").mockImplementationOnce(async (...args) => {
          const info = await stat(...args);
          rmSync(file);
          return info;
        });
      } else {
        const createReadStream = fs.createReadStream;
        vi.spyOn(fs, "createReadStream").mockImplementationOnce((...args) => {
          rmSync(file);
          return createReadStream(...args);
        });
      }
      expect(await catalog.rowMetadata(removed.getSessionId())).toBeUndefined();
      expect(
        (await catalog.rowMetadata(kept.getSessionId()))?.metadata,
      ).toMatchObject({
        firstMessage: "kept",
        messageCount: 2,
      });
    },
  );

  it("does not hide unexpected errors while reading metadata", async () => {
    const manager = makeSession(["hello"]);
    const catalog = createPiSessionCatalog({ agentDir: root });
    await catalog.pathOf(manager.getSessionId());
    vi.spyOn(fs, "createReadStream").mockImplementationOnce(() => {
      throw new TypeError("unexpected reader bug");
    });
    await expect(catalog.rowMetadata(manager.getSessionId())).rejects.toThrow(
      "unexpected reader bug",
    );
  });

  it("skips malformed JSONL lines and retains the latest title on repeated reads", async () => {
    const manager = makeSession(["hello"]);
    manager.appendSessionInfo("Old title");
    manager.appendSessionInfo("Latest title");
    const file = fileOf(manager);
    writeFileSync(file, `${readFileSync(file, "utf8")}not json\n`);
    const catalog = createPiSessionCatalog({ agentDir: root });
    const first = await catalog.rowMetadata(manager.getSessionId());
    expect(first?.metadata).toMatchObject({
      name: "Latest title",
      firstMessage: "hello",
      messageCount: 2,
    });
    expect(await catalog.rowMetadata(manager.getSessionId())).toEqual(first);
  });

  it("caches one row, whichever read reached the file first", async () => {
    const id = makeSession(["hello"]).getSessionId();
    const direct = createPiSessionCatalog({ agentDir: root });
    const first = await direct.rowMetadata(id);
    expect(await direct.rowMetadata(id)).toStrictEqual(first);
    const discovering = createPiSessionCatalog({ agentDir: root });
    await discovering.discover({ runtime: [] });
    expect(await discovering.rowMetadata(id)).toStrictEqual(first);
  });

  it("re-reads a file that changed instead of serving the cached counts", async () => {
    const manager = makeSession(["hello"]);
    const catalog = createPiSessionCatalog({ agentDir: root });
    const id = manager.getSessionId();
    await catalog.list();
    expect((await catalog.rowMetadata(id))?.metadata.messageCount).toBe(2);

    manager.appendMessage({ role: "user", content: "more", timestamp: 2 });
    // The cache is keyed by file and stamped by size and mtime, so the older
    // stamp cannot linger and win.
    expect((await catalog.rowMetadata(id))?.metadata.messageCount).toBe(3);
  });

  it.each([
    { shape: "flat", text: "" },
    { shape: "nested", text: "  Explain\n\tthese images  " },
  ])(
    "restores $shape images and text '$text' when forking and rewinding saved history",
    async ({ shape, text }) => {
      const manager = makeSession(["earlier"]);
      const earlier = manager.getBranch();
      const images = [
        { data: "AAEC/w==", mimeType: "image/png" },
        { data: "//79AA==", mimeType: "image/jpeg" },
      ];
      const content = [
        ...(text ? [{ type: "text", text }] : []),
        ...images.map((image) =>
          shape === "flat"
            ? { type: "image", ...image }
            : {
                type: "image",
                source: {
                  type: "base64",
                  data: image.data,
                  media_type: image.mimeType,
                },
              },
        ),
      ];
      const targetId = manager.appendMessage({
        role: "user",
        content: content as never,
        timestamp: 3,
      });
      manager.appendMessage(answer("later answer"));
      const file = fileOf(manager);
      const before = readFileSync(file, "utf8");
      const catalog = createPiSessionCatalog({ agentDir: root });
      await catalog.list();
      const id = manager.getSessionId();

      const forked = await catalog.fork(id, targetId);
      expect(forked).toMatchObject({ text, images });
      expect(readFileSync(file, "utf8")).toBe(before);
      expect((await catalog.read(forked.id))?.branch).toEqual(earlier);

      const recalled = await catalog.rewind(id, targetId);
      expect(recalled).toEqual({ text, images });
      const reopened = SessionManager.open(file);
      expect(
        reopened.getEntries().filter((entry) => entry.type === "message"),
      ).toEqual(earlier);
      expect(
        reopened.getBranch().filter((entry) => entry.type === "message"),
      ).toEqual(earlier);
    },
  );

  it("does not offer tool-result images for editing or destructively rewind them", async () => {
    const manager = makeSession(["hello"]);
    const targetId = manager.appendMessage({
      role: "toolResult",
      toolCallId: "call",
      toolName: "read",
      isError: false,
      timestamp: 3,
      content: [
        { type: "text", text: "tool output" },
        { type: "image", data: "AAAA", mimeType: "image/png" },
      ],
    });
    const file = fileOf(manager);
    const before = readFileSync(file, "utf8");
    const catalog = createPiSessionCatalog({ agentDir: root });
    await catalog.list();
    const forked = await catalog.fork(manager.getSessionId(), targetId);
    expect(forked).toMatchObject({ text: "", images: [] });
    await expect(
      catalog.rewind(manager.getSessionId(), targetId),
    ).rejects.toThrow("Rewind requires an existing user message");
    expect(readFileSync(file, "utf8")).toBe(before);
  });

  it("estimates context at an ordinary saved answer", async () => {
    const manager = makeSession(["hello"]);
    const catalog = createPiSessionCatalog({ agentDir: root });
    const id = manager.getSessionId();
    await catalog.list();
    const entries = manager.getEntries();
    const last = entries.at(-1);
    if (!last) throw new Error("missing entry");
    expect(catalog.contextTokensAt(id, entries, last.id)).toBeGreaterThan(0);
  });
});

describe("ordinary discovery during live saves", () => {
  async function fixture() {
    const manager = makeSession(["live"]);
    const catalog = createPiSessionCatalog({ agentDir: root });
    const [summary] = await catalog.list();
    if (!summary) throw new Error("Missing session");
    const live = {
      ...summary,
      live: true,
      running: true,
      lastUserAt: "2026-01-01T00:00:00.000Z",
    };
    return { manager, catalog, live, file: fileOf(manager) };
  }

  // Let inventory see the old revision, then write just before validation.
  function onValidation(write: () => void) {
    const stats = vi.mocked(fsp.stat);
    const stat = stats.getMockImplementation();
    if (!stat) throw new Error("Missing stat");
    stats.mockImplementationOnce(stat).mockImplementationOnce((...args) => {
      write();
      return stat(...args);
    });
  }

  it.each(["cached", "streamed"])(
    "keeps a %s runtime through repeated appends, selected or not, without caching a moving row",
    async (source) => {
      const { manager, catalog, live } = await fixture();
      const runtime = [live];
      const streams = vi.mocked(fs.createReadStream);
      const open = streams.getMockImplementation();
      if (!open) throw new Error("Missing stream");
      for (const selectedId of [live.id, undefined]) {
        if (source === "cached") await catalog.discover({ runtime });
        else manager.appendSessionInfo("Next turn");
        onValidation(() => manager.appendSessionInfo("First save"));
        // Every further pass also races a save, so retrying until stable
        // cannot produce this row.
        streams.mockImplementation((...args) => {
          const stream = open(...args);
          stream.once("end", () => manager.appendSessionInfo("Still saving"));
          return stream;
        });
        try {
          const { summaries } = await catalog.discover({ runtime, selectedId });
          expect(summaries).toMatchObject([
            {
              id: live.id,
              live: true,
              running: true,
              lastUserAt: live.lastUserAt,
            },
          ]);
        } finally {
          streams.mockImplementation(open);
        }
        streams.mockClear();
        expect((await catalog.rowMetadata(live.id))?.metadata.name).toBe(
          "Still saving",
        );
        expect(streams).toHaveBeenCalledTimes(1);
      }
    },
  );

  it("honors a delegation appended after a cached live classification", async () => {
    const { manager, catalog, live } = await fixture();
    const runtime = [live];
    await catalog.discover({ runtime });
    onValidation(() =>
      manager.appendCustomEntry(DELEGATION_TYPE, {
        version: 1,
        childSessionId: live.id,
        parentSessionId: "parent",
        agent: "coder",
        handle: "task",
      }),
    );
    const { summaries } = await catalog.discover({ runtime });
    expect(summaries).toMatchObject([
      { inspectionOnly: true, delegation: { parentSessionId: "parent" } },
    ]);
    expect(summaries[0]?.live).not.toBe(true);
  });

  it("rejects growing revisions for exact admission, metadata and starred discovery", async () => {
    const { manager, catalog, live } = await fixture();
    const race = () => {
      onValidation(() => manager.appendSessionInfo("Saving"));
    };
    race();
    expect(await catalog.classification(live.id)).toEqual({
      kind: "unavailable",
    });
    race();
    expect(await catalog.rowMetadata(live.id)).toBeUndefined();
    race();
    const starred = await catalog.discover({
      runtime: [live],
      starredOnly: true,
    });
    expect(starred.summaries).toEqual([]);
    expect(starred.rows?.size).toBe(0);
  });

  it("does not recover a growing copy of a duplicate ID", async () => {
    const { manager, catalog, live, file } = await fixture();
    const copy = join(sessionDir, "copy.jsonl");
    writeFileSync(copy, readFileSync(file));
    const streams = vi.mocked(fs.createReadStream);
    const open = streams.getMockImplementation();
    if (!open) throw new Error("Missing stream");
    const append = (...args: Parameters<typeof fs.createReadStream>) => {
      const stream = open(...args);
      if (args[0] === file)
        stream.once("end", () => manager.appendSessionInfo("Saving"));
      return stream;
    };
    streams.mockImplementationOnce(append).mockImplementationOnce(append);
    const { summaries } = await catalog.discover({ runtime: [live] });
    expect(summaries.map((s) => s.filePath)).toEqual([copy]);
  });

  it.each(["replacement", "changed header", "unreadable"])(
    "does not substitute a runtime when validation fails: %s",
    async (failure) => {
      const { catalog, live, file } = await fixture();
      const runtime = [live];
      await catalog.discover({ runtime });
      onValidation(() => {
        const content = `${readFileSync(file, "utf8")}\n`;
        if (failure === "replacement") {
          writeFileSync(`${file}.next`, content);
          fs.renameSync(`${file}.next`, file);
        } else if (failure === "changed header") {
          writeFileSync(file, content.replace(live.id, `${live.id}-new`));
        } else {
          throw new Error("Cannot stat file");
        }
      });
      expect((await catalog.discover({ runtime })).summaries).toEqual([]);
    },
  );
});

describe("opportunistic starred discovery", () => {
  const probes = vi.mocked(fsp.open);
  const folds = vi.mocked(fs.createReadStream);
  const stats = vi.mocked(fsp.stat);
  let catalog: ReturnType<typeof createPiSessionCatalog>;
  let target: SessionManager;
  let answerId: string;
  const ordinary = () => catalog.discover({ runtime: [] });
  const starred = () => catalog.discover({ runtime: [], starredOnly: true });

  beforeEach(() => {
    // Six large files outside the adaptive prefix, only one a possible hit.
    target = makeSession(["older answer"]);
    answerId = target.getLeafId() ?? "";
    target.appendCustomEntry("web-pi:star", {
      targetId: answerId,
      starred: true,
    });
    for (const manager of [
      target,
      ...Array.from({ length: 5 }, () => makeSession(["older"])),
    ]) {
      manager.appendCustomEntry("padding", "x".repeat(100_000));
      fs.utimesSync(fileOf(manager), 1, 1);
    }
    for (let i = 0; i < 51; i++)
      fs.utimesSync(fileOf(makeSession(["recent"])), 100 + i, 100 + i);
    probes.mockClear();
    folds.mockClear();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    catalog = createPiSessionCatalog({ agentDir: root, warmStarred: true });
  });

  afterEach(async () => {
    await catalog.dispose();
    vi.useRealTimers();
    probes.mockReset();
    stats.mockReset();
  });

  it("returns ordinary pages first, then warms once without listing again or resolving projects", async () => {
    const world = createFakeWorld();
    const projects = vi.spyOn(world.projects, "resolveAll");
    const app = createWebApp({
      workspace: createWorkspace({ ...world, sessions: catalog }),
      defaultCwd: root,
      staticRoot: "static",
    });
    await catalog.list();
    expect(vi.getTimerCount()).toBe(0);
    const pages = await Promise.all([
      app.request("/sidebar"),
      app.request("/sidebar/rows"),
    ]);
    for (const page of pages) expect(page.status).toBe(200);
    expect(folds).toHaveBeenCalledTimes(51);
    expect(vi.getTimerCount()).toBe(1);
    vi.advanceTimersByTime(999);
    expect(probes).not.toHaveBeenCalled();
    stats.mockClear();
    projects.mockClear();
    vi.advanceTimersByTime(1);
    await vi.waitFor(() => {
      expect(stats).toHaveBeenCalledTimes(6);
    });
    expect(projects).not.toHaveBeenCalled();
    expect(probes).toHaveBeenCalledTimes(6);
    expect(folds).toHaveBeenCalledTimes(52);
    await ordinary();
    expect(vi.getTimerCount()).toBe(0);
    const result = await app.request("/sidebar?starred=1");
    expect(await result.text()).toContain(`id="row-${target.getSessionId()}"`);
    expect(probes).toHaveBeenCalledTimes(6);
    expect(folds).toHaveBeenCalledTimes(52);
  });

  it("lets an immediate filter replace the grace timer, even across tabs", async () => {
    await ordinary();
    for (const result of await Promise.all([starred(), starred()]))
      expect(result.rows?.get(target.getSessionId())?.metadata.starCount).toBe(
        1,
      );
    expect(probes).toHaveBeenCalledTimes(6);
    await ordinary();
    expect(vi.getTimerCount()).toBe(0);
  });

  function holdWorkers() {
    const gate = Promise.withResolvers<undefined>();
    const open = probes.getMockImplementation();
    if (!open) throw new Error("Missing open");
    for (let i = 0; i < 2; i++)
      probes.mockImplementationOnce(async (...args) => {
        await gate.promise;
        return open(...args);
      });
    return () => {
      gate.resolve(undefined);
    };
  }

  it("shares the two busy probes while foreground filters start the rest immediately", async () => {
    await ordinary();
    const release = holdWorkers();
    try {
      await vi.advanceTimersByTimeAsync(1000);
      expect(probes).toHaveBeenCalledTimes(2);
      const tabs = Promise.all([starred(), starred()]);
      await vi.waitFor(() => {
        expect(probes).toHaveBeenCalledTimes(6);
      });
      release();
      for (const result of await tabs)
        expect(
          result.rows?.get(target.getSessionId())?.metadata.starCount,
        ).toBe(1);
      expect(probes).toHaveBeenCalledTimes(6);
      expect(folds).toHaveBeenCalledTimes(52);
    } finally {
      release();
    }
  });

  it("lets exact admission bypass a warm probe and reuses its completed fold", async () => {
    await ordinary();
    const gate = Promise.withResolvers<undefined>();
    const open = probes.getMockImplementation();
    if (!open) throw new Error("Missing open");
    probes.mockImplementation(async (...args) => {
      if (args[0] === fileOf(target)) await gate.promise;
      return open(...args);
    });
    try {
      vi.advanceTimersByTime(1000);
      await vi.waitFor(() => {
        expect(probes).toHaveBeenCalledWith(fileOf(target), "r");
      });
      expect(await catalog.classification(target.getSessionId())).toMatchObject(
        {
          kind: "classified",
        },
      );
      gate.resolve(undefined);
      await catalog.dispose();
      expect(folds).toHaveBeenCalledTimes(52);
    } finally {
      gate.resolve(undefined);
    }
  });

  it("yields to an ordinary refresh and stops admitting files on shutdown", async () => {
    await ordinary();
    const gate = Promise.withResolvers<undefined>();
    const stat = stats.getMockImplementation();
    if (!stat) throw new Error("Missing stat");
    stats.mockImplementationOnce(async (...args) => {
      await gate.promise;
      return stat(...args);
    });
    const refresh = ordinary();
    const release = holdWorkers();
    try {
      await vi.advanceTimersByTimeAsync(1000);
      expect(probes).not.toHaveBeenCalled();
      gate.resolve(undefined);
      await refresh;
      await vi.waitFor(() => {
        expect(probes).toHaveBeenCalledTimes(2);
      });
      const drained = catalog.dispose();
      release();
      await drained;
      expect(probes).toHaveBeenCalledTimes(2);
    } finally {
      gate.resolve(undefined);
      release();
    }
  });

  it("clears a pending timer on shutdown and leaves isolated catalogs inert by default", async () => {
    await ordinary();
    await catalog.dispose();
    await createPiSessionCatalog({ agentDir: root }).discover({ runtime: [] });
    expect(vi.getTimerCount()).toBe(0);
    expect(probes).not.toHaveBeenCalled();
  });

  it.each([
    { first: "warm", addStar: true },
    { first: "filter", addStar: false },
  ])(
    "shows the external star edit immediately when the $first EOF check finishes first",
    async ({ first, addStar }) => {
      function edit(starred: boolean) {
        target.appendCustomEntry("web-pi:star", {
          targetId: answerId,
          starred,
        });
      }
      if (addStar) {
        edit(false);
        fs.utimesSync(fileOf(target), 1, 1);
      }
      await ordinary();
      const stat = stats.getMockImplementation();
      if (!stat) throw new Error("Missing stat");
      const warmChecked = Promise.withResolvers<undefined>();
      const releaseWarm = Promise.withResolvers<undefined>();
      let calls = 0;
      stats.mockImplementation(async (...args) => {
        const info = await stat(...args);
        if (args[0] !== fileOf(target)) return info;
        // The second stat is the filter's inventory; the third is its EOF.
        calls++;
        if (calls === 1) {
          warmChecked.resolve(undefined);
          await releaseWarm.promise;
        } else if (calls === 3 && first === "warm") {
          releaseWarm.resolve(undefined);
          await catalog.dispose(); // Drain the old fold before returning this stat.
        }
        return info;
      });
      try {
        vi.advanceTimersByTime(1000);
        await warmChecked.promise;
        edit(addStar);
        const count = async () =>
          (await starred()).rows?.get(target.getSessionId())?.metadata
            .starCount;
        expect(await count()).toBe(Number(addStar));
        releaseWarm.resolve(undefined);
        await catalog.dispose();
        probes.mockClear();
        folds.mockClear();
        expect(await count()).toBe(Number(addStar));
        expect(probes).not.toHaveBeenCalled();
        expect(folds).not.toHaveBeenCalled();
      } finally {
        releaseWarm.resolve(undefined);
      }
    },
  );
});
