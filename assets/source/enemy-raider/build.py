"""Author the raider, skin, PBR textures and in-place animation in Blender.

Run Blender --background --python assets/source/enemy-raider/build.py.
The donor source and the legacy rifle GLB are read-only inputs.
"""
from pathlib import Path
import bpy
import bmesh
import hashlib
import json
import math
import sys
import numpy as np
from mathutils import Matrix, Quaternion, Vector, Euler

WEAPON_OFFSET = Vector((.59, -.235, 1.445))
WEAPON_ROTATION = Euler((0, .06, -.12)).to_matrix()
MUZZLE_WORLD = WEAPON_ROTATION @ Vector((.489, 0, .0767)) + WEAPON_OFFSET

def cut_donor_rifle(body):
    image = next(node.image for node in body.data.materials[0].node_tree.nodes
                 if node.type == 'TEX_IMAGE' and any(link.to_socket.name == 'Base Color'
                 for link in node.outputs['Color'].links))
    pixels = np.asarray(image.pixels[:]).reshape(image.size[1], image.size[0], 4)
    mesh = bmesh.new()
    mesh.from_mesh(body.data)
    uv_layer = mesh.loops.layers.uv.active

    def gun_region(point):
        x, y, z = point
        axis = -.16 - .13 * x
        if x > .79 and z > 1.42:
            return True
        if .26 < x < .8 and 1.50 < z < 1.605 and abs(y-axis) < .052:
            return not (x < .4 and z > 1.56)
        if .33 < x < .58 and 1.275 < z < 1.39 and abs(y-axis) < .073:
            return True
        return .34 < x < .57 and 1.39 < z < 1.50 and abs(y-axis) < .034

    def protected_anatomy(face):
        x, y, z = face.calc_center_median()
        if z < 1.39:
            return False
        if x < .45 and z > 1.535:
            return True
        uv = sum((loop[uv_layer].uv for loop in face.loops), Vector((0, 0))) / len(face.loops)
        r, g, b, _ = pixels[int(uv.y % 1 * image.size[1]) % image.size[1],
                            int(uv.x % 1 * image.size[0]) % image.size[0]]
        warm = r > g * 1.14 and r > b * 1.4
        if warm and ((x < .45 and z > 1.52) or (.42 < x < .79 and 1.40 < z < 1.523)):
            return True
        right_glove = ((x-.395)/.132)**2 + ((y+.260)/.085)**2 + ((z-1.446)/.066)**2
        support_glove = ((x-.694)/.105)**2 + ((y+.210)/.095)**2 + ((z-1.435)/.090)**2
        return right_glove < 1 or support_glove < 1

    removed = [face for face in mesh.faces
               if gun_region(face.calc_center_median()) and not protected_anatomy(face)]
    count = len(removed)
    bmesh.ops.delete(mesh, geom=removed, context='FACES')
    mesh.to_mesh(body.data)
    mesh.free()
    return count


def repair_hand_boundaries(body):
    mesh=bmesh.new();mesh.from_mesh(body.data)
    mesh.verts.index_update();mesh.edges.index_update()
    uv_layer=mesh.loops.layers.uv.active
    # The replaced donor magazine left two isolated shards between the hands.
    seen=set();remove=[]
    for vertex in mesh.verts:
        if vertex in seen:continue
        todo=[vertex];component=[]
        while todo:
            v=todo.pop()
            if v in seen:continue
            seen.add(v);component.append(v)
            todo += [e.other_vert(v) for e in v.link_edges if e.other_vert(v) not in seen]
        if len(component)<20 and all(.50<v.co.x<.56 and 1.38<v.co.z<1.43 for v in component):
            remove += component
    removed=len(remove)
    bmesh.ops.delete(mesh,geom=remove,context='VERTS')
    # Follow face adjacency at pinched vertices, so two holes sharing a
    # vertex remain two holes rather than an invalid figure-eight polygon.
    seen=set();boundaries=[]
    for edge in mesh.edges:
        if not edge.is_boundary or edge in seen:continue
        first=edge.link_loops[0];current=first;ring=[]
        for _ in range(len(mesh.edges)):
            if current.edge in seen:break
            seen.add(current.edge);ring.append(current.edge)
            following=current.link_loop_next
            while not following.edge.is_boundary:
                following=following.link_loop_radial_next.link_loop_next
            current=following
            if current==first:break
        boundaries.append(ring)
    closed=0;new_faces=0;smoothed=0
    for loop in boundaries:
        vs=sorted({v for e in loop for v in e.verts},key=lambda v:v.index)
        firing=all(.31<v.co.x<.48 and 1.36<v.co.z<1.49 for v in vs)
        support=all(.54<v.co.x<.84 and 1.47<v.co.z<1.54 for v in vs)
        if not (firing or support):continue
        if not all(sum(1 for e in v.link_edges if e in loop)==2 for v in vs):continue
        # Relax the sawtooth cut, retaining the original grip rather than
        # projecting the hand into the rifle or changing its attachment.
        for i in range(4 if len(vs)>6 else 0):
            updates={v:v.co.lerp(sum((e.other_vert(v).co for e in v.link_edges if e in loop),Vector())/2,.5) for v in vs}
            for v,co in updates.items():v.co=co
        smoothed += len(vs)
        # Fan closure keeps each small patch on its own adjacent UV island.
        # New centers receive the same skin weights as the existing hand.
        center=mesh.verts.new(sum((v.co for v in vs),Vector())/len(vs), vs[0])
        if support:center.co.z += .002
        for e in loop:
            adjacent=e.link_loops[0]
            va,vb=adjacent.vert,adjacent.link_loop_next.vert
            face=mesh.faces.new((vb,va,center));face.material_index=0;face.smooth=True
            uv_a,uv_b=adjacent[uv_layer].uv.copy(),adjacent.link_loop_next[uv_layer].uv.copy()
            # Keep new samples inside the neighboring authored texture island.
            uv_inside=sum((l[uv_layer].uv for l in adjacent.face.loops),Vector((0,0)))/len(adjacent.face.loops)
            for l in face.loops:
                l[uv_layer].uv = uv_b if l.vert==vb else uv_a if l.vert==va else (uv_a+uv_b)/2*.8+uv_inside*.2
            new_faces += 1
        closed +=1
    bmesh.ops.recalc_face_normals(mesh,faces=list(mesh.faces))
    mesh.to_mesh(body.data);mesh.free();body.data.update()
    return {'removed_vertices':removed,'closed_boundaries':closed,'new_faces':new_faces,'smoothed_vertices':smoothed}

