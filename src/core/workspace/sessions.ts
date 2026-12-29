import { hasProcessDialog } from "@core/composer";
import { processBadge } from "@core/processes";
import { conversationBranches } from "@core/conversation-branches";
import { conversationRail, hasBranches } from "@core/conversation-rail";
import { sessionActivity } from "@core/session-activity";
import { contextUsage, type ContextUsage } from "@core/context-usage";
import { isThinkingLevel } from "@core/models";
import { sameModel } from "@core/model-settings";
import type {
  EditableMessage,
  LiveSnapshot,
  ModelListing,
  RuntimeEvent,
  SessionRead,
} from "@core/ports";
import {
  branchTo,
  isBusy,
  lastAssistantText,
  readStars,
  rowMetadata,
  sessionStats,
  sessionUsage,
  type SessionStats,
} from "@core/session-entries";
import {
  isSubagentSession,
  recentProjects,
  stopsInTime,
  sessionTitle,
  type SessionRow,
  type SessionSummary,
} from "@core/sessions";
import {
  sessionTree,
  sessionTreePage,
  type SessionTreePageOptions,
} from "@core/session-tree";
import {
  assistantItem,
  deferThinking,
  projectTranscript,
  projectPage,
  type TranscriptItem,
} from "@core/transcript";
import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import type { Shared } from "./deps.ts";
import type {
  SavedObservationOptions,
  SavedSessionUpdate,
  SessionView,
  SidebarView,
  ViewOptions,
} from "./views.ts";

// Persisted sessions: the sidebar, one session's page, and the edits Pi's
// SessionManager writes for us (rename, star, fork, clone, rewind).

