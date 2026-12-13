import { stripAnsi } from "./ansi.ts";
import { baseName } from "./file-types.ts";
import type { LiveSnapshot, LiveStatus } from "./ports.ts";
import { processBadge } from "./processes.ts";
import { projectKeyOf, type SessionSummary } from "./sessions.ts";
import { displaySkillPrompt } from "./skill-prompt.ts";
import { preview } from "./transcript.ts";

export const VOICE_PROMPT = "web-pi:voice-prompt";

// A speech preview, not a markdown renderer. Drop source blocks rather than
// spending the whole budget on the beginning of a diff or an HTML artifact.
function prose(text: string): string {
  const lines: string[] = [];
  let fence = "";
  for (const line of stripAnsi(text).split("\n")) {
    const trimmed = line.trim();
    if (fence) {
      if (trimmed.startsWith(fence)) fence = "";
      continue;
    }
    const opening = /^(?:`{3,}|~{3,})/.exec(trimmed);
    if (opening) {
      fence = opening[0];
      continue;
    }
    if (
      /^(?:diff --git |@@ |--- |\+\+\+ |index [a-f0-9]+\.\.|<!doctype|<html\b)/i.test(
        trimmed,
      )
    )
      break;
    if (/^(?: {4}|\t|[+-]\S)/.test(line)) continue;
    lines.push(line);
  }
  return lines
    .join(" ")
    .replaceAll(/<!--[\s\S]*?(?:-->|$)/g, " ")
    .replaceAll(
      /<(script|style|pre|code|svg)\b[^<>]*>[\s\S]*?(?:<\/\1>|$)/gi,
      " ",
    )
    .replaceAll(/<[^<>]+>/g, " ")
    .replaceAll(/`[^`]*`/g, " ")
    .replaceAll(/!?\[([^[\]]*)\]\([^)[]*\)/g, "$1")
    .replaceAll(/[*#]+/g, " ")
    .replaceAll(/\s+/g, " ")
    .trim();
}

function speech(text: string, limit: number): string {
  return preview(prose(text.slice(0, 32000)), limit);
}

// Filter before cutting: an arbitrary tail could start inside source. Keep
// the actual end of the prose, never a question mark at a clipping boundary.
function answer(text: string, limit: number): string {
  const line = prose(text);
  if (line.length <= limit) return line;
  const lead = Math.floor(limit / 3);
  const tail = preview(line, -(limit - lead));
  // preview adds an ellipsis at each cut; keep just one between the parts.
  return `${preview(line, lead)} ${tail.slice(1)}`;
}

export function voiceIdentity(summary: SessionSummary, first: string) {
  const task = speech(first, 160);
  return {
    id: summary.id,
    label:
      speech(summary.name ?? "", 68) ||
      preview(task, 68) ||
      `Session ${summary.id.slice(0, 8)}`,
    project: baseName(projectKeyOf(summary)),
    folder: baseName(summary.cwd),
    cwd: summary.cwd,
    branch: summary.branch,
    initial_task: task || undefined,
  };
}

// Keep references until we know the page: don't render every message, serialize
// tools, or inspect a streaming partial to answer an overview request.
type History = Pick<LiveSnapshot, "branch" | "entries">;
function conversation({ branch, entries }: History) {
  // Provenance belongs to the exact user entry, even on a branch that
  // shares that entry but not its subsequent metadata.
  const own = new Set<string>();
  for (const entry of entries) {
    if (
      entry.type === "custom" &&
      entry.customType === VOICE_PROMPT &&
      entry.parentId &&
      entry.data === entry.parentId
    )
      own.add(entry.parentId);
  }
  const messages = [];
  let failure: string | undefined;
  for (const entry of branch) {
    if (entry.type !== "message") continue;
    const { message } = entry;
    if (message.role !== "user" && message.role !== "assistant") continue;
    if (message.role === "assistant") {
      if (message.stopReason === "pending") continue;
      if (message.stopReason === "error" || message.stopReason === "aborted") {
        failure = message.errorMessage ?? message.stopReason;
        continue;
      }
    }
    failure = undefined;
    if (
      typeof message.content === "string"
        ? !message.content.trim()
        : !message.content.some(
            (part) => part.type === "text" && part.text.trim(),
          )
    )
      continue;
    messages.push({
      id: entry.id,
      at: entry.timestamp,
      message,
      own: message.role === "user" && own.has(entry.id),
    });
  }
  const first = messages.find((item) => item.message.role === "user");
  return { messages, failure, first };
}

type Message = ReturnType<typeof conversation>["messages"][number];
function rawText({ message }: Message) {
  const raw =
    typeof message.content === "string"
      ? message.content
      : message.content
          .filter((part) => part.type === "text")
          .map((part) => part.text)
          .join("\n");
  return message.role === "user" ? displaySkillPrompt(raw).text : raw;
}
function spoken(item: Message, limit: number) {
  const raw = rawText(item);
  const text =
    item.message.role === "assistant" ? answer(raw, limit) : speech(raw, limit);
  return {
    id: item.id,
    at: item.at,
    role: item.message.role,
    text: text || "[non-prose omitted]",
  };
}

export function voiceOverviewRow(
  summary: SessionSummary,
  snapshot: LiveSnapshot,
) {
  const { status } = snapshot;
  const { messages, failure, first } = conversation(snapshot);
  const last = messages.at(-1);
  const update = last && spoken(last, 220);
  return {
    ...voiceIdentity(summary, first ? rawText(first) : ""),
    status: activity(status),
    attention: status.dialog
      ? "dialog"
      : status.custom
        ? "custom_ui"
        : !failure &&
            !status.running &&
            update?.role === "assistant" &&
            update.text.endsWith("?")
          ? "possible_question"
          : undefined,
    queued: status.queue.length,
    error: currentErrors(failure, status)[0],
    last_update: update,
    entryIds: messages.filter((item) => !item.own).map((item) => item.id),
  };
}

function currentErrors(
  failure: string | undefined,
  status: LiveStatus | undefined,
) {
  const errors = [
    failure,
    status?.compactionError,
    status?.retry?.message,
    ...(status?.notices
      .filter((n) => n.level === "error")
      .map((n) => n.message) ?? []),
  ];
  return errors
    .filter((error): error is string => !!error)
    .slice(0, 4)
    .map((error) => speech(error, 180));
}

function activity(status: LiveStatus | undefined) {
  if (!status) return "stopped";
  if (status.compacting) return "compacting";
  if (status.bashRunning) return "shell";
  if (status.retry) return "retrying";
  return status.running ? "running" : "idle";
}

export type VoicePage = {
  count: number;
  before?: string;
  unreadOnly: boolean;
  seen: ReadonlySet<string>;
};

export function voiceDetail(
  summary: SessionSummary,
  history: History,
  status: LiveStatus | undefined,
  options: VoicePage,
) {
  const { messages, failure, first } = conversation(history);
  const end =
    options.before === undefined
      ? messages.length
      : messages.findIndex((item) => item.id === options.before);
  if (end < 0) throw new RangeError("Cursor not on the active branch");
  const unread = (item: Message) => !item.own && !options.seen.has(item.id);
  const earlier = messages.slice(0, end);
  const matches = options.unreadOnly ? earlier.filter(unread) : earlier;
  const page = matches.slice(-options.count);
  const dialog = status?.dialog;
  return {
    ...voiceIdentity(summary, first ? rawText(first) : ""),
    cwd_available: summary.cwdAvailable !== false,
    status: activity(status),
    blocking_dialog: dialog
      ? {
          method: dialog.method,
          title: speech(dialog.title, 160),
          message: speech(dialog.message ?? "", 300),
          options: dialog.options
            ?.slice(0, 8)
            .map((option) => speech(option, 80)),
        }
      : null,
    custom_ui: !!status?.custom,
    queued: status?.queue.length,
    queue: status?.queue.slice(0, 5).map((q) => ({
      mode: q.behavior === "followUp" ? "follow_up" : "steer",
      text: speech(displaySkillPrompt(q.text).text, 120),
    })),
    background: status
      ? speech(processBadge(status) ?? "", 100) || undefined
      : undefined,
    active_tools: status?.tools
      .slice(0, 5)
      .map((tool) => speech(tool.name, 50)),
    errors: currentErrors(failure, status),
    unread: messages.filter(unread).length,
    messages: page.map((item) => ({
      ...spoken(item, 1000),
      unread: unread(item),
    })),
    next_before: matches.length > page.length ? page[0]?.id : undefined,
  };
}

/** Voice is one reader, independent of Pi and browser completion versions. */
export type VoiceReads = {
  seen(session: string): ReadonlySet<string>;
  mark(session: string, ids: string[]): void;
};