def import_fitted_rifle(root):
    scene = bpy.context.scene
    before = set(scene.objects)
    bpy.ops.import_scene.gltf(filepath=str(root / 'assets/source/ak47/legacy/ak47.glb'))
    bpy.context.view_layer.update()
    imported = sorted(set(scene.objects) - before, key=lambda ob: ob.name)
    scale = .976 / (5.63754 - 3.72077)
    parts = []
    for ob in imported:
        if ob.type != 'MESH':
            continue
        world = ob.matrix_world.copy()
        ob.parent = None
        ob.matrix_world.identity()
        for vertex in ob.data.vertices:
            p = world @ vertex.co
            p = Vector(((p.x-3.72077)*scale-.490, (p.y+.37958)*scale,
                        (p.z-.22530)*scale+.075))
            vertex.co = WEAPON_ROTATION @ p + WEAPON_OFFSET
        parts.append(ob)
    for ob in imported:
        if ob.type != 'MESH':
            bpy.data.objects.remove(ob, do_unlink=True)
    # One fixed, shouldered prop. Keep the catch and magazine seated.
    bpy.ops.object.select_all(action='DESELECT')
    for ob in parts:
        ob.select_set(True)
    bpy.context.view_layer.objects.active = parts[0]
    bpy.ops.object.join()
    weapon = bpy.context.object
    weapon.name = 'Raider_Rifle'
    mesh = bmesh.new()
    mesh.from_mesh(weapon.data)
    bmesh.ops.remove_doubles(mesh, verts=list(mesh.verts), dist=.000001)
    mesh.to_mesh(weapon.data)
    mesh.free()
    triangles = sum(len(face.vertices)-2 for face in weapon.data.polygons)
    modifier = weapon.modifiers.new('Offline raider rifle budget', 'DECIMATE')
    modifier.ratio = min(1, 3800/triangles)
    bpy.ops.object.modifier_apply(modifier=modifier.name)
    weapon.data.normals_split_custom_set([(0, 0, 0)] * len(weapon.data.loops))
    weapon.data.set_sharp_from_angle(angle=math.radians(38))
    for face in weapon.data.polygons:
        face.use_smooth = True
    modifier = weapon.modifiers.new('Weighted hard-surface normals', 'WEIGHTED_NORMAL')
    modifier.keep_sharp = True
    modifier.weight = 50
    bpy.ops.object.modifier_apply(modifier=modifier.name)
    assert sum(len(face.vertices)-2 for face in weapon.data.polygons) <= 3800
    assert len(weapon.data.materials) == 1
    return weapon

SOURCE = Path(__file__).resolve().parent
sys.path.insert(0, str(SOURCE))
from wardrobe import finish_wardrobe, bake_wardrobe, finish_rifle
from grip import add_release_shapes, finish_grip
from surface import fit_hd_surface

ROOT = SOURCE.parents[2]
OUT = ROOT / 'apps/client/public/assets/models/characters/enemy_raider_next'
# Texture maps packed into raider.glb; only the GLB ships.
EXPORTS = SOURCE / 'exports'
REVIEW = ROOT / 'artifacts/raider-review'
DONOR = ROOT / 'assets/source/enemy-raider/donor/model_source_4k.glb'
for folder in [OUT, EXPORTS, REVIEW]:
    folder.mkdir(parents=True, exist_ok=True)
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.context.preferences.filepaths.save_version = 0
scene = bpy.context.scene
scene.unit_settings.system = 'METRIC'
scene.render.fps = 60
bpy.ops.import_scene.gltf(filepath=str(DONOR))
body = next(ob for ob in scene.objects if ob.type == 'MESH')
body.name = 'Raider_Low'
for vertex in body.data.vertices:
    vertex.co *= 1.8 / .9998824
    vertex.co.x += .43
    vertex.co.z += .500045955 * 1.8 / .9998824

# The donor was posed with one boot above the other. Ground each sole before
# binding; the runtime foot plane must describe both boots, not one bbox vertex.
for side in [-1,1]:
    sole = min(v.co.z for v in body.data.vertices if v.co.z < .12 and v.co.y*side > .04)
    for v in body.data.vertices:
        if v.co.z < .24 and v.co.y*side > .04:
            v.co.z -= sole * max(0,min(1,(.24-v.co.z)/.10))

removed_donor_rifle_faces = cut_donor_rifle(body)

# Weld coincident UV-seam vertices before reduction. UVs remain per corner;
# decimating disconnected seam borders would tear open the clothing.
bm = bmesh.new()
bm.from_mesh(body.data)
bmesh.ops.remove_doubles(bm, verts=list(bm.verts), dist=.00001)
bm.to_mesh(body.data)
bm.free()
body.data.validate(clean_customdata=True)
repair_hand_boundaries(body)
# Preserve the detailed source for nearby opponents. Both LODs share one
# skeleton and texture set; only one mesh renders for each opponent.
hero = body.copy()
hero.data = body.data.copy()
hero.name = 'Raider_High'
scene.collection.objects.link(hero)
# Reserve geometry for the glove silhouettes and equipment. Reduce the donor
# first so that the new seams and the rifle interface survive both LODs.
for surface, ratio in [(hero, .893), (body, .15)]:
    joint_group = surface.vertex_groups.new(name='JointTopology')
    for v in surface.data.vertices:
        importance = max(math.exp(-((v.co.z - h) / .08) ** 2) for h in [.16, .50, .86, 1.46, 1.63])
        joint_group.add([v.index], importance, 'REPLACE')
    decimate = surface.modifiers.new('Offline deformation-aware LOD', 'DECIMATE')
    decimate.ratio = ratio
    decimate.vertex_group = joint_group.name
    decimate.vertex_group_factor = .35
    bpy.context.view_layer.objects.active = surface
    bpy.ops.object.modifier_apply(modifier=decimate.name)
    surface.data.validate(clean_customdata=True)
    surface.vertex_groups.clear()
    repair_hand_boundaries(surface)
    for old_color in list(surface.data.color_attributes):
        surface.data.color_attributes.remove(old_color)
    surface.data.normals_split_custom_set([(0,0,0)] * len(surface.data.loops))
    for poly in surface.data.polygons:
        poly.use_smooth = True

