// A foreground voice conversation with the session on screen. The reader
// speaks, the server transcribes and sends the words into the session as
// ordinary messages, and new replies come back as spoken summaries. This
// module owns the composer's voice controls and the call behind them; the
// transcript, the draft, its attachments and the running turn are not its to
// touch.
//
// One call exists at a time, bound to the session it was started in. It never
// follows the reader to another session, and it never resumes by itself:
// hiding the page, losing the connection or the microphone releases
// everything at once and leaves a row that offers an explicit resume.

import type { VoiceEvent } from "@core/voice";
import type { Htmx } from "htmx.org";
import type { Dictation } from "./dictation.ts";
import { requestContext } from "./htmx.ts";
import { sessionLinkClick } from "./navigation.ts";
import {
  openVoiceAudio,
  voiceUnsupported,
  type VoiceAudio,
} from "./voice-audio.ts";
import {
  decodePcm,
  endVoiceCall,
  openVoiceInputs,
  startVoiceCall,
  voiceError,
  voiceEvents,
  type VoiceInputs,
} from "./voice-call.ts";

const CONSENT_KEY = "web-pi:voice-consent";

type Speech = {
  id: string;
  caption: string;
  pending: Int16Array[];
  done: boolean;
};

type Call = {
  sessionId: string;
  controller: AbortController;
  audio: VoiceAudio;
  /** What the server last said the conversation is doing. */
  phase: "hearing" | "transcribing" | "working" | "listening";
  /** The server's handle for this call, and the lane that posts with it. */
  token?: string;
  inputs?: VoiceInputs;
  micOpen: boolean;
  muted: boolean;
  /** Only the first clip owns the speaker, caption and Skip button. */
  speeches: Speech[];
};

/** Why a call stopped, and what the reader can do about it. */
type Pause = { message: string; action?: "Resume" | "Retry" };
const PAUSED: Pause = { message: "Voice paused · Mic off", action: "Resume" };
const DISCONNECTED: Pause = {
  message: "Voice disconnected · Mic off",
  action: "Resume",
};

/** The voice markup of one composer, as `views/Composer.tsx` renders it. */
function controls(form: HTMLElement) {
  const need = <T extends HTMLElement>(
    selector: string,
    type: new () => T,
  ): T => {
    const found = form.querySelector(selector);
    if (!(found instanceof type))
      throw new Error(`No ${selector} in the composer`);
    return found;
  };
  if (!form.querySelector("#voice-button")) return null;
  try {
    return {
      button: need("#voice-button", HTMLButtonElement),
      strip: need("#voice-strip", HTMLElement),
      caption: need(".voice-caption", HTMLElement),
      captionText: need(".voice-caption-text", HTMLElement),
      skip: need(".voice-skip", HTMLButtonElement),
      label: need(".voice-state-label", HTMLElement),
      detail: need(".voice-state-detail", HTMLElement),
      mute: need(".voice-mute", HTMLButtonElement),
      end: need(".voice-end", HTMLButtonElement),
      paused: need("#voice-paused", HTMLElement),
      pausedText: need(".voice-paused-text", HTMLElement),
      resume: need(".voice-resume", HTMLButtonElement),
      dismiss: need(".voice-dismiss", HTMLButtonElement),
      consent: need("#voice-consent", HTMLDialogElement),
      leave: need("#voice-switch", HTMLDialogElement),
    };
  } catch {
    // Incomplete markup cannot safely control a call.
    return null;
  }
}

type View = NonNullable<ReturnType<typeof controls>> & {
  sessionId: string;
  dictation: Dictation;
  dictating: boolean;
};

let call: Call | undefined;
let paused: (Pause & { sessionId: string }) | undefined;
let view: View | undefined;
/** Where the reader asked to go while a call was active. */
let destination: string | undefined;
let consentGiven = false;
let voiceSetUp = false;

function htmx(): Htmx {
  return (globalThis as unknown as { htmx: Htmx }).htmx;
}

function consented(): boolean {
  if (consentGiven) return true;
  try {
    consentGiven = localStorage.getItem(CONSENT_KEY) === "1";
  } catch {
    // A private window asks again on its next page load.
  }
  return consentGiven;
}

function recordConsent(): void {
  consentGiven = true;
  try {
    localStorage.setItem(CONSENT_KEY, "1");
  } catch {
    // Kept for this page only.
  }
}

/** Both directions are up: the server answered and the microphone is open. */
function live(active: Call): boolean {
  return active.inputs !== undefined && active.micOpen;
}

