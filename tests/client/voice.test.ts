import { Composer } from "@web/views/Composer";
import { decodePcm, encodePcm } from "@web/client/voice-call";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import {
  area,
  byId,
  click,
  flush,
  htmx,
  htmxEvent,
  json,
  mount,
  query,
  render,
  type,
} from "./helpers.ts";

// The browser and the server are both faked at their boundaries: the media
// and audio APIs happy-dom lacks, and `fetch` for the NDJSON stream and the
// input posts. Nothing reaches a microphone, a speaker or a provider.

class FakeSource extends EventTarget {
  buffer: { samples: number } | null = null;
  startedAt: number | undefined;
  stopped = false;
  connect = vi.fn();
  start(when: number): void {
    this.startedAt = when;
  }
  stop(): void {
    this.stopped = true;
    this.dispatchEvent(new Event("ended"));
  }
  end(): void {
    this.dispatchEvent(new Event("ended"));
  }
}

class FakeContext extends EventTarget {
  static instances: FakeContext[] = [];
  state = "running";
  currentTime = 0;
  destination = {};
  sources: FakeSource[] = [];
  audioWorklet = { addModule: vi.fn(() => Promise.resolve()) };
  constructor() {
    super();
    FakeContext.instances.push(this);
  }
  resume = vi.fn(() => Promise.resolve());
  close = vi.fn(() => {
    this.state = "closed";
    return Promise.resolve();
  });
  createMediaStreamSource(): object {
    const node = { connect: vi.fn(() => node), disconnect: vi.fn() };
    return node;
  }
  createBuffer(_channels: number, samples: number): object {
    return { samples, getChannelData: () => new Float32Array(samples) };
  }
  createBufferSource(): FakeSource {
    const source = new FakeSource();
    this.sources.push(source);
    return source;
  }
}

class FakeWorkletNode {
  static instances: FakeWorkletNode[] = [];
  port = {
    onmessage: null as ((event: { data: ArrayBuffer }) => void) | null,
    postMessage: vi.fn(),
  };
  connect = vi.fn((next: unknown) => next);
  disconnect = vi.fn();
  constructor() {
    FakeWorkletNode.instances.push(this);
  }
}

/** The body of the voice stream: the test writes the server's lines. */
class FakeStream {
  private queue: (Uint8Array | null | Error)[] = [];
  private waiting: (() => void) | undefined;
  readonly signal: AbortSignal | null | undefined;
  constructor(signal: AbortSignal | null | undefined) {
    this.signal = signal;
    signal?.addEventListener("abort", () => {
      this.fail(new DOMException("Aborted", "AbortError"));
    });
  }
  private add(item: Uint8Array | null | Error): void {
    this.queue.push(item);
    this.waiting?.();
  }
  send(...events: object[]): void {
    this.add(
      new TextEncoder().encode(
        events.map((event) => `${JSON.stringify(event)}\n`).join(""),
      ),
    );
  }
  raw(text: string): void {
    this.add(new TextEncoder().encode(text));
  }
  close(): void {
    this.add(null);
  }
  fail(error: Error): void {
    this.add(error);
  }
  getReader(): object {
    const read = async (): Promise<{ done: boolean; value?: Uint8Array }> => {
      for (;;) {
        const item = this.queue.shift();
        if (item instanceof Error) throw item;
        if (item === null) return { done: true };
        if (item) return { done: false, value: item };
        await new Promise<void>((resolve) => {
          this.waiting = resolve;
        });
      }
    };
    return { read };
  }
}

type Input = { type: string; [key: string]: unknown };
type Request = { url: string; init: RequestInit };

const track = {
  enabled: true,
  stop: vi.fn(),
  listeners: new Map<string, () => void>(),
  addEventListener(name: string, listener: () => void): void {
    this.listeners.set(name, listener);
  },
};
const media = {
  getTracks: () => [track],
  getAudioTracks: () => [track],
} as unknown as MediaStream;

let permission: ReturnType<typeof vi.fn<() => Promise<MediaStream>>>;
let requests: Request[];
let streams: FakeStream[];
/** What the next start gets instead of a stream. */
let refusal: Response | undefined;
/** Holds input posts back until released, to observe ordering. */
let inputGate: Promise<void> | undefined;
let inputRefusal: Response | undefined;

