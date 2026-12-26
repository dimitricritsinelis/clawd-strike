"""Sculpted field gloves in rifle-space millimetres. Blender's +Y is character left."""
from math import cos, sin, tau
import bmesh
from mathutils import Vector
from wardrobe import PALETTE, PANELS, panel_uv


def _replace_mittens(mesh, obj, offset, rotation):
    # The source arms and captured prop formed one skin. Remove the mitten
    # volumes and remaining prop fragments before attaching the new cuffs.
    inverse = rotation.transposed()
    def inside(p):
        x, y, z = (inverse @ (p - offset)) * 1000
        if z < -148:
            return False
        if x > -216 and y < 32 and z < 130:
            return True
        if -345 < x < -250 and -33 < y < 45 and -134 < z < -70:
            return True
        if x > -35:
            # Cut across the forearm, preserving the rolled-up sleeve.
            return y < 85 and z > 10 or (x-5)*.69 - (y-103)*.58 + (z+71)*.43 > 0
        return (x > -355 and y < 68 and z < 59
                and (x+317)*.72 + (y+42)*.46 + (z+28)*.53 > 0)
    deleted = [v for v in mesh.verts if inside(v.co)]
    bmesh.ops.delete(mesh, geom=deleted, context='VERTS')
    # Seal the slit left by the captured prop in the lower mask and finish
    # the forearm ends inside the cuffs. These surfaces use the same cloth
    # swatch, so no donor texture is stretched across a patch.
    uv = mesh.loops.layers.uv.active
    skin = mesh.verts.layers.deform.active
    chart = lambda v: (inverse @ (v.co-offset))*1000
    boundaries = [e for e in mesh.edges if e.is_boundary and
                  all(chart(v).x > -465 and -180 < chart(v).z < 225 for v in e.verts)]
    for v in set(v for e in boundaries for v in e.verts):
        x, y, z = chart(v)
        if y < -10 and z < 2 and x < -240:
            center = Vector((-325,-52,-40))
            axis = Vector((.72,.46,.53)).normalized()
            radial = chart(v)-center
            radial -= axis*radial.dot(axis)
            v.co = rotation @ ((center + radial.normalized()*37)*.001)+offset
        if x > -105:
            axis = Vector((.69, -.58, .43)).normalized()
            center = Vector((6, 102, -71))
            radial = chart(v)-center
            radial -= axis*radial.dot(axis)
            v.co = rotation @ ((center+radial.normalized()*35)*.001)+offset
    # The face mask was welded to the removed stock. Follow the boundary
    # via adjacent face loops (including pinched seams) so the resulting
    # cloth has no open silhouette on either detail level.
    seen = set()
    rings = []
    for edge in boundaries:
        if edge in seen:
            continue
        first = current = edge.link_loops[0]
        ring = []
        while current.edge not in seen:
            ring.append(current)
            seen.add(current.edge)
            current = current.link_loop_next
            while not current.edge.is_boundary:
                current = current.link_loop_radial_next.link_loop_next
        if current == first:
            rings.append(ring)
    for ring in rings:
        coords = [chart(lp.vert) for lp in ring]
        middle = sum(coords, Vector()) / len(ring)
        mask = middle.z > 0
        # The trigger wrist overlaps the cheek in rifle space. Bind each
        # opening as a ring so a cuff vertex cannot follow the mask.
        joint = 'Chest' if mask else ('Hand_L' if middle.x > -145 else 'Hand_R')
        for lp in ring:
            lp.vert[skin].clear()
            lp.vert[skin][obj.vertex_groups[joint].index] = 1.
        if mask:
            # Draw the sawtooth cut into the balaclava at cheek height.
            for _ in range(3):
                coords = [p.lerp((coords[i-1]+coords[(i+1)%len(coords)])*.5,
                                 .65 if p.z < 127 else .08) for i,p in enumerate(coords)]
            for lp,p in zip(ring,coords):
                lp.vert.co = rotation @ (p*.001) + offset
            middle = Vector((-318,71,32))
        hub = mesh.verts.new(rotation @ (middle*.001)+offset)
        hub[skin][obj.vertex_groups[joint].index] = 1.
        u,v = PALETTE['rubber']
        for lp in ring:
            face = mesh.faces.new((lp.link_loop_next.vert,lp.vert,hub))
            face.smooth = True
            for corner,(a,b) in zip(face.loops,[(0,0),(.002,.002),(.002,0)]):
                corner[uv].uv = (u+a,v+b)

    # Wrap the cheek opening with a curved, bound cloth panel. Fit inside
    # the hood and below the eyes, tapering under the jaw into the collar.
    prev = []
    count = 9 if obj.name == 'Raider_High' else 5
    for i,(x,y,z,r) in enumerate([(-361,74,-84,76),(-305,69,-32,75),(-270,61,10,70),
                                 (-237,55,57,68),(-242,55,66,68),
                                 (-242,58,108,66)]):
        row = []
        for j in range(count+1):
            angle = 3.32*(j/count-.5)
            fold = (3 if i == 3 else -1) * cos(angle)
            point = Vector((x - 73*(1-cos(angle)) + fold, y+r*sin(angle),z-11*(1-cos(angle))))
            vertex = mesh.verts.new(rotation @ (point*.001)+offset)
            vertex[skin][obj.vertex_groups['Chest'].index] = 1.
            row.append(vertex)
        if prev:
            for j in range(count):
                face = mesh.faces.new((prev[j],prev[j+1],row[j+1],row[j]))
                face.smooth = True
                for lp,(a,b) in zip(face.loops,[(0,0),(1,0),(1,1),(0,1)]):
                    lp[uv].uv = panel_uv('mask', (j+a)/count, (i-1+b)/5)
        prev = row
    return {lp.vert for ring in rings for lp in ring}


