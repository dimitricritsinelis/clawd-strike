import { Group, Quaternion, Vector3, type Object3D } from "three";
import { WEAPONS, type WeaponId } from "../combat/CombatKit";
import { AK47_RELOAD_MARKS as HAND } from "./ak47ReloadMarks";
import type { makePrimary } from "./KitModels";

const phase = (s: number, a: number, b: number) => Math.max(0, Math.min(1, (s - a) / (b - a)));
function ease(s: number, a: number, b: number) {
  const t = phase(s, a, b);
  return t * t * (3 - 2 * t);
}
function ramp(s: number, a: number, b: number, start: number, end: number) {
  return start + (end - start) * phase(s, a, b);
}

function pulse(s: number, start: number, peak: number, end: number) {
  return ease(s, start, peak) - ease(s, peak, end);
}

/**
 * The empty hand shifts the load onto the firing shoulder, then the
 * returning hand takes the weight back. Move the whole fitted chain so
 * neither grip slides. Sample the actual clip, including reverse playback.
 */
export function loadShoulder(root: Object3D, id: WeaponId, s: number, empty: boolean, aspect: number): void {
  const m = WEAPONS[id].reload;
  const rock = id === "ak47";
  const mass = rock ? 1 : id === "m4" ? .84 : .63;
  const brace = pulse(s, 0, m.release * .46, m.release);
  // Clear the long, rocking magazine before meeting the fresh one.
  // Both straight magazines continue to load the shoulder until entry.
  const draw = pulse(s, m.release - .07, m.drop + .025, rock ? m.newMagazineInView : m.hook);
  const reach = pulse(s, m.drop, m.newMagazineInView + .045, m.latch);
  const catchLoad = pulse(s, m.hook, m.latch + .025, m.latch + .16);
  const close = empty && id === "m4" ? pulse(s, m.readyEmpty - .035, m.readyEmpty + .022, m.readyEmpty + .13) : 0;
  const home = pulse(s, m.latch + .085, m.handOnHandguard, m.end);
  const settle = pulse(s, m.handOnHandguard - .04, m.end - .084, m.end);
  // Tuck the longer receiver in as the magazine pivots so that the
  // trigger stays in frame on a narrower landscape screen.
  const tuck = rock ? .016 * ease(aspect, 1.58, 1.31) * (ease(s, 0, m.release) - ease(s, m.latch, m.end)) : 0;
  root.position.x += mass * (.006 * brace + (rock ? -.009 : .014) * draw + .012 * reach - .006 * home) + .006 * close - tuck;
  root.position.y += mass * (-.006 * brace + (rock ? .008 : -.005) * draw + .004 * reach + .005 * catchLoad - .004 * settle);
  root.position.z += mass * (.007 * brace + (rock ? .009 : .016) * draw - .007 * catchLoad - .009 * home) - .008 * close;
  const r = root.rotation;
  r.set(
    r.x + mass * (-.018 * brace + .026 * draw - .014 * reach + .033 * catchLoad - .018 * settle) - .018 * close,
    r.y + mass * (.022 * draw - .019 * reach + .011 * home),
    r.z + mass * (.024 * brace - .034 * draw + .018 * reach - .026 * catchLoad + .016 * home) + .028 * close,
  );
}

/**
 * Keep the baked anatomical gestures and sleeve twist. The two new actions
 * supply their own rifle pose, hand goals and magazine constraints in rifle
 * space. At the exchange, unroll the baked AK magazine about its lug before
 * applying the new straight-in path to both the support arm and its load.
 */
export class KitReload {
  private readonly rig: Object3D;
  private readonly arm: Object3D;
  private readonly old: Object3D;
  private readonly fresh: Object3D;
  private readonly thumb: Object3D;
  private readonly thumbPivot = new Group();
  private readonly pivot = new Vector3(.018, .058, 0);
  private readonly quat = new Quaternion();
  private readonly shift = new Vector3();
  private readonly inverse = new Quaternion();
  private readonly offset = new Vector3();
  private readonly compact: boolean;
  private readonly marks;