beforeEach(() => {
  FakeContext.instances = [];
  FakeWorkletNode.instances = [];
  track.enabled = true;
  track.stop.mockReset();
  track.listeners.clear();
  requests = [];
  streams = [];
  refusal = undefined;
  inputGate = undefined;
  inputRefusal = undefined;
  permission = vi.fn(() => Promise.resolve(media));
  vi.stubGlobal("isSecureContext", true);
  vi.stubGlobal("AudioContext", FakeContext);
  vi.stubGlobal("AudioWorkletNode", FakeWorkletNode);
  vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:worklet");
  vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
  Object.defineProperty(navigator, "mediaDevices", {
    configurable: true,
    value: { getUserMedia: permission },
  });
  onTestFinished(() => {
    Reflect.deleteProperty(navigator, "mediaDevices");
  });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL, init: RequestInit = {}) => {
      const url = String(input);
      requests.push({ url, init });
      if (url.endsWith("/voice")) {
        if (refusal) return refusal;
        const stream = new FakeStream(init.signal);
        streams.push(stream);
        return { ok: true, status: 200, body: stream } as unknown as Response;
      }
      if (url.endsWith("/voice/input")) {
        await inputGate;
        // The end post is best effort and never read.
        if (inputRefusal && init.keepalive !== true) return inputRefusal;
      }
      return new Response(null, { status: 204 });
    }),
  );
});

function sessionMarkup(id: string): string {
  const view = {
    summary: { id },
    models: [],
    status: null,
    voiceEnabled: true,
  };
  return `<main data-session-id="${id}" data-cwd="/repo">${render(Composer({ sessionId: id, cwd: "/repo", view }))}</main>`;
}

async function page(options: { consent?: boolean } = {}): Promise<void> {
  if (options.consent !== false)
    localStorage.setItem("web-pi:voice-consent", "1");
  mount(
    `<nav><div class="session-row"><a href="/sessions/s1">One</a></div>` +
      `<div class="session-row"><a href="/sessions/s2">Two</a></div></nav>` +
      `<div id="session-region">${sessionMarkup("s1")}</div>`,
  );
  byId("composer").addEventListener("submit", (event) => {
    event.preventDefault();
  });
  const { setUpComposer } = await import("@web/client/composer");
  setUpComposer();
}

/** Swaps the session region the way a navigation or a re-render does. */
function showSession(id: string): void {
  htmxEvent(byId("composer"), "htmx:before:cleanup");
  byId("session-region").innerHTML = sessionMarkup(id);
  htmxEvent(byId("composer"), "htmx:after:process");
  vi.advanceTimersByTime(0);
}

async function settle(): Promise<void> {
  for (let round = 0; round < 6; round += 1) await flush();
}

const voiceButton = () => byId("voice-button") as HTMLButtonElement;
const strip = () => byId("voice-strip");
const state = () => query(".voice-state-label").textContent;
const pausedText = (): string | null =>
  byId("voice-paused").hidden ? null : query(".voice-paused-text").textContent;
const stream = (): FakeStream => {
  const last = streams.at(-1);
  if (!last) throw new Error("No voice stream was opened");
  return last;
};
const context = (): FakeContext => {
  const last = FakeContext.instances.at(-1);
  if (!last) throw new Error("No audio context was created");
  return last;
};
const starts = (): Request[] =>
  requests.filter((request) => request.url.endsWith("/voice"));
function sent(request: Request | undefined): Input {
  const body = request?.init.body;
  if (typeof body !== "string") throw new Error("Not a JSON input post");
  return JSON.parse(body) as Input;
}
function inputs(): Input[] {
  return requests
    .filter((request) => request.url.endsWith("/voice/input"))
    .map(sent);
}
function speak(samples = 2400, value = 1200): void {
  const node = FakeWorkletNode.instances.at(-1);
  if (!node) throw new Error("The microphone is not open");
  node.port.onmessage?.({ data: new Int16Array(samples).fill(value).buffer });
}
function pcm(samples: number): string {
  return encodePcm([new Int16Array(samples).fill(500)]);
}

/** A running conversation: consent given, stream ready, microphone open. */
async function converse(): Promise<void> {
  await page();
  click(voiceButton());
  await settle();
  stream().send({ type: "ready", token: "secret" }, { type: "listening" });
  await settle();
}

async function queueReplies(...ids: string[]): Promise<void> {
  for (const id of ids) {
    stream().send(
      { type: "speaking", id },
      { type: "caption", id, delta: `Reply ${id}` },
      { type: "audio", id, audio: pcm(2400) },
      { type: "done", id },
    );
    await settle();
  }
}

function expectReleased(): void {
  expect(track.stop).toHaveBeenCalled();
  expect(context().close).toHaveBeenCalled();
  expect(stream().signal?.aborted).toBe(true);
  expect(strip().hidden).toBe(true);
}

