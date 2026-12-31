"""Final tailoring on a throwaway copy of the fitted, animated Blender rig.

Each sewn layer uses the same open-hand coordinates in millimetres. Preserve
the underside of each finger and the fitted pads used by the three weapons.
"""
import math

import bmesh
import bpy
import numpy as np
from mathutils import Vector
from mathutils.bvhtree import BVHTree
from mathutils.geometry import barycentric_transform


def smooth(a, b, x):
    t = min(1., max(0., (x-a)/(b-a)))
    return t*t*(3.-2.*t)


def bell(a, b=0.):
    return math.exp(-a*a-b*b)


def contour(p, thumb, fingers):
    x, y, z = p
    if -34 < y < 62:
        # The two wrist bones sit at different heights. Hollow out the waist
        # between them and the heel and gather the knit above the fastener.
        scale = smooth(-34, -18, y)*smooth(62, 38, y)
        bone = bell((x-27)/10, (y+2)/9) - .8*bell((x+29)/10, (y-5)/11)
        p.x += scale*(1.8*bone*bell(z/15) - .044*x*bell((y-13)/12))
        front = smooth(8, 22, z)
        fold = y + .28*x - .009*x*x
        gather = (1.2*bell((fold+2)/3.5) - .65*bell((fold-2)/2.8)
                  + .72*bell((fold-8+.15*x)/3.6))*bell((x+9)/21)
        # Paired pads with a soft oblique valley between the two. Stop short
        # of the bearing surface along the upper half of the hand.
        heel = (2.05*bell((x+20)/16, (y-31)/19)
                + 1.85*bell((x-21)/13, (y-22)/17)
                - .94*bell((x-6+.47*(y-26))/7, (y-29)/18))
        back = smooth(3, -14, z)
        tendon = (1.4*bell((x+12+.20*y)/6) + .94*bell((x-3-.15*y)/5)
                  - .63*bell((x+5)/6))*bell((y-17)/30)
        p.z += scale*(front*(gather+heel) - back*(tendon+.69*gather))
    if x < -46 and 24 < y < 118:
        # Round the outside of the proximal and distal thumb segments. Both
        # ends of the pressure ribs turn down into the crease at the hinge.
        a, b, c = thumb @ (Vector((x,y,z))*.001)*1000
        across = .88*a + .48*c + 4.
        along = b + .25*c - .54*across
        side = smooth(-46,-57,x)*smooth(-3,-9,a)*smooth(45,34,b)*smooth(-22,-12,b)
        bend = .98*bell((along-18)/6) + .79*bell((along-4)/7) - .51*bell((along-11)/3.3)
        p += Vector((-.78, -.39, .47))*side*(bend+.85*bell((along-32)/8))
    if y > 102:
        # Give the bent fingers a rounded knuckle and a taper into the
        # second segment. Move the guard with it. Keep the sides at the
        # existing width so neighbouring fingers can close independently.
        for frame, axis, span in fingers:
            a, b, c = frame @ (Vector((x,y,z))*.001)*1000
            if not (-19 < b < span+11 and abs(a) < 10 and -21 < c < -2):
                continue
            weight = smooth(10,4,abs(a))*smooth(-2,-7,c)*smooth(-19,-11,b)*smooth(span+11,span+4,b)
            swell = 1.17*bell(b/7) + .83*bell((b-span)/6) - .36*bell((b-9)/4)
            p -= axis*(swell*weight)
    return p


def cuff_roll(mesh):
    """Add two rings to each broad span. Keep both stitched boundaries."""
    bm = bmesh.new()
    bm.from_mesh(mesh)
    edges = [e for e in bm.edges if abs(e.verts[0].co.y-e.verts[1].co.y) > .004]
    bmesh.ops.subdivide_edges(bm, edges=edges, cuts=2, use_grid_fill=True)
    for vertex in bm.verts:
        p = vertex.co
        s = -1000*p.y
        angle = math.atan2(p.z,p.x)
        h = s-44.6-1.05*math.sin(3*angle-.6)
        roll = (.97*bell(h/3.9) - .57*bell((h-5.7)/1.6)
                + .73*bell((h+5.4)/1.65) + .26*math.cos(9*angle+.12*h))
        p += Vector((p.x,0,p.z)).normalized()*(.001*roll*smooth(38,40,s)*smooth(52,50,s))
    bm.to_mesh(mesh)
    bm.free()
    mesh.update()


