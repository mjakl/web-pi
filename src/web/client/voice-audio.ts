// The browser audio a voice conversation needs: the microphone as 24 kHz mono
// PCM16 frames, and gapless playback of the PCM the server streams back. One
// AudioContext does both, so the browser's echo canceller hears what it plays.

/** The rate both directions use; the context itself keeps the hardware's. */
export const VOICE_SAMPLE_RATE = 24_000;

/** One microphone frame: 100 ms. */
export const VOICE_FRAME_SAMPLES = 2400;

const WORKLET_NAME = "web-pi-voice-mic";

/**
 * The capture processor, loaded from a Blob so it needs no asset of its own.
 * Safari picks the hardware rate, so it averages source samples down to
 * 24 kHz and carries the fractional position across render quanta. Its output
 * stays silent: the microphone is never monitored locally.
 */
export const VOICE_WORKLET_SOURCE = `
class VoiceMic extends AudioWorkletProcessor {
  constructor() {
    super();
    this.frame = new Int16Array(${String(VOICE_FRAME_SAMPLES)});
    this.index = 0;
    this.phase = 0;
    this.sum = 0;
    this.count = 0;
    this.port.onmessage = () => {
      this.index = 0;
      this.phase = 0;
      this.sum = 0;
      this.count = 0;
    };
  }
  process(inputs) {
    const samples = inputs[0] && inputs[0][0];
    if (!samples) return true;
    for (let i = 0; i < samples.length; i += 1) {
      this.sum += samples[i];
      this.count += 1;
      this.phase += ${String(VOICE_SAMPLE_RATE)};
      if (this.phase < sampleRate) continue;
      const value = Math.max(-1, Math.min(1, this.sum / this.count));
      while (this.phase >= sampleRate) {
        this.frame[this.index] = Math.round(value * 32767);
        this.index += 1;
        this.phase -= sampleRate;
        if (this.index === this.frame.length) {
          const full = this.frame.slice().buffer;
          this.port.postMessage(full, [full]);
          this.index = 0;
        }
      }
      this.sum = 0;
      this.count = 0;
    }
    return true;
  }
}
registerProcessor("${WORKLET_NAME}", VoiceMic);
`;

/** Why capture or playback stopped without the reader asking. */
export type VoiceAudioLoss = "interrupted" | "microphone";

export type VoiceAudio = {
  /**
   * Asks for the microphone and starts delivering frames. Rejects with the
   * browser's own error when permission or the device is unavailable.
   */
  openMic(onFrame: (frame: Int16Array) => void): Promise<void>;
  /** Muting stops capture here; playback is unaffected. */
  setMuted(muted: boolean): void;
  /** Queues PCM16 for one speech, after whatever is already scheduled. */
  play(id: string, pcm: Int16Array): void;
  /** No more audio follows for this speech: `drained` runs once it has played. */
  finish(id: string, drained: () => void): void;
  /** Silences one speech now, or everything. Later speech still plays. */
  stop(id?: string): void;
  /** Releases the microphone, playback and the context. */
  close(): void;
};

type AudioSessionNavigator = Navigator & { audioSession?: { type: string } };

/** iOS routes capture and playback together only when told to. */
function setRoute(type: "auto" | "play-and-record"): void {
  try {
    const session = (navigator as AudioSessionNavigator).audioSession;
    if (session) session.type = type;
  } catch {
    // Older WebKit versions manage routing themselves.
  }
}

/** What this browser lacks for a voice conversation, or null. */
export function voiceUnsupported(): string | null {
  if (!globalThis.isSecureContext)
    return "Voice needs a secure connection (HTTPS or localhost).";
  if (
    !(navigator.mediaDevices as MediaDevices | undefined)?.getUserMedia ||
    typeof AudioContext === "undefined" ||
    typeof AudioWorkletNode === "undefined"
  )
    return "This browser does not support voice conversations. Try a current browser.";
  return null;
}

async function microphone(): Promise<MediaStream> {
  try {
    return await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
    });
  } catch (error) {
    if (!(error instanceof Error) || error.name !== "OverconstrainedError")
      throw error;
    return navigator.mediaDevices.getUserMedia({ audio: true });
  }
}

function release(stream: MediaStream): void {
  for (const track of stream.getTracks()) track.stop();
}