describe("voice conversation control", () => {
  it("is one icon immediately left of Dictate, labelled for assistive technology", async () => {
    await page();
    const button = voiceButton();
    expect(button.type).toBe("button");
    expect(button.nextElementSibling).toBe(byId("dictation-button"));
    expect(byId("dictation-button").nextElementSibling).toBe(
      query(".composer-action-primary"),
    );
    expect(button.textContent.trim()).toBe("");
    expect(button.querySelector("svg")?.getAttribute("aria-hidden")).toBe(
      "true",
    );
    expect(button.getAttribute("aria-label")).toBe("Start voice conversation");
    expect(button.title).toBe("Start voice conversation");
    expect(button.disabled).toBe(false);
    expect(strip().hidden).toBe(true);
    expect(pausedText()).toBeNull();

    type(area(), "a draft");
    expect(button.hidden).toBe(false);
    expect(button.disabled).toBe(false);
    expect(button.title).toBe("Start voice conversation");
    expect(requests).toEqual([]);
  });

  it("is absent where there is no session to talk to", async () => {
    mount(
      `<div id="session-region"><main data-cwd="/repo">${render(Composer({ cwd: "/repo" }))}</main></div>`,
    );
    const { setUpComposer } = await import("@web/client/composer");
    setUpComposer();
    expect(document.getElementById("voice-button")).toBeNull();
    expect(document.getElementById("voice-strip")).toBeNull();
    expect((byId("dictation-button") as HTMLButtonElement).disabled).toBe(
      false,
    );
  });
});