  constructor(id: Exclude<WeaponId, "ak47">, root: Object3D, private readonly parts: ReturnType<typeof makePrimary>) {
    this.compact = id === "smg";
    this.marks = WEAPONS[id].reload;
    this.rig = root.getObjectByName("AK47_Rig")!;
    this.arm = root.getObjectByName("L_Armature")!;
    this.old = root.getObjectByName("Magazine")!;
    this.fresh = root.getObjectByName("MagazineSpare")!;
    this.thumb = root.getObjectByName("L_thumb01")!;
    this.thumb.parent!.add(this.thumbPivot);
    this.thumbPivot.add(this.thumb);
    this.rig.add(parts.receiver, parts.mag);
    root.getObjectByName("Bolt")!.add(parts.bolt);
    root.getObjectByName("Trigger")!.add(parts.trigger);
  }

  // Hold the hand in the calibrated open grip while the catch rolls under
  // the pad. This spans two frames even at 30 Hz with the rapid reload buff.
  private gripTime(s: number, empty: boolean) {
    const { latch, readyEmpty: press, handOnHandguard: home } = this.marks;
    if (this.compact || !empty || s <= latch || s >= home) return s;
    if (s < press) return ramp(s, latch, press - .048, latch, press);
    // Ease out of the press. The donor's return starts with a fast
    // withdrawal, so pick up speed gradually before reaching forward.
    const t = phase(s, press + .048, home);
    // Ramp over the first 19 ms. A full cubic ease put its fastest point
    // on top of the clip's fastest wrist roll and made the thumb snap.
    const rampEnd = .10;
    const travel = t < rampEnd ? t * t / (2 * rampEnd) : t - rampEnd / 2;
    // Spend most of the return rolling the open palm. Recover the last
    // few frames as the fingers slow down and close around the furniture.
    return press + (home - press) * (.80 * travel + .14 * t * t + .10 * t ** 12);
  }

  /** The release is slightly ahead of the downstroke. Never time this on wall time. */
  handTime(s: number, empty: boolean) {
    const m = this.marks;
    s = this.gripTime(s, empty);
    if (s <= m.release) {
      const u = phase(s, 0, m.release);
      // Give the turn through the palm a little more time and recover
      // during the seated hold, without moving the magazine release.
      return HAND.release * (u - .042 * (ease(u, .24, .79) - ease(u, .73, 1)));
    }
    if (s <= m.drop) return ramp(s, m.release, m.drop, HAND.release, HAND.drop);
    if (s <= m.newMagazineInView) return ramp(s, m.drop, m.newMagazineInView, HAND.drop, HAND.newMagazineInView);
    if (s <= m.latch) return ramp(s, m.newMagazineInView, m.latch, HAND.newMagazineInView, HAND.latch);
    if (s <= m.handOnHandguard) {
      if (empty && !this.compact) {
        return s <= m.readyEmpty ? ramp(s, m.latch, m.readyEmpty, HAND.latch, 1.24)
          : ramp(s, m.readyEmpty, m.handOnHandguard, 1.24, HAND.handOnHandguard);
      }
      return ramp(s, m.latch, m.handOnHandguard, HAND.latch, HAND.handOnHandguard);
    }
    return ramp(s, m.handOnHandguard, m.end, HAND.handOnHandguard, HAND.end);
  }

