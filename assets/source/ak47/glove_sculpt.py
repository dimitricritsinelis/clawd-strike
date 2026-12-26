"""Glove volume, tailoring and palm deformation in wrist-local space.

The same continuous warp is used on the hand, the shells and all sewn layers.
Units for the pattern are millimetres. Wrist +Y points to the knuckles, +Z
faces the palm, and the right glove is mirrored before shaping.
"""
import math

import bpy
from mathutils import Matrix, Quaternion, Vector
from mathutils.bvhtree import BVHTree
from mathutils.geometry import barycentric_transform

KNUCKLES = ((-34, 103, 10.8, 6.3), (-10, 104, 11.4, 8.0),
             (12, 100, 10.7, 7.7), (34, 91, 10.3, 5.9))


def ramp(a, b, v):
    x = min(1., max(0., (v-a) / (b-a)))
    return x*x*(3-2*x)


def bell(x, y=0.):
    return math.exp(-x*x-y*y)


def fit_shell(x, y, z):
    """Re-cut the outside of the left glove in its open rest pose.

    The camera sees the radial edge, including the side of the thumb
    and the shallow valley between the index and thenar pad. Leave the
    loaded face of the suede alone. All units are millimetres.
    """
    s = -.49*(x+59) + .872*(y-61)
    r = .872*(x+59) + .49*(y-61)
    outer = ramp(1,-9,r) * bell((z-22)/17)
    # Separate the big joint, narrow waist, and the small rounded end
    # joint. The creases run obliquely over the side of the thumb.
    line = s + .23*(z-22)
    volume = (2.1*bell((line-1)/12) + 1.6*bell((line-23)/10))
    roll = (4.8*bell((line-1)/10) + 3.3*bell((line-23)/9)
            - 2.0*bell((line-13)/3.6) - 1.6*bell((line+12)/4))
    side = bell((z-13)/9, (r+3.5)/9)*ramp(-29,-13,s)*ramp(43,31,s)
    dx = -.872*outer*volume
    dy = -.49*outer*volume
    dz = -roll*side
    # Broaden the muscular heel, scoop the thenar valley, and shape two
    # pleats fanning out towards the thumb. These end before the cuff.
    face = ramp(20,2,z)
    dz -= face*(5.6*bell((x+36)/16,(y-39)/22) - 3.1*bell((x+22)/6,(y-44)/22))
    t = y - 28 + .46*(x+20)
    dz += face*bell((x+21)/16)*(2.1*bell(t/3.8)-1.7*bell((t+6)/5)
                                 +1.35*bell((t+12+.18*x)/3.3))
    # Shorten the flat silhouette from the cuff into the palm. A shallow
    # arch leads into the staggered line of padded knuckles.
    heel = bell((x+32)/14,(y-18)/16)
    dx += 3.1*heel*bell((z-20)/14)
    dz -= face*(3.9*bell(x/22,(y-69)/30) + 1.8*bell((x-27)/9,(y-64)/23))
    for i, (cx,cy,w,_) in enumerate(KNUCKLES):
        arch = bell((x-cx)/w,(y-cy)/13)
        dz -= face*arch*(.9,1.7,.5,.0)[i]
        dy += face*arch*(1.,2.,-.8,-2.)[i]
    return Vector((dx,dy,dz))


