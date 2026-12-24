import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DISPLAY_MEDIA_OPTIONS,
  SPEECH_DEDUPE_MS,
  SPEECH_RESTART_MS,
  TAB_AUDIO_ERROR,
  chunkIsSilent,
  downsampleToRate,
  encodePcm16Wav,
  encodeSpeechChunk,
  startResilientSpeech,
  wavHasStandaloneHeader,
} from "../src/callAudio";

class FakeRecognition {
  static instances: FakeRecognition[] = [];
  static failNextStart = false;
  continuous = false;
  interimResults = false;
  lang = "";
  startCalls = 0;
  onresult: ((event: { resultIndex: number; results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }> }) => void) | null =
    null;
  onerror: ((event: { error: string }) => void) | null = null;
  onend: (() => void) | null = null;

  constructor() {
    FakeRecognition.instances.push(this);
  }

  start() {
    this.startCalls += 1;
    if (FakeRecognition.failNextStart) {
      FakeRecognition.failNextStart = false;
      const error = new Error("Failed to execute 'start' on 'SpeechRecognition': recognition has already started.");
      error.name = "InvalidStateError";
      throw error;
    }
    if (this.startCalls > 1) {
      const error = new Error("recognition has already started");
      error.name = "InvalidStateError";
      throw error;
    }
  }

  stop() {
    this.onend?.();
  }

  finishPhrase(text: string) {
    this.onresult?.({
      resultIndex: 0,
      results: [{ isFinal: true, 0: { transcript: text } }],
    });
    this.onend?.();
  }
}

function installSpeechMock() {
  FakeRecognition.instances = [];
  FakeRecognition.failNextStart = false;
  const scope = globalThis as typeof globalThis & {
    window: typeof globalThis;
    SpeechRecognition: typeof FakeRecognition;
  };
  scope.window = globalThis;
  scope.SpeechRecognition = FakeRecognition;
}

describe("standalone WAV chunks", () => {
  it("encodes every chunk as its own RIFF/WAVE file at 16 kHz mono", async () => {
    const samples = new Float32Array(1600);
    for (let i = 0; i < samples.length; i += 1) samples[i] = Math.sin(i / 8) * 0.4;
    const first = encodePcm16Wav(samples, 16000);
    const second = encodePcm16Wav(samples, 16000);
    const firstBytes = new Uint8Array(await first.arrayBuffer());
    const secondBytes = new Uint8Array(await second.arrayBuffer());

    expect(first.type).toBe("audio/wav");
    expect(wavHasStandaloneHeader(firstBytes)).toBe(true);
    expect(wavHasStandaloneHeader(secondBytes)).toBe(true);
    const view = new DataView(firstBytes.buffer);
    expect(view.getUint16(22, true)).toBe(1);
    expect(view.getUint32(24, true)).toBe(16000);
    expect(view.getUint16(34, true)).toBe(16);
    expect(firstBytes.byteLength).toBe(44 + samples.length * 2);
  });

  it("downsamples to 16 kHz and skips silent chunks", async () => {
    const loud = new Float32Array(4800);
    for (let i = 0; i < loud.length; i += 1) loud[i] = 0.3;
    const downsampled = downsampleToRate(loud, 48000, 16000);
    expect(downsampled.length).toBe(1600);
    const blob = encodeSpeechChunk(loud, 48000);
    expect(blob).not.toBeNull();
    const bytes = new Uint8Array(await blob!.arrayBuffer());
    expect(wavHasStandaloneHeader(bytes)).toBe(true);
    expect(new DataView(bytes.buffer).getUint32(24, true)).toBe(16000);

    const silent = new Float32Array(1600);
    expect(chunkIsSilent(silent)).toBe(true);
    expect(encodeSpeechChunk(silent, 16000)).toBeNull();
  });
});

describe("Chrome tab capture defaults", () => {
  it("opens the Chrome Tab picker with tab audio included", () => {
    expect(DISPLAY_MEDIA_OPTIONS).toMatchObject({
      video: true,
      audio: true,
      preferCurrentTab: false,
      selfBrowserSurface: "exclude",
      systemAudio: "include",
      surfaceSwitching: "include",
    });
    expect(TAB_AUDIO_ERROR).toContain("Chrome Tab for Follow Up Boss");
    expect(TAB_AUDIO_ERROR).toContain("Also share tab audio");
  });
});

describe("resilient speech restart", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    installSpeechMock();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("spawns a brand-new SpeechRecognition instance after onend", () => {
    const phrases: string[] = [];
    const session = startResilientSpeech({
      isActive: () => true,
      onPhrase: (text) => phrases.push(text),
      onBlocked: () => undefined,
      onFatal: () => undefined,
    });
    expect(session).not.toBeNull();
    expect(FakeRecognition.instances).toHaveLength(1);
    FakeRecognition.instances[0]?.finishPhrase("I already have an agent");
    expect(phrases).toEqual(["I already have an agent"]);
    expect(FakeRecognition.instances[0]?.startCalls).toBe(1);

    vi.advanceTimersByTime(SPEECH_RESTART_MS);
    expect(FakeRecognition.instances).toHaveLength(2);
    expect(FakeRecognition.instances[1]?.startCalls).toBe(1);
    FakeRecognition.instances[1]?.finishPhrase("just looking around");
    expect(phrases).toEqual(["I already have an agent", "just looking around"]);
    session?.stop();
  });

  it("retries InvalidStateError with a fresh instance and does not treat it as fatal", () => {
    const fatal = vi.fn();
    FakeRecognition.failNextStart = true;
    const session = startResilientSpeech({
      isActive: () => true,
      onPhrase: () => undefined,
      onBlocked: () => undefined,
      onFatal: fatal,
    });
    expect(fatal).not.toHaveBeenCalled();
    vi.advanceTimersByTime(SPEECH_RESTART_MS * 2);
    expect(FakeRecognition.instances.length).toBeGreaterThan(1);
    expect(fatal).not.toHaveBeenCalled();
    session?.stop();
  });

  it("lets the same phrase coach again after the dedupe window", () => {
    const phrases: string[] = [];
    const session = startResilientSpeech({
      isActive: () => true,
      onPhrase: (text) => phrases.push(text),
      onBlocked: () => undefined,
      onFatal: () => undefined,
    });
    FakeRecognition.instances[0]?.finishPhrase("want to wait");
    vi.advanceTimersByTime(SPEECH_RESTART_MS);
    FakeRecognition.instances[1]?.onresult?.({
      resultIndex: 0,
      results: [{ isFinal: true, 0: { transcript: "want to wait" } }],
    });
    expect(phrases).toEqual(["want to wait"]);
    vi.advanceTimersByTime(SPEECH_DEDUPE_MS);
    FakeRecognition.instances[1]?.onresult?.({
      resultIndex: 0,
      results: [{ isFinal: true, 0: { transcript: "want to wait" } }],
    });
    expect(phrases).toEqual(["want to wait", "want to wait"]);
    session?.stop();
  });
});
