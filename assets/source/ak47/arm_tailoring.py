"""Tailor the right glove and both sleeves after baking hand motion.

The source has straight +Y arm bones with the wrist at the origin. Distances
below are in millimetres up the arm from that wrist. Keep the fitted cuff on
the distal bone and distribute roll through the sleeve with ordinary glTF
joints. Blender's preserve-volume modifier would be lost in the GLB.
"""
import json
import math
from bisect import bisect_right

import bpy
from mathutils import Quaternion, Vector


# Spend the sample budget on the gathered cloth near the camera. Explicit
# rings at each roll joint also keep the stitch lines on the animated surface.
RINGS = ([55, 56, 57, 58, 59.5, 62, 66, 69, 70.5, 71.5, 72, 73]
         + list(range(76, 170, 3)) + list(range(175, 218, 6))
         + list(range(225, 307, 9)) + [314, 328, 345, 365, 386, 410, 438, 470, 504, 541, 581])
SIDES = 56
ROLL = (58, 82, 103, 124, 145, 166, 187, 211)
BEND = (211, 225, 243, 252, 261, 270, 288, 306)
# +X across, +Z toward the palm. Both arms use the left sleeve's atlas.
SEAM = 1.329


def smooth(start, end, x):
    u = max(0., min(1., (x-start)/(end-start)))
    return u*u*(3-2*u)


def sleeve_point(s, angle):
    # A tapered wrist, the broad muscle belly below the elbow, a narrower
    # elbow and the upper arm. Leave ease for the fabric over the muscle.
    c, z = math.cos(angle), math.sin(angle)
    hem = smooth(55, 66, s)
    forearm = smooth(70, 197, s)
    elbow = smooth(191, 263, s)
    upper = smooth(252, 436, s)
    rx = 29.4 + 6.9*hem + 10.6*forearm - 3.7*elbow + 11.5*upper
    rz = 22.7 + 9.2*hem + 11.6*forearm - 3.1*elbow + 9.3*upper
    # Each fold tapers to a dart. Offset the trough from the ridge and vary
    # the bias on the two panels so there are no concentric rings of fabric.
    folds = 1.35*math.sin(3*angle+s*.012) + .8*math.cos(5*angle-s*.009)
    for height, centre, span, bias, width, lift in (
            (65, -2.5, 1.0, 8, 4, 4.1), (82, -1.31, .77, -22, 6, 4.2),
            (88, -2.7, .83, -27, 7, 5.4), (119, -1.77, .69, 31, 10, 5.1),
            (142, -2.9, .92, -12, 10, 3.6), (72, .57, 1.10, 12, 5, 4.8),
            (99, .25, .79, -29, 7, 4.85), (125, 1.35, 1.2, 23, 10, 4.5),
            (159, .4, 1.02, -24, 10, 3.1), (187, -2.4, 1.1, 24, 14, 3.2),
            (226, -.5, 1.2, 22, 13, 4.5), (246, 2.1, 1.2, -21, 12, 4.1),
            (281, -2.9, 1.2, 30, 17, 4.5), (338, .4, 1.45, -33, 23, 4.3)):
        a = angle-centre
        envelope = math.exp(2.5*(math.cos(a)-1)/(span*span))
        # Broad ridges turn sharply near the stitching but diffuse in
        # the centre of the panel. Keep the edge from looking corrugated.
        bias_fold = 3*math.sin(2*a) + 2*math.cos(3*a+height*.08)
        t = (s-height-bias*math.sin(a)-bias_fold)/(width*(1+.19*math.sin(a)))
        folds += lift*envelope*(math.exp(-t*t)-.58*math.exp(-((t+.98)/.69)**2))
    folds *= smooth(57, 65, s)
    # The seam creases under tension and rolls up into a raised edge. Let
    # cloth stand away from the wrist, then relax toward the elbow.
    seam_angle = SEAM + math.tau*22.5/SIDES
    a = math.sin((angle-seam_angle)/2)*2
    seam = 1.15*math.exp(-(a/.080)**2)-1.3*math.exp(-((a+.16)/.083)**2)
    gather = (2.7+1.9*math.cos(3*angle+.6))*math.exp(-((s-82)/32)**2)
    for centre, height, lean, width, lift in (
        (-2.49,84,21,7,6.4), (-2.09,100,-24,7,5.4),
        (-2.28,131,30,8,6.1), (-2.35,164,26,10,5.7),
        (1.93,78,25,6,6.5), (1.38,106,-28,7,7.2), (1.18,149,-32,10,5.5)):
        da = angle-centre
        x = (s-height-lean*math.sin(da)+4*math.cos(3*da))/width
        w = math.exp(6*(math.cos(da)-1))
        gather += lift*w*(math.exp(-x*x)-.75*math.exp(-((x-1.16)/.71)**2))
    folds += smooth(58,72,s)*(gather*.77+seam*smooth(330,175,s))
    return Vector(((rx+folds)*c-1.35-1.9*forearm, -s, (rz+folds)*z-1.05+1.8*forearm))


