import { pathKey } from "@core/path-access";
import { discoverSessionRoots } from "@core/session-discovery";
import type { SessionCatalog, SessionRead } from "@core/ports";
import {
  delegationFold,
  type SessionDelegation,
} from "@core/session-delegation";
import {
  forkPoint,
  rowMetadataFold,
  STAR_TYPE,
  starTarget,
} from "@core/session-entries";
import {
  isSessionId,
  isSubagentSession,
  type SessionRow,
  type SessionRowMetadata,
  type SessionSummary,
} from "@core/sessions";
import type {
  SessionEntry,
  SessionHeader,
} from "@earendil-works/pi-coding-agent";
import {
  buildSessionContext,
  estimateTokens,
  SessionManager,
} from "@earendil-works/pi-coding-agent";
import { createReadStream, type Stats } from "node:fs";
import { open, readdir, stat } from "node:fs/promises";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import {
  fileStamp,
  isFileReadError,
  readSessionHeader,
  readSessionSnapshot,
  resolveSnapshotEntryId,
  sessionHeader,
  snapshotRevision,
} from "./session-snapshot.ts";
import {
  branchToNewFile,
  removeSessionFile,
  rewindSessionFile,
} from "./session-files.ts";

// All identities come from headers. Adaptive root discovery classifies only
// the prefix and ancestry needed for a priority certificate. Explicit child
// expansion classifies the parent's creation window and concrete ancestry.
// Neither retains transcript bodies.

type ParsedHeader = { dev: number; ino: number; header: SessionHeader };

type Header = {
  id: string;
  cwd: string;
  timestamp: string;
  /** Absolute path of the session this one was forked or branched from. */
  parentSession?: string;
  modifiedAt: string;
  fileSize: number;
  stamp: string;
  dev: number;
  ino: number;
};

function headerOf(header: SessionHeader, info: Stats): Header {
  return {
    id: header.id,
    cwd: header.cwd,
    timestamp: header.timestamp,
    ...(typeof header.parentSession === "string" &&
    isAbsolute(header.parentSession)
      ? { parentSession: header.parentSession }
      : {}),
    modifiedAt: info.mtime.toISOString(),
    fileSize: info.size,
    stamp: fileStamp(info),
    dev: info.dev,
    ino: info.ino,
  };
}

function readHeader(filePath: string): Header | undefined {
  const read = readSessionHeader(filePath);
  return read && headerOf(read.header, read.info);
}

// A changed revision is never a row. Only ordinary live discovery can
// resolve same-file growth; exact readers sharing the pass still fail closed.
type RowRead = SessionRow | { growth: Stats } | undefined;

function fileGrowth(header: Header, info: Stats) {
  return info.dev === header.dev &&
    info.ino === header.ino &&
    info.size > header.fileSize
    ? { growth: info }
    : undefined;
}

const quotedStar = Buffer.from(JSON.stringify(STAR_TYPE));
// Node scans a short, uncommon needle ("-pi:") faster than the full string.
const starAnchor = quotedStar.subarray(4, 8);
const unicodeEscape = Buffer.from("\\u00");
const starHex = new Set(
  Array.from(Buffer.from(STAR_TYPE), (byte) => byte.toString(16)),
);

// STAR_TYPE is printable ASCII with no short JSON escapes. Its string value
// must either occur literally in quotes or escape at least one of its bytes.
function possibleStar(bytes: Buffer): boolean {
  if (bytes.includes(starAnchor) && bytes.includes(quotedStar)) return true;
  for (
    let i = bytes.indexOf(unicodeEscape);
    i !== -1;
    i = bytes.indexOf(unicodeEscape, i + 4)
  ) {
    if (starHex.has(bytes.toString("latin1", i + 4, i + 6).toLowerCase()))
      return true;
  }
  return false;
}

