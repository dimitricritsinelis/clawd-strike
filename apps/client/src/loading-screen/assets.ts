// Give media range requests an immutable build URL. Revalidating the public
// path made Chrome download the entire loop again on a warm visit.
import ambientOpus from "../../public/loading-screen/assets/loading-ambient.ogg?url";
import ambientMp3 from "../../public/loading-screen/assets/ClawdStriker_Audio_Loading_Trimmed.mp3?url";

export type LoadingScreenAudioSource = {
  src: string;
  type: string;
};

const AMBIENT_AUDIO_SOURCES: LoadingScreenAudioSource[] = [
  {
    src: ambientOpus,
    type: "audio/ogg; codecs=opus",
  },
  {
    src: ambientMp3,
    type: "audio/mpeg",
  },
];

export function getLoadingScreenAmbientAudioSources(): LoadingScreenAudioSource[] {
  return AMBIENT_AUDIO_SOURCES;
}

// Await the image selected for display. Canvas encoding support does not
// predict which image formats a browser can decode.
export async function prepareLobbyBackground(): Promise<void> {
  const image = document.querySelector<HTMLImageElement>("#lobby-background")!;
  try {
    await image.decode();
  } catch {
    // A missing backdrop must not disable the menu or interrupt preparation.
    console.warn("[loading-screen] background unavailable", image.currentSrc);
  }
}

export async function prepareNameplate(): Promise<HTMLImageElement | null> {
  const sources = window.matchMedia("(max-width: 820px)").matches
    ? ["/loading-screen/assets/loading-nameplate-callsign-mobile.webp", "/loading-screen/assets/loading-nameplate-callsign-mobile.png"]
    : ["/loading-screen/assets/loading-nameplate-callsign-desktop.webp", "/loading-screen/assets/loading-nameplate-callsign-desktop.png"];
  const image = new Image();
  image.alt = "";
  for (const src of sources) {
    image.src = src;
    try {
      await image.decode();
      return image;
    } catch {
      // Retry the original PNG if the optimized version could not decode.
    }
  }
  return null;
}