describe("starting a voice conversation", () => {
  it("asks once, in plain terms, before the first conversation", async () => {
    await page({ consent: false });
    click(voiceButton());
    const consent = byId("voice-consent") as HTMLDialogElement;
    expect(consent.open).toBe(true);
    const terms = consent.textContent;
    expect(terms).toContain("sent to this session as a message, automatically");
    expect(terms).toContain("usual tools and permissions");
    expect(terms).toContain("OpenAI processes your audio and the reply text");
    expect(terms).toContain("open and visible");
    expect(requests).toEqual([]);
    expect(permission).not.toHaveBeenCalled();
    expect(FakeContext.instances).toHaveLength(0);

    click(query("#voice-consent button[value=cancel]"));
    await settle();
    expect(consent.open).toBe(false);
    expect(requests).toEqual([]);
    expect(strip().hidden).toBe(true);

    click(voiceButton());
    click(query("#voice-consent button[value=confirm]"));
    await settle();
    expect(consent.open).toBe(false);
    expect(starts()).toHaveLength(1);
    expect(strip().hidden).toBe(false);

    click(query(".voice-end"));
    click(voiceButton());
    await settle();
    expect(consent.open).toBe(false);
    expect(starts()).toHaveLength(2);
  });

  it("opens the stream, then the microphone, and streams ordered audio with the call token", async () => {
    await page();
    type(area(), "typed draft");
    voiceButton().focus();
    click(voiceButton());
    expect(document.activeElement).toBe(strip());
    expect(state()).toBe("Connecting…");
    expect(voiceButton().hidden).toBe(true);
    expect((query(".voice-mute") as HTMLButtonElement).disabled).toBe(true);
    await settle();
    const [start] = starts();
    expect(start?.url).toBe("/sessions/s1/voice");
    expect(start?.init.method).toBe("POST");
    expect(start?.init.headers).toEqual({ "X-Web-Pi-Voice": "1" });
    expect(start?.init.cache).toBe("no-store");
    expect(start?.init.body).toBeUndefined();
    expect(permission).toHaveBeenCalledOnce();
    expect(context().resume).toHaveBeenCalled();

    // Frames before the token are never sent anywhere.
    speak();
    await settle();
    expect(inputs()).toEqual([]);
    expect(state()).toBe("Connecting…");

    stream().send({ type: "ready", token: "secret" }, { type: "listening" });
    await settle();
    expect(state()).toBe("Listening");
    expect((query(".voice-mute") as HTMLButtonElement).disabled).toBe(false);
    speak(2400, 1200);
    await settle();
    const request = requests.at(-1);
    expect(request?.url).toBe("/sessions/s1/voice/input");
    expect(request?.init.headers).toEqual({
      "X-Web-Pi-Voice": "1",
      "X-Web-Pi-Voice-Token": "secret",
      "Content-Type": "application/json",
    });
    expect(request?.init.cache).toBe("no-store");
    const [first] = inputs();
    expect(first?.type).toBe("audio");
    expect([...decodePcm(String(first?.["audio"]))]).toEqual(
      Array.from({ length: 2400 }, () => 1200),
    );

    // The draft, its form and Dictate's separate role are left alone.
    expect(area().value).toBe("typed draft");
    expect((byId("dictation-button") as HTMLButtonElement).disabled).toBe(true);
    expect(byId("dictation-button").title).toBe("End voice to dictate");
    expect(query(".composer-action-primary").getAttribute("aria-label")).toBe(
      "Send",
    );
    expect(
      requests.some((request) => /\/(prompt|abort)$/.test(request.url)),
    ).toBe(false);
  });

  it("times out a stalled open before asking for the microphone", async () => {
    await page();
    const pending = Promise.withResolvers<Response>();
    vi.mocked(fetch).mockReturnValueOnce(pending.promise);
    click(voiceButton());
    const signal = vi.mocked(fetch).mock.calls[0]?.[1]?.signal;
    vi.advanceTimersByTime(50_000);
    expect(signal?.aborted).toBe(true);
    expect(context().close).toHaveBeenCalled();
    expect(pausedText()).toContain("timed out");
    expect(query(".voice-resume").textContent).toBe("Retry");
    pending.resolve(new Response("late"));
    await settle();
    expect(permission).not.toHaveBeenCalled();
  });

  it("releases a microphone while waiting for a missing ready event", async () => {
    await page();
    click(voiceButton());
    await settle();
    vi.advanceTimersByTime(25_000);
    expectReleased();
    expect(inputs()).toEqual([]);
    expect(query(".voice-resume").textContent).toBe("Resume");
  });

  it("cannot stay in microphone setup on server pings alone", async () => {
    await page();
    const grant = Promise.withResolvers<MediaStream>();
    permission.mockReturnValue(grant.promise);
    click(voiceButton());
    await settle();
    stream().send({ type: "ready", token: "secret" });
    await settle();
    for (let i = 0; i < 4; i++) {
      vi.advanceTimersByTime(10_000);
      stream().send({ type: "ping" });
      await settle();
    }
    vi.advanceTimersByTime(10_000);
    grant.resolve(media);
    await settle();
    expectReleased();
    expect(pausedText()).toContain("timed out");
    expect(inputs()).toEqual([{ type: "end" }]);
  });

  it("shows the server's refusal without asking for the microphone", async () => {
    await page();
    refusal = json(
      { error: "Voice is not configured. Set OPENAI_API_KEY on the server." },
      503,
    );
    click(voiceButton());
    await settle();
    expect(pausedText()).toBe(
      "Voice is not configured. Set OPENAI_API_KEY on the server.",
    );
    expect(query(".voice-resume").textContent).toBe("Retry");
    expect(strip().hidden).toBe(true);
    expect(voiceButton().hidden).toBe(true);
    expect(permission).not.toHaveBeenCalled();
    expect(context().close).toHaveBeenCalled();
    expect((byId("dictation-button") as HTMLButtonElement).disabled).toBe(
      false,
    );
    // Nothing retries by itself.
    vi.advanceTimersByTime(60_000);
    await settle();
    expect(starts()).toHaveLength(1);

    click(query(".voice-dismiss"));
    expect(pausedText()).toBeNull();
    expect(voiceButton().hidden).toBe(false);
  });

  it.each([
    ["NotAllowedError", "Microphone access is blocked"],
    ["NotFoundError", "Could not access your microphone"],
  ])(
    "releases the call when the microphone fails with %s",
    async (name, message) => {
      await page();
      permission.mockRejectedValue(Object.assign(new Error(name), { name }));
      click(voiceButton());
      await settle();
      expect(pausedText()).toContain(message);
      expect(query(".voice-resume").textContent).toBe("Retry");
      expect(stream().signal?.aborted).toBe(true);
      expect(context().close).toHaveBeenCalled();
      expect(inputs()).toEqual([]);
    },
  );

  it("names what an unsupported or insecure browser lacks, before asking anything", async () => {
    await page({ consent: false });
    vi.stubGlobal("isSecureContext", false);
    click(voiceButton());
    await settle();
    expect((byId("voice-consent") as HTMLDialogElement).open).toBe(false);
    expect(pausedText()).toContain("secure connection");
    expect(query(".voice-resume").hidden).toBe(true);
    expect(requests).toEqual([]);
    expect(FakeContext.instances).toHaveLength(0);
  });

  it("stops a microphone granted after the conversation was ended", async () => {
    await page();
    let grant: (stream: MediaStream) => void = () => {};
    permission.mockReturnValue(
      new Promise<MediaStream>((resolve) => {
        grant = resolve;
      }),
    );
    click(voiceButton());
    await settle();
    stream().send({ type: "ready", token: "secret" });
    await settle();
    click(query(".voice-end"));
    expect(strip().hidden).toBe(true);
    grant(media);
    await settle();
    expect(track.stop).toHaveBeenCalled();
    expect(FakeWorkletNode.instances).toHaveLength(0);
    expect(inputs()).toEqual([{ type: "end" }]);
  });
});

