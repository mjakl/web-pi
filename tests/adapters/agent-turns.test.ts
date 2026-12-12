import type { RuntimeEvent } from "@core/ports";
import { createFakeWorld } from "@adapters/fake/index";
import { createWorkspace } from "@core/workspace";
import { lastUserAt, sessionStats } from "@core/session-entries";
import { projectTranscript } from "@core/transcript";
import type {
  ExtensionAPI,
  SessionEntry,
} from "@earendil-works/pi-coding-agent";
import { existsSync, statSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  CONTEXT_WINDOW,
  createHarness,
  gate,
  type Harness,
  lastAssistant,
  messages,
  next,
  record,
  reply,
  type Script,
  until,
} from "./pi-harness.ts";

// One turn of a real AgentSession, fed by scripted provider replies: the
// streaming partial, the queue, abort, tools, failures, and compaction. See
// pi-harness.ts; the runtime's lifecycle is in agent-runtime.test.ts.

let h: Harness;

afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  await h.dispose();
});

describe("a turn", () => {
  it.each(["steer", "followUp"] as const)(
    "reorders on recorded %s input, not queue admission, while the run continues",
    async (behavior) => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
      h = await createHarness({
        extensions: [
          (pi) => {
            pi.on("input", (event) =>
              event.text === "rejected"
                ? { action: "handled" as const }
                : undefined,
            );
          },
        ],
      });
      const a = await h.open();
      const b = await h.open();
      const workspace = createWorkspace({
        ...createFakeWorld(),
        runtime: h.runtime,
        sessions: h.catalog,
      });
      const order = async () =>
        (await workspace.sidebar()).rows.map((row) => row.summary.id);
      const recorded: (string | undefined)[] = [];
      h.runtime.subscribeAll((event) => {
        if (event.type === "history_changed" && event.sessionId === a.id)
          recorded.push(lastUserAt(a.snapshot().branch));
      });
      const first = gate(),
        second = gate();
      h.script(
        async (turn) => {
          turn.text("first partial");
          await first.wait;
          turn.done();
        },
        reply("b answer"),
        async (turn) => {
          turn.text("second partial");
          await second.wait;
          turn.done();
        },
      );
      await a.prompt("first");
      await until(a, (s) => s.partial !== undefined);
      expect(recorded).toEqual(["2026-01-01T00:00:00.000Z"]);
      vi.setSystemTime(new Date("2026-01-02T00:00:00Z"));
      const bDone = next(b, "turn_done");
      await b.prompt("b question");
      await bDone;
      expect(await order()).toEqual([b.id, a.id]);
      vi.setSystemTime(new Date("2026-01-03T00:00:00Z"));
      await a.prompt("rejected", { behavior });
      expect(a.snapshot().status.queue).toEqual([]);
      await a.prompt("recalled", { behavior });
      expect(a.clearQueue().map((message) => message.text)).toEqual([
        "recalled",
      ]);
      await a.prompt("second", { behavior });
      expect(await order()).toEqual([b.id, a.id]);
      expect(recorded).toHaveLength(1);
      vi.setSystemTime(new Date("2026-01-04T00:00:00Z"));
      first.open();
      await until(
        a,
        (s) =>
          s.partial?.content.some(
            (part) => part.type === "text" && part.text === "second partial",
          ) === true,
      );
      expect(recorded).toEqual([
        "2026-01-01T00:00:00.000Z",
        "2026-01-04T00:00:00.000Z",
      ]);
      const entry = a
        .snapshot()
        .branch.findLast(
          (e) => e.type === "message" && e.message.role === "user",
        );
      expect(entry?.type === "message" && entry.message.timestamp).toBe(
        new Date("2026-01-03T00:00:00Z").getTime(),
      );
      expect(await order()).toEqual([a.id, b.id]);
      const aDone = next(a, "turn_done");
      second.open();
      await aDone;
      expect(await order()).toEqual([a.id, b.id]);
      expect(recorded).toHaveLength(2);
    },
  );

  it("streams a growing partial, then settles the turn once with its usage", async () => {
    h = await createHarness();
    const session = await h.open();
    const announced: RuntimeEvent["type"][] = [];
    h.runtime.subscribeAll((event) => announced.push(event.type));
    const events = record(session);
    const hold = gate();
    h.script(async (turn) => {
      turn.text("Hello");
      await hold.wait;
      turn.text(" world");
      turn.done({ input: 120, output: 5 });
    });
    const before = session.snapshot();
    await session.prompt("hi");
    const streaming = await until(session, (s) =>
      (s.partial?.content ?? []).some(
        (part) => part.type === "text" && part.text === "Hello",
      ),
    );
    expect(streaming.status.running).toBe(true);
    // Pi may prepend a system snapshot; the raw boundary still follows the
    // prior settled entries, and the live tail must include the prompt.
    expect(streaming.turnStart).toBe(before.branch.length);
    expect(streaming.branch.slice(0, streaming.turnStart)).toEqual(
      before.branch,
    );
    expect(
      projectTranscript(streaming.branch.slice(streaming.turnStart)).items,
    ).toMatchObject([{ kind: "user", text: "hi" }]);
    expect(events).not.toContain("turn_done");

    const done = next(session, "turn_done");
    hold.open();
    await done;
    const settled = session.snapshot();
    expect(messages(session)).toEqual(["user:hi", "assistant:Hello world"]);
    expect(settled.partial).toBeUndefined();
    expect(settled.status.running).toBe(false);
    expect(settled.turnStart).toBe(settled.branch.length);
    expect(lastAssistant(session).usage).toMatchObject({
      input: 120,
      output: 5,
    });
    expect(settled.status.contextTokens).toBe(125);
    expect(events.filter((type) => type === "turn_done")).toHaveLength(1);
    expect(events).toContain("completed");
    expect(announced).toEqual([
      "started",
      "history_changed",
      "finished",
      "completed",
    ]);
    expect(existsSync(settled.summary.filePath ?? "")).toBe(true);
  });

  it("publishes usage appended by an idle extension without a turn or a context change", async () => {
    let extension: ExtensionAPI | undefined;
    h = await createHarness({
      extensions: [
        (pi) => {
          extension = pi;
        },
      ],
    });
    const session = await h.open();
    if (!extension) throw new Error("Missing extension");
    h.script(reply("answer", { input: 70, output: 10 }));
    const done = next(session, "turn_done");
    await session.prompt("question");
    await done;

    const events = record(session);
    const { usage } = lastAssistant(session);
    extension.appendUsage({
      kind: "subagent",
      provider: "other",
      model: "other",
      usage: {
        ...usage,
        input: 390,
        totalTokens: 400,
        cost: { ...usage.cost, input: 0.03, total: 0.03 },
      },
    });
    expect(events).toEqual(["activity"]);
    const { entries, status } = session.snapshot();
    expect(status.contextTokens).toBe(80);
    const stats = sessionStats(entries);
    expect(stats).toMatchObject({ tokens: { total: 480 }, cost: 0.03 });
    await session.stop();
    const saved = await h.catalog.read(session.id);
    expect(sessionStats(saved?.entries ?? [])).toEqual(stats);
  });

  it("queues later prompts as steer or follow-up and hands them back on recall", async () => {
    h = await createHarness();
    const session = await h.open();
    const hold = gate();
    h.script(async (turn) => {
      turn.text("thinking...");
      await hold.wait;
      turn.done();
    });
    await session.prompt("first");
    // Once the partial exists the model call is under way, so what is queued
    // now cannot be picked up by the run's opening poll.
    await until(session, (s) => s.partial !== undefined);
    await session.prompt("later", { behavior: "followUp" });
    await session.prompt("now", {
      images: [{ data: "AAAA", mimeType: "image/png" }],
    });
    const queued = await until(session, (s) => s.status.queue.length === 2);
    expect(queued.status.queue).toEqual([
      {
        text: "now",
        behavior: "steer",
        images: [{ data: "AAAA", mimeType: "image/png" }],
      },
      { text: "later", behavior: "followUp" },
    ]);
    const recalled = session.clearQueue();
    expect(recalled.map((message) => message.text)).toEqual(["now", "later"]);
    expect(recalled[0]?.images).toHaveLength(1);
    expect(session.snapshot().status.queue).toEqual([]);
    const done = next(session, "turn_done");
    hold.open();
    await done;
    // Nothing was delivered: the model was called once.
    expect(h.calls).toHaveLength(1);
    expect(messages(session)).toEqual(["user:first", "assistant:thinking..."]);
  });

  it("delivers a steer to the model within the same run", async () => {
    h = await createHarness();
    const session = await h.open();
    const hold = gate();
    h.script(async (turn) => {
      turn.text("one");
      await hold.wait;
      turn.done();
    }, reply("two"));
    const events = record(session);
    await session.prompt("first");
    await until(session, (s) => s.partial !== undefined);
    await session.prompt("second");
    await until(session, (s) => s.status.queue.length === 1);
    const done = next(session, "turn_done");
    hold.open();
    await done;
    expect(h.calls).toHaveLength(2);
    expect(messages(session)).toEqual([
      "user:first",
      "assistant:one",
      "user:second",
      "assistant:two",
    ]);
    expect(events.filter((type) => type === "turn_done")).toHaveLength(1);
    expect(session.snapshot().status.queue).toEqual([]);
  });

  it("aborts mid-stream, keeping the aborted message and dropping the partial", async () => {
    h = await createHarness();
    const session = await h.open();
    h.script(async (turn) => {
      turn.text("never fini");
      await new Promise(() => {});
    });
    const events = record(session);
    const announced: RuntimeEvent[] = [];
    h.runtime.subscribeAll((event) => announced.push(event));
    await session.prompt("hi");
    await until(session, (s) => s.partial !== undefined);
    await session.abort();
    expect(announced).toContainEqual({
      type: "finished",
      sessionId: session.id,
      stopping: false,
    });
    expect(session.snapshot().partial).toBeUndefined();
    expect(session.snapshot().status.running).toBe(false);
    expect(events).toContain("turn_done");
    // The run had started and the session is idle: pi-web notifies here too.
    expect(events).toContain("completed");
    expect(lastAssistant(session).stopReason).toBe("aborted");
    // The file exists, so this was no draft: the session stays open.
    expect(h.runtime.get(session.id)).toBeDefined();
  });

  it("distinguishes full Stop settlement from an ordinary abort without losing transcript delivery", async () => {
    h = await createHarness();
    const session = await h.open();
    const announced: RuntimeEvent[] = [];
    h.runtime.subscribeAll((event) => announced.push(event));
    h.script(async (turn) => {
      turn.text("partially read");
      await new Promise(() => {});
    });
    const events = record(session);
    await session.prompt("hi");
    await until(session, (snapshot) => snapshot.partial !== undefined);
    await session.stop();
    expect(events).toContain("turn_done");
    expect(events).not.toContain("completed");
    expect(announced).toContainEqual({
      type: "finished",
      sessionId: session.id,
      stopping: true,
    });
    expect(announced.at(-1)).toEqual({
      type: "stopped",
      sessionId: session.id,
    });
  });

  it("keeps extension entries and shell history on the same branch through the first prompt", async () => {
    let marker: SessionEntry | undefined;
    h = await createHarness({
      bashOperations: { exec: () => Promise.resolve({ exitCode: 0 }) },
      extensions: [
        (pi) => {
          pi.on("session_start", (_event, ctx) => {
            if (marker) return;
            pi.appendEntry("marker", {});
            marker = ctx.sessionManager.getLeafEntry();
          });
        },
      ],
    });
    const session = await h.open();
    const { filePath } = session.snapshot().summary;
    if (!filePath || !marker) throw new Error("Missing shell session setup");
    for (const command of ["included", "excluded"]) {
      const done = next(session, "turn_done");
      await session.runBash(command, command === "excluded");
      await done;
      expect(session.snapshot().branch).toContain(marker);
      expect(statSync(filePath).mode & 0o077).toBe(0);
    }
    const shells = session.snapshot().branch;
    const done = next(session, "turn_done");
    h.script(reply("answer"));
    await session.prompt("question");
    await done;
    const request = JSON.stringify(h.calls[0]?.context.messages);
    expect(request).toContain("Ran `included`");
    expect(request).not.toContain("Ran `excluded`");
    const { branch } = session.snapshot();
    expect(branch.slice(0, shells.length)).toEqual(shells);
    expect(messages(session)).toEqual(["user:question", "assistant:answer"]);
    await session.stop();
    const reopened = await h.open({ sessionId: session.id });
    const saved = reopened.snapshot();
    expect(saved.summary).toMatchObject({ id: session.id, filePath });
    expect(saved.entries).toEqual(branch);
    expect(saved.branch).toEqual(branch);
  });

  it("runs a shell command as its own turn, without a completion", async () => {
    h = await createHarness({
      bashOperations: {
        exec: async (command, _cwd, options) => {
          await Promise.resolve();
          options.onData(
            Buffer.from(command === "first shell" ? "shell-out" : "started"),
          );
          if (command === "pending shell") {
            await new Promise<void>((resolve) => {
              options.signal?.addEventListener(
                "abort",
                () => {
                  resolve();
                },
                { once: true },
              );
            });
          }
          return { exitCode: 0 };
        },
      },
    });
    const session = await h.open();
    const events = record(session);
    const settled = next(session, "turn_done");
    const admitted = session.runBash("first shell", false);
    expect(session.snapshot().bash).toEqual({
      command: "first shell",
      output: "",
    });
    await admitted;
    await settled;
    const snapshot = session.snapshot();
    expect(snapshot.bash).toBeUndefined();
    expect(events).toContain("turn_done");
    expect(events).not.toContain("completed");
    const items = projectTranscript(snapshot.branch).items;
    expect(items.at(-1)).toMatchObject({
      kind: "bash",
      command: "first shell",
      output: expect.stringContaining("shell-out") as string,
    });

    const stopped = next(session, "turn_done");
    await session.runBash("pending shell", true);
    await until(session, (s) => (s.bash?.output ?? "").includes("started"));
    expect(session.snapshot().status.bashRunning).toBe(true);
    session.abortBash();
    await stopped;
    expect(
      projectTranscript(session.snapshot().branch).items.at(-1),
    ).toMatchObject({ kind: "bash", cancelled: true, excluded: true });
  });
});

