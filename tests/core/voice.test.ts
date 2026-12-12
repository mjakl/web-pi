import { createFakeWorld, assistantEntry } from "@adapters/fake/index";
import { createWorkspace, InspectionOnlySession } from "@core/workspace";
import type { VoiceEvent, VoiceProviderEvent } from "@core/voice";
import { afterEach, expect, it, vi } from "vitest";
import { next } from "#/adapters/pi-harness";

let abort: AbortController;
afterEach(() => {
  abort.abort();
  vi.useRealTimers();
});
function fixture() {
  abort = new AbortController();
  const world = createFakeWorld({
    delayMs: 1,
    sessions: ["selected", "other", "child", "gone"].map((id) => ({
      summary: {
        id,
        cwd: `/${id}`,
        fileSize: 1,
        createdAt: "2026-01-01",
        modifiedAt: "2026-01-01",
        inspectionOnly: id === "child",
      },
      entries: [assistantEntry("old", null, "Prior answer", 1)],
    })),
    missingFolders: ["/gone"],
    trustRequired: ["/selected"],
    script: (prompt) => [
      { thinking: "hidden reasoning" },
      { text: "pre-tool" },
      { tool: "read", arguments: { path: "private" }, result: "private" },
      { text: prompt },
    ],
  });
  let receive!: (event: VoiceProviderEvent) => void;
  const link = {
    audio: vi.fn(),
    clear: vi.fn(),
    speak: vi.fn(),
    cancel: vi.fn(),
    close: vi.fn(),
  };
  const voice = vi.fn((listener: typeof receive) => {
    receive = listener;
    return link;
  });
  const workspace = createWorkspace({ ...world, voice });
  const events: (VoiceEvent | null)[] = [];
  const start = (id = "selected") =>
    workspace.subscribeVoice(id, abort.signal, (event) => events.push(event));
  const open = async () => {
    await start();
    receive({ type: "ready" });
    const ready = events.at(-2);
    if (ready?.type !== "ready") throw new Error("Missing ready");
    return (input: unknown) => {
      workspace.voiceInput("selected", ready.token, input);
    };
  };
  const speak = (text: string) => {
    receive({ type: "hearing" });
    receive({ type: "transcript", text });
  };
  return { world, workspace, voice, start, open, link, events, speak };
}

it("reserves one call before awaiting access and never opens read-only, unknown or missing-folder sessions", async () => {
  const { world, start, voice } = fixture();
  await expect(start("child")).rejects.toBeInstanceOf(InspectionOnlySession);
  await expect(start("unknown")).rejects.toBeInstanceOf(InspectionOnlySession);
  await expect(start("gone")).rejects.toThrow();
  expect(world.runtime.live()).toEqual([]);
  expect(voice).not.toHaveBeenCalled();
  const first = start();
  await expect(start("other")).rejects.toMatchObject({ status: 409 });
  await first;
  expect(voice).toHaveBeenCalledOnce();
  expect(await world.trust.status("/selected")).toEqual({
    requiresTrust: true,
    trusted: false,
  });
});

it("only presents fresh finalized prose of the selected session, including typed turns; stops with its owner", async () => {
  const { workspace, open, link, world, events } = fixture();
  await open();
  await workspace.activate("other");
  for (const id of ["other", "selected"]) {
    const live = world.runtime.get(id);
    if (!live) throw new Error("Missing owner");
    const finished = next(live, "turn_done");
    await workspace.send(id, `typed in ${id}`);
    await finished;
  }
  await expect.poll(() => link.speak.mock.calls.length).toBe(1);
  expect(link.speak.mock.calls[0]?.[1]).toBe("typed in selected");
  expect(JSON.stringify(events)).not.toMatch(/hidden|private|Prior|other/);
  await workspace.stop("selected");
  expect(link.close).toHaveBeenCalledOnce();
  expect(events.at(-1)).toBeNull();
});

