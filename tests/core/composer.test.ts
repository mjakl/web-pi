import {
  bashCommand,
  mergeQueue,
  useVisualViewport,
  BUILTIN_COMMANDS,
  buildAtInsertText,
  cycleHistory,
  exactBuiltin,
  extractAtQuery,
  fileSearch,
  attachmentLimitError,
  MAX_ATTACHMENT_REQUEST_BYTES,
  inputHistory,
  isFilePathQuery,
  parseBuiltin,
  rankCommands,
  skillsConflict,
  slashQuery,
  extractSkillQuery,
  rankSkillCompletions,
  skillTokenStripEnd,
  type SlashCommand,
} from "@core/composer";
import { describe, expect, it } from "vitest";

describe("slash commands", () => {
  it("opens only while the value is one `/`-prefixed word", () => {
    expect(slashQuery("/comp")).toBe("comp");
    expect(slashQuery("/NAME")).toBe("name");
    expect(slashQuery("/name foo")).toBeNull();
    expect(slashQuery("hello /name")).toBeNull();
  });

  it("treats a pasted /skill: command like any other slash word", () => {
    expect(slashQuery("/skill:find")).toBe("skill:find");
    expect(slashQuery("/skill:find explain")).toBeNull();
  });

  it("ranks exact names first, then prefixes, then descriptions", () => {
    const commands: SlashCommand[] = [
      { name: "compare", description: "", source: "prompt" },
      { name: "compact", description: "", source: "builtin" },
      { name: "notes", description: "compact the notes", source: "skill" },
      { name: "recompact", description: "", source: "extension" },
    ];
    expect(rankCommands(commands, "compact").map((c) => c.name)).toEqual([
      "compact",
      "recompact",
      "notes",
    ]);
  });

  it("hides built-ins that cannot run while a turn is streaming", () => {
    const names = rankCommands(BUILTIN_COMMANDS, "", { running: true }).map(
      (command) => command.name,
    );
    expect(names).toEqual(["copy", "session"]);
  });

  it("recognises a fully typed built-in so Enter runs it", () => {
    expect(exactBuiltin("/session")?.name).toBe("session");
    expect(exactBuiltin("/sess")).toBeUndefined();
    expect(exactBuiltin("/name Bob")).toBeUndefined();
  });

  it("parses every built-in with its argument, and nothing else", () => {
    for (const { name } of BUILTIN_COMMANDS) {
      expect(parseBuiltin(`/${name}`)).toEqual({ name, argument: "" });
    }
    expect(parseBuiltin("/name  Fix the “quotes” bug ")).toEqual({
      name: "name",
      argument: "Fix the “quotes” bug",
    });
    expect(parseBuiltin("/compact\nkeep the plan")).toEqual({
      name: "compact",
      argument: "keep the plan",
    });
    for (const text of ["/compactly", "/review", " /name x", "/Name x", "x"]) {
      expect(parseBuiltin(text)).toBeUndefined();
    }
  });

  it("lets selected skills go with a request or a leading skill, not another command", () => {
    for (const text of ["", "explain this", "/skill:alpha go", "a /name"]) {
      expect(skillsConflict(text)).toBeUndefined();
    }
    for (const text of ["/name x", "  /session", "!ls", "!!git status"]) {
      expect(skillsConflict(text)).toBe(
        "Remove selected skills before sending a slash or shell command.",
      );
    }
  });
});

