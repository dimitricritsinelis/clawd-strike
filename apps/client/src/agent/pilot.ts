import type { PublicAgentObserveState } from "../runtime/bootstrap/runtimeState";
import type { AgentAction } from "../runtime/input/AgentAction";
import type { AgentTurnBudget } from "../../../shared/agentRanked";
import type { AgentScreen, ScreenCell } from "./sight";

/** All adjustments are in [0, 1]. The starter plays at the midpoint. */
export type PilotStyle = {
  aggression?: number;
  evasion?: number;
  loot?: number;
  precision?: number;
  turnRate?: number;
};

const directions = ["front", "front-right", "right", "back-right", "back", "back-left", "left", "front-left"];
const release = {
  moveX: 0, moveZ: 0, lookYawDelta: 0, lookPitchDelta: 0,
  crouch: false, jump: false, fire: false, reload: false,
};
const clamp = (n: number, max: number) => Math.min(max, Math.max(-max, n));
const dial = (n = .5) => Number.isFinite(n) ? Math.max(0, Math.min(1, n)) : .5;
const wrap = (degrees: number) => degrees - Math.round(degrees / 360) * 360;
const RAD = Math.PI / 180;

// Only the standalone starter uses this rough point-and-shoot behavior.
// The external policy sees neither the estimate nor the starter's trigger.
function demoAim(screen: AgentScreen, sights: readonly ScreenCell[]) {
  let pick: ScreenCell | undefined;
  const middle = (screen.width - 1) / 2;
  for (const item of sights) {
    if (!pick || Math.abs(item.x - middle) < Math.abs(pick.x - middle)) pick = item;
  }
  if (!pick) return;
  const scale = 2 * Math.tan(screen.verticalFovDeg * RAD / 2) / screen.height;
  return {
    yaw: Math.atan((pick.x - middle) * scale) / RAD,
    pitch: Math.atan(((screen.height - 1) / 2 - pick.y) * scale) / RAD,
  };
}

/** A serviceable first life using only player-visible controls. Track the
 * visible point and take a local exit. Leave prediction, head height, target
 * ordering, buff combinations and planning a route to the player’s policy. */
export function createPilot(style: PilotStyle = {}) {
  return createDriver(style, true);
}

/** Safe default for a live policy, including missed or invalid replies. */
export function createNavigator(style: PilotStyle = {}) {
  return createDriver(style, false);
}