def shape(x, y, z, right, lining):
    dx = dy = dz = 0.
    if -35 < y < 146:
        dorsal = ramp(5, -8, z - .13*x - .004*x*x)
        # The back follows the arch across the palm. The ridges fan out
        # from the wrist and each terminates on a separate padded knuckle.
        pad = 5.6*bell((x+5)/29, (y-69)/39)
        for cx, cy, w, height in KNUCKLES:
            u = (x-cx+.068*(y-cy))/w
            v = (y-cy)/14
            pad += (height+1.8)*bell(u, v)
            pad += 2.4*bell((x-cx*(.46+.005*y))/6.3, (y-cy+26)/22)
            pad -= 1.6*bell(u, (y-cy+15)/3.7)
        dz -= dorsal * ramp(10,42,y)*ramp(146,120,y)*pad
        # A rounded heel and a loaded thumb base. Leave the inner finger
        # contact surfaces alone. The two creases diverge towards the cuff.
        along = .74*(y-37)-.67*(x+35)
        across = .74*(x+35)+.67*(y-37)
        bulk = bell(along/26, across/17)*bell((z-9)/20)
        fold = bell((along-8)/17, (across-15)/4)*bell((z-6)/18)
        dx -= 6.0*bulk
        dz += -9.0*bulk+2.8*fold
        palm = ramp(8,20,z)
        dz -= palm*bell(x/32, (y-56)/23)*2.4
        dz -= palm*bell(x/35, (y-81+.19*x+.003*x*x)/4)*1.65
        wrist = y+2+.22*x+1.3*math.sin(.15*x)
        dz += dorsal*bell((x+7)/24)*(1.25*bell(wrist/3.3)-1.15*bell((wrist-5)/4)
                                       +.74*bell((wrist-13+.33*x)/3.2))
        dx += x*(.044*bell((y+1)/21)+.022*bell((y-60)/28))
        # Let the binding pinch the gauntlet. A pair of uneven compression
        # folds crosses the back, stopping short of the inside of the wrist.
        binding = y+21-.14*x
        pinch = 1.25*bell(binding/4)-1.15*bell((binding-5)/4.4)
        pinch += 1.12*bell((binding-11+.36*x)/3.7)
        dz += dorsal*pinch
        dx -= .014*x*pinch
        # Cap the ridged narrow profile of the exposed thumb with a round
        # outer cushion, tapering into the seam at its flexion crease.
        axis = -.486*(x+56)+.874*(y-76)
        edge = .874*(x+56)+.486*(y-76)
        cushion = bell((axis-4)/16,(edge+9)/7.8)*bell((z-20)/12)
        dx -= 3.0*cushion
        dy -= 1.45*cushion
        dz -= 1.85*cushion
        # Both the lining and seam must remain on the same side of the pad.
        if not right:
            web = ramp(-20,-5,axis)*ramp(23,10,axis)*ramp(-16,-1,edge)*ramp(11,1,edge)
            web *= ramp(11,23,z)*ramp(39,26,z)
            dx += 2.8*web
            dy += 1.56*web
            # The glove needs a gusset across the thumb web. Shape the
            # exposed edge separately from the face bearing the pressure.
            gusset = bell((axis-6)/16,(edge-3)/8)*bell((z-24)/8)
            dx += 2.6*gusset
            dy += 1.9*gusset
            # Build the outside of the bent joint and a short round cap.
            # Stop before the pad so the thumb still flattens under load.
            ridge = bell((axis+9)/11,(edge+12)/7)*bell((z-18)/13)
            hood = bell((axis-18)/12,(edge+10)/9)*bell((z-20)/11)
            crease = bell((axis-6)/3.4,(edge+9)/9)*bell((z-20)/13)
            relief = 2.5*ridge + 3.4*hood - .85*crease
            dx -= .86*relief
            dy -= .49*relief
            dz -= .55*relief
            cut = fit_shell(x+dx,y+dy,z+dz)
            dx += cut.x
            dy += cut.y
            dz += cut.z
        taper = ramp(-35,-17,y)
        dx *= taper
        dy *= taper
        dz *= taper
    if right and lining:
        tuck = bell((x-8)/5,(y-165)/10)*bell((z-13)/6)
        dx += .85*tuck
        dy -= .52*tuck
        dz += 1.08*tuck
    return Vector((x+dx,y+dy,z+dz))


