import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import {
  processCall,
  processResult,
  processUpdate,
  type ProcessToolView,
  type ProcessUpdateView,
} from "./processes.ts";
import { pageItems, type HistoryWindow } from "./turns.ts";
import { isSafeHttpUrl } from "./linkify.ts";
import type { SkillSelection } from "./ports.ts";
import {
  displaySkillPrompt,
  recoverSkillPrompt,
  skillCommand,
} from "./skill-prompt.ts";

// The conversation as the UI shows it: one item per visible entry on the
// active branch, each carrying the blocks it renders. Tool results are folded
// into the assistant message that requested them, so a turn renders as one
// block. Everything here is a pure projection of session entries.

/** Previews, and the point where thinking is fetched on demand. */
const TOOL_PREVIEW_CHARS = 120;
const NOTE_PREVIEW_CHARS = 140;
/**
 * Thinking text kept in the page, newest first. Beyond it a block renders as a
 * placeholder the browser fetches when the reader opens it, so a session with
 * megabytes of reasoning still sends a small page.
 */
const THINKING_INLINE_BUDGET = 20_000;

export type ContentPart = {
  type: string;
  text?: string;
  thinking?: string;
  data?: string;
  mimeType?: string;
};

export type SubagentCall = {
  agent: string;
  prompt: string;
  model?: string;
  thinking?: string;
  cwd?: string;
  initialContext?: string;
  session?: string;
};

export type SubagentStatus = "completed" | "failed" | "cancelled" | "unknown";

/** Only header metadata crosses the live snapshot boundary. */
export type SubagentLiveRun = {
  callIndex?: number;
  agent: string;
  status: "running" | SubagentStatus;
  model?: string;
  thinking?: string;
  cwd?: string;
};

export type SubagentRun = {
  status: SubagentStatus;
  output: string;
  error?: string;
  model?: string;
  thinking?: string;
  cwd?: string;
  captureTruncated: boolean;
  handledWithoutAgent: boolean;
};

/** A recognised `subagent` tool call: its calls and, once done, their runs. */
export type SubagentView = {
  calls: SubagentCall[];
  /** Null when the result exists but does not match the calls it answers. */
  runs: SubagentRun[] | null;
  failed: boolean;
};

export type ToolResultView = {
  /** The entry the result lives in; its images are addressed through it. */
  entryId: string;
  text: string;
  isError: boolean;
  /** Indices of image parts in the result, for the entry image route. */
  images: number[];
  /** A unified patch the tool reported, rendered as a diff instead of text. */
  patch?: string;
  seconds?: number;
};

export type ExaSourceView = {
  url: string;
  domain?: string;
  title?: string;
  publishedDate?: string;
  status: "ok" | "focus_miss" | "empty" | "error";
  snippet?: string;
};

export type ExaErrorView = {
  index?: number;
  code: string;
  status?: number;
  requestId?: string;
};

export type ExaView = {
  tool: "search" | "fetch";
  queries?: string[];
  urls?: string[];
  sources: ExaSourceView[];
  overflowPath?: string;
  truncated?: boolean;
  errors?: ExaErrorView[];
};

export type ToolCallView = {
  id: string;
  name: string;
  arguments: unknown;
  /** One line for the collapsed header. */
  preview: string;
  /** Set while the arguments are still streaming in. */
  partialArguments?: string;
  result?: ToolResultView;
  subagent?: SubagentView;
  process?: ProcessToolView;
  exa?: ExaView;
};

export type AssistantBlock =
  | { kind: "text"; text: string }
  | {
      kind: "thinking";
      /** Position among the thinking blocks of this entry. */
      index: number;
      text: string;
      /** True when the text was left out of the page and is fetched on open. */
      deferred: boolean;
      seconds?: number;
    }
  | { kind: "image"; index: number }
  | { kind: "tool"; call: ToolCallView };

export type UserItem = {
  kind: "user";
  entryId: string;
  text: string;
  images: number[];
  timestamp: string;
  /** `/skill:name args` when the text is Pi's skill expansion envelope. */
  command?: string;
  /** Authored text for history recall, excluding extension-added display content. */
  draftText?: string;
  /** Dropdown provenance only, never a reconstruction from skill instructions. */
  skills?: SkillSelection[];
};

