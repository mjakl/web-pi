import type {
  AgentMessage,
  ThinkingLevel,
} from "@earendil-works/pi-agent-core";
import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import type { FileEntry, SlashCommand } from "./composer.ts";
import type {
  CustomFrame,
  DialogAnswer,
  DialogRequest,
} from "./extension-ui.ts";
import type { GitFileStatus } from "./git-status.ts";
import type { PackagesView, PackageScope } from "./packages.ts";
import type { SessionRowMetadata, SessionSummary } from "./sessions.ts";
import type {
  SessionDiscovery,
  SessionDiscoveryOptions,
} from "./session-discovery.ts";
import type {
  SkillInfo,
  SkillScope,
  SkillSearchHit,
  SkillUpdate,
} from "./skills.ts";
import type { SubagentLiveRun } from "./transcript.ts";
import type { ProjectInfo } from "./workspaces.ts";

// Outbound ports. The core describes what it needs from Pi and the file
// system; adapters in src/adapters implement them. Everything here is an
// Internal interface: all consumers live in this repository.

/** Completed, explicitly recorded speech; never starts an agent or stores audio. */
export type AudioTranscriber = {
  transcribe(file: File, signal: AbortSignal): Promise<string>;
};

/** Opaque uploaded bytes; never a provider-native document payload. */
export type FileUpload = { name: string; data: Uint8Array };

/** Saves a complete batch privately and returns absolute paths in input order. */
export type UploadStore = {
  save(files: readonly FileUpload[]): Promise<string[]>;
};

/** A thinking level plus the label the model gives it. */
export type ThinkingChoice = { level: ThinkingLevel; label: string };

export type ModelOption = {
  provider: string;
  id: string;
  name: string;
  contextWindow: number;
  reasoning: boolean;
  /** Reasoning level pinned for this model by an `enabledModels` pattern. */
  pin?: ThinkingLevel;
  /** The reasoning levels this model offers, for a picker before a session. */
  thinkingLevels?: ThinkingChoice[];
};

export type { ThinkingLevel };

export type SessionRead = {
  summary: SessionSummary;
  /** Entries of the requested branch (the active one by default), root first. */
  branch: SessionEntry[];
  /** Every entry in the file, all branches, for stars, stats, and leaves. */
  entries: SessionEntry[];
  leafId: string | null;
  /** Stamp of this saved read; absent on runtime-owned snapshots. */
  revision?: string;
};

export type SavedSessionRead =
  | { kind: "unchanged" }
  | { kind: "unavailable"; revision?: string }
  | { kind: "changed"; revision: string; snapshot: SessionRead };

/** Pi's session files: read without starting an agent, and edited in place. */
export type SessionCatalog = {
  /** Header summaries, with `parentId`, of every readable file; no transcript is read. */
  list(): Promise<SessionSummary[]>;
  /** Priority-certified root prefix; never returns unclassified headers. */
  discover(options: SessionDiscoveryOptions): Promise<SessionDiscovery>;
  /** Exact EOF classification, independent of adaptive sidebar discovery. */
  classification(
    id: string,
  ): Promise<
    | { kind: "classified"; summary: SessionSummary }
    | { kind: "missing" }
    | { kind: "unavailable" }
  >;
  /** Working folder from the current header only; undefined if unreadable. */
  folder(id: string): Promise<string | undefined>;
  /** Undefined when the id is unknown. */
  read(id: string, leafId?: string): Promise<SessionRead | undefined>;
  /** Stat first; parse only changed, stable, complete saved files. Never writes. */
  readSaved(id: string, revision?: string): Promise<SavedSessionRead>;
  /** Resolve a saved snapshot ID against current entries, without file access. */
  resolveEntryId(entries: readonly SessionEntry[], entryId: string): string;
  /**
   * One sidebar row: the header summary plus the counts a full pass over the
   * file yields. Cached by file revision; shares the classification pass.
   */
  rowMetadata(
    id: string,
  ): Promise<
    { summary: SessionSummary; metadata: SessionRowMetadata } | undefined
  >;
  /**
   * Tokens the context holds right after the compaction at `entryId`: Pi's
   * own context build, estimated the way Pi estimates it. Undefined when the
   * entry is not on a branch that can be rebuilt.
   */
  contextTokensAt(
    sessionId: string,
    entries: readonly SessionEntry[],
    entryId: string,
  ): number | undefined;
  rename(id: string, name: string): Promise<void>;
  /** Deletes the file and reparents Pi forks, never delegated conversations. */
  remove(id: string): Promise<void>;
  /** Returns the persisted target ID, which migration may have changed. */
  setStar(id: string, targetId: string, starred: boolean): Promise<string>;
  /** New session file holding the path from root to `entryId`. */
  fork(id: string, entryId: string): Promise<{ id: string } & EditableMessage>;
  /** New session file holding the path from root to a branch tip. */
  clone(id: string, leafId?: string): Promise<string>;
  /** Removes a user message and everything after it. Returns it for editing. */
  rewind(id: string, entryId: string): Promise<EditableMessage>;
};

