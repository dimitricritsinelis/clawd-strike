"""Author the six powered portions of the falls on the installed armature.

Run with Blender in background mode. Only the trunk is keyed here. The
runtime supplies shot azimuth, stride, weapon transfer and physical contacts.
The editable review copy keeps the six actions out of the looping gait mixer.
"""
import json
import math
from pathlib import Path

import bpy
from mathutils import Quaternion, Vector

source = Path(__file__).resolve().parent
repo = source.parents[2]
bpy.ops.wm.open_mainfile(filepath=str(source / "raider.blend"))
rig = next(o for o in bpy.context.scene.objects if o.type == "ARMATURE")
scene = bpy.context.scene
scene.render.fps = 60
scene.frame_start = 0
scene.frame_end = 48
scene.frame_set(0)
bones = [rig.pose.bones[n] for n in ("Pelvis", "Spine", "Chest", "Head")]
base = bones[0].bone.head_local
up = Vector((0, 0, 1))

# Frame, travel (m), hip height (m), absolute pitch of the pelvis, lumbar
# spine, chest and head toward the fall. Negative pitch counters the fall.
# Hip travel excludes inherited speed. Keep the final keys below the contact
# plane to transfer support to the solver instead of braking in midair.
neutral = (0, 0, 1.01, 0, 0, 0, 0)
takes = {
    # Counter-rotate through the strike, lose one hip, roll onto the pack.
    "back": ((-1, 0, 0), [
        (4, .012, .998, 1, 7, 16, 6), (10, .098, .907, 7, 14, 22, 21),
        (16, .217, .749, 23, 27, 32, 26), (23, .392, .462, 52, 48, 52, 41),
        (27, .483, .294, 73, 69, 74, 60), (33, .528, .234, 85, 89, 111, 116)]),
    # The legs let go directly under the trunk. The small initial neck
    # impulse comes from the shot direction in the game.
    "snap": ((-1, 0, 0), [
        (4, .008, .989, 0, 2, 5, 12), (8, .02, .915, -3, -2, -5, -19),
        (13, .062, .755, 1, 5, 1, -17), (18, .106, .521, 16, 17, 13, -6),
        (22, .152, .305, 40, 39, 31, 25), (27, .19, .25, 70, 72, 65, 59),
        (32, .224, .23, 86, 94, 109, 115)]),
    # Arrest the first knee briefly while the shoulder passes it.
    "knees": ((1, 0, 0), [
        (5, -.034, .972, -4, 1, 3, 5), (11, -.015, .845, -13, 11, 18, 26),
        (19, .123, .586, -12, 13, 23, 38), (23, .182, .546, -4, 23, 38, 49),
        (29, .256, .50, 17, 35, 52, 62), (36, .394, .38, 42, 64, 72, 68),
        (42, .493, .27, 76, 88, 94, 85)]),
    # The loaded boot stalls. The leading shoulder turns down before the
    # pelvis catches it. Most of the translation is inherited from running.
    "stumble": ((1, 0, 0), [
        (4, 0, .992, 1, 3, -3, -8), (10, -.032, .936, 5, 9, 11, 18),
        (15, -.05, .859, 11, 24, 32, 41), (21, -.024, .69, 20, 48, 58, 62),
        (26, .025, .49, 42, 74, 84, 73), (30, .086, .335, 72, 92, 93, 80),
        (35, .147, .232, 92, 96, 90, 79)]),
    "side": ((0, -1, 0), [
        (5, .021, .984, 3, 7, 14, 7), (12, .109, .852, 12, 19, 25, 23),
        (19, .226, .614, 24, 32, 36, 43), (25, .334, .325, 43, 49, 57, 57),
        (30, .395, .271, 72, 74, 80, 71), (36, .437, .212, 85, 92, 106, 116)]),
    # Fold over the supporting toe. Make this shoulder and hand first,
    # unlike the knee-driven drop.
    "fold": ((1, 0, 0), [
        (5, .032, .996, 1, 11, 20, 14), (11, .169, .915, 15, 33, 48, 57),
        (17, .332, .754, 28, 59, 70, 76), (23, .496, .55, 52, 86, 94, 82),
        (29, .658, .297, 83, 101, 95, 77), (35, .712, .225, 94, 95, 86, 81)]),
}
motion = {}
for name, (direction, keys) in takes.items():
    forward = Vector(direction)
    axis = up.cross(forward)
    action = bpy.data.actions.new('Fall_' + name)
    rig.animation_data.action = action
    for frame, advance, height, *angles in [neutral, *keys]:
        parent = rig.pose.bones['Root'].matrix.to_quaternion()
        for i, (bone, degrees) in enumerate(zip(bones, angles)):
            # Align bone +Y with the authored segment, preserving bind twist.
            bind = bone.bone.matrix_local.to_quaternion()
            upright = (bind @ Vector((0, 1, 0))).rotation_difference(up) @ bind
            rotation = Quaternion(axis, math.radians(degrees)) @ upright
            local = bone.parent.bone.matrix_local.to_quaternion().inverted() @ bind
            bone.rotation_mode = 'QUATERNION'
            bone.rotation_quaternion = local.inverted() @ parent.inverted() @ rotation
            bone.keyframe_insert('rotation_quaternion', frame=frame)
            if i == 0:
                bone.location = bind.inverted() @ (advance * forward + (height - base.z) * up)
                bone.keyframe_insert('location', frame=frame)
            parent = rotation
    # Bake the evaluated Blender curves at 30 Hz. Store only the five driven
    # channels and neck angle, independent of the Blender bone roll convention.
    values = []
    for f in range(0, keys[-1][0] + 2, 2):
        scene.frame_set(f)
        p = bones[0].head
        sample = [p.dot(forward), p.z]
        for bone in bones:
            d = bone.tail - bone.head
            sample.append(math.atan2(d.dot(forward), d.z))
        values.append([round(v, 5) for v in sample])
    assert abs(values[-1][1] - keys[-1][2]) < .001
    assert abs(values[-1][4] - math.radians(keys[-1][5])) < .001
    motion[name] = values
    action.use_fake_user = True
    rig.animation_data.action = None

out = repo / 'apps/client/src/runtime/enemies/raiderFalls.json'
out.write_text('{\n' + ',\n'.join('  "' + k + '": ' + json.dumps(v, separators=(',', ':')) for k,v in motion.items()) + '\n}\n')
review = repo / 'artifacts/raider-falls'
review.mkdir(parents=True, exist_ok=True)
rig.animation_data.action = bpy.data.actions["Fall_back"]
scene.frame_set(1)
bpy.ops.wm.save_as_mainfile(filepath=str(review / 'falls.blend'), compress=True)
