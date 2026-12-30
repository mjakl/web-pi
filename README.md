# web-pi

**Your Pi conversations, project files, and changes in one workspace.**

Read an answer, review its diff, and write the next request with both still in
view. Keep useful decisions starred, follow delegated work into its saved
conversations, and combine skills for the next task. web-pi gives the
[Pi coding agent](https://github.com/earendil-works/pi) a server-rendered
browser interface built with Hono, Hono JSX, and HTMX.

It reads the session files Pi already keeps under `~/.pi/agent` and runs live
turns in-process through Pi's SDK. History stays with Pi. Pages and fragments
come from the server, with SSE updates while a turn runs; the browser keeps no
second conversation model. Text drafts and skill selections stay local to each
session or new-session folder. Appearance, context warnings and completion sound
are shared across browsers. Browsing saved history does not start an agent.

[Install and run](#install-and-run) ·
[Explore the interface](#explore-the-interface) ·
[Run it as a service](docs/deployment.md)

![The current dark workspace: project-first session cards, a starred answer, Git diff, and follow-up draft](docs/images/file-diff.png)

_All screenshots show this Hono interface with fictional sessions and a
temporary example project. [Reproduce them](docs/screenshots.md) from a
checkout._

## Explore the interface

### Keep the change beside the conversation

Open a file from the explorer or a reference in an answer. Preview Markdown,
images, audio and PDFs as well as source. Switch between source, preview and Git
diff without leaving the conversation. Changed-file counts and added/removed
lines make the working tree easy to scan; file tabs and resizable panels let you
keep the evidence in view. Insert a file path or selected line range into the
composer when it is time to ask about the change.

### Find the answer you wanted to keep

Star a decision, explanation, or result. Sidebar counts show which sessions have
stars; the desktop conversation rail takes you to prompts and starred answers.
Hover over a prompt mark to preview it before jumping, including prompts in
history that has not loaded yet. Stars are saved in the Pi session, and the
session menu can clear them all.

The rail also shows conversation branches and compaction boundaries. Selecting a
branch changes the active path; fork a request when you want a separate
conversation. Fork and rewind restore its text and images for editing. Rewind
removes later entries.

Answers starred in pi-web are not recognized and must be starred again; see
[Behavior](docs/behavior.md#sessions-and-conversation).

![Starred release decisions and the desktop conversation rail](docs/images/session-navigation.png)

### Read the result, then inspect the process

Read the assistant’s updates and answer without scrolling past every tool call.
Expand an activity row to inspect thinking, commands and results. Failed calls
are counted on the row even if a later retry succeeds. Subagent results include
separate prompt, run-details, and raw-output disclosures. Subagent tools and
orchestration come from your installed Pi extensions.

![An expanded fictional subagent correctness review](docs/images/session-tools.png)

### Follow delegated work into its own conversation

Expand a session's **sub-sessions** to follow saved delegated work, including
nested delegations. Each child keeps its own folder and branch label. These
conversations are inspection-only: opening one reads its saved transcript. The
global sidebar shows folder, branch, activity, star counts and message counts
together, so you can move between projects without switching a filter. Subagent
tools and delegation metadata come from Pi extensions.

Saved conversations written by terminal Pi or another process update while the
page is visible. If you are reading at the bottom, new content follows along. If
you scroll up, your place and expanded details stay put; **New messages** takes
you to the latest content. The global session list also refreshes automatically,
with a manual refresh button when you need it.

![A nested delegated review with its own worktree label and inspection-only notice](docs/images/sub-sessions.png)

### Choose several skills for one request

Search the composer's **Skills** picker and select several skills together.
Manual-only skills are marked. Selections stay with the draft; sent requests
show the skill names alongside your words, keeping the transcript readable.
Recalling a request, forking it, or rewinding it restores the original text and
selected skills.

Slash completion also includes skills, prompt templates, built-in commands and
extension commands. Use `@` for project-file completion, including paths with
spaces and line ranges.

![Two skills selected in the searchable composer picker, including a manual-only testing skill](docs/images/skill-selection.png)

### Discuss a plan in more than plain text

Read formatted tables and task lists alongside the answer, and copy code
directly from a fenced block. Markdown links to local files open in the file
panel. Choose light, dark, or system appearance in Settings.

![A release plan and shell commands in light mode](docs/images/conversation-light.png)

### Keep working on a smaller screen

The mobile layout gives the conversation the screen. Open the sidebar and file
panel when you need them. The composer keeps model, reasoning and skills
controls close to the request. Enter inserts a newline on mobile; the Send
button submits when you are ready. An installable PWA supplies a separate app
window, but live sessions still need a connection to the host.

<img src="docs/images/mobile.png" width="360" alt="The release conversation and composer on an emulated mobile viewport" />

_This is browser emulation, not a physical-device test. Read
[Security](#security) before making the server reachable from another device._

## Small details that keep work moving

- **Independent drafts.** Switch conversations or choose a different folder for
  New Session without losing its text or skill selections. Image attachments
  survive in-app navigation; they do not survive a reload. Edits made while a
  submission is pending stay in the composer after that submission succeeds.
- **Steer or queue.** During a run, sending steers the current work. Hold Alt to
  queue a follow-up instead. Recall queued requests with their text and images.
- **Keyboard access.** Ctrl+Shift+1–9 opens the first nine visible sessions,
  including while composing a message. Use Control on every OS, not Command, and
  the top number row, not the numpad. Hold Ctrl+Shift to reveal the row
  shortcuts; 0 is unassigned. Up/Down in an empty composer recalls that
  conversation's requests.
- **Context in view.** Inspect token counts, context usage and active time. Set
  the context-warning threshold, compact when needed, and inspect the system
  prompt or tool definitions from the session header.
- **Load detail when needed.** Older history pages backwards. Settled tool
  bodies and older reasoning load when opened; large outputs offer a control to
  fetch the rest. Live tool arguments appear while streaming.
- **Choose the folder before sending.** New Session remembers your last explicit
  folder choice independently of the conversation you are reading. History stays
  readable after a worktree disappears. See [Worktrees](docs/worktrees.md).
- **Keep shell output deliberately.** `!command` adds output to the agent's
  context; `!!command` saves it in the conversation without adding it to
  context.
- **Tune Pi from the browser.** Choose visible models, manage skills and plugin
  packages globally or for a trusted project, and handle extension questions,
  widgets and supported terminal-style custom UI.

Session actions also include activate, stop, rename, fork, clone, delete, rewind
and branch navigation. The [behavior reference](docs/behavior.md) describes
their boundaries and the known gaps.

web-pi does not manage Git worktrees or branches, configure provider accounts,
add a separate subagent runtime, or update itself through the browser. Configure
providers in the Pi terminal. The SDK resolves credentials for live sessions;
web-pi has no credential-management page.

The previous Next.js application, pi-web, with its documentation and history,
remains at
[`archive/nextjs-final`](https://github.com/mjakl/web-pi/tree/archive/nextjs-final).
web-pi reuses its visual design and much of its behavior, without promising
feature or API parity; pi-web itself is a fork of
[agegr/pi-web](https://github.com/agegr/pi-web).

## Install and run

Use **Node 26** for development, builds and the supplied service templates. The
package still supports **Node 24 or newer** and targets Node 24. web-pi installs
its own Pi runtime; no system `pi` is required or changed. Configure provider
credentials in the existing Pi agent directory before starting real turns. If
you use terminal Pi for login, it continues to share those credentials. Windows
is not currently supported. web-pi does not require `pi-server`.

Every `just build` moves web-pi's Pi to the latest stable release and records
that version in `package.json` and `pnpm-lock.yaml`, so builds need network
access and can pick up breaking Pi changes as soon as they are released.
[ADR 0002](docs/adr/0002-package-owned-pi-runtime.md) records why.

web-pi is not on npm. From a checkout, install the development tools and build a
tarball:

```bash
mise install
pnpm install --frozen-lockfile   # use the packageManager pin
just build                     # refreshes and records stable latest Pi
just doctor                    # reports the locally installed Pi
pnpm pack                      # web-pi-0.1.0.tgz
npm install -g --ignore-scripts ./web-pi-0.1.0.tgz
web-pi                         # http://127.0.0.1:30142
```

The tarball installs the Pi version it was built with, and `web-pi --version`
reports that installation's web-pi and Pi versions. For a persistent backend and
separately restartable web service, use the
[immutable-release deployment](docs/deployment.md#immutable-releases).
`web-pi-deploy` publishes a complete release but normally restarts only web;
`--full` also restarts backend and interrupts agents. A system Pi upgrade does
not change web-pi. Documentation and screenshots ship inside the tarball so
these relative links also work in an installed package.

An optional
[Claude Voice MCP role](docs/deployment.md#claude-voice-mcp-optional) connects
to the same backend over its private socket. It binds only to loopback; remote
access needs external authentication and grants the full authority of Pi.

Use the documented global npm installation or the pinned pnpm's isolated
checkout/consumer layout. Runtime checks refuse ancestor SDKs, legacy links to
system Pi, mismatched versions, hoisted local npm installs, and pnpm's global
virtual store. These layouts cannot establish the same package-owned dependency
edges; do not work around a missing runtime by putting system Pi on `PATH`.

The agent directory remains `~/.pi/agent` (or `PI_CODING_AGENT_DIR`). Builds and
installation do not move or reset sessions, credentials, extensions or settings.
See [Pi upgrade compatibility](docs/deployment.md#pi-upgrade-compatibility)
before starting a rebuilt version against your existing data.

| Flag               | Default                       |
| ------------------ | ----------------------------- |
| `--host <name>`    | `127.0.0.1`, or `WEB_PI_HOST` |
| `--port <number>`  | `30142`, or `WEB_PI_PORT`     |
| `--lan`            | bind `0.0.0.0`; read Security |
| `--runtime <name>` | `pi`, or `fake` for a demo    |
| `--help`           | show flags                    |
| `--version`        | show web-pi and Pi versions   |

Environment: `WEB_PI_HOST`, `WEB_PI_PORT`, `WEB_PI_RUNTIME`,
`WEB_PI_DEFAULT_CWD` (home by default), `PI_CODING_AGENT_DIR` (defaults to Pi's
agent directory), `WEB_PI_SESSION_LINK_ORIGINS` (see
[session link aliases](docs/deployment.md#session-link-aliases)), and
`WEB_PI_NOTIFICATION_GRACE_PERIOD` (see
[the grace period](docs/deployment.md#completion-notification-grace-period)).
Server-side HTTP honors `HTTP_PROXY`, `HTTPS_PROXY`, and `NO_PROXY`.

Browser baseline: **Chrome/Edge 125+, Firefox 147+, Safari 26+**. Native
popovers, CSS anchor positioning, `@starting-style`, `:has()`, and
`field-sizing` are required, not optional enhancements. These are declared
support floors; not every minimum version is tested.

## Codemode, tool search, and MCP

Live sessions load Pi's built-in codemode, tool-search, and MCP extensions.
Codemode and tool search are registered but inactive by default. Enable them in
Pi's `settings.json` without replacing the default tools:

```json
{
  "defaultTools": ["+codemode", "+tool_search"]
}
```

MCP reads `<agentDir>/mcp.json` and, after project trust, `.pi/mcp.json`.
Starting or activating a live session connects enabled servers. Servers with
`codemode` exposure activate codemode automatically; `deferred` exposure
activates tool search; `direct` exposure declares their tools to the model.
`enabled: false`, hidden tool exposure, and `autoEnableCodemode: false` retain
Pi's behavior. Codemode's `mode` and `inlineBudget` settings also apply. Calls
made through codemode still pass through extension permission hooks.

Disable built-ins with `extensions` entries such as `"-builtin:mcp"`,
`"-builtin:codemode"`, or `"-builtin:tool-search"`. User extensions that
register `/mcp`, `codemode`, or `tool_search` replace the corresponding
built-in. Run `/reload` after changing configuration. Reload and session stop
close the old MCP connections. In the browser, `/mcp` reports status; the
terminal manager is not provided. Pi's `/mcp login`, `/mcp logout`, and
`/mcp reconnect` commands are available through the extension.

One web-pi process uses one Pi agent directory, selected before startup through
`PI_CODING_AGENT_DIR` or Pi's default. Built-in MCP refuses a mismatched runtime
directory rather than reading another directory's configuration or credentials.
Set the intended directory and restart to recover. Independent MCP agent
directories within one process are not supported.

See Pi's
[Codemode](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/codemode.md)
and
[MCP](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/mcp.md)
documentation for configuration and tool exposure. Those pages follow Pi's
`main` branch; the installed Pi SDK ships the pages matching its version in
`node_modules/@earendil-works/pi-coding-agent/docs/`. These features do not
require `pi-server` or change web-pi's session transport.

## Settings and notifications

**Settings → General** holds the appearance, the context-warning threshold, the
completion sound and an editable system-prompt addition for the browser
interface. They are shared by every browser and stored under
`<agentDir>/web-pi/`, separate from Pi's own configuration.

General also subscribes **this browser** to push notifications for completed
runs. Pushes stay quiet while a web-pi page is visible and focused. While you
are away, the completions of one grace period arrive as a single notification,
and nothing more arrives until you return. Push needs HTTPS (or localhost), and
on iPhone and iPad a Home Screen web app.

[Behavior](docs/behavior.md#workspaces-and-configuration) lists the defaults and
[the notification rules](docs/behavior.md#extensions-and-notifications);
[Deployment](docs/deployment.md#web-state-cutover-and-reset) covers upgrading
and resetting this state.

## Security

web-pi runs agent tools and project commands. It has no accounts, login, or
built-in authentication, and does not check `Host` or `Origin` headers. Keep it
on `127.0.0.1` unless you have a trusted network or an external access-control
layer. `--lan` prints a warning for the same reason.

Project resources can run local code. Extensions, skills, and other
trust-requiring project resources stay dormant until you trust the project.
Trust only repositories you control or have reviewed.

A remote image in a conversation message shows as a "Load image" button naming
its host, and loads only when you click it: an image URL can carry data a prompt
injection put there. File previews load remote images as usual.

File-content access goes through the server's allowed-root policy. The folder
picker can list other readable directory names; selecting a folder grants access
to it for the server process. This file boundary does not sandbox agent tools.
See [Behavior](docs/behavior.md) and [Deployment](docs/deployment.md), including
the restrictions on concurrent access to one session.

## Work on it

After the checkout setup above:

```bash
just dev              # http://127.0.0.1:30143, sources and asset watchers
just qa               # format/fix, lint, typecheck, tests
just ci               # refresh/build, non-fixing checks, installed-package smoke
just test-one tests/web
```

`just build` refreshes Pi, then writes the bundled server in `dist/` and built
assets in `static/`; commit a changed `package.json` and `pnpm-lock.yaml`
together after checks pass. Tests run against sources; `just smoke` packs the
build, installs it into a throwaway consumer without system Pi, and serves a
fictional session from the installed bin.

`just build-js` and `just dev` also generate versioned Chart.js, D3 and KaTeX
assets from the pinned development dependencies. The browser fetches them only
for artifacts that reference them; installed packages need no extra setup.

Contributor guidance lives in `AGENTS.md` in the checkout, with `CLAUDE.md` as
its symlink. See [Architecture](docs/architecture.md) for the design and
[Screenshots](docs/screenshots.md) for the capture fixture.

## License

[MIT](LICENSE), copyright Michael Jakl. Copied pi-web CSS, code, and adapted
supporting material retain [pi-web's MIT notice](LICENSE.pi-web), copyright
agegr. Bundled fzf retains its
[BSD 3-Clause notice](docs/third-party-notices.md#fzf-052). See also the
[artifact library notices](docs/third-party-notices.md#artifact-libraries).
