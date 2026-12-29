import { plural } from "@core/plural";
import { baseName } from "@core/file-types";
import { settingsUrl } from "@web/settings-url";
import {
  isSubagentSession,
  relativeTime,
  type SessionRowMetadata,
  sessionTitle,
  type SessionSummary,
} from "@core/sessions";
import { Partial } from "@web/views/Partial";
import type { SidebarView } from "@core/workspace";
import { ExplorerSection } from "./Files.tsx";
import {
  ActiveDotIcon,
  BranchBadgeIcon,
  CloseIcon,
  ExpandViewIcon,
  MoreDotsIcon,
  PlusIcon,
  SettingsSectionIcon,
  SpinnerIcon,
  StarIcon,
  StoppedRingIcon,
} from "./icons.tsx";

// The sidebar: pi-web's header block, session rows and the explorer below
// them (components/SessionSidebar.tsx, SessionItem.tsx). The explorer's own
// markup is the files area's (Files.tsx). Presentation lives in
// areas/sidebar.css.

export type Row = { summary: SessionSummary; metadata: SessionRowMetadata };

/**
 * Running, live or stopped. The client projects shared unread activity as
 * `.session-indicator-unread` and the `--info` tint over this status icon.
 */
function SessionIndicator({ summary }: { summary: SessionSummary }) {
  const [label, state, icon] = summary.running
    ? (["Agent running…", "running", <SpinnerIcon />] as const)
    : summary.live
      ? (["Session active", "active", <ActiveDotIcon />] as const)
      : (["Session stopped", "stopped", <StoppedRingIcon />] as const);
  return (
    <span
      class={`session-indicator is-${state}`}
      data-status={label}
      title={label}
      aria-label={label}
    >
      {icon}
    </span>
  );
}

function RowMenu({ summary, metadata }: Row) {
  const id = summary.id;
  const target = `#row-${id}`;
  const item = (label: string, path: string, danger?: boolean) => (
    <button
      type="button"
      class={danger === true ? "menu-item menu-item-danger" : "menu-item"}
      hx-post={`/sessions/${id}/${path}`}
      hx-target={target}
      hx-swap="outerHTML"
      hx-confirm={
        danger === true ? "Delete this session and its transcript?" : undefined
      }
    >
      {label}
    </button>
  );
  return (
    <div
      id={`row-menu-${id}`}
      class="session-row-menu menu-surface"
      popover="auto"
      role="group"
      aria-label={`Session actions for ${sessionTitle(summary, metadata)}`}
    >
      {summary.live === true
        ? item("Stop", "stop")
        : item("Activate", "activate")}
      <button
        type="button"
        class="menu-item"
        hx-get={`/sessions/${id}/rename`}
        hx-target={target}
        hx-swap="outerHTML"
      >
        Rename
      </button>
      {metadata.starCount > 0 ? item("Clear all stars", "stars/clear") : null}
      {item("Delete", "delete", true)}
    </div>
  );
}

/** Inspection rows have no actions. Reveal their full identity without navigating. */
function SessionDetails({
  summary,
  title,
}: {
  summary: SessionSummary;
  title: string;
}) {
  const id = `row-details-${summary.id}`;
  return (
    <>
      <button
        type="button"
        class="session-details-trigger"
        popovertarget={id}
        aria-label={`Session details for ${title}`}
        title="Session details"
      >
        <ExpandViewIcon />
      </button>
      <div
        id={id}
        class="session-row-details menu-surface"
        popover="auto"
        role="group"
        aria-label="Session details"
        tabindex={-1}
        autofocus
      >
        <strong>{title}</strong>
        <dl>
          <dt>
            {summary.cwdAvailable === false
              ? "Working directory unavailable"
              : "Working directory"}
          </dt>
          <dd>{summary.cwd}</dd>
          {summary.branch !== undefined && (
            <>
              <dt>
                {summary.isWorktree === true ? "Worktree branch" : "Branch"}
              </dt>
              <dd>{summary.branch}</dd>
            </>
          )}
          <dt>Last modified</dt>
          <dd>{summary.modifiedAt}</dd>
        </dl>
      </div>
    </>
  );
}

/** The row while it is being renamed: pi-web swaps the whole row for an input. */
export function RenameRow({ summary, metadata }: Row) {
  const id = summary.id;
  const title = sessionTitle(summary, metadata);
  return (
    <form
      id={`row-${id}`}
      class="session-row is-renaming"
      data-session-id={id}
      hx-post={`/sessions/${id}/rename`}
      hx-target="this"
      hx-swap="outerHTML"
    >
      <span id={`session-name-${id}`} hidden>
        {title}
      </span>
      <input
        name="name"
        value={metadata.name ?? summary.name ?? ""}
        aria-label={`Rename session ${title}`}
        autofocus
        autocomplete="off"
        hx-get={`/sessions/${id}/row`}
        hx-trigger="keyup[key=='Escape']"
        hx-target={`#row-${id}`}
        hx-swap="outerHTML"
        class="session-rename-input"
      />
    </form>
  );
}