# Keep the donor's full-resolution colour and normal detail. Cloth has a drier
# response than leather, using the authored roughness separation and wear.
material = body.data.materials[0]
material.name = 'Raider_WeatheredKhaki_PBR'
nodes = material.node_tree.nodes
principled = nodes.get('Principled BSDF')
principled.inputs['Specular IOR Level'].default_value = .28
def mat(name, color, roughness, metal=0):
    m = bpy.data.materials.new(name)
    m.diffuse_color = (*color, 1)
    m.use_nodes = True
    p = m.node_tree.nodes.get('Principled BSDF')
    p.inputs['Base Color'].default_value = (*color, 1)
    p.inputs['Roughness'].default_value = roughness
    p.inputs['Metallic'].default_value = metal
    return m

armature = bpy.data.armatures.new('RaiderRig')
rig = bpy.data.objects.new('RaiderRig', armature)
scene.collection.objects.link(rig)
bpy.context.view_layer.objects.active = rig
rig.select_set(True)
body.select_set(False)
bpy.ops.object.mode_set(mode='EDIT')
definition = {
    'Root': ((0,0,0), (0,0,.2), None),
    'Pelvis': ((0,0,.965), (0,0,1.07), 'Root'),
    'Spine': ((0,0,1.07), (.02,0,1.27), 'Pelvis'),
    'Chest': ((.02,0,1.27), (.08,0,1.49), 'Spine'),
    'Pack': ((-.145,0,1.41), (-.145,0,1.21), 'Chest'),
    'Head': ((.18,-.10,1.55), (.25,-.10,1.78), 'Chest'),
    'Thigh_R': ((0,-.15,.965), (.17,-.155,.525), 'Pelvis'),
    'Shin_R': ((.17,-.155,.525), (0,-.16,.13), 'Thigh_R'),
    'Foot_R': ((0,-.16,.13), (.18,-.176,.13), 'Shin_R'),
    'Thigh_L': ((0,.16,.965), (.17,.16,.525), 'Pelvis'),
    'Shin_L': ((.17,.16,.525), (0,.16,.13), 'Thigh_L'),
    'Foot_L': ((0,.16,.13), (.18,.176,.13), 'Shin_L'),
}
# Pivots measured on the posed donor in Blender metres. Its shoulders are
# staggered, so mirroring an arm would put the elbow outside the sleeve.
arms = {
    'R': [(.025,-.045,1.46), (-.025,-.205,1.465), (.075,-.352,1.285), (.302,-.246,1.414), (.418,-.24,1.441)],
    'L': [(.055,.045,1.46), (.166,.195,1.464), (.438,.038,1.273), (.605,-.135,1.375), (.707,-.225,1.433)],
}
arm_chain = ('Shoulder', 'UpperArm', 'Forearm', 'Hand')
for side, points in arms.items():
    parent = 'Chest'
    for name, start, end in zip(arm_chain, points, points[1:]):
        definition[name+'_'+side] = (start, end, parent)
        parent = name+'_'+side
    arms[side] = tuple(map(Vector, points))
# Bind to neutral 47.5 cm thighs and 43 cm shins for the selected higher hip
# pivot. Unpose the donor geometry into this frame to keep the knees aligned.
for side in ['L','R']:
    hip = Vector(definition['Thigh_'+side][0])
    ankle = Vector(definition['Foot_'+side][0])
    axis = (ankle-hip).normalized()
    bend = Vector((1,0,0))
    bend = (bend-axis*bend.dot(axis)).normalized()
    upper = .475
    distance = (ankle-hip).length
    along = (upper**2 - .43**2 + distance**2) / (2*distance)
    knee = hip + axis*along + bend*math.sqrt(upper**2-along**2)
    definition['Thigh_'+side] = (tuple(hip),tuple(knee),'Pelvis')
    definition['Shin_'+side] = (tuple(knee),tuple(ankle),'Thigh_'+side)
# Measured source-space pivots and sole headings. The source's right knee
# bends outward and both boot axes differ from their old rest foot bones.
# Preserve the actual source anatomy while bringing it into the neutral rig.
donor_legs = {
    'R': ((-.11,-.15,.92), (-.115,-.215,.50), (-.2364,-.1006,.13), -71),
    'L': ((.06,.16,.92), (.345,.16,.50), (.3627,.1969,.13), -30),
}

def limb_frame(head, tail, pole):
    axis = (tail-head).normalized()
    bend = (pole-axis*pole.dot(axis)).normalized()
    return Matrix((bend, axis, bend.cross(axis).normalized())).transposed()

def fitted_transform(head, tail, pole, target_head, target_tail):
    source = limb_frame(head, tail, pole)
    target = limb_frame(target_head, target_tail, Vector((1,0,0)))
    stretch = Matrix.Diagonal(Vector((1, (target_tail-target_head).length/(tail-head).length, 1)))
    linear = target @ stretch @ source.transposed()
    return Matrix.Translation(target_head) @ linear.to_4x4() @ Matrix.Translation(-head)

neutralize = {name: Matrix.Identity(4) for name in definition}
for side, (hip, knee, ankle, toe_yaw) in donor_legs.items():
    hip, knee, ankle = Vector(hip), Vector(knee), Vector(ankle)
    axis = (ankle-hip).normalized()
    pole = knee-hip-axis*(knee-hip).dot(axis)
    target_hip = Vector(definition['Thigh_'+side][0])
    target_knee = Vector(definition['Shin_'+side][0])
    target_ankle = Vector(definition['Foot_'+side][0])
    neutralize['Thigh_'+side] = fitted_transform(hip, knee, pole, target_hip, target_knee)
    neutralize['Shin_'+side] = fitted_transform(knee, ankle, pole, target_knee, target_ankle)
    # Boots are rigid: remove their measured yaw without stretching or tilting
    # the soles. The source-space cuff weights blend this into the shin.
    target_yaw = math.atan2(-.016 if side == 'R' else .016, .18)
    neutralize['Foot_'+side] = (Matrix.Translation(target_ankle)
        @ Matrix.Rotation(target_yaw-math.radians(toe_yaw), 4, 'Z')
        @ Matrix.Translation(-ankle))

