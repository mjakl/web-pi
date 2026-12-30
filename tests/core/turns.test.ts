import type { TranscriptItem } from "@core/transcript";
import {
  activityLabel,
  groupTurns,
  transcriptRows,
  toolFilePath,
  isEditToolName,
  isWriteToolName,
  PAGE_SIZE,
  pageItems,
  timestampedEntries,
} from "@core/turns";
import { describe, expect, it } from "vitest";

function user(id: string): TranscriptItem {
  return {
    kind: "user",
    entryId: id,
    text: `ask ${id}`,
    images: [],
    timestamp: "2026-09-10T00:00:00.000Z",
  };
}

type Usage = {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  total: number;
};

function assistant(
  id: string,
  blocks: unknown[],
  usage?: Usage,
): TranscriptItem {
  return {
    kind: "assistant",
    entryId: id,
    model: "fake-1",
    provider: "fake",
    blocks: blocks as never,
    stopReason: "stop",
    timestamp: "2026-09-10T00:00:00.000Z",
    ...(usage === undefined ? {} : { usage }),
  };
}

const tool = (id: string) => ({
  kind: "tool" as const,
  call: { id, name: "read", arguments: {}, preview: "x" },
});
const text = (value: string) => ({ kind: "text" as const, text: value });
const thinking = {
  kind: "thinking" as const,
  index: 0,
  text: "hm",
  deferred: false,
};

/** A tool call with a result, the shape the written-files rule reads. */
function writeCall(id: string, name: string, args: unknown, isError = false) {
  return {
    kind: "tool" as const,
    call: {
      id,
      name,
      arguments: args,
      preview: "x",
      result: { entryId: `r${id}`, text: "ok", isError, images: [] },
    },
  };
}

describe("written files", () => {
  it("accepts the decorated names an MCP server exposes", () => {
    expect(
      ["write", "write_file", "fs.write", "mcp_write"].every(isWriteToolName),
    ).toBe(true);
    expect(
      ["edit", "str_replace_editor", "fs.edit", "replace_editor"].every(
        isEditToolName,
      ),
    ).toBe(true);
    expect(isWriteToolName("read")).toBe(false);
    expect(isEditToolName("grep")).toBe(false);
  });

  it("lists the files a turn wrote, once each, in first-seen order", () => {
    const [turn] = groupTurns([
      user("u1"),
      assistant("a1", [
        writeCall("c1", "write", { file_path: "/repo/a.ts" }),
        writeCall("c2", "edit", { path: "/repo/b.ts" }),
        writeCall("c3", "edit", { file_path: "/repo/a.ts" }),
      ]),
      assistant("a2", [text("done")]),
    ]);
    expect(turn?.written).toEqual(["/repo/a.ts", "/repo/b.ts"]);
  });

  it("ignores failed writes, calls with no result, and other tools", () => {
    const [turn] = groupTurns([
      user("u1"),
      assistant("a1", [
        writeCall("c1", "write", { file_path: "/repo/failed.ts" }, true),
        {
          kind: "tool" as const,
          call: {
            id: "c2",
            name: "edit",
            arguments: { file_path: "/repo/pending.ts" },
            preview: "x",
          },
        },
        writeCall("c3", "read", { file_path: "/repo/read.ts" }),
        writeCall("c4", "write", { contents: "no path" }),
      ]),
      assistant("a2", [text("done")]),
    ]);
    expect(turn?.written).toEqual([]);
  });

  it("resolves a path a tool reported relative to the folder it ran in", () => {
    const items = [
      user("u1"),
      assistant("a1", [
        writeCall("c1", "write", { file_path: "src/a.ts" }),
        writeCall("c2", "edit", { file_path: "/abs/b.ts" }),
      ]),
      assistant("a2", [text("done")]),
    ];
    const [turn] = groupTurns(items, "/repo");
    expect(turn?.written).toEqual(["/repo/src/a.ts", "/abs/b.ts"]);
  });

  it("follows Pi's path rules: one leading @ goes, a home path is no chip", () => {
    const [turn] = groupTurns(
      [
        user("u1"),
        assistant("a1", [
          writeCall("c1", "write", { file_path: "@src/a.ts" }),
          writeCall("c2", "edit", { path: "~/notes.md" }),
          writeCall("c3", "write", { path: "@~/notes.md" }),
        ]),
        assistant("a2", [text("done")]),
      ],
      "/repo",
    );
    expect(turn?.written).toEqual(["/repo/src/a.ts"]);
  });
});