def cuff_rim(cuff, mirror):
    # Match the actual open edge, including the asymmetry and tilt of the
    # wrist. Split its longest spans without changing the boundary polygon.
    rim = [Vector((-v.co.x if mirror else v.co.x, v.co.y, v.co.z))*1000
           for v in cuff.data.vertices if v.co.y < -.0545]
    if len(rim) != 44:
        raise RuntimeError(f'Unexpected {cuff.name} rim: {len(rim)} vertices')
    rim.sort(key=lambda p: (math.atan2((p.z+1.05)/24, (p.x+1.35)/32)-SEAM) % math.tau)
    while len(rim) < SIDES:
        i = max(range(len(rim)), key=lambda k: (rim[k]-rim[k-1]).length_squared)
        rim.insert(i, rim[i].lerp(rim[i-1], .5))
    # Align the loop to the fabric grain without introducing a twist.
    grain = [sleeve_point(70, SEAM+math.tau*k/SIDES) for k in range(SIDES)]
    shift = min(range(SIDES), key=lambda i: sum(
        (rim[(k+i) % SIDES]-p).length_squared for k,p in enumerate(grain)))
    return rim[shift:]+rim[:shift]


def gathered_point(s, angle, edge):
    if s == RINGS[0]:
        return edge
    target = sleeve_point(s, angle)
    if s >= 88:
        return target
    # A flat cinch fitted to the rolled glove binding. Use the existing rings
    # for both turned edges so the fabric never separates from the strap.
    c, z = math.cos(angle), math.sin(angle)
    p = Vector((edge.x,-s,edge.z)).lerp(Vector((34*c-1.35,-s,27*z-1.05)), smooth(55,65,s))
    rim = smooth(55,57,s)*smooth(73,71.5,s)
    welt = math.exp(-((s-57)/1.2)**2) + math.exp(-((s-71)/1.15)**2)
    # The reinforced end of the webbing overlaps the palm side at column 51.
    tab = smooth(.43,.24,abs(angle-SEAM-math.tau*51/SIDES))*smooth(56,58,s)*smooth(72,70,s)
    # Broad asymmetric gathers start behind the cinch and open into darts.
    crest = 79. + 3.2*math.sin(2*angle+.45) + 1.9*math.cos(5*angle)
    dart = math.cos(7*angle + .8*math.sin(3*angle) + .09*(s-73))
    gathers = (5.4 + 1.6*dart)*math.exp(-((s-crest)/4.3)**2)
    p += Vector((c,0,z))*(2.35*rim+.55*welt+1.3*tab+gathers*smooth(73,77,s))
    return p.lerp(target, smooth(73,88,s))


def install_mesh(ob, points, faces, uv_name, uv, mirror):
    # Reuse the objects, materials and armature modifiers. Mirror winding and
    # texture corners together so the same fabric weave runs along each arm.
    me = ob.data
    me.clear_geometry()
    if mirror:
        points = [Vector((-p.x, p.y, p.z)) for p in points]
        faces = [f[::-1] for f in faces]
        uv = [corners[::-1] for corners in uv]
    me.from_pydata([p*.001 for p in points], [], faces)
    me.polygons.foreach_set('use_smooth', [True]*len(faces))
    layer = me.uv_layers.new(name=uv_name)
    layer.data.foreach_set('uv', [value for face in uv for corner in face for value in corner])
    me.update()


