import type { RailMark } from "@core/conversation-rail";
import type { ContextUsage } from "@core/context-usage";
import type { FileKind } from "@core/file-types";
import type { GitFileStatus } from "@core/git-status";
import type { LiveStatus, ModelOption, ThinkingLevel } from "@core/ports";
import type { SessionStats } from "@core/session-entries";
import type { SessionSummary, SessionRowMetadata } from "@core/sessions";
import type { HistoryWindow } from "@core/turns";
import type { TranscriptItem } from "@core/transcript";

// What the workspace hands a page to render, and the refusal of work on an
// inspection-only session. Pure data: the web layer renders it and never
// touches Pi or the file system. File refusals are `FileAccessError`s, which
// carry the status a route answers with.

/**
 * Where a files request is rooted: the open session's folder, or the folder
 * the page has picked when no session is open yet.
 */
export type FileScope = { sessionId?: string; cwd?: string };

/** Which slice of which branch a page shows. */
export type ViewOptions = {
  /** Renderer fetches completed result bodies separately via toolCall. */
  deferToolOutput?: boolean;
  /** Only deliveries that render notices and editor insertions consume them (SSE). */
  consumePending?: boolean;
  /** Branch tip to view; the session's own leaf by default. */
  leaf?: string;
  /** Reconcile entries after the last rendered settled entry; empty is root. */
  after?: string;
  /** Page backwards from an entry already on screen. */
  before?: string;
  /** Bounded history preceding `before`, independently of the live tail. */
  window?: HistoryWindow;
  /** Widen the page until this entry is part of it. */
  through?: string;
};

export type SavedObservation = {
  revision: string;
  leaf: string | null;
  /** Last content-bearing raw entry; metadata can survive a destructive rewind. */
  contentLeaf: string | null;
};

export type SavedObservationOptions = SavedObservation &
  Pick<ViewOptions, "through" | "deferToolOutput">;

export type SavedSessionUpdate =
  | { kind: "unchanged" }
  | { kind: "unavailable"; revision?: string }
  | { kind: "owned" }
  | { kind: "changed"; view: SessionView };

export type SessionView = {
  /** Pending completion observed before this transcript was read. */
  activityVersion?: string;
  /** Cursor for saved-only observation; absent on runtime-owned branches. */
  savedObservation?: SavedObservation;
  /** Rendered runtime branch, including the live tail, for a missed-stop handoff. */
  liveRecovery?: Pick<SavedObservation, "leaf" | "contentLeaf">;
  summary: SessionSummary;
  /** Display name including the first-prompt fallback; absent on older backends. */
  title?: string;
  /** Settled conversation, before the current turn. */
  items: TranscriptItem[];
  /** Older entries exist before the first item on the page. */
  hasMore: boolean;
  /** The oldest item on the page: the cursor for the previous page. */
  oldestId?: string;
  /** First missing card between a history window and the loaded tail. */
  nextId?: string;
  /** The branch being viewed, so paging requests stay on it. */
  leaf?: string;
  /** The current turn, re-rendered while streaming. */
  turn: TranscriptItem[];
  /** Last settled raw entry, including invisible entries; empty is root. */
  settledCursor: string;
  /** The delivered cursor left the canonical branch; replace, do not append. */
  resetTranscript: boolean;
  status: (LiveStatus & { processBadge?: string }) | null;
  usage: ContextUsage;
  /** Cumulative token totals of the whole session, for the top-bar readout. */
  tokens: SessionStats["tokens"];
  models: ModelOption[];
  /**
   * The model this session last answered with, for the composer's selector
   * before a runtime exists. A live session reports its own in `status`.
   */
  model?: ModelOption;
  /**
   * Reasoning level the branch last switched to, beside that model. A live
   * session reports its own in `status`.
   */
  thinking?: ThinkingLevel;
  /** `enabledModels` patterns that matched nothing, shown once per page. */
  modelWarnings: string[];
  /** Entry ids of starred answers. */
  starred: Set<string>;
  /** True while viewing a branch other than the session's own leaf. */
  otherBranch: boolean;
  /** Marks for the conversation rail: prompts, stars, and compactions. */
  rail: RailMark[];
  /** The session forked at least once, so the rail can expand into a graph. */
  branched: boolean;
};

/** The global session list, bounded to one page of metadata. */
export type SidebarView = {
  /** Selection checked but intentionally absent from the filtered root page. */
  excludedId?: string;
  starredOnly?: boolean;
  /** This page's readable rows, with metadata ready to render. */
  rows: {
    summary: SessionSummary;
    metadata: SessionRowMetadata;
    /** Known direct children from sidebar discovery. */
    childCount?: number;
    /** Only the selected ancestor path is preloaded. */
    children?: SidebarView;
  }[];
  /** Direct children of this node; absent for a root page. */
  parentId?: string;
  /** Sibling offset, including unreadable and already-pinned rows. */
  nextOffset?: number;
};

/** What the new-session page needs before there is a session. */
export type NewSessionView = {
  cwd: string;
  available: boolean;
  favorites: ({ path: string; available: boolean } | null)[];
  /** The folder passed validation, so completion and models are offered. */
  usable: boolean;
  models: ModelOption[];
  modelWarnings: string[];
  model: ModelOption | undefined;
  /** Unset means "auto": Pi picks the level the model runs at. */
  thinkingLevel?: ThinkingLevel;
  trust: { requiresTrust: boolean; trusted: boolean };
};

/** Everything the file viewer renders, in one read. */
export type FileView = {
  path: string;
  /** The folder the panel shows paths relative to. */
  cwd: string;
  kind: FileKind;
  language: string;
  size: number;
  /** Complete text for a text file. */
  text?: string;
  /** Not media, but not text either: a NUL byte near the start. */
  binary?: boolean;
  /** The file is gone from disk; only the diff is left. */
  deleted?: boolean;
  status?: GitFileStatus;
  /** The unified patch against HEAD, when Git has one. */
  diff?: string;
};

/** Saved delegated runs must never be resumed or modified by this workspace. */
export class InspectionOnlySession extends Error {
  constructor() {
    super(
      "Subagent sessions are inspection only. View the saved transcript; continue work in the parent session.",
    );
    this.name = "InspectionOnlySession";
  }
}
