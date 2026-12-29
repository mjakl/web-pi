// Transcript pages and fragments: paging, entry sub-resources, stars,
// and branching. The transcript area owns this module.

import { recoverSkillPrompt } from "@core/skill-prompt";
import { Items, Markdown, StarButton, ToolBody } from "@web/views/Items";
import { SessionList, SessionRow } from "@web/views/Sidebar";
import { Partial } from "@web/views/Partial";
import { BranchList } from "@web/views/Branches";
import { Rail } from "@web/views/Rail";
import { SessionHeaderTitle } from "@web/views/Status";
import { SavedMessages, itemActions } from "@web/views/Transcript";
import {
  type RouteContext,
  type WebApp,
  currentSessionId,
  starredOnly,
  field,
  requireWritable,
} from "./shared.ts";

export function transcriptRoutes(app: WebApp, ctx: RouteContext): void {
  const { deps, page, guard } = ctx;

  requireWritable(app, ctx, ["star", "fork", "navigate", "rewind"]);

  app.get("/sessions/:id/last-assistant-text", async (c) => {
    const id = c.req.param("id");
    c.header("Cache-Control", "no-store");
    return c.text((await deps.workspace.lastAssistantText(id)) ?? "");
  });

  /** Observe only the opened saved file; never attach a runtime or enrich models. */
  app.get("/sessions/:id/saved", async (c) => {
    const id = c.req.param("id");
    c.header("Cache-Control", "no-store");
    const revision = c.req.query("revision");
    if (revision === undefined) return c.text("revision is required", 400);
    const contentLeaf = c.req.query("contentLeaf");
    if (contentLeaf === undefined)
      return c.text("contentLeaf is required", 400);
    const through = c.req.query("through");
    const leaf = c.req.query("leaf");
    const update = await deps.workspace.observeSavedSession(id, {
      deferToolOutput: true,
      revision,
      leaf: leaf === undefined || leaf === "" ? null : leaf,
      contentLeaf: contentLeaf === "" ? null : contentLeaf,
      ...(through === undefined ? {} : { through }),
    });
    c.header("X-Web-Pi-Saved", update.kind);
    if (update.kind !== "changed") {
      if (update.kind === "unavailable" && update.revision !== undefined)
        c.header("X-Web-Pi-Revision", encodeURIComponent(update.revision));
      return c.body(null, 204);
    }
    const observation = update.view.savedObservation;
    if (observation) {
      c.header("X-Web-Pi-Revision", encodeURIComponent(observation.revision));
      c.header("X-Web-Pi-Leaf", encodeURIComponent(observation.leaf ?? ""));
      c.header(
        "X-Web-Pi-Content-Leaf",
        encodeURIComponent(observation.contentLeaf ?? ""),
      );
    }
    return c.html(
      <>
        <SessionHeaderTitle session={update.view} oob />
        <Partial target="#messages" swap="innerMorph">
          <SavedMessages view={update.view} />
        </Partial>
        <Partial target="#turn" swap="innerMorph" />
        <Rail view={update.view} oob />
      </>,
    );
  });

  /** The previous page of a long transcript, with its own sentinel on top. */
  app.get("/sessions/:id/earlier", async (c) => {
    const id = c.req.param("id");
    const leaf = c.req.query("leaf");
    const before = c.req.query("before");
    const through = c.req.query("through");
    if (before === undefined) return c.text("before is required", 400);
    const around = c.req.query("around");
    const from = c.req.query("from");
    if (
      [around, from, through].filter((value) => value !== undefined).length > 1
    )
      return c.text("Conflicting history cursors", 400);
    const anchor = around ?? from;
    let view;
    try {
      view = await deps.workspace.viewSession(id, {
        deferToolOutput: true,
        before,
        ...(anchor === undefined
          ? {}
          : {
              window: {
                anchor,
                align: from === undefined ? "around" : "start",
              },
            }),
        ...(leaf === undefined ? {} : { leaf }),
        ...(through === undefined ? {} : { through }),
      });
    } catch {
      return c.text("Unknown entry for this branch", 400);
    }
    if (!view) return c.notFound();
    if (anchor === undefined) return c.html(<SavedMessages view={view} />);
    const next = new URLSearchParams({ before });
    if (leaf !== undefined) next.set("leaf", leaf);
    const boundary = `/sessions/${id}/earlier?${next.toString()}`;
    if (view.nextId !== undefined) next.set("from", view.nextId);
    const content = (
      <>
        {from === undefined ? (
          <SavedMessages view={view} />
        ) : (
          <Items items={view.items} actions={itemActions(view)} />
        )}
        {view.nextId !== undefined && (
          <button
            class="history-gap"
            type="button"
            hx-get={`/sessions/${id}/earlier?${next.toString()}`}
            hx-target="this"
            hx-swap="outerHTML"
            hx-sync="this:drop"
          >
            Load newer messages
          </button>
        )}
      </>
    );
    return c.html(
      from === undefined ? (
        // A saved refresh or live handoff reconciles the contiguous tail.
        // Its sentinel names the same immutable prefix: keep the seek and
        // open cards in place only while that boundary still matches.
        <div
          id={`history-before-${before}`}
          hx-morph-skip
          data-history-window={boundary}
        >
          {content}
        </div>
      ) : (
        content
      ),
    );
  });

  /** One thinking block, for the ones a long page left out. */
  app.get("/sessions/:id/entries/:entryId/thinking/:index", async (c) => {
    const id = c.req.param("id");
    const index = Number(c.req.param("index"));
    if (!Number.isInteger(index) || index < 0) return c.notFound();
    const thinking = await deps.workspace.entryThinking(
      id,
      c.req.param("entryId"),
      index,
    );
    if (thinking === undefined) {
      return c.html(<p>Thinking content unavailable</p>);
    }
    const cwd = await deps.workspace.sessionFolder(id);
    return c.html(
      <Markdown
        source={thinking}
        actions={{ sessionId: id, cwd: cwd ?? "", starred: new Set() }}
        variant="markdown-assistant-message"
      />,
    );
  });

  app.get("/sessions/:id/entries/:entryId/image/:index", async (c) => {
    const id = c.req.param("id");
    const index = Number(c.req.param("index"));
    if (!Number.isInteger(index) || index < 0) return c.notFound();
    const image = await deps.workspace.entryImage(
      id,
      c.req.param("entryId"),
      index,
    );
    if (!image) return c.notFound();
    return c.body(Buffer.from(image.data, "base64"), 200, {
      "Content-Type": image.mimeType,
      "Cache-Control": "private, max-age=3600",
      "Content-Security-Policy": "sandbox; default-src 'none'",
      "X-Content-Type-Options": "nosniff",
    });
  });

  app.post("/sessions/:id/star", async (c) => {
    const id = c.req.param("id");
    const form = await c.req.formData();
    const entryId = field(form, "entryId");
    const starred = field(form, "starred") === "true";
    return guard(c, async () => {
      const targetId = await deps.workspace.setStar(id, entryId, starred);
      const filtered = starredOnly(c);
      const found = filtered ? undefined : await deps.workspace.row(id);
      return c.html(
        <>
          <StarButton sessionId={id} entryId={targetId} starred={starred} />
          {filtered ? (
            <SessionList
              view={await ctx.sidebarOf(c, currentSessionId(c))}
              activeId={currentSessionId(c)}
              partial
            />
          ) : found ? (
            <SessionRow {...found} activeId={currentSessionId(c) ?? ""} oob />
          ) : null}
        </>,
      );
    });
  });

  app.post("/sessions/:id/fork", async (c) => {
    const id = c.req.param("id");
    const form = await c.req.formData();
    return guard(c, async () => {
      const forked = await deps.workspace.fork(id, field(form, "entryId"));
      return page(
        c,
        forked.id,
        forked.text,
        forked.images,
        forked.skills ?? [],
      );
    });
  });

  app.get("/sessions/:id/branches", async (c) => {
    const id = c.req.param("id");
    c.header("Cache-Control", "no-store");
    return guard(c, async () => {
      const list = await deps.workspace.branches(id, c.req.query("savedLeaf"));
      return c.html(<BranchList sessionId={id} {...list} />);
    });
  });

  // Both "New branch" on a message and switching to another branch: Pi moves
  // the leaf and hands back the text of a user message to edit again.
  app.post("/sessions/:id/navigate", async (c) => {
    const id = c.req.param("id");
    const form = await c.req.formData();
    return guard(c, async () => {
      const tip = field(form, "branchTip") === "true";
      const draft = await deps.workspace.navigateTree(
        id,
        field(form, "entryId"),
        tip ? "switch" : undefined,
      );
      const restored =
        draft === undefined || (tip && draft === "")
          ? undefined
          : recoverSkillPrompt(draft);
      if (tip) {
        // Same session and URL: leave the shell, sidebar and file tabs mounted.
        const view = await deps.workspace.viewSession(id, {
          deferToolOutput: true,
        });
        if (!view) return c.notFound();
        return c.html(
          await ctx.sessionPage(view, {
            fragment: true,
            draft: restored?.text,
            skills: restored?.skills,
          }),
        );
      }
      if (!restored) return page(c, id);
      return page(c, id, restored.text, [], restored.skills ?? []);
    });
  });

  app.post("/sessions/:id/rewind", async (c) => {
    const id = c.req.param("id");
    const form = await c.req.formData();
    return guard(c, async () => {
      const draft = await deps.workspace.rewind(id, field(form, "entryId"));
      return page(c, id, draft.text, draft.images, draft.skills ?? []);
    });
  });

  /** The full body behind a truncated tool result. */
  app.get("/sessions/:id/entries/:entryId/tool-result/:callId", async (c) => {
    const id = c.req.param("id");
    const call = await deps.workspace.toolCall(
      id,
      c.req.param("entryId"),
      c.req.param("callId"),
    );
    if (!call) return c.notFound();
    const cwd = await deps.workspace.sessionFolder(id);
    return c.html(
      <ToolBody
        call={call}
        actions={{ sessionId: id, cwd: cwd ?? "", starred: new Set() }}
        full={c.req.query("full") === "1"}
      />,
    );
  });
}
