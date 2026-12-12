import type { LiveSession } from "@core/ports";
import {
  VoiceError,
  parseVoiceInput,
  pcmBytes,
  type VoiceEvent,
  type VoiceInput,
  type VoiceLink,
  type VoiceProvider,
  type VoiceProviderEvent,
} from "@core/voice";
import type { Shared } from "./deps.ts";

const CALL_MS = 20 * 60_000;
const DISCONNECTED =
  "Voice disconnected. Check the conversation before trying again.";
const LIMIT = "Voice limit reached. End the call and try again later.";

/** A short burst is fine (network jitter), sustained faster-than-live PCM isn't. */
function allowance(perSecond: number, burst: number) {
  let last = performance.now();
  let credit = burst;
  return (cost: number) => {
    const now = performance.now();
    credit = Math.min(burst, credit + ((now - last) * perSecond) / 1000);
    last = now;
    if (cost > credit) return false;
    credit -= cost;
    return true;
  };
}

/** One owner, including during startup. The subscription signal owns only
 * voice resources, never a Pi turn, queued prompt or the live session. */
export function voiceUseCases(shared: Shared) {
  const starts = allowance(0.1, 6);
  type Owner = {
    id: string;
    token: string;
    control?: (input: VoiceInput) => void;
  };
  let active: Owner | undefined;
  // Stream cancellation and the browser's keepalive End can arrive in either
  // order. Acknowledge one matching late End, never late audio or controls.
  let disconnected: Pick<Owner, "id" | "token"> | undefined;
  return {
    async subscribeVoice(
      id: string,
      signal: AbortSignal,
      emit: (event: VoiceEvent | null) => void,
    ): Promise<void> {
      const provider = shared.deps.voice;
      if (!provider)
        throw new VoiceError(
          "Voice is unavailable. Set WEB_PI_VOICE=1 and OPENAI_API_KEY on the backend.",
          503,
        );
      if (active)
        throw new VoiceError(
          "A voice call is already active. End it first.",
          409,
        );
      if (!starts(1))
        throw new VoiceError("Too many voice calls. Try again shortly.", 429);
      const owner: Owner = { id, token: crypto.randomUUID() };
      disconnected = undefined;
      active = owner;
      const release = () => {
        if (active !== owner) return;
        active = undefined;
        if (signal.aborted && owner.control)
          disconnected = { id, token: owner.token };
      };
      // Extensions can delay runtime startup indefinitely. Release our slot
      // without trying to cancel a shared runtime open or attaching late.
      const denied = Promise.withResolvers<never>();
      const cancel = () => {
        denied.reject(
          new VoiceError("Voice startup interrupted or timed out.", 503),
        );
      };
      const deadline = setTimeout(cancel, 30_000);
      signal.addEventListener("abort", cancel, { once: true });
      try {
        signal.throwIfAborted();
        await Promise.race([shared.requireFolder(id), denied.promise]);
        signal.throwIfAborted();
        const live = await Promise.race([
          shared.openRuntime(id),
          denied.promise,
        ]);
        signal.throwIfAborted();
        if (shared.deps.runtime.get(id) !== live)
          throw new VoiceError(DISCONNECTED, 409);
        owner.control = connect(
          shared,
          live,
          provider,
          owner.token,
          signal,
          emit,
          release,
        );
      } catch (error) {
        release();
        throw error;
      } finally {
        clearTimeout(deadline);
        signal.removeEventListener("abort", cancel);
      }
    },
    voiceInput(id: string, token: string, value: unknown): void {
      if (
        disconnected?.id === id &&
        disconnected.token === token &&
        parseVoiceInput(value).type === "end"
      ) {
        disconnected = undefined;
        return;
      }
      if (!active?.control || id !== active.id || token !== active.token)
        throw new VoiceError("This voice call is not active.", 403);
      active.control(parseVoiceInput(value));
    },
  };
}

