import type { PublicAgentObserveState } from "../runtime/bootstrap/runtimeState";
import type { AgentAction } from "../runtime/input/AgentAction";
import type { AgentTurnBudget } from "../../../shared/agentRanked";

/** All adjustments are in [0, 1]. The starter plays at the midpoint. */
export type PilotStyle = {
  aggression?: number;
  evasion?: number;
  loot?: number;
  precision?: number;
  turnRate?: number;
};

type Sight = { yawOffsetDeg: number; pitchOffsetDeg: number };
type Target = PublicAgentObserveState["perception"]["visibleTargets"][number];
// These are aiming estimates, not hidden damage-zone samples or distances.
const sizeEstimate = { small: 5, medium: 10, large: 18 };
function scale(target: Target) {
  return target.size ? sizeEstimate[target.size] : 0;
}
const RAD = Math.PI / 180;

const sectors = ["front", "front-right", "right", "back-right", "back", "back-left", "left", "front-left"];
const release = {
  moveX: 0, moveZ: 0, lookYawDelta: 0, lookPitchDelta: 0,
  crouch: false, jump: false, fire: false, reload: false,
};
const clamp = (n: number, max: number) => Math.min(max, Math.max(-max, n));
const dial = (n = .5) => Number.isFinite(n) ? Math.max(0, Math.min(1, n)) : .5;
const angle = (s: Sight) => Math.hypot(s.yawOffsetDeg, s.pitchOffsetDeg);
const wrap = (degrees: number) => degrees - Math.round(degrees / 360) * 360;

/**
 * A 12 Hz pilot using only public observations. Aim is relative to the player's
 * view. No map script, game objects, hidden contacts or wall-clock timers.
 */
