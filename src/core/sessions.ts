import { preview } from "./transcript.ts";

export type SessionSummary = {
  id: string;
  cwd: string;
  name?: string;
  createdAt: string;
  modifiedAt: string;
  fileSize: number;
  /** Set while a runtime for this session is alive in this process. */
  live?: boolean;
  /** Latest user entry recording time on the live runtime's current branch. */
  lastUserAt?: string;
  /** False when the working folder is gone: the session is read-only. */
  cwdAvailable?: boolean;
  /** Set while that runtime is working on a turn. */
  running?: boolean;
  /** Git top level of `cwd`, when it differs. Sessions group by this. */
  projectRoot?: string;
  /** Checked-out branch of `cwd`, when it is a git checkout at all. */
  branch?: string;
  /** `cwd` is a linked worktree, not the main checkout of `projectRoot`. */
  isWorktree?: boolean;
  /** Id of the session this one was forked from, when the header names one. */
  parentId?: string;
  /** Externally owned transcript: inspect it without opening a writer. */
  inspectionOnly?: boolean;
  /** Persisted immediate delegation origin, independent of fork ancestry. */
  delegation?: {
    parentSessionId: string;
    agent: string;
    handle: string;
  };
  /** The JSONL Pi keeps this conversation in; shown in the statistics panel. */
  filePath?: string;
};

/** What a sidebar row shows once its file has been read. */
export type SessionRowMetadata = {
  name?: string;
  /** The first request, cut to what a title shows. */
  firstMessage: string;
  messageCount: number;
  starCount: number;
  modifiedAt: string;
  fileSize: number;
};

export type SessionRow = {
  summary: SessionSummary;
  metadata: SessionRowMetadata;
};

/** One project in the workspace selector, with the activity it holds. */
export type ProjectEntry = {
  key: string;
  /** Newest session of the project: the selector's order. */
  modifiedAt: string;
  running: number;
  /**
   * Working folders in path order, derived from session headers rather than
   * a Git scan for each repository.
   */
  folders: { path: string; branch: string | null; available: boolean }[];
};

/** Sessions group by the git top level of their folder, else by the folder. */
export function projectKeyOf(session: SessionSummary): string {
  return session.projectRoot ?? session.cwd;
}

/** Persisted delegation ownership, plus legacy tool-call transcript IDs. */
export function isSubagentSession(summary: SessionSummary): boolean {
  return summary.inspectionOnly === true || summary.id.startsWith("subagent.");
}

/** One entry per project, newest first; the selector lists these. */
export function recentProjects(
  sessions: readonly SessionSummary[],
): ProjectEntry[] {
  const byKey = new Map<string, ProjectEntry>();
  for (const session of sessions) {
    const key = projectKeyOf(session);
    const entry = byKey.get(key) ?? {
      key,
      modifiedAt: session.modifiedAt,
      running: 0,
      folders: [],
    };
    if (session.modifiedAt >= entry.modifiedAt) {
      entry.modifiedAt = session.modifiedAt;
    }
    if (session.running) entry.running += 1;
    if (!entry.folders.some((folder) => folder.path === session.cwd)) {
      entry.folders.push({
        path: session.cwd,
        branch: session.branch ?? null,
        available: session.cwdAvailable !== false,
      });
    }
    byKey.set(key, entry);
  }
  for (const entry of byKey.values()) {
    entry.folders.sort((a, b) => a.path.localeCompare(b.path));
  }
  return [...byKey.values()].sort((a, b) =>
    b.modifiedAt.localeCompare(a.modifiedAt),
  );
}

/** How much of the first request a row keeps for its title. */
export const TITLE_CHARS = 300;

/** Row title: the name, else a bounded preview of the first message, else the id. */
export function sessionTitle(
  summary: SessionSummary,
  metadata?: SessionRowMetadata,
): string {
  const name = (metadata?.name ?? summary.name ?? "").trim();
  if (name) return name;
  const first = preview(metadata?.firstMessage ?? "", TITLE_CHARS);
  if (first) return first;
  return summary.id.slice(0, 12);
}

const RELATIVE_TIME = new Intl.RelativeTimeFormat("en", { numeric: "always" });

/**
 * Age of a sidebar row, in pi-web's long form ("8 hours ago", "3 days ago").
 * `lib/i18n/format.ts:formatRelativeTime` is what this mirrors, down to the
 * rounding and the unit thresholds.
 */
export function relativeTime(iso: string, now = Date.now()): string {
  const then = Date.parse(iso);
  if (Number.isNaN(then)) return "";
  const elapsed = then - now;
  const absolute = Math.abs(elapsed);
  const [size, unit]: [number, Intl.RelativeTimeFormatUnit] =
    absolute < 60_000
      ? [1_000, "second"]
      : absolute < 3_600_000
        ? [60_000, "minute"]
        : absolute < 86_400_000
          ? [3_600_000, "hour"]
          : [86_400_000, "day"];
  return RELATIVE_TIME.format(Math.round(elapsed / size), unit);
}

const SESSION_ID = /^[A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?$/;

/** Ids come from URLs; keep them to the shape Pi writes into headers. */
export function isSessionId(value: unknown): value is string {
  return (
    typeof value === "string" && value.length <= 128 && SESSION_ID.test(value)
  );
}

/**
 * How long anything waits for a session's runtime to stop. The `exec` Pi
 * gives extensions allows a cancelled command 5 seconds between SIGTERM and
 * SIGKILL; twice that leaves room for the abort and the last writes.
 */
const STOP_WAIT_MS = 10_000;

/**
 * Whether a runtime's stop settles, either way, in that time. A stop can hang
 * on an extension's session_shutdown or a tool that ignores the abort, and
 * whoever waits for it then gives up instead of hanging with it.
 */
export async function stopsInTime(stop: Promise<unknown>): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      stop.then(
        () => true,
        () => true,
      ),
      new Promise<boolean>((resolve) => {
        timer = setTimeout(resolve, STOP_WAIT_MS, false);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
