import type { SlashCommand, SlashSource } from "@core/composer";
import { settingsUrl } from "@web/settings-url";
import { sameModel } from "@core/model-settings";
import type {
  ImageAttachment,
  ModelOption,
  Notice,
  SkillSelection,
  ThinkingChoice,
  ThinkingLevel,
} from "@core/ports";
import type { NewSessionView, SessionView } from "@core/workspace";
import { SkillsSelector } from "./Skills.tsx";
import {
  AttachImageIcon,
  ChevronDownIcon,
  CloseIcon,
  ComposerActionIcon,
  DropZoneIcon,
  MicrophoneIcon,
  ModelCheckIcon,
  MoreDotsIcon,
  SpinnerIcon,
  WarningTriangleIcon,
  WaveformIcon,
} from "./icons.tsx";
import { ConfigButton } from "./ConfigControls.tsx";

// pi-web's ChatInput (components/ChatInput.tsx): one column
// holding the banners, the queue panel, the 24px-radius surface and its
// toolbar. Inline file and skill completion use browser-side catalogs.

type CommandSource = Exclude<SlashSource, "skill">;
const SOURCE_LABEL: Record<CommandSource, string> = {
  builtin: "Built-in",
  extension: "Extensions",
  prompt: "Prompts",
};

/** pi-web groups the list in this order, whatever order the commands arrive in. */
const SOURCE_ORDER: CommandSource[] = ["builtin", "extension", "prompt"];

/** "1 match" / "N matches", as pi-web labels the `@` file menu. */
export function matchLabel(count: number): string {
  return count === 1 ? "1 match" : `${String(count)} matches`;
}

/**
 * The slash menu counts commands until something is typed after the slash,
 * and only then counts matches (ChatInput.tsx L1116-L1121).
 */
export function commandLabel(count: number, query: string): string {
  if (query !== "") return matchLabel(count);
  return count === 1 ? "1 command" : `${String(count)} commands`;
}

/**
 * The slash menu: pi-web's header with the count and the Tab / Enter hint,
 * then one section per source. The flat `data-index` is what the arrow keys
 * walk; `data-active` is the highlight pi-web's `.menu-item` CSS keys on.
 */
export function CommandMenu({
  commands,
  query = "",
}: {
  commands: SlashCommand[];
  /** What was typed after the slash: it picks the header's noun. */
  query?: string;
}) {
  const groups = SOURCE_ORDER.map((source) => ({
    source,
    items: commands.filter((command) => command.source === source),
  })).filter((group) => group.items.length > 0);
  const count = groups.reduce((sum, group) => sum + group.items.length, 0);
  let index = -1;
  return (
    <>
      <div class="composer-menu-header">
        <span>Slash commands · {commandLabel(count, query)}</span>
        {count > 0 && <span class="composer-menu-hint">Tab / Enter</span>}
      </div>
      <div class="composer-command-list">
        {count === 0 ? (
          <div class="composer-command-empty">
            {query === "" ? (
              "No commands available"
            ) : (
              <>
                No matching commands · skills use{" "}
                <span class="composer-menu-hint">$</span>
              </>
            )}
          </div>
        ) : (
          groups.map((group) => (
            <section class="composer-command-group">
              <div class="menu-section-label composer-command-heading">
                <span>{SOURCE_LABEL[group.source]}</span>
                <span class="composer-command-count">
                  {String(group.items.length)}
                </span>
              </div>
              <div>
                {group.items.map((command) => {
                  index += 1;
                  return (
                    <button
                      type="button"
                      class="menu-item composer-command"
                      data-command={command.name}
                      data-index={String(index)}
                    >
                      <span class="composer-command-name">
                        /{command.name}
                        {command.manual ? (
                          <span class="composer-command-manual">Manual</span>
                        ) : null}
                      </span>
                      {command.description ? (
                        <span class="composer-command-description">
                          {command.description}
                        </span>
                      ) : null}
                    </button>
                  );
                })}
              </div>
            </section>
          ))
        )}
      </div>
    </>
  );
}

