import { createFakeWorld } from "@adapters/fake/index";
import { projectTranscript } from "@core/transcript";
import { createWorkspace } from "@core/workspace";
import { afterEach, expect, it, vi } from "vitest";
import {
  createHarness,
  gate,
  type Harness,
  next,
  reply,
  until,
} from "./pi-harness.ts";

let h: Harness;
afterEach(async () => {
  vi.useRealTimers();
  await h.dispose();
});
function workspaceFor(harness: Harness) {
  return createWorkspace({
    ...createFakeWorld(),
    runtime: harness.runtime,
    sessions: harness.catalog,
  });
}
const page = { count: 12, seen: new Set<string>(), unreadOnly: false };

it("voice leaves idle drafts open and interrupts real turns and shell work without stopping their owner", async () => {
  h = await createHarness({
    bashOperations: {
      exec: async (_command, _cwd, { signal, onData }) => {
        onData(Buffer.from("started"));
        await new Promise<void>((resolve) =>
          signal?.addEventListener(
            "abort",
            () => {
              resolve();
            },
            { once: true },
          ),
        );
        return { exitCode: 0 };
      },
    },
  });
  const workspace = workspaceFor(h);
  const draft = await h.open();
  expect(await workspace.voiceOverview()).toMatchObject([
    { id: draft.id, status: "idle" },
  ]);
  expect(await workspace.interruptLive(draft.id)).toBe(false);
  expect(h.runtime.get(draft.id)).toBe(draft);
  await workspace.abort(draft.id);
  expect(h.runtime.get(draft.id)).toBeUndefined();

  const live = await h.open();
  const { id } = live;
  h.script((turn) => {
    turn.text("in progress");
  });
  await workspace.sendLive(id, "Work", "followUp");
  await until(live, (s) => !!s.partial);
  expect(await workspace.interruptLive(id)).toBe(true);
  expect(live.snapshot().status.running).toBe(false);
  expect(await workspace.interruptLive(id)).toBe(false);
  const done = next(live, "turn_done");
  await live.runBash("offline shell", false);
  await until(live, (s) => s.bash?.output === "started");
  expect(await workspace.interruptLive(id)).toBe(true);
  await done;
  expect(projectTranscript(live.snapshot().branch).items.at(-1)).toMatchObject({
    kind: "bash",
    cancelled: true,
  });
  expect(h.runtime.get(id)).toBe(live);
});

it("interrupts retry backoff without another provider call or session shutdown", async () => {
  h = await createHarness({
    settings: { retry: { enabled: true, maxRetries: 1, baseDelayMs: 30_000 } },
  });
  const live = await h.open();
  h.script((turn) => {
    turn.error("overloaded");
  });
  await live.prompt("try once");
  await until(live, (s) => s.status.retry !== null);
  expect(await workspaceFor(h).interruptLive(live.id)).toBe(true);
  expect(live.snapshot().status.retry).toBeNull();
  expect(h.calls).toHaveLength(1);
  expect(h.runtime.get(live.id)).toBe(live);
});

it("keeps the closing decision in both bounded previews of a scripted reply", async () => {
  h = await createHarness();
  const workspace = workspaceFor(h);
  const live = await h.open();
  const question = "Should I migrate the database?";
  h.script(reply("Checks passed. ".repeat(80) + question));
  const done = next(live, "turn_done");
  await workspace.sendLive(live.id, "Check", "followUp");
  await done;
  const [row] = await workspace.voiceOverview();
  expect(row?.attention).toBe("possible_question");
  const detail = await workspace.voiceSession(live.id, {
    ...page,
    unreadOnly: true,
  });
  expect(detail?.unread).toBe(1);
  expect(detail?.messages).toHaveLength(1);
  for (const [text, limit] of [
    [row?.last_update?.text, 220],
    [detail?.messages[0]?.text, 1000],
  ] as const) {
    expect(text?.length).toBeLessThanOrEqual(limit);
    expect(text?.startsWith("Checks passed.")).toBe(true);
    expect(text?.endsWith(question)).toBe(true);
  }
});

