import { createRealtimeVoice } from "@adapters/openai/realtime";
import { createFakeWorld } from "@adapters/fake/index";
import type { VoiceEvent } from "@core/voice";
import { createWorkspace } from "@core/workspace";
import { MessageEvent, type WebSocket } from "undici";
import { afterEach, expect, it, vi } from "vitest";
import {
  createHarness,
  gate,
  messages,
  next,
  reply,
  until,
  type Harness,
} from "./pi-harness.ts";

let harness: Harness | undefined;
let disconnect: AbortController;
afterEach(async () => {
  disconnect.abort();
  vi.useRealTimers();
  await harness?.dispose();
  harness = undefined;
});

// Exercise the real protocol adapter, replacing only the authenticated socket.
async function call() {
  disconnect = new AbortController();
  const packets: { type: string; response?: { instructions: string } }[] = [];
  const close = vi.fn();
  const socket = {
    bufferedAmount: 0,
    close,
    send(data: string) {
      packets.push(JSON.parse(data) as (typeof packets)[number]);
    },
  } as unknown as WebSocket;
  const open = vi.fn(() => socket);
  const voice = createRealtimeVoice("private-key", open);
  const world = createFakeWorld({ delayMs: 1 });
  const runtime = harness?.runtime ?? world.runtime;
  const workspace = createWorkspace({
    ...world,
    runtime,
    sessions: harness?.catalog ?? world.sessions,
    voice,
  });
  const live = await runtime.open({ cwd: harness?.cwd ?? "/repo" });
  const events: (VoiceEvent | null)[] = [];
  await workspace.subscribeVoice(live.id, disconnect.signal, (event) =>
    events.push(event),
  );
  const receive = (type: string, fields: object = {}) => {
    socket.onmessage?.(
      new MessageEvent("message", {
        data: JSON.stringify({ type, ...fields }),
      }),
    );
  };
  socket.onopen?.(new Event("open"));
  receive("session.created");
  expect(events).toEqual([]);
  receive("session.updated");
  const ready = events[0];
  if (ready?.type !== "ready") throw new Error("Missing call token");
  const control = (input: unknown) => {
    workspace.voiceInput(live.id, ready.token, input);
  };
  const utterance = (item_id: string) => {
    receive("input_audio_buffer.speech_started", { item_id });
    receive("input_audio_buffer.speech_stopped", { item_id });
    receive("input_audio_buffer.committed", { item_id });
  };
  const complete = (item_id: string, transcript: string) => {
    receive("conversation.item.input_audio_transcription.completed", {
      item_id,
      transcript,
    });
  };
  const created = (id: string) => {
    receive("response.created", { response: { id, status: "in_progress" } });
  };
  const done = (id: string, status = "completed") => {
    receive("response.done", { response: { id, status } });
  };
  const responses = () =>
    packets.filter((packet) => packet.type === "response.create");
  return {
    open,
    close,
    events,
    packets,
    live,
    workspace,
    control,
    receive,
    utterance,
    complete,
    created,
    done,
    responses,
  };
}

it("configures server VAD without auto replies, merges overlapping ASR by onset, presents only the Pi answer", async () => {
  const {
    open,
    events,
    packets,
    live,
    control,
    receive,
    utterance,
    complete,
    created,
    done,
    responses,
  } = await call();
  expect(open).toHaveBeenCalledWith(
    "wss://api.openai.com/v1/realtime?model=gpt-realtime-2.1-mini",
    { Authorization: "Bearer private-key" },
  );
  const format = { type: "audio/pcm", rate: 24000 };
  expect(packets).toEqual([
    {
      type: "session.update",
      session: {
        type: "realtime",
        tools: [],
        max_output_tokens: 600,
        audio: {
          input: {
            format,
            transcription: { model: "gpt-transcribe" },
            turn_detection: {
              type: "server_vad",
              silence_duration_ms: 925,
              create_response: false,
              interrupt_response: false,
            },
          },
          output: { format, voice: "marin", speed: 1.15 },
        },
      },
    },
  ]);
  control({ type: "audio", audio: "AAA=" });
  expect(packets.at(-1)).toEqual({
    type: "input_audio_buffer.append",
    audio: "AAA=",
  });
  utterance("a");
  utterance("b");
  complete("b", " second ");
  utterance("c");
  complete("a", "first");
  expect(messages(live)).toEqual([]);
  complete("c", "third");
  complete("b", "repeat");
  await expect.poll(responses).toHaveLength(1);
  expect(messages(live)).toEqual([
    "user:first second third",
    "assistant:You said: first second third",
  ]);
  expect(responses()[0]?.response).toMatchObject({
    conversation: "none",
    input: [],
    instructions: expect.stringContaining(
      "You said: first second third",
    ) as string,
  });
  const speech = events.at(-1);
  if (speech?.type !== "speaking") throw new Error("Missing clip");
  created("upstream");
  receive("response.output_audio_transcript.delta", {
    response_id: "upstream",
    delta: "Brief summary",
  });
  receive("response.output_audio.delta", {
    response_id: "upstream",
    delta: "AAA=",
  });
  done("upstream");
  expect(events.slice(-4)).toEqual([
    { type: "caption", id: speech.id, delta: "Brief summary" },
    { type: "audio", id: speech.id, audio: "AAA=" },
    { type: "done", id: speech.id },
    { type: "listening" },
  ]);
  expect(JSON.stringify(events)).not.toMatch(
    /upstream|private-key|first second/,
  );
});

