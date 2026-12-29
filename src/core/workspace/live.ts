import { extractSessionProcesses, processBadge } from "@core/processes";
import {
  attachmentLimitError,
  hasProcessDialog,
  type SlashCommand,
} from "@core/composer";
import type { DialogAnswer } from "@core/extension-ui";
import type { StartupChoice } from "@core/models";
import { FileAccessError, isBashOutputPath } from "@core/path-access";
import type {
  ImageAttachment,
  FileUpload,
  LiveEvent,
  PromptInput,
  PushSubscription,
  PushPresence,
  ThinkingLevel,
  ToolView,
} from "@core/ports";
import {
  type ContentPart,
  contentParts,
  projectTranscript,
  type ToolCallView,
} from "@core/transcript";
import { unavailableFolderMessage } from "@core/workspaces";
import { branchTo } from "@core/session-entries";
import {
  recallSkillPrompts,
  type QueueRecall,
  type SkillPrompt,
} from "@core/skill-prompt";
import { isSubagentSession } from "@core/sessions";
import { delegationFold } from "@core/session-delegation";
import type { Shared } from "./deps.ts";

// The running agent: starting, prompting, stopping and steering a live
// session, and what only its entries can answer (images, thinking, a tool
// call's full result, a shell capture).

/** A name worth showing: a blank one is the same as none. */
function nonEmpty(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed === undefined || trimmed === "" ? undefined : trimmed;
}

