export type CaptureMode = "tab-mic" | "mic";

export interface CallAudioSession {
  stop: () => void;
}

export interface SpeechSession {
  stop: () => void;
}

export const CHUNK_MS = 4000;
export const TARGET_SAMPLE_RATE = 16000;
export const SILENCE_RMS = 0.002;
export const SILENCE_PEAK = 0.006;
export const BAR_COUNT = 7;
export const SPEECH_RESTART_MS = 250;
export const SPEECH_DEDUPE_MS = 3000;
export const TAB_AUDIO_ERROR =
  "In the share popup, pick the Chrome Tab for Follow Up Boss and turn on 'Also share tab audio'.";

/** Chrome-only flags that open the picker on Chrome Tab with tab audio included. */
export const DISPLAY_MEDIA_OPTIONS = {
  video: true,
  audio: true,
  preferCurrentTab: false,
  selfBrowserSurface: "exclude",
  systemAudio: "include",
  surfaceSwitching: "include",
} as DisplayMediaStreamOptions;

function stopTracks(stream: MediaStream | null) {
  stream?.getTracks().forEach((track) => track.stop());
}

function rmsFromAnalyser(analyser: AnalyserNode, buffer: Uint8Array<ArrayBuffer>): number {
  analyser.getByteTimeDomainData(buffer);
  let sum = 0;
  for (let i = 0; i < buffer.length; i += 1) {
    const centered = (buffer[i] - 128) / 128;
    sum += centered * centered;
  }
  return Math.sqrt(sum / buffer.length);
}

function barsFromAnalyser(analyser: AnalyserNode, freq: Uint8Array<ArrayBuffer>): number[] {
  analyser.getByteFrequencyData(freq);
  const bars: number[] = [];
  const slice = Math.max(1, Math.floor(freq.length / BAR_COUNT));
  for (let i = 0; i < BAR_COUNT; i += 1) {
    let total = 0;
    for (let j = 0; j < slice; j += 1) total += freq[i * slice + j] ?? 0;
    bars.push(Math.min(1, total / slice / 180));
  }
  return bars;
}

export function peakAndRms(samples: Float32Array): { peak: number; rms: number } {
  let peak = 0;
  let sum = 0;
  for (let i = 0; i < samples.length; i += 1) {
    const value = samples[i] ?? 0;
    const abs = Math.abs(value);
    if (abs > peak) peak = abs;
    sum += value * value;
  }
  return { peak, rms: samples.length ? Math.sqrt(sum / samples.length) : 0 };
}

export function chunkIsSilent(
  samples: Float32Array,
  rmsThreshold = SILENCE_RMS,
  peakThreshold = SILENCE_PEAK,
): boolean {
  const { peak, rms } = peakAndRms(samples);
  return rms < rmsThreshold && peak < peakThreshold;
}

export function downsampleToRate(input: Float32Array, fromRate: number, toRate: number): Float32Array {
  if (!input.length) return new Float32Array(0);
  if (fromRate === toRate || fromRate <= 0 || toRate <= 0) return input;
  const ratio = fromRate / toRate;
  const length = Math.max(1, Math.floor(input.length / ratio));
  const output = new Float32Array(length);
  for (let i = 0; i < length; i += 1) {
    const start = Math.floor(i * ratio);
    const end = Math.min(input.length, Math.floor((i + 1) * ratio));
    let sum = 0;
    const count = Math.max(1, end - start);
    for (let j = start; j < start + count && j < input.length; j += 1) sum += input[j] ?? 0;
    output[i] = sum / count;
  }
  return output;
}

function writeAscii(view: DataView, offset: number, text: string) {
  for (let i = 0; i < text.length; i += 1) view.setUint8(offset + i, text.charCodeAt(i));
}

/** Encode mono float samples as a standalone RIFF/WAVE PCM file. */
export function encodePcm16Wav(samples: Float32Array, sampleRate = TARGET_SAMPLE_RATE): Blob {
  const dataSize = samples.length * 2;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);
  writeAscii(view, 0, "RIFF");
  view.setUint32(4, 36 + dataSize, true);
  writeAscii(view, 8, "WAVE");
  writeAscii(view, 12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeAscii(view, 36, "data");
  view.setUint32(40, dataSize, true);
  let offset = 44;
  for (let i = 0; i < samples.length; i += 1) {
    const sample = Math.max(-1, Math.min(1, samples[i] ?? 0));
    view.setInt16(offset, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true);
    offset += 2;
  }
  return new Blob([buffer], { type: "audio/wav" });
}

export function wavHasStandaloneHeader(bytes: Uint8Array): boolean {
  if (bytes.length < 44) return false;
  const ascii = (start: number, length: number) => String.fromCharCode(...bytes.subarray(start, start + length));
  return ascii(0, 4) === "RIFF" && ascii(8, 4) === "WAVE" && ascii(12, 4) === "fmt " && ascii(36, 4) === "data";
}

