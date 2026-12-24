let mixed: MediaStream | null = null;
let tabStream: MediaStream | null = null;
let micStream: MediaStream | null = null;
let muted = false;
let paused = false;

async function start(streamId: string) {
  tabStream = await navigator.mediaDevices.getUserMedia({
    audio: {
      // @ts-expect-error Chrome tab capture constraint
      mandatory: {
        chromeMediaSource: "tab",
        chromeMediaSourceId: streamId,
      },
    },
    video: false,
  });
  micStream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
  const context = new AudioContext();
  const dest = context.createMediaStreamDestination();
  context.createMediaStreamSource(tabStream).connect(dest);
  context.createMediaStreamSource(micStream).connect(dest);
  mixed = dest.stream;
}

function setMuted(next: boolean) {
  muted = next;
  micStream?.getAudioTracks().forEach((track) => {
    track.enabled = !muted;
  });
}

function setPaused(next: boolean) {
  paused = next;
  mixed?.getAudioTracks().forEach((track) => {
    track.enabled = !paused;
  });
}

function stop() {
  tabStream?.getTracks().forEach((track) => track.stop());
  micStream?.getTracks().forEach((track) => track.stop());
  mixed = null;
}

chrome.runtime.onMessage.addListener((message) => {
  if (message?.type === "offscreen.start") void start(message.streamId);
  if (message?.type === "offscreen.mute") setMuted(true);
  if (message?.type === "offscreen.pause") setPaused(true);
  if (message?.type === "offscreen.stop") stop();
});