for name, (head, tail, parent) in definition.items():
    bone = armature.edit_bones.new(name)
    bone.head, bone.tail = head, tail
    if parent:
        bone.parent = armature.edit_bones[parent]
bpy.ops.object.mode_set(mode='OBJECT')
rig.show_in_front = True
rig['heightM'] = 1.8
rig['walkStrideM'] = 1.35
rig['backwardWalkStrideM'] = 1.10
rig['runStrideM'] = 2.0
rig['strafeWalkStrideM'] = .72
rig['strafeRunStrideM'] = 1.2
rig['footHeightM'] = .13
rig['forwardAxis'] = '+X'

def smooth(a, b, value):
    t = max(0, min(1, (value-a)/(b-a)))
    return t*t*(3-2*t)

def arm_weights(point, weights):
    # Use the same sleeve envelopes on both meshes. Fade into the vest at the
    # shoulder, across the elbow crease and back to the fixed glove at the cuff.
    for side, (_, shoulder, elbow, wrist, hand) in arms.items():
        upper, lower = elbow-shoulder, wrist-elbow
        def distance(start, axis):
            t = max(0, min(1, (point-start).dot(axis)/axis.length_squared))
            return (point-start-t*axis).length
        radius = min(distance(shoulder, upper), distance(elbow, lower), distance(wrist, hand-wrist))
        if radius >= .16:
            continue
        sleeve = 1-smooth(.096, .16, radius)
        sleeve *= smooth(.105, .23, -point.y if side == 'R' else point.x)
        sleeve *= 1-smooth(1.49, 1.56, point.z)
        if sleeve <= 0:
            continue
        for name in weights:
            weights[name] *= 1-sleeve
        at_shoulder = smooth(-.018, .105, (point-shoulder).dot(upper.normalized()))
        at_elbow = smooth(-.075, .075, (point-elbow).dot((upper+lower).normalized()))
        at_wrist = smooth(-.08, .01, (point-wrist).dot(lower.normalized()))
        weights['Shoulder_'+side] = sleeve*(1-at_shoulder)
        weights['UpperArm_'+side] = sleeve*at_shoulder*(1-at_elbow)
        weights['Forearm_'+side] = sleeve*at_shoulder*at_elbow*(1-at_wrist)
        weights['Hand_'+side] = sleeve*at_shoulder*at_elbow*at_wrist

for surface in [body, hero]:
    groups = {name: surface.vertex_groups.new(name=name) for name in definition}
    for v in surface.data.vertices:
        x, y, z = v.co
        weights = {}
        if z < 1.06:
            # The original stance is staggered. Split on the anatomical diagonal,
            # not world Y alone, which otherwise attaches inner boots to both legs.
            left = smooth(-.08, .08, y + .32 * (x-.08))
            pelvis = smooth(.77, .96, z)
            shin = 1-smooth(.41, .58, z)
            # Keep the leather boot rigid. Blend into the shin only through
            # the trouser cuff, so ankle flexion cannot collapse the boot shaft.
            foot = 1-smooth(.25, .34, z)
            spine = smooth(.94, 1.06, z)
            weights['Pelvis'] = pelvis * (1-spine)
            weights['Spine'] = pelvis * spine
            for side, side_weight in [('L', left), ('R', 1-left)]:
                weights['Thigh_'+side] = (1-pelvis) * (1-shin) * side_weight
                weights['Shin_'+side] = (1-pelvis) * shin * (1-foot) * side_weight
                weights['Foot_'+side] = (1-pelvis) * shin * foot * side_weight
        else:
            chest = smooth(1.06, 1.27, z)
            head = smooth(1.54, 1.66, z) if x < .58 else 0
            weights = {'Spine': 1-chest, 'Chest': chest*(1-head), 'Head': chest*head}
            arm_weights(v.co, weights)
        weights = sorted(((n,w) for n,w in weights.items() if w > .001), key=lambda item: -item[1])[:4]
        total = sum(w for _,w in weights)
        for name, weight in weights:
            groups[name].add([v.index], weight/total, 'REPLACE')
        # Bake the source pose correction once, using the same source-space
        # weights as the final skin. Runtime animation then uses a neutral bind.
        source_point = v.co.copy()
        v.co = sum(((neutralize[name] @ source_point) * (weight/total)
                    for name, weight in weights), Vector((0,0,0)))
    modifier = surface.modifiers.new('Raider skin deformation', 'ARMATURE')
    modifier.object = rig
    surface.parent = rig

finish_wardrobe(hero, body)
weapon = import_fitted_rifle(ROOT)
gloves = finish_grip(hero, body, WEAPON_OFFSET, WEAPON_ROTATION)
bake_wardrobe(hero, EXPORTS, REVIEW)
finish_rifle(weapon, REVIEW)
weapon_world = weapon.matrix_world.copy()
weapon.parent = rig
weapon.parent_type = 'BONE'
weapon.parent_bone = 'Chest'
bpy.context.view_layer.update()
weapon.matrix_world = weapon_world

# Socket belongs to the animated upper body, so recoil and breathing carry FX.
socket = bpy.data.objects.new('MuzzleSocket', None)
scene.collection.objects.link(socket)
socket.parent = rig
socket.parent_type = 'BONE'
socket.parent_bone = 'Chest'
bpy.context.view_layer.update()
# +X is the barrel axis. The renderer can now read the actual sight line
# from the muzzle, including all shoulder and gait rotations.
socket.matrix_world = Matrix.Translation(MUZZLE_WORLD) @ WEAPON_ROTATION.to_4x4()

def set_bone(name, head, tail):
    pb = rig.pose.bones[name]
    rest = armature.bones[name].matrix_local.to_quaternion()
    original = Vector(definition[name][1]) - Vector(definition[name][0])
    rotation = original.normalized().rotation_difference((Vector(tail)-Vector(head)).normalized()) @ rest
    pb.matrix = Matrix.LocRotScale(Vector(head), rotation, Vector((1,1,1)))
    bpy.context.view_layer.update()

