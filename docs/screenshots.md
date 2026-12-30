# Reproduce the README screenshots

The seven PNGs in `docs/images` are captured from the real Hono app, its built
CSS and client bundle, and a fictional **Field Notes** project. Sessions use the
existing in-memory fake world. Files and Git diffs come from a temporary Git
repository. No model, credentials, installed extensions, or real session store
are used.

## Start the fixture

From a development checkout with dependencies installed:

```bash
just screenshots
```

The command builds the stylesheet and the client script, then runs
`scripts/screenshot-fixture.ts` from sources. It needs no network access and
leaves `package.json` and `pnpm-lock.yaml` alone. It binds only `127.0.0.1` on
an OS-assigned port and prints the release-session URL. Do not use the normal
server or port 30142. Stop with Ctrl+C; the fixture removes its temporary
project. A forced kill may leave a `web-pi-screenshots-*` directory in the
system temporary directory, containing only fictional files.

On macOS, use `TMPDIR=/private/tmp just screenshots` so the fixture and Git
agree on the canonical project path. A symlinked temporary directory can hide
changed files from the explorer's containment filter.

The README scenarios are `/sessions/release`, `/sessions/navigation`,
`/sessions/tools`, and `/sessions/light`; `/sessions/review-1` shows nested
saved sub-sessions. The additional session `/sessions/scale` covers long code
and compaction for the [style-scale checks](style-scale.md). Use sidebar links
to move between them. All controls are the application's own controls, not
screenshot-only markup.

## Conversation branches

Run `WEB_PI_FIXTURE_BRANCHES=on just screenshots` and open the printed
`/sessions/branches` URL. Start on **Keep the first release local.** Use the
branch icon beside the title to try a pilot option, scroll through the list in
short landscape and switch back. Two announcement drafts share a prompt but have
different replies. Try switching with unsent text, a skill or an attachment.
`/sessions/release` is a linear comparison. Restart the fixture to reset it.

## Optional extension scenarios

Leave `WEB_PI_FIXTURE_INTEGRATIONS` unset for the README fixture. Start with
`WEB_PI_FIXTURE_INTEGRATIONS=on just screenshots` to add two conversations, or
use `WEB_PI_FIXTURE_INTEGRATIONS=off just screenshots` for the same records
without process actions. Both modes show the same rich history. Use the printed
host and port for both paths:

- `/sessions/processes`: open the start, wait, output and kill cards, including
  a missing process and an unconfirmed kill. Expand the full release-checks
  output for the retained log and open the relative completion summary. With
  integrations on, use `/ps` or the **2 procs** shelf button (in the composer
  menu on mobile). Compare the live count with the last recorded statuses and
  the shorter recent output in the dialog. Try Refresh and Close. With
  integrations off, the status is plain text and `/ps` goes to the fake agent.
- `/sessions/research`: compare partial Exa search evidence and its full report
  link, fetch results with a focus miss and a failed URL, a legacy plain result
  and a timeout. Only the legacy result uses an ordinary card in either mode.

## Visualization fixture