  update(s: number, empty: boolean) {
    const { rig, arm, shift, quat, marks: m, compact, parts, inverse, offset } = this;
    const reach = ease(s, 0, m.release);
    const home = ease(s, m.latch + .035, m.end - .025);
    const lift = reach - home;
    const cant = ease(s, .02, m.release + .06) - ease(s, m.latch + .10, m.end - .04);
    const take = ease(s, m.release, m.drop);
    const seat = ease(s, m.hook, m.latch);
    const pull = take - seat;
    const bump = ease(s, m.latch - .055, m.latch) - ease(s, m.latch, m.latch + .08);
    const tap = empty && !compact ?
      ease(s, m.readyEmpty - .056, m.readyEmpty) - ease(s, m.readyEmpty, m.readyEmpty + .086) : 0;
    const settle = ease(s, m.end - .18, m.end - .10) - ease(s, m.end - .10, m.end);
    if (compact) {
      rig.position.set(.054 * lift, .112 * lift + .014 * bump - .010 * pull, -.104 * lift + .016 * pull);
      rig.rotation.set(.17 * cant + .12 * pull, .43 * cant - .066 * pull, .24 * lift - .07 * pull - .024 * settle);
    } else {
      rig.position.set(.004 * lift + .044 * pull, .113 * lift + .016 * bump - .012 * pull, -.119 * lift + .015 * pull + .013 * tap);
      rig.rotation.set(.58 * cant + .14 * pull - .12 * tap, .53 * cant - .064 * pull, .15 * lift - .12 * pull - .026 * settle);
    }

    const draw = ease(s, m.drop, m.newMagazineInView);
    const straight = ease(s, m.newMagazineInView, m.hook);
    const load = ease(s, m.drop, m.hook);
    // Roll the fresh magazine only below the well. The final stroke is straight.
    const out = phase(s, m.release, m.drop);
    const travel = compact ? take : out * out;
    const depth = .303 * (travel - load) + .068 * (load - seat);
    const swing = draw - straight;
    const yaw = compact ? -.09 * swing : .095 * swing;
    quat.setFromAxisAngle(KitReload.axis, yaw);
    offset.set(compact ? -.08 : -.03, 0, 0);
    shift.copy(offset).applyQuaternion(quat).negate().add(offset);
    shift.x -= (compact ? .022 : .052) * swing;
    shift.y -= depth;
    shift.z -= (compact ? .055 : .089) * swing;
    parts.mag.quaternion.copy(quat);
    parts.mag.position.copy(shift);
    parts.mag.visible = s < m.drop || s >= m.drop + .022;
    parts.topRound.visible = s >= m.drop || !empty;
    // A last shot may still be driving the parent bolt. Take over as its
    // fire clip returns, then run forward while the thumb closes the catch.
    const firingStroke = parts.bolt.parent!.position.x;
    parts.bolt.position.x = empty && s > 0 && s < m.readyEmpty && !compact
      ? (-.071 - firingStroke) * ease(s, 0, .046) * (1 - ease(s, m.readyEmpty - .038, m.readyEmpty)) : 0;

    const angle = empty && parts.release && s > 0 ?
      -.245 * (ease(s, 0, .08) - ease(s, m.readyEmpty - .045, m.readyEmpty)) : 0;
    if (parts.release) parts.release.rotation.x = angle;
    s = this.gripTime(s, empty);

    // Close the thumb onto the narrower spine of the box magazine. A
    // separate pivot preserves the baked knuckle motion on repeated samples.
    const close = ease(s, compact ? .13 : m.drop, compact ? m.release : m.newMagazineInView)
      - ease(s, m.latch + .05, m.latch + .112);
    const pivot = this.thumbPivot;
    pivot.quaternion.setFromAxisAngle(KitReload.thumbAxis, close * (compact ? .132 : .078));
    if (compact) pivot.quaternion.premultiply(inverse.setFromAxisAngle(KitReload.thumbCurl, close * .131));
    pivot.position.copy(this.thumb.position).applyQuaternion(pivot.quaternion).negate().add(this.thumb.position);

    // The old and new grips differ by a few degrees. Blend the rig-space
    // references only below frame, where the spare replaces the empty shell.
    if (s <= 0 || s >= m.end) {
      arm.quaternion.identity();
      arm.position.set(compact ? -.119 : .017, -.007, .001);
      if (compact) this.rollSupport(1);
      return;
    }
    inverse.copy(this.old.quaternion).slerp(this.fresh.quaternion, draw).invert();
    arm.quaternion.copy(quat).multiply(inverse);
    offset.copy(this.old.position).lerp(this.fresh.position, draw).applyQuaternion(arm.quaternion);
    arm.position.copy(this.pivot).applyQuaternion(quat).sub(offset).add(shift);
    const atWell = ease(s, 0, m.release - .03) - ease(s, m.latch + .05, m.handOnHandguard);
    const hold = ease(s, 0, .095) - ease(s, m.handOnHandguard - .10, m.handOnHandguard);
    // Apply the grip offsets before the swing to keep the pads seated
    // even as the replacement crosses the screen at an angle.
    offset.set(compact ? -.063 : -.002, -.031, compact ? .001 : 0);
    arm.position.addScaledVector(offset.applyQuaternion(quat), atWell);
    arm.position.x += (compact ? -.119 : .017) * (1 - atWell);
    arm.position.y -= .007 * (1 - hold);
    arm.position.z += .001 * (1 - hold);

    // Keep the index fingertip below the flared mouth as it comes through.
    const clearLip = ease(s, m.latch + .075, m.latch + .102) - ease(s, m.latch + .115, m.latch + .145);
    arm.position.y -= .009 * clearLip;
    if (!compact && empty) arm.position.x += .005 * clearLip * ease(s, m.latch + .105, m.latch + .12);
    if (compact) {
      this.rollSupport(1 - ease(s, 0, .095) + ease(s, m.handOnHandguard - .059, m.handOnHandguard));
    } else {
      // Let the old box free-fall past the near glove. On empty, open the
      // fingers, lift the thumb onto the bolt catch and push through it.
      const clear = ease(s, .056, m.release) - ease(s, m.drop, m.newMagazineInView - .060);
      arm.position.z -= .112 * clear;
      arm.position.y -= .219 * (ease(s, .062, m.release) - ease(s, m.release + .05, m.drop + .065));
      if (empty) {
        const open = ease(s, m.latch + .112, m.latch + .146) - ease(s, m.readyEmpty + .010, m.readyEmpty + .119);
        const reachUp = ease(s, m.latch + .105, m.readyEmpty) - ease(s, m.readyEmpty, m.readyEmpty + .114);
        arm.quaternion.premultiply(inverse.setFromAxisAngle(KitReload.vertical, .36 * open));
        arm.position.y += .112 * reachUp;
        arm.position.x += .018 * reachUp;
        if (s <= m.readyEmpty) {
          const touch = ease(s, m.readyEmpty - .028, m.readyEmpty);
          arm.position.z -= .078 * open;
          arm.position.z += (.0545 + .015 * Math.sin(angle)) * touch;
        } else {
          // Keep the return above the magazine and close to the side
          // of the receiver instead of following the donor's deep dip.
          const arc = ease(s, m.readyEmpty + .012, m.readyEmpty + .078)
            - ease(s, m.readyEmpty + .078, m.readyEmpty + .181);
          arm.position.z += .036 * arc - .0235 * open;
          arm.position.y += .060 * arc;
        }
        // Clearance as the thumb rolls onto the ribbed face.
        arm.position.z -= .003 * (ease(s, m.readyEmpty - .017, m.readyEmpty - .004)
          - ease(s, m.readyEmpty - .004, m.readyEmpty));
      }
    }
  }

