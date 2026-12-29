import {
  assistantEntry,
  createFakeWorld,
  FAKE_COMMANDS,
  userEntry,
} from "@adapters/fake/index";
import { createWorkspace } from "@core/workspace";
import { describe, expect, it, vi } from "vitest";

async function sendFirst(
  workspace: ReturnType<typeof createWorkspace>,
  cwd: string,
  text: string,
) {
  const id = await workspace.createSession(cwd);
  await workspace.send(id, text);
  return id;
}

async function waitForIdle(
  workspace: ReturnType<typeof createWorkspace>,
  id: string,
) {
  await vi.waitFor(async () => {
    expect((await workspace.viewSession(id))?.status?.running).toBe(false);
  });
}

describe("workspace over the fake runtime", () => {
  it("streams a turn and settles it into the transcript", async () => {
    const world = createFakeWorld({ delayMs: 2, reply: () => "one two three" });
    const workspace = createWorkspace(world);
    const id = await sendFirst(workspace, "/tmp/project", "hi");

    const during = await workspace.viewSession(id);
    expect(during?.status?.running).toBe(true);
    expect(during?.turn.map((item) => item.kind)).toEqual(["user"]);

    await waitForIdle(workspace, id);
    const after = await workspace.viewSession(id);
    expect(after?.status?.running).toBe(false);
    // Reconciliation after the delivered cursor must never repeat the turn.
    expect(
      (await workspace.viewSession(id, { after: after?.settledCursor ?? "" }))
        ?.items,
    ).toEqual([]);
    expect(after?.turn).toEqual([]);
    expect(after?.items.map((item) => item.kind)).toEqual([
      "user",
      "assistant",
    ]);
    expect(after?.usage).toMatchObject({
      tokens: 1500,
      contextWindow: 100_000,
      level: "ok",
    });
    expect(Math.round(after?.usage.percent ?? 0)).toBe(2);
  });

  it("measures context against the shared warning threshold", async () => {
    const world = createFakeWorld({ delayMs: 2, reply: () => "one two three" });
    const workspace = createWorkspace(world);
    const id = await sendFirst(workspace, "/tmp/project", "hi");
    await waitForIdle(workspace, id);
    world.webSettings.update({ warnTokens: 1000 });
    expect((await workspace.viewSession(id))?.usage.level).toBe("warn");
    expect((await workspace.sessionStats(id))?.usage.level).toBe("warn");
  });

  it("lists sessions globally and derives directory choices separately", async () => {
    const world = createFakeWorld({ delayMs: 2 });
    const workspace = createWorkspace(world);
    const first = await sendFirst(workspace, "/repo/a", "x");
    await waitForIdle(workspace, first);
    const second = await sendFirst(workspace, "/repo/b", "y");
    await waitForIdle(workspace, second);

    const sidebar = await workspace.sidebar();
    expect(sidebar.rows.map((row) => row.summary.cwd)).toEqual([
      "/repo/b",
      "/repo/a",
    ]);
    expect(sidebar.rows.every((row) => row.summary.live)).toBe(true);
    const metadata = vi.spyOn(world.sessions, "rowMetadata");
    expect((await workspace.projects()).map((project) => project.key)).toEqual([
      "/repo/b",
      "/repo/a",
    ]);
    expect(metadata).not.toHaveBeenCalled();
  });

  it("builds a live session's row from the runtime, not its file", async () => {
    const world = createFakeWorld({ delayMs: 2, reply: () => "answer" });
    const workspace = createWorkspace(world);
    const id = await sendFirst(workspace, "/repo/a", "first question");
    await waitForIdle(workspace, id);
    const stored = await world.sessions.rowMetadata(id);
    if (!stored) throw new Error("Expected a stored session");
    vi.spyOn(world.sessions, "rowMetadata").mockResolvedValue({
      ...stored,
      metadata: {
        ...stored.metadata,
        messageCount: 0,
        firstMessage: "stale file",
      },
    });
    const row = await workspace.row(id);
    expect(row?.summary.live).toBe(true);
    expect(row?.metadata.messageCount).toBe(2);
    expect(row?.metadata.firstMessage).toBe("first question");
  });

  it("does not re-render a settled turn when something else happens", async () => {
    const world = createFakeWorld({ delayMs: 2, reply: () => "answer" });
    const workspace = createWorkspace(world);
    const id = await sendFirst(workspace, "/tmp/project", "hi");
    await waitForIdle(workspace, id);

    // A star, a rename, an extension status: all of them are `activity`, and
    // none of them may put the turn that already settled back on screen.
    const answer = (await workspace.viewSession(id))?.items.find(
      (item) => item.kind === "assistant",
    );
    await workspace.setStar(id, answer?.entryId ?? "", true);
    const after = await workspace.viewSession(id);
    expect(after?.turn).toEqual([]);
    const ids = (after?.items ?? []).map((item) => item.entryId);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("reads another branch of a running session from the runtime", async () => {
    const world = createFakeWorld({ delayMs: 2, reply: () => "answer" });
    const workspace = createWorkspace(world);
    const id = await sendFirst(workspace, "/tmp/project", "first");
    await waitForIdle(workspace, id);
    const first = (await workspace.viewSession(id))?.items[0]?.entryId ?? "";
    // A live session owns its file; reading it from disk could serve a branch
    // Pi has not flushed yet, so the file must not be touched at all.
    world.sessions.read = () => {
      throw new Error("the file must not be read while the session is live");
    };

    const branch = await workspace.viewSession(id, { leaf: first });
    expect(branch?.otherBranch).toBe(true);
    expect(branch?.items.map((item) => item.kind)).toEqual(["user"]);
  });

  it.each([false, true])(
    "rewinds into an active idle session without sending the recalled message (previously active: %s)",
    async (active) => {
      const world = createFakeWorld({
        sessions: [
          {
            summary: {
              id: "rewind",
              cwd: "/repo",
              name: "Rewind fixture",
              createdAt: "2026-09-01T00:00:00Z",
              modifiedAt: "2026-09-01T00:00:00Z",
              fileSize: 100,
            },
            entries: [
              userEntry("u1", null, "first"),
              assistantEntry("a1", "u1", "first answer", 100),
              userEntry("u2", "a1", "edit this"),
              assistantEntry("a2", "u2", "second answer", 100),
            ],
          },
        ],
      });
      const workspace = createWorkspace(world);
      if (active) await workspace.activate("rewind");

      expect(await workspace.rewind("rewind", "u2")).toEqual({
        text: "edit this",
        images: [],
      });

      const resumed = world.runtime.get("rewind");
      expect(resumed).toBeDefined();
      expect(resumed?.snapshot().status.running).toBe(false);
      const view = await workspace.viewSession("rewind");
      expect(view?.summary.live).toBe(true);
      expect(view?.items.map((item) => item.entryId)).toEqual(["u1", "a1"]);
      expect(view?.turn).toEqual([]);
      await resumed?.stop();
    },
  );

  it("recalls the queue with the images its messages carried", async () => {
    const world = createFakeWorld({ delayMs: 20, reply: () => "slow answer" });
    const workspace = createWorkspace(world);
    const id = await sendFirst(workspace, "/tmp/project", "first");
    await workspace.send(id, "second", {
      behavior: "followUp",
      images: [{ data: "AAAA", mimeType: "image/png" }],
    });

    const recalled = await workspace.recallQueue(id, { text: "typed" });
    expect(recalled?.text).toBe("second\n\ntyped");
    expect(recalled?.images).toEqual([{ data: "AAAA", mimeType: "image/png" }]);
    // The queue is empty now: nothing comes back to touch the draft.
    expect(await workspace.recallQueue(id, { text: "typed" })).toBeUndefined();
  });

  it("recalls selected prompts separately and keeps manual skill identities discoverable while running", async () => {
    const world = createFakeWorld({ delayMs: 20, reply: () => "slow answer" });
    const workspace = createWorkspace(world);
    const id = await sendFirst(workspace, "/tmp/project", "first");
    const skills = [{ id: "/fake/skills/testing/SKILL.md", name: "testing" }];
    await workspace.send(id, "  second  ", { skills });
    await workspace.send(id, "third", { skills, behavior: "followUp" });
    expect(await workspace.recallQueue(id)).toEqual({
      text: "  second  \n\nthird",
      skills,
      images: [],
    });
    expect(await workspace.commands(id, "testing")).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          source: "skill",
          manual: true,
          skillId: skills[0]?.id,
        }),
      ]),
    );
  });

  describe("a stopped session", () => {
    function stopped(options: Parameters<typeof createFakeWorld>[0] = {}) {
      const world = createFakeWorld({
        sessions: [
          {
            summary: {
              id: "s1",
              cwd: "/repo/one",
              createdAt: "2026-09-01T00:00:00.000Z",
              modifiedAt: "2026-09-01T00:00:00.000Z",
              fileSize: 2,
            },
            entries: [
              userEntry("u1", null, "question"),
              assistantEntry("a1", "u1", "answer", 100),
            ],
          },
        ],
        ...options,
      });
      return { world, workspace: createWorkspace(world) };
    }

    it("revalidates one saved read across pages without changing its active leaf", async () => {
      const { world, workspace } = stopped();
      const check = vi.spyOn(world.sessions, "readSaved");
      const first = await workspace.viewSession("s1");
      const revision = first?.savedObservation?.revision;
      expect(revision).toBeTruthy();
      const page = await workspace.viewSession("s1", {
        before: "a1",
        leaf: "a1",
      });
      expect(page?.items.map((item) => item.entryId)).toEqual(["u1"]);
      expect(check).toHaveBeenLastCalledWith("s1", revision);
      expect(
        (await workspace.viewSession("s1", { leaf: "u1" }))?.items,
      ).toHaveLength(1);
      expect(await workspace.lastAssistantText("s1")).toBe("answer");
      world.store.get("s1")?.entries.push(userEntry("u2", "a1", "more"));
      expect((await workspace.viewSession("s1"))?.settledCursor).toBe("u2");
      expect(
        (await workspace.viewSession("s1", { leaf: "a1" }))?.items,
      ).toHaveLength(2);
    });

    it("only loads the full catalog for a saved model missing from scope", async () => {
      const { world, workspace } = stopped();
      const available = vi.spyOn(world.models, "listAvailable");
      const model = (await workspace.viewSession("s1"))?.model;
      expect(model).toBeDefined();
      expect(available).not.toHaveBeenCalled();
      vi.spyOn(world.models, "list").mockResolvedValue({
        models: [],
        warnings: [],
      });
      expect((await workspace.viewSession("s1"))?.model).toEqual(model);
      expect(available).toHaveBeenCalledOnce();
    });

    it("checks its folder and lists its commands without reading the transcript", async () => {
      const { world, workspace } = stopped();
      const read = vi.spyOn(world.sessions, "read");
      const folder = vi.spyOn(world.sessions, "folder");
      expect(await workspace.commands("s1", "review")).toEqual(
        expect.arrayContaining([expect.objectContaining({ name: "review" })]),
      );
      await workspace.activate("s1");
      expect(folder).toHaveBeenCalledWith("s1");
      expect(read).not.toHaveBeenCalled();
    });

    it("refuses to run in a folder that is gone, naming the folder", async () => {
      const { workspace } = stopped({ missingFolders: ["/repo/one"] });
      await expect(workspace.activate("s1")).rejects.toThrow(
        "Working folder is unavailable. This session is read-only: /repo/one",
      );
    });

    it("offers the slash commands its own world was given", async () => {
      const given = [
        ...FAKE_COMMANDS,
        {
          name: "skill:release",
          description: "Plan a release",
          source: "skill" as const,
          skillId: "/fake/skills/release/SKILL.md",
        },
      ];
      const { workspace } = stopped({ commands: given });
      // The world keeps its own copy, so neither list leaks into the other.
      given.length = 0;
      const names = async (from: typeof workspace) =>
        (await from.commands("s1", "")).map((command) => command.name);
      expect(await names(workspace)).toContain("skill:release");
      await workspace.activate("s1");
      expect(await names(workspace)).toContain("skill:release");
      expect(await names(stopped().workspace)).not.toContain("skill:release");
    });

    it("is read without classifying it: only a runtime needs the check", async () => {
      const { world, workspace } = stopped();
      const classification = vi.spyOn(world.sessions, "classification");
      expect((await workspace.viewSession("s1"))?.items).toHaveLength(2);
      expect(await workspace.sessionFolder("s1")).toBe("/repo/one");
      expect(await workspace.lastAssistantText("s1")).toBe("answer");
      expect((await workspace.row("s1"))?.metadata.messageCount).toBe(2);
      expect(classification).not.toHaveBeenCalled();
    });
  });

  it("keeps stopped sessions' reads within their bound, oldest out first", async () => {
    const large = (id: string) => ({
      summary: {
        id,
        cwd: "/repo",
        createdAt: "2026-09-01T00:00:00.000Z",
        modifiedAt: "2026-09-01T00:00:00.000Z",
        fileSize: 20 * 1024 * 1024,
      },
      entries: [
        userEntry(`${id}-u`, null, "question"),
        assistantEntry(`${id}-a`, `${id}-u`, "answer", 100),
      ],
    });
    const oversized = large("oversized");
    oversized.summary.fileSize = 33 * 1024 * 1024;
    const world = createFakeWorld({
      sessions: [large("a"), large("b"), oversized],
    });
    const workspace = createWorkspace(world);
    const readSaved = vi.spyOn(world.sessions, "readSaved");
    // A kept read is checked against its revision; a new one has none.
    const kept = async (id: string) => {
      readSaved.mockClear();
      expect(await workspace.lastAssistantText(id)).toBe("answer");
      return readSaved.mock.calls[0]?.[1] !== undefined;
    };
    expect(await kept("a")).toBe(false);
    expect(await kept("a")).toBe(true);
    expect((await workspace.viewSession("oversized"))?.items).toHaveLength(2);
    expect(await kept("oversized")).toBe(false);
    expect(await kept("a")).toBe(true);
    // Two 20 MiB files do not fit the 32 MiB bound: the older read goes.
    expect(await kept("b")).toBe(false);
    expect(await kept("b")).toBe(true);
    expect(await kept("a")).toBe(false);
  });

  it("puts the post-compaction estimate on the compaction card", async () => {
    const world = createFakeWorld({
      delayMs: 2,
      sessions: [
        {
          summary: {
            id: "c1",
            cwd: "/repo/one",
            createdAt: "2026-09-01T00:00:00.000Z",
            modifiedAt: "2026-09-01T00:00:00.000Z",
            fileSize: 3,
          },
          entries: [
            userEntry("u1", null, "question"),
            {
              type: "compaction",
              id: "k1",
              parentId: "u1",
              timestamp: "2026-09-01T00:00:00.000Z",
              summary: "what happened",
              tokensBefore: 40_000,
              firstKeptEntryId: "u1",
            } as never,
          ],
        },
      ],
    });
    vi.spyOn(world.sessions, "contextTokensAt").mockReturnValue(1_234);
    const workspace = createWorkspace(world);
    const view = await workspace.viewSession("c1");
    const card = view?.items.find((item) => item.kind === "compaction");
    expect(card).toMatchObject({ tokensBefore: 40_000, tokensAfter: 1_234 });
  });
});

