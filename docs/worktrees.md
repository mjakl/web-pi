# Worktrees in web-pi

web-pi lists sessions globally and lets you choose a working folder for each new
session. Create, remove, and prune worktrees with Git or another tool. web-pi
does not perform those operations or change a worktree's branch.

## Choose a working folder

Open New Session, then its working-directory dropdown. Expand a repository to
see folders represented by its known sessions. This list is derived from session
history, not a fresh Git worktree scan. For a newly created worktree without a
session, use **Custom path…** and select its folder. Ordinary folders use the
same flow.

The dropdown groups original checkouts and linked worktrees by repository,
including worktrees backed by a bare repository. A repository subdirectory keeps
its own identity. This grouping does not filter the global sidebar.

New Session opens the composer directly, defaulting to the last explicitly
chosen folder, or the configured server default before any choice. Choosing a
folder opens its independent draft. The first message creates the session in
that folder; existing sessions cannot change cwd. Opening an old session changes
its header, explorer and file context, but never the new-session preference.
Sidebar rows lead with the session title. The folder basename (with a full-path
tooltip) and branch appear on the first row and whenever the location changes
between siblings; repeated locations remain in the accessible link text.

Validation grants file access to the selected folder for the running server
process. It does not rewrite an existing session's cwd. The grant is forgotten
on restart; the new-session route validates the chosen folder again.

## Favorite folders

After a web-only update, the regular picker still works with an older backend.
Favorite slots appear once the backend also supports them.

New Session has two favorite slots below **Working directory**. Choose **+ Add
favorite** in either slot, then **Use current directory**, pick a folder from
the list, or browse with **Custom path…**. Choosing a folder saves it and opens
its draft. Canceling leaves the slot empty. You can use the current folder even
while the project list is loading.

Select a favorite by name to open its draft directly. Hover for the full path.
Use **×** to clear just that slot without changing the working folder. Clear a
slot before replacing it; the same folder cannot occupy both slots.

Favorites are shared across browsers through the server's web settings. Listing
one does not grant file access or trust its project.

## Changes made by other tools

Reopening the picker or expanding a repository does not discover worktrees
created by another tool. The picker fetches its session-derived list once per
mounted menu; expanding a group only reveals its existing choices. Use **Custom
path…** to select a new working folder.

A missing folder can still appear in the picker because its session history
remains. Missing folders are crossed out and cannot be selected in the picker or
the favorite slots. You can still clear a missing favorite. Restore the folder
and reload New Session to use it again.

web-pi records observed folder-to-repository associations in
`web-pi/worktree-projects.json` inside the Pi agent directory. This keeps
history grouped after Git forgets a removed worktree and after web-pi restarts,
without editing transcripts. If the worktree disappeared before its association
was recorded, history remains under its original folder; the repository is not
guessed from the folder name. Existing top-level mappings move once during the
[web-state cutover](deployment.md#web-state-cutover-and-reset); deleting the new
folder resets remembered mappings without editing Pi transcripts.

## Sessions whose folders are missing

You can still read history, inspect statistics, or stop an existing runtime.
web-pi shows a read-only notice and blocks folder-dependent actions: activation,
prompts, fork, clone, compaction, rewind, branch navigation, and model changes.
Tools and system-prompt inspection cannot resume a dormant runtime when its
folder is missing.

The backend checks availability again before these actions. web-pi neither
recreates the folder nor substitutes another one. Restore the folder and reload
the session to restore its controls; that alone does not activate an agent.