  // Roll the wrist around the shroud, keeping the gripping surface at
  // the centre of the palm. Unwind before reaching the magazine.
  private rollSupport(amount: number) {
    if (amount <= 0) return;
    const roll = .25 * amount;
    this.arm.quaternion.premultiply(this.inverse.setFromAxisAngle(KitReload.bore, roll));
    this.arm.position.y += .070 * (1 - Math.cos(roll));
    this.arm.position.z -= .070 * Math.sin(roll);
    // Pitch the heel clear of the well as the thumb comes inboard.
    this.inverse.setFromAxisAngle(KitReload.axis, .24 * amount);
    this.arm.quaternion.premultiply(this.inverse);
    this.arm.position.sub(KitReload.shroud).applyQuaternion(this.inverse).add(KitReload.shroud);
  }

  private static readonly shroud = new Vector3(.02, .07, 0);
  private static readonly bore = new Vector3(1, 0, 0);
  // Magazine vertical in the support hand's calibrated grip frame.
  private static readonly thumbAxis = new Vector3(-.543, .775, -.323).normalize();
  private static readonly thumbCurl = new Vector3(.082, -.334, -.939).normalize();
  private static readonly vertical = new Vector3(0, 1, 0);
  private static readonly axis = new Vector3(0, 0, 1);

  dispose() {
    this.rig.position.setScalar(0);
    this.rig.quaternion.identity();
    this.arm.position.setScalar(0);
    this.arm.quaternion.identity();
    this.thumbPivot.parent!.add(this.thumb);
    this.thumbPivot.removeFromParent();
    this.parts.dispose();
  }
}