export type AssistantItem = {
  kind: "assistant";
  entryId: string;
  model: string;
  provider: string;
  blocks: AssistantBlock[];
  stopReason: string;
  errorMessage?: string;
  timestamp: string;
  /**
   * The reasoning/tool half of a final message that was split around its
   * answer. pi-web renders this half without the turn's usage line, timestamp
   * or scroll anchor: all three belong to the answer under the disclosure.
   */
  processHalf?: true;
  usage?: {
    input: number;
    output: number;
    cacheRead: number;
    cacheWrite: number;
    total: number;
  };
};

export type CompactionItem = {
  kind: "compaction";
  entryId: string;
  summary: string;
  readFiles: string[];
  modifiedFiles: string[];
  tokensBefore: number;
  /** What Pi's context build estimates the compaction left behind. */
  tokensAfter?: number;
  timestamp: string;
};

export type BranchSummaryItem = {
  kind: "branch_summary";
  entryId: string;
  summary: string;
  timestamp: string;
};

export type NoteItem = {
  kind: "note";
  entryId: string;
  customType: string;
  text: string;
  preview: string;
  images: number[];
  details?: string;
  processUpdate?: ProcessUpdateView;
  timestamp: string;
};

export type BashItem = {
  kind: "bash";
  entryId: string;
  command: string;
  output: string;
  exitCode: number | null;
  cancelled: boolean;
  truncated: boolean;
  /** Capture file holding the full output of a truncated run. */
  outputPath?: string;
  /** A `!!` run: its output never reached the model. */
  excluded: boolean;
  /** Still running: no result pane yet. */
  pending: boolean;
  timestamp: string;
};

export type TranscriptItem =
  | UserItem
  | AssistantItem
  | CompactionItem
  | BranchSummaryItem
  | NoteItem
  | BashItem;

export type Transcript = {
  items: TranscriptItem[];
  /** Last raw content entry, including a result folded into an earlier tool card. */
  contentLeaf: string | null;
  /** Tokens the last completed model call reported for its whole context. */
  lastContextTokens: number | null;
  lastModel: { provider: string; id: string } | null;
  /**
   * Reasoning level the branch last switched to, for the composer's selector
   * before a runtime exists. pi-web reads the same entry (session-reader.ts
   * `getSessionSettings`); null means Pi decides, which the picker calls
   * "auto".
   */
  lastThinking: string | null;
};

/**
 * A message's content as parts. Old pi-web sessions stored images in
 * Anthropic's shape, `{ source: { data, media_type } }`; they read as Pi's
 * flat image part from here on, so every reader finds the bytes one way.
 */
export function contentParts(content: unknown): ContentPart[] {
  if (typeof content === "string") return [{ type: "text", text: content }];
  return Array.isArray(content) ? (content as unknown[]).map(flatImage) : [];
}

function flatImage(part: unknown): ContentPart {
  const source =
    isRecord(part) && part["type"] === "image" && part["data"] === undefined
      ? part["source"]
      : undefined;
  if (!isRecord(source)) return part as ContentPart;
  return {
    type: "image",
    ...optional("data", stringOf(source["data"])),
    ...optional("mimeType", stringOf(source["media_type"])),
  };
}

function contentText(content: unknown): string {
  return contentParts(content)
    .filter((part) => part.type === "text")
    .map((part) => part.text ?? "")
    .join("");
}

function imageIndices(content: unknown): number[] {
  const indices: number[] = [];
  let seen = 0;
  for (const part of contentParts(content)) {
    if (part.type !== "image") continue;
    indices.push(seen);
    seen += 1;
  }
  return indices;
}

/**
 * `text` on one line and at most `limit` characters long, with "…" where it
 * was cut. A negative limit keeps the end instead, as `slice` counts. A cut
 * never falls inside a surrogate pair, so no emoji turns into U+FFFD.
 */