def cloth(ob, cuff, mirror):
    rim = cuff_rim(cuff, mirror)
    points, faces, uv = [], [], []
    for j, s in enumerate(RINGS):
        for k in range(SIDES):
            points.append(gathered_point(s, SEAM+math.tau*k/SIDES, rim[k]))
            if j:
                i = (j-1)*SIDES+k
                other = (j-1)*SIDES+(k+1) % SIDES
                faces.append((i, other, other+SIDES, i+SIDES))
                uv.append(tuple(cloth_uv(row, col, s <= 73) for row, col in (
                    (j-1,k), (j-1,k+1), (j,k+1), (j,k))))
    install_mesh(ob, points, faces, 'BakeUV', uv, mirror)
    return points


def cloth_uv(row, col, band):
    # The original cylindrical bake in glove_finish.py grows with the arm.
    # Stay inside its packed, nonrectangular boundary after reshaping.
    s = RINGS[row]
    # The unoccupied half of this atlas gives the cinch ten texels per mm.
    # The adjacent ripstop panel retains the original cylindrical UVs.
    if band:
        return (.56+(s-55)*.005, .96-.92*col/SIDES)
    r = 26.5 + 5*smooth(55,150,s) + 6*smooth(150,220,s) + 3*smooth(250,340,s)
    return (.012 + (math.tau*col/SIDES)*r/539.5, .012 + (s-55)/539.5)


def topstitch(ob, points, column, mirror):
    # Sew along a real edge of the cloth grid. Interpolate the two endpoints
    # of that edge, even where a dart pulls the cloth away from a cylinder.
    verts, faces, uv = [], [], []
    for j, (a,b) in enumerate(zip(RINGS, RINGS[1:])):
        if a < 73 or a > 400:
            continue
        start, end = points[j*SIDES+column], points[(j+1)*SIDES+column]
        across = (points[j*SIDES+column+1]-points[j*SIDES+column-1]).normalized()
        normal = across.cross(end-start).normalized()
        count = max(1, round((end-start).length/3.65))
        for i in range(count):
            base = len(verts)
            for u, height in ((.10,.02),(.42,.16),(.75,.02)):
                p = start.lerp(end, (i+u)/count) + normal*height
                verts.extend((p-across*.21, p+normal*.16, p+across*.21))
            for k in (0,1,3,4):
                t = base+k
                faces.append((t,t+1,t+4,t+3))
                uv.append(((0,0),(1,0),(1,1),(0,1)))
    install_mesh(ob, verts, faces, 'DetailUV', uv, mirror)


def fit_cuff(ob, lining):
    # Keep the rolled binding, rib knit and saddle stitches together. Tuck
    # only the unseen end of the underlying glove into the overlapping hem.
    version = ob.data.get('tailored_cuff', 0)
    if version == 3:
        return
    for vertex in ob.data.vertices:
        p = vertex.co
        s = -p.y*1000
        # The rolled trim overhangs the open cuff by a fraction of a mm,
        # visible as daylight during the magazine turn. Carry the elastic
        # underneath it while preserving the stitched edge and sleeve rim.
        if s < 40 and ob.name.endswith('Bound wrist cuff'):
            p.y += .001
        if version == 2 or s < 35:
            continue
        if version == 1:
            scale = 1.
        elif lining:
            scale = 1-.155*smooth(35,52,s)
        else:
            scale = 1.035 + .046*smooth(36,54,s) + .029*math.sin(math.pi*smooth(36,54,s))
        # Break up the rigid cylindrical binding. Pinch the elastic where
        # the stitched outer rim presses in, with more ease above it.
        angle = math.atan2(p.z,p.x)
        roll = s - 46.5 - 1.4*math.sin(2*angle+.4)
        scale *= 1 + smooth(35,40,s)*(
            .059*math.exp(-(roll/4.7)**2) - .031*math.exp(-((s-52)/2.1)**2)
            + .019*math.cos(4*angle+.18*s))
        p.x *= scale
        p.z *= scale
    ob.data.update()
    ob.data['tailored_cuff'] = 3


