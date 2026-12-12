import {
  VOICE_FRAME_SAMPLES,
  VOICE_WORKLET_SOURCE,
} from "@web/client/voice-audio";
import { decodePcm, encodePcm, parseVoiceEvent } from "@web/client/voice-call";
import { describe, expect, it } from "vitest";

type Processor = {
  port: { onmessage: ((event: { data: unknown }) => void) | null };
  process(inputs: Float32Array[][]): boolean;
};

/** Runs the worklet module the way an AudioWorkletGlobalScope would. */
function microphone(sampleRate: number): {
  processor: Processor;
  frames: Int16Array[];
} {
  const frames: Int16Array[] = [];
  let registered: (new () => Processor) | undefined;
  class AudioWorkletProcessor {
    port = {
      onmessage: null,
      postMessage: (buffer: ArrayBuffer) => frames.push(new Int16Array(buffer)),
    };
  }
  // oxlint-disable-next-line typescript/no-implied-eval, no-new-func -- the module is a string because the browser loads it from a Blob
  const load = new Function(
    "AudioWorkletProcessor",
    "registerProcessor",
    "sampleRate",
    VOICE_WORKLET_SOURCE,
  ) as (...scope: unknown[]) => void;
  load(
    AudioWorkletProcessor,
    (_name: string, processor: new () => Processor) => {
      registered = processor;
    },
    sampleRate,
  );
  if (!registered) throw new Error("The module registered no processor");
  return { processor: new registered(), frames };
}

function render(processor: Processor, samples: Float32Array): void {
  // A render quantum is 128 samples.
  for (let start = 0; start < samples.length; start += 128)
    processor.process([[samples.subarray(start, start + 128)]]);
}

describe("voice microphone worklet", () => {
  it.each([48_000, 44_100, 24_000, 16_000])(
    "turns one second at %i Hz into 100 ms frames of 24 kHz PCM16",
    (rate) => {
      const { processor, frames } = microphone(rate);
      render(processor, new Float32Array(rate).fill(0.5));
      expect(frames).toHaveLength(10);
      for (const frame of frames) {
        expect(frame).toHaveLength(VOICE_FRAME_SAMPLES);
        expect(new Set(frame)).toEqual(new Set([Math.round(0.5 * 32767)]));
      }
    },
  );

  it("clamps overdriven input and keeps going without a microphone signal", () => {
    const { processor, frames } = microphone(48_000);
    expect(processor.process([[]])).toBe(true);
    render(processor, new Float32Array(4800).fill(4));
    expect(Math.max(...(frames[0] ?? []))).toBe(32767);
  });

  it("drops its partial frame when asked, as muting does", () => {
    const { processor, frames } = microphone(48_000);
    render(processor, new Float32Array(2400).fill(0.5));
    processor.port.onmessage?.({ data: "reset" });
    render(processor, new Float32Array(4800).fill(-0.25));
    expect(frames).toHaveLength(1);
    expect(new Set(frames[0])).toEqual(new Set([Math.round(-0.25 * 32767)]));
  });
});

describe("voice wire format", () => {
  it("round-trips PCM16 through base64, whatever the batch size", () => {
    const samples = Int16Array.from({ length: 40_000 }, (_, index) =>
      index % 2 ? -index : index,
    );
    const encoded = encodePcm([samples.subarray(0, 7), samples.subarray(7)]);
    expect([...decodePcm(encoded)]).toEqual([...samples]);
    expect(decodePcm("not base64!")).toHaveLength(0);
  });

  it("accepts the server's events and ignores anything else", () => {
    expect(parseVoiceEvent('{"type":"ready","token":"t"}')).toEqual({
      type: "ready",
      token: "t",
    });
    expect(parseVoiceEvent('{"type":"speaking","id":"a"}')).toEqual({
      type: "speaking",
      id: "a",
    });
    for (const line of [
      "not json",
      "null",
      '{"type":"ready"}',
      '{"type":"audio","id":"a"}',
      '{"type":"caption","id":1,"delta":"x"}',
      '{"type":"later-addition"}',
    ])
      expect(parseVoiceEvent(line)).toBeNull();
  });
});