describe("@ file completion", () => {
  it("needs the @ at the start or after whitespace", () => {
    expect(extractAtQuery("see @src/ma")?.query).toBe("src/ma");
    expect(extractAtQuery("@")?.query).toBe("");
    expect(extractAtQuery("mail@example")).toBeNull();
  });

  it("prefers a quoted token so spaces stay inside it", () => {
    const token = extractAtQuery('open @"my dir/fi');
    expect(token).toEqual({ start: 5, query: "my dir/fi", quoted: true });
  });

  it("tells filesystem browsing apart from index search", () => {
    for (const path of [
      "~/",
      "~",
      "/etc",
      "./src",
      "../up",
      "C:\\x",
      "\\\\a",
    ]) {
      expect(isFilePathQuery(path)).toBe(true);
    }
    expect(isFilePathQuery("src/main")).toBe(false);
  });

  it("closes a file token and leaves a directory open for drilling down", () => {
    expect(buildAtInsertText({ path: "a/b.ts", isDir: false }, false)).toEqual({
      text: "@a/b.ts ",
      caret: 8,
    });
    expect(buildAtInsertText({ path: "a/b", isDir: true }, false)).toEqual({
      text: "@a/b/",
      caret: 5,
    });
    // A quoted directory keeps the caret inside the quotes.
    const quoted = buildAtInsertText({ path: "my dir", isDir: true }, false);
    expect(quoted.text).toBe('@"my dir/"');
    expect(quoted.caret).toBe(9);
  });

  it("derives folders from files and lists an empty query in one fixed order", () => {
    const search = fileSearch([
      "src/web/app.tsx",
      "README.md",
      "src/b.ts",
      "docs/a.md",
    ]);
    // Shallow first, folders before files, then by path.
    expect(search("")).toEqual([
      { path: "docs", isDir: true },
      { path: "src", isDir: true },
      { path: "README.md", isDir: false },
      { path: "src/web", isDir: true },
      { path: "docs/a.md", isDir: false },
      { path: "src/b.ts", isDir: false },
      { path: "src/web/app.tsx", isDir: false },
    ]);
  });

  it("matches abbreviations across folder and file names, as fzf does", () => {
    // Every path of this repository that holds r, t, c, o, m, p in that
    // order when this was written, so no other path could outrank them,
    // and two near misses.
    const search = fileSearch([
      "scripts/check-composer-layout.ts",
      "src/core/composer.ts",
      "src/core/turn-completion.ts",
      "src/web/client/at-complete.ts",
      "src/web/client/composer.ts",
      "src/web/routes/composer.tsx",
      "src/web/styles/areas/composer.css",
      "src/web/views/Composer.tsx",
      "tests/adapters/context-compaction.test.ts",
      "tests/core/turn-completion.test.ts",
    ]);
    const found = search("rtcomp").map((entry) => entry.path);
    expect(found[0]).toBe("src/web/routes/composer.tsx");
    expect(found).toHaveLength(8);
    expect(found).not.toContain("src/web/views/Composer.tsx");
  });

  it("needs a slash in the query to match one, and breaks ties shallow first", () => {
    const search = fileSearch([
      "src/web/app.tsx",
      "web/app.tsx",
      "src/app.tsx",
      "webapp.ts",
    ]);
    expect(search("web/app").map((entry) => entry.path)).toEqual([
      "web/app.tsx",
      "src/web/app.tsx",
    ]);
  });

  it("lists folders beside files, files alone on request, and caps the menu", () => {
    const search = fileSearch(
      Array.from({ length: 40 }, (_, index) => `src/f${String(index)}.ts`),
    );
    expect(search("src")[0]).toEqual({ path: "src", isDir: true });
    expect(search("src")).toHaveLength(20);
    const files = search("src", 50, "files");
    expect(files).toHaveLength(40);
    expect(files.every((entry) => !entry.isDir)).toBe(true);
    expect(search("")).toHaveLength(20);
  });
});

describe("input history", () => {
  it("keeps the last distinct texts, oldest first", () => {
    const plain = (...texts: string[]) => texts.map((text) => ({ text }));
    const recalled = (...texts: string[]) =>
      texts.map((text) => ({ text, skills: [] }));
    expect(inputHistory(plain("a", " b\n", "a", "  ", "c"))).toEqual(
      recalled("b", "a", "c"),
    );
    expect(inputHistory(plain("a", "b", "c"), 2)).toEqual(recalled("b", "c"));
  });

  it("keeps a request's skills, and its text exactly when it recorded them", () => {
    const alpha = { id: "/skills/alpha/SKILL.md", name: "alpha" };
    const beta = { id: "/skills/beta/SKILL.md", name: "beta" };
    expect(
      inputHistory([
        { text: "same", skills: [alpha] },
        { text: "same", skills: [beta] },
        { text: "same", skills: [alpha] },
        { text: "  exact\n", skills: [] },
        { text: "", skills: [beta] },
        { text: "", skills: [] },
      ]),
    ).toEqual([
      { text: "same", skills: [beta] },
      { text: "same", skills: [alpha] },
      { text: "  exact\n", skills: [] },
      { text: "", skills: [beta] },
    ]);
  });

  it("walks back on up and empties the composer past the newest", () => {
    const past = ["old", "mid", "new"];
    const first = cycleHistory(past, null, "up");
    expect(first).toEqual({ cycle: 0, text: "new" });
    expect(cycleHistory(past, first.cycle, "up")).toEqual({
      cycle: 1,
      text: "mid",
    });
    expect(cycleHistory(past, 2, "up")).toEqual({ cycle: 2, text: "old" });
    expect(cycleHistory(past, 1, "down")).toEqual({ cycle: 0, text: "new" });
    expect(cycleHistory(past, 0, "down")).toEqual({ cycle: null, text: "" });
  });
});

