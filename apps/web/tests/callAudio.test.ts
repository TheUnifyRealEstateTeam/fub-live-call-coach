import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  CHUNK_MS,
  DISPLAY_MEDIA_OPTIONS,
  SILENCE_PEAK,
  SILENCE_RMS,
  SPEECH_DEDUPE_MS,
  SPEECH_RESTART_MS,
  TAB_AUDIO_ERROR,
  chunkIsSilent,
  downsampleToRate,
  encodePcm16Wav,
  encodeSpeechChunk,
  startCallAudio,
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

  it("keeps quiet Follow Up Boss phone audio instead of dropping it as silence", () => {
    expect(SILENCE_RMS).toBe(0.002);
    expect(SILENCE_PEAK).toBe(0.006);
    const quietCaller = new Float32Array(1600);
    quietCaller.fill(0.004);
    expect(chunkIsSilent(quietCaller)).toBe(false);
    expect(encodeSpeechChunk(quietCaller, 16000)).not.toBeNull();

    const nearSilent = new Float32Array(1600);
    nearSilent.fill(0.001);
    expect(chunkIsSilent(nearSilent)).toBe(true);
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

class FakeTrack {
  stopped = false;
  constructor(readonly kind: "audio" | "video") {}
  stop() {
    this.stopped = true;
  }
}

class FakeStream {
  constructor(private readonly tracks: FakeTrack[]) {}
  getTracks() {
    return this.tracks;
  }
  getAudioTracks() {
    return this.tracks.filter((track) => track.kind === "audio");
  }
  getVideoTracks() {
    return this.tracks.filter((track) => track.kind === "video");
  }
}

class FakeNode {
  connections: FakeNode[] = [];
  disconnected = false;
  connect(node: FakeNode) {
    this.connections.push(node);
    return node;
  }
  disconnect() {
    this.disconnected = true;
    this.connections = [];
  }
}

class FakeGain extends FakeNode {
  gain = { value: 1 };
}

class FakeAnalyser extends FakeNode {
  fftSize = 512;
  frequencyBinCount = 256;
  getByteTimeDomainData(buffer: Uint8Array) {
    buffer.fill(128);
  }
  getByteFrequencyData(buffer: Uint8Array) {
    buffer.fill(0);
  }
}

class FakeProcessor extends FakeNode {
  onaudioprocess: ((event: unknown) => void) | null = null;
}

class FakeAudioContext {
  static instances: FakeAudioContext[] = [];
  state = "running";
  sampleRate = 48000;
  destination = new FakeNode();
  destinationCalls = 0;
  gains: FakeGain[] = [];
  sources: FakeNode[] = [];
  processors: FakeProcessor[] = [];
  analysers: FakeAnalyser[] = [];

  constructor() {
    FakeAudioContext.instances.push(this);
  }

  createGain() {
    const gain = new FakeGain();
    this.gains.push(gain);
    return gain;
  }

  createMediaStreamSource() {
    const source = new FakeNode();
    this.sources.push(source);
    return source;
  }

  createAnalyser() {
    const analyser = new FakeAnalyser();
    this.analysers.push(analyser);
    return analyser;
  }

  createScriptProcessor() {
    const processor = new FakeProcessor();
    this.processors.push(processor);
    return processor;
  }

  createMediaStreamDestination() {
    this.destinationCalls += 1;
    return { stream: new FakeStream([]) };
  }

  resume() {
    return Promise.resolve();
  }

  close() {
    this.state = "closed";
    return Promise.resolve();
  }
}

describe("direct GainNode mixer", () => {
  const originalAudioContext = globalThis.AudioContext;
  const originalMediaDevices = navigator.mediaDevices;
  const originalWindow = globalThis.window;
  const originalRaf = globalThis.requestAnimationFrame;
  const originalCancelRaf = globalThis.cancelAnimationFrame;
  let videoTrack: FakeTrack;
  let displayAudio: FakeTrack;
  let micAudio: FakeTrack;

  beforeEach(() => {
    FakeAudioContext.instances = [];
    videoTrack = new FakeTrack("video");
    displayAudio = new FakeTrack("audio");
    micAudio = new FakeTrack("audio");
    const display = new FakeStream([videoTrack, displayAudio]);
    const mic = new FakeStream([micAudio]);
    Object.defineProperty(globalThis, "AudioContext", { configurable: true, writable: true, value: FakeAudioContext });
    Object.defineProperty(globalThis, "window", { configurable: true, writable: true, value: globalThis });
    Object.defineProperty(globalThis, "requestAnimationFrame", {
      configurable: true,
      writable: true,
      value: (callback: FrameRequestCallback) => setTimeout(() => callback(0), 16) as unknown as number,
    });
    Object.defineProperty(globalThis, "cancelAnimationFrame", {
      configurable: true,
      writable: true,
      value: (id: number) => clearTimeout(id),
    });
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      writable: true,
      value: {
        getDisplayMedia: vi.fn(async () => display),
        getUserMedia: vi.fn(async () => mic),
      },
    });
  });

  afterEach(() => {
    Object.defineProperty(globalThis, "AudioContext", { configurable: true, writable: true, value: originalAudioContext });
    Object.defineProperty(globalThis, "window", { configurable: true, writable: true, value: originalWindow });
    Object.defineProperty(globalThis, "requestAnimationFrame", {
      configurable: true,
      writable: true,
      value: originalRaf,
    });
    Object.defineProperty(globalThis, "cancelAnimationFrame", {
      configurable: true,
      writable: true,
      value: originalCancelRaf,
    });
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      writable: true,
      value: originalMediaDevices,
    });
  });

  it("mixes tab and mic through a GainNode and never loops a MediaStreamDestination", async () => {
    const source = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "../src/callAudio.ts"), "utf8");
    expect(source).not.toContain("createMediaStreamDestination");
    expect(source).toContain("context.createGain()");

    const session = await startCallAudio({
      mode: "tab-mic",
      onLevel: () => undefined,
      onChunk: () => undefined,
    });
    const context = FakeAudioContext.instances[0];
    expect(context).toBeDefined();
    expect(context?.destinationCalls).toBe(0);
    expect(context?.sources).toHaveLength(2);
    const mixer = context?.gains.find((gain) => gain.gain.value === 1);
    expect(mixer).toBeDefined();
    expect(context?.sources.every((node) => node.connections.includes(mixer!))).toBe(true);
    expect(mixer?.connections).toEqual(expect.arrayContaining([context?.analysers[0], context?.processors[0]]));
    expect(context?.processors[0]?.connections[0]?.gain.value).toBe(0);
    expect(videoTrack.stopped).toBe(false);
    expect(displayAudio.stopped).toBe(false);

    session.stop();
    expect(videoTrack.stopped).toBe(true);
    expect(displayAudio.stopped).toBe(true);
    expect(micAudio.stopped).toBe(true);
    expect(mixer?.disconnected).toBe(true);
    expect(context?.sources.every((node) => node.disconnected)).toBe(true);
  });
});

describe("FUB panel transcribe errors", () => {
  it("shows a 502 transcription error and clears it after a later 200", () => {
    const source = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "../src/FubPanel.tsx"), "utf8");
    expect(source).toContain('setError("Could not transcribe that audio clip.")');
    expect(source).toContain('current === "Could not transcribe that audio clip." ? "" : current');
  });
});

describe("live call chunk cadence", () => {
  it("uploads speech chunks every 4 seconds while keeping the level meter independent", () => {
    expect(CHUNK_MS).toBe(4000);
    const audio = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "../src/callAudio.ts"), "utf8");
    expect(audio).toContain("export const CHUNK_MS = 4000");
    expect(audio).toContain("requestAnimationFrame(tick)");
    const panel = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "../src/FubPanel.tsx"), "utf8");
    expect(panel).toContain('"live-audio"');
    expect(panel).toContain("shouldReplaceCoachingCard");
    const sayCard = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "../src/SayCard.tsx"), "utf8");
    expect(sayCard).toContain("Pinned");
    expect(sayCard).toContain("Hold");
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