function createDriver(style: PilotStyle, demo: boolean) {
  const aggression = dial(style.aggression);
  const evasion = dial(style.evasion);
  const loot = dial(style.loot);
  const precision = dial(style.precision);
  const turn = 9 + 8 * dial(style.turnRate);
  let episode: number | string | undefined;
  let run = createRun();

  function createRun() {
    let lastEvent = 0, heard = 0, soundAge = 0, step = 0;
    let heading: number | undefined, incoming = false;
    let lastRoom: string | null = null, room: string | null = null, exit = "", hunt = "";
    const centers = new Map<string, { x: number; z: number }>();
    let held = false;
    let searching = 0;
    let stride = 1, blocked = 0, backstep = 0, escape = 0, orbTicks = 0, skipOrb = 0;
    let lastBlock = -30, detour = 0;
    return (o: PublicAgentObserveState, budget?: AgentTurnBudget): AgentAction => {
      if (!o.runtimeReady || !o.gameplay.alive || !o.ammo) return { ...release };
      const { ammo, navigation } = o;
      for (const zone of navigation?.map ?? []) centers.set(zone.id, zone);
      const sight = o.perception;
      const { nearWall, movementBlocked } = sight;
      const bottomless = o.activeBuffs?.some(b => b.name === "Bottomless Mag");
      // The SDK may have changed the last turn. Read the real view rather
      // than accumulating what the pilot happened to request.
      if (heading != null && navigation && heard) heard = wrap(heard + heading - navigation.headingDeg);
      heading = navigation?.headingDeg;
      if (++soundAge > 11) heard = 0;
      if (demo) for (const event of o.feedback?.recentEvents ?? []) {
        if (event.id <= lastEvent) continue;
        lastEvent = event.id;
        if ((event.type === "damage-taken" || event.type === "footstep" || event.type === "gunshot") && event.direction) {
          if (event.type === "footstep" && Math.abs(heard) > 1 && soundAge < 6) continue;
          const sector = directions.indexOf(event.direction);
          if (sector >= 0) {
            heard = sector === 4 ? stride * 180 : wrap(sector * 45);
            incoming = event.type === "damage-taken";
            soundAge = 0;
          }
        }
      }

      // A controller gets a moving start and collision recovery. It owns
      // the route, responses to sound, target choice and every shot.
      const objective = demo ? o.assault?.hunt : undefined;
      const destination = objective?.next ?? objective;
      if (destination && destination.zone !== hunt) {
        hunt = destination.zone;
        exit = "";
      }
      if (navigation?.zone && navigation.zone !== room) {
        lastRoom = room;
        room = navigation.zone;
        exit = "";
      }
      if (++step % Math.round(18 - 9 * evasion) === 0) stride *= -1;
      if (movementBlocked) {
        if (++blocked >= 2 && backstep === 0) {
          detour = step - lastBlock <= 18 ? (detour + 1) % 4 : 0;
          lastBlock = step;
          backstep = detour ? 8 : 5;
          stride *= -1;
          exit = "";
        }
      } else blocked = 0;

      const target = demo && sight.screen ? demoAim(sight.screen, sight.visibleTargets) : undefined;
      if (skipOrb > 0) skipOrb--;
      const orb = demo && sight.screen && !target && !skipOrb && !ammo.reloading && (bottomless || ammo.mag)
        ? demoAim(sight.screen, sight.visibleOrbs) : undefined;
      const pickup = orb && Math.abs(orb.yaw) <= 10 + loot * 60 ? orb : undefined;
      const focus = target ?? pickup;
      let fire = false, moveZ = .42 + .48 * aggression, moveX = 0;
      let yaw = 0, tilt = 0;
      const ready = !ammo.reloading && (bottomless || ammo.mag > 0);

      const contact = demo && sight.visibleTargets.length > 0;
      if (focus) {
        searching = 0;
        heard = escape = 0;
        yaw = clamp(focus.yaw, turn);
        tilt = clamp(focus.pitch, 11);
        const aligned = Math.hypot(focus.yaw - yaw, focus.pitch - tilt) <= .2;
        fire = !!ready && aligned && !(held && o.activeBuffs?.some(b => b.name === "Aimbot"));
        moveX = stride * (.15 + .5 * evasion);
        moveZ = .38 * aggression;
        if (pickup || (aligned && !ammo.reloading && precision >= .5)) moveX = moveZ = 0;
        if (pickup && ++orbTicks >= 6) { skipOrb = 12; orbTicks = 0; }
        if (!pickup) orbTicks = 0;
      } else {
        searching++;
        orbTicks = 0;
        const exits = navigation?.exits ?? [];
        let gate = exits.find(e => e.to === exit);
        if (!gate && exits.length) {
          // Locally favor a fresh opening. No shortest path or hidden waypoints.
          const cost = (e: typeof exits[number]) => {
            const toward = destination && (objective?.next || !objective?.inside)
              ? Math.abs(wrap(destination.bearingDeg - e.bearingDeg)) : 0;
            return (e.to === lastRoom ? 240 : 0) + Math.abs(e.bearingDeg) * .45 + toward + e.distance;
          };
          gate = exits.reduce((a, b) => cost(a) <= cost(b) ? a : b);
          exit = gate.to;
        }
        if (nearWall?.front && !escape) {
          escape = (Number(nearWall.left) - Number(nearWall.right) || stride) * 70;
        }
        if (Math.abs(escape) > 1) {
          yaw = clamp(escape, turn);
          moveZ = nearWall?.front ? -.15 : .5;
          moveX = Math.sign(escape) * .6;
          escape -= yaw;
        } else if (Math.abs(heard) >= 1) {
          yaw = clamp(heard, turn * (!incoming && soundAge < 4 ? 1.8 : 1.1));
        } else if (gate) {
          yaw = clamp(gate.bearingDeg, turn);
        } else if (demo) {
          yaw = Math.sin(step * Math.PI / 15) * 4;
        }
        if (gate && !escape && !nearWall?.front) {
          const relative = (gate.bearingDeg - yaw) * RAD;
          const listen = Math.abs(heard) > 1;
          const checking = searching < 24 && objective?.inside && objective.kills < objective.goal;
          const pace = moveZ * (checking || listen ? .45 : 1);
          moveX = Math.sin(relative) * pace;
          moveZ = Math.cos(relative) * pace;
        }
        if (demo) tilt = clamp(-(navigation?.pitchDeg ?? 0), 7);
      }
      if (budget && yaw) {
        const available = yaw < 0 ? -budget.minYawDelta : budget.maxYawDelta;
        if (!focus && available < 42) yaw = 0;
        if (Math.abs(yaw) > available) {
          yaw = available < 5 ? 0 : clamp(yaw, available);
          fire = false;
        }
      }
      if (backstep) {
        // Backing up can keep pushing into the very same corner while
        // looking at a fight. Re-enter the room even when facing its exit.
        const center = navigation?.zone && centers.get(navigation.zone);
        if (center && Math.hypot(center.x - navigation.x, center.z - navigation.z) > 1) {
          const angle = Math.atan2(center.x - navigation.x, navigation.z - center.z)
            - (navigation.headingDeg + yaw) * RAD + detour * Math.PI / 2;
          moveX = Math.sin(angle);
          moveZ = Math.cos(angle);
        } else {
          moveZ = -.75;
          moveX = stride * .5;
        }
        backstep--;
      }
      if (!navigation) heard = Math.abs(heard) < 1 ? 0 : wrap(heard - yaw);
      else if (Math.abs(heard - yaw) < 1) heard = 0;
      held = fire;
      return {
        moveX, moveZ, lookYawDelta: yaw, lookPitchDelta: tilt, fire,
        reload: !ammo.reloading && ammo.reserve > 0 && !bottomless && (ammo.mag === 0 || (demo && !contact && !pickup && ammo.mag <= 5)),
        crouch: false, jump: false,
      };
    };
  }

  return {
    decide(obs: PublicAgentObserveState, turns?: AgentTurnBudget): AgentAction {
      if (episode !== obs.feedback?.episodeId) {
        episode = obs.feedback?.episodeId;
        run = createRun();
      }
      return run(obs, turns);
    },
  };
}
