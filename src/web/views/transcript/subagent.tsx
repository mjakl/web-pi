import { baseName } from "@core/file-types";
import {
  pairSubagentLive,
  type SubagentView,
  type ToolCallView,
} from "@core/transcript";
import { CardChevronIcon } from "@web/views/icons";
import { DeferredToolBody, toolResultUrl } from "./deferred-tool.tsx";
import { formatDuration, type ItemActions, Markdown } from "./shared.tsx";

// pi-web's SubagentToolCall: one card per `subagent` call, with the
// prompt, the run details, the result of every agent, and the raw payloads.

const STATUS_GLYPH = {
  completed: "✓",
  failed: "!",
  cancelled: "—",
  unknown: "—",
  running: "◌",
} as const;

const STATUS_LABEL = {
  completed: "Completed",
  failed: "Failed",
  cancelled: "Cancelled",
  unknown: "No result",
  running: "Running",
} as const;

function shortModelName(model: string): string {
  return model.slice(model.indexOf("/") + 1) || model;
}

type ModelLabel = { model?: string; thinking?: string };

function SubagentModelLabel({ model, thinking }: ModelLabel) {
  if (model === undefined && thinking === undefined) return null;
  const short = model === undefined ? undefined : shortModelName(model);
  const title =
    model && thinking ? `${model} · ${thinking}` : (model ?? thinking);
  return (
    <span class="subagent-model" title={title}>
      {short === undefined ? null : (
        <span class="subagent-model-id">{short}</span>
      )}
      {short !== undefined && thinking !== undefined ? " " : null}
      {thinking === undefined ? null : (
        <span class="subagent-thinking">{thinking}</span>
      )}
    </span>
  );
}

function resolvedAgents(
  view: SubagentView,
  tool: ToolCallView,
  actions?: ItemActions,
) {
  const live = actions?.subagentLive;
  const updates =
    live && Object.hasOwn(live, tool.id) ? live[tool.id] : undefined;
  const paired = updates && pairSubagentLive(view.calls, updates);
  const running = tool.result === undefined && actions?.inspectionOnly !== true;
  return view.calls.map((call, index) => {
    const run = view.runs?.[index];
    const liveRun = paired?.[index];
    return {
      call,
      run,
      model: run?.model ?? liveRun?.model ?? call.model,
      thinking: run?.thinking ?? liveRun?.thinking ?? call.thinking,
      cwd: run?.cwd ?? liveRun?.cwd ?? call.cwd ?? actions?.cwd,
      status:
        run?.status ??
        liveRun?.status ??
        (running ? ("running" as const) : ("unknown" as const)),
    };
  });
}

function sharedLabel(agents: ModelLabel[]): ModelLabel {
  const first = agents[0];
  if (
    !first ||
    first.model === undefined ||
    !agents.every((agent) => agent.model === first.model)
  )
    return {};
  return {
    model: first.model,
    thinking: agents.every((agent) => agent.thinking === first.thinking)
      ? first.thinking
      : undefined,
  };
}

function SubagentStatusView({ status }: { status: keyof typeof STATUS_GLYPH }) {
  return (
    <span class={`subagent-status subagent-status-${status}`}>
      <span aria-hidden="true">{STATUS_GLYPH[status]}</span>
      {STATUS_LABEL[status]}
    </span>
  );
}

function SubagentDisclosure({
  id,
  label,
  class: className,
  children,
}: {
  id?: string;
  label: unknown;
  class: string;
  children?: unknown;
}) {
  return (
    <details id={id} class={className}>
      <summary>
        <span class="subagent-summary-label">{label}</span>
        <span class="subagent-chevron">
          <CardChevronIcon colour="currentColor" />
        </span>
      </summary>
      {children}
    </details>
  );
}

function SubagentBody({
  agent: { call, run, model, thinking, cwd },
  actions,
}: {
  agent: ReturnType<typeof resolvedAgents>[number];
  actions?: ItemActions;
}) {
  const folder = cwd === undefined ? undefined : baseName(cwd) || cwd;
  return (
    <div class="subagent-body">
      {folder === undefined || cwd === undefined ? null : (
        <div class="subagent-meta">
          <span title={cwd}>{folder}</span>
        </div>
      )}
      {run === undefined ? null : (
        <div class="subagent-result">
          <div class="subagent-section-label">Result</div>
          {run.output === "" ? null : (
            <Markdown source={run.output} actions={actions} />
          )}
          {run.error === undefined ? null : (
            <p class="subagent-error">{run.error}</p>
          )}
          {run.output === "" && run.error === undefined ? (
            <p>
              {run.handledWithoutAgent
                ? "Prompt handled without an agent response."
                : "No output."}
            </p>
          ) : null}
          {run.captureTruncated ? (
            <p class="subagent-notice">
              Only the end of the output was captured.
            </p>
          ) : null}
        </div>
      )}
      <SubagentDisclosure class="subagent-disclosure" label="Prompt">
        <pre class="subagent-plain">{call.prompt}</pre>
      </SubagentDisclosure>
      <SubagentDisclosure class="subagent-disclosure" label="Run details">
        <dl class="subagent-settings">
          <dt>Agent</dt>
          <dd>{call.agent}</dd>
          {model === undefined ? null : (
            <>
              <dt>Model</dt>
              <dd>{model}</dd>
            </>
          )}
          {thinking === undefined ? null : (
            <>
              <dt>Reasoning</dt>
              <dd>{thinking}</dd>
            </>
          )}
          {cwd === undefined ? null : (
            <>
              <dt>Working directory</dt>
              <dd>{cwd}</dd>
            </>
          )}
          {call.initialContext === undefined ? null : (
            <>
              <dt>Requested initial context</dt>
              <dd>{call.initialContext}</dd>
            </>
          )}
          {call.session === undefined ? null : (
            <>
              <dt>Session</dt>
              <dd>{call.session}</dd>
            </>
          )}
        </dl>
      </SubagentDisclosure>
    </div>
  );
}

