# Behavior and known gaps

How web-pi behaves for the person using it, its limits, and the gaps it
knowingly leaves. Where this document and the code disagree, the code and its
tests are authoritative.

## Sessions and conversation

History loads page by page as you scroll back, while the desktop rail covers all
prompts and starred answers from the start. Stars use `web-pi:star` custom
entries; old `pi-web:star` entries are not recognized or migrated, so answers
starred in pi-web must be starred again.

Select text in one assistant answer and choose **Cite** to append a quote to an
editable draft without sending it. On touchscreens, long-press and adjust the
selection as usual. **Cite** appears at the lower left of the transcript, or at
the upper left when the selection is near the bottom.

The star button immediately left of **+** filters the sidebar to sessions with
at least one starred answer. It uses the latest star or unstar for each answer
across all branches, not a separate session favorite. Filtering happens before
pagination; an unstarred open session stays open but is not listed. Matching
sub-sessions stay grouped under matching parents, or appear at the top level
when their parent is filtered out. The browser remembers the filter for later
visits; turning it off restores the ordinary list. Star changes update the
current list immediately; changes made elsewhere follow the normal sidebar
refresh cycle.

To speed up the first filter click, the backend starts checking older sessions
in the background one second after the first ordinary sidebar discovery. This
can read the whole archive once per backend lifetime, even if nobody uses the
filter. Only compact metadata is cached, in memory. An immediate click starts
filtering without waiting for the timer, but a large or changing history can
still take time. A web restart keeps the cache; a backend or standalone restart
loses it.

Open persisted conversations managed outside web-pi, including inspection-only
subagents, check for saved updates every two seconds while the page is visible.
Checks pause in the background and run immediately on return. Only changed files
are read; no runtime is attached and no source file is modified. Completed saved
messages and tool results appear without a reload, not token by token. The
observed branch follows its continuation, not externally written siblings. When
competing continuations appear between checks, updates advance along their
shared path and hold at the ambiguous fork rather than guessing which child to
follow. Missing files, incomplete appends and rewrites that remove displayed
content keep the displayed history. Reload or navigation can select the current
saved branch. Readers at the bottom follow new content. Readers scrolled up keep
their place and can use “New messages” to jump to the latest content. Loaded
older history and expanded details remain in place. Unopened transcripts are not
observed.

Session actions include rename, delete with child reparenting, fork, clone,
rewind, and branch navigation. Fork and rewind restore the selected request's
text and images into the composer. Rewind is destructive: it removes later
entries rather than merely hiding them. It stops the runtime before the rewrite,
then reactivates the session without sending the recalled request. Rail branch
selection changes the session's active leaf and can return a prompt for editing;
it is not read-only historical browsing.

In a conversation with multiple paths, tap **Branches** (the branch icon in
narrow headers), then tap a destination. **Current** marks your position. The
list shows where each path diverged and scrolls independently of the chat.
Switching moves the active conversation in the same session, without sending
anything or creating a branch. Wait for any running operation to finish first.
Your unsent draft stays with the session. If Pi also returns a prompt for
editing, use **Restore** after clearing or sending your draft, or **Dismiss** to
keep just your draft.

Consecutive thinking and tool calls share a collapsed activity row. Select that
row to see the individual cards, then a card to inspect its contents. Failed
tools count toward **failed** on the row, including when a later retry succeeds.
Assistant commentary, images, provider errors and stops stay in the
conversation. Between replies, **Working** stays in place through silent tool
calls. Tool progress uses the same line, with long updates shortened to fit.
Running subagents keep their own cards. An activity row you open stays open as
more calls arrive and the turn finishes.

