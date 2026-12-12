// The voice conversation's wire: one NDJSON stream of server events per call,
// and ordered JSON posts of microphone audio and controls back. The server
// owns transcripts and sends them into the session; nothing here does.

const VOICE_HEADER = { "X-Web-Pi-Voice": "1" };

/** One post carries at most 500 ms of 24 kHz audio. */
const MAX_BATCH_SAMPLES = 12_000;

/** Three seconds unsent: the connection cannot carry a live conversation. */
const MAX_BACKLOG_SAMPLES = 72_000;

export type VoiceEvent =
  | { type: "ready"; token: string }
  | { type: "hearing" | "transcribing" | "working" | "listening" | "ping" }
  | { type: "speaking" | "done"; id: string }
  | { type: "audio"; id: string; audio: string }
  | { type: "caption"; id: string; delta: string }
  | { type: "error"; message: string };

type VoiceControl =
  | { type: "skip"; id: string }
  | { type: "mute"; muted: boolean };

export type VoiceInputs = {
  /** Queues one microphone frame behind everything already waiting. */
  audio(frame: Int16Array): void;
  control(input: VoiceControl): void;
  /** Muting discards audio that has not left yet. */
  dropAudio(): void;
};

/** A line of the stream as an event; null for anything else. */
export function parseVoiceEvent(line: string): VoiceEvent | null {
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    return null;
  }
  if (typeof value !== "object" || value === null) return null;
  const event = value as Record<string, unknown>;
  const text = (name: string): boolean => typeof event[name] === "string";
  switch (event["type"]) {
    case "hearing":
    case "transcribing":
    case "working":
    case "listening":
    case "ping":
      return value as VoiceEvent;
    case "ready":
      return text("token") ? (value as VoiceEvent) : null;
    case "speaking":
    case "done":
      return text("id") ? (value as VoiceEvent) : null;
    case "audio":
      return text("id") && text("audio") ? (value as VoiceEvent) : null;
    case "caption":
      return text("id") && text("delta") ? (value as VoiceEvent) : null;
    case "error":
      return text("message") ? (value as VoiceEvent) : null;
    default:
      return null;
  }
}

/** The server's `{ error }` for a refused request, or the fallback. */
export async function voiceError(
  response: Response,
  fallback: string,
): Promise<string> {
  try {
    const body = (await response.json()) as { error?: unknown };
    if (typeof body.error === "string" && body.error) return body.error;
  } catch {
    // Not the JSON a refusal carries.
  }
  return fallback;
}

export function startVoiceCall(
  sessionId: string,
  signal: AbortSignal,
): Promise<Response> {
  return fetch(`/sessions/${sessionId}/voice`, {
    method: "POST",
    headers: VOICE_HEADER,
    cache: "no-store",
    signal,
  });
}

/** The events of an open call, in order. Unknown lines are skipped. */
export async function* voiceEvents(
  body: ReadableStream<Uint8Array>,
): AsyncGenerator<VoiceEvent> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let pending = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return;
    pending += decoder.decode(value, { stream: true });
    const lines = pending.split("\n");
    pending = lines.pop() ?? "";
    for (const line of lines) {
      const event = line.trim() ? parseVoiceEvent(line) : null;
      if (event) yield event;
    }
  }
}

function post(
  sessionId: string,
  token: string,
  input: object,
  init: RequestInit,
): Promise<Response> {
  return fetch(`/sessions/${sessionId}/voice/input`, {
    method: "POST",
    headers: {
      ...VOICE_HEADER,
      "X-Web-Pi-Voice-Token": token,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(input),
    cache: "no-store",
    ...init,
  });
}

/** Base64 of little-endian PCM16, as every browser web-pi supports stores it. */
export function encodePcm(frames: Int16Array[]): string {
  let binary = "";
  for (const frame of frames) {
    const bytes = new Uint8Array(
      frame.buffer,
      frame.byteOffset,
      frame.byteLength,
    );
    // Chunked: an argument list has an engine-specific length limit.
    for (let start = 0; start < bytes.length; start += 0x8000)
      binary += String.fromCharCode(...bytes.subarray(start, start + 0x8000));
  }
  return btoa(binary);
}

export function decodePcm(audio: string): Int16Array {
  let binary: string;
  try {
    binary = atob(audio);
  } catch {
    return new Int16Array(0);
  }
  const pcm = new Int16Array(binary.length >> 1);
  for (let index = 0; index < pcm.length; index += 1) {
    const value =
      binary.charCodeAt(index * 2) | (binary.charCodeAt(index * 2 + 1) << 8);
    pcm[index] = value > 0x7fff ? value - 0x10000 : value;
  }
  return pcm;
}

/**
 * Sends inputs one at a time, in order. Audio that waited behind a slow post
 * leaves as one larger batch; `failed` reports a refusal, a dropped
 * connection, or a backlog no longer worth sending.
 */
export function openVoiceInputs(
  sessionId: string,
  token: string,
  signal: AbortSignal,
  failed: (message?: string) => void,
): VoiceInputs {
  let queue: (Int16Array | VoiceControl)[] = [];
  let backlog = 0;
  let pumping = false;

  async function pump(): Promise<void> {
    if (pumping) return;
    pumping = true;
    try {
      while (queue.length > 0 && !signal.aborted) {
        const head = queue.shift();
        let input: object | undefined = head;
        if (head instanceof Int16Array) {
          const frames = [head];
          let samples = head.length;
          for (;;) {
            const next = queue[0];
            if (
              !(next instanceof Int16Array) ||
              samples + next.length > MAX_BATCH_SAMPLES
            )
              break;
            queue.shift();
            frames.push(next);
            samples += next.length;
          }
          backlog -= samples;
          input = { type: "audio", audio: encodePcm(frames) };
        }
        if (!input) continue;
        const response = await post(sessionId, token, input, { signal });
        if (!response.ok) {
          const message = await voiceError(response, "");
          if (!signal.aborted) failed(message || undefined);
          return;
        }
      }
    } catch {
      if (!signal.aborted) failed();
    } finally {
      pumping = false;
    }
  }

  return {
    audio(frame) {
      if (signal.aborted) return;
      if (backlog + frame.length > MAX_BACKLOG_SAMPLES) {
        failed("Connection too slow for voice · Mic off");
        return;
      }
      queue.push(frame);
      backlog += frame.length;
      void pump();
    },
    control(input) {
      if (signal.aborted) return;
      queue.push(input);
      void pump();
    },
    dropAudio() {
      queue = queue.filter((item) => !(item instanceof Int16Array));
      backlog = 0;
    },
  };
}

/** Best effort, and able to outlive the page: aborting the stream ends too. */
export function endVoiceCall(sessionId: string, token: string): void {
  void post(sessionId, token, { type: "end" }, { keepalive: true }).catch(
    () => {},
  );
}