function stateLabel(active: Call): string {
  if (active.speeches.length) return "Speaking";
  if (!live(active)) return "Connecting…";
  if (active.phase === "working") return "Agent working";
  if (active.phase === "transcribing") return "Transcribing…";
  return active.muted ? "Muted" : "Listening";
}

/** A live region announces every write, so only a change is written. */
function setText(element: HTMLElement, text: string): boolean {
  if (element.textContent === text) return false;
  element.textContent = text;
  return true;
}

function paint(): void {
  if (!view) return;
  const active = call?.sessionId === view.sessionId ? call : undefined;
  const stopped = paused?.sessionId === view.sessionId ? paused : undefined;

  view.strip.hidden = !active;
  if (active) {
    const label = stateLabel(active);
    setText(view.label, label);
    view.detail.hidden = !active.muted || label === "Muted";
    view.mute.disabled = !live(active);
    setText(view.mute, active.muted ? "Unmute" : "Mute");
    view.mute.setAttribute("aria-pressed", String(active.muted));
    const speech = active.speeches[0];
    view.caption.hidden = !speech;
    // A long summary keeps its newest words in view.
    if (setText(view.captionText, speech?.caption ?? "") && speech)
      view.captionText.scrollTop = view.captionText.scrollHeight;
  }

  view.paused.hidden = !stopped;
  if (stopped) {
    setText(view.pausedText, stopped.message);
    view.resume.hidden = !stopped.action;
    view.resume.disabled = view.dictating;
    setText(view.resume, stopped.action ?? "");
  }

  view.button.hidden = Boolean(active) || Boolean(stopped);
  view.button.disabled = view.dictating;
  const title = view.dictating
    ? "Stop dictation to start voice"
    : "Start voice conversation";
  if (view.button.title !== title) {
    view.button.title = title;
    view.button.setAttribute("aria-label", title);
  }
  view.dictation.block(active ? "End voice to dictate" : null);
}

/** Runs `change`, then keeps keyboard focus on a control that still shows. */
function keepFocus(change: () => void): void {
  const focused = document.activeElement;
  const ours =
    view !== undefined &&
    focused instanceof HTMLElement &&
    (focused === view.button ||
      view.strip.contains(focused) ||
      view.paused.contains(focused));
  change();
  if (!ours || !view) return;
  const next = !view.strip.hidden
    ? view.strip
    : !view.paused.hidden && !view.resume.hidden
      ? view.resume
      : view.button;
  if (!next.hidden) next.focus({ preventScroll: true });
}

/** Releases the microphone, playback and the connection, all at once. */
function finish(pause?: Pause): void {
  const ended = call;
  if (!ended) return;
  call = undefined;
  if (ended.token) endVoiceCall(ended.sessionId, ended.token);
  ended.controller.abort();
  ended.audio.close();
  paused = pause ? { ...pause, sessionId: ended.sessionId } : undefined;
  keepFocus(paint);
}

async function openMic(active: Call): Promise<void> {
  try {
    await active.audio.openMic((frame) => {
      if (call === active && !active.muted) active.inputs?.audio(frame);
    });
  } catch (error) {
    if (call !== active) return;
    finish({
      message:
        error instanceof Error && error.name === "NotAllowedError"
          ? "Microphone access is blocked. Allow it for this site, then retry."
          : "Could not access your microphone. Check it is connected and available.",
      action: "Retry",
    });
    return;
  }
  if (call !== active) return;
  active.micOpen = true;
  paint();
}

/** Schedule only the audible clip. Generation can run ahead of playback;
 * skipping must not leave the next clip waiting on the old audio clock. */
function playHead(active: Call): void {
  const speech = active.speeches[0];
  if (!speech) return;
  for (const pcm of speech.pending) active.audio.play(pcm);
  speech.pending.length = 0;
  if (speech.done) {
    active.audio.finish(() => {
      if (call !== active || active.speeches[0] !== speech) return;
      active.speeches.shift();
      playHead(active);
      paint();
    });
  }
}