export function liveUseCases({
  deps,
  entriesOf,
  folderAvailable,
  openRuntime,
  refreshRoots,
  requireFolder,
  requireWritableSession,
  slashMenu,
}: Shared) {
  /**
   * Eligible root completions ask the notifier for the global away allowance.
   * The worker always displays received pushes; suppression happens before send.
   */
  deps.runtime.subscribeAll((event) => {
    if (event.type !== "completed") return;
    const snapshot = deps.runtime.get(event.sessionId)?.snapshot();
    if (!snapshot || snapshot.summary.id !== event.sessionId) return;
    const origin = delegationFold(event.sessionId);
    for (const entry of snapshot.entries) origin.add(entry);
    if (isSubagentSession(snapshot.summary) || origin.finish().inspectionOnly)
      return;
    // Admission must precede any await: return cannot cancel an unseen completion.
    void deps.push
      .send({
        title: nonEmpty(snapshot.summary.name) ?? "Session complete",
        body: "Task finished.",
        url: `/sessions/${event.sessionId}`,
        tag: `web-pi:session-complete:${event.sessionId}`,
      })
      .catch(() => {
        // Push is best effort: a failing subscription must not break a turn.
      });
  });

  async function requireBashOutput(id: string, path: string): Promise<void> {
    if (!isBashOutputPath(deps.tmpdir, path)) {
      throw new FileAccessError("Not a shell output file", 403);
    }
    const stored = await entriesOf(id);
    const referenced = stored?.entries.some(
      (entry) =>
        entry.type === "message" &&
        entry.message.role === "bashExecution" &&
        entry.message.fullOutputPath === path,
    );
    if (!referenced) {
      throw new FileAccessError("This session did not produce that file", 403);
    }
  }

  /** The content parts of one entry, whichever kind of message it holds. */
  async function entryContent(
    id: string,
    entryId: string,
  ): Promise<ContentPart[]> {
    const stored = await entriesOf(id);
    if (!stored) return [];
    const targetId = deps.sessions.resolveEntryId(stored.entries, entryId);
    const entry = stored.entries.find((item) => item.id === targetId);
    if (entry?.type === "message") {
      const { message } = entry;
      return "content" in message ? contentParts(message.content) : [];
    }
    if (entry?.type === "custom_message") return contentParts(entry.content);
    return [];
  }

  return {
    /**
     * Create a session in `cwd` without dispatching input. An explicit model
     * or reasoning level starts it there and, when Pi honours the choice,
     * becomes the default for the next session — so the listing is stale
     * afterwards.
     */
    async createSession(
      cwd: string,
      startup: StartupChoice = {},
    ): Promise<string> {
      if (!(await folderAvailable(cwd))) {
        throw new Error(unavailableFolderMessage(cwd));
      }
      const live = await deps.runtime.open({ cwd, ...startup });
      refreshRoots();
      return live.id;
    },

    async send(
      id: string,
      text: string,
      input?: PromptInput & { files?: FileUpload[] },
    ): Promise<void> {
      await requireFolder(id);
      const live = await openRuntime(id);
      const { files = [], ...promptInput } = input ?? {};
      const problem = attachmentLimitError([
        ...(promptInput.images ?? []).map((image) => ({
          bytes:
            Math.floor((image.data.length * 3) / 4) -
            (image.data.endsWith("==") ? 2 : image.data.endsWith("=") ? 1 : 0),
        })),
        ...files.map((file) => ({ bytes: file.data.byteLength })),
      ]);
      if (problem) throw new Error(problem);
      let promptText = text;
      if (files.length > 0) {
        const paths = await deps.uploads.save(files);
        // These references persist in ordinary Pi messages and queued prompts.
        // A rejected/ambiguous prompt may already have exposed them: retain them.
        const references = `Attached files saved on the server (contents not included):\n${paths
          .map((path) => {
            const ticks = "`".repeat(
              Math.max(
                1,
                ...(path.match(/`+/g) ?? []).map((run) => run.length + 1),
              ),
            );
            return `${ticks}${path}${ticks}`;
          })
          .join("\n")}`;
        promptText = text ? `${text}\n\n${references}` : references;
      }
      await live.prompt(promptText, promptInput);
    },

    /** Stops the turn, or the shell command when that is what runs. */
    async abort(id: string): Promise<void> {
      await requireWritableSession(id);
      const live = deps.runtime.get(id);
      if (!live) return;
      if (live.snapshot().status.bashRunning) live.abortBash();
      else await live.abort();
    },

    /**
     * The slash menu of a session. A stopped one lists what it would offer
     * once started, rather than starting an agent just to fill a menu.
     */
    async commands(id: string, query: string): Promise<SlashCommand[]> {
      await requireWritableSession(id);
      const live = deps.runtime.get(id);
      return slashMenu(
        query,
        live ? undefined : await deps.sessions.folder(id),
        live,
      );
    },

    /** Only the owning session can report current activity. Rows are history. */
    async sessionProcesses(id: string) {
      await requireWritableSession(id);
      const live = deps.runtime.get(id);
      const snapshot = live?.snapshot();
      const stored = snapshot ?? (await deps.sessions.read(id));
      if (!stored || isSubagentSession(stored.summary)) return;
      const commands =
        live?.commands() ?? (await slashMenu("ps", stored.summary.cwd));
      if (!hasProcessDialog(commands)) return;
      return {
        cwd: stored.summary.cwd,
        processes: extractSessionProcesses(stored.branch),
        count: snapshot && processBadge(snapshot.status),
      };
    },

    async compact(id: string, instructions?: string): Promise<void> {
      await requireFolder(id);
      const live = await openRuntime(id);
      await live.compact(instructions);
    },

    async abortCompaction(id: string): Promise<void> {
      await requireWritableSession(id);
      deps.runtime.get(id)?.abortCompaction();
    },

    async reload(id: string): Promise<void> {
      await requireFolder(id);
      await (await openRuntime(id)).reload();
    },

    /**
     * Answers an extension dialog. Only the tab that gets here resolves it;
     * the others see the dialog disappear on the next render.
     */
    async answerDialog(
      id: string,
      requestId: string,
      answer: DialogAnswer,
    ): Promise<boolean> {
      await requireWritableSession(id);
      return deps.runtime.get(id)?.answerDialog(requestId, answer) ?? false;
    },

    /** One keystroke or paste for an extension's open custom UI. */
    async customInput(
      id: string,
      requestId: string,
      data: string,
    ): Promise<void> {
      await requireWritableSession(id);
      deps.runtime.get(id)?.customInput(requestId, data);
    },

    /** The VAPID public key a browser needs to subscribe to push. */
    pushKey(): string {
      return deps.push.publicKey();
    },

    reportPushPresence(presence: PushPresence): void {
      deps.push.reportPresence(presence);
    },

    subscribePush(subscription: PushSubscription): void {
      deps.push.subscribe(subscription);
    },
    hasPush: (subscription: PushSubscription) => deps.push.has(subscription),
    unsubscribePush: (subscription: PushSubscription) => {
      deps.push.unsubscribe(subscription);
    },

    /**
     * Empties the queue and hands it back for the composer: the texts as one
     * draft ahead of the reader's own, and the images of every queued
     * message, so recalling a message that carried a screenshot does not
     * silently drop it. Nothing comes back when the queue was already sent.
     */
    async recallQueue(
      id: string,
      draft?: SkillPrompt,
    ): Promise<QueueRecall | undefined> {
      await requireWritableSession(id);
      const live = deps.runtime.get(id);
      const queued = live?.clearQueue() ?? [];
      if (queued.length === 0) return undefined;
      const available =
        live?.commands().flatMap((command) =>
          command.source === "skill" && command.skillId
            ? [
                {
                  id: command.skillId,
                  name: command.name.slice("skill:".length),
                },
              ]
            : [],
        ) ?? [];
      return recallSkillPrompts(queued, available, draft);
    },

    async runBash(
      id: string,
      command: string,
      excludeFromContext: boolean,
    ): Promise<void> {
      await requireFolder(id);
      const live = await openRuntime(id);
      await live.runBash(command, excludeFromContext);
    },

    /**
     * One image of an entry, straight out of the session file: an attachment
     * of a question, or an image a tool returned. Indexed among the image
     * parts of that entry, which is what the transcript renders links for.
     */
    async entryImage(
      id: string,
      entryId: string,
      index: number,
    ): Promise<ImageAttachment | undefined> {
      const image = (await entryContent(id, entryId)).filter(
        (part) => part.type === "image",
      )[index];
      return typeof image?.data === "string" &&
        typeof image.mimeType === "string"
        ? { data: image.data, mimeType: image.mimeType }
        : undefined;
    },

    /** One thinking block, for the ones the page left out of a long session. */
    async entryThinking(
      id: string,
      entryId: string,
      index: number,
    ): Promise<string | undefined> {
      const block = (await entryContent(id, entryId)).filter(
        (part) => part.type === "thinking",
      )[index];
      return typeof block?.thinking === "string" ? block.thinking : undefined;
    },

    /** A truncated shell run's capture file, if this session produced it. */
    async bashOutput(id: string, path: string): Promise<string> {
      await requireBashOutput(id, path);
      return deps.files.readOutput(path);
    },

    /** Full capture bytes with the same checks as the capped inline view. */
    async bashOutputDownload(
      id: string,
      path: string,
    ): Promise<ReadableStream<Uint8Array>> {
      await requireBashOutput(id, path);
      return deps.files.streamOutput(path);
    },

    /** One tool call, for the "show all" behind a truncated result. */
    async toolCall(
      id: string,
      entryId: string,
      callId: string,
    ): Promise<ToolCallView | undefined> {
      const stored = await entriesOf(id);
      if (!stored) return undefined;
      const targetId = deps.sessions.resolveEntryId(stored.entries, entryId);
      // A deferred card can belong to a read-only alternate leaf. Its result
      // entry pins that branch without trusting a branch supplied by the client.
      const branch = stored.branch.some((entry) => entry.id === targetId)
        ? stored.branch
        : branchTo(stored.entries, targetId);
      // Only calls and results with this ID can affect its pairing. Keep all
      // such messages in order: providers may reuse IDs, and a later result
      // replaces an earlier one on the same card.
      const relevant = branch.filter((entry) => {
        if (entry.type !== "message") return false;
        const { message } = entry;
        if (message.role === "toolResult") return message.toolCallId === callId;
        return (
          message.role === "assistant" &&
          Array.isArray(message.content) &&
          message.content.some(
            (part) => part.type === "toolCall" && part.id === callId,
          )
        );
      });
      for (const item of projectTranscript(relevant).items) {
        if (item.kind !== "assistant") continue;
        for (const block of item.blocks) {
          if (block.kind !== "tool" || block.call.id !== callId) continue;
          // The link carries whichever entry the truncated body came from:
          // the call's own, or the one the result was written into.
          if (
            item.entryId === targetId ||
            block.call.result?.entryId === targetId
          ) {
            return block.call;
          }
        }
      }
      return undefined;
    },

    // --- Session inspection ----------------------------------------------

    /**
     * What the session would run with. pi-web resumes a dormant session to
     * answer these two panels — a command that starts no turn and writes no
     * message, but does let the reader see the prompt before sending one
     * (useAgentSession.ts `loadSystemInfo`). A session whose folder is gone
     * cannot be resumed, and says so through the panel's empty state.
     */
    async toolDefinitions(id: string): Promise<ToolView[] | undefined> {
      await requireWritableSession(id);
      const live = deps.runtime.get(id);
      if (live) return live.toolDefinitions();
      await requireFolder(id);
      return (await openRuntime(id)).toolDefinitions();
    },

    async systemPrompt(id: string): Promise<string | undefined> {
      await requireWritableSession(id);
      const live = deps.runtime.get(id);
      if (live) return live.systemPrompt();
      await requireFolder(id);
      return (await openRuntime(id)).systemPrompt();
    },

    async setModel(
      id: string,
      choice: {
        provider: string;
        id: string;
        thinkingLevel?: ThinkingLevel;
      },
    ): Promise<void> {
      await requireFolder(id);
      const live = await openRuntime(id);
      await live.setModel(choice.provider, choice.id);
      if (choice.thinkingLevel) live.setThinkingLevel(choice.thinkingLevel);
    },

    async activate(id: string): Promise<void> {
      await requireFolder(id);
      await openRuntime(id);
    },

    /** Undefined when the session has no runtime; the page then has nothing to stream. */
    async subscribe(
      id: string,
      listener: (event: LiveEvent) => void,
    ): Promise<(() => void) | undefined> {
      await requireWritableSession(id);
      return deps.runtime.get(id)?.subscribe(listener);
    },
  };
}
