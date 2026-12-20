import { baseName } from "@core/file-types";
import { samePath } from "@core/path-access";
import type { NewSessionView } from "@core/workspace";
import type { DirectoryFavorites } from "@core/web-settings";
import type { ProjectEntry } from "@core/sessions";
import { shortPath } from "@core/workspaces";
import {
  ChevronDownIcon,
  ChevronRightIcon,
  ParentFolderIcon,
  PickerFolderIcon,
  ProjectFolderIcon,
  SmallPlusIcon,
  SpinnerIcon,
} from "./icons.tsx";
import { ConfigButton } from "./ConfigControls.tsx";

// Choosing the working folder of a new session, on the blank composer: the
// folder picker, a menu of the store's projects and their folders
// (components/ProjectFolderGroup.tsx), and the "Custom path…" dialog it
// opens, pi-web's DirectoryPicker (components/DirectoryPicker.tsx). The dialog
// lists directory names, walks into them, and commits the folder it is
// standing in. Validating that folder is what grants access to it.

const PANEL = "#directory-picker-panel";

/** The panel: header, path form, listing and footer. Navigation swaps it whole. */
export function BrowsePane({
  path,
  parentPath,
  directories,
  error,
}: {
  path: string;
  parentPath: string | null;
  directories: { name: string; path: string }[];
  error?: string;
}) {
  const go = (target: string) =>
    `/workspaces/browse?path=${encodeURIComponent(target)}`;
  return (
    <div id="directory-picker-panel" class="directory-picker-panel">
      <div class="directory-picker-header">
        <div class="directory-picker-heading">
          <div class="directory-picker-title">Select directory</div>
        </div>
        {/* A dialog form keeps Close working without script. */}
        <form method="dialog" class="directory-picker-close-form">
          <button
            type="submit"
            title="Close"
            aria-label="Close"
            class="directory-picker-close"
          >
            ×
          </button>
        </form>
      </div>

      <form
        hx-get="/workspaces/browse"
        hx-include="#directory-path"
        hx-target={PANEL}
        hx-swap="outerHTML"
        class="directory-picker-navigation"
      >
        <button
          class="directory-picker-back"
          type="button"
          title="Go to parent directory"
          aria-label="Go to parent directory"
          disabled={parentPath === null}
          {...(parentPath === null
            ? {}
            : {
                "hx-get": go(parentPath),
                "hx-target": PANEL,
                "hx-swap": "outerHTML",
              })}
        >
          <ParentFolderIcon />
        </button>
        <label for="directory-path" class="sr-only">
          Directory path
        </label>
        <input
          class="directory-picker-path"
          id="directory-path"
          name="path"
          type="text"
          value={path}
          placeholder="/path/to/project or ~/project"
          autofocus
          autocomplete="off"
          spellcheck={false}
        />
        <button
          class="directory-picker-action directory-picker-go"
          type="submit"
          title="Go to directory"
        >
          Go
        </button>
      </form>

      <div class="directory-picker-list">
        {directories.length === 0 ? (
          <div class="directory-picker-empty">No subdirectories</div>
        ) : null}
        {directories.map((entry) => (
          <button
            class="directory-picker-entry"
            type="button"
            title={entry.path}
            hx-get={go(entry.path)}
            hx-target={PANEL}
            hx-swap="outerHTML"
          >
            <PickerFolderIcon />
            <span class="directory-picker-entry-name">{entry.name}</span>
          </button>
        ))}
        {error === undefined ? null : (
          <div role="alert" class="directory-picker-error">
            {error}
          </div>
        )}
      </div>

      <div class="directory-picker-footer">
        <form method="dialog">
          <ConfigButton class="directory-picker-action" type="submit">
            Cancel
          </ConfigButton>
        </form>
        <ConfigButton
          class="directory-picker-action"
          variant="primary"
          type="button"
          title="Select current directory"
          hx-post="/workspaces/validate"
          hx-vals={JSON.stringify({ cwd: path })}
          hx-include="#directory-picker [name=favorite]"
          hx-target="#session-region"
          hx-swap="none"
        >
          Select this folder
        </ConfigButton>
      </div>
    </div>
  );
}

/** The dialog the panel lives in. `client/dialogs.ts` makes it a real modal. */
export function DirectoryPicker(props: {
  favorite?: number;
  path: string;
  parentPath: string | null;
  directories: { name: string; path: string }[];
  error?: string;
}) {
  return (
    <dialog
      id="directory-picker"
      class="directory-picker-dialog"
      aria-label={
        props.favorite === undefined
          ? "Select directory"
          : "Select favorite directory"
      }
      data-modal
      open
    >
      {/* The slot belongs to this dialog, outside every navigation swap. */}
      {props.favorite !== undefined ? (
        <input type="hidden" name="favorite" value={props.favorite} />
      ) : null}
      <BrowsePane {...props} />
    </dialog>
  );
}