describe("during a voice conversation", () => {
  it("follows the server's states and plays a spoken summary with its caption", async () => {
    await converse();
    stream().send({ type: "hearing" });
    await settle();
    expect(state()).toBe("Listening");
    stream().send({ type: "transcribing" });
    await settle();
    expect(state()).toBe("Transcribing…");
    stream().send({ type: "working" });
    await settle();
    expect(state()).toBe("Agent working");
    expect(query(".voice-caption").hidden).toBe(true);

    stream().send(
      { type: "speaking", id: "a" },
      { type: "caption", id: "a", delta: "The test " },
      { type: "audio", id: "a", audio: pcm(2400) },
      { type: "caption", id: "a", delta: "passed." },
      { type: "audio", id: "a", audio: pcm(1200) },
      { type: "listening" },
      { type: "ping" },
    );
    await settle();
    expect(state()).toBe("Speaking");
    expect(query(".voice-caption").hidden).toBe(false);
    expect(query(".voice-caption-text").textContent).toBe("The test passed.");
    const [first, second] = context().sources;
    expect(first?.buffer?.samples).toBe(2400);
    // Chunks are scheduled back to back, not on top of each other.
    expect(second?.startedAt).toBeCloseTo((first?.startedAt ?? 0) + 0.1);

    // Generation ended, but the queue still plays out before the state moves.
    stream().send({ type: "done", id: "a" });
    await settle();
    expect(state()).toBe("Speaking");
    first?.end();
    expect(state()).toBe("Speaking");
    second?.end();
    expect(state()).toBe("Listening");
    expect(query(".voice-caption").hidden).toBe(true);
    // The browser reports nothing back about what it heard or played.
    expect(inputs()).toEqual([]);
  });

  it("skips one reply's audio without silencing the next", async () => {
    await converse();
    stream().send(
      { type: "speaking", id: "a" },
      { type: "caption", id: "a", delta: "A long summary" },
      { type: "audio", id: "a", audio: pcm(2400) },
    );
    await settle();
    click(query(".voice-skip"));
    await settle();
    expect(context().sources[0]?.stopped).toBe(true);
    expect(inputs()).toEqual([{ type: "skip", id: "a" }]);
    expect(state()).toBe("Listening");
    expect(query(".voice-caption").hidden).toBe(true);

    // Late pieces of the skipped reply stay silent and off screen.
    stream().send(
      { type: "audio", id: "a", audio: pcm(2400) },
      { type: "caption", id: "a", delta: " continues" },
      { type: "done", id: "a" },
    );
    await settle();
    expect(context().sources).toHaveLength(1);
    expect(query(".voice-caption").hidden).toBe(true);

    stream().send(
      { type: "speaking", id: "b" },
      { type: "caption", id: "b", delta: "Next reply" },
      { type: "audio", id: "b", audio: pcm(2400) },
    );
    await settle();
    expect(context().sources).toHaveLength(2);
    expect(context().sources[1]?.stopped).toBe(false);
    expect(state()).toBe("Speaking");
    expect(query(".voice-caption-text").textContent).toBe("Next reply");
    expect(strip().hidden).toBe(false);
  });

  it("tracks the audible clip through queued generations, skip and drain", async () => {
    await converse();
    await queueReplies("a", "b", "c");
    const caption = query(".voice-caption-text");
    expect(caption.textContent).toBe("Reply a");
    expect(context().sources).toHaveLength(1);
    click(query(".voice-skip"));
    expect(inputs()).toEqual([{ type: "skip", id: "a" }]);
    expect(context().sources[0]?.stopped).toBe(true);
    expect(context().sources[1]?.startedAt).toBeCloseTo(0.035);
    context().sources[0]?.end();
    expect(caption.textContent).toBe("Reply b");
    context().sources[1]?.end();
    expect(caption.textContent).toBe("Reply c");
    context().sources[2]?.end();
    expect(state()).toBe("Listening");
  });

  it.each(["hearing", "end"])(
    "drops current and queued clips on %s",
    async (stop) => {
      await converse();
      await queueReplies("a", "b");
      if (stop === "end") click(query(".voice-end"));
      else stream().send({ type: "hearing" });
      await settle();
      expect(context().sources[0]?.stopped).toBe(true);
      context().sources[0]?.end();
      expect(context().sources).toHaveLength(1);
      if (stop === "end") expectReleased();
      else expect(state()).toBe("Listening");
    },
  );

  it("bounds local playback even if the server generation queue is empty", async () => {
    await converse();
    await queueReplies("a", "b", "c", "d", "e", "f");
    expectReleased();
    expect(pausedText()).toContain("fell behind");
  });

  it("gives way at once when the reader starts speaking", async () => {
    await converse();
    stream().send(
      { type: "speaking", id: "a" },
      { type: "audio", id: "a", audio: pcm(2400) },
    );
    await settle();
    stream().send(
      { type: "hearing" },
      { type: "audio", id: "a", audio: pcm(2400) },
    );
    await settle();
    expect(context().sources).toHaveLength(1);
    expect(context().sources[0]?.stopped).toBe(true);
    expect(state()).toBe("Listening");
    expect(query(".voice-caption").hidden).toBe(true);
    // Interrupting is the server's to notice: the browser sends no skip.
    expect(inputs()).toEqual([]);
  });

  it("mutes capture locally, discards unsent audio, and still plays replies", async () => {
    await converse();
    let release: () => void = () => {};
    inputGate = new Promise<void>((resolve) => {
      release = resolve;
    });
    speak();
    speak();
    speak();
    const mute = query(".voice-mute");
    click(mute);
    expect(mute.textContent).toBe("Unmute");
    expect(mute.getAttribute("aria-pressed")).toBe("true");
    expect(state()).toBe("Muted");
    expect(track.enabled).toBe(false);
    speak();
    release();
    inputGate = undefined;
    await settle();
    // Only the frame already on the wire left; the rest was never sent.
    expect(inputs().map((input) => input.type)).toEqual(["audio", "mute"]);
    expect(decodePcm(String(inputs()[0]?.["audio"]))).toHaveLength(2400);
    expect(inputs()[1]).toEqual({ type: "mute", muted: true });

    stream().send(
      { type: "working" },
      { type: "speaking", id: "a" },
      { type: "audio", id: "a", audio: pcm(2400) },
    );
    await settle();
    expect(context().sources).toHaveLength(1);
    expect(state()).toBe("Speaking");
    expect(query(".voice-state-detail").hidden).toBe(false);
    expect(query(".voice-state-detail").textContent).toBe("Mic muted");

    click(mute);
    speak();
    await settle();
    expect(track.enabled).toBe(true);
    expect(mute.getAttribute("aria-pressed")).toBe("false");
    expect(inputs().map((input) => input.type)).toEqual([
      "audio",
      "mute",
      "mute",
      "audio",
    ]);
    expect(inputs()[2]).toEqual({ type: "mute", muted: false });
  });

  it("sends audio that waited behind a slow post as one ordered batch of at most 500 ms", async () => {
    await converse();
    let release: () => void = () => {};
    inputGate = new Promise<void>((resolve) => {
      release = resolve;
    });
    for (let frame = 1; frame <= 8; frame += 1) speak(2400, frame);
    release();
    inputGate = undefined;
    await settle();
    const batches = inputs().map((input) => [
      ...decodePcm(String(input["audio"])),
    ]);
    expect(batches.map((batch) => batch.length)).toEqual([2400, 12_000, 4800]);
    expect(batches.flat().filter((_, index) => index % 2400 === 0)).toEqual([
      1, 2, 3, 4, 5, 6, 7, 8,
    ]);
  });

  it("ends, with an explicit resume, when the connection cannot keep up", async () => {
    await converse();
    inputGate = new Promise<void>(() => {});
    for (let frame = 0; frame < 40; frame += 1) speak();
    await settle();
    expect(pausedText()).toBe("Connection too slow for voice · Mic off");
    expectReleased();
  });

  it("ends only the conversation: the agent, the draft and the session stay", async () => {
    await converse();
    type(area(), "still typing");
    stream().send({ type: "working" });
    await settle();
    click(query(".voice-end"));
    await settle();
    expectReleased();
    expect(pausedText()).toBeNull();
    expect(voiceButton().hidden).toBe(false);
    expect((byId("dictation-button") as HTMLButtonElement).disabled).toBe(
      false,
    );
    expect(byId("dictation-button").title).toBe("Record dictation");
    expect(area().value).toBe("still typing");
    const end = requests.at(-1);
    expect(end?.url).toBe("/sessions/s1/voice/input");
    expect(sent(end)).toEqual({ type: "end" });
    expect(end?.init.keepalive).toBe(true);
    expect(end?.init.signal).toBeUndefined();
    expect(requests.some((request) => request.url.endsWith("/abort"))).toBe(
      false,
    );
    // The microphone that stopped sends nothing more.
    speak();
    await settle();
    expect(inputs().at(-1)).toEqual({ type: "end" });
  });
});