it("drops queued and pending speech on barge-in, flushes mute and scopes skip to one generation", async () => {
  const {
    workspace,
    live,
    control,
    receive,
    utterance,
    complete,
    created,
    done,
    packets,
    events,
    responses,
  } = await call();
  const type = async (text: string) => {
    const finished = next(live, "turn_done");
    await workspace.send(live.id, text);
    await finished;
  };
  await type("first");
  await type("queued");
  expect(responses()).toHaveLength(1);
  utterance("discard");
  control({ type: "mute", muted: true });
  control({ type: "audio", audio: "AAA=" });
  expect(packets.at(-1)).toEqual({ type: "input_audio_buffer.clear" });
  control({ type: "mute", muted: false });
  utterance("in-flight");
  receive("input_audio_buffer.cleared");
  complete("discard", "discarded");
  complete("in-flight", "also discarded");
  await type("fresh");
  await expect.poll(() => events.at(-1)?.type).toBe("speaking");
  created("old");
  expect(packets.at(-1)).toEqual({
    type: "response.cancel",
    response_id: "old",
  });
  receive("response.output_audio.delta", { response_id: "old", delta: "AAA=" });
  done("old", "cancelled");
  expect(responses()).toHaveLength(2);
  expect(responses().at(-1)?.response?.instructions).toContain("fresh");
  created("new");
  const speaking = events.at(-1);
  if (speaking?.type !== "speaking") throw new Error("Missing clip");
  control({ type: "skip", id: speaking.id });
  done("new", "cancelled");
  control({ type: "mute", muted: true });
  await type("muted");
  await expect.poll(responses).toHaveLength(3);
  created("latest");
  control({ type: "skip", id: speaking.id });
  receive("response.output_audio.delta", { response_id: "new", delta: "AAA=" });
  receive("response.output_audio.delta", {
    response_id: "latest",
    delta: "AQI=",
  });
  done("latest");
  expect(events.filter((event) => event?.type === "audio")).toMatchObject([
    { audio: "AQI=" },
  ]);
  expect(messages(live).join(" ")).not.toContain("discarded");
});

it("uses literal SDK prompts, keeps steering separate from cancellation and never speaks aborted/error output", async () => {
  const command = vi.fn();
  harness = await createHarness({
    extensions: [
      (pi) => {
        pi.registerCommand("example", {
          description: "should not run",
          handler: command,
        });
      },
    ],
  });
  const { live, utterance, complete, responses, workspace, created, done } =
    await call();
  const hold = gate();
  harness.script(async (turn) => {
    turn.text("update");
    await hold.wait;
    turn.done();
  }, reply("second"));
  utterance("one");
  complete("one", "/example");
  await until(live, (s) => !!s.partial);
  expect(responses()).toEqual([]);
  utterance("two");
  complete("two", "!echo hello");
  await until(live, (s) => s.status.queue.length > 0);
  expect(live.snapshot().status.queue).toEqual([
    { text: "!echo hello", behavior: "steer" },
  ]);
  const finished = next(live, "turn_done");
  hold.open();
  await finished;
  expect(command).not.toHaveBeenCalled();
  expect(messages(live)).toEqual([
    "user:/example",
    "assistant:update",
    "user:!echo hello",
    "assistant:second",
  ]);
  await expect.poll(responses).toHaveLength(1);
  created("one");
  done("one");
  await expect.poll(responses).toHaveLength(2);
  created("two");
  done("two");
  harness.script(
    (turn) => {
      turn.text("no");
      turn.error("failed");
    },
    async (turn) => {
      turn.text("partial");
      await new Promise(() => {});
    },
  );
  const failed = next(live, "turn_done");
  await workspace.send(live.id, "typed");
  await failed;
  await workspace.send(live.id, "another");
  await until(live, (s) => !!s.partial);
  await workspace.abort(live.id);
  expect(responses()).toHaveLength(2);
});

it("sanitizes terminal errors and never retries a submission after uncertain admission", async () => {
  const { live, utterance, complete, events, close } = await call();
  const prompt = vi
    .spyOn(live, "prompt")
    .mockRejectedValue(new Error("secret"));
  utterance("first");
  complete("first", "prompt");
  utterance("second");
  complete("second", "queued");
  await expect.poll(() => events.at(-1)).toBeNull();
  expect(prompt).toHaveBeenCalledOnce();
  expect(close).toHaveBeenCalledOnce();
  expect(JSON.stringify(events)).not.toContain("secret");
});

it("ends a call on provider failure without forwarding details", async () => {
  const { receive, close, events } = await call();
  receive("error", { error: { message: "private-key and provider data" } });
  expect(close).toHaveBeenCalledOnce();
  expect(events.at(-2)?.type).toBe("error");
  expect(events.at(-1)).toBeNull();
  expect(JSON.stringify(events)).not.toMatch(/private-key|provider data/);
});

it("does not submit half a phrase if an earlier transcription fails", async () => {
  const { utterance, complete, receive, events, live, close } = await call();
  utterance("a");
  utterance("b");
  complete("b", "last half");
  receive("conversation.item.input_audio_transcription.failed", {
    item_id: "a",
    transcript: "partial",
    error: { message: "secret" },
  });
  complete("a", "late first half");
  expect(messages(live)).toEqual([]);
  expect(close).toHaveBeenCalledOnce();
  expect(events.at(-2)?.type).toBe("error");
  expect(JSON.stringify(events)).not.toContain("secret");
});