export function sessionUseCases({
  deps,
  decorate,
  withRuntime,
  projectDecorator,
  entriesOf,
  savedRead,
  heldRuntime,
  modelsFor,
  openRuntime,
  refreshRoots,
  requireFolder,
  requireWritableSession,
  ownedRuntime,
  cwdOf,
  serialised,
}: Shared) {
  const activity = sessionActivity(deps.activity);
  deps.runtime.subscribeAll((event) => {
    if (event.type === "finished" && !event.stopping)
      activity.changed(event.sessionId, true);
    else if (event.type === "started") activity.changed(event.sessionId, false);
  });

  function liveView(
    snapshot: LiveSnapshot,
    summary: SessionSummary,
    models: ModelListing,
    options: ViewOptions,
  ): SessionView {
    // Settlement moves the boundary, so canonical history and the live tail
    // always come from the same snapshot and never overlap.
    const settledBranch = snapshot.branch.slice(0, snapshot.turnStart);
    const page = projectPage(settledBranch, options);
    deferThinking(page.items);
    const turn = projectTranscript(snapshot.branch.slice(snapshot.turnStart), {
      deferToolOutput: options.deferToolOutput,
    });
    // A long run is mostly reasoning too. The partial message has no entry
    // to fetch its reasoning from, so only finished messages are deferred.
    deferThinking(turn.items);
    if (snapshot.partial) {
      turn.items.push(
        assistantItem("partial", snapshot.partial, {
          ...(snapshot.partialArguments === undefined
            ? {}
            : { partialArguments: snapshot.partialArguments }),
        }),
      );
    }
    if (snapshot.bash) {
      turn.items.push({
        kind: "bash",
        entryId: "bash-pending",
        command: snapshot.bash.command,
        output: snapshot.bash.output,
        exitCode: null,
        cancelled: false,
        truncated: false,
        excluded: false,
        pending: true,
        timestamp: new Date().toISOString(),
      });
    }
    const { status } = snapshot;
    const starred = readStars(snapshot.entries);
    const branched = hasBranches(snapshot.entries);
    const leafId = snapshot.branch.at(-1)?.id ?? null;
    const reported = status.contextTokens;
    const fallback = turn.lastContextTokens ?? page.lastContextTokens;
    fillCompactions(summary.id, snapshot.entries, [
      ...page.items,
      ...turn.items,
    ]);
    return {
      summary,
      title: sessionTitle(summary, rowMetadata(snapshot.entries, summary)),
      liveRecovery: {
        leaf: leafId,
        contentLeaf: turn.contentLeaf ?? page.contentLeaf,
      },
      items: page.items,
      hasMore: page.hasMore,
      ...(page.nextId === undefined ? {} : { nextId: page.nextId }),
      ...(page.oldestId === undefined ? {} : { oldestId: page.oldestId }),
      ...(options.leaf === undefined ? {} : { leaf: options.leaf }),
      turn: turn.items,
      settledCursor: settledBranch.at(-1)?.id ?? "",
      resetTranscript: page.reset,
      status,
      tokens: sessionUsage(snapshot.entries).tokens,
      usage: contextUsage({
        tokens: reported ?? fallback,
        contextWindow: status.model?.contextWindow,
        estimated:
          reported === null ? fallback !== null : status.contextTokensEstimated,
        warnTokens: deps.webSettings.get().warnTokens,
      }),
      models: models.models,
      modelWarnings: models.warnings,
      starred,
      otherBranch:
        options.leaf !== undefined && options.leaf !== (leafId ?? undefined),
      rail: conversationRail(snapshot.entries, leafId, starred, branched),
      branched,
    };
  }

  /** The post-compaction estimate every compaction card on the page shows. */
  function fillCompactions(
    id: string,
    entries: readonly SessionEntry[],
    items: readonly TranscriptItem[],
  ): void {
    for (const item of items) {
      if (item.kind !== "compaction") continue;
      const after = deps.sessions.contextTokensAt(id, entries, item.entryId);
      if (after !== undefined) item.tokensAfter = after;
    }
  }

  async function storedView(
    stored: SessionRead,
    summary: SessionSummary,
    options: ViewOptions,
    enrichModels = true,
  ): Promise<SessionView> {
    const page = projectPage(stored.branch, options);
    const starred = readStars(stored.entries);
    const branched = hasBranches(stored.entries);
    const leafId = stored.branch.at(-1)?.id ?? null;
    deferThinking(page.items);
    fillCompactions(stored.summary.id, stored.entries, page.items);
    const readOnly =
      isSubagentSession(summary) ||
      options.before !== undefined ||
      !enrichModels;
    const listing = readOnly
      ? { models: [], warnings: [] }
      : await modelsFor(stored.summary.cwd, stored.summary.id);
    const { lastModel } = page;
    // The full catalog overlays these same scoped options. Ask for it only
    // when the saved choice is outside the cycling scope (or listing failed).
    const model =
      !readOnly && lastModel
        ? (listing.models.find((option) => sameModel(option, lastModel)) ??
          (
            await deps.models
              .listAvailable(stored.summary.cwd, stored.summary.id)
              .catch(() => [])
          ).find((option) => sameModel(option, lastModel)))
        : undefined;
    return {
      summary,
      title: sessionTitle(summary, rowMetadata(stored.entries, summary)),
      ...(summary.live
        ? {
            liveRecovery: { leaf: leafId, contentLeaf: page.contentLeaf },
          }
        : {}),
      ...(stored.revision === undefined || summary.live
        ? {}
        : {
            savedObservation: {
              revision: stored.revision,
              leaf: leafId,
              contentLeaf: page.contentLeaf,
            },
          }),
      items: page.items,
      hasMore: page.hasMore,
      ...(page.nextId === undefined ? {} : { nextId: page.nextId }),
      ...(page.oldestId === undefined ? {} : { oldestId: page.oldestId }),
      ...(options.leaf === undefined ? {} : { leaf: options.leaf }),
      turn: [],
      settledCursor: stored.branch.at(-1)?.id ?? "",
      resetTranscript: page.reset,
      status: null,
      tokens: sessionUsage(stored.entries).tokens,
      // pi-web reads context usage off the running agent, so a session
      // nothing is attached to shows no gauge, no warning tint on the
      // compact button, and no context rows in the stats popover. Without a
      // window there is nothing to measure against, which says exactly that.
      usage: contextUsage({ tokens: null, contextWindow: null }),
      models: listing.models,
      ...(model === undefined ? {} : { model }),
      ...(model
        ? {
            thinking: await deps.models.resolveThinking(
              stored.summary.cwd,
              model,
              page.lastThinking !== null && isThinkingLevel(page.lastThinking)
                ? page.lastThinking
                : undefined,
              true,
              stored.summary.id,
            ),
          }
        : {}),
      modelWarnings: listing.warnings,
      starred,
      otherBranch: options.leaf !== undefined && options.leaf !== stored.leafId,
      rail: conversationRail(stored.entries, leafId, starred, branched),
      branched,
    };
  }

  function resolveViewOptions(
    entries: readonly SessionEntry[],
    options: ViewOptions,
  ): ViewOptions {
    const resolved = { ...options };
    if (options.window)
      resolved.window = {
        ...options.window,
        anchor: deps.sessions.resolveEntryId(entries, options.window.anchor),
      };
    for (const key of ["leaf", "before", "through"] as const) {
      const entryId = options[key];
      if (entryId !== undefined)
        resolved[key] = deps.sessions.resolveEntryId(entries, entryId);
    }
    // `after` is also a DOM reconciliation cursor. Migrated IDs must trigger
    // the existing whole-transcript reset, not leave old element IDs mounted.
    return resolved;
  }

  async function viewSession(
    id: string,
    options: ViewOptions = {},
  ): Promise<SessionView | undefined> {
    // Capture before reading or enriching: a later completion is not part of
    // this delivery and must not be acknowledged by it.
    const version = activity.version(id);
    const view = await readSession(id, options);
    if (view && !view.otherBranch && version !== undefined)
      view.activityVersion = version;
    return view;
  }

  async function readSession(
    id: string,
    options: ViewOptions,
  ): Promise<SessionView | undefined> {
    // A running session owns its file, so even another branch of it is read
    // from the runtime: the file on disk may be a flush behind.
    const live = await ownedRuntime(id);
    if (live) {
      const snapshot = live.snapshot();
      const resolved = resolveViewOptions(snapshot.entries, options);
      const leafId = snapshot.branch.at(-1)?.id ?? null;
      const requestedLeaf = resolved.leaf;
      const alternate = requestedLeaf !== undefined && requestedLeaf !== leafId;
      // Only delivery views own the captured batch; selector/metadata reads
      // must leave it for a renderer that includes notices and composer text.
      // Consume before enrichment can await a newer batch.
      if (!alternate && options.consumePending) live.takePending();
      const [summary] = await decorate(
        [snapshot.summary],
        new Map([[id, snapshot]]),
      );
      if (!summary) return undefined;
      if (alternate) {
        // Another branch of a running session: read-only, but still from the
        // runtime's entries rather than from a file it has yet to flush.
        return storedView(
          {
            summary: snapshot.summary,
            branch: branchTo(snapshot.entries, requestedLeaf),
            entries: snapshot.entries,
            leafId,
          },
          summary,
          resolved,
        );
      }
      const view = liveView(
        snapshot,
        summary,
        await modelsFor(summary.cwd, id),
        resolved,
      );
      const badge =
        options.before === undefined && processBadge(snapshot.status);
      if (badge && hasProcessDialog(live.commands()))
        view.status = { ...snapshot.status, processBadge: badge };
      return view;
    }
    const stored = (await savedRead(id))?.read;
    if (!stored) return undefined;
    const [summary] = await decorate([stored.summary]);
    if (!summary) return undefined;
    const resolved = resolveViewOptions(stored.entries, options);
    // Paging pins the rendered tip, even on the default branch. Never change
    // the cached branch when another tab is reading a different leaf.
    const selected =
      resolved.leaf === undefined || resolved.leaf === stored.leafId
        ? stored
        : { ...stored, branch: branchTo(stored.entries, resolved.leaf) };
    return storedView(selected, summary, resolved);
  }

  async function savedOwned(id: string): Promise<boolean> {
    // Only a potential handoff needs the persisted authority check. On the
    // ordinary unchanged polling path, readSaved must be the first file read.
    return (await ownedRuntime(id)) !== undefined;
  }

  async function observeSavedSession(
    id: string,
    observation: SavedObservationOptions,
  ): Promise<SavedSessionUpdate> {
    if (await savedOwned(id)) return { kind: "owned" };
    const read = await deps.sessions.readSaved(id, observation.revision);
    if (read.kind !== "changed") return read;
    const stored = read.snapshot;
    let leaf =
      observation.leaf === null
        ? null
        : deps.sessions.resolveEntryId(stored.entries, observation.leaf);
    if (leaf !== null && !stored.entries.some((entry) => entry.id === leaf))
      return { kind: "unavailable", revision: read.revision };
    const children = new Map<string | null, string[]>();
    for (const entry of stored.entries) {
      const siblings = children.get(entry.parentId) ?? [];
      siblings.push(entry.id);
      children.set(entry.parentId, siblings);
    }
    const visited = new Set<string>();
    for (;;) {
      const next = children.get(leaf) ?? [];
      // File order cannot identify the intended continuation at a fork.
      // Publish the shared path, but never guess between competing children.
      if (next.length !== 1) break;
      const child = next[0];
      if (child === undefined || visited.has(child))
        return { kind: "unavailable", revision: read.revision };
      visited.add(child);
      leaf = child;
    }
    const branch = branchTo(stored.entries, leaf);
    if (observation.contentLeaf !== null) {
      const contentLeaf = deps.sessions.resolveEntryId(
        stored.entries,
        observation.contentLeaf,
      );
      // Rewind preserves and reparents preferences, so a surviving metadata tip
      // does not prove that the content already displayed is still on this path.
      if (!branch.some((entry) => entry.id === contentLeaf))
        return { kind: "unavailable", revision: read.revision };
    }
    const options = resolveViewOptions(stored.entries, {
      deferToolOutput: observation.deferToolOutput,
      ...(leaf === null ? {} : { leaf }),
      ...(observation.through === undefined
        ? {}
        : { through: observation.through }),
    });
    const [summary] = await decorate([stored.summary], undefined, true);
    if (!summary) return { kind: "unavailable", revision: read.revision };
    if (!isSubagentSession(summary) && (await savedOwned(id)))
      return { kind: "owned" };
    try {
      const view = await storedView(
        { ...stored, branch },
        summary,
        options,
        false,
      );
      return { kind: "changed", view };
    } catch {
      // A transient rewrite must not replace the reader's loaded history with
      // a partial projection, including when its oldest loaded item vanished.
      return { kind: "unavailable", revision: read.revision };
    }
  }

  /**
   * Resolves once nothing writes the file, also when a stop was under way.
   * Delete and rewind go through here, so a stop that hangs fails them before
   * they touch a file the runtime may still write.
   */
  async function stop(id: string): Promise<void> {
    await requireWritableSession(id);
    const live = heldRuntime(id);
    if (live && !(await stopsInTime(live.stop())))
      throw new Error(
        "This session is still stopping. Try again once it has stopped.",
      );
  }

  /** A live session owns its file; only a stopped one is edited on disk. */
  async function setStar(
    id: string,
    targetId: string,
    starred: boolean,
  ): Promise<string> {
    await requireWritableSession(id);
    const live = deps.runtime.get(id);
    return live
      ? live.setStar(targetId, starred)
      : deps.sessions.setStar(id, targetId, starred);
  }

  /**
   * Runtime entries for a live session, which owns its file and may be a
   * flush ahead of it; disk metadata for everything else. Streaming the file
   * of a running session would re-read the whole thing after every turn.
   */
  async function row(id: string): Promise<SessionRow | undefined> {
    const snapshot = (await ownedRuntime(id))?.snapshot();
    const found = snapshot
      ? liveRow(snapshot)
      : await deps.sessions.rowMetadata(id);
    if (!found) return undefined;
    const [summary] = await decorate([found.summary]);
    return summary ? { summary, metadata: found.metadata } : undefined;
  }

  function liveRow(snapshot: LiveSnapshot): SessionRow {
    return {
      summary: snapshot.summary,
      metadata: rowMetadata(snapshot.entries, snapshot.summary),
    };
  }

  async function listedSessions(): Promise<SessionSummary[]> {
    const stored = await deps.sessions.list();
    const known = new Set(stored.map((session) => session.id));
    // Pi may not have written a new runtime's file yet.
    const unflushed = deps.runtime
      .live()
      .filter((live) => !known.has(live.id))
      .map((live) => live.snapshot().summary);
    return decorate([...stored, ...unflushed]);
  }

  return {
    viewSession,
    observeSavedSession,
    row,
    stop,
    setStar,

    /** A saved reader can be holding at a fork rather than following the file's last entry. */
    async branches(id: string, savedLeaf?: string) {
      await requireFolder(id);
      const snapshot = deps.runtime.get(id)?.snapshot();
      const read = snapshot ?? (await deps.sessions.read(id));
      if (!read) throw new Error("Conversation unavailable.");
      if (!hasBranches(read.entries)) return { rows: [], busy: false };
      let leaf = read.branch.at(-1)?.id ?? null;
      if (!snapshot && savedLeaf !== undefined)
        leaf = savedLeaf
          ? deps.sessions.resolveEntryId(read.entries, savedLeaf)
          : null;
      if (leaf !== null && !read.entries.some((entry) => entry.id === leaf))
        throw new Error("Conversation changed. Reload to see its branches.");
      return {
        rows: conversationBranches(read.entries, leaf),
        busy:
          snapshot !== undefined &&
          (isBusy(snapshot.status) || snapshot.status.compacting),
      };
    },

    async lastAssistantText(id: string): Promise<string | undefined> {
      // Read the complete active branch, not a page or the streaming partial.
      const read = await entriesOf(id);
      return read && lastAssistantText(read.branch);
    },

    /** Existing session-derived directory choices, fetched only on opening. */
    async projects() {
      return recentProjects(await listedSessions());
    },

    /** Certify root order adaptively; explicit child pages resolve all edges. */
    async sidebar(options: SessionTreePageOptions = {}): Promise<SidebarView> {
      const snapshots = new Map(
        deps.runtime.live().map((live) => [live.id, live.snapshot()]),
      );
      const discovery = await deps.sessions.discover({
        ...options,
        runtime: [...snapshots.values()].map((snapshot) =>
          withRuntime(snapshot.summary, snapshot),
        ),
      });
      const matchingRows = new Map<string, SessionRow>();
      function snapshotOf(summary: SessionSummary) {
        return isSubagentSession(summary)
          ? undefined
          : snapshots.get(summary.id);
      }
      if (options.starredOnly) {
        // Both folds count valid answers across branches, last write wins.
        for (const summary of discovery.summaries) {
          const stored = discovery.rows?.get(summary.id);
          const live = snapshotOf(stored?.summary ?? summary);
          const found = live ? liveRow(live) : stored;
          if (found && found.metadata.starCount > 0)
            matchingRows.set(summary.id, found);
        }
      }
      const summaries = options.starredOnly
        ? discovery.summaries.filter((summary) => matchingRows.has(summary.id))
        : discovery.summaries;
      const tree = sessionTree(
        summaries.map((summary) => withRuntime(summary, snapshotOf(summary))),
      );
      const visible: SessionRow[] = [];
      async function pageOf(
        pageOptions: SessionTreePageOptions,
      ): Promise<SidebarView> {
        const page = sessionTreePage(tree, pageOptions);
        const rows = await Promise.all(
          page.nodes.map(async (node) => {
            const { summary, children } = node;
            const live = snapshotOf(summary);
            const found =
              matchingRows.get(summary.id) ??
              (live
                ? liveRow(live)
                : await deps.sessions.rowMetadata(summary.id));
            if (!found) return undefined;
            const preload =
              children.length > 0 &&
              page.selectedPath.has(summary.id) &&
              summary.id !== options.selectedId;
            return {
              ...found,
              summary: { ...summary, ...found.summary },
              ...(children.length > 0 ? { childCount: children.length } : {}),
              ...(preload
                ? {
                    children: await pageOf({
                      parentId: summary.id,
                      ...(options.selectedId === undefined
                        ? {}
                        : { selectedId: options.selectedId }),
                    }),
                  }
                : {}),
            };
          }),
        );
        const readable = rows.filter((row) => row !== undefined);
        visible.push(...readable);
        return {
          rows: readable,
          ...(options.starredOnly ? { starredOnly: true } : {}),
          ...(pageOptions.parentId === undefined
            ? {}
            : { parentId: pageOptions.parentId }),
          ...(page.nextOffset === undefined
            ? {}
            : { nextOffset: page.nextOffset }),
        };
      }
      const view = await pageOf(options);
      if (
        options.starredOnly &&
        options.selectedId &&
        options.parentId === undefined &&
        !options.offset &&
        !tree.byId.has(options.selectedId)
      )
        view.excludedId = options.selectedId;
      // Resolve one batch for the whole visible tree, including pinned paths.
      const withProject = await projectDecorator(
        visible.map((row) => row.summary),
      );
      for (const row of visible) row.summary = withProject(row.summary);
      return view;
    },

    async sessionStats(id: string): Promise<
      | {
          summary: SessionSummary;
          stats: SessionStats;
          usage: ContextUsage;
        }
      | undefined
    > {
      // Two reads at most: the entries to aggregate, and the view that owns
      // the one context-usage number the whole page shows.
      const [stored, view] = await Promise.all([
        entriesOf(id),
        viewSession(id),
      ]);
      if (!stored || !view) return undefined;
      return {
        summary: view.summary,
        stats: sessionStats(stored.entries),
        usage: view.usage,
      };
    },

    /** The working folder of a session, for the file panel's root. */
    async sessionFolder(id: string): Promise<string | undefined> {
      const cwd = await cwdOf(id);
      return cwd === "" ? undefined : cwd;
    },

    /** A live session owns its file; only a stopped one is edited on disk. */
    async rename(id: string, name: string): Promise<void> {
      await requireWritableSession(id);
      const live = deps.runtime.get(id);
      if (live) live.setName(name);
      else await deps.sessions.rename(id, name);
    },

    async clearStars(id: string): Promise<void> {
      await requireWritableSession(id);
      const stored = await entriesOf(id);
      if (!stored) return;
      for (const targetId of readStars(stored.entries)) {
        await setStar(id, targetId, false);
      }
    },

    remove(id: string): Promise<void> {
      return serialised(id, async () => {
        await stop(id);
        await deps.sessions.remove(id);
        activity.changed(id, false);
        // It may have been the only session that made its folder readable.
        refreshRoots();
      });
    },

    async fork(
      id: string,
      entryId: string,
    ): Promise<{ id: string } & EditableMessage> {
      await requireFolder(id);
      return deps.sessions.fork(id, entryId);
    },

    async clone(id: string, leafId?: string): Promise<string> {
      await requireFolder(id);
      return deps.sessions.clone(id, leafId);
    },

    /** Shuts the runtime down first: nothing may append during the rewrite. */
    rewind(id: string, entryId: string): Promise<EditableMessage> {
      return serialised(id, async () => {
        await requireFolder(id);
        await stop(id);
        const draft = await deps.sessions.rewind(id, entryId);
        // Resume from the rewritten file, without submitting the recalled
        // draft. Not openRuntime: that would wait for this rewind itself.
        await deps.runtime.open({ sessionId: id });
        return draft;
      });
    },

    /** Moves the session's leaf, opening a runtime when there is none. */
    async navigateTree(
      id: string,
      targetId: string,
      mode?: "switch",
    ): Promise<string | undefined> {
      await requireFolder(id);
      const live = await openRuntime(id);
      if (mode !== "switch") return (await live.navigateTree(targetId)) ?? "";
      // A turn may have started or extended the selected tip since the panel opened.
      const { entries, status } = live.snapshot();
      if (isBusy(status) || status.compacting)
        throw new Error(
          "Wait for the current operation to finish before switching branches.",
        );
      const target = deps.sessions.resolveEntryId(entries, targetId);
      if (
        !hasBranches(entries) ||
        !entries.some((entry) => entry.id === target) ||
        entries.some((entry) => entry.parentId === target)
      )
        throw new Error(
          "Conversation changed. Reopen Branches to choose again.",
        );
      // A move with no editor text must not replace the session's unsent draft.
      return live.navigateTree(target, "switch");
    },

    unreadActivity: activity.snapshot,
    acknowledgeActivity: activity.acknowledge,
    subscribeActivity: activity.subscribe,

    /** Every session's lifecycle, for the sidebar's one shared stream. */
    subscribeSessions(listener: (event: RuntimeEvent) => void): () => void {
      return deps.runtime.subscribeAll(listener);
    },
  };
}
