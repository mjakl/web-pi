import type { VoiceProvider } from "@core/voice";

// Offline demo: detect a sound followed by quiet, substitute a known phrase,
// and play a brief tone with the actual fake agent's reply as its caption.
export const fakeVoice: VoiceProvider = (emit) => {
  let closed = false;
  let hearing = false;
  let quiet = 0;
  let speech: ReturnType<typeof setInterval> | undefined;
  const tone = Buffer.alloc(9600);
  for (let i = 0; i < 2400; ++i)
    tone.writeInt16LE(Math.round(3000 * Math.sin((i * Math.PI) / 30)), 2 * i);
  queueMicrotask(() => {
    if (!closed) emit({ type: "ready" });
  });
  return {
    audio(audio) {
      const samples = Buffer.from(audio, "base64");
      for (let i = 0; i < samples.length; i += 2) {
        if (Math.abs(samples.readInt16LE(i)) > 1500) {
          if (!hearing) emit({ type: "hearing" });
          hearing = true;
          quiet = 0;
        } else if (hearing && ++quiet >= 22200) {
          hearing = false;
          emit({ type: "transcribing" });
          emit({ type: "transcript", text: "Demo voice message" });
        }
      }
    },
    clear() {
      hearing = false;
    },
    speak(id, text) {
      emit({ type: "caption", id, delta: text.slice(0, 100) });
      // Pace the clip so skip and barge-in can be exercised by hand.
      let sent = 0;
      speech = setInterval(() => {
        emit({ type: "audio", id, audio: tone.toString("base64") });
        if (++sent === 8) {
          clearInterval(speech);
          emit({ type: "done", id });
        }
      }, 200);
    },
    cancel() {
      clearInterval(speech);
    },
    close() {
      closed = true;
      clearInterval(speech);
    },
  };
};