`scripts/artifact-fixture.ts` serves two more fictional conversations from the
same real app and in-memory fake world, for checking `html-ui`
[visualizations](behavior.md#visualizations) in a real browser. It listens only
on `127.0.0.1`, on the development port 30143 unless `WEB_PI_PORT` names
another, and refuses 30142. It reads no Pi resources, credentials or sessions.

```bash
just build-css build-js
node --import tsx scripts/artifact-fixture.ts
```

Stop it with Ctrl+C when finished; it removes its temporary folder. Restart it
after rebuilding the assets, whose URLs are fixed at startup.

- `/sessions/visualizations`: the page opens at the end of a long conversation
  with two running visualizations. Use the counter in one, then check that
  **Source**, **Expand** with Escape and **Close**, and a narrower window leave
  its count alone, and that **Restart** resets it. Scroll up: the first
  visualization starts only when it comes into view. Send any message to watch
  **Creating visualization…** while the answer streams and one new frame
  afterwards, with the earlier counts unchanged; a message containing `tool`
  also writes one before a tool call. Switch appearance in Settings → General
  and compare a restarted visualization with a running one. **Download** and
  open the saved fixture file by itself. The second visualization of the last
  answer should show a KaTeX formula, a Chart.js line chart and five D3 dots,
  both inline and in the standalone file.
- `/sessions/boundaries`: nothing on this page may run. A request, an `html`
  fence, quoted, listed, nested and indented examples, raw HTML, an unclosed
  fence, a stopped answer and reasoning all show as text or code blocks with
  their usual **Copy** button. The tab title stays unchanged.

## Capture

Use an already installed browser and agent-browser, or the same steps manually.
Do not reuse an authenticated browser profile. For agent-browser, load its
installed core guide first and use a dedicated session:

```bash
export AGENT_BROWSER_SESSION="$(agent-browser session id --scope worktree --prefix screenshots)"
agent-browser skills get core
agent-browser open http://127.0.0.1:<printed-port>/sessions/release
agent-browser set viewport 1440 1000
agent-browser snapshot -i
```

Set dark appearance through Settings → General. This changes the fixture's
shared in-memory settings, not your real Pi agent directory. Appearance is a
server setting, so scripted captures use the same General controls.

Refresh the accessibility snapshot after navigation and lazy row loading, then
use the current references. Wait for fonts, requested file content, and panel
animations before capturing. For example:

```bash
agent-browser eval 'Promise.all(document.getAnimations().map(a => a.finished.catch(() => {}))).then(() => document.fonts.ready).then(() => true)'
agent-browser screenshot docs/images/file-diff.png
```

Capture these states:

- **file-diff.png**, 1440 × 1000, dark: Release checklist. Keep the sidebar
  open, select the changed-files button above the explorer, then
  **src/release.ts** in the fictional project. Keep its Diff tab visible at the
  default 605 px panel width at this viewport. Enter “Add a regression test for
  surrounding whitespace.” without sending it.
- **session-navigation.png**, 1440 × 1000, dark: Decisions worth keeping. Hide
  the file panel and show the three requests, saved decision, sidebar star
  counts, and conversation rail.
- **sub-sessions.png**, 1440 × 1000, dark: Open `/sessions/review-1`. Its
  ancestors open automatically. Expand Review detail 1's **1 sub-session**
  disclosure to show Review detail 2. Collapse EXPLORER and scroll the session
  list to the top so the parent, children, worktree labels and inspection-only
  notice are visible.
- **skill-selection.png**, 1440 × 1000, dark: Release checklist with the file
  panel hidden. Open Skills and select **release-planning** and **testing**.
  Keep the picker open, its Manual badge and **Skills (2)** label visible. Enter
  “Plan the next release and test the label helper.” without sending it.
- **session-tools.png**, 1440 × 1000, dark: Review the release helper. Open the
  activity row, then Subagent · reviewer. Keep Prompt, Run details, Raw input,
  and Raw output collapsed beneath the rendered review. Its parent session and
  siblings appear in the sidebar; its inspection-only notice replaces the
  composer.
- **conversation-light.png**, 1440 × 1000, light: Plan the next release. Switch
  appearance to light and show the release table and shell commands.
- **mobile.png**, 390 × 844, dark: Release checklist with sidebar and file panel
  closed and an empty composer with no selected skills. If the sidebar opens as
  an overlay, dismiss it with the backdrop before capturing. This is viewport
  emulation, not a device test.

Use `agent-browser close` when finished and stop the fixture. Do not commit
browser profiles, cookies, HAR files, or temporary session data. Relative
timestamps and font rendering can vary by capture date and browser; this is a
reproducible scenario fixture, not a pixel-comparison test suite. Inspect new
images yourself: the documentation check and `just smoke` only confirm that the
image links resolve.

## Settings scroll regression

With the fixture running and agent-browser plus a local Chromium installed, run:

```bash
just settings-scroll http://127.0.0.1:<printed-port>
```

This checks the real rendered layout after navigating away from General and back
with in-place section links. It scrolls to the notification control and focuses
the reset control at 1440×1000, 1024×480, 641×360, 640×360, 390×480 and 320×320
in both themes, asserting that controls are not clipped or covered and the back
link stays reachable. It uses a dedicated browser session and closes it on
completion. It does not save preferences or request notification permission.

The check saves the focused state at each size to `dist/settings-scroll/`. This
opt-in check needs browser layout, which happy-dom does not provide. It is not
part of `just qa` or CI and does not replace screenshot inspection.

## Composer layout regression

With the same isolated fixture and local Chromium running, check textarea growth
and control reachability:

```bash
just composer-layout http://127.0.0.1:<printed-port>
```

The check fills but never submits a draft. In both themes at 390, 640, 641 and
1440px wide, plus 667×375, 844×390 and 932×430 landscape, it measures textarea
growth to the smaller of 200px and 35% of the viewport height. It checks
internal scrolling, toolbar reachability, empty Session controls staying hidden,
and the compact cap with a simulated 180px keyboard viewport. Captures go to
`dist/composer-layout/` for visual inspection. This opt-in check replaces CSS
source-declaration assertions; it is not part of `just qa` or CI and does not
simulate a physical keyboard or prove layout in other browser engines.