def _blend_sleeves(mesh, obj, pinned):
    # The posed donor's sleeves join the vest at the armpits. Smooth the
    # joint transitions along the cloth before adding the rigid gloves.
    skin = mesh.verts.layers.deform.active
    arms = {g.index for g in obj.vertex_groups if g.name.startswith(('UpperArm', 'Forearm', 'Shoulder', 'Hand'))}
    sleeves = {v for v in mesh.verts if arms.intersection(v[skin].keys())}
    # Include one surrounding row so the envelope cannot stop abruptly at
    # a vest seam. Keep the cuff ends rigidly seated in the gloves.
    border = {edge.other_vert(v) for v in sleeves for edge in v.link_edges}
    vertices = (sleeves | border) - pinned
    for _ in range(12):
        updates = {}
        for v in vertices:
            weights = dict(v[skin].items())
            for edge in v.link_edges:
                for group, value in edge.other_vert(v)[skin].items():
                    weights[group] = weights.get(group, 0) + value/len(v.link_edges)
            updates[v] = sorted(weights.items(), key=lambda item: -item[1])[:4]
        for v, weights in updates.items():
            v[skin].clear()
            total = sum(w for _, w in weights)
            for group, weight in weights:
                v[skin][group] = weight/total


def _gloves(obj, detailed, offset, rotation):
    mesh = bmesh.new()
    mesh.from_mesh(obj.data)
    count = lambda: sum(len(f.verts)-2 for f in mesh.faces)
    before = count()
    pinned = _replace_mittens(mesh, obj, offset, rotation)
    _blend_sleeves(mesh, obj, pinned)
    uv = mesh.loops.layers.uv.active
    skin = mesh.verts.layers.deform.active
    created = []
    releases = {'L': {}, 'R': {}}
    def surface(vertices, name, coords):
        face = mesh.faces.new(vertices)
        face.smooth = True
        created.append(face)
        for lp, (s,t) in zip(face.loops,coords):
            if name in PANELS:
                lp[uv].uv = panel_uv(name, s, t)
            else:
                u, v = PALETTE[name]
                lp[uv].uv = (u + .009*(s-.5), v + .009*(t-.5))

    def loft(side, rings, axis, n, material='glove', profile=1., palm=False, released=None):
        # Parallel cross-sections retain each finger's thickness around
        # the trigger guard and handguard. Keep wrist and palm seamless.
        bone = obj.vertex_groups['Hand_'+side].index
        centers = [Vector(p[:3]) for p in rings]
        previous = []
        for i, ring in enumerate(rings):
            tangent = (centers[min(i+1,len(rings)-1)]-centers[max(0,i-1)]).normalized()
            if released:
                direction = released[min(i+1,len(rings)-1)] - released[max(0,i-1)]
                turn = tangent.rotation_difference(direction.normalized())
            b = tangent.cross(Vector(axis)).normalized()
            a = b.cross(tangent)
            r, h = ring[3:5]
            points = []
            for j in range(n):
                angle = tau*j/n
                c, s = cos(angle), sin(angle)
                delta = a*(r*c*max(.0001,abs(c))**(profile-1)) + b*(h*s*max(.0001,abs(s))**(profile-1))
                pt = mesh.verts.new(rotation @ ((centers[i]+delta)*.001) + offset)
                pt[skin][bone] = 1.
                if released:
                    releases[side][tuple(pt.co)] = rotation @ ((released[i] + turn @ delta)*.001) + offset
                points.append(pt)
            if previous:
                for j in range(n):
                    k=(j+1)%n
                    u0,u1 = j/n,(j+1)/n
                    t0,t1 = (i-1)/(len(rings)-1), i/(len(rings)-1)
                    tint = 'palm' if palm else material
                    if material == 'cuff' and ring[5] == 'khaki':
                        tint = 'khaki'
                    if palm and detailed:
                        if side == 'R' and 5 <= j <= 7 and 3 <= i <= 5:
                            tint = 'webbing' if i == 4 else 'welt'
                        if side == 'L' and j in (10,11,12) and 4 <= i <= 7:
                            tint = 'webbing' if i in (5,6) else 'welt'
                    surface((previous[j],previous[k],points[k],points[j]),tint,
                            ((u0,t0),(u1,t0),(u1,t1),(u0,t1)))
            if i in (0,len(rings)-1):
                cap = points if i else points[::-1]
                surface(cap,material,[(.5+.4*cos(tau*j/n), .5+.4*sin(tau*j/n)) for j in range(n)])
            previous = points

    def digit(side, marks, axis, radius, angles, fan=0):
        pts = [Vector(p) for p in marks]
        # Preserve segment length while uncurling. The trigger fingers flex
        # in the XY plane, the supporting fingers wrap upward in YZ.
        opened = [pts[0]]
        for a, b, angle in zip(pts[:-1], pts[1:], angles, strict=True):
            direction = (cos(angle),sin(angle),fan) if side == 'R' else (fan,-cos(angle),sin(angle))
            opened.append(opened[-1]+Vector(direction).normalized()*(b-a).length)
        normal = (pts[-1]-pts[-2]).normalized()
        rings = [(*p,radius*(1.18-.21*i/(len(pts)-1)),radius*(1.07-.17*i/(len(pts)-1)))
                 for i,p in enumerate(pts)]
        if detailed:
            rings.insert(4,(*pts[3].lerp(pts[4],.28),radius*.99,radius*.9))
            rings[2]=(*rings[2][:3],radius*1.02,radius*.94)
            rings.append((*(pts[-1]+normal*radius*.62),radius*.64,radius*.62))
            # Continuous goatskin over the flex joints. The necks at each
            # bend are narrower than the pads while retaining the grip.
            for j in (1,4,6):
                x,y,z,r,h = rings[j]
                rings[j] = (x,y,z,r*.93,h*.94)
            path = opened[:4]+[opened[3].lerp(opened[4],.28)]+opened[4:]
            path.append(path[-1]+(path[-1]-path[-2]).normalized()*radius*.62)
            loft(side,rings,axis,7,'finger',profile=.96,released=path)
        else:
            indices = (0,2,3,4,6,7) if len(rings)==8 else (0,2,3,4,6)
            loft(side,[rings[i] for i in indices],axis,4,'finger',released=[opened[i] for i in indices])
        return opened

    # Right hand, palm under the stock. The index finger follows the gap
    # in the guard. Three successively shorter digits wrap the sloped grip.
    palm = [(-344,-64,-54,31,34),(-331,-55,-43,49,46),(-305,-44,-31,44,44),
            (-278,-39,-23,35,42),(-245,-36,-18,27,42),(-223,-37,-18,20,43),
            (-195,-39,-19,20,43),(-179,-35,-17,14,34)]
    loft('R',palm if detailed else palm[::2]+palm[-1:],(0,1,0),13 if detailed else 6,profile=.77,palm=True)
    digit('R',[(-193,-40,7),(-168,-41,15),(-143,-37,20),(-123,-29,19),
               (-112,-16,16),(-108,-6,16),(-109,4,16)],(0,0,1),8.5,[-.07,0,.14,.37,.55,.76])
    for x,z,r,curl in [(-143,-13,10.6,0),(-151,-34,9.55,.12),(-162,-53,8.5,.22)]:
        digit('R',[(x-47,-43,z-4),(x-28,-43,z-2),(x-11,-30,z+2),(x-1,-15,z+2),
                   (x,1,z),(x-5,17,z),(x-18,26,z+3),(x-35,27,z+6)],(0,0,1),r,
              [angle+curl for angle in [0,.12,.29,.55,.81,1.05,1.29]])
    digit('R',[(-269,-26,-14),(-248,-14,1),(-236,0,11),(-226,18,14),
               (-212,26,13),(-192,31,12),(-168,31,9)],(0,0,1),11.2,[.91,.76,.55,.39,.19,-.08],fan=.28)

    # Left palm cradles the fore-end. Index at the muzzle end, thumb on
    # the inside. Fingers tighten towards the smaller heel of the hand.
    palm = [(-1,107,-75,31,30),(2,104,-74,42,40),(22,88,-60,37,34),
            (45,66,-39,38,33),(70,46,-17,44,32),(92,29,-2,48,31),
            (104,14,8,47,28),(109,-3,15,44,23),(107,-13,19,38,14)]
    loft('L',palm if detailed else palm[::2],(1,1,0),13 if detailed else 6,profile=.84,palm=True)
    guards = []
    for x,z,r,curl in [(77,39,8.8,.16),(97,43,9.6,.09),(118,45,9.7,0),(139,46,9.2,-.04)]:
        opened = digit('L',[(x-10,18,2),(x-5,4,6),(x-1,-13,14),(x,-24,28),
                   (x,-30,z+1),(x+2,-32,z+16),(x+6,-31,z+30)],(1,0,0),r,
                   [angle+curl for angle in [.16,.26,.35,.44,.62,.85]])
        guards.append((x,z,opened))
    digit('L',[(57,66,-24),(60,53,-2),(64,42,19),(69,34,41),
               (78,34,57),(93,35,69),(110,35,80)],(0,1,0),12,[1.32,1.24,1.12,.94,.81,.72],fan=-.09)
    if detailed:
        # The closures stand a few millimetres proud of the tapered wrist.
        for side,origin,axis in [('R',(-325,-52,-40),(.72,.46,.53)),('L',(8,99,-70),(.69,-.58,.43))]:
            center, d = Vector(origin), Vector(axis).normalized()
            width=49 if side=='R' else 42
            loft(side,[(*(center+d*t),width+lift,width+lift,finish) for t,lift,finish in
                      [(-16,-4,'rubber'),(-14,1,'edge'),(-11,2,'plate'),(-9,2,'khaki'),
                       (8,2,'glove'),(10,2,'khaki'),(13,1,'plate'),(15,-5,'rubber')]],
                 (0,1,0),12,'cuff')
        # Protective pads over the knuckle line.
        for i in range(4):
            z = -49+19*i
            loft('R',[(x+4*i,-56+h,z+(.07*(x+220)),r,w) for x,h,r,w in
                      [(-222,6,5,3),(-211,0,8,7),(-194,0,8,8),(-182,3,5,4)]], (0,0,1),7,'guard',.83)

        # Moulded flex guards distinguish proximal and distal phalanges.
        for x,z,opened in guards:
            rings = [(x,-37,z+2,5.8,2),(x+1,-40,z+6,7.3,3.8),
                     (x+2,-41,z+13,6.8,3.4),(x+3,-40,z+17,4,2)]
            joint = Vector((x,-30,z+1))
            turn = Vector((2,-2,15)).rotation_difference(opened[5]-opened[4])
            path = [opened[4]+turn @ (Vector(ring[:3])-joint) for ring in rings]
            loft('L',rings,(1,0,0),6,'guard',.8,released=path)

    bmesh.ops.recalc_face_normals(mesh,faces=created)
    print('Glove triangle delta',obj.name,count()-before)
    mesh.to_mesh(obj.data)
    mesh.free()
    obj.data.update()
    return releases


def finish_grip(hero, body, weapon_offset, weapon_rotation):
    return [(obj, _gloves(obj, obj == hero, weapon_offset, weapon_rotation)) for obj in [hero, body]]


def add_release_shapes(gloves):
    # Add the sparse finger targets only after surface fitting has finalized
    # vertex order. The fitted surface deliberately skips glove trim.
    for obj, targets in gloves:
        obj.shape_key_add(name='Basis')
        for side, positions in targets.items():
            key = obj.shape_key_add(name='Release_'+side, from_mix=False)
            key.value = 0.
            for vertex in obj.data.vertices:
                point = positions.pop(tuple(vertex.co), None)
                if point is not None:
                    key.data[vertex.index].co = point
            assert not positions, (obj.name, side, 'missing glove vertices', len(positions))