/** A hit only requests the normal EOF fold; never interpret an entry here. */
async function mayContainStar(filePath: string): Promise<boolean> {
  const file = await open(filePath, "r");
  try {
    const buffer = Buffer.allocUnsafe(256 * 1024);
    let kept = 0;
    for (;;) {
      const { bytesRead } = await file.read(buffer, kept);
      if (!bytesRead) return false;
      const end = kept + bytesRead;
      if (possibleStar(buffer.subarray(0, end))) return true;
      // Retain every possible split of the quoted string or a six-byte escape,
      // including across short reads.
      kept = Math.min(end, quotedStar.length - 1);
      buffer.copyWithin(0, end - kept, end);
    }
  } finally {
    await file.close();
  }
}

/**
 * Row metadata by streaming: the same fold `rowMetadata()` applies in the
 * core, fed one line at a time so a hundred-megabyte session never lands in
 * memory just to show a sidebar row.
 */
async function streamRowMetadata(
  filePath: string,
  header: Header,
): Promise<
  | { metadata: SessionRowMetadata; classification: SessionDelegation }
  | undefined
> {
  const fold = rowMetadataFold();
  const delegation = delegationFold(header.id);
  const valid = await streamEntries(filePath, header, (entry) => {
    delegation.add(entry);
    fold.add(entry as SessionEntry);
  });
  if (!valid) return undefined;
  return {
    metadata: fold.finish({
      modifiedAt: header.modifiedAt,
      fileSize: header.fileSize,
    }),
    classification: delegation.finish(),
  };
}

async function streamEntries(
  filePath: string,
  header: Header,
  add: (entry: unknown) => void,
): Promise<boolean> {
  // Bound even the first pass: a busy writer need not reach a quiet EOF.
  const input = createReadStream(filePath, {
    encoding: "utf8",
    end: header.fileSize - 1,
  });
  const lines = createInterface({
    input,
    crlfDelay: Number.POSITIVE_INFINITY,
  });
  let first = true;
  try {
    for await (const line of lines) {
      try {
        const entry: unknown = JSON.parse(line);
        if (first) {
          if (sessionHeader(entry)?.id !== header.id) return false;
          first = false;
        } else {
          add(entry);
        }
      } catch {
        if (first) return false;
        // A producer may still be appending the last JSONL entry.
      }
    }
    return !first && input.bytesRead === header.fileSize;
  } finally {
    // Closing readline leaves its input open; an early return would leak it.
    lines.close();
    input.destroy();
  }
}

/**
 * A live row gets its metadata from the runtime, but ownership still comes
 * from disk. Fold through the newly observed EOF, not a moving target. More
 * appends belong to the next refresh; never publish this prefix to the cache.
 */
async function growingSummary(
  summary: SessionSummary,
  live: SessionSummary,
  header: Header,
  info: Stats,
): Promise<SessionSummary | undefined> {
  const filePath = summary.filePath;
  if (
    !filePath ||
    isSubagentSession(live) ||
    live.cwd !== header.cwd ||
    live.createdAt !== header.timestamp ||
    (live.filePath !== undefined && live.filePath !== filePath)
  )
    return undefined;

  const boundary = { ...header, fileSize: info.size, stamp: fileStamp(info) };
  const delegation = delegationFold(header.id);
  try {
    const valid = await streamEntries(filePath, boundary, (entry) => {
      delegation.add(entry);
    });
    if (!valid) return undefined;
    const current = readSessionHeader(filePath);
    if (
      !current ||
      current.header.id !== header.id ||
      current.header.cwd !== header.cwd ||
      current.header.timestamp !== header.timestamp ||
      current.header.parentSession !== header.parentSession ||
      (fileStamp(current.info) !== boundary.stamp &&
        !fileGrowth(boundary, current.info))
    )
      return undefined;
    return {
      ...summary,
      modifiedAt: info.mtime.toISOString(),
      fileSize: info.size,
      ...delegation.finish(),
    };
  } catch {
    return undefined;
  }
}

/**
 * What the context holds right after a compaction: Pi's own context build at
 * that entry, estimated the way Pi estimates it. Entries before a compaction
 * never change, so one answer per entry is cached for the life of the process.
 */
const compactionTokens = new Map<string, number>();