# Rigid boot vertices define the real heel/toe clearance during forward roll.
boot_points = {}
for side in ['R', 'L']:
    boot_points[side] = [v.co-Vector(definition['Foot_'+side][0])
        for surface in [body, hero] for v in surface.data.vertices
        if any(g.group == surface.vertex_groups['Foot_'+side].index and g.weight > .999 for g in v.groups)]

def foot_rotation(side, pitch):
    forward = Vector((.18, -.016 if side == 'R' else .016, 0))
    return forward.normalized().rotation_difference((Quaternion((0,1,0), pitch) @ forward).normalized())

def pose_arm(side, lift, sweep, swing):
    # Two-link solve in the chest's rest frame. The shoulder follows the
    # step, the elbow lags, and the hand stays fixed relative to the prop.
    base, shoulder, elbow, wrist, _ = arms[side]
    clavicle = Quaternion((1,0,0), lift) @ Quaternion((0,0,1), sweep)
    joint = base + clavicle @ (shoulder-base)
    axis = wrist-joint
    distance = axis.length
    axis.normalize()
    upper, lower = elbow-shoulder, wrist-elbow
    along = (upper.length_squared-lower.length_squared+distance**2)/(2*distance)
    pole = (upper-axis*upper.dot(axis)).normalized()
    bend = Quaternion(axis, swing) @ pole
    target = joint + axis*along + bend*math.sqrt(upper.length_squared-along**2)
    # Cancel the parent's delta when writing a child. This also cancels
    # forearm rotation at the wrist, without moving or stretching any bones.
    rotations = (clavicle, upper.rotation_difference(target-joint),
                 lower.rotation_difference(wrist-target), Quaternion())
    parent = Quaternion()
    for name, delta in zip(arm_chain, rotations):
        bone = rig.pose.bones[name+'_'+side]
        rest = bone.bone.matrix_local.to_quaternion()
        bone.rotation_mode = 'QUATERNION'
        bone.rotation_quaternion = rest.inverted() @ parent.inverted() @ delta @ rest
        parent = delta

def leg(side, ankle, pelvis_offset, pelvis_rotation, rotation, flare):
    hip = Vector(definition['Pelvis'][0]) + pelvis_offset + pelvis_rotation @ (Vector(definition['Thigh_'+side][0])-Vector(definition['Pelvis'][0]))
    target = Vector(ankle)
    upper = (Vector(definition['Thigh_'+side][1])-Vector(definition['Thigh_'+side][0])).length
    lower = (Vector(definition['Shin_'+side][1])-Vector(definition['Shin_'+side][0])).length
    direction = target-hip
    distance = min(direction.length, upper+lower-.0005)
    direction.normalize()
    along = (upper*upper-lower*lower+distance*distance)/(2*distance)
    # A side step opens the knee toward its own boot as the legs pass.
    bend = pelvis_rotation @ Vector((1,flare,0))
    bend -= direction*bend.dot(direction)
    bend.normalize()
    knee = hip + direction*along + bend*math.sqrt(max(0,upper*upper-along*along))
    set_bone('Thigh_'+side, hip, knee)
    set_bone('Shin_'+side, knee, target)
    foot = rig.pose.bones['Foot_'+side]
    foot.matrix = Matrix.LocRotScale(target, rotation @ foot.bone.matrix_local.to_quaternion(), Vector((1,1,1)))
    bpy.context.view_layer.update()

def sidestep(phase, stride, stance, direction, sign, run):
    # Lead with an open toe, accept weight on the outer edge and roll over
    # the sole. The following foot pushes off the ball and recovers lower.
    lead = direction == sign
    swing = max(0, (phase-stance)/(1-stance))
    contact = min(1, phase/stance)
    arc = math.sin(math.pi*swing)
    transfer = smooth(0, 1, contact) - smooth(0, 1, swing)
    if not run:
        # Open on the heel. The other foot rolls off the ball, comes
        # through behind the loaded knee, then sets down under its hip.
        # Leave some of the roll for the runtime's sole pivot.
        if lead:
            tilt = direction * (.18 - .39 * transfer)
            pitch = -.12 + .35 * transfer + .09 * arc
            # Open onto the outside corner, then pivot around the ball
            # of the foot. The ankle follows the hip through contact,
            # leaving room for the rear boot without widening touchdown.
            pivot = math.sin(math.pi*contact)**2
            yaw = direction * (.235 - .19 * transfer + .08 * arc + .245 * pivot)
            lift = .071 * arc**1.55 * (1.2 - .4 * swing)
            depth = -.094 + .044 * arc
            lane = .346
        else:
            tilt = direction * (.20 - .42 * transfer)
            pitch = .035 + .38 * transfer + .08 * arc
            yaw = direction * (.23 - .37 * transfer)
            lift = .061 * arc**1.4 * (1.35 - .7 * swing)
            depth = .104 + .045 * arc
            lane = .127
        rotation = Quaternion((0,0,1),yaw) @ Quaternion((1,0,0),tilt) @ Quaternion((0,1,0),pitch)
        # The support pivot supplies part of the travel. Recover in
        # world space, easing the free boot back into the next plant.
        travel = (stride - .24) * (smooth(0, 1, swing) - phase)
        return depth, sign*lane + direction*travel, lift, rotation
    tilt = .155 * direction * (1-2*transfer)
    pitch = (-.045 if lead else .045) + (.125 if lead else .19)*transfer
    pitch += (.085 if lead else .04) * arc
    yaw = direction*(.14 if lead else .025) + sign*.09*arc
    rotation = Quaternion((0,0,1),yaw) @ Quaternion((1,0,0),tilt) @ Quaternion((0,1,0),pitch)
    # Subtract the travel supplied by rolling around the planted edge.
    reach = stride*stance - .043
    travel = reach*(.5-contact+smooth(0,1,swing))
    lift = .088 * arc**1.45 * (1 if lead else .8)
    # The lead foot lands slightly behind the other. Keep depth separation
    # through the pass so the inner cuffs stay clear.
    depth = (-1 if lead else 1) * (.083 + .022*arc)
    lane = sign*.258 + direction*travel
    return depth, lane, lift, rotation