it("tracks the actual recorded prompts across identical text, time, recall, mixed queues and reopen", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  h = await createHarness({
    extensions: [
      (pi) => {
        pi.on("input", (event) => {
          if (event.text === "consume") return { action: "handled" };
          if (event.text === "transform")
            return { action: "transform", text: "same" };
          return undefined;
        });
      },
    ],
  });
  const workspace = workspaceFor(h);
  const live = await h.open();
  const { id } = live;
  const hold = gate();
  h.script(
    reply("old"),
    async (turn) => {
      turn.text("running");
      await hold.wait;
      turn.done();
    },
    reply("one"),
    reply("two"),
    reply("three"),
    reply("four"),
  );
  const old = next(live, "turn_done");
  await workspace.sendLive(id, "consume", "followUp");
  await workspace.send(id, "same");
  await old;
  const done = next(live, "turn_done");
  await workspace.sendLive(id, "same", "followUp");
  await until(live, (s) => !!s.partial);
  await workspace.sendLive(id, "same", "steer");
  expect(await workspace.recallQueue(id)).toEqual({ text: "same", images: [] });
  await workspace.sendLive(id, "transform", "followUp");
  await workspace.send(id, "same", { behavior: "steer" });
  await workspace.sendLive(id, "same", "steer");
  await workspace.send(id, "same", { behavior: "followUp" });
  expect(live.snapshot().status.queue.map((q) => q.text)).toEqual(
    Array(4).fill("same"),
  );
  hold.open();
  await done;
  const detail = await workspace.voiceSession(id, page);
  const users = detail?.messages.filter((item) => item.role === "user");
  expect(users?.map((item) => item.unread)).toEqual([
    true,
    false,
    true,
    false,
    false,
    true,
  ]);
  expect(detail?.unread).toBe(9);
  const unread = detail?.messages.filter((item) => item.unread);
  expect((await workspace.voiceOverview())[0]?.entryIds).toEqual(
    unread?.map((item) => item.id),
  );
  const transcript = projectTranscript(live.snapshot().branch);
  expect(
    transcript.items
      .filter((item) => item.kind === "user")
      .map((item) => item.text),
  ).toEqual(Array(6).fill("same"));
  const sent = h.calls
    .at(-1)
    ?.context.messages.filter((m) => m.role === "user");
  expect(sent?.map((m) => m.content)).toEqual(
    Array(6).fill([{ type: "text", text: "same" }]),
  );
  expect(JSON.stringify(sent)).not.toContain("web-pi:voice");
  await live.stop();
  const stopped = await workspace.voiceSession(id, {
    ...page,
    unreadOnly: true,
  });
  expect(stopped?.messages).toEqual(unread);
  await h.open({ sessionId: id });
  expect((await workspace.voiceSession(id, page))?.messages).toEqual(
    detail?.messages,
  );
});

it("classifies by SDK admission when a browser turn wins the race with a pending voice input hook", async () => {
  const entered = gate();
  const release = gate();
  const finish = gate();
  h = await createHarness({
    extensions: [
      (pi) => {
        pi.on("input", async (event) => {
          if (event.text === "voice") {
            entered.open();
            await release.wait;
            return { action: "transform", text: "same" };
          }
          return undefined;
        });
      },
    ],
  });
  const workspace = workspaceFor(h);
  const live = await h.open();
  const done = next(live, "turn_done");
  h.script(async (turn) => {
    turn.text("answer");
    await finish.wait;
    turn.done();
  }, reply("follow-up"));
  const voice = workspace.sendLive(live.id, "voice", "followUp");
  await entered.wait;
  try {
    // Input hooks haven't started a run or persisted the draft yet.
    expect(await workspace.interruptLive(live.id)).toBe(false);
    expect(h.runtime.get(live.id)).toBe(live);
    await workspace.send(live.id, "same");
    await until(live, (s) => !!s.partial);
    release.open();
    await voice;
  } finally {
    release.open();
    finish.open();
  }
  await done;
  expect((await workspace.voiceSession(live.id, page))?.messages).toMatchObject(
    [
      { text: "same", unread: true },
      { text: "answer", unread: true },
      { text: "same", unread: false },
      { text: "follow-up", unread: true },
    ],
  );
});