function locationKey(summary: SessionSummary): string {
  return JSON.stringify([
    summary.cwd,
    summary.branch,
    summary.isWorktree === true,
    summary.cwdAvailable !== false,
  ]);
}

/** One complete sidebar row, shared by pages and live updates. */
export function SessionRow({
  summary,
  metadata,
  activeId,
  oob,
  repeated = false,
}: Row & { activeId?: string; oob?: boolean; repeated?: boolean }) {
  const id = summary.id;
  const title = sessionTitle(summary, metadata);
  const selected = id === activeId;
  const menuId = `row-menu-${id}`;
  const inspectionOnly = isSubagentSession(summary);
  return (
    <div
      id={`row-${id}`}
      data-location-key={locationKey(summary)}
      class={`session-row${repeated ? " is-repeated" : ""}${selected ? " is-selected" : ""}${summary.live === true ? " is-live" : ""}${inspectionOnly ? " is-inspection" : ""}`}
      data-session-id={id}
      hx-swap-oob={oob === true ? "true" : undefined}
    >
      <a href={`/sessions/${id}`} class="session-row-link">
        {inspectionOnly ? null : <SessionIndicator summary={summary} />}
        <div id={`session-name-${id}`} title={title} class="session-row-title">
          <span class="session-title-text">{title}</span>
        </div>
        <div
          class={`session-row-location${summary.cwdAvailable === false ? " is-unavailable" : ""}`}
        >
          <span
            class="session-row-folder"
            title={
              summary.cwdAvailable === false
                ? `${summary.cwd} (Working directory unavailable)`
                : summary.cwd
            }
          >
            {baseName(summary.cwd) || summary.cwd}
          </span>
          {summary.branch === undefined ? null : (
            <span
              title={`${summary.isWorktree === true ? "Worktree" : "Branch"}: ${summary.branch}`}
              class="session-row-branch"
            >
              <BranchBadgeIcon />
              <span class="session-branch-name">{summary.branch}</span>
            </span>
          )}
        </div>
        <div class="session-row-meta">
          <span
            title={summary.modifiedAt}
            data-session-modified-at={summary.modifiedAt}
            class="session-row-time"
          >
            {relativeTime(summary.modifiedAt)}
          </span>
          <span class="session-counts">
            {metadata.starCount > 0 ? (
              <span
                class="session-star-count"
                title={plural(metadata.starCount, "starred answer")}
              >
                <span aria-hidden="true">
                  {metadata.starCount.toLocaleString("en")}
                </span>
                <span class="sr-only">
                  {plural(metadata.starCount, "starred answer")}
                </span>
                <StarIcon size={11} filled />
              </span>
            ) : null}
            <span
              class="session-message-count"
              title={plural(metadata.messageCount, "msg")}
            >
              {plural(metadata.messageCount, "msg")}
            </span>
          </span>
        </div>
      </a>
      <div class="session-row-actions">
        {/* Ctrl+Shift+1–9 replace the first nine visible menu triggers while
            Control and Shift are held. Positions are a browser-side count — a
            row re-rendered on its own does not know its position — so
            client/sidebar.ts fills this in and decides what shows. */}
        <kbd class="session-shortcut" aria-hidden="true" hidden />
        {inspectionOnly ? (
          <SessionDetails summary={summary} title={title} />
        ) : (
          <button
            type="button"
            class="session-menu-trigger"
            popovertarget={menuId}
            aria-label={`Session actions for ${title}`}
            aria-controls={menuId}
          >
            <MoreDotsIcon size={16} radius={1.8} />
          </button>
        )}
      </div>
      {inspectionOnly ? null : (
        <RowMenu summary={summary} metadata={metadata} />
      )}
    </div>
  );
}

/** Row actions replace only the body, leaving its disclosure and children intact. */
function SessionNode({
  row,
  repeated,
  activeId,
}: {
  row: SidebarView["rows"][number];
  repeated: boolean;
  activeId?: string;
}) {
  const { summary, childCount = 0, children } = row;
  return (
    <div id={`node-${summary.id}`} class="session-node">
      <SessionRow {...row} activeId={activeId} repeated={repeated} />
      {childCount > 0 ? (
        <details
          class="session-children"
          data-parent-session-id={summary.id}
          open={children !== undefined}
        >
          {/* Reference the row's current name, even after a row-only rename. */}
          <summary
            class="session-children-toggle"
            aria-labelledby={`child-count-${summary.id} session-name-${summary.id}`}
          >
            <span class="session-children-closed" aria-hidden="true">
              ▸
            </span>
            <span class="session-children-open" aria-hidden="true">
              ▾
            </span>
            <span id={`child-count-${summary.id}`} aria-hidden="true">
              {plural(childCount, "sub-session")}
              <span class="sr-only"> under</span>
            </span>
          </summary>
          <div class="session-subtree">
            {children === undefined ? (
              <div
                class="session-children-loading"
                hx-get={`/sidebar/rows?parent=${summary.id}`}
                hx-trigger="load[this.closest('details').open], web-pi:children"
                hx-sync="this:drop"
                hx-target="this"
                hx-swap="outerHTML"
              >
                Loading sub-sessions…
              </div>
            ) : (
              <SessionRows view={children} activeId={activeId} />
            )}
          </div>
        </details>
      ) : null}
    </div>
  );
}