function connect(
  { deps: { runtime }, requireFolder }: Shared,
  live: LiveSession,
  provider: VoiceProvider,
  token: string,
  signal: AbortSignal,
  emit: (event: VoiceEvent | null) => void,
  release: () => void,
) {
  const requests = allowance(24, 48);
  const capture = allowance(49_000, 96_000);
  const prompts: string[] = [];
  const replies: string[] = [];
  let sentBytes = 0;
  let submissions = 0;
  let presentations = 0;
  let speaking: string | undefined;
  let checking = false;
  let admitting = false;
  let ready = false;
  let hearing = false;
  let muted = false;
  let closed = false;
  let working = live.snapshot().status.running;
  let link: VoiceLink | undefined;
  const expiry = setTimeout(() => {
    finish("Voice ended at the 20-minute limit.");
  }, CALL_MS);
  const startup = setTimeout(() => {
    finish("Voice connection timed out.");
  }, 15_000);
  const ping = setInterval(() => {
    if (ready) send({ type: "ping" });
  }, 10_000);
  const unsubscribe = runtime.subscribeAll((event) => {
    if (event.sessionId !== live.id) return;
    if (event.type === "stopped" || event.stopping)
      finish("The session stopped.");
    else if (event.type === "started" || event.type === "finished") {
      working = event.type === "started";
      status();
    }
  });
  const stopReplies = live.subscribeReplies((text) => {
    if (!ready || closed) return;
    if (replies.length >= 4) {
      finish(LIMIT);
      return;
    }
    replies.push(text.slice(0, 6000));
    present();
  });
  const abort = () => {
    finish();
  };
  signal.addEventListener("abort", abort, { once: true });

  function finish(message?: string): void {
    if (closed) return;
    closed = true;
    clearTimeout(expiry);
    clearTimeout(startup);
    clearInterval(ping);
    signal.removeEventListener("abort", abort);
    unsubscribe();
    stopReplies();
    prompts.length = replies.length = 0;
    link?.close();
    release();
    if (message) emit({ type: "error", message });
    emit(null);
  }

  function send(event: VoiceEvent): void {
    if (closed) return;
    if (runtime.get(live.id) !== live) {
      finish("The session stopped.");
      return;
    }
    emit(event);
  }

  function status(): void {
    if (ready && !hearing && !speaking && !replies.length)
      send({ type: working || admitting ? "working" : "listening" });
  }

  // Check the persisted classification and folder again after waiting. Never
  // reopen a stopped session or retry an uncertain submission.
  async function checkOwner(): Promise<boolean> {
    await requireFolder(live.id);
    if (runtime.get(live.id) !== live) finish("The session stopped.");
    return !closed;
  }

  async function submit(): Promise<void> {
    if (admitting) return;
    admitting = true;
    status();
    try {
      while (prompts.length && (await checkOwner())) {
        const text = prompts.shift();
        if (text === undefined) break;
        if (live.snapshot().status.queue.length >= 8) {
          finish(LIMIT);
          return;
        }
        await live.prompt(text, { literal: true });
      }
    } catch {
      finish(
        "Could not confirm voice input. Check the conversation before resending.",
      );
    } finally {
      admitting = false;
      status();
    }
  }

  // Keep the head in the queue across authorization. A speech onset during
  // that await clears it too; no late check can resurrect an interrupted clip.
  function present(): void {
    if (closed || checking || speaking || hearing || !replies.length) return;
    checking = true;
    void checkOwner()
      .then((allowed) => {
        checking = false;
        if (!allowed || hearing || closed) return;
        const text = replies.shift();
        if (!text) return;
        if (++presentations > 120) {
          finish(LIMIT);
          return;
        }
        speaking = crypto.randomUUID();
        send({ type: "speaking", id: speaking });
        if (!closed) link?.speak(speaking, text);
      })
      .catch(() => {
        finish(DISCONNECTED);
      });
  }

  function interrupt(): void {
    const id = speaking;
    speaking = undefined;
    if (id) link?.cancel(id);
  }

  function receive(event: VoiceProviderEvent): void {
    if (closed) return;
    if (event.type === "error") {
      finish(
        "Voice provider unavailable. Check backend configuration and try again.",
      );
      return;
    }
    if (event.type === "ready") {
      if (ready) return;
      clearTimeout(startup);
      ready = true;
      send({ type: "ready", token });
      status();
      return;
    }
    if (!ready) return;
    switch (event.type) {
      case "hearing":
        if (muted) return;
        hearing = true;
        replies.length = 0;
        interrupt();
        send({ type: "hearing" });
        break;
      case "transcribing":
        if (hearing) send({ type: "transcribing" });
        break;
      case "transcript": {
        if (muted || !hearing) return;
        hearing = false;
        const text = event.text.trim();
        if (text) {
          if (
            text.length > 8000 ||
            prompts.length >= 4 ||
            ++submissions > 120
          ) {
            finish(LIMIT);
            return;
          }
          prompts.push(text);
          void submit();
        } else status();
        present();
        break;
      }
      case "caption":
      case "audio":
        if (event.id === speaking) send(event);
        break;
      case "done":
        if (event.id !== speaking) return;
        speaking = undefined;
        send(event);
        present();
        status();
        break;
    }
  }

  try {
    link = provider(receive);
    if (closed) link.close();
  } catch {
    finish(DISCONNECTED);
  }
  return (input: VoiceInput) => {
    if (input.type === "end") {
      finish();
      return;
    }
    if (runtime.get(live.id) !== live) finish("The session stopped.");
    if (!ready || closed) throw new VoiceError("Voice is not ready.", 409);
    if (!requests(1)) throw new VoiceError("Too many voice requests.", 429);
    switch (input.type) {
      case "audio": {
        const bytes = pcmBytes(input.audio, 24_000);
        if (!bytes) throw new VoiceError("Invalid PCM audio batch.", 400);
        if (muted) return;
        if (!capture(bytes) || (sentBytes += bytes) > 48 * CALL_MS) {
          finish(LIMIT);
          throw new VoiceError(LIMIT, 429);
        }
        link?.audio(input.audio);
        break;
      }
      case "mute":
        if (muted === input.muted) return;
        muted = input.muted;
        if (muted) {
          link?.clear();
          hearing = false;
          present();
          status();
        }
        break;
      case "skip":
        if (input.id === speaking) {
          interrupt();
          send({ type: "done", id: input.id });
          present();
          status();
        }
        break;
    }
  };
}