def tailor_panel(panel, frame):
    """Shape a short, arched yoke over the knuckles in place of the long flat back panel."""
    xform = frame @ panel.matrix_world
    inv = xform.inverted()
    points = [xform @ v.co for v in panel.data.vertices]
    surface = BVHTree.FromPolygons(points, [tuple(p.vertices) for p in panel.data.polygons])

    def outer(x,y):
        point = surface.ray_cast(Vector((x,y,-45)), Vector((0,0,1)), 65)[0]
        return point.z if point is not None else None

    for vertex, p in zip(panel.data.vertices,points):
        x,y,z = p
        weight = ramp(89,23,y)
        if weight == 0:
            continue
        # Maintain the thickness of both sides of the rolled border.
        u = x*(1-.26*weight)
        v = y + (13+8*bell((x+12)/18))*weight
        old, new = outer(x,y), outer(u,v)
        if old is None:
            old = outer(x*.981,y+.5)
        if new is not None and old is not None:
            z += new-old
        vertex.co = inv @ Vector((u,v,z-.22*weight))
    panel.data.update()


def sculpt(arm):
    if arm.get('sculptedGlove'):
        return
    right = arm.name.startswith('R_')
    wrist = 'GripHand' if right else 'SupportHand'
    scale = Matrix.Diagonal((-1000 if right else 1000, 1000, 1000, 1))
    frame = scale @ arm.data.bones[wrist].matrix_local.inverted() @ arm.matrix_world.inverted()
    if not right:
        distal = arm.data.bones['L_thumb.03'].matrix_local
        tip = scale @ distal.inverted() @ arm.data.bones[wrist].matrix_local @ scale.inverted()
        to_hand = tip.inverted()
    for ob in bpy.context.scene.objects:
        if ob.type != 'MESH' or not any(m.type == 'ARMATURE' and m.object == arm for m in ob.modifiers):
            continue
        # The old hard thumb tab ends at the hinge and sticks out like
        # a detached nail on the open hand. Let the ribbed thumb bend.
        if ob.name in ('Thumb guard', 'R_Thumb guard'):
            ob.hide_render = True
            ob.hide_set(True)
            continue
        if ob.name.endswith('Dorsal reinforcement'):
            tailor_panel(ob, frame)
        xform = frame @ ob.matrix_world
        inverse = xform.inverted()
        lining = 'GloveAndForearm' in ob.name or 'Hand  - Realistic' in ob.name
        for v in ob.data.vertices:
            x,y,z = xform @ v.co
            if -35 < y < 195:
                point = shape(x,y,z,right,lining)
                if not right and x < -37:
                    # Round the cap in the last joint's frame. The original
                    # edge ended in a point in profile. Ease the outside
                    # inwards and carry the padding around the bend without
                    # disturbing the flattened contact side of the glove.
                    a,b,c = tip @ point
                    outer = ramp(.5,-6,a)*bell((c+4)/13)*ramp(-21,-8,b)
                    cap = ramp(11,24,b)*outer
                    a += outer*(1.6*bell((b+4)/5)-2.15*bell((b-10)/6.8)) + 2.35*cap
                    b -= 3.65*cap
                    c -= 1.2*outer*bell((b-11)/7)
                    point = to_hand @ Vector((a,b,c))
                v.co = inverse @ point
        ob.data.update()
    arm['sculptedGlove'] = 1


def fit_support_glove(arm):
    """Round the thumb cap and fill the hollow behind the index in the open pattern.

    The suede and its seam need the same cut as the knit. Keep the pad face
    planted when the distal joint curls around either magazine.
    """
    if arm.get('supportFit'):
        return
    hand = arm.data.bones['SupportHand'].matrix_local
    tip = arm.data.bones['L_thumb.03'].matrix_local.inverted() @ hand
    from_tip = tip.to_3x3().transposed()
    for ob in bpy.context.scene.objects:
        if ob.name != 'L_GloveAndForearm' and not ob.name.startswith(('Palm heel', 'Palm overlay')):
            continue
        frame = hand.inverted() @ arm.matrix_world.inverted() @ ob.matrix_world
        inverse = frame.inverted()
        for v in ob.data.vertices:
            point = frame @ v.co
            x, y, z = point * 1000
            if x < -44:
                a, b, _ = (tip @ point) * 1000
                # Pad the back, leaving the end and its contact with the
                # incoming magazine at the full length of the finger.
                swell = bell((b-15)/8) * ramp(3,-3,a) * ramp(24,18,b)
                point += from_tip @ Vector((-.004, .0011, .0019)) * swell * ramp(-44,-53,x)
            point.z += .00355 * bell((x+26)/15, (y-74)/13) * bell((z-17)/10)
            v.co = inverse @ point
        ob.data.update()
    arm['supportFit'] = True


