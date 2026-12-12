import type { ExaSourceView, ExaView } from "@core/transcript";
import { ExternalLinkIcon, FileIcon } from "@web/views/icons";

// pi-exa: what its search and fetch cards add to the plain ones. The sources
// are the extension's own summary of a result; the result itself stays below
// them, whole, as the evidence the model read.

const SOURCE_STATUS: Record<ExaSourceView["status"], [string, string] | null> =
  {
    ok: null,
    focus_miss: ["warn", "focus miss"],
    empty: ["neutral", "no excerpt"],
    error: ["error", "failed"],
  };

/** The header of an Exa call: what was asked, and how much came back. */
export function exaHeader(view: ExaView) {
  const count = view.sources.length;
  return {
    name: view.tool === "search" ? "exa search" : "exa fetch",
    preview: view.queries?.join(" · ") ?? view.urls?.join(", "),
    badges: (
      <>
        {count === 0 ? null : (
          <span class="tool-badge">
            {String(count)} {count === 1 ? "source" : "sources"}
          </span>
        )}
        {view.truncated ? (
          <span class="tool-badge is-accent">partial</span>
        ) : null}
      </>
    ),
  };
}

/** Between an Exa call's arguments and its result. */
export function ExaToolExtension({ view }: { view: ExaView }) {
  const errors = view.errors ?? [];
  if (
    errors.length === 0 &&
    view.overflowPath === undefined &&
    view.sources.length === 0
  )
    return <></>;
  return (
    <div class="tool-extension">
      {errors.map((error) => (
        <div class="exa-error">
          {error.index === undefined ? "" : `#${String(error.index)} `}
          {error.code}
          {error.status === undefined ? "" : ` (${String(error.status)})`}
          {error.requestId === undefined ? "" : ` · request ${error.requestId}`}
        </div>
      ))}
      {view.overflowPath === undefined ? null : (
        <button
          type="button"
          class="written-file"
          data-file-path={view.overflowPath}
          title={view.overflowPath}
        >
          <FileIcon name={view.overflowPath} />
          <span>Open full evidence report</span>
        </button>
      )}
      {view.sources.length === 0 ? null : (
        <ol class="exa-sources">
          {view.sources.map((source) => {
            const status = SOURCE_STATUS[source.status];
            return (
              <li class="exa-source">
                <a
                  class="exa-source-link"
                  href={source.url}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  {source.title ?? source.url}
                  <ExternalLinkIcon size={10} />
                </a>
                <div class="tool-meta">
                  {[source.domain, source.publishedDate]
                    .filter(Boolean)
                    .join(" · ")}
                  {status === null ? null : (
                    <span class={`tool-badge is-${status[0]}`}>
                      {status[1]}
                    </span>
                  )}
                </div>
                {source.snippet === undefined ? null : (
                  <p class="exa-source-excerpt">{source.snippet}</p>
                )}
              </li>
            );
          })}
        </ol>
      )}
    </div>
  );
}