// Every web test runs against the fake world, so where it differs from the
// Pi adapter the suite cannot see it. These are the rules it once had wrong.
describe("the fake runtime, as Pi does it", () => {
  it("keeps a star of a kept answer through a rewind, ending at Pi's marker", async () => {
    const world = createFakeWorld({
      sessions: [
        {
          summary: {
            id: "s1",
            cwd: "/repo",
            createdAt: "2026-09-01T00:00:00Z",
            modifiedAt: "2026-09-01T00:00:00Z",
            fileSize: 4,
          },
          entries: [
            userEntry("u1", null, "first"),
            assistantEntry("a1", "u1", "first answer", 100),
            userEntry("u2", "a1", "edit this"),
            assistantEntry("a2", "u2", "second answer", 100),
          ],
        },
      ],
    });
    const workspace = createWorkspace(world);
    await workspace.setStar("s1", "a1", true);
    await workspace.rewind("s1", "u2");
    const view = await workspace.viewSession("s1");
    expect(view?.items.map((item) => item.entryId)).toEqual(["u1", "a1"]);
    expect(view?.starred).toEqual(new Set(["a1"]));
    expect(world.store.get("s1")?.entries.at(-1)).toMatchObject({
      type: "custom",
      customType: "web-pi-rewind",
    });
  });

  it("announces a shell command and writes the session it ran in", async () => {
    const world = createFakeWorld({ delayMs: 2 });
    const workspace = createWorkspace(world);
    const id = await workspace.createSession("/repo");
    const events: string[] = [];
    const finished = new Promise<void>((resolve) => {
      workspace.subscribeSessions((event) => {
        events.push(event.type);
        if (event.type === "finished") resolve();
      });
    });
    expect(world.store.has(id)).toBe(false);
    await workspace.runBash(id, "ls", false);
    await finished;
    expect(events).toEqual(["started", "finished"]);
    expect(world.store.has(id)).toBe(true);
  });

  it("writes a new session with its first question, long before the answer", async () => {
    const world = createFakeWorld({ delayMs: 1_000 });
    const workspace = createWorkspace(world);
    const id = await workspace.createSession("/repo");
    expect(world.store.has(id)).toBe(false);
    await workspace.send(id, "hi");
    expect(
      world.store.get(id)?.entries.map((entry) => entry.type === "message"),
    ).toEqual([true]);
    await workspace.stop(id);
  });
});