/** One batch of notices, appended to the shelf by the session's SSE stream. */
export function Toasts({ notices }: { notices: Notice[] }) {
  return (
    <>
      {notices.map((notice) => (
        <div
          class={`notice-shelf-item is-${notice.level}`}
          role={notice.level === "error" ? "alert" : "status"}
        >
          <span class="notice-shelf-dot" />
          <span tabindex={0} class="notice-shelf-text">
            {notice.message}
          </span>
        </div>
      ))}
    </>
  );
}

/**
 * Images a recall took back out of the queue. The client bundle turns each
 * one into a File and puts it back in the attachment strip; nothing renders.
 */
export function RecalledImages({
  images,
  oob,
}: {
  images: ImageAttachment[];
  oob?: boolean;
}) {
  return (
    <div
      id="recalled-images"
      hidden
      hx-swap-oob={oob === false ? undefined : "innerHTML"}
    >
      {images.map((image) => (
        <span data-image={image.data} data-mime={image.mimeType} />
      ))}
    </div>
  );
}

export function ComposerText({
  draft,
  skills,
}: {
  draft?: string;
  skills?: SkillSelection[];
}) {
  return (
    <textarea
      id="composer-text"
      name="text"
      class="composer-textarea"
      data-restored-draft={draft !== undefined ? "" : undefined}
      data-restored-skills={
        skills === undefined ? undefined : JSON.stringify(skills)
      }
      rows={1}
      placeholder="Message…"
      // The browser keyboard must not steal Enter from a phone user.
      enterkeyhint="enter"
    >
      {draft ?? ""}
    </textarea>
  );
}

/** pi-web's ModelNoticeBanner, for the one tone web-pi raises. */
export function ModelScopeWarning({ warnings }: { warnings: string[] }) {
  if (warnings.length === 0) return <></>;
  return (
    <div role="alert" class="composer-model-warning">
      <span class="composer-model-warning-icon">
        <WarningTriangleIcon />
      </span>
      <div class="composer-model-warning-body">
        <div class="composer-model-warning-title">
          Model scope warning{warnings.length === 1 ? "" : "s"}
        </div>
        <div class="composer-model-warning-text">{warnings.join("\n")}</div>
      </div>
    </div>
  );
}

/** Everything the model selector renders from, wherever it is rendered. */
export type ModelPick = {
  models: ModelOption[];
  current: ModelOption | null;
  levels: ThinkingChoice[];
  level?: ThinkingLevel;
  /** A live session applies a pick at once; `/new` only records it. */
  sessionId?: string;
  cwd?: string;
  /** New-session defaults are display-only until deliberately chosen. */
  explicitModel?: boolean;
  thinkingOverride?: ThinkingLevel;
  /** A running turn locks the selector, as pi-web does. */
  disabled?: boolean;
};

type ComposerView = Pick<
  SessionView,
  "status" | "models" | "model" | "thinking" | "voiceEnabled"
> & {
  summary: Pick<SessionView["summary"], "id">;
};

/** How many models it takes before the menu needs a filter box (pi-web: >8). */
const FILTER_FROM = 8;

/**
 * What the selector shows for a session. `disabled` is also kept in step by
 * the client while a turn runs: the stream only re-sends this subtree when
 * the model or its levels change, not on every frame of a turn.
 */
export function modelPick(view: ComposerView): ModelPick {
  const { status } = view;
  const current = status?.model ?? view.model ?? null;
  return {
    models: view.models,
    current,
    // A session nothing is running for still offers the levels its model
    // knows, as pi-web's picker does from the model list alone.
    levels: status?.thinkingLevels ?? current?.thinkingLevels ?? [],
    ...(status === null
      ? view.thinking === undefined
        ? {}
        : { level: view.thinking }
      : { level: status.thinkingLevel }),
    sessionId: view.summary.id,
    disabled: status?.running === true || status?.compacting === true,
  };
}

function modelValue(model: ModelOption): string {
  return `${model.provider}/${model.id}`;
}

/** The effective level, using the provider's label when it has one. */
function levelLabel(pick: ModelPick): string {
  if (!pick.current) return "Model unavailable";
  if (!pick.current.reasoning) return "off";
  const choice = pick.levels.find((entry) => entry.level === pick.level);
  return choice?.label ?? pick.level ?? "Model unavailable";
}

