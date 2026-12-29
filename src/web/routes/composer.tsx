// Everything the composer sends and everything it needs to offer: prompts,
// commands, the queue, the model, and the session's own event stream. The
// composer area owns this module.

import {
  hasProcessDialog,
  MAX_ATTACHMENT_REQUEST_BYTES,
  submissionCommand,
} from "@core/composer";
import {
  COMPOSER_RECEIPTS,
  RECEIPT_TYPE,
  type SubmissionReceipt,
} from "@web/composer-submission";
import { isThinkingLevel } from "@core/models";
import { FileAccessError } from "@core/path-access";
import {
  type FileScope,
  InspectionOnlySession,
  type SessionView,
} from "@core/workspace";
import {
  CommandMenu,
  ComposerText,
  ModelSelector,
  modelPick,
  RecalledImages,
  Toasts,
} from "@web/views/Composer";
import {
  CustomFrameBody,
  CustomPanelBody,
  ExtensionDialogBody,
  customSignature,
  dialogSignature,
} from "@web/views/Extensions";
import { Items, TurnFragment, finishedItems } from "@web/views/Items";
import { Partial } from "@web/views/Partial";
import { Rail } from "@web/views/Rail";
import { ShelfBody, changedWidgets, shelfSignature } from "@web/views/Shelf";
import { Status } from "@web/views/Status";
import { SkillsMenu } from "@web/views/Skills";
import { ProcessesDialog } from "@web/views/transcript/processes";
import {
  LiveRecovery,
  SavedMessages,
  Transcript,
  itemActions,
} from "@web/views/Transcript";
import { type Context, type MiddlewareHandler } from "hono";
import { bodyLimit } from "hono/body-limit";
import { raw } from "hono/html";
import { stream, streamSSE } from "hono/streaming";
import {
  type RouteContext,
  type WebApp,
  disposition,
  errorText,
  field,
  html,
  hxTrigger,
  rawField,
  readSubmission,
  requireWritable,
  sessionLocation,
  toastHeader,
} from "./shared.ts";

type Fragment = Parameters<typeof html>[0];
type Accepted = Extract<SubmissionReceipt, { accepted: true }>;