def fit_closure(arm, mirror):
    # The original glove strap overhangs the wrist at both ends. Set its
    # underside into the knit and turn the two stitched ends in together.
    if arm.get('fittedClosure'):
        return
    for ob in arm.children_recursive:
        if ob.type != 'MESH' or 'closure' not in ob.name.lower():
            continue
        for vertex in ob.data.vertices:
            p = vertex.co
            a = math.atan2(p.z, -p.x if mirror else p.x)
            end = smooth(.32, -.16, a) + smooth(1.64, 2.04, a)
            p -= Vector((p.x, 0., p.z)).normalized() * (.0011 + .00155*end)
        ob.data.update()
    arm['fittedClosure'] = True


def glove_band(cuff, mirror):
    # The original UVs share a patch of the glove which stretches the
    # elastic on the thumb side. Fit the full loop into a free atlas strip.
    mesh = cuff.data
    uv = mesh.uv_layers['UVMap'].data
    for face in mesh.polygons:
        pts = [mesh.vertices[i].co for i in face.vertices]
        turns = [(math.atan2(p.z, -p.x if mirror else p.x)/math.tau) % 1 for p in pts]
        seam = max(turns)-min(turns) > .5
        for index,p,t in zip(face.loop_indices,pts,turns):
            if seam and t < .5:
                t += 1
            uv[index].uv = (.8 - 5*(p.y+.045), .96-.92*t)


def add_joints(arm, side):
    # Keep the anatomical chain untouched. Each helper is a sibling of its
    # source joint at the same pivot, carrying only a fraction of its rotation.
    upper, elbow, wrist = side+'_upper_arm.001', side+'_forearm', side+'_forearm.001'
    controls = [(ROLL[0],wrist)]
    helpers = {}
    for sections, source, label, end in ((ROLL, wrist, 'roll', elbow), (BEND, elbow, 'bend', upper)):
        for i,s in enumerate(sections[1:-1], 1):
            name = f'{side}_sleeve_{label}_{i}'
            helpers[name] = (source, 1-(s-sections[0])/(sections[-1]-sections[0]))
            controls.append((s,name))
        controls.append((sections[-1],end))
    if any(name not in arm.data.bones for name in helpers):
        bpy.ops.object.select_all(action='DESELECT')
        bpy.context.view_layer.objects.active = arm
        arm.select_set(True)
        bpy.ops.object.mode_set(mode='EDIT')
        bones = arm.data.edit_bones
        for name, (target, _) in helpers.items():
            original = bones[target]
            bone = bones.get(name) or bones.new(name)
            bone.head, bone.tail = original.head, original.head + Vector((0,.018,0))
            bone.parent = original.parent
        bpy.ops.object.mode_set(mode='OBJECT')
    for name in helpers:
        arm.pose.bones[name].rotation_mode = 'QUATERNION'
    for track in arm.animation_data.nla_tracks:
        for strip in track.strips:
            action = strip.action
            curves = action.layers[0].strips[0].channelbag(strip.action_slot).fcurves
            samples = {}
            for name,(target,weight) in helpers.items():
                if target not in samples:
                    path = f'pose.bones["{target}"].rotation_quaternion'
                    input_curves = [curves.find(path,index=k) for k in range(4)]
                    angles = []
                    for frame in range(round(action.frame_range[0]), round(action.frame_range[1])+1):
                        q = Quaternion([c.evaluate(frame) for c in input_curves]).normalized()
                        if (angles and angles[-1][1].dot(q)<0) or (not angles and q.w<0):
                            q.negate()
                        angles.append((frame,q))
                    samples[target] = angles
                path = f'pose.bones["{name}"].rotation_quaternion'
                # The cuff holds the cloth while the wrist rolls. Let the bias
                # pleats gather below it, taking up the slack at peak twist.
                keys = []
                for f,q in samples[target]:
                    part = weight
                    if target == wrist:
                        part += .062*math.sin(weight*math.tau)*smooth(.25,1.25,q.angle)
                    keys.append((f,Quaternion(q.axis, q.angle*part)))
                for k in range(4):
                    previous = curves.find(path,index=k)
                    if previous:
                        curves.remove(previous)
                    fc = curves.new(path,index=k)
                    fc.keyframe_points.add(len(keys))
                    for key,(frame,q) in zip(fc.keyframe_points,keys):
                        key.co = (frame,q[k])
                        key.interpolation = 'LINEAR'
                    fc.update()
    return controls


