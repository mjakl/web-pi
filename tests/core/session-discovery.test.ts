import { delegationFold, DELEGATION_TYPE } from "@core/session-delegation";
import {
  discoverSessionRoots,
  type SessionDiscoveryOptions,
} from "@core/session-discovery";
import { sessionTree, sessionTreePage } from "@core/session-tree";
import { isSubagentSession, type SessionSummary } from "@core/sessions";
import { describe, expect, it } from "vitest";

function header(id: string, time: number): SessionSummary {
  return {
    id,
    cwd: "/repo",
    createdAt: new Date(0).toISOString(),
    modifiedAt: new Date(time).toISOString(),
    fileSize: 100,
  };
}
function claim(id: string, parent: string, extra = {}) {
  return {
    type: "custom",
    customType: DELEGATION_TYPE,
    data: {
      version: 1,
      childSessionId: id,
      parentSessionId: parent,
      agent: "coder",
      handle: "task",
      ...extra,
    },
  };
}
function file(
  id: string,
  time: number,
  parent?: string,
  live?: "running" | "idle",
  records?: unknown[],
) {
  const summary = header(id, time);
  const fold = delegationFold(id);
  for (const entry of records ?? (parent ? [claim(id, parent)] : []))
    fold.add(entry);
  return {
    header: summary,
    summary: {
      ...summary,
      ...fold.finish(),
      ...(live
        ? {
            live: true,
            running: live === "running",
            lastUserAt: new Date(time).toISOString(),
          }
        : {}),
    },
  };
}
const roots = (n: number, time = 1000) =>
  Array.from({ length: n }, (_, i) =>
    file(`root-${String(i).padStart(3, "0")}`, time - i),
  );
async function check(
  files: ReturnType<typeof file>[],
  options: Partial<SessionDiscoveryOptions> = {},
) {
  const classified = files.map((f) =>
    isSubagentSession(f.summary)
      ? { ...f.summary, live: false, running: false }
      : f.summary,
  );
  const summaries = new Map(files.map((f, i) => [f.header, classified[i]]));
  const visits: string[] = [];
  const result = await discoverSessionRoots(
    files.map((f) => f.header),
    (h) => {
      visits.push(h.id);
      return Promise.resolve(summaries.get(h));
    },
    {
      runtime: files.filter((f) => f.summary.live).map((f) => f.summary),
      ...options,
    },
  );
  const actual = sessionTree(result.summaries);
  const full = sessionTree(classified);
  const k = (options.offset ?? 0) + 50;
  const ids = (tree: ReturnType<typeof sessionTree>) =>
    tree.roots.slice(0, k).map((n) => n.summary.id);
  expect(ids(actual)).toEqual(ids(full));
  const actualPage = sessionTreePage(actual, options),
    fullPage = sessionTreePage(full, options);
  expect(actualPage.nodes.map((n) => n.summary.id)).toEqual(
    fullPage.nodes.map((n) => n.summary.id),
  );
  expect(actualPage.nextOffset).toBe(fullPage.nextOffset);
  expect([...actualPage.selectedPath]).toEqual([...fullPage.selectedPath]);
  return { result, visits, actual, full };
}

it("discovers all candidates when filtering needs rows beyond the ordinary page", async () => {
  const { result, visits } = await check(roots(120), { starredOnly: true });
  expect(result.summaries).toHaveLength(120);
  expect(visits).toHaveLength(120);
});

it("bounds complete classification and keeps inventory order even when later copies finish first", async () => {
  const headers = [
    header("duplicate", 1),
    ...roots(30).map((f) => f.header),
    header("duplicate", 2),
  ];
  const first = Promise.withResolvers<undefined>();
  let active = 0,
    peak = 0;
  const discovered = await discoverSessionRoots(
    headers,
    async (summary) => {
      active += 1;
      peak = Math.max(peak, active);
      if (summary === headers.at(-1)) first.resolve(undefined);
      if (summary === headers[0]) await first.promise;
      await Promise.resolve();
      active -= 1;
      return summary;
    },
    { runtime: [], starredOnly: true },
  );
  expect(peak).toBeGreaterThan(1);
  expect(peak).toBeLessThanOrEqual(4);
  expect(discovered.summaries).toEqual(headers);
  expect(sessionTree(discovered.summaries).byId.get("duplicate")?.summary).toBe(
    headers.at(-1),
  );
});

