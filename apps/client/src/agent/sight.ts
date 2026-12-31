import type { PerspectiveCamera } from "three";

// Resolution is independent of GPU quality and the spectator's pixel density.
// Odd dimensions give the crosshair one unambiguous center cell.
const ROWS = 63;
export type ScreenCell = { x: number; y: number };
export type ScreenTarget = ScreenCell & { id: string; callingBackup?: true };
export type AgentScreen = { width: number; height: number; verticalFovDeg: number };
export type ScreenPerception = {
  view?: string[];
  screen: AgentScreen;
  visibleTargets: ScreenTarget[];
  visibleOrbs: ScreenCell[];
  movementBlocked: boolean;
  nearWall?: { left: boolean; front: boolean; right: boolean };
};

export function agentScreen(camera: PerspectiveCamera): AgentScreen {
  const half = Math.max(1, Math.min(127, Math.ceil((ROWS * camera.aspect - 1) / 2)));
  return { width: 2 * half + 1, height: ROWS, verticalFovDeg: Math.round(camera.getEffectiveFOV()) };
}

/** Project a point already cleared by the visibility checks. No sub-cell
 * coordinates, hitbox information, distance or aim correction go on the wire. */
export function screenCell(view: AgentScreen, point: { x: number; y: number; z: number }, aspect: number): ScreenCell | null {
  if (!(Math.abs(point.x) <= 1 && Math.abs(point.y) <= 1 && Math.abs(point.z) <= 1)) return null;
  // Keep angular resolution constant. A taller title bar can crop a column
  // at the edge, but must never move all the other contacts by one cell.
  const x = (point.x * aspect * view.height + view.width) / 2;
  if (!(x >= 0 && x <= view.width)) return null;
  return {
    x: Math.min(view.width - 1, Math.floor(x)),
    y: Math.min(view.height - 1, Math.floor((1 - point.y) * view.height / 2)),
  };
}