/** How many projects it takes before the selector needs a filter box. */
const FILTER_FROM = 8;

/**
 * The workspace pill and the menu it anchors: a native popover positioned by
 * CSS anchor positioning. The list is fetched when the popover opens — a real
 * store holds hundreds of projects.
 */
export function ProjectSelect({ cwd, home }: { cwd: string; home?: string }) {
  const folder = cwd;
  const chosen = folder !== "";
  return (
    <div id="project-picker" class="sidebar-project-picker">
      <button
        type="button"
        id="project-select"
        class={`sidebar-project-select anchor-sidebar-project${chosen ? " is-chosen" : ""}`}
        popovertarget="sidebar-project-menu"
        aria-label="Working directory for new session"
        data-cwd={folder}
        title={folder}
      >
        {chosen ? (
          <PathLabel text={shortPath(folder, home)} />
        ) : (
          <span class="sidebar-project-placeholder">Select project…</span>
        )}
        <ChevronDownIcon />
      </button>
      <ProjectMenu id="sidebar-project-menu" />
    </div>
  );
}

function chooseFolder(cwd: string, favorite?: number) {
  return favorite === undefined
    ? {
        "hx-get": `/new?${new URLSearchParams({ cwd }).toString()}`,
        "hx-target": "#session-region",
        "hx-swap": "outerHTML",
        "hx-push-url": "true",
      }
    : {
        "hx-post": "/workspaces/validate",
        "hx-vals": JSON.stringify({ cwd, favorite }),
        "hx-target": "#session-region",
        "hx-swap": "none",
      };
}

/** Each native trigger owns its mode, even if another menu is still loading. */
function ProjectMenu({
  id,
  favorite,
  cwd,
  disabled,
}: {
  id: string;
  favorite?: number;
  cwd?: string;
  disabled?: boolean;
}) {
  return (
    <div
      id={id}
      class="anchored-menu menu-surface opens-down menu-sidebar-project"
      popover="auto"
      hx-get={
        favorite === undefined
          ? "/sidebar/projects"
          : `/sidebar/projects?favorite=${String(favorite)}`
      }
      hx-trigger="toggle once"
      hx-target={`#${id}-loading`}
      hx-swap="outerHTML"
    >
      {favorite !== undefined && cwd !== undefined ? (
        <button
          type="button"
          class="menu-item"
          disabled={disabled}
          title={cwd}
          {...chooseFolder(cwd, favorite)}
        >
          Use current directory
        </button>
      ) : null}
      <div id={`${id}-loading`} class="sidebar-project-message" role="status">
        Loading...
      </div>
    </div>
  );
}

export function FavoriteSlots({
  cwd,
  available,
  favorites,
}: Pick<NewSessionView, "cwd" | "available" | "favorites">) {
  // Web can update before the backend supports favorite assignments.
  if (!favorites) return null;
  const alreadySaved = favorites.some(
    (item) => item && samePath(item.path, cwd),
  );
  return (
    <div id="directory-favorites" class="directory-favorites">
      {favorites.map((item, slot) => {
        const menu = `favorite-menu-${String(slot)}`;
        const action = `favorite-action-${String(slot)}`;
        if (!item)
          return (
            <div class="directory-favorite is-empty">
              <button
                type="button"
                id={action}
                class="favorite-add"
                popovertarget={menu}
                aria-label={`Add favorite ${String(slot + 1)}`}
              >
                + Add favorite
              </button>
              <ProjectMenu
                id={menu}
                favorite={slot}
                cwd={cwd}
                disabled={!available || alreadySaved}
              />
            </div>
          );
        const { path } = item;
        return (
          <div class="directory-favorite">
            <button
              type="button"
              class="favorite-select"
              title={path}
              aria-current={samePath(path, cwd) ? "true" : undefined}
              disabled={!item.available}
              {...chooseFolder(path)}
            >
              {baseName(path) || path}
            </button>
            <button
              type="button"
              id={action}
              class="favorite-clear"
              title="Clear favorite"
              aria-label={`Clear favorite ${String(slot + 1)}: ${path}`}
              hx-post="/workspaces/favorites/clear"
              hx-sync="#directory-favorites:drop"
              hx-vals={JSON.stringify({ favorite: slot, path })}
              hx-target="#directory-favorites"
              hx-swap="outerHTML"
            >
              ×
            </button>
          </div>
        );
      })}
    </div>
  );
}

/**
 * pi-web's PathLabel: right-to-left text so a long path keeps its tail and
 * loses its head to the ellipsis.
 */
function PathLabel({ text }: { text: string }) {
  return (
    <span class="sidebar-project-path">
      <span>{text}</span>
    </span>
  );
}