function contextTokensAt(
  sessionId: string,
  entries: readonly SessionEntry[],
  entryId: string,
): number | undefined {
  const key = `${sessionId}\0${entryId}`;
  const cached = compactionTokens.get(key);
  if (cached !== undefined) return cached;
  try {
    const context = buildSessionContext(
      [...entries],
      resolveSnapshotEntryId(entries, entryId),
    );
    const total = context.messages.reduce(
      (sum, message) => sum + estimateTokens(message),
      0,
    );
    compactionTokens.set(key, total);
    return total;
  } catch {
    // A branch the entry no longer belongs to: no estimate, no card number.
    return undefined;
  }
}

export type PiSessionCatalog = SessionCatalog & {
  /** Cancel speculative work and drain any reads already shared with callers. */
  dispose(): Promise<void>;
  /** File path for a known id; scans the store when the id is not cached. */
  pathOf(id: string): Promise<string | undefined>;
  /** Remember a file this process created so it is readable before the next scan. */
  remember(id: string, filePath: string): void;
  /** Live Pi writes through its own manager rather than the catalog. */
  invalidateInventory(): void;
};

/**
 * Where Pi's own `SessionManager.create(cwd)` would store a new session for
 * this agent directory. The SDK derives that from `PI_CODING_AGENT_DIR` and
 * does not export the encoding, so it is mirrored here and checked against the
 * bundled Pi in session-files.test.ts; the runtime passes it so the agent
 * directory it was given, not the environment, decides where sessions land.
 */
export function defaultSessionDir(agentDir: string, cwd: string): string {
  const encoded = resolve(cwd)
    .replace(/^[/\\]/, "")
    .replace(/[/\\:]/g, "-");
  return join(resolve(agentDir), "sessions", `--${encoded}--`);
}