function receive(active: Call, event: VoiceEvent): void {
  switch (event.type) {
    case "ready":
      if (active.inputs) break;
      active.token = event.token;
      active.inputs = openVoiceInputs(
        active.sessionId,
        event.token,
        active.controller.signal,
        (message) => {
          if (call === active)
            finish(message ? { message, action: "Resume" } : DISCONNECTED);
        },
      );
      break;
    case "hearing":
      // The reader spoke: whatever was playing gives way at once.
      active.phase = "hearing";
      active.speeches.length = 0;
      active.audio.stop();
      break;
    case "transcribing":
    case "working":
    case "listening":
      active.phase = event.type;
      break;
    case "speaking":
      if (active.speeches.length >= 5) {
        finish({
          message: "Voice playback fell behind · Mic off",
          action: "Resume",
        });
        return;
      }
      active.speeches.push({
        id: event.id,
        caption: "",
        pending: [],
        done: false,
      });
      break;
    case "audio":
    case "caption":
    case "done": {
      // Only speaking opens a clip. Late events after skip or hearing do nothing.
      const speech = active.speeches.find((clip) => clip.id === event.id);
      if (!speech || speech.done) break;
      if (event.type === "caption") speech.caption += event.delta;
      else {
        if (event.type === "audio") speech.pending.push(decodePcm(event.audio));
        else speech.done = true;
        if (speech === active.speeches[0]) playHead(active);
      }
      break;
    }
    case "error":
    case "ping":
      break;
  }
}

async function run(active: Call): Promise<void> {
  // Allow the backend's runtime open (30s) and provider startup (15s).
  // Pings cannot keep an unanswered permission prompt open indefinitely.
  const startup = setTimeout(() => {
    if (call === active && !live(active))
      finish({ message: "Voice startup timed out · Mic off", action: "Retry" });
  }, 50_000);
  let downlink: ReturnType<typeof setTimeout> | undefined;
  const heartbeat = () => {
    // The backend pings every 10s even when muted. Successful input POSTs
    // do not prove that the response stream is still reaching the browser.
    clearTimeout(downlink);
    downlink = setTimeout(() => {
      if (call === active) finish(DISCONNECTED);
    }, 25_000);
  };
  active.controller.signal.addEventListener(
    "abort",
    () => {
      clearTimeout(startup);
      clearTimeout(downlink);
    },
    { once: true },
  );
  try {
    const response = await startVoiceCall(
      active.sessionId,
      active.controller.signal,
    );
    if (call !== active) return;
    if (!response.ok || !response.body) {
      const message = await voiceError(
        response,
        "Could not start voice. Try again.",
      );
      if (call === active) finish({ message, action: "Retry" });
      return;
    }
    // Only now: a server that refuses voice never costs a permission prompt.
    heartbeat();
    void openMic(active);
    for await (const event of voiceEvents(response.body)) {
      if (call !== active) return;
      if (event.type === "error") {
        finish({ message: event.message, action: "Resume" });
        return;
      }
      heartbeat();
      receive(active, event);
      paint();
    }
    if (call === active) finish(DISCONNECTED);
  } catch {
    if (call !== active) return;
    finish(
      active.token
        ? DISCONNECTED
        : {
            message:
              "Could not start voice. Check your connection and try again.",
            action: "Retry",
          },
    );
  }
}

/** Must run inside the reader's click: playback is unlocked there. */
function connect(sessionId: string): void {
  if (call || view?.sessionId !== sessionId || view.dictating) return;
  const active: Call = {
    sessionId,
    controller: new AbortController(),
    audio: openVoiceAudio((loss) => {
      if (call !== active) return;
      finish({
        message:
          loss === "microphone"
            ? "Microphone disconnected · Voice ended"
            : "Audio was interrupted · Mic off",
        action: "Resume",
      });
    }),
    phase: "listening",
    micOpen: false,
    muted: false,
    speeches: [],
  };
  call = active;
  paused = undefined;
  keepFocus(paint);
  void run(active);
}

function start(sessionId: string): void {
  if (call || !view || view.dictating) return;
  const unsupported = voiceUnsupported();
  if (unsupported) {
    paused = { sessionId, message: unsupported };
    keepFocus(paint);
  } else if (consented()) connect(sessionId);
  else if (!view.consent.open) view.consent.showModal();
}

function toggleMute(): void {
  const active = call;
  if (!active?.inputs || !live(active)) return;
  active.muted = !active.muted;
  active.audio.setMuted(active.muted);
  if (active.muted) active.inputs.dropAudio();
  active.inputs.control({ type: "mute", muted: active.muted });
  paint();
}

function skip(): void {
  const active = call;
  const speech = active?.speeches.shift();
  if (!active || !speech) return;
  active.audio.stop();
  playHead(active);
  active.inputs?.control({ type: "skip", id: speech.id });
  keepFocus(paint);
}