def foot_path(phase, stride, stance, direction, run, patrol):
    if not stride:
        return 0, 0, 0
    # In a backstep the ball of the foot meets the ground first. Read the
    # same stance arc in reverse, with less heel recovery during the swing.
    backward = direction[0] < 0
    if backward:
        phase = (stance-phase)%1
    # p=0 is landing. While loaded, the ground moves back by exactly one
    # stride per cycle. Ease the foot forward in world space during swing.
    swing = max(0, (phase-stance)/(1-stance))
    arc = math.sin(math.pi*swing)
    travel = stride*(stance/2-phase+smooth(0, 1, swing))
    if not run and not backward:
        # Patrol lets the shin open earlier. Under aim, the heel tucks
        # closer to the seat before the boot reaches out to meet the floor.
        heel, toe = (-.19, .49) if patrol else (-.205, .565)
        if phase <= stance:
            p = phase / stance
            pitch = heel*(1-smooth(0, .19, p)) + toe*smooth(.59, 1, p)
        else:
            peak = .65 if patrol else .70
            pitch = toe + (peak-toe)*smooth(0, .19, swing)
            pitch += (heel-peak)*smooth(.19 if patrol else .14, .86, swing)
        travel += (.32 if patrol else .30) - stride*stance/2 + .16*(pitch-heel)
        travel -= (.062 if patrol else .083) * arc**2 * (1.45 - swing)
        lift = (.045 if patrol else .061) * arc**1.45 * (1.26 - .52*swing)
        return travel, lift, pitch
    pitch = 0
    if direction[0]:
        # A shallow heel strike, weight on the sole, then push off the toe.
        # The heel recovers behind the knee before the shin swings through.
        heel = -.17 if run else -.18
        toe = .50 if run else .55
        if phase <= stance:
            p = phase/stance
            pitch = heel*(1-smooth(0, .15, p)) + toe*smooth(.52, 1, p)
        else:
            peak = .69 if run and not backward else .59
            pitch = (toe + (peak-toe)*smooth(0, .28, swing)
                     + (heel-peak)*smooth(.32 if run else .15, .92, swing))
        # Approximate the ankle arc around a planted sole. The runtime uses
        # the exact supporting vertex on each individual boot and surface.
        landing = (.245 if backward else .263) if run else (.286 if backward else .30)
        travel += landing-stride*stance/2 + .16*(pitch-heel)
        if run and not backward:
            travel -= .285*arc**2
        lift = (.12 if run else .037)*arc**1.45
    return travel, lift, pitch