describe("tools", () => {
  it("executes a read on a fixture and pairs the result in the transcript", async () => {
    h = await createHarness();
    const session = await h.open();
    await writeFile(join(h.cwd, "note.txt"), "the note\n");
    const hold = gate();
    h.script(async (turn) => {
      turn.text("Reading");
      turn.toolCallStart("read", { path: join(h.cwd, "note.txt") });
      await hold.wait;
      turn.toolCallEnd();
      turn.done({ input: 200, output: 20 });
    }, reply("Read it"));
    await session.prompt("read the note");
    const streaming = await until(session, (s) =>
      Object.values(s.partialArguments ?? {}).some((json) => json !== ""),
    );
    // Half the JSON so far: the card can show what is being generated.
    expect(Object.values(streaming.partialArguments ?? {})[0]).toMatch(
      /^\{"path":/,
    );
    const done = next(session, "turn_done");
    hold.open();
    await done;
    const items = projectTranscript(session.snapshot().branch).items;
    const answer = items.find((item) => item.kind === "assistant");
    const call = answer?.blocks.find((block) => block.kind === "tool");
    expect(call?.kind === "tool" && call.call.name).toBe("read");
    expect(call?.kind === "tool" && call.call.result?.text).toContain(
      "the note",
    );
    expect(items.at(-1)).toMatchObject({ kind: "assistant" });
    expect(session.snapshot().partialArguments).toBeUndefined();
    expect(session.snapshot().status.tools).toEqual([]);
  });

  it("shows a running extension tool with its latest progress line", async () => {
    const hold = gate();
    h = await createHarness({
      extensions: [
        (pi: ExtensionAPI) => {
          pi.registerTool({
            name: "slow",
            label: "Slow",
            description: "waits",
            parameters: { type: "object", properties: {} },
            async execute(_id, _params, signal, onUpdate) {
              onUpdate?.({
                content: [{ type: "text", text: "step 1\nstep 2\n" }],
                details: {},
              });
              await Promise.race([
                hold.wait,
                new Promise((_, reject) => {
                  signal?.addEventListener("abort", () => {
                    reject(new Error("aborted"));
                  });
                }),
              ]);
              return {
                content: [{ type: "text", text: "slow done" }],
                details: {},
              };
            },
          });
        },
      ],
    });
    const session = await h.open();
    h.script((turn) => {
      turn.toolCall("slow", {});
      turn.done();
    }, reply("ok"));
    await session.prompt("go");
    const running = await until(
      session,
      (s) => s.status.tools[0]?.progress !== undefined,
    );
    expect(running.status.tools[0]).toMatchObject({
      name: "slow",
      progress: "step 2",
    });
    const done = next(session, "turn_done");
    hold.open();
    await done;
    expect(session.snapshot().status.tools).toEqual([]);
    expect(session.toolDefinitions().map((tool) => tool.name)).toContain(
      "slow",
    );
  });
});

describe("failures", () => {
  it("persists a streamed provider error as the answer and still settles the turn", async () => {
    h = await createHarness();
    const session = await h.open();
    const events = record(session);
    h.script((turn) => {
      turn.text("partial");
      turn.error("boom");
    });
    const done = next(session, "turn_done");
    await session.prompt("hi");
    await done;
    expect(lastAssistant(session)).toMatchObject({
      stopReason: "error",
      errorMessage: "boom",
    });
    expect(session.snapshot().status.running).toBe(false);
    expect(events.filter((type) => type === "turn_done")).toHaveLength(1);
  });

  it("settles a synchronous provider throw before a stream is returned", async () => {
    h = await createHarness();
    const session = await h.open();
    const events = record(session);
    h.script(new Error("setup failed"));
    const done = next(session, "turn_done");
    await session.prompt("hi");
    await done;
    expect(lastAssistant(session)).toMatchObject({
      stopReason: "error",
      errorMessage: "setup failed",
    });
    expect(session.snapshot().status.running).toBe(false);
    expect(session.snapshot().partial).toBeUndefined();
    expect(events.filter((type) => type === "turn_done")).toHaveLength(1);
  });

  it("shows Pi's own retry of a transient error, then the answer", async () => {
    h = await createHarness({
      settings: { retry: { enabled: true, maxRetries: 2, baseDelayMs: 1 } },
    });
    const session = await h.open();
    h.script((turn) => {
      turn.error("overloaded");
    }, reply("after retry"));
    await session.prompt("hi");
    const retrying = await until(session, (s) => s.status.retry !== null);
    expect(retrying.status.retry).toMatchObject({
      attempt: 1,
      maxAttempts: 2,
      message: "overloaded",
    });
    await next(session, "turn_done");
    expect(session.snapshot().status.retry).toBeNull();
    expect(messages(session).at(-1)).toBe("assistant:after retry");
  });

  it("turns a failing extension command into a notice", async () => {
    h = await createHarness({
      extensions: [
        (pi: ExtensionAPI) => {
          pi.registerCommand("boom", {
            description: "fails",
            handler: () => Promise.reject(new Error("command broke")),
          });
        },
      ],
    });
    const session = await h.open();
    await session.prompt("/boom");
    expect(session.snapshot().status.notices).toEqual([
      { level: "error", message: "command:boom: command broke" },
    ]);
    session.takePending();
    expect(session.snapshot().status.notices).toEqual([]);
  });
});

describe("compaction", () => {
  const settings = {
    compaction: { enabled: true, reserveTokens: 1000, keepRecentTokens: 20 },
  };

  async function talk(
    session: Awaited<ReturnType<Harness["open"]>>,
    text: string,
    script: Script,
  ) {
    h.script(script);
    const done = next(session, "turn_done");
    await session.prompt(text);
    await done;
  }

  it("excludes a failed attempt from the post-compaction estimate as soon as Pi omits it", async () => {
    h = await createHarness({
      settings: {
        ...settings,
        retry: { enabled: true, maxRetries: 1, baseDelayMs: 1 },
      },
    });
    const session = await h.open();
    await talk(session, "one", reply("first answer ".repeat(20)));
    await talk(
      session,
      "two",
      reply("second answer ".repeat(20), { input: 500 }),
    );
    h.script(reply("earlier work"));
    await session.compact();

    const discarded = "discarded".repeat(100);
    const omitted = until(
      session,
      (s) => s.branch.at(-1)?.type === "context_edit",
    );
    const done = next(session, "turn_done");
    let retryTokens: number | null = null;
    h.script(
      (turn) => {
        turn.text(discarded);
        turn.error("overloaded");
      },
      (turn) => {
        retryTokens = session.snapshot().status.contextTokens;
        turn.text("recovered");
        turn.done({ input: 80, output: 4 });
      },
    );
    await session.prompt("retry this");
    const atEdit = await omitted;
    await done;
    const request = JSON.stringify(h.calls.at(-1)?.context.messages);
    expect(request).toContain("retry this");
    expect(request).not.toContain("discarded");
    expect(messages(session)).toContain(`assistant:${discarded}`);
    expect(atEdit.status.contextTokensEstimated).toBe(true);
    expect(atEdit.status.contextTokens).toBe(retryTokens);
    expect(session.snapshot().status.contextTokens).toBe(84);
  });

  it("compacts on request and estimates the rebuilt context until the next answer", async () => {
    h = await createHarness({ settings });
    const session = await h.open();
    await talk(session, "one", reply("first answer ".repeat(20)));
    await talk(session, "two", reply("second answer ".repeat(20)));
    await talk(session, "three", reply("third", { input: 500, output: 5 }));
    expect(session.snapshot().status.contextTokens).toBe(505);

    const hold = gate();
    h.script(async (turn) => {
      turn.text("Summary of it all");
      await hold.wait;
      turn.done({ input: 50, output: 5 });
    });
    const compacting = session.compact();
    const during = await until(session, (s) => s.status.compacting);
    expect(during.status.compaction).toBeNull();
    hold.open();
    await compacting;
    const after = session.snapshot();
    expect(after.status.compacting).toBe(false);
    expect(after.status.compaction).toMatchObject({ reason: "manual" });
    expect(after.status.compaction?.tokensBefore).toBeGreaterThan(0);
    expect(after.status.contextTokens).toBe(
      after.status.compaction?.tokensAfter,
    );
    expect(after.status.contextTokensEstimated).toBe(true);
    const compaction = after.branch.find(
      (entry) => entry.type === "compaction",
    );
    expect(compaction?.type === "compaction" && compaction.summary).toContain(
      "Summary of it all",
    );

    await talk(session, "four", reply("fourth", { input: 80, output: 4 }));
    expect(session.snapshot().status.contextTokens).toBe(84);
    // A new prompt clears the success strip.
    expect(session.snapshot().status.compaction).toBeNull();
  });

  it("compacts by itself once a reply reports the window as nearly full", async () => {
    h = await createHarness({ settings });
    const session = await h.open();
    await talk(session, "one", reply("first answer ".repeat(20)));
    h.script(
      reply("big", { input: CONTEXT_WINDOW - 500, output: 10 }),
      reply("Auto summary"),
    );
    const events = record(session);
    const done = next(session, "turn_done");
    await session.prompt("two");
    await done;
    await until(session, (s) => s.status.compaction !== null);
    const status = session.snapshot().status;
    expect(status.compaction?.reason).toBe("threshold");
    expect(status.contextTokens).toBe(status.compaction?.tokensAfter);
    expect(status.contextTokensEstimated).toBe(true);
    expect(
      session.snapshot().branch.some((entry) => entry.type === "compaction"),
    ).toBe(true);
    expect(events).toContain("turn_done");
  });

  it("keeps a failed compaction as an alert and can be aborted", async () => {
    h = await createHarness({ settings });
    const session = await h.open();
    await talk(session, "one", reply("first answer ".repeat(20)));
    await talk(
      session,
      "two",
      reply("second answer ".repeat(20), { input: 500, output: 5 }),
    );
    h.script((turn) => {
      turn.error("summary failed");
    });
    await expect(session.compact()).rejects.toThrow();
    expect(session.snapshot().status.compactionError).toContain(
      "summary failed",
    );
    expect(session.snapshot().status).toMatchObject({
      contextTokens: 505,
      contextTokensEstimated: false,
    });
    expect(session.snapshot().status.compacting).toBe(false);

    h.script(async () => {
      await new Promise(() => {});
    });
    const aborted = session.compact();
    await until(session, (s) => s.status.compacting);
    session.abortCompaction();
    await expect(aborted).rejects.toThrow();
    expect(session.snapshot().status.compacting).toBe(false);
    expect(session.snapshot().status.compaction).toBeNull();
    expect(session.snapshot().status).toMatchObject({
      contextTokens: 505,
      contextTokensEstimated: false,
    });
  });
});