describe("toolFilePath", () => {
  it("links a read, write, or edit path and nothing else", () => {
    const call = (name: string, args: unknown) => ({ name, arguments: args });
    expect(toolFilePath(call("read", { path: "src/a.ts" }), "/repo")).toBe(
      "/repo/src/a.ts",
    );
    expect(toolFilePath(call("edit", { file_path: "/abs/b.ts" }))).toBe(
      "/abs/b.ts",
    );
    expect(
      toolFilePath(call("grep", { path: "src" }), "/repo"),
    ).toBeUndefined();
    expect(
      toolFilePath(call("read", { path: "src/*.ts" }), "/repo"),
    ).toBeUndefined();
  });

  it("strips one leading @ as Pi does, and refuses a home path", () => {
    const call = (path: string) => ({ name: "read", arguments: { path } });
    expect(toolFilePath(call("@src/a.ts"), "/repo")).toBe("/repo/src/a.ts");
    expect(toolFilePath(call("@@src/a.ts"), "/repo")).toBe("/repo/@src/a.ts");
    expect(toolFilePath(call("~/notes.md"), "/repo")).toBeUndefined();
    expect(toolFilePath(call("@~/notes.md"), "/repo")).toBeUndefined();
    expect(toolFilePath(call("@"), "/repo")).toBeUndefined();
  });
});

describe("groupTurns", () => {
  it("keeps prose in order between adjacent runs, including mid-turn", () => {
    const items = [
      assistant("a1", [thinking, tool("c1"), text("progress"), tool("c2")]),
      assistant("a2", [thinking, tool("c3"), text("answer")]),
    ];
    for (const prefix of [[], [user("u1")]]) {
      const [turn] = groupTurns([...prefix, ...items]);
      expect(turn?.answerId).toBe("a2");
      expect(transcriptRows(turn?.items ?? [])).toMatchObject([
        { kind: "activity", items: [{ blocks: [thinking, tool("c1")] }] },
        {
          kind: "visible",
          item: { entryId: "a1", blocks: [text("progress")] },
        },
        {
          kind: "activity",
          items: [{ blocks: [tool("c2")] }, { blocks: [thinking, tool("c3")] }],
        },
        { kind: "visible", item: { entryId: "a2", blocks: [text("answer")] } },
      ]);
    }
  });

  it("leaves the turn's usage on the answer alone", () => {
    const usage = {
      input: 10,
      output: 2,
      cacheRead: 3,
      cacheWrite: 0,
      total: 15,
    };
    const [work, answer] = transcriptRows([
      assistant("a1", [thinking, text("here it is")], usage),
    ]);
    expect(work?.kind === "activity" && work.items[0]?.usage).toBeUndefined();
    expect(answer).toMatchObject({
      kind: "visible",
      item: { entryId: "a1", usage },
    });
  });

  it.each<TranscriptItem>([
    user("u1"),
    {
      kind: "compaction",
      entryId: "c1",
      summary: "Earlier context",
      readFiles: [],
      modifiedFiles: [],
      tokensBefore: 10,
      timestamp: "",
    },
    {
      kind: "branch_summary",
      entryId: "b1",
      summary: "Earlier branch",
      timestamp: "",
    },
  ])("preserves a mid-turn prefix before a $kind boundary", (boundary) => {
    const prefix = [
      assistant("a1", [thinking, tool("c1")]),
      assistant("a2", [text("Earlier answer")]),
    ];
    const answer = assistant("a3", [text("Later answer")]);
    const turns = groupTurns([...prefix, boundary, answer]);

    expect(turns).toHaveLength(2);
    expect(turns[0]).toMatchObject({
      items: prefix,
      answerId: "a2",
    });
    expect(turns[0]?.boundary).toBeUndefined();
    expect(turns[1]).toMatchObject({
      boundary,
      items: [answer],
      answerId: "a3",
    });
  });

  it("folds tools even when no answer follows", () => {
    const [turn] = groupTurns([user("u1"), assistant("a1", [tool("c1")])]);
    expect(turn?.answerId).toBeUndefined();
    expect(transcriptRows(turn?.items ?? [])).toMatchObject([
      { kind: "activity" },
    ]);
  });

  it("starts a new turn at every user message and compaction", () => {
    const turns = groupTurns([
      user("u1"),
      assistant("a1", [text("one")]),
      {
        kind: "compaction",
        entryId: "c1",
        summary: "s",
        readFiles: [],
        modifiedFiles: [],
        tokensBefore: 10,
        timestamp: "",
      },
      user("u2"),
      assistant("a2", [text("two")]),
    ]);
    expect(turns.map((turn) => turn.boundary?.entryId)).toEqual([
      "u1",
      "c1",
      "u2",
    ]);
  });

  it("drops blocks a settled message would render blank", () => {
    const [turn] = groupTurns([
      user("u1"),
      assistant("a1", [
        text("  "),
        { kind: "thinking", index: 0, text: "", deferred: false },
        { kind: "thinking", index: 1, text: " \n\t", deferred: false },
        text("kept"),
      ]),
    ]);
    expect(turn?.items).toMatchObject([{ blocks: [text("kept")] }]);
  });
});