def pose(phase=0, stride=0, direction=(1,0), run=False, idle_time=0, patrol=False):
    for pb in rig.pose.bones:
        pb.matrix_basis.identity()
    cycle = math.sin(phase*math.tau) if stride else 0
    breath = math.sin(idle_time*math.tau/3) if not stride else 0
    load = math.cos((phase-(.09 if run else .065))*math.tau*2) if stride else 0
    forward_walk = bool(stride and direction[0] > 0)
    lateral = bool(stride and direction[1])
    sway = .052 if lateral else (.027 if run else .039)
    offset = Vector((.02 if forward_walk else 0, -cycle*sway+breath*.005, .045))
    # The hips settle after contact, rise over the supporting leg and turn
    # with the advancing knee. Keep idle and the heading of aim independent.
    strafe_turn = direction[1]*.245 if lateral else 0
    hip_turn = math.cos(phase*math.tau)*(.082 if lateral else .10*direction[0]) if stride else 0
    pelvis_rotation = Quaternion((0,0,1), strafe_turn + hip_turn) @ Quaternion((1,0,0), -cycle*(.041 if lateral else .023))
    walking = bool(stride and not run)
    if walking and lateral:
        # Reach the leading hip over the boot just after it takes the load.
        lead_phase = phase if direction[1] < 0 else phase + .5
        accept = math.cos((lead_phase-.075)*math.tau)
        shift = math.sin((phase+.033)*math.tau)
        offset.y = -.073*shift + .013*direction[1]
        offset.z = .027 - .017*accept - .007*load
        offset.x = .014 - .018*accept
        turn = direction[1]*(.27 + .119*math.cos((lead_phase+.04)*math.tau))
        pelvis_rotation = Quaternion((0,0,1), turn) @ Quaternion((1,0,0), -.051*shift)
    elif walking and forward_walk:
        # Rise as the free leg passes, trail the supporting hip on the
        # relaxed side, and move the belt ahead of the shoulders.
        shift = math.sin((phase-.018)*math.tau)
        offset.y = -shift*(.047 if patrol else .057)
        offset.x = (.005 if patrol else .026) + .012*math.sin((phase-.05)*math.tau*2)
        offset.z = (.046 if patrol else .034) - (.020 if patrol else .018)*load
        turn = (.165 if patrol else .12)*math.cos((phase+.04)*math.tau)
        pelvis_rotation = Quaternion((0,0,1), turn) @ Quaternion((1,0,0), -shift*(.046 if patrol else .036))
    elif lateral:
        # A side step opens and closes the stance once per cycle. Descend
        # into the wide plant, then rise as the trailing leg comes through.
        spread = -direction[1]*math.cos((phase-.075)*math.tau)
        offset.z = .037 - spread*.018 - .006*load
    elif run and not forward_walk:
        # On a backpedal the heel leaves in front of the body. Shift the
        # low point to that extended leg instead of forcing a second dip.
        offset.z = .035 - .017*math.cos((phase+.075)*math.tau*2)
    elif stride:
        offset.z = (.036 if run else .032) - load*(.022 if run else .018)
    targets = []
    for side, shift in [('R',0),('L',.5)]:
        # Contact windows match RaiderAnimation. At a walk there is always
        # a supporting foot, including during the lateral weight transfer.
        sign = -1 if side == 'R' else 1
        if lateral:
            trailing = direction[1] != sign
            # The pelvis already opens the leading knee. Counter that turn
            # at the trailing knee so the loaded cuffs pass side by side.
            flare = sign * ((.56 if run else .39) if trailing else .21)
            stance = (.24 if trailing else .27) if run else (.515 if trailing else .55)
            depth, lane, lift, rotation = sidestep((phase+shift)%1, stride, stance, direction[1], sign, run)
        else:
            flare = 0
            stance = (.32 if forward_walk else .35) if run else .56
            depth, lift, pitch = foot_path((phase+shift)%1, stride, stance, direction, run, patrol)
            rotation = foot_rotation(side, pitch)
            lane = sign*(.14 if stride else .16)
            if walking and forward_walk:
                swing = max(0, ((phase+shift)%1 - stance)/(1-stance))
                lane = sign*((.121 if patrol else .161) + .022*math.sin(math.pi*swing)**2)
        height = -min((rotation @ point).z for point in boot_points[side])
        ankle = (depth, lane, height+lift)
        targets.append((side, ankle, rotation, flare))
        hip = Vector(definition['Pelvis'][0]) + offset + pelvis_rotation @ (Vector(definition['Thigh_'+side][0])-Vector(definition['Pelvis'][0]))
        horizontal_sq = (ankle[0]-hip.x)**2 + (ankle[1]-hip.y)**2
        # Keep both authored targets reachable with knee flexion. Clamping only
        # the knee solver while keying an unreachable ankle stretches the shin.
        max_hip_z = ankle[2] + math.sqrt(max(0, (.475+.43-.005)**2-horizontal_sq))
        offset.z = min(offset.z, max_hip_z-hip.z+offset.z)
    pelvis = rig.pose.bones['Pelvis']
    pelvis.location = armature.bones['Pelvis'].matrix_local.to_quaternion().inverted() @ offset
    pelvis.rotation_mode = 'QUATERNION'
    rest = armature.bones['Pelvis'].matrix_local.to_quaternion()
    pelvis.rotation_quaternion = rest.inverted() @ pelvis_rotation @ rest
    # The hips lead the chest through a weight transfer. The head absorbs
    # part of the chest roll and pitch so the gaze stays steady.
    follow = math.sin((phase-.045)*math.tau) if stride else 0
    twist = math.cos((phase-.045)*math.tau)*(.027 if run else .02) if stride else 0
    # Lean from the waist, then compensate at the chest so the stock
    # stays seated and the sight line stays close to its idle angle.
    lean = (.16 if run and forward_walk else .095) + .014*load
    if walking:
        lean = (.015 if patrol else .145) + .028*math.cos((phase-.12)*math.tau*2)
        follow = math.sin((phase-.082)*math.tau)
        twist = math.cos((phase-.086)*math.tau)*(.066 if patrol else .036)
    spine = Quaternion((0,1,0), lean)
    roll = -follow*(.038 if run else .026) - (.035*direction[1] if lateral else 0)
    if walking:
        roll = -follow*(.042 if patrol else .035) - (.052*direction[1] if lateral else 0)
    # Keep both glove contacts and compensate for the offset of the fitted
    # stock at the shoulder. The bore points along +X in the idle pose.
    aim = (Quaternion((1,0,0), roll) @ Quaternion((0,0,1), -twist)
           @ Quaternion((0,1,0), .01*load+.006*breath) @ WEAPON_ROTATION.to_quaternion().inverted())
    # The pack hangs from its top straps. Its bottom trails the chest by a
    # fraction of the gait cycle instead of deforming with the waist.
    trail = math.sin((phase-.15)*math.tau) if stride else 0
    bounce = math.cos((phase-.16)*math.tau*2) if stride else 0
    for name, rotation in [
        ('Spine', pelvis_rotation.inverted() @ spine),
        ('Chest', spine.inverted() @ aim),
        ('Pack', Quaternion((1,0,0), trail*(.047 if run else .027))
            @ Quaternion((0,1,0), bounce*(.033 if run else .016))),
        ('Head', Quaternion((0,0,1), twist*.6) @ Quaternion((1,0,0), -roll*.54)
            @ Quaternion((0,1,0), -.012*load-.003*breath)),
    ]:
        rest = armature.bones[name].matrix_local.to_quaternion()
        pb = rig.pose.bones[name]
        pb.rotation_mode = 'QUATERNION'
        pb.rotation_quaternion = rest.inverted() @ rotation @ rest
    lag = math.sin((phase-.12)*math.tau) if stride else 0
    for side, sign in [('L',1), ('R',-1)]:
        pose_arm(side, follow*(.062 if patrol else .032) + sign*(.012*breath-.016*load),
                 twist*1.6, lag*(.139 if patrol else .093 if run else .066) + sign*(.012*breath-.026*load))
    bpy.context.view_layer.update()
    chest = rig.pose.bones['Chest']
    to_rest = chest.bone.matrix_local @ chest.matrix.inverted()
    for side in arms:
        hand = rig.pose.bones['Hand_'+side]
        if max((to_rest @ point-rest).length for point, rest in zip((hand.head, hand.tail), arms[side][-2:])) > .0001:
            raise RuntimeError(f'{side} hand lost contact at phase {phase}')
    for side, ankle, rotation, flare in targets:
        leg(side, ankle, offset, pelvis_rotation, rotation, flare)

def animation(name, seconds, stride=0, direction=(1,0), run=False, patrol=False):
    frames = round(seconds*60)
    rig.animation_data_create()
    # Solve before attaching any live action. The dependency graph updates
    # during IK used to overwrite the first pose with the previous NLA strip.
    poses = []
    for frame in range(frames):
        pose(frame/frames, stride, direction, run, frame/60, patrol)
        poses.append([(pb.location.copy(), pb.rotation_quaternion.copy()) for pb in rig.pose.bones])
    action = bpy.data.actions.new(name)
    rig.animation_data.action = action
    for frame, sample in enumerate(poses+[poses[0]], start=1):
        for pb, (location, rotation) in zip(rig.pose.bones, sample):
            pb.rotation_mode = 'QUATERNION'
            pb.location = location
            pb.rotation_quaternion = rotation
            pb.keyframe_insert('location', frame=frame)
            pb.keyframe_insert('rotation_quaternion', frame=frame)
    track = rig.animation_data.nla_tracks.new()
    track.name = name
    track.mute = True
    track.strips.new(name, 1, action)
    rig.animation_data.action = None
    return action

animation('Idle', 3)
animation('PatrolForward', 1, rig['walkStrideM'], patrol=True)
for label, direction in [('Forward',(1,0)),('Backward',(-1,0)),('Left',(0,1)),('Right',(0,-1))]:
    walk = 'strafeWalkStrideM' if direction[1] else ('walkStrideM' if direction[0] > 0 else 'backwardWalkStrideM')
    animation('Walk'+label, 1, rig[walk], direction)
    animation('Run'+label, .6, rig['strafeRunStrideM' if direction[1] else 'runStrideM'], direction, True)