type Assignment = { slot: number; paths: DirectoryFavorites };

/** The menu's contents: every project, with a filter box once there are many. */
export function ProjectPicker({
  projects,
  assignment,
  cwd,
  home,
}: {
  projects: ProjectEntry[];
  assignment?: Assignment;
  cwd?: string;
  home?: string;
}) {
  return (
    <>
      {projects.length > FILTER_FROM ? (
        <div class="menu-filter-row">
          {/* No autofocus: pi-web renders this field with the sidebar, long
              before the popover opens, so React's autoFocus never fires and
              the box opens unfocused, with no ring and no caret. */}
          <input
            data-project-filter
            class="menu-filter"
            placeholder="Filter projects…"
            aria-label="Filter projects"
          />
        </div>
      ) : null}
      <div class="sidebar-project-list">
        {projects.map((project) => (
          <ProjectFolderGroup
            project={project}
            assignment={assignment}
            selected={project.folders.some((folder) => folder.path === cwd)}
            cwd={cwd}
            home={home}
          />
        ))}
        <div data-project-empty class="sidebar-project-message" hidden>
          No matching projects
        </div>
      </div>
      <button
        type="button"
        class="menu-item"
        hx-get={
          assignment
            ? `/workspaces/picker?favorite=${String(assignment.slot)}`
            : "/workspaces/picker"
        }
        hx-target="#dialogs"
        hx-sync="#dialogs:replace"
        hx-swap="innerHTML"
      >
        <SmallPlusIcon />
        <span>Custom path…</span>
      </button>
    </>
  );
}

/** Running counts when the directory menu is opened. */
function ProjectActivity({ running }: { running: number }) {
  return (
    <span class="project-activity" hidden={running === 0}>
      {running > 0 ? (
        <span
          class="project-running"
          title="Agent running…"
          aria-label={`Agent running… (${String(running)})`}
        >
          <SpinnerIcon size={10} />
          {String(running)}
        </span>
      ) : null}
    </span>
  );
}

/** One project row, and the working folders under it when there are several. */
function ProjectFolderGroup({
  project,
  assignment,
  selected,
  cwd,
  home,
}: {
  project: ProjectEntry;
  assignment?: Assignment;
  selected: boolean;
  cwd?: string;
  home?: string;
}) {
  const only = project.folders.length === 1 ? project.folders[0] : undefined;
  const chosen = selected ? cwd : undefined;
  return (
    <div class="project-folder-group" data-project-key={project.key}>
      {only === undefined ? (
        <details open={selected}>
          <summary class="menu-item project-folder-row">
            <ChevronRightIcon />
            <FolderLabel
              name={baseName(project.key)}
              path={project.key}
              home={home}
            />
            <ProjectActivity running={project.running} />
          </summary>
          {project.folders.map((folder) => (
            <ProjectFolderRow
              folder={folder}
              assignment={assignment}
              name={baseName(folder.path)}
              current={folder.path === chosen}
              child
              home={home}
            />
          ))}
        </details>
      ) : (
        <ProjectFolderRow
          folder={only}
          assignment={assignment}
          name={baseName(project.key)}
          current={only.path === chosen}
          activity={<ProjectActivity running={project.running} />}
          home={home}
        />
      )}
    </div>
  );
}

function FolderLabel({
  name,
  path,
  home,
}: {
  name: string;
  path: string;
  home?: string;
}) {
  return (
    <span class="project-folder-label">
      <span>{name}</span>
      {/* pi-web's ProjectFolderGroup shortens only paths *under* home
          (`startsWith(homeDir + "/")`), so the home folder itself keeps its
          full spelling here where the workspace pill would write "~". */}
      <span class="project-folder-path">
        {path === home ? path : shortPath(path, home)}
      </span>
    </span>
  );
}

function ProjectFolderRow({
  folder,
  assignment,
  name,
  current,
  child,
  activity,
  home,
}: {
  folder: { path: string; available?: boolean };
  assignment?: Assignment;
  name: string;
  current: boolean;
  child?: boolean;
  activity?: unknown;
  home?: string;
}) {
  const { path } = folder;
  const unavailable = folder.available === false;
  const duplicate = assignment?.paths.some(
    (saved) => saved !== null && samePath(path, saved),
  );
  return (
    <button
      type="button"
      class={
        child === true
          ? "menu-item project-folder-row project-folder-child"
          : "menu-item project-folder-row"
      }
      aria-current={current ? "true" : undefined}
      title={path}
      disabled={unavailable || duplicate}
      data-unavailable={unavailable || undefined}
      {...chooseFolder(path, assignment?.slot)}
    >
      <ProjectFolderIcon />
      <FolderLabel name={name} path={path} home={home} />
      {activity}
      {current ? <span aria-hidden="true">✓</span> : null}
    </button>
  );
}