export function createPilot(style: PilotStyle = {}) {
  const aggression = dial(style.aggression);
  const evasion = dial(style.evasion);
  const loot = dial(style.loot);
  const precision = dial(style.precision);
  const turn = 9 + 8 * dial(style.turnRate);
  let episode: number | string | undefined;
  let run = createRun();

  function createRun() {
    let previous: Target | undefined;
    let lastYaw = 0, dip = 0;
    let lastEvent = 0, lookToward = 0, bearingAge = 15;
    let soundAge = 15, heard = 0;
    let stride = 1, strafeTicks = 0, blockedTicks = 0, retreat = 0, wallTurn = 0;
    let walkingAngle = 0, search = 1;
    let scanTicks = 0, shotAge = 60, firing = false;
    let orbTicks = 0, orbRetry = 0;
    return (obs: PublicAgentObserveState, turns?: AgentTurnBudget): AgentAction => {
      const { health, ammo, activeBuffs } = obs;
      if (!obs.runtimeReady || !obs.gameplay.alive || !ammo) return { ...release };
      const { movementBlocked, visibleTargets, visibleOrbs, nearWall } = obs.perception;
      const active = (name: string) => activeBuffs?.some(b => b.name === name);
      const steady = active("Bottomless Mag");
      const protectedNow = active("God Mode");
      const rush = active("Adrenaline Rush");
      const accurateMove = rush || steady;
      const locked = active("Aimbot");
      const critical = !protectedNow && (health ?? 100) <= 35;
      shotAge++;
      bearingAge++;
      soundAge++;
      for (const event of obs.feedback?.recentEvents ?? []) {
        if (event.id <= lastEvent) continue;
        lastEvent = event.id;
        if ((event.type === "damage-taken" || event.type === "footstep" || event.type === "gunshot") && event.direction) {
          const sector = sectors.indexOf(event.direction);
          if (sector < 0) continue;
          const bearing = sector === 4 ? (lastYaw < 0 ? -180 : 180) : wrap(45 * sector);
          if (event.type === "damage-taken") {
            lookToward = bearing;
            bearingAge = 0;
          } else if (event.type === "gunshot" || soundAge >= 6 || Math.abs(heard) < 1) {
            // One coarse hint to investigate. A footstep can be behind
            // cover, and only a visible sighting permits a shot.
            heard = bearing;
            soundAge = 0;
          }
        }
      }
      if (bearingAge > 14) lookToward = 0;
      if (soundAge > 10) heard = 0;
      if (movementBlocked) blockedTicks++;
      else blockedTicks = 0;
      if (retreat > 0) retreat--;
      if (blockedTicks >= 2) {
        // Reverse the last movement, not the current view. A failed backstep
        // means a corner. Try a perpendicular direction instead of oscillating.
        walkingAngle += retreat ? 90 : 180;
        if (!retreat) {
          stride *= -1;
          wallTurn = stride * 62;
        }
        retreat = 5;
        strafeTicks = 8;
        blockedTicks = 0;
      }
      if (--strafeTicks <= 0) {
        stride *= -1;
        strafeTicks = Math.round(17 - evasion * 9);
      }

      // Hold the current duel. A nearby caller is worth a short detour,
      // but avoid chasing the far corner while another raider closes in.
      let target: Target | undefined;
      let priority = -Infinity;
      for (const contact of visibleTargets) {
        const value = (contact.id === previous?.id ? 14 : 0) + (contact.callingBackup ? 21 : 0)
          + scale(contact) * .7 - angle(contact);
        if (value > priority) {
          target = contact;
          priority = value;
        }
      }
      // Orbs have no type, identity or range hint. Collect the nearest to
      // the sight between fights, or take a quick shot during a safe trade.
      let pickup: Sight | undefined;
      if (orbRetry > 0) orbRetry--;
      if (!orbRetry && ammo.mag > 0 && !ammo.reloading) {
        const trade = loot * 14 - 5 + (critical ? 3 : 0);
        let limit = target ? (target.callingBackup ? 0 : trade) : Infinity;
        for (const orb of visibleOrbs ?? []) {
          const gap = angle(orb);
          if (gap < limit) { limit = gap; pickup = orb; }
        }
      }

      const focus = pickup ?? target;
      let yaw = 0, tilt = 0, forward = 0, side = 0;
      let fire = false, reload = false;
      if (focus) {
        scanTicks = 0;
        wallTurn = 0;
        heard = 0;
        const same = !!previous && target?.id === previous.id && !pickup;
        const size = target && !pickup ? scale(target) : 0;
        let lead = 0;
        if (same && previous) {
          // Subtract our own turn from apparent drift. Lead by a fraction of
          // a decision to cover the next shot's cooldown, not a full frame.
          const drift = wrap(focus.yawOffsetDeg + lastYaw - previous.yawOffsetDeg);
          lead = clamp(drift * (firing ? .32 : .1), Math.min(2, size * .12));
        }
        const desired = focus.yawOffsetDeg + lead;
        const aimStep = same ? turn : Math.max(2, turn - (lastYaw * desired < 0 ? Math.abs(lastYaw) * .85 : 0));
        yaw = clamp(desired, aimStep);
        // Aim above the visible torso by a fraction of its apparent size.
        // Stronger precision prioritizes the head over a safer chest hit.
        const desiredTilt = focus.pitchOffsetDeg + size * (.255 + .11 * precision);
        tilt = clamp(desiredTilt, Math.min(11, aimStep));
        const aligned = Math.hypot(desired - yaw, desiredTilt - tilt) <= .16;
        const settle = !accurateMove && size < 6 + 6 * precision;
        const underFire = bearingAge < 8 && !protectedNow;
        if (!settle || !aligned || ammo.reloading) {
          side = stride * (ammo.reloading ? .84 : .14 + evasion * .46 + (underFire ? .22 : 0));
          forward = size >= 18 ? -.36 : (aggression - .25) * .56;
        }
        if (pickup) {
          side = 0;
          forward = 0;
          // A pickup may be leaving view or just beyond an obstruction.
          // Never keep dumping a magazine into it.
          if (++orbTicks >= 6) { orbTicks = 0; orbRetry = 12; }
        } else orbTicks = 0;
        const precisionTap = settle && !underFire && !pickup && !!target && size < 4 + 5 * precision;
        fire = aligned && (ammo.mag > 0 || !!steady) && !(locked && firing)
          && (!precisionTap || shotAge >= 4);
      } else {
        orbTicks = 0;
        // Sweep around the direction of travel between fights. A blocked
        // advance earns a backstep and a committed turn to find another lane.
        scanTicks++;
        if (scanTicks === 1) search = Math.abs(lastYaw) >= 1 ? Math.sign(lastYaw) : -stride;
        if (scanTicks % 48 === 24 && !wallTurn) wallTurn = search * 112;
        if (nearWall?.front && !wallTurn) {
          search = Number(nearWall.left) - Number(nearWall.right) || search;
          wallTurn = search * 62;
        }
        if (!nearWall?.front && wallTurn && scanTicks < 24) wallTurn = clamp(wallTurn, 20);
        if (Math.abs(lookToward) >= 1) yaw = clamp(lookToward, turn * 1.1);
        else if (Math.abs(heard) >= 1) yaw = clamp(heard, turn * 1.8);
        else if (Math.abs(wallTurn) > .5) {
          yaw = clamp(wallTurn, 7.5);
          wallTurn -= yaw;
        } else if (scanTicks > 4) {
          const phase = (scanTicks - 4) % 44;
          yaw = search * 4.2 * Math.sin(phase * Math.PI / 11);
        }
        tilt = clamp(-dip, 7);
        forward = .20 + aggression * .37;
        side = stride * (.12 + evasion * .3);
        if (nearWall?.front) {
          forward = -.08;
          side = (Number(nearWall.left) - Number(nearWall.right)) * .45;
        }
        reload = !ammo.reloading && ammo.reserve > 0 && !steady && ammo.mag <= 11 + precision * 6;
      }
      // Break off a search before spending the last aiming correction.
      // A partial turn never counts as a lined-up shot.
      if (turns && yaw) {
        const available = yaw < 0 ? -turns.minYawDelta : turns.maxYawDelta;
        if (!focus && available < 42) yaw = 0;
        if (Math.abs(yaw) > available) {
          yaw = available < 5 ? 0 : clamp(yaw, available);
          fire = false;
        }
      }
      if (rush) { side *= .68; forward *= .68; }
      if (retreat) {
        walkingAngle = wrap(walkingAngle - yaw);
        forward = .8 * Math.cos(walkingAngle * RAD);
        side = .8 * Math.sin(walkingAngle * RAD);
      } else if (forward || side) walkingAngle = Math.atan2(side, forward) / RAD;
      if (ammo.mag === 0 && ammo.reserve > 0 && !ammo.reloading && !steady) reload = true;
      if (fire) shotAge = 0;
      firing = fire;
      previous = pickup ? undefined : target;
      lastYaw = yaw;
      dip = target && !pickup ? 0 : clamp(dip + tilt, 89);
      lookToward = Math.abs(lookToward) < 1 ? 0 : wrap(lookToward - yaw);
      heard = Math.abs(heard) < 1 ? 0 : wrap(heard - yaw);
      return {
        moveX: side, moveZ: forward, lookYawDelta: yaw, lookPitchDelta: tilt,
        fire, reload, crouch: false, jump: false,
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