describe("shell commands and attachments", () => {
  it("splits `!` from `!!` and drops an empty command", () => {
    expect(bashCommand("  !ls -la")).toEqual({
      command: "ls -la",
      excluded: false,
    });
    expect(bashCommand("!!git status")).toEqual({
      command: "git status",
      excluded: true,
    });
    expect(bashCommand("!  ")).toBeNull();
    expect(bashCommand("no bang")).toBeNull();
  });

  it("limits messages to ten attachments, including empty files", () => {
    const empty = { bytes: 0 };
    expect(attachmentLimitError(Array(10).fill(empty))).toBeUndefined();
    expect(attachmentLimitError(Array(11).fill(empty))).toContain(
      "10 attachments",
    );
  });

  it("allows 50 MiB each and 100 MiB combined, with 1 MiB request headroom", () => {
    const mib = 1024 * 1024;
    const full = { bytes: 50 * mib };
    expect(attachmentLimitError([full, full])).toBeUndefined();
    expect(attachmentLimitError([{ bytes: full.bytes + 1 }])).toContain(
      "50 MiB",
    );
    expect(attachmentLimitError([full, full, { bytes: 1 }])).toContain(
      "100 MiB",
    );
    expect(MAX_ATTACHMENT_REQUEST_BYTES).toBe(101 * mib);
  });
});

describe("mergeQueue", () => {
  it("keeps both halves and drops only exact repeats", () => {
    const sdk = [
      { text: "a", behavior: "steer" },
      { text: "b", behavior: "followUp" },
    ];
    const mirror = [
      { text: "b", behavior: "followUp" },
      { text: "c", behavior: "steer" },
    ];
    expect(mergeQueue(sdk, mirror)).toEqual([
      { text: "a", behavior: "steer" },
      { text: "b", behavior: "followUp" },
      { text: "c", behavior: "steer" },
    ]);
    // The same text queued both ways is two messages, not one.
    expect(
      mergeQueue(
        [{ text: "a", behavior: "steer" }],
        [{ text: "a", behavior: "followUp" }],
      ),
    ).toHaveLength(2);
  });
});

describe("useVisualViewport", () => {
  it("pins the height only while a keyboard covers an unzoomed page", () => {
    const covered = {
      focusedEditable: true,
      scale: 1,
      layoutHeight: 800,
      viewportHeight: 400,
    };
    expect(useVisualViewport(covered)).toBe(true);
    expect(useVisualViewport({ ...covered, focusedEditable: false })).toBe(
      false,
    );
    expect(useVisualViewport({ ...covered, scale: 1.4 })).toBe(false);
    expect(useVisualViewport({ ...covered, viewportHeight: 800 })).toBe(false);
  });
});

describe("inline skill tokens", () => {
  it.each([
    "hello$alpha",
    "  /name $alpha",
    " /skill:s $alpha",
    "\n!!ls $alpha",
    "!run $alpha",
    "$done ",
  ])("ignores %j", (value) => {
    expect(extractSkillQuery(value, value.length)).toBeNull();
  });
  it.each([
    ["Fix this $lets", 14, "lets", "Fix this ", 9],
    ["$lets fix this", 5, "lets", "fix this", 0],
    ["Fix $lets this", 7, "le", "Fix this", 4],
    ["$lets", 1, "", "", 0],
    ["$lets\nnext", 5, "lets", "\nnext", 0],
    ["\n$HOME\t  next", 6, "HOME", "\n  next", 1],
  ] as const)("extracts and strips %j", (value, caret, query, rest, start) => {
    const token = extractSkillQuery(value, caret);
    expect(token).toMatchObject({ query, start });
    if (!token) throw new Error("Missing token");
    expect(
      value.slice(0, start) + value.slice(skillTokenStripEnd(value, token.end)),
    ).toBe(rest);
  });
  it("orders by selection, prefix, manual, then name, without folding case", () => {
    const skills = [
      "match",
      "match-z",
      "rematch",
      "match-a",
      "match-b",
      "other",
    ].map((name) => ({
      name,
      id: name,
      description: "MATCH",
      manual: ["match-z", "rematch"].includes(name),
    }));
    const names = (query: string) =>
      rankSkillCompletions(skills, query, new Set(["match"])).map(
        (skill) => skill.name,
      );
    expect(names("match")).toEqual([
      "match-z",
      "match-a",
      "match-b",
      "rematch",
      "match",
    ]);
    expect(names("")).toEqual([
      "match-z",
      "rematch",
      "match-a",
      "match-b",
      "other",
      "match",
    ]);
    expect(names("MATCH")).toEqual([]);
  });
});
