import { hashString32 } from "../utils/Rng";
import { squadClips } from "./squadClips";

export type SquadVoice = keyof typeof squadClips;
export type SquadCue = keyof typeof squadClips.A | keyof typeof squadClips.G | "eyesOn";

// Each of the ten stable IDs keeps its timbre even when callsigns rotate.
export function squadVoice(sourceId: string): SquadVoice {
  return hashString32(sourceId) % 2 === 0 ? "A" : "G";
}

export function squadTake(kind: SquadCue, sourceId: string, previous?: number) {
  const actor = squadClips[squadVoice(sourceId)];
  const clips: Partial<Record<SquadCue, readonly (readonly [number, number])[]>> = actor;
  // A confirming spotter answers with the second contact take.
  const variants = kind === "eyesOn" ? [actor.contact[1]] : clips[kind];
  if (!variants) return null;
  const variant = ((previous ?? -1) + 1) % variants.length;
  const [offset, duration] = variants[variant]!;
  return { variant, offset: offset / 1000, duration: duration / 1000 };
}