def bind_cloth(ob, controls):
    ob.vertex_groups.clear()
    distances = [d for d,_ in controls]
    groups = [ob.vertex_groups.new(name=n) for _,n in controls]
    for v in ob.data.vertices:
        s = -v.co.y*1000
        i = bisect_right(distances,s)
        if i==0 or i==len(groups):
            groups[0 if i==0 else -1].add([v.index],1.,'REPLACE')
        else:
            w = (s-distances[i-1])/(distances[i]-distances[i-1])
            groups[i-1].add([v.index],1-w,'REPLACE')
            groups[i].add([v.index],w,'REPLACE')


def fit_right_fingers(arm):
    """Tailor the exposed fingers of the mirrored glove for a closed hand.

    The centres of the pads stay on the contact plane. The fabric loosens
    behind each distal joint, then tapers into a rounded fingertip. Work in
    each distal bone's local rest space so no active action is required.
    """
    if arm.get('fittedFingerCaps'):
        return
    pattern = {}
    for name, offset in (
        ('f_middle', (8.8,3.6,1.1)), ('f_ring', (7.2,5.3,1.95)),
        ('f_pinky', (5.3,4.6,1.35)), ('thumb', (0.,1.2,0.)),
    ):
        bone = arm.data.bones['R_'+name+'.03']
        rot = bone.matrix_local.to_3x3()
        pattern['R_'+name] = (bone.head_local*1000, rot, rot.transposed(), bone.length*1000, Vector(offset))

    for ob in arm.children_recursive:
        if ob.type!='MESH' or not any(m.type=='ARMATURE' and m.object==arm for m in ob.modifiers):
            continue
        transform = arm.matrix_world.inverted() @ ob.matrix_world
        inverse = transform.inverted()
        stitching = ob.name.startswith('R_Palm overlay stitching')
        welt = ob.name.endswith('rolled seam')
        for vertex in ob.data.vertices:
            group = max(vertex.groups,key=lambda g:g.weight)
            digit = ob.vertex_groups[group.group].name.partition('.')[0]
            if digit not in pattern:
                continue
            origin,rot,inv,length,offset = pattern[digit]
            p = (transform @ vertex.co)*1000
            x,y,z = inv @ (p-origin)
            if y < -26:
                continue
            cap = smooth(-3,length*.90,y)
            back = smooth(4,-4,z)
            joint = math.exp(-((y+2+.16*x)/5.8)**2)
            crease = math.exp(-((y-4+.18*x)/2.2)**2)
            delta = offset*cap
            if digit == 'R_thumb':
                # A curved knuckle with a flattened thumb tip and short
                # compression folds where the binding turns the corner.
                fold = math.exp(-((y-6+.23*z-.19*x)/2.2)**2)
                delta.x += .11*x*(joint-.75*fold-cap*.86)*smooth(-3,6,x)
                delta.z += back*(1.15*cap - 1.8*joint+1.0*crease+.45*fold)
                if stitching:
                    delta.z += .26*back
            else:
                # Taper into the tip with a short sweep at the first crease.
                delta.x += 1.3*math.sin(math.pi*cap)*smooth(7,1,z)
                delta.x -= .15*x*cap*smooth(6,-1,z)
                # Two divergent folds running into the outer knuckle.
                angle = y-8-.21*x+.26*z
                fold = math.exp(-(angle/2.1)**2) + .48*math.exp(-((angle-4-.3*z)/1.9)**2)
                swell = .11*math.exp(-((y+7)/9)**2) - .185*fold + .067*math.exp(-((angle-2.6)/3.)**2)
                delta.x += x*(.017*joint+.25*back*swell)
                delta.z += back*(.30*z*swell - .3*joint+.17*crease - .5*math.exp(-((y+13)/12)**2))
                # The shortest finger has the tightest bend. Keep the
                # cover smooth as it rolls across the side of the joint.
                if digit == 'R_f_pinky':
                    delta *= smooth(-7, 10, y)
                # The knit lining and its lower-resolution suede pattern
                # bend differently across the crease. Tuck just the covered
                # side of the lining under the thicker pad.
                if ob.name == 'R_GloveAndForearm' and digit != 'R_f_middle':
                    inset = smooth(1,-5,z)*math.exp(-((y-1)/10)**2)
                    delta.z += 2.1*inset
                    delta.x -= .19*x*inset
                if digit == 'R_f_middle':
                    # The sharp outside tip of the welt follows the same
                    # rounded profile as the seam across the knuckle.
                    dart = smooth(-4,-10,x)*math.exp(-((y+.4)/6.8)**2)
                    if ob.name == 'R_GloveAndForearm':
                        delta.x += 1.5*dart
                        delta.z += 1.15*dart
                    else:
                        delta.x += 2.75*dart
                        delta.z += 1.5*dart
                # Seat the trim on the padded shell where the original
                # mirrored stitches and welt floated above the bent joint.
                if stitching or welt:
                    saddle = math.exp(-((x+7)/6)**2-((y-1.6)/6)**2)
                    delta.z += (2.4 if stitching else 1.2)*saddle
                    delta.x += (2.2 if stitching else .85)*saddle
                    if stitching:
                        delta.z += 1.25*back*joint
                        delta.x -= 1.5*joint*smooth(6,10,x)
            p += rot @ delta*smooth(-26,-10,y)
            vertex.co = inverse @ (p*.001)
        ob.data.update()
    arm['fittedFingerCaps'] = True