/** Where a working folder belongs: its git top level and checked-out branch. */
export type ProjectResolver = {
  resolve(cwd: string): Promise<ProjectInfo>;
  /**
   * Whether the folder is still a directory on disk. A session whose folder
   * is gone stays readable but may not run anything, so this is asked before
   * every mutating command and is never served from a cache.
   */
  available(cwd: string): Promise<boolean>;
};

/** Directories a reader may browse to when picking a working folder. */
export type DirectoryBrowser = {
  /**
   * Immediate subdirectories of a folder, hidden ones included: this lists
   * names only and grants no access to file contents. `path` accepts `~` and
   * defaults to the home directory.
   */
  browse(path?: string): Promise<{
    path: string;
    parentPath: string | null;
    directories: { name: string; path: string }[];
  }>;
};

/** Pi's trust store, shared with the terminal: `<agentDir>/trust.json`. */
export type ProjectTrust = {
  status(cwd: string): Promise<{ requiresTrust: boolean; trusted: boolean }>;
  /** No-op when the folder has no resources that require trust. */
  trust(cwd: string): Promise<void>;
};

/** Skills of a folder, and the registry operations the settings page offers. */
export type Skills = {
  list(cwd: string): Promise<{
    skills: SkillInfo[];
    diagnostics: string[];
    projectResourcesLoaded: boolean;
  }>;
  /** Rewrites one frontmatter line of the skill's own Markdown file. */
  setDisabled(filePath: string, disable: boolean): Promise<void>;
  search(query: string, limit: number): Promise<SkillSearchHit[]>;
  /** Throws with the command's output when the install did not report success. */
  install(pkg: string, scope: SkillScope, cwd: string): Promise<string>;
  check(
    cwd: string,
    target?: { package: string; scope: SkillScope },
  ): Promise<SkillUpdate[]>;
  update(cwd: string, pkg: string, scope: SkillScope): Promise<string>;
};

/** Extension packages: Pi's `packages` setting and its install roots. */
export type Packages = {
  list(cwd: string): Promise<PackagesView>;
  run(
    action: "install" | "remove" | "update" | "enable" | "disable",
    request: { cwd: string; source?: string; scope: PackageScope },
  ): Promise<void>;
};

export type Notice = { level: "info" | "warning" | "error"; message: string };

export type ImageAttachment = { data: string; mimeType: string };

/** Identity from the receiving session's discovered resources, never a free-form read path. */
export type SkillSelection = { id: string; name: string };

/** A historical user message restored to the composer, without display normalization. */
export type EditableMessage = {
  text: string;
  images: ImageAttachment[];
  skills?: SkillSelection[];
};

export type QueuedMessage = {
  text: string;
  behavior: "steer" | "followUp";
  /** Attachments the queued message carried, so a recall keeps them. */
  images?: ImageAttachment[];
};

export type CompactionSummary = {
  tokensBefore: number;
  tokensAfter: number | null;
  reason: string;
};

/** One parameter of a tool, as its JSON Schema describes it. */
export type ToolParameter = {
  name: string;
  required: boolean;
  type: string;
  description?: string;
  enum?: string[];
  default?: string;
};

/** A tool definition, for the panel behind the session header. */
export type ToolView = {
  name: string;
  description: string;
  active: boolean;
  parameters: ToolParameter[];
  promptGuidelines?: string[];
};

/** A tool executing right now, with the last line it reported. */
export type RunningTool = {
  id: string;
  name: string;
  progress?: string;
  subagent?: SubagentLiveRun[];
};

/** Pi is retrying a failed provider call by itself. */
export type RetryState = {
  attempt: number;
  maxAttempts: number;
  message: string;
};

/** A panel an extension keeps up to date, as lines of terminal output. */
export type ExtensionWidget = {
  key: string;
  lines: readonly string[];
  placement: "aboveEditor" | "belowEditor";
};