export function Subagent({
  view,
  call,
  actions,
}: {
  view: SubagentView;
  call: ToolCallView;
  actions?: ItemActions;
}) {
  const { calls, runs } = view;
  const running = call.result === undefined && actions?.inspectionOnly !== true;
  // What the tool last reported, while it is still reporting.
  const progress = actions?.progress?.[call.id];
  const agents = resolvedAgents(view, call, actions);
  const single = agents.length === 1 ? agents[0] : undefined;
  const status: keyof typeof STATUS_GLYPH = running
    ? "running"
    : view.failed
      ? "failed"
      : (runs ?? []).some((run) => run.status === "cancelled")
        ? "cancelled"
        : (runs ?? []).some((run) => run.status === "unknown")
          ? "unknown"
          : call.result
            ? "completed"
            : "unknown";
  const counts =
    runs && calls.length > 1
      ? (["completed", "failed", "cancelled", "unknown"] as const)
          .flatMap((state) => {
            const count = runs.filter((run) => run.status === state).length;
            if (count === 0) return [];
            const label = state === "unknown" ? "without result" : state;
            return [`${count.toLocaleString("en")} ${label}`];
          })
          .join(" · ")
      : "";
  const deferred = toolResultUrl(call, actions);
  return (
    <SubagentDisclosure
      id={`tool-${encodeURIComponent(call.id)}`}
      class="subagent-card"
      label={
        <span class="subagent-header">
          <span class="subagent-identity">
            <span class="subagent-name">
              Subagent ·{" "}
              {single
                ? single.call.agent
                : `${calls.length.toLocaleString("en")} agents`}
            </span>
            <SubagentModelLabel {...(single ?? sharedLabel(agents))} />
          </span>
          {counts === "" ? (
            <SubagentStatusView status={status} />
          ) : (
            <span class="subagent-counts">{counts}</span>
          )}
          {call.result?.seconds === undefined ? null : (
            <span class="subagent-duration">
              {formatDuration(call.result.seconds)}
            </span>
          )}
          {running && progress !== undefined ? (
            <span class="subagent-progress">{progress}</span>
          ) : null}
        </span>
      }
    >
      {deferred ? (
        <DeferredToolBody url={deferred} />
      ) : (
        <SubagentContent
          view={view}
          call={call}
          actions={actions}
          agents={agents}
        />
      )}
    </SubagentDisclosure>
  );
}

export function SubagentContent({
  view,
  call,
  actions,
  agents = resolvedAgents(view, call, actions),
}: {
  view: SubagentView;
  call: ToolCallView;
  actions?: ItemActions;
  agents?: ReturnType<typeof resolvedAgents>;
}) {
  const single = agents.length === 1 ? agents[0] : undefined;
  const raw = call.result?.text ?? "";
  return (
    <div class="tool-result" hx-morph-skip={call.result ? true : undefined}>
      {view.runs === null && call.result ? (
        <div class="subagent-body subagent-result">
          <div class="subagent-section-label">Result</div>
          <Markdown
            source={raw === "" ? "No output." : raw}
            actions={actions}
          />
        </div>
      ) : null}
      {single ? (
        <SubagentBody agent={single} actions={actions} />
      ) : (
        agents.map((agent) => (
          <SubagentDisclosure
            class="subagent-agent"
            label={
              <span class="subagent-header">
                <span class="subagent-identity">
                  <span class="subagent-name">{agent.call.agent}</span>
                  <SubagentModelLabel
                    model={agent.model}
                    thinking={agent.thinking}
                  />
                </span>
                <SubagentStatusView status={agent.status} />
              </span>
            }
          >
            <SubagentBody agent={agent} actions={actions} />
          </SubagentDisclosure>
        ))
      )}
      <div class="subagent-raw">
        <SubagentDisclosure class="subagent-disclosure" label="Raw input">
          <pre class="subagent-plain">
            {JSON.stringify(call.arguments, null, 2)}
          </pre>
        </SubagentDisclosure>
        {call.result ? (
          <SubagentDisclosure class="subagent-disclosure" label="Raw output">
            <pre class="subagent-plain">{raw}</pre>
          </SubagentDisclosure>
        ) : null}
      </div>
    </div>
  );
}
