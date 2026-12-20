// The global session list, directory choices and shared lifecycle stream.
import { CWD_COOKIE, STARRED_COOKIE } from "@core/cookies";
import { FileAccessError } from "@core/path-access";
import { type RuntimeEvent } from "@core/ports";
import { isSessionId } from "@core/sessions";
import {
  SessionNav,
  StarredFilter,
  RenameRow,
  SessionList,
  SessionRows,
} from "@web/views/Sidebar";
import {
  BrowsePane,
  DirectoryPicker,
  FavoriteSlots,
  ProjectPicker,
} from "@web/views/Workspace";
import { Partial } from "@web/views/Partial";
import { streamSSE } from "hono/streaming";
import {
  type RouteContext,
  type WebApp,
  currentSessionId,
  starredOnly,
  errorText,
  field,
  rawField,
  html,
  hxTrigger,
  sessionLocation,
  toastHeader,
} from "./shared.ts";

function favoriteSlot(value: unknown): 0 | 1 {
  if (value === "0") return 0;
  if (value === "1") return 1;
  throw new FileAccessError("Invalid favorite slot", 400);
}

export function sidebarRoutes(app: WebApp, ctx: RouteContext): void {
  const { deps, sidebarOf, remember, currentCwd, newCwd, row, guard } = ctx;

  app.get("/sidebar", async (c) => {
    // Bookmarked folder-selection URLs still open that folder's blank
    // composer. A project key alone is no longer a filter or a selection.
    const cwd = c.req.query("cwd");
    if (cwd) return c.redirect(`/new?cwd=${encodeURIComponent(cwd)}`);
    const activeId = currentSessionId(c);
    const view = await sidebarOf(c, activeId);
    if (c.req.query("starred") !== undefined)
      remember(c, STARRED_COOKIE, String(starredOnly(c)));
    return c.html(
      <>
        <SessionNav view={view} activeId={activeId} />
        <Partial target="#starred-filter" swap="outerHTML">
          <StarredFilter active={view.starredOnly} />
        </Partial>
      </>,
    );
  });

  /** Session-derived options, without reading any transcript metadata. */
  app.get("/sidebar/projects", (c) =>
    guard(c, async () => {
      const favorite = c.req.query("favorite");
      const assignment =
        favorite === undefined
          ? undefined
          : {
              slot: favoriteSlot(favorite),
              paths: (await deps.workspace.webSettings()).directoryFavorites,
            };
      return c.html(
        <ProjectPicker
          assignment={assignment}
          projects={await deps.workspace.projects()}
          cwd={await currentCwd(c)}
          home={deps.home}
        />,
      );
    }),
  );

  app.get("/sidebar/rows", async (c) => {
    const offset = Number(c.req.query("after") ?? "0");
    if (!Number.isInteger(offset) || offset < 0) return c.notFound();
    const parentId = c.req.query("parent");
    if (parentId !== undefined && !isSessionId(parentId)) return c.notFound();
    const activeId = currentSessionId(c);
    const view = await deps.workspace.sidebar({
      offset,
      starredOnly: starredOnly(c),
      ...(parentId === undefined ? {} : { parentId }),
      ...(activeId === undefined ? {} : { selectedId: activeId }),
    });
    return c.html(<SessionRows view={view} activeId={activeId} />);
  });

  app.get("/sessions/:id/row", (c) => row(c, c.req.param("id")));

  app.post("/sessions/:id/read", async (c) => {
    const id = c.req.param("id");
    const form = await c.req.formData();
    const version = field(form, "version");
    if (!isSessionId(id) || !version)
      return c.text("Invalid activity acknowledgment", 400);
    try {
      await deps.workspace.acknowledgeActivity(id, version);
      return c.body(null, 204);
    } catch {
      return c.text(
        "Cannot save activity acknowledgment. Resolve server storage errors and reload to try again.",
        500,
      );
    }
  });

  for (const [path, act] of [
    ["stop", (id: string) => deps.workspace.stop(id)],
    ["activate", (id: string) => deps.workspace.activate(id)],
    ["stars/clear", (id: string) => deps.workspace.clearStars(id)],
  ] as const) {
    app.post(`/sessions/:id/${path}`, async (c) => {
      const id = c.req.param("id");
      return guard(c, async () => {
        await act(id);
        if (path === "stars/clear" && starredOnly(c))
          return c.html(
            <SessionList
              view={await sidebarOf(c, currentSessionId(c))}
              activeId={currentSessionId(c)}
              partial
            />,
          );
        return row(c, id);
      });
    });
  }

  app.get("/sessions/:id/rename", async (c) => {
    const id = c.req.param("id");
    return guard(c, async () => {
      await deps.workspace.requireWritableSession(id);
      const found = await deps.workspace.row(id);
      return found ? c.html(<RenameRow {...found} />) : c.notFound();
    });
  });

  app.post("/sessions/:id/rename", async (c) => {
    const id = c.req.param("id");
    const form = await c.req.formData();
    return guard(c, async () => {
      await deps.workspace.rename(id, field(form, "name"));
      return row(c, id);
    });
  });

  app.post("/sessions/:id/delete", async (c) => {
    const id = c.req.param("id");
    return guard(c, async () => {
      await deps.workspace.remove(id);
      const activeId = currentSessionId(c);
      if (activeId === id) {
        if (c.req.header("HX-Request") === "true") {
          sessionLocation(c, `/new?cwd=${encodeURIComponent(newCwd(c))}`);
          // HX-Location skips the response body. Refresh the surviving tree too.
          hxTrigger(c, { "web-pi:sidebar-refresh": {} });
        } else c.header("HX-Redirect", "/new");
        return c.body(null, 200);
      }
      const view = await sidebarOf(c, activeId);
      return c.html(<SessionList view={view} activeId={activeId} partial />);
    });
  });

  app.post("/sessions/:id/clone", async (c) => {
    const id = c.req.param("id");
    return guard(c, async () => {
      const cloned = await deps.workspace.clone(id);
      sessionLocation(c, `/sessions/${cloned}`);
      return c.body(null, 200);
    });
  });

  app.get("/workspaces/picker", (c) =>
    guard(c, async () => {
      const favorite = c.req.query("favorite");
      const slot = favorite === undefined ? undefined : favoriteSlot(favorite);
      const browse = await deps.workspace
        .browse(await currentCwd(c))
        .catch(() => deps.workspace.browse());
      return c.html(<DirectoryPicker {...browse} favorite={slot} />);
    }),
  );

  // Browsing exposes names only. Validation, not browsing, grants file access.
  app.get("/workspaces/browse", async (c) => {
    const path = c.req.query("path");
    try {
      const listing = await deps.workspace.browse(
        !path?.trim() ? undefined : path,
      );
      return await c.html(<BrowsePane {...listing} />);
    } catch (error) {
      const listing = await deps.workspace.browse();
      return c.html(<BrowsePane {...listing} error={errorText(error)} />);
    }
  });

  app.post("/workspaces/favorites/clear", (c) =>
    guard(c, async () => {
      const form = await c.req.formData();
      const cwd = await currentCwd(c);
      const choices = await deps.workspace.clearDirectoryFavorite(
        favoriteSlot(form.get("favorite")),
        rawField(form, "path"),
        cwd,
      );
      return c.html(<FavoriteSlots cwd={cwd} {...choices} />);
    }),
  );

  app.post("/workspaces/validate", async (c) => {
    const form = await c.req.formData();
    try {
      const favorite = form.has("favorite")
        ? favoriteSlot(form.get("favorite"))
        : undefined;
      const chosen = await deps.workspace.validateFolder(
        favorite === undefined ? field(form, "cwd") : rawField(form, "cwd"),
        favorite,
      );
      if (c.req.header("HX-Request") !== "true") {
        remember(c, CWD_COOKIE, chosen.cwd);
        return c.json({ ...chosen, projectKey: chosen.projectRoot });
      }
      // Only a winning region navigation commits the browser preference.
      sessionLocation(c, `/new?cwd=${encodeURIComponent(chosen.cwd)}`);
      return c.body(null, 200);
    } catch (error) {
      if (c.req.header("HX-Request") === "true") {
        toastHeader(c, errorText(error));
        c.header("HX-Reswap", "none");
        return c.body(null, 200);
      }
      if (error instanceof FileAccessError)
        return c.json({ error: error.message }, error.status);
      return c.json({ error: "Cannot use that folder" }, 400);
    }
  });

  /**
   * Lifecycle changes can change ordering across every directory. A finished
   * turn also marks its row unread; a completed run, by the run-completion
   * rule, is what rings another tab's tone, and changes nothing in the list.
   */
  app.get("/events", (c) =>
    streamSSE(c, async (stream) => {
      let queue: Promise<void> = Promise.resolve();
      let closed = false;
      let queued = 0;
      const enqueue = (task: () => Promise<void>) => {
        if (closed) return;
        if (queued >= 128) {
          stream.abort();
          return;
        }
        queued += 1;
        queue = queue
          .then(async () => {
            if (!closed) await task();
          })
          .catch(() => {
            stream.abort();
          })
          .finally(() => {
            queued -= 1;
          });
      };
      // A render that has not started yet reads the store after every event
      // queued before it, so a burst of events costs one scan of the store.
      let listWaiting = false;
      const send = (event: RuntimeEvent) => {
        if (event.type !== "completed" && !listWaiting) {
          listWaiting = true;
          enqueue(async () => {
            listWaiting = false;
            await stream.writeSSE({
              data: await html(
                <SessionList view={await sidebarOf(c)} partial />,
              ),
            });
          });
        }
        if (event.type === "finished" || event.type === "completed") {
          enqueue(() =>
            stream.writeSSE({
              event: event.type,
              data: JSON.stringify({ id: event.sessionId }),
            }),
          );
        }
      };
      let unreadData = "";
      let unreadWaiting = false;
      const sendUnread = (
        unread: import("@core/session-activity").UnreadActivity,
      ) => {
        unreadData = JSON.stringify(unread);
        if (unreadWaiting) return;
        unreadWaiting = true;
        enqueue(async () => {
          unreadWaiting = false;
          await stream.writeSSE({ event: "unread", data: unreadData });
        });
      };
      const ended = Promise.withResolvers<undefined>();
      const disconnected = () => {
        closed = true;
        ended.resolve(undefined);
        stream.abort();
      };
      stream.onAbort(disconnected);
      let unsubscribeActivity: (() => void) | undefined;
      let unsubscribe: (() => void) | undefined;
      let heartbeat: ReturnType<typeof setInterval> | undefined;
      try {
        let activityArrived = false;
        unsubscribeActivity = await deps.workspace.subscribeActivity(
          (state) => {
            activityArrived = true;
            sendUnread(state);
          },
          disconnected,
        );
        unsubscribe = await deps.workspace.subscribeSessions(
          send,
          disconnected,
        );
        const initial = await deps.workspace.unreadActivity();
        // The separate snapshot reply can trail a newer subscription event.
        if (!activityArrived) sendUnread(initial);
        heartbeat = setInterval(() => {
          enqueue(async () => {
            await stream.write(": ping\n\n");
          });
        }, 30_000);
        await ended.promise;
      } finally {
        if (heartbeat) clearInterval(heartbeat);
        unsubscribe?.();
        unsubscribeActivity?.();
      }
    }),
  );
}