/**
 * Optional third-party Pi extensions web-pi enhances when loaded for a
 * session's folder. Each integration stays disabled unless the matching
 * extension is installed and enabled.
 */
export type EnabledIntegrations = {
  processes: boolean;
  exa: boolean;
  subagent: boolean;
};

export const NO_INTEGRATIONS: EnabledIntegrations = {
  processes: false,
  exa: false,
  subagent: false,
};

export type LiveStatus = {
  running: boolean;
  compacting: boolean;
  bashRunning: boolean;
  model: ModelOption | null;
  thinkingLevel: ThinkingLevel;
  thinkingLevels: ThinkingChoice[];
  /** Pi's context count, or an estimate of rebuilt messages after compaction. */
  contextTokens: number | null;
  contextTokensEstimated: boolean;
  queue: QueuedMessage[];
  /** The last compaction that finished, for the success strip. */
  compaction: CompactionSummary | null;
  /** Why the last compaction failed: an alert, not a toast that scrolls away. */
  compactionError: string | null;
  /** Tools running right now, for the activity line. */
  tools: RunningTool[];
  /** Set while Pi retries a failed provider call. */
  retry: RetryState | null;
  /**
   * What the two top-bar tabs tint their icons from: pi-web reads both off
   * the agent state it holds (AppShell.tsx L1341, L1406), so a session that
   * is attached says here whether it runs with a prompt and with tools.
   */
  hasSystemPrompt: boolean;
  hasActiveTools: boolean;
  /** Extension status texts keyed by extension-chosen key. */
  statuses: Record<string, string>;
  /** Extension widgets, in the order the extensions registered them. */
  widgets: ExtensionWidget[];
  /** The extension dialog waiting for an answer; only the newest is shown. */
  dialog: DialogRequest | null;
  /** The frame of the extension's custom terminal UI, while one is open. */
  custom: CustomFrame | null;
  /** A title an extension set for this session's page. */
  title: string | null;
  /** Text extensions asked to put in the composer, since the last take. */
  editorText: string[];
  /** Notices raised by extensions or failures since the last take. */
  notices: Notice[];
  /** Optional Pi extensions currently loaded in this session. */
  integrations: EnabledIntegrations;
};

export type LiveSnapshot = {
  summary: SessionSummary;
  /** Every entry on the active branch, root first. */
  branch: SessionEntry[];
  /** Every entry of the session, all branches. */
  entries: SessionEntry[];
  /**
   * Index into `branch` where the current turn begins. It moves to the end of
   * the branch the moment the agent settles, so everything before it is
   * settled history and a re-render after the turn cannot show it twice.
   */
  turnStart: number;
  /** Arguments still streaming in, by index in the partial message's content. */
  partialArguments?: Record<string, string>;
  /** In-progress assistant message while streaming. */
  partial?: Extract<AgentMessage, { role: "assistant" }>;
  /** Shell command running right now, with the output collected so far. */
  bash?: { command: string; output: string };
  status: LiveStatus;
};

export type LiveEvent =
  | { type: "activity" }
  | { type: "turn_done" }
  /** The agent finished a run and the session is idle: worth notifying about. */
  | { type: "completed" }
  | { type: "stopped" };

export type PromptInput = {
  images?: ImageAttachment[];
  skills?: SkillSelection[];
  /** How to deliver the message while a turn runs. Default: steer. */
  behavior?: "steer" | "followUp";
};

/** One running Pi agent session. A deep module: callers only read
 *  snapshots and send commands; SDK event choreography stays inside. */