def prepare_palm(arm):
    """Independent hypothenar and thumb-side skin, separate from fingertip IK."""
    if arm.data.bones.get('PalmCup'):
        return
    bpy.context.view_layer.objects.active = arm
    arm.select_set(True)
    bpy.ops.object.mode_set(mode='EDIT')
    try:
        bones = arm.data.edit_bones
        wrist = bones['SupportHand']
        for name, x in [('PalmCup', .004), ('PalmFold', -.017)]:
            bone = bones.new(name)
            bone.parent = wrist
            bone.head = wrist.head + Vector((x,.019,.004))
            bone.tail = bone.head + Vector((0,.062,0))
    finally:
        bpy.ops.object.mode_set(mode='OBJECT')
    for ob in bpy.context.scene.objects:
        if ob.type != 'MESH' or not any(m.type == 'ARMATURE' and m.object == arm for m in ob.modifiers):
            continue
        hand = ob.vertex_groups.get('SupportHand')
        if not hand:
            continue
        frame = arm.data.bones['SupportHand'].matrix_local.inverted() @ arm.matrix_world.inverted() @ ob.matrix_world
        cup = ob.vertex_groups.new(name='PalmCup')
        fold = ob.vertex_groups.new(name='PalmFold')
        for v in ob.data.vertices:
            w = next((g.weight for g in v.groups if g.group == hand.index),0)
            if w < .18 or len(v.groups) >= 4:
                continue
            x,y,z = (frame @ v.co)*1000
            if not 4 < y < 100:
                continue
            part = cup if x>0 else fold
            fraction = ramp(4,32,y)*ramp(100,73,y)*ramp(0,24,abs(x))*.85
            # Leave the loaded inner palm contact on the wrist. The
            # reinforcement wraps with the arch and compresses outside it.
            fraction *= ramp(33, 9, z)
            if fraction*w < .01:
                continue
            hand.add([v.index], w*(1-fraction), 'REPLACE')
            part.add([v.index], w*fraction, 'REPLACE')


def palm_pose(name, load, relax):
    """The outside edge curls under. The thumb pad rolls against it."""
    if name=='PalmCup':
        return Quaternion((0,1,0), math.radians(-14*load-19*relax))
    if name=='PalmFold':
        return Quaternion((0,1,0), math.radians(11*load+6*relax))
    raise ValueError(name)


# These skin correctives run alongside the articulated palm. The first
# turns with the thumb, the others follow the wrist. Sliding fabric and
# flesh over a joint must not change the digit lengths or the contact pads.
CORRECTIVES = {
    'ThenarBulge': ('L_thumb.01', (-1.8, 1.1, -5.5)),
    'DorsalArch': ('SupportHand', (1.2, -1.4, -5.6)),
    'WristGather': ('SupportHand', (0., 3.5, -3.1)),
}