/** Where a pick goes, as htmx attributes: the same swap in both places. */
function pickAttributes(pick: ModelPick, value: string) {
  const target = {
    "hx-target": "closest .model-selector",
    "hx-swap": "outerHTML",
  };
  const model = encodeURIComponent(value);
  if (pick.sessionId !== undefined) {
    return {
      // The button sits inside the composer form: without this htmx would
      // post the draft and its attachments along with the pick.
      "data-request-fields": "none",
      "hx-post": `/sessions/${pick.sessionId}/model?model=${model}`,
      ...target,
    };
  }
  const cwd = encodeURIComponent(pick.cwd ?? "");
  return {
    "hx-get": `/workspaces/model-selector?cwd=${cwd}&model=${model}`,
    "hx-include": "[name='thinking']",
    ...target,
  };
}

/** pi-web's reasoning row: the label and the level select. */
function ReasoningField({ pick }: { pick: ModelPick }) {
  const current = pick.current;
  const value =
    pick.sessionId === undefined || current === null
      ? {}
      : {
          "hx-post": `/sessions/${pick.sessionId}/model?model=${encodeURIComponent(modelValue(current))}`,
          "hx-trigger": "change",
          "data-request-fields": "thinking",
          "hx-target": "closest .model-selector",
          "hx-swap": "outerHTML",
        };
  return (
    <label class="composer-thinking-field">
      <span>Change reasoning level</span>
      {pick.sessionId === undefined ? (
        <input
          type="hidden"
          name="thinking"
          value={pick.thinkingOverride ?? ""}
        />
      ) : null}
      <select
        name={pick.sessionId === undefined ? "display-thinking" : "thinking"}
        disabled={pick.disabled === true || !current?.reasoning}
        data-unavailable={!current?.reasoning ? "" : undefined}
        {...value}
      >
        {current === null ? (
          <option value="" selected>
            Model unavailable
          </option>
        ) : null}
        {(current && !current.reasoning
          ? [{ level: "off", label: "off" }]
          : pick.levels
        ).map((choice) => (
          <option value={choice.level} selected={choice.level === pick.level}>
            {choice.label}
          </option>
        ))}
      </select>
    </label>
  );
}

/** pi-web sorts the whole list by display name, never by which is current. */
const MODEL_COLLATOR = new Intl.Collator("en", {
  numeric: true,
  sensitivity: "base",
});

function compareModels(a: ModelOption, b: ModelOption): number {
  return (
    MODEL_COLLATOR.compare(a.name || a.id, b.name || b.id) ||
    MODEL_COLLATOR.compare(a.provider, b.provider) ||
    MODEL_COLLATOR.compare(a.id, b.id)
  );
}

/**
 * pi-web's ModelSelector: the toolbar trigger and the listbox it anchors.
 * The popover is the browser's — `popovertarget` opens it, light dismiss and
 * Escape close it — and CSS anchor positioning pins it to the trigger, so
 * nothing here needs a script.
 */