pose()
weapon_budget = len(weapon.data.loop_triangles)
surface_report = fit_hd_surface(hero, rig, 27999 - weapon_budget)
add_release_shapes(gloves)
pose()

scene.frame_start, scene.frame_end = 1, 181
for ob in scene.objects:
    ob.select_set(True)
# NLA export gathers named tracks. Unmute for export, then restore the review pose.
for track in rig.animation_data.nla_tracks:
    track.mute = False
bpy.ops.export_scene.gltf(filepath=str(OUT/'raider.glb'), export_format='GLB', use_selection=True,
    export_animations=True, export_animation_mode='NLA_TRACKS', export_force_sampling=True,
    export_anim_slide_to_zero=True, export_yup=True, export_extras=True,
    export_def_bones=True, export_morph=True, export_morph_animation=False, export_try_sparse_sk=True)
for track in rig.animation_data.nla_tracks:
    track.mute = True
pose()

triangles = {ob.name:sum(len(p.vertices)-2 for p in ob.data.polygons) for ob in [body,hero,weapon]}
assert triangles['Raider_Low'] + weapon_budget < 8000
assert triangles['Raider_High'] + weapon_budget < 28000
body.hide_render = True
body.hide_set(True)
scene.render.engine = 'CYCLES'
scene.cycles.samples = 40
scene.cycles.use_denoising = True
scene.world = bpy.data.worlds.new('Studio')
scene.world.use_nodes = True
scene.world.node_tree.nodes['Background'].inputs[0].default_value = (.045,.055,.065,1)
scene.world.node_tree.nodes['Background'].inputs[1].default_value = .5
scene.render.resolution_x, scene.render.resolution_y = 1200, 1400
scene.render.resolution_percentage = 100
scene.view_settings.view_transform = 'AgX'
def area(name, location, power, size, color):
    data = bpy.data.lights.new(name,'AREA')
    data.energy, data.size, data.color = power,size,color
    ob = bpy.data.objects.new(name,data)
    scene.collection.objects.link(ob)
    ob.location = location
    ob.rotation_euler = (Vector((0,0,1))-ob.location).to_track_quat('-Z','Y').to_euler()
area('Warm key',(2,-3,3.5),450,3,(1,.89,.79))
area('Cool rim',(-2,2,2.8),350,2,(.65,.78,1))
area('Face fill',(3,1,1.7),200,2,(1,.96,.89))
bpy.ops.mesh.primitive_plane_add(size=200)
floor = bpy.context.object
floor.name = 'Review floor - not exported'
floor.data.materials.append(mat('Studio floor',(.055,.069,.075),.88))
camera_data = bpy.data.cameras.new('Review camera')
camera = bpy.data.objects.new('Review camera',camera_data)
scene.collection.objects.link(camera)
scene.camera = camera
camera.location = (3.8,-4.6,2.3)
camera.rotation_euler = (Vector((.18,0,.95))-camera.location).to_track_quat('-Z','Y').to_euler()
camera_data.type = 'ORTHO'
camera_data.ortho_scale = 2.15
scene.render.filepath = str(REVIEW/'blender-raider.png')
bpy.ops.wm.save_as_mainfile(filepath=str(SOURCE/'raider.blend'))
bpy.ops.render.render(write_still=True)
for label,phase in [('contact',0),('passing',.25)]:
    pose(phase,rig['walkStrideM'])
    scene.render.filepath = str(REVIEW/('blender-walk-'+label+'.png'))
    bpy.ops.render.render(write_still=True)
manifest = {
    'name': 'Skinned raider', 'status': 'Owner-approved HD Raider, optimized game export',
    'surface': surface_report,
    'maps': '8K cloth, leather, dedicated glove and mask panels filtered to 4096 color and tangent normal, 2048 surface response. Fixed 1K rifle with blue steel and oiled wood.',
    'source': 'repo://assets/source/enemy-raider/build.py',
    'sourceMd5': hashlib.md5(Path(__file__).read_bytes()).hexdigest(),
    'license': 'Existing project Tripo character; rifle derivative CC-BY-NC-4.0; new rig and motion Project-Original',
    'dependencies': [{'file':str(DONOR.relative_to(ROOT)), 'source':'Existing repository Tripo export',
        'license':'Existing project asset; no new external acquisition', 'md5':hashlib.md5(DONOR.read_bytes()).hexdigest()},
        {'file':'assets/source/ak47/legacy/ak47.glb',
         'source':'https://sketchfab.com/3d-models/ak-47-384565b1779c450b90397232163e4e6d',
         'author':'lokeig','license':'CC-BY-NC-4.0',
         'md5':hashlib.md5((ROOT/'assets/source/ak47/legacy/ak47.glb').read_bytes()).hexdigest()}],
    'triangles':triangles, 'peakWeaponTriangles':weapon_budget, 'bones':len(definition), 'heightM':1.8,
    'motion': 'Separate patrol and combat walks, staggered sidesteps with a trailing toe push, running heel recovery and two-handed rifle contact.',
    'gripShapes': ['Release_L', 'Release_R'],
    'detailSources': [
        {'file':str(p.relative_to(ROOT)), 'md5':hashlib.md5(p.read_bytes()).hexdigest()}
        for p in [SOURCE/'wardrobe.py', SOURCE/'grip.py', SOURCE/'surface.py', SOURCE/'resample.cjs']
    ],
    'coordinates':'Blender +X forward, +Z up; glTF +X forward, +Y up. Foot plane at 0.',
    'animations':[track.name for track in rig.animation_data.nla_tracks],
    'files':[{'file':p.name,'md5':hashlib.md5(p.read_bytes()).hexdigest()} for p in sorted(OUT.iterdir()) if p.suffix in ['.glb','.jpg','.png']],
}
(OUT/'provenance.json').write_text(json.dumps(manifest,indent=2)+'\n')
print(json.dumps({'triangles':triangles,'bytes':(OUT/'raider.glb').stat().st_size,'animations':manifest['animations']}))