/** One page of siblings, plus the sentinel that fetches the page after it. */
export function SessionRows({
  view,
  activeId,
}: {
  view: SidebarView;
  activeId?: string;
}) {
  const query = new URLSearchParams({ after: String(view.nextOffset) });
  if (view.parentId !== undefined) query.set("parent", view.parentId);
  return (
    <>
      {view.excludedId && <template data-filtered-session={view.excludedId} />}
      {view.parentId === undefined &&
      view.rows.length === 0 &&
      view.nextOffset === undefined ? (
        <div class="session-list-empty">
          {view.starredOnly
            ? "No sessions with starred answers"
            : "No sessions found"}
        </div>
      ) : null}
      {view.parentId !== undefined &&
      view.rows.length === 0 &&
      view.nextOffset === undefined ? (
        <div class="session-children-loading">No more sub-sessions</div>
      ) : null}
      {view.rows.map((row, i) => {
        const previous = view.rows[i - 1];
        return (
          <SessionNode
            row={row}
            activeId={activeId}
            repeated={
              previous !== undefined &&
              locationKey(row.summary) === locationKey(previous.summary)
            }
          />
        );
      })}
      {view.nextOffset !== undefined ? (
        <div
          class="session-rows-loading"
          hx-get={`/sidebar/rows?${query.toString()}`}
          hx-trigger="intersect once"
          hx-target="this"
          hx-swap="outerHTML"
        >
          Loading more sessions…
        </div>
      ) : null}
    </>
  );
}

export function SessionList({
  view,
  activeId,
  partial,
}: {
  view: SidebarView;
  activeId?: string;
  partial?: boolean;
}) {
  const body = (
    <>
      <SessionRows view={view} activeId={activeId} />
    </>
  );
  return partial === true ? (
    <Partial target="#session-list">{body}</Partial>
  ) : (
    <div id="session-list" class="session-list" hx-sync="#sidebar:drop">
      {body}
    </div>
  );
}

/** The list survives navigation; switching filters replaces only this owner. */
export function SessionNav({
  view,
  activeId,
}: {
  view: SidebarView;
  activeId?: string | undefined;
}) {
  return (
    <div
      id="session-nav"
      class="sidebar-session-nav"
      data-starred-only={view.starredOnly ? "true" : "false"}
    >
      <SessionList view={view} activeId={activeId} />
    </div>
  );
}

export function StarredFilter({ active = false }: { active?: boolean }) {
  return (
    <button
      id="starred-filter"
      type="button"
      class="sidebar-icon-button sidebar-starred-filter"
      aria-label="Starred only: sessions with starred answers"
      aria-controls="session-nav"
      aria-pressed={active ? "true" : "false"}
      title={
        active ? "Show all sessions" : "Only sessions with starred answers"
      }
      hx-get={`/sidebar?starred=${active ? "0" : "1"}`}
      hx-target="#session-nav"
      hx-swap="outerHTML"
      hx-sync="#sidebar:replace"
    >
      {active ? (
        <>
          <StarIcon size={12} filled />
          Starred only
          <span class="sidebar-filter-idle">
            <CloseIcon size={12} />
          </span>
        </>
      ) : (
        <span class="sidebar-filter-idle">
          <StarIcon size={16} />
        </span>
      )}
      <span class="sidebar-filter-pending" aria-hidden="true">
        <SpinnerIcon size={active ? 12 : 16} />
      </span>
    </button>
  );
}

export function Sidebar({
  view,
  activeId,
  cwd,
}: {
  view: SidebarView;
  activeId?: string;
  cwd?: string;
}) {
  return (
    <div id="sidebar" class="sidebar">
      <div class="sidebar-header">
        <div class="sidebar-header-row">
          <span class="sidebar-brand">web-pi</span>
          <div class="sidebar-header-actions">
            <StarredFilter active={view.starredOnly} />
            <a
              class="sidebar-icon-button"
              href="/new"
              data-session-link
              title="New session"
              aria-label="New session"
              aria-keyshortcuts="Meta+K Control+K"
            >
              <kbd
                class="new-session-shortcut"
                hidden
                data-shortcut="K"
                aria-hidden="true"
              >
                ⌘K
              </kbd>
              <span class="new-session-plus">
                <PlusIcon />
              </span>
            </a>
            <a
              class="sidebar-icon-button"
              href={settingsUrl(activeId ?? "", cwd ?? "")}
              data-settings-link
              title="Settings"
              aria-label="Settings"
            >
              <SettingsSectionIcon section="general" size={15} width={2} />
            </a>
          </div>
        </div>
      </div>
      <div
        id="sidebar-events"
        hx-sse:connect="/events"
        hx-trigger="web-pi:sse-start"
        hx-swap="none"
      />
      <SessionNav view={view} activeId={activeId} />
      {/* pi-web shows the explorer for whichever folder is selected, with or
          without a session open (AppShell.tsx L2429). */}
      {cwd === undefined || cwd === "" ? null : (
        <ExplorerSection sessionId={activeId} cwd={cwd} />
      )}
    </div>
  );
}