def round_tips(arm):
    """Refine the exposed suede on the three fingers around the pistol grip.

    The camera sees the far side of the curled tips during reload. The
    coarsest facets here span several millimetres. Split only those edges
    and leave the trigger, thumb and loaded pads in their authored poses.
    """
    joints = [arm.data.bones['R_f_'+name+'.03'].matrix_local.inverted()
              for name in ('middle','ring','pinky')]
    def cap(p):
        for frame in joints:
            a,b,c = (frame @ p)*1000
            if -11 < b < 34 and abs(a-.3*b) < 11 and -13 < c < 4:
                return a,b,c,frame
        return None

    overlay = bpy.data.objects['R_Palm heel suede overlay'].data
    bm = bmesh.new()
    bm.from_mesh(overlay)
    edges = [e for e in bm.edges if e.calc_length() > .0028 and all(cap(v.co) for v in e.verts)]
    bmesh.ops.subdivide_edges(bm, edges=edges, cuts=1, smooth=.62, use_grid_fill=True)
    bm.to_mesh(overlay)
    bm.free()
    for ob in arm.children_recursive:
        if ob.type != 'MESH' or ob.hide_render or not ('Palm' in ob.name or 'GloveAndForearm' in ob.name):
            continue
        for v in ob.data.vertices:
            tip = cap(v.co)
            if not tip:
                continue
            a,b,c,frame = tip
            fade = smooth(-11,-2,b)*smooth(4,-2,c)*smooth(11,6,abs(a-.3*b))*smooth(-13,-9,c)
            pad = 2.15*bell((b-15)/9) + 1.05*bell((b-2)/6) - .63*bell((b-7)/2.8)
            local = Vector((.7*bell((b-11)/10), -1.6*smooth(19,29,b), -pad))
            v.co += (frame.to_3x3().transposed() @ local)*(.001*fade)
        ob.data.update()


def dashes(mesh):
    """A connected island in the retained stitch mesh is one thread."""
    neighbours = [[] for v in mesh.vertices]
    for edge in mesh.edges:
        a,b = edge.vertices
        neighbours[a].append(b)
        neighbours[b].append(a)
    seen = set()
    for v in mesh.vertices:
        if v.index in seen:
            continue
        stack, dash = [v.index], []
        while stack:
            i = stack.pop()
            if i in seen:
                continue
            seen.add(i)
            dash.append(mesh.vertices[i])
            stack.extend(neighbours[i])
        yield dash


def stitch_support(ob):
    """Take contact and skin weights from the actual surface at the needle."""
    mesh = ob.data
    mesh.calc_loop_triangles()
    triangles = [tuple(tri.vertices) for tri in mesh.loop_triangles]
    surface = BVHTree.FromPolygons([v.co for v in mesh.vertices], triangles, all_triangles=True)
    axes = (Vector((1,0,0)), Vector((0,1,0)), Vector((0,0,1)))

    def bind(p):
        hit, normal, index, _ = surface.find_nearest(p)
        vertices = [mesh.vertices[i] for i in triangles[index]]
        bary = barycentric_transform(hit, *(v.co for v in vertices), *axes)
        weights = {}
        for vertex, fraction in zip(vertices, bary):
            for group in vertex.groups:
                name = ob.vertex_groups[group.group].name
                weights[name] = weights.get(name,0.) + max(fraction,0.)*group.weight
        strongest = sorted(weights.items(), key=lambda pair:-pair[1])[:4]
        total = sum(w for _,w in strongest)
        return hit,normal,[(name,w/total) for name,w in strongest if w > 0]
    return bind


