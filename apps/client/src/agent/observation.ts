import type { PublicAgentObserveState } from "../runtime/bootstrap/runtimeState";

function publicPosition({ zone, x, z, headingDeg, exits, map }: NonNullable<PublicAgentObserveState["navigation"]>) {
  return { zone, x, z, headingDeg, exits, ...(map ? { map } : {}) };
}

/** The rendered spectator, live driver and saved observations share one
 * external boundary. Never hand the bridge a richer object and rely on the
 * downloadable launcher to remove target metadata. */
export function controllerView(state: PublicAgentObserveState) {
  const { perception, navigation, ...rest } = state;
  const visible = state.runtimeReady && state.gameplay.alive;
  return {
    ...rest,
    ...(navigation ? { navigation: publicPosition(navigation) } : {}),
    perception: {
      view: visible && perception.screen ? perception.view ?? [] : [],
      movementBlocked: perception.movementBlocked,
      ...(perception.nearWall ? { nearWall: perception.nearWall } : {}),
    },
  };
}

export type ControllerView = ReturnType<typeof controllerView>;