describe("losing the foreground or the connection", () => {
  it.each([
    [
      "the page is hidden",
      () => {
        vi.spyOn(document, "hidden", "get").mockReturnValue(true);
        document.dispatchEvent(new Event("visibilitychange"));
      },
      "Voice paused · Mic off",
    ],
    [
      "the page is put away",
      () => {
        window.dispatchEvent(new Event("pagehide"));
      },
      "Voice paused · Mic off",
    ],
    [
      "the network drops",
      () => {
        window.dispatchEvent(new Event("offline"));
      },
      "Voice disconnected · Mic off",
    ],
    [
      "the stream ends",
      () => {
        stream().close();
      },
      "Voice disconnected · Mic off",
    ],
    [
      "the stream breaks",
      () => {
        stream().fail(new TypeError("network error"));
      },
      "Voice disconnected · Mic off",
    ],
    [
      "the server reports an error",
      () => {
        stream().send({ type: "error", message: "Voice session expired." });
      },
      "Voice session expired.",
    ],
    [
      "the microphone is unplugged",
      () => {
        track.listeners.get("ended")?.();
      },
      "Microphone disconnected · Voice ended",
    ],
    [
      "the audio session is interrupted",
      () => {
        context().state = "interrupted";
        context().dispatchEvent(new Event("statechange"));
      },
      "Audio was interrupted · Mic off",
    ],
  ])(
    "releases everything when %s and waits for an explicit resume",
    async (_name, lose, message) => {
      await converse();
      stream().send(
        { type: "speaking", id: "a" },
        { type: "audio", id: "a", audio: pcm(2400) },
      );
      await settle();
      lose();
      await settle();
      expectReleased();
      expect(context().sources[0]?.stopped).toBe(true);
      expect(pausedText()).toBe(message);
      expect(query(".voice-resume").textContent).toBe("Resume");
      expect(voiceButton().hidden).toBe(true);

      // Coming back does not reconnect or replay anything.
      vi.spyOn(document, "hidden", "get").mockReturnValue(false);
      document.dispatchEvent(new Event("visibilitychange"));
      window.dispatchEvent(new Event("online"));
      window.dispatchEvent(new Event("pageshow"));
      vi.advanceTimersByTime(60_000);
      await settle();
      expect(starts()).toHaveLength(1);
      expect(FakeContext.instances).toHaveLength(1);

      click(query(".voice-resume"));
      await settle();
      expect(starts()).toHaveLength(2);
      expect(pausedText()).toBeNull();
      expect(strip().hidden).toBe(false);
      expect(state()).toBe("Connecting…");
    },
  );

  it("trusts downlink events, not successful input, and requires explicit resume after a stall", async () => {
    await converse();
    type(area(), "draft survives");
    for (let i = 0; i < 6; i++) {
      vi.advanceTimersByTime(10_000);
      stream().send({ type: "ping" });
      await settle();
    }
    await queueReplies("a", "b");
    vi.advanceTimersByTime(24_999);
    speak();
    await settle();
    expect(state()).toBe("Speaking");
    vi.advanceTimersByTime(1);
    expectReleased();
    expect(context().sources[0]?.stopped).toBe(true);
    expect(inputs().map(({ type }) => type)).toEqual(["audio", "end"]);
    expect(area().value).toBe("draft survives");
    expect(query(".voice-resume").textContent).toBe("Resume");
    vi.advanceTimersByTime(60_000);
    expect(starts()).toHaveLength(1);
    click(query(".voice-resume"));
    await settle();
    expect(starts()).toHaveLength(2);
    expect(context().sources).toHaveLength(0);
  });

  it("reports a refused input once and stops", async () => {
    await converse();
    inputRefusal = json({ error: "This voice conversation has ended." }, 409);
    speak();
    await settle();
    expect(pausedText()).toBe("This voice conversation has ended.");
    expectReleased();
  });
});