it("checks access again at admission and does not reopen a stopped owner", async () => {
  const { world, open, speak, events } = fixture();
  await open();
  const live = world.runtime.get("selected");
  if (!live) throw new Error("Missing owner");
  const prompt = vi.spyOn(live, "prompt");
  world.sessions.classification = () =>
    Promise.resolve({ kind: "unavailable" });
  speak("do something");
  await expect.poll(() => events.at(-1)).toBeNull();
  expect(prompt).not.toHaveBeenCalled();
  expect(live.snapshot().branch).toHaveLength(1);
});

it("releases only the voice resources on disconnect; Pi finishes a running turn", async () => {
  const { open, world, link, workspace } = fixture();
  await open();
  const live = world.runtime.get("selected");
  if (!live) throw new Error("Missing owner");
  const finished = next(live, "turn_done");
  await workspace.send("selected", "Still running");
  abort.abort();
  expect(link.close).toHaveBeenCalledOnce();
  await finished;
  expect(await workspace.lastAssistantText("selected")).toBe("Still running");
  expect(link.speak).not.toHaveBeenCalled();
});

it("acknowledges a matching End that races stream cancellation, but no other input", async () => {
  const { open, link } = fixture();
  const input = await open();
  abort.abort();
  expect(() => {
    input({ type: "audio", audio: "AAA=" });
  }).toThrow("not active");
  expect(() => {
    input({ type: "mute", muted: true });
  }).toThrow("not active");
  input({ type: "end" });
  expect(() => {
    input({ type: "end" });
  }).toThrow("not active");
  expect(link.close).toHaveBeenCalledOnce();
  expect(link.audio).not.toHaveBeenCalled();
});

it("keeps the transport alive, bounds capture rate and closes after twenty minutes", async () => {
  vi.useFakeTimers();
  const { open, events, link } = fixture();
  const input = await open();
  vi.advanceTimersByTime(10_000);
  expect(events.at(-1)).toEqual({ type: "ping" });
  vi.advanceTimersByTime(20 * 60_000 - 10_000);
  expect(events.at(-2)).toMatchObject({
    type: "error",
    message: expect.stringContaining("20-minute") as string,
  });
  expect(events.at(-1)).toBeNull();
  expect(link.close).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
  const nextCall = await open();
  expect(() => {
    input({ type: "end" });
  }).toThrow("not active");
  const audio = {
    type: "audio",
    audio: Buffer.alloc(24_000).toString("base64"),
  };
  for (let i = 0; i < 4; i++) nextCall(audio);
  expect(() => {
    nextCall(audio);
  }).toThrow("limit");
  expect(link.audio).toHaveBeenCalledTimes(4);
  expect(link.close).toHaveBeenCalledTimes(2);
});

it("does not bind a late runtime after the startup deadline", async () => {
  vi.useFakeTimers();
  const { world, start, voice } = fixture();
  const pending =
    Promise.withResolvers<Awaited<ReturnType<typeof world.runtime.open>>>();
  const open = vi
    .spyOn(world.runtime, "open")
    .mockReturnValueOnce(pending.promise);
  const rejected = expect(start()).rejects.toMatchObject({ status: 503 });
  await vi.advanceTimersByTimeAsync(30_000);
  await rejected;
  expect(open).toHaveBeenCalledOnce();
  await start("other");
  pending.resolve(await world.runtime.open({ sessionId: "selected" }));
  await vi.advanceTimersByTimeAsync(0);
  expect(voice).toHaveBeenCalledOnce();
});

it("does not revive a reply interrupted while its access check is in flight", async () => {
  const { world, workspace, open, speak, link } = fixture();
  await open();
  const live = world.runtime.get("selected");
  if (!live) throw new Error("Missing owner");
  const finished = next(live, "turn_done");
  await workspace.send(live.id, "old");
  const pending = Promise.withResolvers<boolean>();
  const check = vi
    .spyOn(world.projects, "available")
    .mockReturnValueOnce(pending.promise);
  await finished;
  await expect.poll(() => check.mock.calls.length).toBe(1);
  speak("");
  pending.resolve(true);
  const updated = next(live, "turn_done");
  await workspace.send(live.id, "new");
  await updated;
  await expect.poll(() => link.speak.mock.calls.length).toBe(1);
  expect(link.speak.mock.calls[0]?.[1]).toBe("new");
});