export function encodeSpeechChunk(samples: Float32Array, inputRate: number): Blob | null {
  const downsampled = downsampleToRate(samples, inputRate, TARGET_SAMPLE_RATE);
  if (!downsampled.length || chunkIsSilent(downsampled)) return null;
  return encodePcm16Wav(downsampled, TARGET_SAMPLE_RATE);
}

function mixToMono(buffer: AudioBuffer): Float32Array {
  const length = buffer.length;
  const mixed = new Float32Array(length);
  const channels = Math.max(1, buffer.numberOfChannels);
  for (let channel = 0; channel < channels; channel += 1) {
    const data = buffer.getChannelData(channel);
    for (let i = 0; i < length; i += 1) mixed[i] += (data[i] ?? 0) / channels;
  }
  return mixed;
}

async function openCapture(mode: CaptureMode): Promise<{
  mixer: GainNode;
  sourceNodes: MediaStreamAudioSourceNode[];
  sources: MediaStream[];
  context: AudioContext;
}> {
  const context = new AudioContext();
  const mixer = context.createGain();
  mixer.gain.value = 1;
  const sourceNodes: MediaStreamAudioSourceNode[] = [];
  const connectStream = (stream: MediaStream) => {
    const node = context.createMediaStreamSource(stream);
    node.connect(mixer);
    sourceNodes.push(node);
  };

  if (mode === "mic") {
    try {
      const mic = await navigator.mediaDevices.getUserMedia({ audio: true });
      connectStream(mic);
      return { mixer, sourceNodes, sources: [mic], context };
    } catch (error) {
      await context.close();
      throw error;
    }
  }

  if (!navigator.mediaDevices?.getDisplayMedia) {
    await context.close();
    throw new Error("This browser cannot capture Follow Up Boss tab audio.");
  }
  let display: MediaStream;
  try {
    display = await navigator.mediaDevices.getDisplayMedia(DISPLAY_MEDIA_OPTIONS);
  } catch (error) {
    await context.close();
    throw error;
  }
  if (display.getAudioTracks().length === 0) {
    stopTracks(display);
    await context.close();
    throw new Error(TAB_AUDIO_ERROR);
  }

  const sources = [display];
  try {
    sources.push(await navigator.mediaDevices.getUserMedia({ audio: true }));
  } catch {
    // Tab audio alone still hears the client; mic is added when permission is granted.
  }

  for (const stream of sources) connectStream(stream);
  return { mixer, sourceNodes, sources, context };
}

function startWavCapture(
  context: AudioContext,
  mixer: GainNode,
  onChunk: (blob: Blob) => void,
): { stop: () => void } {
  const processor = context.createScriptProcessor(4096, 1, 1);
  const mute = context.createGain();
  mute.gain.value = 0;
  const pending: Float32Array[] = [];
  let pendingLength = 0;
  const samplesNeeded = Math.max(1, Math.round(context.sampleRate * (CHUNK_MS / 1000)));

  const flush = (force: boolean) => {
    if (!pendingLength) return;
    if (!force && pendingLength < samplesNeeded) return;
    const take = force ? pendingLength : samplesNeeded;
    const merged = new Float32Array(take);
    let offset = 0;
    while (offset < take && pending.length) {
      const next = pending[0];
      const room = take - offset;
      if (next.length <= room) {
        merged.set(next, offset);
        offset += next.length;
        pending.shift();
      } else {
        merged.set(next.subarray(0, room), offset);
        pending[0] = next.subarray(room);
        offset += room;
      }
    }
    pendingLength -= take;
    const blob = encodeSpeechChunk(merged, context.sampleRate);
    if (blob) onChunk(blob);
  };

  processor.onaudioprocess = (event) => {
    const mono = mixToMono(event.inputBuffer);
    pending.push(mono);
    pendingLength += mono.length;
    flush(false);
  };

  mixer.connect(processor);
  processor.connect(mute);
  mute.connect(context.destination);

  return {
    stop() {
      processor.onaudioprocess = null;
      try {
        processor.disconnect();
        mute.disconnect();
      } catch {
        // Nodes may already be disconnected when the context closes.
      }
    },
  };
}