type Speech = { nodes: Set<AudioBufferSourceNode>; drained?: () => void };

/**
 * Call inside the gesture that starts the conversation: creating and resuming
 * the context there is what lets Safari play audio after the awaits to come.
 */
export function openVoiceAudio(
  lost: (loss: VoiceAudioLoss) => void,
): VoiceAudio {
  setRoute("play-and-record");
  const context = new AudioContext({ latencyHint: "interactive" });
  const unlocked = context.resume().catch(() => {});
  const speeches = new Map<string, Speech>();
  let stream: MediaStream | undefined;
  let mic: AudioWorkletNode | undefined;
  let source: MediaStreamAudioSourceNode | undefined;
  let closed = false;
  let muted = false;
  /** When the audio scheduled so far ends, on the context's clock. */
  let scheduled = 0;

  context.addEventListener("statechange", () => {
    // WebKit's state for a phone call or another app taking the audio session.
    if (!closed && (context.state as string) === "interrupted")
      lost("interrupted");
  });

  const applyMute = (): void => {
    for (const track of stream?.getAudioTracks() ?? []) track.enabled = !muted;
  };

  const settle = (id: string, speech: Speech): void => {
    if (speeches.get(id) !== speech || speech.nodes.size > 0 || !speech.drained)
      return;
    speeches.delete(id);
    speech.drained();
  };

  const stop = (id?: string): void => {
    for (const [key, speech] of speeches) {
      if (id !== undefined && key !== id) continue;
      speeches.delete(key);
      for (const node of speech.nodes) {
        try {
          node.stop();
        } catch {
          // Already ended.
        }
      }
    }
    if (speeches.size === 0) scheduled = 0;
  };

  return {
    async openMic(onFrame) {
      const media = await microphone();
      if (closed) {
        release(media);
        return;
      }
      stream = media;
      applyMute();
      media.getAudioTracks()[0]?.addEventListener("ended", () => {
        if (!closed) lost("microphone");
      });
      await unlocked;
      // Starting capture can suspend a context Safari had already unlocked.
      if (!closed && context.state !== "running") await context.resume();
      const url = URL.createObjectURL(
        new Blob([VOICE_WORKLET_SOURCE], { type: "text/javascript" }),
      );
      try {
        if (!closed) await context.audioWorklet.addModule(url);
      } finally {
        URL.revokeObjectURL(url);
      }
      if (closed) return;
      mic = new AudioWorkletNode(context, WORKLET_NAME);
      mic.port.onmessage = (event: MessageEvent<ArrayBuffer>) => {
        if (!closed && !muted) onFrame(new Int16Array(event.data));
      };
      source = context.createMediaStreamSource(media);
      // The silent output keeps the graph pulling the processor.
      source.connect(mic).connect(context.destination);
    },
    setMuted(value) {
      muted = value;
      applyMute();
      // Drop the partial frame, so unmuting never sends stale audio.
      if (muted) mic?.port.postMessage("reset");
    },
    play(id, pcm) {
      if (closed || pcm.length === 0) return;
      const buffer = context.createBuffer(1, pcm.length, VOICE_SAMPLE_RATE);
      const channel = buffer.getChannelData(0);
      for (let index = 0; index < pcm.length; index += 1)
        channel[index] = (pcm[index] ?? 0) / 32768;
      const node = context.createBufferSource();
      node.buffer = buffer;
      node.connect(context.destination);
      const speech = speeches.get(id) ?? { nodes: new Set() };
      speeches.set(id, speech);
      speech.nodes.add(node);
      node.addEventListener("ended", () => {
        speech.nodes.delete(node);
        settle(id, speech);
      });
      // A short lead absorbs network jitter between chunks.
      scheduled = Math.max(scheduled, context.currentTime + 0.035);
      node.start(scheduled);
      scheduled += pcm.length / VOICE_SAMPLE_RATE;
    },
    finish(id, drained) {
      const speech = speeches.get(id);
      if (!speech) {
        drained();
        return;
      }
      speech.drained = drained;
      settle(id, speech);
    },
    stop,
    close() {
      if (closed) return;
      closed = true;
      stop();
      if (stream) release(stream);
      if (mic) mic.port.onmessage = null;
      source?.disconnect();
      mic?.disconnect();
      void context.close().catch(() => {});
      setRoute("auto");
    },
  };
}