export function ModelSelector({
  pick,
  oob,
}: {
  pick: ModelPick;
  /** The session stream re-renders the whole selector in place. */
  oob?: boolean;
}) {
  const { current, disabled } = pick;
  const models = [...pick.models].sort(compareModels);
  const name =
    current?.name ?? (models.length === 0 ? "No models" : "Select model");
  const detail = levelLabel(pick);
  const providers = [...new Set(models.map((model) => model.provider))];
  return (
    <div
      id="model-selector"
      hx-get={
        pick.sessionId
          ? `/sessions/${pick.sessionId}/model-selector`
          : `/workspaces/model-selector?${new URLSearchParams({ cwd: pick.cwd ?? "", ...(pick.explicitModel && current ? { model: modelValue(current) } : {}), ...(pick.thinkingOverride ? { thinking: pick.thinkingOverride } : {}) }).toString()}`
      }
      hx-trigger="models-changed from:body"
      hx-target="this"
      hx-swap="outerHTML"
      class={`model-selector is-composer${disabled === true ? " is-disabled" : ""}`}
      hx-swap-oob={oob === true ? "outerHTML" : undefined}
    >
      {/* `/new` posts the pick with the first prompt instead of applying it. */}
      {pick.sessionId === undefined ? (
        <input
          type="hidden"
          name="model"
          value={pick.explicitModel && current ? modelValue(current) : ""}
        />
      ) : null}
      <button
        type="button"
        id="model-trigger"
        class="anchor-model-selector"
        popovertarget="model-menu"
        aria-haspopup="dialog"
        aria-expanded="false"
        aria-label="Model and reasoning"
        disabled={disabled === true}
        title={
          disabled === true
            ? name
            : models.length > 0
              ? "Change model"
              : "No available models"
        }
      >
        <span class="composer-model-name">{name}</span>
        <span class="composer-model-detail">{detail}</span>
        <ChevronDownIcon />
      </button>
      <div
        id="model-menu"
        popover="auto"
        class="anchored-menu menu-surface opens-up menu-model-selector"
        role="dialog"
        aria-label="Model and reasoning"
      >
        <ReasoningField pick={pick} />
        {models.length > FILTER_FROM ? (
          <div class="menu-filter-row">
            <input
              id="model-filter"
              class="menu-filter composer-model-filter-input"
              placeholder="Filter models…"
              aria-label="Filter models…"
              autocomplete="off"
              spellcheck={false}
              // Showing a popover focuses its first autofocus element, which
              // is where pi-web's ref.focus() put the caret.
              autofocus
            />
          </div>
        ) : null}
        <div
          role="listbox"
          aria-label="Select model"
          class="composer-model-list"
        >
          {models.length === 0 ? (
            <div class="composer-model-empty">
              No model choices.{" "}
              <a
                href={settingsUrl(
                  pick.sessionId ?? "",
                  pick.cwd ?? "",
                  "models",
                )}
              >
                Choose models in Settings
              </a>
            </div>
          ) : (
            providers.map((provider) => (
              <div class="composer-model-provider" data-provider={provider}>
                {providers.length > 1 ? (
                  <div class="menu-section-label composer-model-provider-heading">
                    {provider}
                  </div>
                ) : null}
                {models
                  .filter((model) => model.provider === provider)
                  .map((model) => {
                    const active =
                      current !== null && sameModel(current, model);
                    return (
                      <button
                        type="button"
                        role="option"
                        class="menu-item composer-model-option"
                        aria-selected={active ? "true" : "false"}
                        data-model-name={model.name}
                        {...pickAttributes(pick, modelValue(model))}
                      >
                        {active ? (
                          <ModelCheckIcon />
                        ) : (
                          <span class="composer-model-check-space" />
                        )}
                        <span
                          title={model.name}
                          class="composer-model-option-name"
                        >
                          {model.name}
                        </span>
                      </button>
                    );
                  })}
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}

/**
 * The compact “more” menu: a phone has no Alt key and no room for the
 * extension status line, so both live here on narrow or short viewports.
 */
function MoreControls({ sessionId }: { sessionId?: string }) {
  return (
    <>
      <button
        type="button"
        id="composer-controls-trigger"
        class="anchor-composer-controls composer-more"
        popovertarget="composer-controls"
        aria-expanded="false"
        title="Session controls"
        aria-label="Session controls"
      >
        <MoreDotsIcon size={18} />
      </button>
      <div
        id="composer-controls"
        popover="auto"
        class="anchored-menu menu-surface opens-up menu-composer-controls"
      >
        {sessionId === undefined ? null : (
          <button
            type="button"
            class="menu-item composer-stop"
            hx-post={`/sessions/${sessionId}/abort`}
            data-request-fields="none"
            hx-swap="none"
          >
            Stop agent
          </button>
        )}
        {/* The shelf's own status line is sr-only on a phone; this is the
            visible copy. The client keeps it
            in step with the shelf, and it stays out of the accessibility tree
            because the live region below already announces the same text. */}
        <section
          id="composer-status-section"
          aria-label="Extension status"
          hidden
        >
          <div class="menu-section-label">Extension status</div>
          <div class="extension-status-shelf has-status" aria-hidden="true">
            <div class="extension-status-line">
              <span id="shelf-mobile" class="extension-status-text" />
            </div>
          </div>
        </section>
      </div>
    </>
  );
}

/**
 * The foreground voice conversation: the strip shown while one runs, the row
 * that offers an explicit resume after it stopped, and the two questions it
 * asks. All of it starts hidden; `client/voice.ts` owns every state. The
 * dialogs sit inside the composer form, so their buttons are plain buttons,
 * not a nested `<form method="dialog">`.
 */
function VoiceConversation() {
  return (
    <>
      <section
        id="voice-strip"
        class="voice-strip"
        tabindex={-1}
        aria-label="Voice conversation"
        hidden
      >
        <div class="voice-caption" hidden>
          <div class="voice-caption-heading">
            <span class="voice-caption-label">Spoken summary</span>
            <button type="button" class="voice-action voice-skip">
              Skip audio
            </button>
          </div>
          <p class="voice-caption-text" />
        </div>
        <div class="voice-line">
          <span class="voice-mark">
            <WaveformIcon size={18} />
          </span>
          <span class="voice-state" role="status" aria-atomic="true">
            <span class="voice-state-label" />{" "}
            <span class="voice-state-detail" hidden>
              Mic muted
            </span>
          </span>
          <button
            type="button"
            class="voice-action voice-mute"
            aria-pressed="false"
          >
            Mute
          </button>
          <button type="button" class="voice-action voice-end">
            End voice
          </button>
        </div>
      </section>
      <div id="voice-paused" class="voice-paused" hidden>
        <span class="voice-paused-text" role="status" />
        <button type="button" class="voice-action voice-resume">
          Resume
        </button>
        <button
          type="button"
          class="voice-dismiss"
          aria-label="Dismiss"
          title="Dismiss"
        >
          <CloseIcon size={16} />
        </button>
      </div>
      <dialog
        id="voice-consent"
        class="voice-dialog"
        aria-labelledby="voice-consent-title"
      >
        <div class="voice-dialog-panel">
          <div class="voice-dialog-body">
            <div id="voice-consent-title" class="voice-dialog-title">
              Start a voice conversation?
            </div>
            <p class="voice-dialog-message">
              After each pause, your words are sent to this session as a
              message, automatically. The agent acts on them with its usual
              tools and permissions, and new replies are summarized aloud.
            </p>
            <p class="voice-dialog-message">
              OpenAI processes your audio and the reply text. Voice runs only
              while this page stays open and visible. Ending it never stops the
              agent.
            </p>
          </div>
          <div class="dialog-actions voice-dialog-actions">
            <ConfigButton value="cancel">Cancel</ConfigButton>
            <ConfigButton variant="primary" value="confirm">
              Start voice
            </ConfigButton>
          </div>
        </div>
      </dialog>
      <dialog
        id="voice-switch"
        class="voice-dialog"
        aria-labelledby="voice-switch-title"
      >
        <div class="voice-dialog-panel">
          <div class="voice-dialog-body">
            <div id="voice-switch-title" class="voice-dialog-title">
              End voice and switch?
            </div>
            <p class="voice-dialog-message">
              Voice stays with this session. Leaving stops the microphone and
              playback; the agent keeps working and your draft stays here. Voice
              does not start in the next session.
            </p>
          </div>
          <div class="dialog-actions voice-dialog-actions">
            <ConfigButton value="cancel">Stay</ConfigButton>
            <ConfigButton variant="danger" value="confirm">
              {"End voice & switch"}
            </ConfigButton>
          </div>
        </div>
      </dialog>
    </>
  );
}

/** pi-web's drag-and-drop overlay; the client bundle unhides it. */
export function DropZone() {
  return (
    <div class="chat-drop-zone" hidden>
      <DropZoneIcon />
    </div>
  );
}

/**
 * `sessionId` posts into an existing session; `cwd` starts a new one. The two
 * differ only in where the form posts, whether the menus have a session to ask
 * for commands and files, and whether a model pick applies now or on send.
 */
export function Composer({
  sessionId,
  cwd,
  draft,
  skills,
  images = [],
  view,
  start,
  status,
}: {
  sessionId?: string;
  cwd?: string;
  draft?: string;
  skills?: SkillSelection[];
  images?: ImageAttachment[];
  /** The session this composer belongs to: its models and running state. */
  view?: ComposerView;
  /** Set on the new-session page: the model to start in this folder with. */
  start?: NewSessionView;
  /** The banners and queue panel, so the first render matches the stream's. */
  status?: unknown;
}) {
  const voice = sessionId !== undefined && view?.voiceEnabled;
  const pick: ModelPick | undefined = view
    ? modelPick(view)
    : start
      ? {
          models: start.models,
          current: start.model ?? null,
          levels: start.model?.thinkingLevels ?? [],
          ...(start.thinkingLevel === undefined
            ? {}
            : { level: start.thinkingLevel }),
          cwd: start.cwd,
        }
      : undefined;
  return (
    <form
      id="composer"
      class="chat-input"
      action={
        sessionId === undefined ? "/sessions" : `/sessions/${sessionId}/prompt`
      }
      method="post"
      enctype="multipart/form-data"
      data-session-id={sessionId}
      data-cwd={cwd}
      data-complete={start?.usable === true ? "folder" : undefined}
    >
      <input
        id="image-input"
        type="file"
        name="attachments[]"
        multiple
        hidden
      />
      <div class="composer-column">
        {sessionId === undefined && cwd !== undefined ? (
          <input type="hidden" name="cwd" value={cwd} />
        ) : null}
        {/* pi-web's banners and queue panel live here, above the surface and
            inside the composer column; the session stream re-renders them. */}
        <div id="status">
          {status}
          {start ? <ModelScopeWarning warnings={start.modelWarnings} /> : null}
        </div>
        <div
          class="composer-submission-status"
          id="composer-sending"
          role="status"
        />
        <div
          class="composer-queue composer-recovery"
          id="composer-recovery"
          role="region"
          aria-label="Submissions to recover"
          hidden
        />
        {voice ? <VoiceConversation /> : null}
        <div class="composer-input-host">
          <div
            id="slash-menu"
            class="menu-surface menu-panel composer-completion-panel"
            hidden
          />
          <div
            id="at-menu"
            class="menu-surface menu-panel composer-completion-panel"
            hidden
          />
          <div
            id="skill-menu"
            class="menu-surface menu-panel composer-completion-panel"
            hidden
          />
          <div class="composer-surface">
            <div id="image-previews" class="composer-image-previews" hidden />
            <div
              id="skill-chips"
              class="composer-skill-chips"
              role="group"
              aria-label="Selected skills"
              hidden
            />
            <ComposerText draft={draft} skills={skills} />
            <div class="composer-toolbar">
              <button
                type="button"
                id="attach-image"
                class="composer-attach"
                title="Attach files"
                aria-label="Attach files"
              >
                <AttachImageIcon />
              </button>
              <MoreControls sessionId={sessionId} />
              {pick === undefined ? null : <ModelSelector pick={pick} />}
              <SkillsSelector sessionId={sessionId} cwd={cwd} skills={skills} />
              <div class="composer-dictation-actions">
                {voice ? (
                  <button
                    type="button"
                    id="voice-button"
                    class="composer-voice"
                    aria-label="Start voice conversation"
                    title="Start voice conversation"
                    disabled
                  >
                    <WaveformIcon />
                  </button>
                ) : null}
                <button
                  type="button"
                  id="dictation-button"
                  class="composer-dictation"
                  aria-label="Record dictation"
                  aria-describedby="dictation-status"
                  title="Record dictation"
                  disabled
                >
                  <span data-dictation-icon="idle">
                    <MicrophoneIcon />
                  </span>
                  <span data-dictation-icon="permission" hidden>
                    <CloseIcon size={16} />
                  </span>
                  <span data-dictation-icon="recording" hidden>
                    <ComposerActionIcon action="stop" size={14} />
                  </span>
                  <span data-dictation-icon="transcribing" hidden>
                    <SpinnerIcon size={16} />
                  </span>
                </button>
                <button
                  type="submit"
                  class="composer-action-primary"
                  data-action="send"
                  data-behavior="steer"
                  aria-label="Send"
                  title="Send"
                  disabled
                >
                  <ComposerActionIcon action="send" />
                </button>
              </div>
            </div>
            <div
              id="dictation-status"
              class="composer-dictation-status sr-only"
              role="status"
              aria-live="polite"
              aria-atomic="true"
            />
          </div>
        </div>
        <div class="composer-shell-mode" id="shell-hint" hidden />
        <span class="sr-only" role="status" id="composer-running-note" />
        <RecalledImages images={images} oob={false} />
      </div>
    </form>
  );
}