describe("timestampedEntries", () => {
  it("marks the answer before each question and the last one", () => {
    const marked = timestampedEntries([
      user("u1"),
      assistant("a1", [text("one")]),
      assistant("a2", [text("two")]),
      user("u2"),
      assistant("a3", [text("three")]),
    ]);
    expect([...marked]).toEqual(["a2", "a3"]);
  });
});

describe("pageItems", () => {
  const items = [
    user("u1"),
    assistant("a1", [text("one")]),
    user("u2"),
    assistant("a2", [text("two")]),
    user("u3"),
    assistant("a3", [text("three")]),
  ];
  /** Twice as many cards as one page holds: u0, a0, … u49, a49. */
  const long = Array.from({ length: PAGE_SIZE }, (_, index) => [
    user(`u${String(index)}`),
    assistant(`a${String(index)}`, [text(String(index))]),
  ]).flat();

  it("takes the plain tail, mid-turn or not", () => {
    const page = pageItems(long.slice(0, -1));
    expect(page.items).toHaveLength(PAGE_SIZE);
    expect(page.oldestId).toBe("a24");
    expect(page.items.at(-1)?.entryId).toBe("u49");
    expect(page.hasMore).toBe(true);
  });

  it("counts the tail in entries when the branch is given", () => {
    // Every answer stands for two entries, its call and the result, so a page
    // of entries holds fewer cards than counting cards would have shown.
    const entryIds = long.flatMap((item) =>
      item.kind === "assistant"
        ? [item.entryId, `${item.entryId}r`]
        : [item.entryId],
    );
    const page = pageItems(long, { entryIds });
    expect(page.oldestId).toBe("u33");
    expect(page.items).toHaveLength(34);
    expect(page.hasMore).toBe(true);
  });

  it("never widens a tail past its size on a session with one long turn", () => {
    const turn = [
      user("u1"),
      ...Array.from({ length: PAGE_SIZE + 10 }, (_, index) =>
        assistant(`a${String(index)}`, [text(String(index))]),
      ),
    ];
    const page = pageItems(turn);
    expect(page.items).toHaveLength(PAGE_SIZE);
    expect(page.hasMore).toBe(true);
  });

  it("bounds a seek in raw entries and pages forward without crossing the tail", () => {
    const ids = long.flatMap((item) => [
      item.entryId,
      `hidden-${item.entryId}`,
    ]);
    const options = { entryIds: ids, before: "u40" };
    const window = pageItems(long, {
      ...options,
      window: { align: "around", anchor: "u20" },
    });
    expect(window.items).toEqual(long.slice(32, 57));
    expect(window.nextId).toBe("a28");
    const next = pageItems(long, {
      ...options,
      window: { align: "start", anchor: "a28" },
    });
    expect(next.items).toEqual(long.slice(57, 80));
    expect(next.nextId).toBeUndefined();
    for (const anchor of ["hidden-u10", "u40", "a41", "gone"]) {
      expect(() =>
        pageItems(long, { ...options, window: { anchor, align: "around" } }),
      ).toThrow(RangeError);
    }
  });

  it("pages backwards from an entry already on screen", () => {
    const page = pageItems(items, { before: "u2" });
    expect(page.items.map((item) => item.entryId)).toEqual(["u1", "a1"]);
    expect(page.hasMore).toBe(false);
  });

  it("widens the page until the requested entry is on it", () => {
    const page = pageItems(long, { through: "a1" });
    expect(page.items[0]?.entryId).toBe("a1");
    expect(page.hasMore).toBe(true);
  });

  it("reconciles after an invisible raw entry without applying the backwards tail limit", () => {
    const entryIds = ["u1", "a1", "result1", "u2", "a2", "u3", "a3"];
    expect(
      pageItems(items, { after: "result1", entryIds }).items.map(
        (item) => item.entryId,
      ),
    ).toEqual(["u2", "a2", "u3", "a3"]);
    expect(pageItems(items, { after: "a3", entryIds }).items).toEqual([]);
    expect(pageItems(items, { after: "", entryIds }).items).toEqual(items);
    expect(pageItems(long, { after: "u0" }).items).toHaveLength(
      long.length - 1,
    );
  });

  it("refuses an entry that is not on this branch", () => {
    expect(() => pageItems(items, { before: "nope" })).toThrow(RangeError);
  });

  it("marks a missing settled cursor as a bounded replacement, including an empty branch", () => {
    expect(pageItems(long, { after: "gone" })).toEqual({
      items: long.slice(-PAGE_SIZE),
      hasMore: true,
      oldestId: "u25",
      reset: true,
    });
    expect(pageItems([], { after: "gone" })).toEqual({
      items: [],
      hasMore: false,
      oldestId: undefined,
      reset: true,
    });
    expect(pageItems(items, { after: "a3" }).reset).toBe(false);
  });
});