def sew(objects, prefix, shell, target):
    """Replace round thread tubes with crowned, tapered strips per hand.

    Fit the long axis of each dash independently to keep the tight turns
    on the curved thumb seam. Transfer the skin at both ends of each dash.
    There are no new joints, UVs, texture fetches or material variants.
    """
    surface = BVHTree.FromPolygons([v.co for v in shell.data.vertices],
                                   [tuple(p.vertices) for p in shell.data.polygons])
    verts, faces, normals, bindings = [], [], [], []
    material = target.data.materials[0]
    supports = {name: stitch_support(bpy.data.objects[prefix+name]) for name in (
        'Palm heel suede overlay', 'Rolled cuff edge','Rolled cuff edge.001',
        'Raised tan closure pull tab','Raised tan wrist closure')}
    for ob in objects:
        if 'Palm' in ob.name:
            bind = supports['Palm heel suede overlay']
        elif 'Cuff' in ob.name:
            bind = supports['Rolled cuff edge.001' if ob.name.endswith('.001') else 'Rolled cuff edge']
        else:
            bind = supports['Raised tan closure pull tab' if 'pull tab' in ob.name else 'Raised tan wrist closure']
        for dash in dashes(ob.data):
            points = np.array([tuple(v.co) for v in dash])
            centre = points.mean(axis=0)
            offset = points-centre
            axis = np.linalg.eigh(offset.T @ offset)[1][:,-1]
            distances = offset @ axis
            origin, tangent = Vector(centre), Vector(axis)
            outward = (surface.find_nearest(origin)[1] if 'Palm' in ob.name
                       else Vector((origin.x,0,origin.z)).normalized())
            origin,normal,_ = bind(origin)
            if normal.dot(outward) < 0:
                normal.negate()
            normal = (normal+outward).normalized()
            across = normal.cross(tangent).normalized()
            normal = tangent.cross(across)
            start, end = distances.min(), distances.max()
            base = len(verts)
            # Bind the centreline. Snapping both sides of a stitch to the
            # nearest edge collapses it to a line around the narrow piping.
            for position, radius, lift in ((start,.154,-.02), ((start+end)/2,.251,.20), (end,.154,-.02)):
                centreline = origin + tangent*position
                hit,_,weights = bind(centreline)
                centreline += normal*((hit-centreline).dot(normal) + lift*.001)
                for side in (-1,1):
                    verts.append(centreline + across*(side*radius*.001))
                    normals.append((normal + across*(side*.68)).normalized())
                    bindings.append(weights)
            for i in (base,base+2):
                faces.append((i,i+2,i+3,i+1))
        ob.hide_render = ob != target
    mesh = bpy.data.meshes.new(target.name)
    target.data = mesh
    mesh.from_pydata(verts, [], faces, shade_flat=False)
    mesh.materials.append(material)
    mesh.normals_split_custom_set_from_vertices(normals)
    for i, weights in enumerate(bindings):
        for name, weight in weights:
            group = target.vertex_groups.get(name) or target.vertex_groups.new(name=name)
            group.add([i], weight, 'REPLACE')
    mesh.update()
    return len(faces)*2


def tailor():
    bones = bpy.data.objects['L_Armature'].data.bones
    thumb = bones['L_thumb.02'].matrix_local.inverted()
    fingers = []
    for digit in ['index','middle','ring','pinky']:
        joint = bones['L_f_'+digit+'.02']
        fingers.append((joint.matrix_local.inverted(), joint.matrix_local.to_3x3().col[2], joint.length*1000))
    count = 0
    for side, prefix, mirror in [('L','',1), ('R','R_',-1)]:
        arm = bpy.data.objects[side+'_Armature']
        cuff_roll(bpy.data.objects[prefix+'Bound wrist cuff'].data)
        if side == 'R':
            round_tips(arm)
        thread = []
        for ob in arm.children_recursive:
            if ob.type != 'MESH' or ob.hide_render:
                continue
            if 'topstitch' in ob.name:
                # The two sleeve rows now live on the surrounding ripstop.
                ob.hide_render = True
                continue
            if ob.data.materials[0].name == 'Waxed flax stitching':
                thread.append(ob)
            for v in ob.data.vertices:
                if v.co.y <= -.034:
                    continue
                p = v.co*1000
                p.x *= mirror
                p = contour(p,thumb,fingers)
                p.x *= mirror
                v.co = p*.001
            ob.data.update()
        count += sew(thread, prefix, bpy.data.objects[side+'_GloveAndForearm'],
                     bpy.data.objects[prefix+'Palm overlay stitching'])
    return count
