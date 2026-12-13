import type { MarkdownOptions } from "@web/markdown";
import {
  CheckIcon,
  CloseIcon,
  CopyIcon,
  DownloadIcon,
  ExpandViewIcon,
  RefreshIcon,
  SourceCodeIcon,
} from "@web/views/icons";

// An `html-ui` fence of a successful assistant answer. The server only ever
// sends its source as escaped text inside the usual code block; the client
// (client/artifacts.ts) runs it in a sandboxed frame, and the code block is
// what remains whenever it cannot.

function Action({
  name,
  label,
  title,
  children,
}: {
  name: string;
  label: string;
  title: string;
  children?: unknown;
}) {
  return (
    <button
      type="button"
      class="markdown-code-action artifact-action"
      data-artifact-action={name}
      title={title}
      aria-label={title}
      hidden
    >
      {children}
      <span class="artifact-action-label">{label}</span>
    </button>
  );
}

function Artifact({ id, source }: { id: string; source: string }) {
  return (
    // The outer element keeps the transcript's layout while the window is
    // expanded over the page; its id is what a morph matches it by.
    <div class="artifact" id={id} data-artifact="">
      <div class="markdown-code-block artifact-window">
        <div class="markdown-code-header">
          <span class="markdown-code-lang">html-ui</span>
          <div class="markdown-code-actions">
            <Action
              name="restart"
              label="Restart"
              title="Restart visualization"
            >
              <RefreshIcon size={12} width={2} />
            </Action>
            <button
              type="button"
              class="markdown-code-action artifact-action"
              data-artifact-action="source"
              title="Show source"
              aria-label="Show source"
              aria-pressed="false"
              hidden
            >
              <SourceCodeIcon />
              <span class="artifact-action-label">Source</span>
            </button>
            <button
              type="button"
              class="markdown-code-action artifact-action"
              data-artifact-action="expand"
              title="Expand visualization"
              aria-label="Expand visualization"
              hidden
            >
              <span class="artifact-expand-idle">
                <ExpandViewIcon />
                <span class="artifact-action-label">Expand</span>
              </span>
              <span class="artifact-expand-open">
                <CloseIcon size={12} />
                <span class="artifact-action-label">Close</span>
              </span>
            </button>
            <Action
              name="download"
              label="Download"
              title="Download as a standalone HTML file"
            >
              <DownloadIcon size={12} />
            </Action>
            <button
              type="button"
              class="markdown-code-action artifact-action"
              data-copy-code
              title="Copy source"
              aria-label="Copy source"
            >
              <span data-copy-idle>
                <CopyIcon />
                <span class="artifact-action-label">Copy</span>
              </span>
              <span data-copy-done>
                <CheckIcon />
                <span class="artifact-action-label">Copied</span>
              </span>
            </button>
          </div>
        </div>
        <div class="artifact-stage">
          <p class="artifact-status">Loading visualization…</p>
        </div>
        <pre class="markdown-code-body" hidden>
          <code>{source}</code>
        </pre>
      </div>
    </div>
  );
}

/** Every view here is synchronous, so its node renders straight to a string. */
function markup(node: {
  toString(): string | Promise<string>;
}): string | undefined {
  const html = node.toString();
  return typeof html === "string" ? html : undefined;
}

/**
 * How one assistant text block draws its `html-ui` fences. While the answer
 * can still change (`pending`), every fence is a quiet placeholder: nothing
 * unfinished runs, and a finished frame is created once, in the settled
 * message, rather than recreated when the turn moves into the log. A fence
 * the answer never closed, or an empty one, stays a code block.
 */
export function artifactFences(
  key: string,
  pending: boolean,
): NonNullable<MarkdownOptions["htmlUi"]> {
  return ({ source, index, closed }) => {
    if (pending)
      return markup(
        <div class="markdown-code-block artifact-pending">
          <p class="artifact-status">Creating visualization…</p>
        </div>,
      );
    if (!closed || source.trim() === "") return undefined;
    return markup(
      <Artifact id={`artifact-${key}-${String(index)}`} source={source} />,
    );
  };
}