Tool cards load their settled bodies on first opening. Except for subagent
calls, cards show the first **16,384 characters** of arguments and output and
the first **200 rows** of diffs, with a control to fetch the rest.
[Exa and process cards](#extensions-and-notifications) keep that output
alongside their structured summaries. Older thinking blocks are also deferred.
Tool arguments are visible while streaming. Assistant headers show the model,
and a finished message its token usage; there are no live token counts or
tokens-per-second figures. The session info panel shows the session's token
totals, context usage and active time.

The context readout becomes critical at **75%** of the model's context window.
Below that it warns once the context reaches General's token threshold; no
percentage alone warns. After a compaction, until a new answer reports usage,
the readout shows an estimate marked with `~`.

The sidebar's cyan halo means unread activity, independently of its running,
active, or stopped icon. Reading the session clears that activity across
browsers, including browsers that reconnect later. New activity can light it
again. Starting another turn dismisses the previous marker; stopping a session
does not by itself dismiss unseen work or create a new marker from shutdown
settlement. See [Deployment](deployment.md#unread-activity-persistence) for
upgrade and restart limits.

## Visualizations

An answer can include an interactive, read-only visualization: a fenced code
block with the language `html-ui`, written as ordinary Markdown between the
answer's paragraphs. web-pi runs it only when all of these hold:

- The block is a fence of the answer itself, opened with `html-ui` and
  explicitly closed. An `html` fence, raw HTML, indented code, an example inside
  a quote, a list or a longer fence, and an empty or unfinished block all stay
  text or ordinary code blocks.
- The text belongs to a completed assistant message. A stopped, truncated or
  failed answer shows the source it wrote and runs none of it.
- It is not a request, reasoning, tool input or output, shell output, a
  compaction or branch summary, an extension's message, or a file preview. Those
  never run anything, whatever they contain.

Write a self-contained HTML fragment with inline CSS and JavaScript. When the
source contains the literal name `Chart`, `d3` or `katex`, web-pi loads the
corresponding bundled library (Chart.js, D3.js or KaTeX) locally and embeds it
in the document, including the fonts for KaTeX. Use those globals directly, not
imports, CDNs or other external resources.

The source reaches the page as escaped text in a code block. It runs only in a
sandboxed frame with an opaque origin. Scripts cannot read the surrounding page,
its cookies or storage, submit forms, open windows or navigate the top page. The
frame requests no referrer and denies permissions including camera, microphone,
location, clipboard, screen capture and fullscreen. The page accepts only a
height from the frame, clamped to **48–1,200 px**; taller content scrolls
inside. web-pi does not report interactions to the model or save them in the
session.

While an answer streams, each `html-ui` block is a quiet **Creating
visualization…** line, and no unfinished script runs. Visualizations start once,
when the whole turn has completed, including one written before a tool call in
the same turn. Earlier in the history they start when scrolled into view, or
when the disclosure holding them is opened.

Several visualizations run independently. Later streaming, new messages and
saved-session updates leave a running one, and what you did in it, untouched. A
reload, opening another session, or a rewritten transcript (a rewind or a branch
change) starts them afresh. Each uses the page's theme at the moment it starts;
after switching appearance, **Restart** applies the new theme.

The block's header has these actions; at **640 px and below** they are icons:

- **Restart** runs the source again from the beginning.
- **Source** shows or hides the source under the running visualization.
- **Expand** opens the same running visualization over the whole page, keeping
  its state. **Close**, or Escape while the focus is outside the visualization,
  returns it to its place.
- **Download** saves a standalone `visualization.html` with the source and
  libraries, not your interaction state. **Opening it runs active HTML outside
  web-pi’s sandbox.** Only open files you trust.
- **Copy** copies the source, in every state.

If preparation fails or the frame fires a second load event, web-pi removes the
frame and shows the source with **Restart** and **Copy**. This load guard cannot
prevent a request or detect a navigation that replaces the first load.

The frame’s own content security policy restricts resources and connections, not
navigation of the frame itself. The embedding page also sends `frame-src 'self'`
to block cross-origin frame navigation while allowing inline documents and
same-origin PDF previews. This is not a network firewall: same-origin
navigations are still possible, and enforcement depends on the browser.

Escape pressed inside a visualization is delivered to it, not to the page. Where
the browser lacks scroll anchoring, a visualization that starts above the
reading position can move the text below it.

## Composer

- `/` completes commands only: built-ins, extension commands, and prompt
  templates. Commands that require idle state are refused while running.
- Type `$` at the start of a word in your message to find a skill by name
  (case-sensitive). Pick with Tab, a click, or Enter on a match. On a bare `$`,
  Enter keeps its usual behavior unless you navigate the list first. Picking
  removes the token and adds a removable chip above the editor; an unpicked
  `$name` stays literal text. The **Skills** dropdown edits the same selection
  and flags skills that are no longer available. At viewport heights of 500px or
  less the chips are hidden; use the dropdown to remove them. A manually typed
  or pasted leading `/skill:name` still works.
- `@` supports indexed project files, directory-by-directory path completion,
  quoted paths, and line-range references. Names are ranked with fzf's
  algorithm, so an abbreviation can span folder and file names (`@rtcomp` finds
  `src/web/routes/composer.tsx`). The browser filters the first **5,000** paths
  itself and asks the server, which searches the whole listing (up to
  **200,000** Git paths or **50,000** walked files), when a folder has more.
- Attach up to **10 files per message**, **50 MiB each** and **100 MiB total**.
  Images and other files share these limits. The browser may downscale images
  before checking their size. The complete multipart request, including text and
  headers, is limited to **101 MiB**. File-only messages are supported. Images
  remain inline. Other files are saved unchanged on the server; the message
  gives the agent absolute filesystem paths, not their contents. Uploading does
  not execute or extract files or guarantee the agent can understand every
  format. Attachment drafts survive in-app navigation in memory, not a reload;
  remove them before sending with their removal buttons. Text drafts persist per
  session or new-session folder. See
  [upload retention](deployment.md#uploaded-files) before removing server files.
- **Dictate** records microphone audio after a click and permission grant. Click
  **Stop** to transcribe with OpenAI, then review and edit the appended text.
  Repeated recordings add text; dictation never sends an instruction. Edits made
  while transcription is pending are preserved. Leaving the composer,
  submitting, or restoring another draft cancels pending dictation; hiding the
  page cancels an active recording. Each recording is limited to **10 minutes /
  20 MiB**. Requires HTTPS or localhost, browser WebM/MP4 recording support, and
  [server configuration](deployment.md#voice-dictation).
- Sending clears the submitted text, files, and skills immediately. You can
  write and send again while a submission is pending. The composer shows when
  sends are waiting for an earlier reply. After `/compact`, later sends from
  that composer wait for the command’s result. If a submission fails, use
  **Restore** to put it back in an empty composer without sending it. If
  delivery could not be confirmed, check the conversation before resending.
  Waiting and failed submissions stay in the current page, not across a reload.
- During a run, sending steers by default; Alt selects a queued follow-up. Queue
  recall puts the queued text before the draft, separated by a blank line, adds
  its skills to the selection and its images to the attachments up to the limit;
  a queue that was already sent leaves the composer as it is. Input history is
  scoped to the composer. Messages that reach Pi during manual compaction appear
  in the same queue and are sent automatically after successful compaction,
  steering messages first. Cancelling compaction, pressing Stop, or a failure
  before dispatch leaves unsent messages in the queue with a notice to recall
  and resend them. Sending a new message also resumes the queued work.
- `/copy` copies the latest completed answer on the active branch: its text
  blocks joined as written, skipping an empty aborted message. A streaming
  answer does not count, and an answer with no text has nothing to copy. If the
  lookup or the clipboard write fails, use **Restore** to recover the command.
- `!command` runs a shell command whose output enters context; `!!command`
  records it with `excludeFromContext`. Both use the project-command boundary in
  [ADR 0001](adr/0001-project-command-environment.md).
- Plain Enter completes or sends, except at **640 px and below** or on a
  coarse-pointer device **500 px high or shorter**, where it inserts a newline.
  Ctrl, Meta, or Alt permits completion/send; Shift keeps a newline. IME
  composition and the **100 ms** grace after it suppress sending.

## Files and Git

The explorer loads directories on demand, previews source, Markdown, images,
audio and PDF, offers downloads and line references, and displays Git status and
per-file diffs. Tabs and panel preferences belong to the browser; file changes
use a server watcher. Settled turns refresh the tree and changes.

HTML files open in a rendered preview that is static: a sandboxed frame shows
their HTML and CSS but runs no scripts and submits no forms. Vue components open
as source.

Every file request uses `authorize` in `src/core/workspace/deps.ts`: lexical
containment before filesystem access, followed by realpath containment against
resolved roots. Roots include the session/project and validated folders; lookup
can widen to other known session roots. A transcript reference can permit
reading a named file outside those roots, never listing its directory. A
shell-output capture also needs a permitted `pi-bash-*.log` path and a persisted
shell entry that references it. Directory-name browsing in the folder picker is
separate from file-content authorization.

`@` path completion is a deliberate exception: it lists names, never contents,
without `authorize`. It reads the directory a path-like query names (`@./`,
`@../`, `@~/`, `@/`) and keeps the entries whose paths lie lexically inside the
session's or picked folder. Symlinks are not resolved, so a symlink inside the
folder lists the names in the directory it points to, even outside every allowed
root. Opening any of those files still goes through `authorize`.

## Workspaces and configuration

[Worktrees](worktrees.md) owns folder selection, grouping, and missing-folder
behavior. Project trust gates executable project resources and project installs.
Granting trust is refused mid-turn and stops idle sessions in that folder so
subsequent activation reloads resources under the new trust decision.

The browser offers model/reasoning choices, tool definitions, system-prompt
inspection, skills, packages, and general settings. Pi remains responsible for
provider configuration and resource discovery. Skill toggles change only
`disable-model-invocation` frontmatter. Re-enabling a disabled package loses its
per-resource filters, matching Pi's representation.

Settings is a separate page. Section links switch in place on desktop and
mobile, keeping the originating conversation and folder in the URL,
independently of other tabs. **Back to conversation/workspace** reconstructs
that workspace; it does not restore file tabs or scroll position. Leaving warns
about pending attachments or unsaved Settings edits, not persisted text drafts.
A deleted originating session returns not found rather than selecting another
conversation.

Settings → Models chooses the models the model menu cycles through, for the
browser and terminal Pi alike: it edits Pi's global `enabledModels`. It lists
every model with credentials, extension-provided ones included; having
credentials does not prove the provider accepts them. An absent or empty list
means all models, including future ones. Saving an unchanged selection writes
nothing, a save needs at least one model selected, and **Use all models** writes
an empty list. Patterns that match nothing stay listed as unavailable and
survive edits. Trusted project overrides are shown but never written, and a save
never switches a running or stored conversation to another model.

**Refresh catalogs** updates the current live session's model list and picker,
or the folder's prepared services when no live session is bound. It does not
refresh other live sessions or change the selected model, conversation, or saved
model patterns. Save checkbox edits first; refresh is disabled while they are
unsaved. Ordinary providers use Pi's published catalogs; custom providers use
only their existing refresh hooks. With `PI_OFFLINE` set, refresh reloads local
data without fetching catalogs. Interrupted refreshes and provider failures are
reported as incomplete, even when some catalogs were updated.

General holds shared appearance, dumb-zone threshold, completion sound and
system-prompt addition, with defaults **auto**, **100000 tokens**, **on** and
the built-in note on Markdown and optional `html-ui` fragments. Auto follows the
current device's OS appearance. The system-prompt addition replaces only that
note: an empty text removes it, and **Reset to default** brings it back. New
sessions, and stopped sessions when they start again, use the saved text; a
running session keeps the text it started with, also through `/reload`, and
saving interrupts nothing. Saves apply across browsers; a returning page
refreshes on focus/visibility, and live context renders use the current server
threshold. Legacy browser preferences are ignored, not imported. Drafts,
navigation and browser notification permission remain device-local. See
[Deployment](deployment.md#web-state-cutover-and-reset) before upgrading or
resetting web-owned storage.

## Extensions and notifications

Recognized extension records keep their cards even if the extension is no longer
installed or enabled. Older or unrecognized formats use ordinary cards and
notices:

- Subagent results separate the answer, original prompt, run details and raw
  output.
- `pi-exa` search and fetch cards show sources, excerpts and errors from
  structured v1 results. A partial preview can omit evidence; a report link
  appears if the extension supplied a path.
- `pi-processes` cards show process calls and completion notices. In an existing
  conversation with `pi-processes` enabled, send `/ps` by itself, without
  attachments or selected skills, or click the live process badge on the shelf
  below the composer. Both open read-only history for the active branch, not a
  process manager. A saved start does not prove a job is still running, even
  after resuming the session. Only the live extension's badge reports current
  activity.

Raw tool output is text, not HTML. Only HTTP(S) URLs without embedded
credentials become web links. Recognized absolute paths, evidence reports and
completion summaries open through the file panel's usual
[access checks](#files-and-git); the files may no longer exist.

Without `pi-processes` owning `/ps`, web-pi leaves the command to Pi and shows
any process status as ordinary text. After changing extensions, use `/reload` in
an idle live session to reload its commands. In a stopped session, `/ps` checks
the folder's [trusted resources](architecture.md#folder-preparations) without
starting an agent. Inspection-only sessions show history but offer no process
actions.

Extension dialogs are request-ID-keyed pending operations, not transcript
messages. Only the newest is shown; cancellation returns the SDK default. Custom
UI uses headless pi-tui frames and terminal-byte keyboard input. ANSI conversion
applies to the extension shelf and custom UI, not ordinary tool output.

A completion notification requires an agent run in this web server to have
started and then settled idle. Stops, aborts before an answer, and shell-only
runs do not notify. Terminal Pi runs are outside this scope.

Use **Settings → General → Subscribe** for this browser. No permission prompt
appears automatically and permission alone does not mean subscribed. The control
prepares an active service worker and the server's public key before the click,
then confirms both browser and server enrollment. **Unsubscribe** removes only
this browser's subscription and matching server record; it keeps permission, the
worker, other browsers and the VAPID identity. It does not silently undo an
unsubscribe on reload.

Push requires a secure context, Notification, service workers, PushManager and
the registration's push manager. Missing capabilities show an unavailable
reason; blocked permission gives browser/system-setting instructions. On iPhone
and iPad, use an installed Home Screen web app, not an ordinary browser tab.
Supported desktop tabs need not be installed. Delivery depends on the browser,
push service and OS; enrollment is not a delivery guarantee.

Outbound completion pushes use one app-wide away allowance. Foreground means a
page is both visible and focused, on any device, in any session or Settings,
even without push enrollment. While any page is foreground, this server
suppresses system pushes to every subscription. After all pages leave, the first
eligible completion starts a fixed grace-period timer measured from that
completion, not from departure. The server's operator sets its length, and zero
means immediate delivery; see
[Deployment](deployment.md#completion-notification-grace-period).

Additional completions during the grace period coalesce without extending the
deadline. A single completion keeps its session title and link; multiple
completions report the number of finished tasks and link to the app root. The
count includes separate completed runs in the same session. Any accepted
foreground report cancels all pending completions, even if persisting a rearm
fails. Leaving again cannot revive cancelled work; a future eligible completion
can start a fresh timer.

At the deadline the server rechecks foreground presence and the away allowance.
If still away with an allowance, it broadcasts once to every enrolled
subscription, then suppresses further completions until a page genuinely returns
to foreground. Suppressed completions are not queued. The allowance is consumed
before attempting delivery, even if every send fails, and survives server
restarts. A completion with no enrolled subscriptions does not start a timer or
spend it; a pending deadline with no subscriptions also spends nothing.

A visible, focused launch, focus return, restored page, PWA icon launch or
notification navigation rearms the allowance. A hidden background load or
notification dismissal does not. Each document reports immediately on foreground
entry, refreshes every **20 seconds** while foreground, and releases its lease
on blur, hiding or page departure. The server expires reports after **60
seconds**, so a killed, suspended or offline page cannot suppress indefinitely.
A resumed foreground refresh confirms presence and rearms a consumed allowance;
ordinary active refreshes do not continually write or spend the allowance. Tabs
and devices have separate leases, and out-of-order reports cannot override a
newer report retained within that lease window.

Foreground reporting and delivery are best effort. A lost foreground report can
allow a push, and a lost departure can suppress it until expiry. Live leases are
not persisted: after a restart, still-open pages reconfirm on their next refresh
or lifecycle event. Pending grace-period timers and their completion counts are
also memory-only: restart or shutdown discards them without spending the
allowance. Only a new eligible completion can start another timer; restarting
does not replay previous completions. The cached offline page also loads the
precached presence reporter and reconfirms foreground once connectivity returns.
Pushes already in flight cannot be recalled on return; the whole admitted
broadcast is still attempted. This policy covers one web-pi server per agent
directory, not accounts or coordination between servers. See
[Deployment](deployment.md#web-state-cutover-and-reset) for persistence and
write-failure behavior.

Every received push still displays a system notification, even with a visible
window. The page's completion tone is unchanged and does not duplicate that
notification. Extension input requests retain their browser dialog and tone. The
generated service worker caches static assets and the offline page, not session
history or commands.

## Known gaps

Listing a gap here does not authorize work on it.

- Git worktree discovery in the picker UI. The picker lists folders from known
  sessions only; use Custom path… for a worktree that has no session yet. See
  [Worktrees](worktrees.md).
- ANSI rendering in ordinary tool cards. Output is currently preformatted text.
- Read-only historical branch selection. Current rail navigation changes the
  active leaf and offers an editable prompt.
- Explorer create, rename, delete, upload, and expanded-tree persistence across
  reloads. The current explorer is a reader, not a file manager.
- A running-session cap. Unpersisted drafts already shut down after **10
  minutes** idle or immediately on an explicit stop; there is no general
  live-session cap.

Some limits are deliberate: unsent attachments do not survive a reload, the
interface is in English only, and extension APIs that need a terminal are
stubbed, as [Architecture](architecture.md#extensions) describes.
