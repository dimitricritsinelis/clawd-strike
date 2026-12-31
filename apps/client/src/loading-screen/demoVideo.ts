declare const __DEMO_R2__: boolean;

// Prefer AV1 at each resolution. Keep H.264 at 1080p available even before
// the browser finishes checking its decoders or if the API is unavailable.
const variants = [
  { src: "/agent-demo.1440.av1.mp4", height: 1440, codec: "av01.0.12M.08", bitrate: 8_900_000 },
  { src: "/agent-demo.1440.mp4", height: 1440, codec: "avc1.640033", bitrate: 10_600_000 },
  { src: "/agent-demo.av1.mp4", height: 1080, codec: "av01.0.09M.08", bitrate: 5_150_000 },
] as const;
const fallback = "/agent-demo.mp4";

type NetworkHints = { connection?: { saveData?: boolean; effectiveType?: string } };

function fitsFullHD(width: number, height: number, density: number) {
  // The movie is contained inside the player, including its letterboxing.
  return Math.min(width * 9 / 16, height) * density <= 1080;
}

export function createDemoVideo() {
  const smooth = new Set<string>();
  let checked = false;
  let failedHighRes = false;

  function prepare() {
    if (checked || !navigator.mediaCapabilities?.decodingInfo) return;
    checked = true;
    // Probe only decoder capabilities, without starting any media requests.
    for (const { src, height, codec, bitrate } of variants) {
      if (height === 1440 && !import.meta.env.DEV && !__DEMO_R2__) continue;
      void navigator.mediaCapabilities.decodingInfo({
        type: "file",
        video: { contentType: `video/mp4; codecs="${codec}"`, width: height * 16 / 9, height, bitrate, framerate: 60 },
      }).then(result => {
        if (result.supported && result.smooth) smooth.add(src);
      }).catch(() => { /* Leave this variant out of contention. */ });
    }
  }

  // Read size on each open. Switching streams during playback would restart
  // downloads when someone resizes the window or changes displays.
  function choose(video: HTMLVideoElement) {
    const { connection } = navigator as NetworkHints;
    // A fresh desktop browser can report a very low downlink estimate even
    // on loopback. Honor explicit saving and slow network classes instead.
    const limit = failedHighRes || fitsFullHD(video.clientWidth, video.clientHeight, window.devicePixelRatio)
      || connection?.saveData || ["slow-2g", "2g", "3g"].includes(connection?.effectiveType ?? "");
    return variants.find(v => (!limit || v.height === 1080) && smooth.has(v.src))?.src ?? fallback;
  }

  function retry(video: HTMLVideoElement) {
    const src = video.getAttribute("src");
    if (!src || src === fallback || video.currentTime > 0) return null;
    // Both large files share storage. A missing one falls straight back to bundled HD.
    if (variants.some(v => v.src === src && v.height === 1440)) failedHighRes = true;
    smooth.delete(src);
    return fallback;
  }

  return { prepare, choose, retry };
}
