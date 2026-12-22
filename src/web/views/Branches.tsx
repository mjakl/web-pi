import type { ConversationBranch } from "@core/conversation-branches";
import { ChevronDownIcon, CloseIcon, ForkIcon } from "./icons.tsx";

/** Only the list is replaced: opening can focus Close before the read finishes. */
export function BranchSwitcher({ sessionId }: { sessionId: string }) {
  return (
    <>
      <button
        type="button"
        class="shell-top-bar-tab shell-branches-trigger"
        popovertarget="branches-panel"
        aria-label="Switch conversation branch"
        title="Switch conversation branch"
      >
        <span class="shell-panel-icon">
          <ForkIcon size={12} />
        </span>
        <span>Branches</span>
        <ChevronDownIcon colour="currentColor" />
      </button>
      <section
        id="branches-panel"
        class="shell-top-panel shell-branches menu-surface menu-panel"
        popover="auto"
        aria-labelledby="branches-heading"
        hx-get={`/sessions/${sessionId}/branches`}
        hx-trigger="toggle[newState=='open']"
        hx-target="#branch-list"
        hx-swap="innerHTML"
        hx-sync="this:replace"
      >
        <header>
          <h2 id="branches-heading">Conversation branches</h2>
          <button
            type="button"
            class="shell-icon-button"
            popovertarget="branches-panel"
            popovertargetaction="hide"
            aria-label="Close conversation branches"
          >
            <CloseIcon />
          </button>
        </header>
        <div id="branch-list" aria-live="polite" />
      </section>
    </>
  );
}

export function BranchList({
  sessionId,
  rows,
  busy,
}: {
  sessionId: string;
  rows: ConversationBranch[];
  busy: boolean;
}) {
  if (rows.length < 2) return <p>No other branches available.</p>;
  return (
    <>
      <p role="status" hidden={!busy}>
        Wait for the current operation to finish before switching branches.
      </p>
      {rows.map(({ title, context, target }) => {
        const label = (
          <span>
            {title}
            <small>{context}</small>
          </span>
        );
        return target === null ? (
          <div class="shell-branch-row" aria-current="true">
            {label}
            <strong>Current</strong>
          </div>
        ) : (
          <button
            type="button"
            class="shell-branch-row"
            disabled={busy}
            hx-post={`/sessions/${sessionId}/navigate`}
            hx-vals={JSON.stringify({ entryId: target, branchTip: true })}
            hx-target="#session-region"
            hx-swap="outerHTML"
            hx-sync="#branch-list:drop"
            hx-disable=".shell-branches-trigger"
          >
            {label}
          </button>
        );
      })}
    </>
  );
}
