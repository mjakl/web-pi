import type { AgentMessage } from "@earendil-works/pi-agent-core";

export type VoiceInput =
  | { type: "audio"; audio: string }
  | { type: "skip"; id: string }
  | { type: "mute"; muted: boolean }
  | { type: "end" };

export type VoiceEvent =
  | { type: "ready"; token: string }
  | { type: "hearing" | "transcribing" | "working" | "listening" | "ping" }
  | { type: "speaking" | "done"; id: string }
  | { type: "audio"; id: string; audio: string }
  | { type: "caption"; id: string; delta: string }
  | { type: "error"; message: string };

/** A tool-free transcriber and presenter, not a second conversation owner. */
export type VoiceProviderEvent =
  | { type: "ready" | "hearing" | "transcribing" | "error" }
  | { type: "transcript"; text: string }
  | { type: "done"; id: string }
  | Extract<VoiceEvent, { type: "audio" | "caption" }>;

export type VoiceLink = {
  audio(audio: string): void;
  clear(): void;
  speak(id: string, text: string): void;
  cancel(id: string): void;
  close(): void;
};

export type VoiceProvider = (
  emit: (event: VoiceProviderEvent) => void,
) => VoiceLink;

export class VoiceError extends Error {
  readonly status: 400 | 403 | 409 | 413 | 429 | 502 | 503;
  constructor(message: string, status: VoiceError["status"]) {
    super(message);
    this.name = "VoiceError";
    this.status = status;
  }
}

/** Canonical base64, whole PCM16 samples. Never forward arbitrary strings. */
export function pcmBytes(audio: string, limit: number): number {
  if (!audio || audio.length > Math.ceil(limit / 3) * 4 || audio.length % 4)
    return 0;
  const bytes =
    (audio.length / 4) * 3 -
    (audio.endsWith("==") ? 2 : audio.endsWith("=") ? 1 : 0);
  if (bytes % 2 || bytes > limit) return 0;
  try {
    return btoa(atob(audio)) === audio ? bytes : 0;
  } catch {
    return 0;
  }
}

export function parseVoiceInput(value: unknown): VoiceInput {
  if (value && typeof value === "object" && "type" in value) {
    switch (value.type) {
      case "end":
        return { type: "end" };
      case "mute":
        if ("muted" in value && typeof value.muted === "boolean")
          return { type: "mute", muted: value.muted };
        break;
      case "skip":
        if (
          "id" in value &&
          typeof value.id === "string" &&
          value.id.length &&
          value.id.length <= 128
        )
          return { type: "skip", id: value.id };
        break;
      case "audio":
        if ("audio" in value && typeof value.audio === "string")
          return { type: "audio", audio: value.audio };
    }
  }
  throw new VoiceError("Invalid voice input.", 400);
}

/** Only at message finalization, never from a history scan or a partial. */
export function finalReply(message: AgentMessage): string | undefined {
  if (
    message.role !== "assistant" ||
    message.stopReason !== "stop" ||
    message.content.some((part) => part.type === "toolCall")
  )
    return;
  const text = message.content
    .filter((part) => part.type === "text")
    .map((part) => part.text)
    .join("")
    .trim();
  return text || undefined;
}
