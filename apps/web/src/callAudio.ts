export type CaptureMode = "tab-mic" | "mic";

export interface CallAudioSession {
  stop: () => void;
}

const CHUNK_MS = 2500;
const SILENCE_RMS = 0.012;
const BAR_COUNT = 7;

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

async function openCapture(mode: CaptureMode): Promise<{
  mixed: MediaStream;
  sources: MediaStream[];
  context: AudioContext;
}> {
  const context = new AudioContext();
  if (mode === "mic") {
    const mic = await navigator.mediaDevices.getUserMedia({ audio: true });
    return { mixed: mic, sources: [mic], context };
  }

  if (!navigator.mediaDevices?.getDisplayMedia) {
    await context.close();
    throw new Error("This browser cannot capture Follow Up Boss tab audio.");
  }
  const display = await navigator.mediaDevices.getDisplayMedia({ audio: true, video: true });
  display.getVideoTracks().forEach((track) => {
    track.stop();
    display.removeTrack(track);
  });
  if (display.getAudioTracks().length === 0) {
    stopTracks(display);
    await context.close();
    throw new Error("Share the Follow Up Boss tab and turn on tab audio.");
  }

  const sources = [display];
  try {
    sources.push(await navigator.mediaDevices.getUserMedia({ audio: true }));
  } catch {
    // Tab audio alone still hears the client; mic is added when permission is granted.
  }

  const destination = context.createMediaStreamDestination();
  for (const stream of sources) {
    context.createMediaStreamSource(stream).connect(destination);
  }
  return { mixed: destination.stream, sources, context };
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
  capture.context.createMediaStreamSource(capture.mixed).connect(analyser);
  const timeDomain = new Uint8Array(new ArrayBuffer(analyser.fftSize));
  const frequencies = new Uint8Array(new ArrayBuffer(analyser.frequencyBinCount));

  let heardSound = false;
  let raf = 0;
  const tick = () => {
    const rms = rmsFromAnalyser(analyser, timeDomain);
    if (rms >= SILENCE_RMS) heardSound = true;
    options.onLevel(barsFromAnalyser(analyser, frequencies));
    raf = window.requestAnimationFrame(tick);
  };
  raf = window.requestAnimationFrame(tick);

  const mimeType = MediaRecorder.isTypeSupported("audio/webm;codecs=opus")
    ? "audio/webm;codecs=opus"
    : MediaRecorder.isTypeSupported("audio/webm")
      ? "audio/webm"
      : "";
  const recorder = mimeType ? new MediaRecorder(capture.mixed, { mimeType }) : new MediaRecorder(capture.mixed);
  recorder.ondataavailable = (event) => {
    if (event.data.size === 0) return;
    if (!heardSound) return;
    heardSound = false;
    options.onChunk(event.data);
  };
  recorder.start(CHUNK_MS);

  return {
    stop() {
      window.cancelAnimationFrame(raf);
      if (recorder.state !== "inactive") recorder.stop();
      capture.sources.forEach((stream) => stopTracks(stream));
      stopTracks(capture.mixed);
      void capture.context.close();
      options.onLevel(Array.from({ length: BAR_COUNT }, () => 0));
    },
  };
}

export function startResilientSpeech(options: {
  isActive: () => boolean;
  onPhrase: (text: string) => void;
  onBlocked: (error: unknown) => void;
  onFatal: () => void;
}): SpeechRecognition | null {
  const Ctor = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!Ctor) return null;
  const recognition = new Ctor();
  recognition.continuous = true;
  recognition.interimResults = true;
  recognition.lang = "en-US";

  let lastSent = "";
  let interimTimer: number | null = null;
  let pendingInterim = "";

  const emit = (text: string) => {
    const clean = text.replace(/\s+/g, " ").trim();
    if (!clean || clean === lastSent) return;
    lastSent = clean;
    options.onPhrase(clean);
  };

  recognition.onresult = (event) => {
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
    const code = event.error;
    if (code === "not-allowed" || code === "service-not-allowed") {
      options.onBlocked(event);
      return;
    }
  };

  recognition.onend = () => {
    if (!options.isActive()) return;
    try {
      recognition.start();
    } catch {
      window.setTimeout(() => {
        if (!options.isActive()) return;
        try {
          recognition.start();
        } catch {
          options.onFatal();
        }
      }, 250);
    }
  };

  recognition.start();
  return recognition;
}