export function createPiSessionCatalog(options: {
  agentDir: string;
  /** Only a long-lived owner should opt into background reads. */
  warmStarred?: boolean;
}): PiSessionCatalog {
  const sessionsDir = join(options.agentDir, "sessions");
  const paths = new Map<string, string>();
  // Compact metadata only, one revision per inventoried file. A fixed-size
  // cache thrashes when complete discovery and filtering traverse a larger
  // archive; prune deleted files at inventory instead of evicting unchanged rows.
  // A null row records only that this revision cannot contain a star.
  const rows = new Map<string, { stamp: string; row: SessionRow | null }>();

  const pendingRows = new Map<string, Promise<RowRead>>();

  /** One revision's EOF pass: its classification, and the row it caches. */
  function readMetadata(filePath: string, header: Header) {
    // A direct page loads its sidebar and exact admission check concurrently.
    // They can share this one revision's EOF pass without retaining its body.
    const key = `${filePath}\0${header.stamp}`;
    const pending = pendingRows.get(key);
    if (pending) return pending;
    const read = streamRowMetadata(filePath, header)
      .then(async (streamed) => {
        if (!streamed) return undefined;
        // A competing publication can be older or newer. Check the file
        // again if the cache slot changed while the EOF stat was pending.
        for (;;) {
          const cached = rows.get(filePath);
          const info = await stat(filePath);
          if (fileStamp(info) !== header.stamp) return fileGrowth(header, info);
          if (rows.get(filePath) === cached) break;
        }
        const { metadata, classification } = streamed;
        // V8 slices can pin the whole prompt. Copy only the bounded preview,
        // preserving every JS code unit, including unpaired surrogates.
        metadata.firstMessage = Buffer.from(
          metadata.firstMessage,
          "utf16le",
        ).toString("utf16le");
        const row = {
          summary: {
            id: header.id,
            cwd: header.cwd,
            createdAt: header.timestamp,
            modifiedAt: header.modifiedAt,
            fileSize: header.fileSize,
            filePath,
            ...classification,
            ...(metadata.name ? { name: metadata.name } : {}),
          },
          metadata,
        };
        rows.set(filePath, { stamp: header.stamp, row });
        return row;
      })
      .finally(() => pendingRows.delete(key));
    pendingRows.set(key, read);
    return read;
  }

  // Starred requests can join a full row read, but exact admission must
  // never join a probe that can return without classifying the file.
  const pendingStars = new Map<string, Promise<RowRead>>();

  function readStarCandidate(filePath: string, header: Header) {
    const key = `${filePath}\0${header.stamp}`;
    const pending = pendingRows.get(key) ?? pendingStars.get(key);
    if (pending) return pending;
    const cached = rows.get(filePath);
    const read = mayContainStar(filePath)
      .then(async (possible) => {
        // An independent exact read may already have finished during the probe.
        if (possible) return classifyFile(header, filePath, "starred-required");
        // Never downgrade a full row published while we were scanning.
        if (
          fileStamp(await stat(filePath)) === header.stamp &&
          rows.get(filePath) === cached
        )
          rows.set(filePath, { stamp: header.stamp, row: null });
        return undefined;
      })
      .finally(() => pendingStars.delete(key));
    pendingStars.set(key, read);
    return read;
  }

  // Pi and web-pi only append to a session file or replace it whole, and
  // Pi's in-place migration keeps a header's identity, so a header parsed
  // once stays right while its file keeps its inode.
  let parsed = new Map<string, ParsedHeader>();
  let pendingInventory: ReturnType<typeof readInventory> | undefined;

  function invalidateInventory() {
    pendingInventory = undefined;
  }

  function remember(id: string, filePath: string) {
    invalidateInventory();
    paths.set(id, filePath);
  }

  function inventory() {
    // A cold direct link discovers its sidebar and session path concurrently.
    // Share that scan, but enumerate again once it settles to see external edits.
    if (pendingInventory) return pendingInventory;
    const scan = readInventory(
      (): boolean => pendingInventory === scan,
    ).finally(() => {
      if (pendingInventory === scan) pendingInventory = undefined;
    });
    pendingInventory = scan;
    return scan;
  }

  async function readInventory(
    current: () => boolean,
  ): Promise<{ header: Header; summary: SessionSummary }[]> {
    const files: { header: Header; summary: SessionSummary }[] = [];
    // parentSession is a path; the sidebar needs the id it belongs to, and
    // only this scan knows both.
    const idByPath = new Map<string, string>();
    const parents = new Map<string, string>();
    let folders: string[] = [];
    try {
      folders = await readdir(sessionsDir);
    } catch {
      return files;
    }
    const listed = await Promise.all(
      folders.map(async (folder) => {
        const dir = join(sessionsDir, folder);
        try {
          return (await readdir(dir))
            .filter((name) => name.endsWith(".jsonl"))
            .map((name) => join(dir, name));
        } catch {
          return [];
        }
      }),
    );
    const found = listed.flat();
    // A refresh stats every file asynchronously and reads a header only for
    // a new or replaced file, so a large store does not block the event loop.
    const stats = await Promise.all(
      found.map((filePath) => stat(filePath).catch(() => undefined)),
    );
    // A pre-write scan may finish for its original readers, but must never
    // publish stale paths, headers or evictions over the post-write scan.
    const publish = current();
    const seen = new Map<string, ParsedHeader>();
    for (const [index, filePath] of found.entries()) {
      try {
        let info = stats[index];
        if (!info) continue;
        let known = parsed.get(filePath);
        if (known?.dev !== info.dev || known.ino !== info.ino) {
          const read = readSessionHeader(filePath);
          if (!read) continue;
          info = read.info;
          known = { dev: info.dev, ino: info.ino, header: read.header };
        }
        seen.set(filePath, known);
        const header = headerOf(known.header, info);
        if (publish) paths.set(header.id, filePath);
        idByPath.set(pathKey(filePath), header.id);
        if (header.parentSession !== undefined) {
          parents.set(header.id, pathKey(header.parentSession));
        }
        files.push({
          header,
          summary: {
            id: header.id,
            cwd: header.cwd,
            createdAt: header.timestamp,
            modifiedAt: header.modifiedAt,
            fileSize: header.fileSize,
            filePath,
          },
        });
      } catch {
        // Unreadable or concurrently removed files are left out.
      }
    }
    if (publish) {
      parsed = seen;
      for (const filePath of rows.keys()) {
        if (!seen.has(filePath)) rows.delete(filePath);
      }
    }
    return files.map(({ header, summary }) => {
      const parentId = idByPath.get(parents.get(summary.id) ?? "");
      return {
        header,
        summary: parentId === undefined ? summary : { ...summary, parentId },
      };
    });
  }

  async function classifyFile(
    header: Header,
    filePath: string,
    mode: "exact" | "starred-required" | "starred-candidate" = "exact",
  ): Promise<RowRead> {
    try {
      const cached = rows.get(filePath);
      if (
        cached?.stamp === header.stamp &&
        cached.row?.summary.id === header.id
      ) {
        // Starred discovery is a read of the inventoried revisions. Exact
        // admission and adaptive candidates still revalidate at point of use.
        if (mode !== "exact") return cached.row;
        const info = await stat(filePath);
        return fileStamp(info) === header.stamp
          ? cached.row
          : fileGrowth(header, info);
      }
      if (mode === "starred-candidate" && header.fileSize >= 64 * 1024) {
        if (cached?.stamp === header.stamp && cached.row === null)
          return undefined;
        return await readStarCandidate(filePath, header);
      }
      return await readMetadata(filePath, header);
    } catch {
      return undefined;
    }
  }

  // Reuse the first ordinary root inventory, not a second listing or an
  // ongoing queue. Foreground reads never wait for the grace period or a
  // worker slot. A filter takes over the remaining files at its normal pace.
  let warmState: "ready" | "scheduled" | "stopped" = options.warmStarred
    ? "ready"
    : "stopped";
  let timer: NodeJS.Timeout | undefined;
  let warming: Promise<void> | undefined;
  let readers = 0;
  let idle: PromiseWithResolvers<undefined> | undefined;

  function foreground<Args extends unknown[], Result>(
    read: (...args: Args) => Promise<Result>,
  ) {
    if (!options.warmStarred) return read;
    return async (...args: Args) => {
      readers++;
      try {
        return await read(...args);
      } finally {
        if (--readers === 0) {
          idle?.resolve(undefined);
          idle = undefined;
        }
      }
    };
  }

  function stopWarming() {
    warmState = "stopped";
    clearTimeout(timer);
    timer = undefined;
    idle?.resolve(undefined);
  }

  function scheduleWarmup(files: Awaited<ReturnType<typeof inventory>>) {
    if (warmState !== "ready") return;
    warmState = "scheduled";
    const pending = files.values();
    async function worker() {
      for (const { header, summary } of pending) {
        while (readers && warmState !== "stopped")
          await (idle ??= Promise.withResolvers<undefined>()).promise;
        if (warmState === "stopped") return;
        if (summary.filePath)
          await classifyFile(header, summary.filePath, "starred-candidate");
      }
    }
    timer = setTimeout(() => {
      timer = undefined;
      warming = Promise.allSettled([worker(), worker()]).then(() => {
        warmState = "stopped";
        warming = undefined;
      });
    }, 1000).unref();
  }

  async function pathOf(id: string): Promise<string | undefined> {
    if (!isSessionId(id)) return undefined;
    if (paths.has(id)) return paths.get(id);
    const files = await inventory();
    // An invalidated listing does not populate paths. A concurrent cold
    // admission still needs to check the file it found, not infer absence.
    return (
      paths.get(id) ??
      files.findLast(({ header }) => header.id === id)?.summary.filePath
    );
  }

  async function classification(
    id: string,
  ): ReturnType<SessionCatalog["classification"]> {
    const filePath = await pathOf(id);
    if (!filePath) return { kind: "missing" };
    try {
      await stat(filePath);
    } catch (error) {
      return error instanceof Error &&
        "code" in error &&
        error.code === "ENOENT"
        ? { kind: "missing" }
        : { kind: "unavailable" };
    }
    const header = readHeader(filePath);
    if (!header || header.id !== id) return { kind: "unavailable" };
    const row = await classifyFile(header, filePath);
    return row && "summary" in row
      ? { kind: "classified", summary: row.summary }
      : { kind: "unavailable" };
  }

  /** The file behind an id, or a "Session not found" error for callers that write. */
  async function fileOf(id: string): Promise<string> {
    const filePath = await pathOf(id);
    if (!filePath) throw new Error("Session not found");
    return filePath;
  }

  async function openManager(id: string): Promise<SessionManager> {
    const filePath = await fileOf(id);
    return SessionManager.open(filePath, dirname(filePath));
  }

  async function openSelection(id: string, entryId?: string) {
    const filePath = await fileOf(id);
    const manager = SessionManager.open(filePath, dirname(filePath));
    const selectedId =
      entryId === undefined
        ? undefined
        : resolveSnapshotEntryId(manager.getEntries(), entryId);
    return { filePath, manager, selectedId };
  }

  function savedRead(
    filePath: string,
    snapshot: NonNullable<Awaited<ReturnType<typeof readSessionSnapshot>>>,
  ): SessionRead {
    const { header, name, entries } = snapshot;
    const delegation = delegationFold(header.id);
    for (const entry of entries) delegation.add(entry);
    return {
      summary: {
        id: header.id,
        cwd: header.cwd,
        ...(name ? { name } : {}),
        createdAt: header.timestamp,
        modifiedAt: snapshot.modifiedAt,
        fileSize: snapshot.fileSize,
        filePath,
        ...delegation.finish(),
      },
      branch: snapshot.branch,
      entries,
      leafId: snapshot.leafId,
      revision: snapshot.revision,
    };
  }

  return {
    async dispose() {
      stopWarming();
      await warming;
    },
    list: foreground(async () => {
      return (await inventory()).map((file) => file.summary);
    }),
    classification: foreground(classification),
    discover: foreground(async (options) => {
      if (options.starredOnly && warmState !== "stopped") stopWarming();
      const files = await inventory();
      const bySummary = new Map(
        files.map((file) => [file.summary, file.header]),
      );
      const runtime = new Map(
        options.runtime.map((summary) => [summary.id, summary]),
      );
      const unflushed: SessionSummary[] = [];
      const known = new Map<string, SessionSummary>();
      const duplicates = new Set<string>();
      for (const { summary } of files) {
        if (known.has(summary.id)) duplicates.add(summary.id);
        known.set(summary.id, summary);
      }
      const candidateRows = options.starredOnly
        ? new Map<string, SessionRow>()
        : undefined;
      for (const summary of options.runtime) {
        if (
          !known.has(summary.id) &&
          (await classification(summary.id)).kind === "missing"
        ) {
          unflushed.push(
            isSubagentSession(summary)
              ? { ...summary, live: false, running: false }
              : summary,
          );
        }
      }
      const discovery = await discoverSessionRoots(
        files.map((file) => file.summary),
        async (summary) => {
          const header = bySummary.get(summary);
          if (!header || !summary.filePath) return undefined;
          const live = runtime.get(summary.id);
          // Runtime stars may not be flushed. Keep every copy of a duplicate
          // identity for the existing inventory-order and ownership rules.
          const row = await classifyFile(
            header,
            summary.filePath,
            !options.starredOnly
              ? "exact"
              : live || duplicates.has(summary.id)
                ? "starred-required"
                : "starred-candidate",
          );
          if (!row) return undefined;
          let classified: SessionSummary | undefined;
          if ("growth" in row) {
            if (
              !live ||
              options.starredOnly ||
              options.parentId !== undefined ||
              duplicates.has(summary.id)
            )
              return undefined;
            classified = await growingSummary(
              summary,
              live,
              header,
              row.growth,
            );
            if (!classified) return undefined;
          } else {
            // Match pathOf(id), regardless of the order concurrent reads finish.
            if (candidateRows && known.get(summary.id) === summary)
              candidateRows.set(summary.id, row);
            classified = { ...summary, ...row.summary };
          }
          return live && !isSubagentSession(classified)
            ? {
                ...classified,
                live: true,
                lastUserAt: live.lastUserAt,
                running: live.running ?? false,
              }
            : classified;
        },
        options,
        unflushed,
      );
      if (!options.starredOnly && options.parentId === undefined)
        scheduleWarmup(files);
      return candidateRows ? { ...discovery, rows: candidateRows } : discovery;
    }),
    pathOf,
    contextTokensAt,
    resolveEntryId: resolveSnapshotEntryId,
    remember,
    invalidateInventory,

    async folder(id) {
      const filePath = await pathOf(id);
      if (!filePath) return undefined;
      const header = readHeader(filePath);
      return header?.id === id ? header.cwd : undefined;
    },

    read: foreground(async (id, leafId) => {
      const filePath = await pathOf(id);
      if (!filePath) return undefined;
      const snapshot = await readSessionSnapshot(filePath, leafId).catch(
        (error: unknown) => {
          if (isFileReadError(error)) return undefined;
          throw error;
        },
      );
      if (!snapshot || snapshot.header.id !== id) return undefined;
      return savedRead(filePath, snapshot);
    }),

    readSaved: foreground(async (id, revision) => {
      const filePath = await pathOf(id);
      if (!filePath) return { kind: "unavailable" };
      const info = await stat(filePath).catch((error: unknown) => {
        if (isFileReadError(error)) return undefined;
        throw error;
      });
      if (!info) return { kind: "unavailable" };
      const checked = snapshotRevision(info);
      if (checked === revision) return { kind: "unchanged" };
      // The observation path rejects malformed files rather than repairing or
      // publishing the tolerant reader's potentially truncated transcript.
      const snapshot = await readSessionSnapshot(
        filePath,
        undefined,
        true,
      ).catch(() => undefined);
      if (!snapshot || snapshot.header.id !== id)
        return { kind: "unavailable", revision: checked };
      return {
        kind: "changed",
        revision: snapshot.revision,
        snapshot: savedRead(filePath, snapshot),
      };
    }),

    rowMetadata: foreground(async (id) => {
      const filePath = await pathOf(id);
      if (!filePath) return undefined;
      // Pi remembers the path of a session it has not flushed yet; the row is
      // simply not on disk, which is not an error.
      const info = await stat(filePath).catch((error: unknown) => {
        if (isFileReadError(error)) return undefined;
        throw error;
      });
      if (!info) return undefined;
      const stamp = fileStamp(info);
      const cached = rows.get(filePath);
      if (cached?.stamp === stamp && cached.row?.summary.id === id)
        return cached.row;
      const header = readHeader(filePath);
      if (!header || header.id !== id) return undefined;
      const row = await readMetadata(filePath, header).catch(
        (error: unknown) => {
          if (isFileReadError(error)) return undefined;
          throw error;
        },
      );
      return row && "summary" in row ? row : undefined;
    }),

    async rename(id, name) {
      (await openManager(id)).appendSessionInfo(name);
      invalidateInventory();
    },

    async remove(id) {
      removeSessionFile(await fileOf(id));
      invalidateInventory();
      paths.delete(id);
    },

    async setStar(id, targetId, starred) {
      const { manager, selectedId } = await openSelection(id, targetId);
      const target = starTarget(manager.getEntry(selectedId ?? targetId));
      manager.appendCustomEntry(STAR_TYPE, { targetId: target.id, starred });
      invalidateInventory();
      return target.id;
    },

    async fork(id, entryId) {
      const { manager, selectedId } = await openSelection(id, entryId);
      const { leafId, draft } = forkPoint(
        manager.getEntry(selectedId ?? entryId),
      );
      const forked = branchToNewFile(manager, leafId);
      remember(forked.id, forked.file);
      return { id: forked.id, ...draft };
    },

    async clone(id, leafId) {
      const { manager, selectedId } = await openSelection(id, leafId);
      const leaf = selectedId ?? manager.getLeafId();
      if (leaf === null) throw new Error("Cannot clone an empty session");
      const cloned = branchToNewFile(manager, leaf);
      remember(cloned.id, cloned.file);
      return cloned.id;
    },

    async rewind(id, entryId) {
      const { filePath, selectedId } = await openSelection(id, entryId);
      const draft = rewindSessionFile(filePath, selectedId ?? entryId);
      invalidateInventory();
      return draft;
    },
  };
}