describe("creation-bounded child discovery", () => {
  it("classifies eligible descendants and concrete ancestry, not older files with recent activity", async () => {
    const files = [
      file("ancestor", 1),
      file("parent", 2, "ancestor"),
      file("equal", 3, "parent"),
      file("nested", 4, "equal"),
      file("older-invalid", 9000, "parent"),
      file("older-unrelated", 10000),
    ];
    for (const f of files) {
      const createdAt = new Date(
        f.header.id.startsWith("older") || f.header.id === "ancestor" ? 0 : 100,
      ).toISOString();
      f.header.createdAt = createdAt;
      f.summary.createdAt = createdAt;
    }
    const visits: string[] = [];
    const result = await discoverSessionRoots(
      files.map((f) => f.header),
      (h) => {
        visits.push(h.id);
        return Promise.resolve(files.find((f) => f.header === h)?.summary);
      },
      {
        runtime: files
          .filter((f) => f.header.id === "older-unrelated")
          .map((f) => f.summary),
        parentId: "parent",
        selectedId: "nested",
      },
    );
    expect(visits.sort()).toEqual(["ancestor", "equal", "nested", "parent"]);
    const tree = sessionTree(result.summaries);
    expect(
      sessionTreePage(tree, { parentId: "parent" }).nodes.map(
        (n) => n.summary.id,
      ),
    ).toEqual(["equal"]);
    expect(tree.byId.get("equal")?.children.map((n) => n.summary.id)).toEqual([
      "nested",
    ]);
    expect([
      ...sessionTreePage(tree, { parentId: "parent", selectedId: "nested" })
        .selectedPath,
    ]).toEqual(["nested", "equal", "parent", "ancestor"]);
  });

  it("keeps duplicate identity and cycle context outside the creation window", async () => {
    const files = [
      file("parent", 1),
      file("duplicate", 2, "parent"),
      file("duplicate", 3, "parent"),
      file("cycle-child", 4, "cycle-ancestor"),
      file("cycle-ancestor", 5, "cycle-child"),
    ];
    for (const f of files) {
      f.header.createdAt = new Date(
        f.header.id === "cycle-ancestor" ||
          f.header.modifiedAt === new Date(3).toISOString()
          ? 0
          : 100,
      ).toISOString();
      f.summary.createdAt = f.header.createdAt;
    }
    const visits: SessionSummary[] = [];
    const result = await discoverSessionRoots(
      files.map((f) => f.header),
      (h) => {
        visits.push(h);
        return Promise.resolve(files.find((f) => f.header === h)?.summary);
      },
      { runtime: [], parentId: "parent" },
    );
    expect(visits).toHaveLength(5);
    const tree = sessionTree(result.summaries);
    expect(tree.byId.get("duplicate")?.summary.createdAt).toBe(
      new Date(0).toISOString(),
    );
    expect(tree.byId.get("parent")?.children).toHaveLength(0);
    expect(tree.byId.get("duplicate")?.summary.inspectionOnly).toBe(true);
    for (const id of ["cycle-child", "cycle-ancestor"])
      expect(tree.byId.get(id)?.parentId).toBeUndefined();
  });

  it("uses unflushed owned parent and ancestor summaries without classifying unrelated runtime roots", async () => {
    const parent = file("parent", 2, "ancestor").summary;
    const ancestor = file("ancestor", 1).summary;
    parent.createdAt = new Date(100).toISOString();
    const child = file("child", 3, "parent");
    child.header.createdAt = child.summary.createdAt = parent.createdAt;
    const unrelated = file("unrelated", 10000);
    const visits: string[] = [];
    const result = await discoverSessionRoots(
      [child.header, unrelated.header],
      (h) => {
        visits.push(h.id);
        return Promise.resolve(
          h.id === child.header.id ? child.summary : unrelated.summary,
        );
      },
      { runtime: [parent, ancestor, unrelated.summary], parentId: parent.id },
      [parent, ancestor],
    );
    expect(visits).toEqual(["child"]);
    const tree = sessionTree(result.summaries);
    expect(tree.byId.get("parent")?.children.map((n) => n.summary.id)).toEqual([
      "child",
    ]);
    expect(tree.byId.get("parent")?.parentId).toBe("ancestor");
  });

  it("does not classify unrelated bodies for a missing parent", async () => {
    let visits = 0;
    const result = await discoverSessionRoots(
      roots(100).map((f) => f.header),
      (h) => {
        visits += 1;
        return Promise.resolve(h);
      },
      { runtime: [], parentId: "missing" },
    );
    expect(visits).toBe(0);
    expect(result).toEqual({ summaries: [] });
  });
});