describe("activityLabel", () => {
  it("stays quiet during visible output and resumes when work folds again", () => {
    const running = { running: true, bashRunning: false, tools: [] };
    const answer = assistant("partial", [text("An update")]);
    expect(activityLabel(running, user("q"))).toBe("Working");
    expect(activityLabel(running, answer)).toBeNull();
    expect(
      activityLabel(
        running,
        assistant("partial", [{ kind: "image", index: 0 }]),
      ),
    ).toBeNull();
    const folded = assistant("partial", [
      text("An update"),
      tool("a"),
      tool("b"),
    ]);
    expect(
      activityLabel(
        { ...running, tools: [tool("a").call, tool("b").call] },
        folded,
      ),
    ).toBe("Working");
    expect(activityLabel(running, folded)).toBe("Working");
  });

  it("names tools reporting progress, and the shell by itself", () => {
    expect(
      activityLabel({ running: false, bashRunning: true, tools: [] }),
    ).toBe("Running command...");
    expect(
      activityLabel({ running: false, bashRunning: false, tools: [] }),
    ).toBeNull();
    expect(
      activityLabel({
        running: true,
        bashRunning: false,
        tools: [{ id: "t1", name: "bash", progress: "line 3" }],
      }),
    ).toBe("Running bash... line 3");
    expect(
      activityLabel({
        running: true,
        bashRunning: false,
        tools: [
          { id: "a", name: "a", progress: "scanning" },
          { id: "b", name: "b" },
          { id: "c", name: "c" },
        ],
      }),
    ).toBe("Running a, b, c...");
    expect(
      activityLabel({
        running: true,
        bashRunning: false,
        tools: [
          { id: "a", name: "a", progress: "scanning" },
          { id: "b", name: "b" },
          { id: "c", name: "c" },
          { id: "d", name: "d" },
        ],
      }),
    ).toBe("Running a, b (+2)...");
  });
});