export function composerRoutes(app: WebApp, ctx: RouteContext): void {
  const { deps, renderIntervalMs, guard } = ctx;

  requireWritable(app, ctx, [
    "prompt",
    "commands",
    "skills",
    "compact",
    "compact/abort",
    "queue/recall",
    "abort",
    "model-selector",
    "model",
    "events",
  ]);

  const limit = bodyLimit({
    maxSize: MAX_ATTACHMENT_REQUEST_BYTES,
    onError: (c) => reject(c, "The message upload exceeds 101 MiB."),
  });
  const boundedUpload: MiddlewareHandler = async (c, next) => {
    if (Number(c.req.header("Content-Length")) > MAX_ATTACHMENT_REQUEST_BYTES) {
      return reject(c, "The message upload exceeds 101 MiB.");
    }
    // Also count streamed bytes: Content-Length alone is not a trustworthy bound.
    const headers = new Headers(c.req.raw.headers);
    headers.delete("Content-Length");
    c.req.raw = new Request(c.req.raw, { headers });
    try {
      return await limit(c, next);
    } catch {
      return reject(
        c,
        "Cannot read the message upload. Choose the files again.",
      );
    }
  };
  app.post("/sessions", boundedUpload, (c) => submit(c));
  app.post("/sessions/:id/prompt", boundedUpload, (c) =>
    submit(c, c.req.param("id")),
  );

  async function processesDialog(id: string) {
    const found = await deps.workspace.sessionProcesses(id);
    return found && <ProcessesDialog sessionId={id} {...found} />;
  }
  app.get("/sessions/:id/processes", async (c) => {
    const id = c.req.param("id");
    return guard(c, async () => {
      const dialog = await processesDialog(id);
      // The page offered it while the extension was loaded; it no longer is.
      if (dialog === undefined)
        throw new Error("Background processes are not available here.");
      return c.html(dialog);
    });
  });

  const usesReceipts = (c: Context) => c.req.header(COMPOSER_RECEIPTS) === "1";
  const line = (receipt: SubmissionReceipt) => `${JSON.stringify(receipt)}\n`;

  function reject(c: Context, message: string): Response {
    if (usesReceipts(c)) {
      c.header("Content-Type", RECEIPT_TYPE);
      return c.body(line({ error: message }));
    }
    toastHeader(c, message);
    return c.body(null, 200);
  }

  /** Classify before creating a session; both forms then use the same dispatch. */
  async function submit(c: Context, existingId?: string): Promise<Response> {
    let form: FormData;
    try {
      form = await c.req.raw.formData();
    } catch {
      return reject(
        c,
        "Cannot read the message upload. Choose the files again.",
      );
    }
    const submission = await readSubmission(form);
    if ("error" in submission) return reject(c, submission.error);
    const { text, images, files, skills, behavior } = submission;
    const cwd = field(form, "cwd");
    const action = submissionCommand(
      text,
      images.length + files.length > 0,
      skills.length > 0,
      existingId,
      cwd,
    );
    if ("empty" in action) return reject(c, "Type a request first.");
    if (action.error !== undefined) return reject(c, action.error);
    const { shell, builtin } = action;
    if (builtin?.name === "session" || builtin?.name === "copy")
      return reject(c, `Use /${builtin.name} in an open session's composer.`);
    const [provider, ...rest] = field(form, "model").split("/");
    const modelId = rest.join("/");
    const thinking = field(form, "thinking");
    async function dispatch(receipt?: (value: SubmissionReceipt) => void) {
      const id =
        existingId ??
        (await deps.workspace.createSession(cwd, {
          ...(provider && modelId ? { model: { provider, id: modelId } } : {}),
          ...(isThinkingLevel(thinking) ? { thinkingLevel: thinking } : {}),
        }));
      // Open the live view (and its dialogs) before a first prompt that may wait for UI.
      if (existingId === undefined) receipt?.({ created: id });
      const result: Accepted = { accepted: true };
      // Receipts direct the browser to GET the dialog. Only project history
      // here for older clients that need the dialog in this response.
      if (
        existingId !== undefined &&
        text.trim() === "/ps" &&
        images.length + files.length + skills.length === 0
      ) {
        if (receipt) {
          if (hasProcessDialog(await deps.workspace.commands(id, "ps"))) {
            result.dialog = `/sessions/${id}/processes`;
            return { id, result };
          }
        } else {
          const dialog = await processesDialog(id);
          if (dialog) return { id, result, dialog };
        }
      }
      switch (builtin?.name) {
        case "compact":
          await deps.workspace.compact(id, builtin.argument || undefined);
          break;
        case "reload":
          await deps.workspace.reload(id);
          result.notice = "Extensions, skills, and prompts reloaded.";
          break;
        case "name":
          await deps.workspace.rename(id, builtin.argument);
          result.notice = `Renamed to "${builtin.argument}".`;
          break;
        case "clone":
          result.location = `/sessions/${await deps.workspace.clone(id)}`;
          break;
        default:
          if (shell)
            await deps.workspace.runBash(id, shell.command, shell.excluded);
          else
            await deps.workspace.send(id, text, {
              images,
              ...(files.length ? { files } : {}),
              behavior,
              ...(skills.length ? { skills } : {}),
            });
      }
      return { id, result };
    }

    if (usesReceipts(c)) {
      c.header("Content-Type", RECEIPT_TYPE);
      c.header("Cache-Control", "no-cache, no-transform");
      c.header("X-Accel-Buffering", "no");
      return stream(c, async (output) => {
        try {
          const { result } = await dispatch((value) => {
            void output.write(line(value));
          });
          await output.write(line(result));
        } catch (error) {
          await output.write(line({ error: errorText(error) }));
        }
      });
    }
    // Older pages and HTMX callers still receive a terminal acknowledgement.
    return guard(c, async () => {
      const { id, result, dialog } = await dispatch();
      c.header("X-Web-Pi-Submission", "accepted");
      if (result.notice) toastHeader(c, result.notice, "info");
      if (existingId !== undefined) {
        if (dialog && c.req.header("HX-Request") === "true") {
          c.header("HX-Retarget", "#dialogs");
          c.header("HX-Reswap", "innerHTML");
          return c.html(dialog);
        }
        if (result.location) sessionLocation(c, result.location);
        return c.body(null, result.location || result.notice ? 200 : 204);
      }
      if (c.req.header("HX-Request") !== "true")
        return c.redirect(`/sessions/${id}`, 303);
      hxTrigger(c, { "web-pi:session-created": { cwd, id } });
      sessionLocation(c, `/sessions/${id}`);
      return c.body(null, 200);
    });
  }

  app.get("/sessions/:id/commands", async (c) => {
    const id = c.req.param("id");
    const query = c.req.query("q") ?? "";
    const commands = await deps.workspace.commands(id, query);
    return c.html(
      <CommandMenu
        commands={commands.filter((command) => command.source !== "skill")}
        query={query}
      />,
    );
  });

  app.get("/sessions/:id/skills", async (c) => {
    const id = c.req.param("id");
    const commands = await deps.workspace.commands(id, "");
    return c.html(<SkillsMenu commands={commands} />);
  });

  app.post("/sessions/:id/compact", async (c) => {
    const id = c.req.param("id");
    return guard(c, async () => {
      await deps.workspace.compact(id);
      return c.body(null, 204);
    });
  });

  app.post("/sessions/:id/compact/abort", async (c) => {
    const id = c.req.param("id");
    await deps.workspace.abortCompaction(id);
    return c.body(null, 204);
  });

  /**
   * Recall answers with the composer's textarea holding the queued texts and
   * then the draft the button posted, and the images those messages carried
   * riding along out of band for the client bundle to put back into the
   * attachment strip. A queue that drained before the click leaves the
   * composer alone.
   */
  app.post("/sessions/:id/queue/recall", async (c) => {
    const id = c.req.param("id");
    const form = await c.req.formData().catch(() => new FormData());
    const posted = await readSubmission(form);
    if ("error" in posted) {
      toastHeader(c, posted.error);
      c.header("HX-Reswap", "none");
      return c.body(null, 204);
    }
    const recalled = await deps.workspace.recallQueue(id, {
      // Untrimmed, as it stands in the editor.
      text: rawField(form, "text").replaceAll("\r\n", "\n"),
      skills: posted.skills,
    });
    if (!recalled) {
      toastHeader(c, "The queued messages were already sent.", "info");
      c.header("HX-Reswap", "none");
      return c.body(null, 204);
    }
    if (recalled.warning) toastHeader(c, recalled.warning, "warning");
    return c.html(
      <>
        <ComposerText draft={recalled.text} skills={recalled.skills ?? []} />
        <RecalledImages images={recalled.images} />
      </>,
    );
  });

  /**
   * The `@` menu's JSON: the index or matches (`file-index`) and a path-like
   * query's children (`file-completion`), for a session's folder or for a
   * validated folder before any session exists. A menu cannot be a round trip.
   */
  async function fileMenu(
    c: Context,
    scope: FileScope,
    path: boolean,
  ): Promise<Response> {
    const query = (c.req.query("q") ?? "").slice(0, 500);
    c.header("Cache-Control", "no-store");
    try {
      return c.json(
        path
          ? { matches: await deps.workspace.fileCompletion(scope, query) }
          : await deps.workspace.fileIndex(scope, query),
      );
    } catch (error) {
      if (error instanceof FileAccessError) {
        return c.json({ error: error.message }, error.status);
      }
      return c.json({ error: "Cannot list that directory" }, 404);
    }
  }

  for (const [name, path] of [
    ["file-index", false],
    ["file-completion", true],
  ] as const) {
    app.get(`/sessions/:id/${name}`, (c) =>
      fileMenu(c, { sessionId: c.req.param("id") }, path),
    );
    app.get(`/workspaces/${name}`, (c) =>
      fileMenu(c, { cwd: c.req.query("cwd") ?? "" }, path),
    );
  }

  app.get("/sessions/:id/bash-output", async (c) => {
    const id = c.req.param("id");
    const path = c.req.query("path") ?? "";
    const download = c.req.query("download") === "1";
    try {
      const output = download
        ? await deps.workspace.bashOutputDownload(id, path)
        : await deps.workspace.bashOutput(id, path);
      return c.body(output, 200, {
        "Content-Type": "text/plain; charset=utf-8",
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
        ...(download
          ? { "Content-Disposition": disposition("bash-output.log", true) }
          : {}),
      });
    } catch (error) {
      // A refusal keeps its 403, and too large to read is not "missing": the
      // reader is told the size and the cap rather than being sent looking
      // for a file that is right there.
      if (error instanceof FileAccessError) {
        return c.text(errorText(error), error.status);
      }
      return c.text("Cannot read that output file", 404);
    }
  });

  app.post("/sessions/:id/abort", async (c) => {
    const id = c.req.param("id");
    await deps.workspace.abort(id);
    return c.body(null, 204);
  });

  /**
   * The composer's model menu. The pick rides in the query so the request
   * carries none of the composer form it was clicked inside, and the answer
   * is the re-rendered selector, which is what closes the popover and shows
   * the new name.
   */
  app.get("/sessions/:id/model-selector", async (c) => {
    const id = c.req.param("id");
    const view = await deps.workspace.viewSession(id, {
      deferToolOutput: true,
    });
    return view
      ? c.html(<ModelSelector pick={modelPick(view)} />)
      : c.notFound();
  });

  app.post("/sessions/:id/model", async (c) => {
    const id = c.req.param("id");
    const [provider, ...rest] = (c.req.query("model") ?? "").split("/");
    const modelId = rest.join("/");
    // Only the reasoning select posts a body; the option buttons send none.
    const thinking = await c.req
      .formData()
      .then((form) => field(form, "thinking"))
      .catch(() => "");
    if (!provider || !modelId) return c.text("model is required", 400);
    try {
      await deps.workspace.setModel(id, {
        provider,
        id: modelId,
        ...(isThinkingLevel(thinking) ? { thinkingLevel: thinking } : {}),
      });
    } catch (error) {
      if (error instanceof InspectionOnlySession)
        return c.text(error.message, 403);
      return c.text(errorText(error), 400);
    }
    const view = await deps.workspace.viewSession(id, {
      deferToolOutput: true,
    });
    if (!view) return c.notFound();
    return c.html(<ModelSelector pick={modelPick(view)} />);
  });

  /**
   * The same menu before a session exists: nothing is applied, the pick is
   * only recorded in the hidden field the first prompt posts.
   */
  app.get("/workspaces/model-selector", async (c) => {
    const cwd = c.req.query("cwd") ?? "";
    const picked = c.req.query("model") ?? "";
    const thinking = c.req.query("thinking") ?? "";
    return guard(c, async () => {
      const [provider, ...rest] = picked.split("/");
      const modelId = rest.join("/");
      const thinkingOverride = isThinkingLevel(thinking) ? thinking : undefined;
      const view = await deps.workspace.newSession(cwd, {
        ...(provider && modelId ? { model: { provider, id: modelId } } : {}),
        ...(thinkingOverride === undefined
          ? {}
          : { thinkingLevel: thinkingOverride }),
      });
      const chosen =
        view.model && `${view.model.provider}/${view.model.id}` === picked;
      const level = view.thinkingLevel;
      return c.html(
        <ModelSelector
          pick={{
            explicitModel: !!chosen,
            ...(thinkingOverride === undefined ? {} : { thinkingOverride }),
            models: view.models,
            current: view.model ?? null,
            levels: view.model?.thinkingLevels ?? [],
            ...(level === undefined ? {} : { level }),
            cwd: view.cwd,
          }}
        />,
      );
    });
  });

  // --- Composer menus before a session exists ------------------------------

  app.get("/workspaces/commands", async (c) => {
    const cwd = c.req.query("cwd") ?? "";
    return guard(c, async () => {
      const query = c.req.query("q") ?? "";
      const commands = await deps.workspace.folderCommands(cwd, query);
      return c.html(
        <CommandMenu
          commands={commands.filter((command) => command.source !== "skill")}
          query={query}
        />,
      );
    });
  });

  app.get("/workspaces/skills", async (c) => {
    const cwd = c.req.query("cwd") ?? "";
    return guard(c, async () => {
      const commands = await deps.workspace.folderCommands(cwd, "");
      return c.html(<SkillsMenu commands={commands} />);
    });
  });

  app.get("/sessions/:id/events", (c) => {
    const id = c.req.param("id");
    return streamSSE(c, async (stream) => {
      const ended = Promise.withResolvers<undefined>();
      const send = async (fragment: Fragment): Promise<void> => {
        await stream.writeSSE({ data: await html(fragment) });
      };
      // What this connection last sent of each fragment that is re-sent only
      // when it changed. A turn renders ten times a second: the model
      // selector holds an open popover, the shelf an open panel, and the
      // dialog and the custom-UI panel what the reader typed and the focus,
      // and the rail keeps its unchanged marks in place while tokens stream.
      const signatures = new Map<string, string>();
      const changed = (name: string, signature: string): boolean => {
        if ((signatures.get(name) ?? "") === signature) return false;
        signatures.set(name, signature);
        return true;
      };
      const sendIfChanged = async (
        name: string,
        signature: string,
        fragment: () => Fragment,
      ): Promise<void> => {
        if (changed(name, signature)) await send(fragment());
      };
      const widgetLines = new Map<string, string>();
      // The browser advances Last-Event-ID only through received SSE frames.
      // The page supplies the initial cursor, including for startup retries.
      const lastEventId = c.req.header("Last-Event-ID");
      let cursor = lastEventId?.startsWith("settled=")
        ? decodeURIComponent(lastEventId.slice("settled=".length))
        : (c.req.query("after") ?? "");
      // A saved page has already morphed its completed cards and loaded window.
      // Reconcile that window once when ownership changes; an append-only cursor
      // cannot account for a tool result added to an existing assistant card.
      let savedHandoff = c.req.query("saved") === "1" && !lastEventId;
      const through = c.req.query("through");
      // Entry ids of the running turn's finished messages this connection has
      // sent; undefined until a frame sent the whole of a running turn.
      let delivered: string[] | undefined;
      const render = async (kind: "activity" | "turn_done") => {
        if (aborted) return;
        let view: SessionView | undefined;
        let resetHandoff = false;
        try {
          view = await deps.workspace.viewSession(id, {
            deferToolOutput: true,
            // A missing saved window must not consume notices before its
            // fallback can render them. The next frame consumes a valid handoff.
            consumePending: !savedHandoff,
            ...(savedHandoff
              ? through === undefined
                ? {}
                : { through }
              : { after: cursor }),
          });
        } catch (error) {
          if (
            !savedHandoff ||
            through === undefined ||
            !(error instanceof RangeError) ||
            error.message !== "Unknown entry for this branch"
          )
            throw error;
          // The runtime may own a different branch. Replace it canonically,
          // just as the ordinary cursor path does after a rewind or navigation.
          resetHandoff = true;
          view = await deps.workspace.viewSession(id, {
            deferToolOutput: true,
            consumePending: true,
          });
        }
        if (aborted) return;
        if (!view) return;
        const actions = itemActions(view);
        const pick = modelPick(view);
        const modelChanged = changed(
          "model",
          JSON.stringify([pick.current, pick.level, pick.levels, pick.models]),
        );
        // Recorded even when a replaced transcript brings its own rail.
        const railChanged = changed(
          "rail",
          JSON.stringify([view.rail, view.branched]),
        );
        const reconciled = cursor !== view.settledCursor;
        const replaced =
          resetHandoff || (view.resetTranscript && !savedHandoff);
        const finished = finishedItems(view.turn, view.status)?.map(
          (item) => item.entryId,
        );
        // While the same run goes on, finished messages already sent stay as
        // they are, and only #turn-live is morphed. Anything else, including
        // settlement moving the cursor, morphs the whole turn again.
        const sent =
          finished !== undefined &&
          delivered?.every((entryId, index) => finished[index] === entryId) &&
          !replaced &&
          !savedHandoff &&
          !reconciled
            ? delivered.length
            : undefined;
        // Only ordinary same-turn updates may omit identical markup. Compare
        // the complete rendered fragments, including the activity receipt and
        // both recovery leaves. The selector has its own signature above.
        const incremental = sent !== undefined && kind === "activity";
        const statusHtml = await html(<Status view={view} oob />);
        const recoveryHtml = await html(<LiveRecovery view={view} />);
        const sendStatus =
          changed("status", statusHtml) || !incremental || modelChanged;
        const sendRecovery = changed("recovery", recoveryHtml) || !incremental;
        // One snapshot and one frame: never clear a missed answer without its
        // canonical replacement, or clear a newer turn on a delayed turn_done.
        await stream.writeSSE({
          id: `settled=${encodeURIComponent(view.settledCursor)}`,
          data: await html(
            <>
              {replaced ? (
                <Partial target=".chat-body" swap="outerHTML">
                  <Transcript view={view} recovery={raw(recoveryHtml)} />
                </Partial>
              ) : (
                <>
                  {savedHandoff ? (
                    <Partial target="#messages" swap="innerMorph">
                      <SavedMessages view={view} />
                    </Partial>
                  ) : view.items.length > 0 ? (
                    <Partial target="#messages" swap="beforeend">
                      <Items items={view.items} actions={actions} />
                    </Partial>
                  ) : null}
                  <Partial
                    {...(sent === undefined
                      ? { target: "#turn", swap: "innerMorph" }
                      : { target: "#turn-live", swap: "outerMorph" })}
                  >
                    {sent === undefined ? raw(recoveryHtml) : null}
                    <TurnFragment
                      items={view.turn}
                      actions={actions}
                      status={view.status}
                      from={sent ?? 0}
                    />
                  </Partial>
                  {sent !== undefined && sendRecovery ? (
                    <Partial target="#live-recovery" swap="outerHTML">
                      {raw(recoveryHtml)}
                    </Partial>
                  ) : null}
                </>
              )}
              {railChanged &&
              !resetHandoff &&
              (!view.resetTranscript || savedHandoff) ? (
                <Rail view={view} oob />
              ) : null}
              {sendStatus ? raw(statusHtml) : null}
              {modelChanged ? <ModelSelector pick={pick} oob /> : null}
            </>,
          ),
        });
        const finishHandoff = savedHandoff && !resetHandoff;
        savedHandoff = false;
        cursor = view.settledCursor;
        delivered = finished;
        // Native SSE awaits the complete HTML frame before semantic events.
        if (reconciled || kind === "turn_done")
          await stream.writeSSE({ event: "settled", data: id });
        if (finishHandoff) {
          enqueue("activity");
          return;
        }
        const { status } = view;
        await sendIfChanged("shelf", shelfSignature(status), () => (
          <Partial target="#shelf" swap="outerHTML">
            <ShelfBody
              status={status}
              sessionId={id}
              updated={changedWidgets(widgetLines, status)}
            />
          </Partial>
        ));
        const dialog = status?.dialog ?? null;
        await sendIfChanged("dialog", dialogSignature(dialog), () => (
          <Partial target="#extension-dialog">
            <ExtensionDialogBody sessionId={id} dialog={dialog} />
          </Partial>
        ));
        const panel = status?.custom ?? null;
        if (changed("custom", panel?.id ?? "")) {
          // The panel carries its first frame.
          signatures.set("frame", customSignature(panel));
          await send(
            <Partial target="#custom-ui">
              <CustomPanelBody sessionId={id} frame={panel} />
            </Partial>,
          );
        }
        await sendIfChanged("frame", customSignature(panel), () => (
          <Partial target="#custom-frame">
            <CustomFrameBody frame={panel} />
          </Partial>
        ));
        // Text an extension asked to put in the composer.
        for (const text of status?.editorText ?? []) {
          await send(
            <Partial target="#editor-insert">
              <span data-insert={text} />
            </Partial>,
          );
        }
        // Notices are drained by the snapshot: send them once, as toasts.
        const notices = status?.notices ?? [];
        if (notices.length > 0) {
          await send(
            <Partial target="#toasts" swap="beforeend">
              <Toasts notices={notices} />
            </Partial>,
          );
        }
        if (view.savedObservation)
          await stream.writeSSE({
            event: "web-pi:saved",
            data: JSON.stringify(view.savedObservation),
          });
      };

      let aborted = false;
      const fail = async (error: unknown) => {
        if (aborted) return;
        aborted = true;
        try {
          await send(
            <Partial target="#toasts" swap="beforeend">
              <Toasts
                notices={[
                  {
                    level: "error",
                    message: `Live updates failed: ${errorText(error)}`,
                  },
                ]}
              />
            </Partial>,
          );
        } finally {
          ended.resolve(undefined);
          await stream.close();
        }
      };
      let timer: ReturnType<typeof setTimeout> | undefined;
      let queue: Promise<void> = Promise.resolve();
      let queued = 0;
      const schedule = (task: () => Promise<void>) => {
        if (aborted) return;
        // A stalled browser must reconnect from its cursor rather than retain
        // an unbounded list of completed turns and their render promises.
        if (queued >= 128) {
          stream.abort();
          return;
        }
        queued += 1;
        queue = queue
          .then(task)
          .catch(fail)
          .finally(() => {
            queued -= 1;
          });
      };
      let activityWaiting = false;
      const enqueue = (kind: "activity" | "turn_done") => {
        // A waiting activity render reads the latest state when it starts.
        // Keep semantic settlements distinct, even behind a blocked write.
        if (kind === "activity") {
          if (activityWaiting) return;
          activityWaiting = true;
        }
        schedule(async () => {
          if (kind === "activity") activityWaiting = false;
          await render(kind);
        });
      };
      /**
       * The agent finished a run and went idle. The browser decides what to
       * do with it — a tone, a notification, an unread dot — because only it
       * knows whether anyone is looking.
       */
      const announceDone = () => {
        schedule(async () => {
          if (!aborted) await stream.writeSSE({ event: "done", data: id });
        });
      };
      stream.onAbort(() => {
        aborted = true;
        ended.resolve(undefined);
      });
      const listener = (event: { type: string }) => {
        if (event.type === "activity") {
          // Coalesce bursts of deltas into one re-render per interval.
          timer ??= setTimeout(() => {
            timer = undefined;
            enqueue("activity");
          }, renderIntervalMs);
        } else if (event.type === "turn_done") {
          if (timer) clearTimeout(timer);
          timer = undefined;
          enqueue("turn_done");
        } else if (event.type === "completed") {
          announceDone();
        } else {
          // A stopped runtime can have persisted its final entries just before
          // removal. Reconcile that boundary before allowing reconnection.
          enqueue("turn_done");
          schedule(async () => {
            await stream.close();
            ended.resolve(undefined);
          });
        }
      };
      const unsubscribe = await deps.workspace.subscribe(id, listener, () => {
        stream.abort();
      });
      if (!unsubscribe) {
        // A stop can precede the first connection or happen while disconnected.
        // The browser retains its rendered branch cursor; the saved file's
        // current branch and Last-Event-ID cannot identify that whole window.
        await stream.writeSSE({ event: "web-pi:saved", data: "{}" });
        return;
      }
      // The client may have missed activity between page render and connect.
      enqueue("activity");
      const heartbeat = setInterval(() => {
        schedule(async () => {
          await stream.write(": ping\n\n");
        });
      }, 30_000);
      await ended.promise;
      clearInterval(heartbeat);
      if (timer) clearTimeout(timer);
      unsubscribe();
    });
  });
}