export async function startCallAudio(options: {
  mode: CaptureMode;
  onLevel: (bars: number[]) => void;
  onChunk: (blob: Blob) => void;
}): Promise<CallAudioSession> {
  const capture = await openCapture(options.mode);
  if (capture.context.state === "suspended") await capture.context.resume();
  const analyser = capture.context.createAnalyser();
  analyser.fftSize = 512;
  capture.mixer.connect(analyser);
  const timeDomain = new Uint8Array(new ArrayBuffer(analyser.fftSize));
  const frequencies = new Uint8Array(new ArrayBuffer(analyser.frequencyBinCount));

  let raf = 0;
  const tick = () => {
    rmsFromAnalyser(analyser, timeDomain);
    options.onLevel(barsFromAnalyser(analyser, frequencies));
    raf = window.requestAnimationFrame(tick);
  };
  raf = window.requestAnimationFrame(tick);

  const wav = startWavCapture(capture.context, capture.mixer, options.onChunk);

  return {
    stop() {
      window.cancelAnimationFrame(raf);
      wav.stop();
      capture.sourceNodes.forEach((node) => {
        try {
          node.disconnect();
        } catch {
          // Nodes may already be disconnected when the context closes.
        }
      });
      try {
        capture.mixer.disconnect();
        analyser.disconnect();
      } catch {
        // Nodes may already be disconnected when the context closes.
      }
      capture.sources.forEach((stream) => stopTracks(stream));
      void capture.context.close();
      options.onLevel(Array.from({ length: BAR_COUNT }, () => 0));
    },
  };
}

function isInvalidStateError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const name = "name" in error ? String(error.name) : "";
  const message = "message" in error ? String(error.message) : "";
  return name === "InvalidStateError" || /invalid state/i.test(message);
}

export function startResilientSpeech(options: {
  isActive: () => boolean;
  onPhrase: (text: string) => void;
  onBlocked: (error: unknown) => void;
  onFatal: () => void;
}): SpeechSession | null {
  const Ctor = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!Ctor) return null;

  let lastSent = "";
  let lastSentAt = 0;
  let interimTimer: number | null = null;
  let pendingInterim = "";
  let current: SpeechRecognition | null = null;
  let restartTimer: number | null = null;
  let stopped = false;
  let backoffMs = SPEECH_RESTART_MS;
  let generation = 0;

  const emit = (text: string) => {
    const clean = text.replace(/\s+/g, " ").trim();
    if (!clean) return;
    const now = Date.now();
    if (clean === lastSent && now - lastSentAt < SPEECH_DEDUPE_MS) return;
    lastSent = clean;
    lastSentAt = now;
    options.onPhrase(clean);
  };

  const clearRestart = () => {
    if (restartTimer) window.clearTimeout(restartTimer);
    restartTimer = null;
  };

  const scheduleRestart = (delay = backoffMs) => {
    if (stopped || !options.isActive()) return;
    clearRestart();
    restartTimer = window.setTimeout(() => {
      restartTimer = null;
      if (stopped || !options.isActive()) return;
      spawn();
    }, delay);
  };

  const spawn = () => {
    if (stopped || !options.isActive()) return;
    const mine = ++generation;
    const recognition = new Ctor();
    recognition.continuous = true;
    recognition.interimResults = true;
    recognition.lang = "en-US";
    current = recognition;

    recognition.onresult = (event) => {
      if (mine !== generation) return;
      backoffMs = SPEECH_RESTART_MS;
      for (let i = event.resultIndex; i < event.results.length; i += 1) {
        const result = event.results[i];
        const text = result[0]?.transcript ?? "";
        if (result.isFinal) {
          if (interimTimer) window.clearTimeout(interimTimer);
          interimTimer = null;
          pendingInterim = "";
          emit(text);
        } else {
          pendingInterim = text;
          if (interimTimer) window.clearTimeout(interimTimer);
          interimTimer = window.setTimeout(() => {
            if (pendingInterim.trim().split(" ").length >= 3) emit(pendingInterim);
          }, 700);
        }
      }
    };

    recognition.onerror = (event) => {
      if (mine !== generation) return;
      const code = event.error;
      if (code === "not-allowed" || code === "service-not-allowed") {
        options.onBlocked(event);
        return;
      }
      if (code === "InvalidStateError" || code === "invalid-state") {
        scheduleRestart();
      }
    };

    recognition.onend = () => {
      if (mine !== generation) return;
      current = null;
      if (stopped || !options.isActive()) return;
      scheduleRestart();
    };

    try {
      recognition.start();
    } catch (error) {
      current = null;
      if (isInvalidStateError(error) || options.isActive()) {
        backoffMs = Math.min(2000, Math.max(SPEECH_RESTART_MS, backoffMs * 2));
        scheduleRestart(backoffMs);
        return;
      }
      options.onFatal();
    }
  };

  spawn();

  return {
    stop() {
      stopped = true;
      generation += 1;
      clearRestart();
      if (interimTimer) window.clearTimeout(interimTimer);
      interimTimer = null;
      const active = current;
      current = null;
      try {
        active?.stop();
      } catch {
        // Stopping an already-ended instance is safe to ignore.
      }
    },
  };
}