export type LiveSession = {
  readonly id: string;
  snapshot(): LiveSnapshot;
  prompt(text: string, input?: PromptInput): Promise<void>;
  abort(): Promise<void>;
  setModel(provider: string, modelId: string): Promise<void>;
  setThinkingLevel(level: ThinkingLevel): void;
  setName(name: string): void;
  /** Returns the writer's target ID, resolving old saved snapshot IDs. */
  setStar(targetId: string, starred: boolean): string;
  /** Move the leaf to another entry. Returns the user text to re-edit, if any. */
  navigateTree(targetId: string): Promise<string | undefined>;
  /** Extension commands, prompt templates, and skills this session knows. */
  commands(): SlashCommand[];
  /** Every configured tool, with the ones this turn may call marked active. */
  toolDefinitions(): ToolView[];
  /** The prompt the model is running with, extension edits included. */
  systemPrompt(): string;
  compact(instructions?: string): Promise<void>;
  abortCompaction(): void;
  reload(): Promise<void>;
  /**
   * Forgets the notices and composer text the last snapshot reported. Only
   * the render that delivers them calls this: a sidebar row reading the same
   * snapshot for one boolean must not swallow a toast.
   */
  takePending(): void;
  /** Answers a pending extension dialog. False when it is already gone. */
  answerDialog(requestId: string, answer: DialogAnswer): boolean;
  /** One keystroke or paste for the open custom extension UI. */
  customInput(requestId: string, data: string): void;
  /** Empties the queue and hands the messages back for the composer. */
  clearQueue(): QueuedMessage[];
  /** Resolves on admission; settlement and later errors arrive through the snapshot/events. */
  runBash(command: string, excludeFromContext: boolean): Promise<void>;
  abortBash(): void;
  subscribe(listener: (event: LiveEvent) => void): () => void;
  stop(): Promise<void>;
};

/**
 * Lifecycle and ordering changes of every live session in this process.
 * `finished` and `history_changed` drive the sidebar; `completed` is the narrower
 * "the agent finished a run and is idle" that notifications key off, and never
 * fires for a stop or a shell command.
 */
export type RuntimeEvent = {
  /** history_changed: a user entry was recorded or the active branch moved. */
  type:
    | "opened"
    | "started"
    | "finished"
    | "completed"
    | "stopped"
    | "history_changed";
  sessionId: string;
  /** Settlement during full session shutdown, not an ordinary turn abort. */
  stopping?: boolean;
};

export type AgentRuntime = {
  get(sessionId: string): LiveSession | undefined;
  /**
   * Every session this process holds open. Pi writes a new session's file
   * with its first user or assistant message, so until then this is the only
   * place the session exists.
   */
  live(): LiveSession[];
  /**
   * Resume a persisted session, or create a new one in `cwd`. An id that is
   * already open, or still starting, answers with that session; one that is
   * stopping is reopened once its stop has finished, and refused when that
   * takes longer than `stopsInTime` allows, so a caller never needs `get`
   * first. An explicit model or reasoning level starts the session
   * there and is written back as Pi's default when the session really started
   * on it.
   */
  open(
    target:
      | { sessionId: string }
      | {
          cwd: string;
          model?: { provider: string; id: string };
          thinkingLevel?: ThinkingLevel;
        },
  ): Promise<LiveSession>;
  subscribeAll(listener: (event: RuntimeEvent) => void): () => void;
};

/** Models in scope for a folder or its exact session owner, plus diagnostics. */
export type ModelListing = {
  models: ModelOption[];
  warnings: string[];
  /** `defaultProvider`/`defaultModel` from Pi's settings, when set. */
  preferred?: { provider: string; id: string };
};

/** An owned session identity uses only its registry; inactive identities use a
 * folder preparation without acquiring a transcript writer. */
export type ModelCatalog = {
  /** Refresh only this owner in place; never change the conversation or preferences. */
  refresh(
    cwd: string,
    signal: AbortSignal,
    sessionId?: string,
  ): Promise<import("@core/model-settings").ModelRefreshResult>;
  settings(
    cwd: string,
    sessionId?: string,
  ): Promise<import("@core/model-settings").ModelSettingsView>;
  saveSettings(
    cwd: string,
    edit: import("@core/model-settings").ModelSettingsEdit,
    sessionId?: string,
  ): Promise<void>;
  /** Credential-available models before Pi's cycling scope is applied. */
  listAvailable(cwd: string, sessionId?: string): Promise<ModelOption[]>;
  list(cwd: string, sessionId?: string): Promise<ModelListing>;
  /** Preview Pi's effective level without opening a session or writing defaults. */
  resolveThinking(
    cwd: string,
    model: ModelOption,
    level?: ThinkingLevel,
    continuing?: boolean,
    sessionId?: string,
  ): Promise<ThinkingLevel>;
  /** Drop unbound preparations after trust or resource changes, not model preferences. */
  invalidate(cwd?: string): void;
};

/**
 * The `/` menu a session started in a folder would offer, read without
 * starting one: extension commands, prompt templates and skills. Project
 * extensions load, as they would for that session, only once the folder is
 * trusted.
 */
export type ProjectResources = {
  commands(cwd: string): Promise<SlashCommand[]>;
  /** Cached reads must not load extension factories or wait for them. */
  integrations(
    cwd: string,
    mode: "prepare" | "cached",
  ): Promise<EnabledIntegrations>;
};