describe("priority interval root discovery", () => {
  it("separates runtime priority from time and cursor existence from extra-root order", async () => {
    const files = [
      file("old-running", 1, undefined, "running"),
      file("old-idle", 2, undefined, "idle"),
      ...roots(200),
    ];
    expect((await check(files)).visits).toHaveLength(51);
    const selected = await check([...roots(200), file("old-selected", 1)], {
      selectedId: "old-selected",
    });
    expect(selected.visits).toHaveLength(51);
    expect(selected.actual.roots[50]?.summary.id).toBe("old-selected");
    expect(selected.full.roots[50]?.summary.id).not.toBe("old-selected");
    expect((await check(files, { offset: 50 })).visits).toHaveLength(101);
  });
  it("certifies live clocks without letting unread children raise them", async () => {
    const live = [
      file("a", 1, undefined, "running"),
      file("b", 2, undefined, "running"),
    ];
    const bounded = await check([...live, ...roots(200)]);
    expect(bounded.visits).toHaveLength(51);
    expect(bounded.actual.roots.slice(0, 2).map((n) => n.summary.id)).toEqual([
      "b",
      "a",
    ]);
    const separated = await check([
      ...live,
      file("new-child", 2000, "a"),
      ...roots(200),
    ]);
    expect(separated.visits).toHaveLength(52);
    expect(separated.actual.roots.slice(0, 2).map((n) => n.summary.id)).toEqual(
      ["b", "a"],
    );
  });
  it("compares known boundary rivals and actual root IDs on timestamp ties", async () => {
    const live = Array.from({ length: 49 }, (_, i) =>
      file(`high-${String(i)}`, 2000 - i, undefined, "running"),
    );
    const rival = await check([
      ...live,
      file("last", 100, undefined, "running"),
      file("rival", 99, undefined, "running"),
      file("rival-child", 150, "rival"),
      ...roots(100, 140),
    ]);
    expect(rival.visits).toHaveLength(51);
    expect(rival.actual.roots[49]?.summary.id).toBe("last");
    const equal = Array.from({ length: 60 }, (_, i) =>
      file(`id-${String(i).padStart(3, "0")}`, 100),
    );
    expect((await check(equal.slice().reverse())).visits).toHaveLength(51);
    const tied = await check([
      ...roots(49, 1000),
      file("z", 10),
      file("a-child", 10, "z"),
      file("b", 10),
    ]);
    expect(tied.actual.roots.at(-1)?.summary.id).toBe("z");
  });
  it("closes selected missing-parent and cyclic ancestry, including copied/conflicting/malformed claims", async () => {
    const families = [
      [
        file("p", 1, "missing"),
        file("middle", 2, "p"),
        file("selected", 3, "middle"),
      ],
      [
        file("a", 1, "b"),
        file("b", 2, "c"),
        file("c", 3, "a"),
        file("selected", 4, "b"),
      ],
      [
        file("p", 1),
        file("selected", 3, undefined, undefined, [
          claim("other", "p"),
          claim("selected", "p"),
          claim("selected", "other"),
        ]),
        file("malformed", 2000, undefined, undefined, [
          claim("malformed", "p", { handle: null }),
        ]),
      ],
    ];
    for (const family of families)
      await check([...roots(150), ...family], { selectedId: "selected" });
    const duplicated = await check([
      ...roots(60),
      file("root-000", 1, "root-001"),
    ]);
    expect(duplicated.visits).toHaveLength(61);
    const short = await check([
      file("p", 1),
      ...Array.from({ length: 70 }, (_, i) =>
        file(`c-${String(i)}`, 100 - i, "p"),
      ),
    ]);
    expect(short.visits).toHaveLength(71);
  });
  it("places delegated sessions met mid-scan where a full tree would", async () => {
    // Each root's subagents ran after it, so the scan meets a child first and
    // it pulls its parent in; later siblings join a parent already placed.
    const files = Array.from({ length: 120 }, (_, r) => {
      const base = 10_000 + r * 10;
      const id = `family-${String(r).padStart(3, "0")}`;
      return [
        file(id, base),
        ...[1, 2, 3].map((c) => file(`${id}-${String(c)}`, base + c, id)),
      ];
    }).flat();
    expect((await check(files)).visits).toHaveLength(202);
    expect((await check(files, { offset: 50 })).visits).toHaveLength(402);
  });

  it("matches complete trees across dense and sparse activity, ties, cycles and later pages", async () => {
    let seed = 0x1a7e2a1;
    const random = (n: number) => {
      seed ^= seed << 13;
      seed ^= seed >>> 17;
      seed ^= seed << 5;
      return (seed >>> 0) % n;
    };
    for (let trial = 0; trial < 180; trial += 1) {
      const n = random(181);
      const files = Array.from({ length: n }, (_, i) => {
        const id = `id-${String((i * 37) % 181).padStart(3, "0")}`;
        const parent =
          random(3) === 0
            ? `id-${String((random(n + 3) * 37) % 181).padStart(3, "0")}`
            : undefined;
        const records = parent ? [claim(id, parent)] : [];
        if (random(20) === 0) records.push(claim(id, "missing-other"));
        if (random(12) === 0) records.push(claim("copied", "other"));
        if (random(40) === 0) records.push(claim(id, "other", { version: 2 }));
        const f = file(
          id,
          random(trial % 2 ? 3 : 60),
          undefined,
          random(4) === 0 ? (random(2) ? "running" : "idle") : undefined,
          records,
        );
        f.header.createdAt = f.summary.createdAt = new Date(
          random(3),
        ).toISOString();
        return f;
      });
      for (const offset of [0, 50])
        await check(files, { offset, selectedId: files[random(n)]?.header.id });
    }
  });
});