def fit_correctives(arm):
    if 'ThenarBulge' in arm.data.bones:
        return
    bpy.context.view_layer.objects.active = arm
    arm.select_set(True)
    bpy.ops.object.mode_set(mode='EDIT')
    try:
        bones = arm.data.edit_bones
        for name, (parent, _) in CORRECTIVES.items():
            source = bones[parent]
            helper = bones.new(name)
            helper.parent = source
            helper.head = source.head.copy()
            helper.tail = source.head + .35*(source.tail-source.head)
            helper.roll = source.roll
    finally:
        bpy.ops.object.mode_set(mode='OBJECT')
    local = arm.data.bones['SupportHand'].matrix_local.inverted() @ arm.matrix_world.inverted()
    for obj in bpy.context.scene.objects:
        if obj.type != 'MESH' or not any(m.type=='ARMATURE' and m.object==arm for m in obj.modifiers):
            continue
        frame = local @ obj.matrix_world
        for name,(parent,_) in CORRECTIVES.items():
            source = obj.vertex_groups.get(parent)
            if source is None:
                continue
            group = None
            for v in obj.data.vertices:
                weight = next((g.weight for g in v.groups if g.group == source.index),0)
                if weight < .04 or len(v.groups) >= 4:
                    continue
                x,y,z = (frame @ v.co)*1000
                if name == 'ThenarBulge':
                    amount = bell((x+47)/18,(y-46)/18)*ramp(25,10,z)
                elif name == 'DorsalArch':
                    amount = bell(x/31,(y-63)/23)*ramp(3,-11,z)
                else:
                    amount = bell((y-11+.22*x)/6.5, (x+6)/24)*ramp(6,-6,z)
                part = weight*amount*.96
                if part < .002:
                    continue
                if group is None:
                    group = obj.vertex_groups.new(name=name)
                source.add([v.index], weight-part, 'REPLACE')
                group.add([v.index], part, 'REPLACE')


def displacement(name, pressure, curl):
    load = .82*pressure+.33*curl if name == 'WristGather' else pressure+.48*curl
    return Vector(CORRECTIVES[name][1]) * (.001*load)


def bind_yoke(arm):
    """Attach the padded panel to the finished, deforming knit beneath it.

    The lower hem was crossing the raised palm when its weights came from
    the original, flatter glove. Sample the actual supporting triangle after
    assigning the palm joints, retaining the four strongest skin influences.
    """
    shell = bpy.data.objects['L_GloveAndForearm']
    panel = bpy.data.objects['Dorsal reinforcement']
    if panel.get('fittedYoke'):
        return
    frame = arm.data.bones['SupportHand'].matrix_local.inverted() @ arm.matrix_world.inverted()
    to_wrist = frame @ shell.matrix_world
    coords = [(to_wrist @ v.co)*1000 for v in shell.data.vertices]
    shell.data.calc_loop_triangles()
    triangles = [tuple(t.vertices) for t in shell.data.loop_triangles]
    surface = BVHTree.FromPolygons(coords, triangles, all_triangles=True)
    to_wrist = frame @ panel.matrix_world
    inverse = to_wrist.inverted()
    axes = [Vector(v) for v in ((1,0,0),(0,1,0),(0,0,1))]
    for vertex in panel.data.vertices:
        x,y,z = (to_wrist @ vertex.co)*1000
        p,_,index,_ = surface.ray_cast(Vector((x,y,-70)), Vector((0,0,1)), 95)
        if p is None:
            continue
        tri = triangles[index]
        bary = barycentric_transform(p, *(coords[i] for i in tri), *axes)
        weights = {}
        for i,b in zip(tri,bary):
            for group in shell.data.vertices[i].groups:
                name = shell.vertex_groups[group.group].name
                weights[name] = weights.get(name,0.) + max(b,0.)*group.weight
        if abs(sum(weights.values()) - 1.) > .001:
            raise RuntimeError('Insufficient glove weights under dorsal panel')
        strongest = sorted(weights.items(), key=lambda item: -item[1])[:4]
        total = sum(w for _,w in strongest)
        for i in [g.group for g in vertex.groups]:
            panel.vertex_groups[i].remove([vertex.index])
        for name,weight in strongest:
            group = panel.vertex_groups.get(name) or panel.vertex_groups.new(name=name)
            group.add([vertex.index], weight/total, 'REPLACE')
        # Preserve the rolled piping and quilted centre. The bottom of the
        # panel sits proud of the knit even on the most pronounced crease.
        thickness = max(.92, min(2.,p.z-z)) + .62*bell(x/21,(y-57)/19)
        vertex.co = inverse @ (Vector((x,y,p.z-thickness))*.001)
    panel.data.update()
    panel['fittedYoke'] = 1