def tailor_arms(L, R):
    """Rebuild both sleeves after the idle/reload actions have been authored."""
    scene = bpy.context.scene
    frame = scene.frame_current
    fit_right_fingers(R)
    report = json.loads(scene['gloveFinishReport'])
    for side, arm in [('L',L), ('R',R)]:
        prefix = 'R_' if side=='R' else ''
        controls = add_joints(arm, side)
        fit_cuff(bpy.data.objects[side+'_GloveAndForearm'], True)
        fit_closure(arm, side=='R')
        for name in ('Bound wrist cuff', 'Rolled cuff edge', 'Rolled cuff edge.001',
                     'Cuff saddle stitch', 'Cuff saddle stitch.001'):
            ob = bpy.data.objects[prefix+name]
            fit_cuff(ob, False)
            bind_cloth(ob, controls[:1])
        sleeve = bpy.data.objects[prefix+'Tailored ripstop sleeve']
        cuff = bpy.data.objects[prefix+'Bound wrist cuff']
        glove_band(cuff, side=='R')
        points = cloth(sleeve, cuff, side=='R')
        bind_cloth(sleeve, controls)
        for suffix, column in [('',22), ('.001',23)]:
            stitch = bpy.data.objects[prefix+'Sleeve double topstitch'+suffix]
            topstitch(stitch, points, column, side=='R')
            bind_cloth(stitch, controls)
        report['sleeveTriangles'][side] = sum(len(f.vertices)-2 for f in sleeve.data.polygons)
    report['armTriangles'] = sum(len(f.vertices)-2 for ob in scene.objects
        if ob.type=='MESH' and any(m.type=='ARMATURE' and m.object in (L,R) for m in ob.modifiers)
        for f in ob.data.polygons)
    scene['gloveFinishReport'] = json.dumps(report)
    scene.frame_set(frame)
    return report