describe("voice and the other microphone owner", () => {
  it("cannot start while dictation holds the microphone", async () => {
    class Recorder extends EventTarget {
      static isTypeSupported = () => true;
      state = "inactive";
      mimeType = "audio/webm";
      start(): void {
        this.state = "recording";
      }
      stop(): void {
        this.state = "inactive";
      }
    }
    vi.stubGlobal("MediaRecorder", Recorder);
    await page();
    click(byId("dictation-button"));
    await settle();
    expect(byId("dictation-button").classList).toContain("is-recording");
    expect(voiceButton().disabled).toBe(true);
    expect(voiceButton().title).toBe("Stop dictation to start voice");
    click(voiceButton());
    await settle();
    expect(starts()).toEqual([]);

    // Anything that cancels dictation frees the microphone for voice.
    window.dispatchEvent(new Event("pagehide"));
    expect(byId("dictation-button").classList).not.toContain("is-recording");
    expect(voiceButton().disabled).toBe(false);
    expect(voiceButton().title).toBe("Start voice conversation");
  });
});

describe("leaving the session of a voice conversation", () => {
  it("asks before a session link, and stays put when declined", async () => {
    await converse();
    const other = query('a[href="/sessions/s2"]');
    const event = click(other);
    expect(event.defaultPrevented).toBe(true);
    const leave = byId("voice-switch") as HTMLDialogElement;
    expect(leave.open).toBe(true);
    expect(leave.textContent).toContain("Voice stays with this session");
    expect(htmx().ajax).not.toHaveBeenCalled();
    expect(track.stop).not.toHaveBeenCalled();

    click(query("#voice-switch button[value=cancel]"));
    await settle();
    expect(leave.open).toBe(false);
    expect(htmx().ajax).not.toHaveBeenCalled();
    expect(strip().hidden).toBe(false);
    expect(stream().signal?.aborted).toBe(false);
    speak();
    await settle();
    expect(inputs().map((input) => input.type)).toEqual(["audio"]);
  });

  it("ends the conversation first, then opens the chosen session without one", async () => {
    await converse();
    click(query('a[href="/sessions/s2"]'));
    click(query("#voice-switch button[value=confirm]"));
    await settle();
    expectReleased();
    expect(inputs().at(-1)).toEqual({ type: "end" });
    expect(htmx().ajax).toHaveBeenCalledExactlyOnceWith(
      "GET",
      "/sessions/s2",
      expect.objectContaining({
        target: "#session-region",
        push: "/sessions/s2",
      }),
    );
    showSession("s2");
    await settle();
    expect(strip().hidden).toBe(true);
    expect(pausedText()).toBeNull();
    expect(voiceButton().hidden).toBe(false);
    expect(starts()).toHaveLength(1);
    expect(FakeContext.instances).toHaveLength(1);
  });

  it("does not ask about a link to the session it is in", async () => {
    await converse();
    click(query('a[href="/sessions/s1"]'));
    expect((byId("voice-switch") as HTMLDialogElement).open).toBe(false);
    expect(strip().hidden).toBe(false);
  });

  function navigation(
    action: string,
    headers: Record<string, string> = {},
    method = "GET",
  ): CustomEvent {
    const event = new CustomEvent("htmx:before:request", {
      bubbles: true,
      cancelable: true,
      detail: {
        ctx: {
          target: byId("session-region"),
          sourceElement: byId("session-region"),
          request: {
            action,
            method,
            headers,
            signal: new AbortController().signal,
          },
        },
      },
    });
    byId("session-region").dispatchEvent(event);
    return event;
  }

  it("holds any other request that would replace the session until asked", async () => {
    await converse();
    expect(navigation("/new?cwd=%2Frepo").defaultPrevented).toBe(true);
    expect((byId("voice-switch") as HTMLDialogElement).open).toBe(true);
    click(query("#voice-switch button[value=confirm]"));
    await settle();
    expectReleased();
    expect(htmx().ajax).toHaveBeenCalledExactlyOnceWith(
      "GET",
      "/new?cwd=%2Frepo",
      expect.objectContaining({ target: "#session-region" }),
    );
    // With the conversation over, navigation is no longer held.
    expect(navigation("/sessions/s2").defaultPrevented).toBe(false);
  });

  it("lets the session re-render and act on itself", async () => {
    await converse();
    expect(navigation("/sessions/s1").defaultPrevented).toBe(false);
    expect(navigation("/sessions/s1/rewind", {}, "POST").defaultPrevented).toBe(
      false,
    );
    expect((byId("voice-switch") as HTMLDialogElement).open).toBe(false);
  });

  it("keeps the address with the view when Back is declined", async () => {
    history.replaceState(null, "", "/sessions/s1");
    await converse();
    // The browser has already moved to the earlier entry.
    history.pushState(null, "", "/sessions/s2");
    const event = navigation("/sessions/s2", {
      "HX-History-Restore-Request": "true",
    });
    expect(event.defaultPrevented).toBe(true);
    expect(location.pathname).toBe("/sessions/s1");
    click(query("#voice-switch button[value=cancel]"));
    expect(strip().hidden).toBe(false);
  });

  it("stays with its session through a re-render of the same composer", async () => {
    await converse();
    stream().send(
      { type: "speaking", id: "a" },
      { type: "caption", id: "a", delta: "Still here" },
    );
    await settle();
    showSession("s1");
    await settle();
    expect(track.stop).not.toHaveBeenCalled();
    expect(stream().signal?.aborted).toBe(false);
    expect(strip().hidden).toBe(false);
    expect(state()).toBe("Speaking");
    expect(query(".voice-caption-text").textContent).toBe("Still here");
    expect(voiceButton().hidden).toBe(true);
    expect((byId("dictation-button") as HTMLButtonElement).disabled).toBe(true);
    click(query(".voice-end"));
    expectReleased();
  });

  it("never follows the reader into another session", async () => {
    await converse();
    // A redirect or a notification can replace the region without a click.
    showSession("s2");
    await settle();
    expect(track.stop).toHaveBeenCalled();
    expect(context().close).toHaveBeenCalled();
    expect(stream().signal?.aborted).toBe(true);
    expect(inputs().at(-1)).toEqual({ type: "end" });
    expect(strip().hidden).toBe(true);
    expect(pausedText()).toBeNull();
    expect(voiceButton().hidden).toBe(false);
  });

  it("ends when its composer leaves the page altogether", async () => {
    await converse();
    htmxEvent(byId("composer"), "htmx:before:cleanup");
    byId("session-region").innerHTML = "<main>Read-only</main>";
    vi.advanceTimersByTime(0);
    expect(track.stop).toHaveBeenCalled();
    expect(stream().signal?.aborted).toBe(true);
  });
});