export function preview(text: string, limit: number): string {
  const line = text.replaceAll(/\s+/g, " ").trim();
  const size = Math.abs(limit);
  if (line.length <= size) return line;
  if (limit < 0) {
    const start = line.length - size + 1;
    return `…${line.slice(lowSurrogateAt(line, start) ? start + 1 : start)}`;
  }
  const end = size - 1;
  return `${line.slice(0, lowSurrogateAt(line, end) ? end - 1 : end)}…`;
}

function lowSurrogateAt(text: string, index: number): boolean {
  const code = text.charCodeAt(index);
  return code >= 0xdc00 && code <= 0xdfff;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stringOf(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function optional<K extends string, V>(
  key: K,
  value: V | undefined,
): Record<K, V> | Record<string, never> {
  return value === undefined ? {} : ({ [key]: value } as Record<K, V>);
}

/** The one line a collapsed tool call shows: its most telling argument. */
export function toolPreview(argumentsValue: unknown): string {
  if (!isRecord(argumentsValue)) {
    const text =
      typeof argumentsValue === "string"
        ? argumentsValue
        : (JSON.stringify(argumentsValue) ?? "");
    return preview(text, TOOL_PREVIEW_CHARS);
  }
  const named = ["command", "path", "file_path", "pattern", "query"].find(
    (key) => argumentsValue[key] !== undefined,
  );
  const key = named ?? Object.keys(argumentsValue)[0];
  if (key === undefined) return "";
  const value = argumentsValue[key];
  const text = typeof value === "string" ? value : JSON.stringify(value);
  return preview(text ?? "", TOOL_PREVIEW_CHARS);
}

const TOOL_PROGRESS_CHARS = 500;

/**
 * The line a running tool shows in the activity label: the last thing its
 * partial result printed, collapsed to one line.
 */
export function toolProgress(partialResult: unknown): string | undefined {
  if (!isRecord(partialResult)) return undefined;
  // Updates often contain the entire log so far. The separator between
  // text parts is itself a newline, so no earlier part can extend this line.
  const parts = contentParts(partialResult["content"]);
  for (let i = parts.length - 1; i >= 0; i--) {
    const part = parts[i];
    if (part?.type !== "text") continue;
    // Extensions can supply non-string values; preserve the old join coercion.
    const text =
      typeof part.text === "string"
        ? part.text.trimEnd()
        : [part.text].join("").trimEnd();
    if (text)
      return preview(
        text.slice(text.lastIndexOf("\n") + 1),
        -TOOL_PROGRESS_CHARS,
      );
  }
  return undefined;
}

/** Trailing `<read-files>` / `<modified-files>` sections of a compaction. */
const TRAILING_FILE_SECTIONS =
  /(?:\r?\n){2,}((?:[ \t]*<(?:read-files|modified-files)>[ \t]*\r?\n[\s\S]*?\r?\n[ \t]*<\/(?:read-files|modified-files)>[ \t]*(?:\r?\n)?)+)\s*$/;
const FILE_SECTION = /<(read-files|modified-files)>\s*([\s\S]*?)\s*<\/\1>/g;

export function parseCompactionSummary(summary: string): {
  body: string;
  readFiles: string[];
  modifiedFiles: string[];
} {
  const readFiles: string[] = [];
  const modifiedFiles: string[] = [];
  const match = TRAILING_FILE_SECTIONS.exec(summary);
  const body = match === null ? summary : summary.slice(0, match.index);
  for (const section of (match?.[1] ?? "").matchAll(FILE_SECTION)) {
    const files = (section[2] ?? "")
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
    if (section[1] === "read-files") readFiles.push(...files);
    else modifiedFiles.push(...files);
  }
  return { body: body.trim(), readFiles, modifiedFiles };
}

/** Recognise the `subagent` calls API; anything else stays a plain tool call. */
export function subagentCalls(
  name: string,
  argumentsValue: unknown,
): SubagentCall[] | null {
  if (name !== "subagent" || !isRecord(argumentsValue)) return null;
  const calls = argumentsValue["calls"];
  if (!Array.isArray(calls) || calls.length === 0) return null;
  const parsed: SubagentCall[] = [];
  for (const call of calls) {
    if (
      !isRecord(call) ||
      typeof call["agent"] !== "string" ||
      call["agent"].trim() === "" ||
      typeof call["prompt"] !== "string"
    ) {
      return null;
    }
    parsed.push({
      agent: call["agent"],
      prompt: call["prompt"],
      ...optional("model", stringOf(call["model"])),
      ...optional("thinking", stringOf(call["thinking"])),
      ...optional("cwd", stringOf(call["cwd"])),
      ...optional("initialContext", stringOf(call["initialContext"])),
      ...optional("session", stringOf(call["session"])),
    });
  }
  return parsed;
}

function finalAssistantText(messages: readonly unknown[]): string {
  for (const message of [...messages].reverse()) {
    if (!isRecord(message) || message["role"] !== "assistant") continue;
    const output = contentParts(message["content"])
      .filter((part) => part.type === "text" && (part.text ?? "") !== "")
      .map((part) => part.text ?? "")
      .join("\n\n");
    if (output) return output;
  }
  return "";
}

function subagentMetadata(item: Record<string, unknown>) {
  const session = item["session"];
  return {
    ...optional("model", stringOf(item["model"])),
    ...optional("thinking", stringOf(item["thinking"])),
    ...optional(
      "cwd",
      isRecord(session) ? stringOf(session["cwd"]) : undefined,
    ),
  };
}

function subagentStatus(
  item: Record<string, unknown>,
  exitCode: number,
): SubagentLiveRun["status"] {
  if (item["stopReason"] === "aborted") return "cancelled";
  if (item["processError"] === true || exitCode > 0) return "failed";
  if (exitCode === 0) return "completed";
  return exitCode === -1 ? "running" : "unknown";
}

export function toolSubagentLive(
  partialResult: unknown,
): SubagentLiveRun[] | undefined {
  if (!isRecord(partialResult)) return undefined;
  const details = partialResult["details"];
  if (!isRecord(details) || details["kind"] !== "pi-subagent") return undefined;
  const results = details["results"];
  if (!Array.isArray(results)) return undefined;
  const runs: SubagentLiveRun[] = [];
  for (const [position, item] of results.entries()) {
    if (!isRecord(item) || typeof item["agent"] !== "string") continue;
    const exitCode = item["exitCode"];
    if (typeof exitCode !== "number" || !Number.isFinite(exitCode)) continue;
    // Preserve the original position if malformed siblings were skipped.
    const index =
      item["callIndex"] === undefined ? position : item["callIndex"];
    if (typeof index !== "number" || !Number.isInteger(index) || index < 0)
      continue;
    runs.push({
      callIndex: index,
      agent: item["agent"],
      status: subagentStatus(item, exitCode),
      ...subagentMetadata(item),
    });
  }
  return runs.length ? runs : undefined;
}

export function pairSubagentLive(
  calls: readonly SubagentCall[],
  liveRuns: readonly SubagentLiveRun[],
): (SubagentLiveRun | undefined)[] {
  const paired = new Array<SubagentLiveRun | undefined>(calls.length);
  for (const [position, run] of liveRuns.entries()) {
    const index = run.callIndex ?? position;
    if (run.agent === calls[index]?.agent && paired[index] === undefined)
      paired[index] = run;
  }
  return paired;
}

/**
 * Pair a subagent result with its calls. Only a verified `pi-subagent` result
 * of matching shape is paired; anything else falls back to raw output, so a
 * run is never shown under the wrong agent.
 */
export function subagentRuns(
  calls: readonly SubagentCall[],
  details: unknown,
  deferOutput = false,
): SubagentRun[] | null {
  if (!isRecord(details) || details["kind"] !== "pi-subagent") return null;
  const results = details["results"];
  if (!Array.isArray(results) || results.length !== calls.length) return null;
  const runs = new Array<SubagentRun | undefined>(calls.length);
  for (const [position, item] of results.entries()) {
    if (!isRecord(item)) return null;
    const index = item["callIndex"] ?? position;
    const exitCode = item["exitCode"];
    if (
      typeof index !== "number" ||
      !Number.isInteger(index) ||
      index < 0 ||
      index >= calls.length ||
      runs[index] !== undefined ||
      item["agent"] !== calls[index]?.agent ||
      !Array.isArray(item["messages"]) ||
      typeof exitCode !== "number" ||
      !Number.isFinite(exitCode)
    ) {
      return null;
    }
    const reported = subagentStatus(item, exitCode);
    const status = reported === "running" ? "unknown" : reported;
    const failure =
      (stringOf(item["errorMessage"]) ?? "") || stringOf(item["stderr"]);
    runs[index] = {
      status,
      output: deferOutput ? "" : finalAssistantText(item["messages"]),
      ...(!deferOutput && (status === "failed" || status === "cancelled")
        ? optional("error", failure)
        : {}),
      ...subagentMetadata(item),
      captureTruncated: item["captureTruncated"] === true,
      handledWithoutAgent: item["handledWithoutAgent"] === true,
    };
  }
  return runs.every((run) => run !== undefined) ? runs : null;
}

function numberOf(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value)
    ? value
    : undefined;
}

function exaCall(name: string, args: unknown): ExaView | undefined {
  if ((name !== "pi_exa_search" && name !== "pi_exa_fetch") || !isRecord(args))
    return;
  const search = name === "pi_exa_search";
  const values = args[search ? "queries" : "urls"] ?? [
    args[search ? "query" : "url"],
  ];
  if (
    !Array.isArray(values) ||
    !values.length ||
    !values.every((value) => typeof value === "string" && value.trim())
  )
    return;
  return search
    ? { tool: "search", queries: values, sources: [] }
    : { tool: "fetch", urls: values, sources: [] };
}

/** Decode `pi-exa` version-1 structured `details`; returns `undefined` for older sessions. */
function attachExaDetails(
  base: ExaView,
  details: unknown,
  deferOutput: boolean,
): ExaView | undefined {
  if (
    !isRecord(details) ||
    details["version"] !== 1 ||
    details["kind"] !== base.tool ||
    !Array.isArray(details["sources"])
  ) {
    return undefined;
  }
  const sources: ExaSourceView[] = [];
  for (const raw of details["sources"]) {
    if (!isRecord(raw)) continue;
    const url = stringOf(raw["url"]);
    if (!url || !isSafeHttpUrl(url)) continue;
    const status = raw["status"];
    if (
      status !== "ok" &&
      status !== "focus_miss" &&
      status !== "empty" &&
      status !== "error"
    )
      continue;
    sources.push({
      url,
      domain: new URL(url).hostname.replace(/^www\./, ""),
      ...optional("title", stringOf(raw["title"])),
      ...optional("publishedDate", stringOf(raw["publishedDate"])),
      status,
      ...optional(
        "snippet",
        deferOutput ? undefined : stringOf(raw["snippet"]),
      ),
    });
  }
  const rawErrors = Array.isArray(details["errors"]) ? details["errors"] : [];
  const errors: ExaErrorView[] = [];
  for (const raw of rawErrors) {
    if (!isRecord(raw)) continue;
    const code = stringOf(raw["code"]);
    if (!code) continue;
    errors.push({
      code,
      ...optional("index", numberOf(raw["index"])),
      ...optional("status", numberOf(raw["status"])),
      ...optional("requestId", stringOf(raw["requestId"])),
    });
  }
  if (!sources.length && details["sources"].length && !errors.length) return;
  return {
    ...base,
    sources,
    ...optional("overflowPath", stringOf(details["overflowPath"])),
    ...(details["truncated"] === true ? { truncated: true } : {}),
    ...(errors.length > 0 ? { errors } : {}),
  };
}

/** Context tokens as Pi's compaction code counts them for one model call. */
function contextTokensOf(message: AgentMessage): number | undefined {
  if (message.role !== "assistant") return undefined;
  if (message.stopReason === "aborted" || message.stopReason === "error") {
    return undefined;
  }
  // Typed as always present, but Pi checks for it too: one entry written
  // without it must not take the whole transcript down.
  const { usage } = message;
  if (!usage) return undefined;
  const total =
    usage.totalTokens ||
    usage.input + usage.output + usage.cacheRead + usage.cacheWrite;
  return total > 0 ? total : undefined;
}

/** Live-turn rendering reuses this for the partial assistant message. */
export function assistantItem(
  entryId: string,
  message: Extract<AgentMessage, { role: "assistant" }>,
  options: {
    timestamp?: string;
    previousMs?: number;
    /** Arguments still streaming in, by index in the message's content. */
    partialArguments?: Record<string, string>;
  } = {},
): AssistantItem {
  const blocks: AssistantBlock[] = [];
  let thinkingCount = 0;
  let imageCount = 0;
  let index = -1;
  for (const part of contentParts(message.content)) {
    index += 1;
    switch (part.type) {
      case "text":
        blocks.push({ kind: "text", text: part.text ?? "" });
        break;
      case "thinking": {
        const seconds =
          options.previousMs === undefined
            ? 0
            : Math.round((message.timestamp - options.previousMs) / 1000);
        blocks.push({
          kind: "thinking",
          index: thinkingCount,
          text: part.thinking ?? "",
          deferred: false,
          ...(seconds > 0 ? { seconds } : {}),
        });
        thinkingCount += 1;
        break;
      }
      case "image":
        blocks.push({ kind: "image", index: imageCount });
        imageCount += 1;
        break;
      case "toolCall": {
        const call = part as unknown as {
          id: string;
          name: string;
          arguments: unknown;
        };
        const calls = subagentCalls(call.name, call.arguments);
        const streaming = options.partialArguments?.[String(index)];
        blocks.push({
          kind: "tool",
          call: {
            id: call.id,
            name: call.name,
            arguments: call.arguments,
            preview: toolPreview(call.arguments),
            ...(streaming === undefined ? {} : { partialArguments: streaming }),
            ...(calls
              ? { subagent: { calls, runs: null, failed: false } }
              : {}),
            ...optional("process", processCall(call.name, call.arguments)),
            ...optional("exa", exaCall(call.name, call.arguments)),
          },
        });
        break;
      }
      default:
        break;
    }
  }
  const total = contextTokensOf(message);
  return {
    kind: "assistant",
    entryId,
    model: message.model,
    provider: message.provider,
    blocks,
    stopReason: message.stopReason,
    ...(message.errorMessage ? { errorMessage: message.errorMessage } : {}),
    timestamp: options.timestamp ?? new Date(message.timestamp).toISOString(),
    ...(total === undefined
      ? {}
      : {
          usage: {
            input: message.usage.input,
            output: message.usage.output,
            cacheRead: message.usage.cacheRead,
            cacheWrite: message.usage.cacheWrite,
            total,
          },
        }),
  };
}

/** The unified patch a read/write/edit result reported, if any. */
function resultPatch(details: unknown): string | undefined {
  if (!isRecord(details)) return undefined;
  const patch = details["patch"] ?? details["diff"];
  return typeof patch === "string" && patch.trim() !== "" ? patch : undefined;
}

function attachResult(
  call: ToolCallView,
  entryId: string,
  message: Extract<AgentMessage, { role: "toolResult" }>,
  requestedMs: number | undefined,
  deferOutput: boolean,
): void {
  const seconds =
    requestedMs === undefined
      ? 0
      : Math.round((message.timestamp - requestedMs) / 1000);
  // Completed cards only render their headers. Keep the result identity and
  // timing, not the potentially multi-megabyte body, in those RPC responses.
  const patch =
    message.isError || deferOutput ? undefined : resultPatch(message.details);
  call.result = {
    entryId,
    text: deferOutput ? "" : contentText(message.content),
    isError: message.isError,
    images: deferOutput ? [] : imageIndices(message.content),
    ...optional("patch", patch),
    ...(seconds > 0 ? { seconds } : {}),
  };
  if (call.subagent) {
    call.subagent = {
      calls: call.subagent.calls,
      runs: subagentRuns(call.subagent.calls, message.details, deferOutput),
      failed:
        message.isError ||
        (isRecord(message.details) &&
          message.details["kind"] === "pi-subagent" &&
          message.details["failed"] === true),
    };
  }
  const details = message.toolName === call.name ? message.details : undefined;
  if (call.process)
    call.process = message.isError
      ? undefined
      : processResult(call.process, details);
  if (deferOutput && call.process) delete call.process.output;
  if (call.exa) call.exa = attachExaDetails(call.exa, details, deferOutput);
}

/**
 * A non-message entry's own clock. Every entry pi-web turns into a chat
 * message counts towards the reasoning duration, hidden ones included, so a
 * note between two turns does not make the next one look minutes long.
 */
function entryMs(timestamp: string): number | undefined {
  const parsed = Date.parse(timestamp);
  return Number.isNaN(parsed) ? undefined : parsed;
}

/** Cards have anchors; a tool result only updates an earlier anchor. */
function hasCard(entry: SessionEntry): boolean {
  switch (entry.type) {
    case "message":
      return (
        entry.message.role === "user" ||
        entry.message.role === "assistant" ||
        entry.message.role === "bashExecution"
      );
    case "custom_message":
      return entry.display;
    case "compaction":
      return true;
    case "branch_summary":
      return entry.summary.trim() !== "";
    default:
      return false;
  }
}

/** Page cheap anchors before decoding card bodies. The fold still sees every
 * entry for branch metadata, reasoning times and results outside the page. */
export function projectPage(
  branch: readonly SessionEntry[],
  options: {
    before?: string;
    window?: HistoryWindow;
    through?: string;
    after?: string;
    deferToolOutput?: boolean;
  },
) {
  // The common live frame has no new settled cards, not even hidden ones.
  if (options.after === (branch.at(-1)?.id ?? "")) {
    return {
      ...projectTranscript(branch, { selected: new Set() }),
      hasMore: false,
      nextId: undefined,
      oldestId: undefined,
      reset: false,
    };
  }
  const anchors = branch
    .filter(hasCard)
    .map((entry) => ({ entryId: entry.id }));
  const page = pageItems(anchors, {
    ...options,
    entryIds: branch.map((entry) => entry.id),
  });
  return {
    ...page,
    ...projectTranscript(branch, {
      selected: new Set(page.items.map((item) => item.entryId)),
      deferToolOutput: options.deferToolOutput,
    }),
  };
}

/**
 * Project the entries of one branch (root first) into transcript items.
 * Entries with no visible representation (model changes, labels, hidden
 * custom messages) are skipped.
 */
export function projectTranscript(
  branch: readonly SessionEntry[],
  {
    selected,
    deferToolOutput = false,
  }: { selected?: ReadonlySet<string>; deferToolOutput?: boolean } = {},
): Transcript {
  const items: TranscriptItem[] = [];
  const openCalls = new Map<string, ToolCallView>();
  const requestedAt = new Map<string, number>();
  let lastContextTokens: number | null = null;
  let contentLeaf: string | null = null;
  let lastModel: Transcript["lastModel"] = null;
  let lastThinking: string | null = null;
  let previousMs: number | undefined;

  for (const entry of branch) {
    switch (entry.type) {
      case "message": {
        const { message } = entry;
        const prior = previousMs;
        previousMs = message.timestamp;
        if (message.role === "user") {
          contentLeaf = entry.id;
          if (selected && !selected.has(entry.id)) break;
          const text = contentText(message.content);
          const decoded = displaySkillPrompt(text);
          items.push({
            kind: "user",
            entryId: entry.id,
            text: decoded.skills ? decoded.text : text,
            images: imageIndices(message.content),
            timestamp: entry.timestamp,
            ...optional("skills", decoded.skills),
            ...optional(
              "draftText",
              decoded.skills ? recoverSkillPrompt(text).text : undefined,
            ),
            ...optional(
              "command",
              decoded.skills ? undefined : skillCommand(text),
            ),
          });
        } else if (message.role === "assistant") {
          contentLeaf = entry.id;
          const tokens = contextTokensOf(message);
          if (tokens !== undefined) lastContextTokens = tokens;
          lastModel = { provider: message.provider, id: message.model };
          if (selected && !selected.has(entry.id)) {
            // A later call with a reused ID owns subsequent results, even
            // when that call is beyond this page's `before` boundary.
            if (openCalls.size && Array.isArray(message.content)) {
              for (const part of message.content)
                if (part.type === "toolCall") openCalls.delete(part.id);
            }
            break;
          }
          const item = assistantItem(entry.id, message, {
            timestamp: entry.timestamp,
            ...(prior === undefined ? {} : { previousMs: prior }),
          });
          for (const block of item.blocks) {
            if (block.kind !== "tool") continue;
            openCalls.set(block.call.id, block.call);
            requestedAt.set(block.call.id, message.timestamp);
          }
          items.push(item);
        } else if (message.role === "toolResult") {
          contentLeaf = entry.id;
          const call = openCalls.get(message.toolCallId);
          if (call) {
            attachResult(
              call,
              entry.id,
              message,
              requestedAt.get(message.toolCallId),
              deferToolOutput,
            );
          }
        } else if (message.role === "bashExecution") {
          contentLeaf = entry.id;
          if (selected && !selected.has(entry.id)) break;
          items.push({
            kind: "bash",
            entryId: entry.id,
            command: message.command,
            output: message.output,
            exitCode: message.exitCode ?? null,
            cancelled: message.cancelled,
            truncated: message.truncated,
            ...optional("outputPath", message.fullOutputPath),
            excluded: message.excludeFromContext === true,
            pending: false,
            timestamp: entry.timestamp,
          });
        }
        break;
      }
      case "compaction": {
        contentLeaf = entry.id;
        previousMs = entryMs(entry.timestamp);
        if (selected && !selected.has(entry.id)) break;
        const parsed = parseCompactionSummary(entry.summary);
        items.push({
          kind: "compaction",
          entryId: entry.id,
          summary: parsed.body,
          readFiles: parsed.readFiles,
          modifiedFiles: parsed.modifiedFiles,
          tokensBefore: entry.tokensBefore,
          timestamp: entry.timestamp,
        });
        break;
      }
      case "model_change":
        lastModel = { provider: entry.provider, id: entry.modelId };
        break;
      case "thinking_level_change":
        lastThinking = entry.thinkingLevel;
        break;
      case "branch_summary":
        if (entry.summary.trim() !== "") {
          contentLeaf = entry.id;
          previousMs = entryMs(entry.timestamp);
          if (selected && !selected.has(entry.id)) break;
          items.push({
            kind: "branch_summary",
            entryId: entry.id,
            summary: entry.summary,
            timestamp: entry.timestamp,
          });
        }
        break;
      case "custom_message":
        previousMs = entryMs(entry.timestamp);
        if (entry.display) {
          contentLeaf = entry.id;
          if (selected && !selected.has(entry.id)) break;
          const text = contentText(entry.content);
          items.push({
            kind: "note",
            entryId: entry.id,
            customType: entry.customType,
            text,
            preview: preview(text, NOTE_PREVIEW_CHARS),
            images: imageIndices(entry.content),
            ...optional(
              "details",
              entry.details === undefined
                ? undefined
                : JSON.stringify(entry.details, null, 2),
            ),
            ...optional(
              "processUpdate",
              processUpdate(entry.customType, entry.details),
            ),
            timestamp: entry.timestamp,
          });
        }
        break;
      default:
        break;
    }
  }
  return { items, contentLeaf, lastContextTokens, lastModel, lastThinking };
}

/**
 * Keep the newest reasoning in the page and turn the rest into placeholders
 * the browser fetches on demand. Long sessions are mostly thinking; sending
 * all of it is what makes a transcript page slow.
 */
export function deferThinking(items: readonly TranscriptItem[]): void {
  let budget = THINKING_INLINE_BUDGET;
  for (const item of [...items].reverse()) {
    if (item.kind !== "assistant") continue;
    for (const block of [...item.blocks].reverse()) {
      if (block.kind !== "thinking" || block.text.trim() === "") continue;
      if (budget > 0) {
        budget -= block.text.length;
        continue;
      }
      block.deferred = true;
      block.text = "";
    }
  }
}