/** Opens the page the reader chose, as a session link does. */
function open(path: string): void {
  void htmx()
    .ajax("GET", path, {
      source: "#session-region",
      target: "#session-region",
      swap: "outerHTML",
      push: path,
    })
    .catch(() => {});
}

/** A call never moves: leaving its session ends it, and only when agreed. */
function askToLeave(path: string): void {
  destination = path;
  if (!view) {
    finish();
    open(path);
  } else if (!view.leave.open) view.leave.showModal();
}

function leavesCall(url: URL): boolean {
  return call !== undefined && url.pathname !== `/sessions/${call.sessionId}`;
}

/** Page-wide: what ends a call from outside its composer. */
export function setUpVoice(): void {
  if (voiceSetUp) return;
  voiceSetUp = true;
  // A hidden or locked page must not keep listening or speaking.
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) finish(PAUSED);
  });
  addEventListener("pagehide", () => {
    finish(PAUSED);
  });
  addEventListener("offline", () => {
    finish(DISCONNECTED);
  });
  // Capture: ask before navigation's own listeners count the reader as gone.
  document.addEventListener(
    "click",
    (event) => {
      if (!call) return;
      const url = sessionLinkClick(event);
      if (!url || !leavesCall(url)) return;
      event.preventDefault();
      event.stopPropagation();
      askToLeave(url.pathname + url.search);
    },
    true,
  );
  document.addEventListener(
    "htmx:before:request",
    (event) => {
      if (!call || event.defaultPrevented) return;
      const ctx = requestContext(event);
      if (
        ctx.target?.id !== "session-region" ||
        ctx.request.method.toUpperCase() !== "GET"
      )
        return;
      const url = new URL(ctx.request.action, location.href);
      if (!leavesCall(url)) return;
      event.preventDefault();
      // Back/Forward has already changed the address; keep it with the view.
      if (ctx.request.headers["HX-History-Restore-Request"] === "true")
        history.pushState({ htmx: true }, "", `/sessions/${call.sessionId}`);
      askToLeave(url.pathname + url.search);
    },
    true,
  );
}

/** Binds the voice controls of one composer; a call outlives a re-render. */
export function mountVoice(
  form: HTMLFormElement,
  signal: AbortSignal,
  dictation: Dictation,
): { dictating(active: boolean): void } {
  const sessionId = form.dataset["sessionId"];
  const found = sessionId ? controls(form) : null;
  if (!sessionId || !found) {
    // Another page took the screen: the call does not come along.
    finish();
    paused = undefined;
    return { dictating() {} };
  }
  const own: View = { ...found, sessionId, dictation, dictating: false };
  if (call && call.sessionId !== sessionId) finish();
  if (paused && paused.sessionId !== sessionId) paused = undefined;
  view = own;

  const choice = (event: Event): string | undefined =>
    event.target instanceof Element
      ? event.target.closest("button")?.value
      : undefined;
  const on = (target: HTMLElement, type: string, listener: EventListener) => {
    target.addEventListener(type, listener, { signal });
  };
  on(own.button, "click", () => {
    start(sessionId);
  });
  on(own.resume, "click", () => {
    start(sessionId);
  });
  on(own.mute, "click", toggleMute);
  on(own.skip, "click", skip);
  on(own.end, "click", () => {
    finish();
  });
  on(own.dismiss, "click", () => {
    paused = undefined;
    keepFocus(paint);
  });
  on(own.consent, "click", (event) => {
    const picked = choice(event);
    if (!picked) return;
    own.consent.close();
    if (picked !== "confirm") return;
    recordConsent();
    connect(sessionId);
  });
  on(own.leave, "click", (event) => {
    const picked = choice(event);
    if (!picked) return;
    const path = destination;
    own.leave.close();
    if (picked !== "confirm" || path === undefined) return;
    finish();
    open(path);
  });
  on(own.leave, "close", () => {
    destination = undefined;
  });
  signal.addEventListener(
    "abort",
    () => {
      if (view !== own) return;
      view = undefined;
      // A re-render of the same session mounts its composer again within
      // this task. Anything else left the call without controls: end it.
      setTimeout(() => {
        if (call && view?.sessionId !== call.sessionId) finish();
      }, 0);
    },
    { once: true },
  );
  paint();
  return {
    dictating(active) {
      own.dictating = active;
      if (view === own) paint();
    },
  };
}