export type DirEntry = { name: string; isDir: boolean };

export type FileStat = {
  size: number;
  mtimeMs: number;
  isFile: boolean;
  isDirectory: boolean;
};

/** Files under a working folder, for `@` completion and shell output. */
export type Files = {
  /**
   * Tracked and untracked files, cwd-relative, in `fileSearch`'s fixed
   * order: the first 5,000, which the browser filters on its own.
   */
  index(cwd: string): Promise<{ files: string[]; truncated: boolean }>;
  /**
   * The best matches of `query` over the whole listing, not only the part
   * `index` hands out: files and the folders they imply, or files alone.
   */
  search(
    cwd: string,
    query: string,
    limit: number,
    only?: "files",
  ): Promise<FileEntry[]>;
  /**
   * Immediate children matching a path-like query (`~/pro`, `./src/co`),
   * resolved against `cwd`. Absolute paths, capped; the caller decides which
   * of them the requester may see.
   */
  children(query: string, cwd: string): Promise<FileEntry[]>;
  /** A shell-output capture file, capped; throws when it cannot be read. */
  readOutput(path: string): Promise<string>;
  /**
   * Uncapped capture bytes from a checked regular, non-symlink file. The
   * stream owns that opened file and closes it on completion or cancellation.
   */
  streamOutput(path: string): Promise<ReadableStream<Uint8Array>>;
  /** Directory children, sorted and filtered by the explorer's ignore list. */
  list(directory: string): Promise<DirEntry[]>;
  /** Undefined when the path does not exist. */
  stat(path: string): Promise<FileStat | undefined>;
  /** The path with every symlink resolved; undefined when it cannot be. */
  realpath(path: string): Promise<string | undefined>;
  /**
   * Complete UTF-8 text, or undefined for a binary file: one with a NUL byte
   * in its first 8 KiB, which is never read whole.
   */
  readText(path: string): Promise<string | undefined>;
  /** Bytes for a media response, optionally one Range slice. */
  stream(
    path: string,
    range?: { start: number; end: number },
  ): ReadableStream<Uint8Array>;
};

/** One file the working tree changed, as `git status` reports it. */
export type GitChangeFile = {
  /** Absolute, in the platform's own spelling. */
  path: string;
  status: GitFileStatus;
  code: string;
  /** Absolute path a rename or copy came from. */
  original?: string;
};

export type GitStatus = {
  isRepository: boolean;
  root: string | null;
  files: GitChangeFile[];
  additions: number;
  deletions: number;
};

/** Git as the explorer needs it: what changed, and the patch for one file. */
export type Git = {
  status(cwd: string): Promise<GitStatus>;
  /** Null when the file has no diff web-pi can show (binary, too large). */
  diff(cwd: string, file: GitChangeFile): Promise<string | null>;
};

/** One file's changes on disk, for the viewer's live indicator. */
export type Watcher = {
  watch(
    path: string,
    handlers: {
      change(info: { mtime: number; size: number }): void;
      error(): void;
    },
  ): () => void;
};

/** One browser that asked to be told when a session finishes. */
export type PushSubscription = {
  endpoint: string;
  keys: { p256dh: string; auth: string };
};

export type PushMessage = {
  title: string;
  body: string;
  /** Where clicking the notification goes, relative to the server root. */
  url: string;
  tag: string;
};

/** A document's ordered, enrollment-independent foreground report. */
export type PushPresence = {
  clientId: string;
  sequence: number;
  foreground: boolean;
};

/**
 * Web Push, so a closed tab still hears about a finished turn. Keys and
 * subscriptions live in Pi's agent directory; nothing leaves this machine
 * except the encrypted payload the browser's own push service delivers.
 */
export type PushNotifier = {
  /** The VAPID public key, generated and stored on first use. */
  publicKey(): string;
  /** Upsert by endpoint: a browser re-subscribing replaces its old record. */
  subscribe(subscription: PushSubscription): void;
  has(subscription: PushSubscription): boolean;
  unsubscribe(subscription: PushSubscription): void;
  /** Refresh or release this document's foreground lease, rearming on foreground. */
  reportPresence(presence: PushPresence): void;
  /** Schedules an away broadcast; zero grace awaits its admitted delivery. */
  send(message: PushMessage): Promise<void>;
  /** Cancel pending work and close admission, without recalling admitted sends. */
  dispose(): void;
};
