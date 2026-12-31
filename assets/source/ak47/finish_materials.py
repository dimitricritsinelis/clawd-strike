"""Final first-person texture pass, run once in the exporter's in-memory scene.

Work on the retained packed image buffers. Normal/roughness details stay on
the same UV islands as the colour. Refit the blue idle contact mask.
"""
import math

import bpy
from mathutils import Vector
from mathutils.bvhtree import BVHTree
import numpy as np


def read(name, size=2048):
    image = bpy.data.images[name]
    if tuple(image.size) != (size, size):
        image.scale(size, size)
    rgba = np.empty((size, size, 4), np.float32)
    image.pixels.foreach_get(rgba.ravel())
    return image, rgba


def pack(image, rgba):
    np.clip(rgba, 0., 1., out=rgba)
    image.pixels.foreach_set(rgba.ravel())
    image.update()
    image.pack()


def luminance(rgb):
    return .2126 * rgb[..., 0] + .7152 * rgb[..., 1] + .0722 * rgb[..., 2]


def right_glove_contacts():
    """The two hands share texture UVs, but only the right maintains this
    pose. Bake ambient contact between its curled fingers and the prop
    into the right mesh colours without altering the shared suede atlas.
    """
    bpy.context.scene.frame_set(1)
    deps = bpy.context.evaluated_depsgraph_get()
    shell = 'R_GloveAndForearm'
    lining = 'R_Palm heel suede overlay'
    names = (shell, lining, 'R_Palm overlay rolled seam', 'R_Palm overlay stitching')
    def posed(name):
        return bpy.data.objects[name].evaluated_get(deps)
    vertices, polygons = [], []
    for name in ('AK47_Rig_Surfaces', 'Trigger_Surfaces', lining, shell):
        obj = posed(name)
        offset = len(vertices)
        vertices.extend(obj.matrix_world @ v.co for v in obj.data.vertices)
        polygons.extend([offset+i for i in face.vertices] for face in obj.data.polygons)
    tree = BVHTree.FromPolygons(vertices, polygons)
    # Equal-area directions keep the bake deterministic on both sides
    # of each seam. Only count blockers within about one finger width.
    rays = []
    for k in range(48):
        z = (k+.5)/24. - 1.
        r = math.sqrt(1.-z*z)
        rays.append(Vector((r*math.cos(k*2.39996), r*math.sin(k*2.39996), z)))
    for name in names:
        obj = posed(name)
        mesh = bpy.data.objects[name].data
        if len(mesh.vertices) != len(obj.data.vertices):
            raise ValueError('Right glove topology changes under skinning')
        normal = obj.matrix_world.to_3x3().inverted().transposed()
        colors = []
        for vertex in obj.data.vertices:
            n = (normal @ vertex.normal).normalized()
            origin = obj.matrix_world @ vertex.co + .0006*n
            blocked = total = 0.
            for ray in rays:
                cosine = ray.dot(n)
                if cosine <= 0.:
                    continue
                total += cosine
                distance = tree.ray_cast(origin, ray, .022)[3]
                if distance is not None:
                    blocked += cosine*(1.-distance/.022)
            value = 1. - .82 * blocked / max(total, .001)
            colors.extend((value, value, value, 1.))
        color = mesh.color_attributes.new('Grip contact', 'BYTE_COLOR', 'POINT')
        color.data.foreach_set('color', colors)
        mesh.color_attributes.active_color = color


def clear_thumb_shadow(light, occlusion):
    """The old thumb guard occluded the knit on both mirrored gloves.
    Feather just that footprint in the shared 2K atlas, clear of the seam,
    the finger ribs and the adjacent (still occluded) palm island.
    """
    patch = np.s_[-1024:-884, 128:250]
    y, x = np.ogrid[1023:883:-1, 128:250]
    x, y = x - 191., y - 955.
    across = abs(.88*x - .475*y)
    along = abs(.475*x + .88*y)
    ao = occlusion[patch]
    # The darkest texels identify the tab itself. Extend a narrow feather
    # into the baked penumbra without flattening neighbouring creases.
    weight = ((across < 27.) & (along < 55.) & (ao < .5)).astype(np.float32)
    for radius in range(1, 7):
        neighbours = np.maximum.reduce([np.roll(weight, shift, axis) for axis in (0, 1) for shift in (-1, 1)])
        weight = np.maximum(weight, np.minimum(neighbours, (7 - radius) / 6.))
    # The original bake also accumulated dust in occluded recesses. Restore
    # the exposed knit tone with a little of the original variation.
    knit = light[patch]
    border = knit[(across > 27.) & (across < 33.) & (along < 42.) & (ao > .9)]
    if not border.size:
        raise ValueError('Thumb UVs changed: check the guard shadow against the glove atlas')
    clean = np.median(border)
    knit += .82 * weight * (1. - ao) * (clean - knit)
    ao += weight * np.maximum(.98 - ao, 0.)


def tailor_panel_shadow(light, occlusion):
    """Match the shared shadow to the short leather yoke. The lower border
    follows the new panel projected onto both gloves' common knit UVs, in
    pixels from the top left. Keep the knuckles and palm island untouched.
    """
    patch = np.s_[-1270:-790, 326:640]
    y, x = np.ogrid[1269:789:-1, 326:640]
    hem = np.interp(x, [380, 396, 410, 448, 470, 508, 542, 569, 598],
                    [1040, 1090, 1090, 1070, 1074, 1108, 1123, 1118, 1083])
    left = 347. + .155 * (y - 825.)
    right = 634. - .149 * (y - 825.)
    clearance = np.maximum(y - hem, np.maximum(left - x, x - right))
    # Retain a contact shadow and feather outward into the exposed fabric.
    # The neighbouring palm island starts only a few pixels to the right.
    blend = np.clip(np.minimum((y - 790.) / 40., (639. - x) / 10.), 0., 1.)
    ao = occlusion[patch]
    target = .98 * (1. - np.exp(-np.maximum(0., clearance + 4.) / 9.))
    lift = np.maximum(target - ao, 0.) * blend
    knit = light[patch]
    wrist = np.median(knit[:24, 100:230])
    knit += .85 * lift * (wrist - knit)
    ao += lift


def triangle_samples(tri, uv, values, size):
    """Interpolate per-vertex values over the texels of one UV triangle."""
    a, b, c = uv[list(tri.loops)]
    u, v = b-a, c-a
    det = u[0]*v[1] - u[1]*v[0]
    if abs(det) < .01:
        return None
    lo = np.maximum(0, np.ceil(np.minimum.reduce([a,b,c])).astype(int))
    hi = np.minimum(size, np.ceil(np.maximum.reduce([a,b,c])).astype(int))
    j,i = np.mgrid[lo[1]:hi[1],lo[0]:hi[0]]
    s = ((i-a[0])*v[1] - (j-a[1])*v[0])/det
    t = ((j-a[1])*u[0] - (i-a[0])*u[1])/det
    inside = (s >= 0) & (t >= 0) & (s+t <= 1)
    f,g = s[inside], t[inside]
    return (j[inside],i[inside]), np.stack([1-f-g, f, g], axis=1).dot(values).T


def apply_relief(name, relief):
    normal, texels = read(name)
    dy, dx = np.gradient(relief)
    n = texels[...,:3]*2.-1.
    n[...,0] -= 2.2*dx
    n[...,1] -= 2.2*dy
    changed = (abs(dx)+abs(dy)) > .0001
    texels[changed,:3] = .5 + .5*n[changed]/np.maximum(.001,np.linalg.norm(n[changed],axis=1,keepdims=True))
    pack(normal, texels)


def pad_islands(covered, *fields):
    """Continue the bake past each cut before taking height derivatives.

    The three thumb ribs straddle two glove islands. A step from a raised
    pad to an empty texel otherwise embosses a false seam across the ribs.
    """
    for _ in range(5):
        added = np.zeros_like(covered)
        for dy,dx in ((1,0),(-1,0),(0,1),(0,-1)):
            rows, cols = np.nonzero(~covered & ~added & np.roll(covered,(dy,dx),(0,1)))
            added[rows,cols] = True
            for field in fields:
                field[rows,cols] = field[rows-dy,cols-dx]
        covered |= added


def fore_end_shadow(shell):
    """Local occlusion that fades with the left hand's release in the runtime."""
    bpy.context.scene.frame_set(1)
    deps = bpy.context.evaluated_depsgraph_get()
    rifle = bpy.data.objects['AK47_Rig_Surfaces']
    surface = BVHTree.FromObject(rifle, deps)
    hand = shell.evaluated_get(deps)
    transform = rifle.matrix_world.inverted() @ hand.matrix_world
    values = np.ones(len(shell.data.vertices))
    for v in hand.data.vertices:
        p = transform @ v.co
        hit, _, _, distance = surface.find_nearest(p, .031)
        if hit is not None:
            facing = max(0., (hit-p).normalized().dot(transform.to_3x3() @ v.normal))
            values[v.index] -= (.28 + .63*facing) * (1.-distance/.031)**2
    return values


def gathers(d, w):
    """A compressed stitch pulls a shallow ridge up beside the narrow ditch."""
    return np.exp(-((d-1.45*w)/(1.55*w))**2) - 1.22*np.exp(-(d/(.84*w))**2)


def finger_folds(arm, mesh, uv, light, roughness, relief):
    # The flex zone lies between the guard and the tip cap, directly on
    # the fabric. Follow each joint rather than drawing straight UV stripes.
    for digit in ['index','middle','ring','pinky']:
        joint = arm.data.bones['L_f_'+digit+'.02']
        frame = joint.matrix_local.inverted()
        pos = np.array([tuple(frame @ v.co) for v in mesh.vertices])*1000
        span = joint.length*1000
        for tri in mesh.loop_triangles:
            coords = pos[list(tri.vertices)]
            if not (-13 < coords[0,1] < span+18 and abs(coords[0,0]) < 15):
                continue
            sample = triangle_samples(tri, uv, coords, light.shape[0])
            if sample is None:
                continue
            pixels, (x,y,z) = sample
            weight = np.clip((13.-np.hypot(x,z))/4.,0.,1.) * np.clip((6.-z)/5.,0.,1.)
            arc = y - .31*z - .039*x*x
            folds = (.23*gathers(arc-5.1,.93) + .13*gathers(arc-9.+.29*x,.68)
                     + .19*gathers(arc-span-1.,.82))
            relief[pixels] += weight*folds
            light[pixels] *= 1. + weight*(1.33*folds-.16*np.exp(-((arc-7.)/5.)**2))
            roughness[pixels] -= .27*weight*folds


def thumb_gusset(light, roughness, contact):
    """Wrap the suede reinforcement over the thumb base, into the wrist.

    Cut the patch on the open shell so the piping and short gathers move
    with the skin correctives on either side of the wrist seam.
    """
    shell = bpy.data.objects['L_GloveAndForearm']
    arm = bpy.data.objects['L_Armature']
    frame = arm.data.bones['SupportHand'].matrix_local.inverted() @ arm.matrix_world.inverted() @ shell.matrix_world
    mesh = shell.data
    mesh.calc_loop_triangles()
    pos = np.array([tuple(frame @ v.co) for v in mesh.vertices])*1000
    joint = arm.data.bones['L_thumb.02'].matrix_local.inverted() @ arm.matrix_world.inverted() @ shell.matrix_world
    thumb = np.array([tuple(joint @ v.co) for v in mesh.vertices])*1000
    values = np.column_stack((pos, thumb, fore_end_shadow(shell)))
    contact.fill(1.)
    uv = np.array([tuple(loop.uv) for loop in mesh.uv_layers['UVMap'].data])*light.shape[0]-.5
    relief = np.zeros_like(light)
    covered = np.zeros_like(light, dtype=bool)
    finger_folds(arm, mesh, uv, light, roughness, relief)
    for tri in mesh.loop_triangles:
        coords = values[list(tri.vertices)]
        sample = triangle_samples(tri, uv, coords, light.shape[0])
        if sample is None:
            continue
        pixels, (x,y,z,a,b,c,shadow) = sample
        covered[pixels] = True
        if coords[:,1].max() < -26:
            continue
        contact[pixels] = shadow
        if coords[:,1].min() > 95 or coords[:,0].min() > 36:
            continue
        # Arched seam along the heel. The cap stops below the index.
        u = -.54*(x+36) + .84*(y-30)
        v = .84*(x+36) + .54*(y-30)
        edge = v-12.5+.006*(u+1)**2-.17*z+1.3*np.sin(u*.115)
        end = np.maximum(u-43, -u-39)
        edge = np.maximum(edge,end) + np.clip(7.-abs(edge-end),0.,7.)**2/28.
        weight = np.clip((21.-z)/12.,0.,1.)*np.clip((47.-np.abs(u))/6.,0.,1.)
        inside = np.clip(.5-edge,0.,1.)
        bead = np.exp(-((edge+.9)/.8)**2)
        ditch = np.exp(-((edge-.4)/.47)**2)
        stitch = np.exp(-((edge+2.6)/.28)**2) * np.clip(.52 + 1.4*np.sin(2.*u),0,1)
        # Folds form on the compression side, fanning out from the seam.
        fold = np.zeros_like(x)
        for centre, bias, width in [(-1., .42,1.4), (5., .30,1.), (13., .13,1.7)]:
            q = (u-centre+bias*v+.04*z)/width
            fold += np.exp(-q*q) - .64*np.exp(-((q+1.3)/.93)**2)
        fold *= np.exp(-((v+2)/13)**2)
        relief[pixels] += weight*(.21*inside+.21*bead-.15*ditch+.075*stitch+.17*fold)
        light[pixels] *= 1.+weight*(-.44*inside+.16*bead-.49*ditch+.87*stitch+.19*fold)
        roughness[pixels] -= weight*(.095*inside+.035*bead)
        # Tension runs out from the base of the thumb into the cinch.
        # The pull tab covers the middle of the band when the wrist bends.
        wrist = y + .28*x - .009*x*x
        front = np.clip((z-7)/12.,0.,1.)*np.exp(-((x+7.)/24.)**2)
        back = np.clip((3.-z)/14.,0.,1.)*np.exp(-((x-4.)/25.)**2)
        wrinkles = front*(.21*gathers(wrist-.7,1.25) + .15*gathers(wrist-5.+.19*x,.8)
                           + .13*gathers(wrist+6.+.28*x+.008*x*x,.94))
        wrinkles += back*(.16*gathers(y-14+.22*x,1.4) + .12*gathers(y-22-.01*x*x,.9))
        shadow = np.clip((z-10)/9.,0.,1.) * np.exp(-((y+17.)/10.)**4-((x-9.)/23.)**4)
        relief[pixels] += wrinkles
        light[pixels] *= 1. + 1.28*wrinkles - .29*shadow
        # Three separate rubber ribs wrap the thumb on the outer knit.
        # Keeping them on the fabric lets the hinges bend during reload.
        if coords[:,0].min() < -34:
            across = .88*a + .48*c + 4.
            along = b + .25*c - .54*across
            pad = np.clip((c+4.)/5.,0.,1.) * np.clip((-x-34.)/8.,0.,1.)
            for centre, width in [(18.,7.3), (4.,8.3), (-10.,8.6)]:
                dx = np.maximum(0., np.abs(across)-width+2.7)
                dy = np.maximum(0., np.abs(along-centre)-1.25)
                d = np.hypot(dx, dy) - 2.7
                face = np.clip(.5-d,0.,1.)
                rim = np.exp(-((d+.72)/.46)**2)
                shadow = np.exp(-((d-.44)/.68)**2)
                crown = np.exp(-((along-centre)/2.7)**2)
                groove = np.exp(-((along-centre-.64+.013*across**2)/.46)**2)
                groove *= np.clip((-d-1.4),0.,1.)
                relief[pixels] += pad*(.38*face + .32*crown*face + .11*rim - .25*groove - .17*shadow)
                light[pixels] *= 1. + pad*((.14+.68*crown)*face + .61*rim - .79*groove - .74*shadow)
                roughness[pixels] -= pad*(.20*face-.13*groove)
    pad_islands(covered,relief,light,roughness,contact)
    apply_relief('v3-glove-normal', relief)


def trim_detail(light, occlusion, roughness, relief):
    # The retained bake caught the original cuff underneath both rolled hems.
    # It no longer sits there. Lift only those two islands, keeping the softer
    # cavity along the piping and the shadow at each stitch.
    for name in ('Rolled cuff edge','Rolled cuff edge.001','Moulded knuckle guard'):
        mesh = bpy.data.objects[name].data
        mesh.calc_loop_triangles()
        uv = np.array([tuple(loop.uv) for loop in mesh.uv_layers['BakeUV'].data])*light.shape[0]-.5
        pos = np.array([tuple(v.co) for v in mesh.vertices])*1000
        for tri in mesh.loop_triangles:
            sample = triangle_samples(tri, uv, pos[list(tri.vertices)], light.shape[0])
            if sample is None:
                continue
            pixels, (x,y,z) = sample
            if name.startswith('Rolled'):
                occlusion[pixels] = .48+.52*occlusion[pixels]
                light[pixels] *= 1.14
                continue
            # Recess two small vents into each rubber knuckle pad.
            centre = pos[list(tri.vertices),0].mean()
            cx, cy = min(((-35,102),(-11,104),(11,100),(34,93)),key=lambda p:abs(p[0]-centre))
            u = x-cx
            v = y-cy+.16*u+.034*u*u
            d = np.hypot(np.maximum(abs(u)-4.1,0.),abs(abs(v)-1.95))-.62
            outer = np.clip((-z+6.+.22*x)/7.,0.,1.)
            cut = np.clip(.5-d,0.,1.)*outer
            lip = np.exp(-((d-.58)/.47)**2)*outer
            light[pixels] *= 1.-.62*cut+.38*lip
            relief[pixels] += .10*lip-.25*cut
            roughness[pixels] += .08*cut


def suede_pleats(light, roughness, occlusion):
    """Press folds into the suede around the distal joints, across UV seams.

    Locate each texel in millimetres along each digit in the open glove.
    The other hand shares this atlas, including the off-centre crease.
    """
    palm = bpy.data.objects['Palm heel suede overlay']
    rig = bpy.data.objects['L_Armature']
    local = rig.matrix_world.inverted() @ palm.matrix_world
    mesh = palm.data
    mesh.calc_loop_triangles()
    uv = np.array([tuple(loop.uv) for loop in mesh.uv_layers['BakeUV'].data]) * light.shape[0] - .5
    relief = np.zeros_like(light)
    trim_detail(light, occlusion, roughness, relief)
    # Curve the compression folds around the base of the thumb. Without
    # this change of plane the broad patch of suede reads as a flat plate.
    wrist = rig.data.bones['SupportHand'].matrix_local.inverted() @ local
    pos = np.array([tuple(wrist @ v.co) for v in mesh.vertices]) * 1000.
    for tri in mesh.loop_triangles:
        xyz = pos[list(tri.vertices)]
        if xyz[:,1].min() > 80 or xyz[:,2].max() < 10:
            continue
        sample = triangle_samples(tri, uv, xyz, light.shape[0])
        if sample is None:
            continue
        pixels, (x,y,z) = sample
        arch = x - 6. + .39*(y-32) + .014*(y-32)**2
        weight = np.clip((z-10)/14.,0.,1.) * np.exp(-((y-37)/27.)**4)
        turn = np.exp(-((arch-2.)/7.)**2)
        ridge = np.exp(-((arch+1.6)/2.4)**2)
        crease = np.exp(-(arch/.86)**2) + .56*np.exp(-((arch-5.+.09*y)/.77)**2)
        # The nap is burnished over the two bulges. The crease and the
        # narrow, folded gusset at the thumb stay dark and more diffuse.
        thumb = np.exp(-((x+23.)/14.)**2-((y-35.)/22.)**2)
        heel = np.exp(-((x-21.)/12.)**2-((y-23.)/15.)**2)
        wear = thumb + .78*heel
        u = y-35. + .54*(x+24.) + .009*(x+24.)**2
        fan = (.21*gathers(u,1.16) + .15*gathers(u-6.+.19*(x+25.),.93)
               + .11*gathers(u-11.+.32*(x+24.),.65))
        fan *= np.exp(-((x+24.)/15.)**2)
        leather = .14*gathers(y-18.+.32*(x-20.),.9)*heel
        light[pixels] *= 1. + weight*(.37*wear-.31*turn-.21*np.clip(.5+arch/10.,0.,1.))
        roughness[pixels] += weight*(.15*turn-.036*wear)
        relief[pixels] += weight*(.13*ridge-.21*crease+.73*fan+leather)
    for name in ('L_thumb.03', 'L_f_index.03', 'L_f_middle.03', 'L_f_ring.03', 'L_f_pinky.03'):
        frame = rig.data.bones[name].matrix_local.inverted() @ local
        pos = np.array([tuple(frame @ v.co) for v in mesh.vertices]) * 1000.
        thumb = name == 'L_thumb.03'
        radius = 19. if thumb else 13.
        for tri in mesh.loop_triangles:
            xyz = pos[list(tri.vertices)]
            if xyz[:,1].min() > 30 or xyz[:,1].max() < -20 or np.linalg.norm(xyz.mean(0)[[0,2]]) > radius+2:
                continue
            sample = triangle_samples(tri, uv, xyz, light.shape[0])
            if sample is None:
                continue
            pixels, (x,y,z) = sample
            along = y + .33*z + .028*x*x
            edge = np.clip((radius-np.hypot(x,z))/5., 0., 1.)
            # The reinforcement ends in two curved, compressed grooves.
            # Taper the shallower fold at the outer edge of each finger.
            def fold(d):
                return .25*np.exp(-((d+1.1)/1.35)**2) - .36*np.exp(-(d/.59)**2)
            if thumb:
                crease = fold(along+4.1) + .72*fold(along-.24*z-.4)
            else:
                crease = .67*fold(along+1.7) + .39*fold(along-.31*z-1.5)
                crease -= .095*np.exp(-((along+1.5)/5.2)**2)
                # A curved join separates the fingertip reinforcement from
                # the pliable joint. Carry the print over the rounded cap.
                join = y - 9.2 + .34*x - .036*x*x
                cover = np.clip((join+.45)/.9,0.,1.)*edge
                hem = np.exp(-((join-.8)/.48)**2)
                dots = np.cos(2.8*x+.65*y)*np.cos(3.2*y-.53*x)
                print_mask = np.clip((dots-.42)*3.,0.,1.)*np.clip((join-2.)/2.,0.,1.)
                roll = np.exp(-((join-4.)/2.1)**2)
                light[pixels] *= 1. + cover*(-.34 + .31*hem + .16*roll - .31*print_mask)
                roughness[pixels] -= cover*(.113+.13*print_mask)
                crease += .19*hem - .21*np.exp(-(join/.42)**2) + .11*print_mask+.07*roll
            relief[pixels] += edge*crease
    light *= 1. + 1.4*relief
    roughness -= .22*relief
    apply_relief('v3-trim-normal', relief)


def slate_ripstop(light, x, y, rng):
    """Print overlapping angular shapes on the tapered sleeve, continuous at the seam."""
    # Recover turns around the arm from arm_tailoring.cloth_uv. Limit the
    # pattern to the fabric half of the atlas, leaving room for the cinch.
    x = x[:,:1024]
    s = 55 + ((y+.5)/2048-.012)*539.5
    def ramp(start, end):
        f = np.clip((s-start)/(end-start),0,1)
        return f*f*(3-2*f)
    r = 26.5 + 5*ramp(55,150) + 6*ramp(150,220) + 3*ramp(250,340)
    turn = ((x+.5)/2048-.012)*539.5/(math.tau*r)

    # Hard cuts through triangular fields give broad splinters with sharp
    # corners. Wrap the last column into the first instead of mirroring it.
    def splinters(count, pitch, drift):
        u = turn*count + s*drift/pitch
        v = s/pitch
        i, j = np.floor(u).astype(int), np.floor(v).astype(int)
        a, b = u-i, v-j
        grid = rng.uniform(-1,1,(int(v.max())+2,count)).astype(np.float32)
        w = np.maximum(a+b-1.,0.)
        return ((1.-a-b+w)*grid[j,i%count] + w*grid[j+1,(i+1)%count]
                + (a-w)*grid[j,(i+1)%count] + (b-w)*grid[j+1,i%count])
    dye = np.where(splinters(8,23,.52) > .1, .76, .55)
    dye[splinters(11,16,-.57) > .27] = .37
    dye[splinters(15,13,.12) > .58] = .89
    light[:,:1024] *= dye
    # Bake both rows along the same two face columns as arm_tailoring.py.
    # Their puckering now deforms with the sleeve through every roll joint.
    along = math.tau*(s-73.)/3.55
    distance = (abs(56*turn-22.5)-.5)*(math.tau*r/56.)
    seam = np.clip((s-73.)/2.,0.,1.)*np.clip((410.-s)/15.,0.,1.)
    thread = seam*np.exp(-(distance/.32)**2)*np.clip(.82-1.9*np.cos(along),0.,1.)
    holes = seam*np.exp(-(distance/.48)**2)*np.clip(1.4*np.cos(along),0.,1.)
    edge = seam*gathers(distance-.82,.67)
    light[:,:1024] *= 1. + .32*edge - .40*holes
    light[:,:1024] += .205*thread
    relief = np.zeros_like(light)
    relief[:,:1024] = .16*thread-.09*holes+.10*edge
    apply_relief('v3-sleeve-normal', relief)


def wrist_band(name, rgb, fleck):
    """Adjacent bands of black elastic and slate webbing with a sewn box-X tab."""
    elastic = name == 'glove'
    start = 1490 if elastic else 1100
    strip = np.s_[:,start:start+300]
    y,x = np.ogrid[:2048,start:start+300]
    # Millimetres across the band and around the wrist. The loop carries
    # an integer number of ribs and stitches so both ends meet.
    v = ((x+.5)/2048-(.8 if elastic else .605))*200
    u = (.96-(y+.5)/2048)*200
    warp = np.cos(math.tau*u/(184./96 if elastic else .8))
    weft = np.sin(math.tau*v/.60)
    weave = .14*warp + .08*weft + .085*weft*warp
    b = np.abs(v)
    rim = np.exp(-((b-8.2)/.5)**2)
    rows = np.exp(-((b-6.8)/.23)**2)*np.clip(.48+1.7*np.sin(u*math.tau/2.3),0.,1.)
    if elastic:
        tab = seam = 0.
        # Broader knitted ribs, tucked into two narrow welts under the
        # rolled binding. The forearm side is under greater compression.
        channel = np.exp(-((b-5.25)/.52)**2)
        shoulder = np.exp(-((b-6.05)/.77)**2)
        warp = np.maximum(0.,warp+.21)**1.6
        weave += .13*warp - .37*channel + .19*shoulder - .18*np.clip(b-7.6,0.,1.)
        base, thread = .152, .57*rows
    else:
        # Sew a box and crossed diagonals through the raised tab, column 51.
        a = np.abs(u-184*51/56)
        edge = np.maximum(a-10.4,b-7.8)
        tab = np.clip(.5-edge,0.,1.)
        seam = np.exp(-((edge-.22)/.42)**2)
        line = np.maximum(a-8.7,b-6.1)
        cross = (.7*a-b)/1.22
        stitches = np.exp(-(line/.28)**2) + np.exp(-(cross/.29)**2)*(line < 0.)
        stitches *= np.clip(.5+1.5*np.cos((a+b)*math.tau/2.7),0.,1.)
        thread = rows*(1.-tab)+stitches*tab
        base = .226-.093*tab
        weave += .095*np.cos(math.tau*u/2.) - .27*np.exp(-((b-6.)/.45)**2)
    tone = base*(.94+weave+.11*fleck[strip]) + .195*thread - .102*seam + .036*rim
    rgb[strip] = tone[...,None]*np.array([.91,.95,1.02])
    height = (.18 if elastic else .115)*weave+.11*tab-.044*seam+.068*thread+.042*rim
    dy, dx = np.gradient(height)
    n = np.stack([-10*dx,-10*dy,np.ones_like(dx)],-1)
    normal, data = read('v3-'+name+'-normal')
    data[strip][...,:3] = .5 + .5*n/np.linalg.norm(n,axis=-1,keepdims=True)
    pack(normal,data)
    orm, data = read('v3-'+name+'-orm')
    data[strip][...,0] = .93-.28*seam-.27*np.clip(b-7.9,0.,1.)
    data[strip][...,1] = .85-.19*tab-.18*weave-.09*thread
    if elastic:
        data[strip][...,2] = 1.  # Glove's contact channel, always clear at the cuff.
    pack(orm,data)


def fabric(name, rng):
    image, rgba = read('v3-' + name + '-color')
    rgb = rgba[..., :3]
    light = luminance(rgb)
    y, x = np.ogrid[:2048, :2048]
    x, y = x.astype(np.float32), y.astype(np.float32)
    fleck = rng.standard_normal(light.shape, dtype=np.float32)
    if name == 'trim':
        # Preserve the lighter printed claw and stitching. The old warm palm
        # reinforcement and pull tab become a second, graphite leather.
        warm = np.clip((rgb[..., 0] - rgb[..., 2]) / np.maximum(light, .01) * 1.7, 0., 1.)
        light *= .99 - .48 * warm
        # The old printed grip dots went nearly mirror-smooth. Keep the
        # relief and colour but limit how polished the print can get.
        orm, channels = read('v3-trim-orm')
        roughness = channels[..., 1]
        roughness[:] = .45 + .55 * roughness
        suede_pleats(light, roughness, channels[...,0])
        pack(orm, channels)
        tint = (.76, .77, .81)
        detail = .095 * fleck
    else:
        # The existing cloth maps already carry seams, wear, ribs and folds.
        # A broken twill crosses the hills and catches light on their edges.
        pitch = 4.8 if name == 'glove' else 3.9
        yarn = np.sin((x + y * .5) * (2 * np.pi / pitch) + .18 * np.sin(y * .3))
        detail = .074 * yarn + .048 * fleck
        if name == 'glove':
            orm, channels = read('v3-glove-orm')
            clear_thumb_shadow(light, channels[..., 0])
            tailor_panel_shadow(light, channels[..., 0])
            thumb_gusset(light, channels[..., 1], channels[..., 2])
            pack(orm, channels)
            tint = (.63, .65, .69)
        else:
            slate_ripstop(light, x, y, rng)
            tint = (.85, .90, 1.02)
            # Emphasise the existing 5 mm ripstop grid in the cylindrical UVs.
            period = 2048 * .005 / .5395
            line = lambda t: np.exp(-np.square(((t + .5 + period/2) % period - period/2) / 1.25))
            detail += .14 * np.maximum(line(x), line(y))
    rgb[:] = (light * (1. + detail))[..., None] * np.array(tint, np.float32)
    if name in ('glove', 'sleeve'):
        wrist_band(name, rgb, fleck)
    pack(image, rgba)
    if name == 'glove':
        return round(float(channels[..., 2].min()), 3)


def walnut():
    """Follow the grain around the curved faces without a visible UV break.
    The scanned wood uses DetailUV, distinct from the metal's UVMap.
    """
    mesh = bpy.data.objects['AK47_Rig_Surfaces'].data
    uv = mesh.uv_layers['DetailUV'].data
    wood = mesh.materials.find('Oiled walnut handguard')
    steel = mesh.materials.find('Material_44')
    # Colour selection in the donor put walnut on part of the receiver
    # seam and the sight. Isolate the actual fore-end and exclude the
    # circular tenon hidden inside it (end plane at x = 74.62 mm).
    inside = [.0599 <= x <= .2254 and .038 <= z <= .087 and abs(x - .07462) > .00001
              for x, y, z in (v.co for v in mesh.vertices)]
    count = 0
    for face in mesh.polygons:
        if not all(inside[i] for i in face.vertices):
            if face.material_index == wood:
                face.material_index = steel
            continue
        count += 1
        face.material_index = wood
        for i in face.loop_indices:
            x, y, z = mesh.vertices[mesh.loops[i].vertex_index].co
            # The scan already contains irregular growth rings. A bend at
            # each vertex kinked them at the long triangles of the palm swell.
            uv[i].uv = (x / .286 + .116, .58 + (z - .069 + .12*y - .017*x) / .105)
    if count != 499:
        raise ValueError('Check the walnut boundaries against the retained handguard')
    image, rgba = read('v2-walnut-color')
    rgba[..., :3] *= np.array([1.045, .953, .886], np.float32)
    pack(image, rgba)
    image, rgba = read('close-walnut-roughness')
    rgba[..., :3] = .29 + .74 * rgba[..., :3]
    pack(image, rgba)


def patina(rng, h, w):
    """Irregular patches of worn bluing from hand-scale down to fine scuffs.
    The same field affects colour and reflection, but never surface height.
    """
    field = np.zeros((h, w), np.float32)
    for scale, amplitude in ((128, .52), (41, .36), (13, .24), (4, .15)):
        samples = rng.standard_normal((h // scale + 2, w // scale + 2), dtype=np.float32)
        y, x = np.ogrid[:h, :w]
        j, i = y // scale, x // scale
        t = (x % scale).astype(np.float32) / scale
        s = (y % scale).astype(np.float32) / scale
        t = t*t*(3. - 2.*t)
        s = s*s*(3. - 2.*s)
        rows = samples[:, i[0]] * (1 - t) + samples[:, i[0] + 1] * t
        field += amplitude * ((1 - s) * rows[j[:, 0]] + s * rows[j[:, 0] + 1])
    return np.clip(field, -1., 1.)


def panel(rng):
    """Give the broadside its own small, high-density strip. Height, edge
    polish and wear share the same mask. The bevels and seams on adjoining
    islands remain on the original atlas. Coordinates follow its 1K layout.
    """
    mesh = bpy.data.objects['AK47_Rig_Surfaces'].data
    uv = mesh.uv_layers['UVMap'].data
    steel = bpy.data.materials['Material_44']
    finish = steel.copy()
    finish.name = 'Brushed graphite panel'
    slot = len(mesh.materials)
    mesh.materials.append(finish)
    area = 0.
    for face in mesh.polygons:
        if mesh.materials[face.material_index] != steel or face.normal.y < .999:
            continue
        xy = [(uv[i].uv.x * 1024., (1. - uv[i].uv.y) * 1024.) for i in face.loop_indices]
        if not all(0. <= x < 390. and 0. <= y < 57. for x, y in xy):
            continue
        area += face.area
        face.material_index = slot
        for i, (x, y) in zip(face.loop_indices, xy):
            uv[i].uv = (x / 400., 1. - (y + 4.) / 64.)
    if not .009 < area < .012:
        raise ValueError('Check camera-facing UVs before baking the panel')

    density = 5
    w, h = 400 * density, 64 * density
    y, x = np.ogrid[h-1:-1:-1, :w]
    x = (x.astype(np.float32) + .5) / density
    y = (y.astype(np.float32) + .5) / density - 4.
    def ridge(d, width):
        return np.exp(-np.square(d / width))

    # Concentric impressions with a debossed centre and a rolled lip.
    r = np.hypot(x - 109., y - 19.2)
    height = -.26 * ridge(r - 7.5, .31) + .16 * ridge(r - 6.8, .45)
    height -= .24 * ridge(r - 3.4, .34) + .45 * ridge(r, 1.45)
    inset = np.hypot(np.maximum(abs(x - 271.5) - 11.1, 0.), np.maximum(abs(y - 37.) - 2.6, 0.)) - 3.2
    height += .15 * ridge(inset - .65, .31) - 1.28 * np.clip(.5 - inset * .73, 0., 1.)
    # The eight actual heads and pins sit over these positions on the
    # panel. Shade just the seats, leaving the rest of the finish unpunched.
    seat = np.zeros_like(height)
    for cx, cy, radius in ((305,38.5,4.4), (350,14.8,4.4), (374,16.1,4.4), (79,26.7,4.4),
                           (33.3,7.4,4.4), (196.5,39.3,5.1), (218.6,43.9,5.1), (141.3,48.2,5.1)):
        gap = np.hypot(x - cx, y - cy) - radius
        seat += np.exp(-np.maximum(gap, 0.) * 1.15)

    # Three tapering slashes echo the glove patch on the dark side panel.
    mark = np.zeros_like(height)
    for j in range(3):
        t = np.clip((y - 25. - j) / (12. - 1.6 * j), 0., 1.)
        d = x - (344. - 4.8 * j - 5.6 * t - 1.1 * t * (1. - t))
        width = (1. - t) ** .65 * 1.18
        mark += np.clip((width - abs(d)) * 4., 0., 1.) * np.clip(15. * t, 0., 1.)
    height -= mark * .19

    # Tapered handling marks, with broken edges instead of a white outline.
    top = np.interp(x, [21, 120, 175, 212, 318, 388], [0, 1.7, 2.9, 4.4, 7.2, 8.2])
    bottom = 56.5 - .017 * x
    edge = np.minimum(np.minimum(y - top, bottom - y), np.minimum(x - 11., 388. - x))
    grain = rng.standard_normal(height.shape, dtype=np.float32)
    brush = grain.copy()
    for k in (1, 2, 4, 8, 16):
        brush = .5 * (brush + np.roll(brush, k, axis=1))
    oxide = patina(rng, h, w)
    wear = np.clip(.37 + .72 * oxide + .28 * grain + .86 * brush, 0., 1.) * np.exp(-np.maximum(edge, 0.) * .72)
    for _ in range(29):
        cx, cy = rng.uniform(12, 386), rng.uniform(0, 55)
        u = (x - cx) / rng.uniform(.9, 8.)
        v = y - cy - u * rng.uniform(-3., 3.)
        wear += rng.uniform(.08, .78) * ridge(v, .12) * np.maximum(0., 1. - u * u)
    height += .008 * grain + .028 * brush - .09 * wear
    dy, dx = np.gradient(height, 1. / density)
    normal = np.stack([-dx, -dy, np.ones_like(dx)], -1)
    normal /= np.linalg.norm(normal, axis=-1, keepdims=True)
    polish = np.clip(wear + .29 * np.hypot(dx, dy) + .27 * ridge(inset - .6, .32), 0., 1.)
    # Satin burnish near the magazine and the lower edge of the receiver.
    rubbed = ridge(x - 289., 72.) * ridge(y - 43., 13.) + .61 * ridge(y - bottom, 7.)
    rubbed *= np.clip(.58 + oxide, 0., 1.)
    shade = (.56 + .44 * np.clip((y - top) / 8., 0., 1.)) * (1. - .66 * seat)
    tone = (.031 + .005 * oxide + .003 * grain + .010 * brush + .078 * polish + .012 * rubbed) * shade
    tone *= np.clip(1. + .53 * height, .2, 1.1)
    color = tone[..., None] * np.array([1.05, .96, .91], np.float32)
    color += mark[..., None] * np.array([.145, .077, .024], np.float32)
    rough = .55 - .12 * polish + .022 * grain + .052 * brush - .054 * rubbed - .032 * oxide
    orm = np.stack([np.ones_like(rough), rough, .93 - .46 * mark], -1)
    pack_metal(finish, 'panel-', color, orm, normal)


def pack_metal(finish, prefix, color, orm, normal):
    h, w = color.shape[:2]
    # Blender byte images expect sRGB-encoded pixels when packed directly.
    color = np.maximum(color, 0.)
    color = np.where(color <= .0031308, color * 12.92, 1.055 * color ** (1. / 2.4) - .055)
    channels = {'v2-rifle-atlas-color': color, 'v2-rifle-atlas-orm': orm, 'Image_2': .5 + .5 * normal}
    for node in finish.node_tree.nodes:
        if node.type != 'TEX_IMAGE':
            continue
        source = node.image
        image = bpy.data.images.new(prefix + source.name, width=w, height=h, alpha=False)
        image.colorspace_settings.name = source.colorspace_settings.name
        rgba = np.ones((h, w, 4), np.float32)
        rgba[..., :3] = channels[source.name]
        pack(image, rgba)
        node.image = image


RIB_X = (-136.2, -63.1, 9.7)


def press_ribs(vertices):
    """Narrow the three stamps together with their split edges on the cover.
    Project the proud vertices toward the existing shell section. Scaling
    only the rib islands leaves holes at the feet of the ribs.
    """
    x, y, z = vertices.T
    for rib in RIB_X:
        # The stamp leans forward slightly towards the crown.
        offset = x - (rib + .14 * (z - 109.))
        keep = (abs(offset) < 5.) & (z > 100.3) & (abs(y) < 14.)
        # Translate the paired loops together beyond the stamp's shoulder
        # and leave the narrow triangles at its foot where they are.
        x[keep] -= .28 * np.clip(offset[keep], -3.2, 3.2) * np.clip((z[keep] - 100.3) / 1.2, 0., 1.)
        section = np.stack([np.abs(y[keep] - .323), z[keep]], 1)
        # Transverse shell profile in rig millimetres, crown to shoulder.
        shell = np.array([(0,115.92), (3.50,115.92), (5.79,114.33), (7.43,111.64),
                          (7.98,107.43), (10.15,101.62), (11.14,100.04)])
        edge = np.diff(shell, axis=0)
        rel = section[:, None] - shell[:-1]
        t = np.clip((rel * edge).sum(2) / (edge * edge).sum(1), 0., 1.)
        delta = rel - t[..., None] * edge
        nearest = (delta * delta).sum(2).argmin(1)
        # Lower the stamp most where it dies into the side of the cover.
        inset = .37 + .31 * np.clip((112. - z[keep]) / 10., 0., 1.)
        inset *= (abs(offset[keep]) < 2.15) & (z[keep] > 102.2)
        dy, dz = delta[np.arange(len(section)), nearest].T * inset
        y[keep] -= np.sign(y[keep] - .323) * dy
        z[keep] -= dz


def trim_and_fasteners(rng):
    """Wrap the top shell by arc length. The fastener heads previously
    shared only 14 source texels each. Give them separate radial detail
    strips below the shell on this same atlas. Keep the existing topology.
    """
    mesh = bpy.data.objects['AK47_Rig_Surfaces'].data
    uv = mesh.uv_layers['UVMap'].data
    steel = bpy.data.materials['Material_44']
    finish = steel.copy()
    finish.name = 'Satin graphite trim'
    slot = len(mesh.materials)
    mesh.materials.append(finish)
    vertices = np.array([v.co[:] for v in mesh.vertices]) * 1000.
    press_ribs(vertices)
    # Use connected components so a single small face on a seam cannot
    # inherit the coating from a neighbouring island.
    links = {}
    for face in mesh.polygons:
        if mesh.materials[face.material_index] == steel:
            for v in face.vertices:
                links.setdefault(v, set()).update(face.vertices)
    w, h = 1664, 768
    coords = {}
    centres = {}
    while links:
        group = {next(iter(links))}
        todo = list(group)
        while todo:
            more = links.pop(todo.pop()) - group
            group.update(more)
            todo.extend(more)
        ids = list(group)
        xyz = vertices[ids]
        lo, hi = xyz.min(0), xyz.max(0)
        x, y, z = xyz.T
        centre = .5 * (hi + lo)
        # Neither the top shelf nor the flat strip below the cover uses
        # the cylindrical projection. Both lie in the shade of the fold.
        span = hi[0] - lo[0]
        if span > 270 and lo[2] > 75 and hi[2] < 77:
            u = (x + 228.) * 5.72
            v = 207. + y * .35
        elif span > 240 and lo[1] > 18 and 75. < lo[2] < hi[2] < 91:
            u = (x + 228.) * 6.
            v = 171. + (z - 75.) * 1.3
        elif span > 170 and lo[1] > 18 and hi[1] > 19.5 and lo[2] > 82 and hi[2] < 88:
            # Shallow pressed lip. The steep, glossy top edge used to
            # reflect the sky as a solid white line along the entire gun.
            vertices[ids, 1] = 18.836 + (y - 18.836) * .42
            u = (x + 228.) * 6.
            v = 732. + (z - 85.28) * 10.
        elif (lo[0] > -222 and hi[0] < 39 and lo[2] > 75 and hi[2] < 119
                and lo[1] > -20 and hi[1] < 20 and len(ids) > 50):
            u = (x + 228.) * 6.
            v = 462. + 96. * np.arctan2(y - .323, z - 96.)
        elif 18.6 < lo[1] <= hi[1] < 21.3:
            # Move even the isolated back faces with their heads. The
            # larger pins sat 0.42 mm above the receiver in the donor.
            diameter = (hi - lo)[[0, 2]]
            if np.allclose(diameter, (8.48, 8.48), atol=.06):
                radius, base, rise = .78, lo[1], .68
            elif np.allclose(diameter, (10.64, 10.48), atol=.06):
                radius, base, rise = .72, 19.08, .54
            else:
                continue
            vertices[ids] = np.stack((centre[0] + radius * (x - centre[0]),
                                      18.62 + rise * (y - base),
                                      centre[2] + radius * (z - centre[2])), 1)
            if hi[1] < 21:
                continue
            key = (round(centre[0]), round(centre[2]))
            cx = centres.setdefault(key, 88 + 160 * len(centres))
            scale = (122. + (21.23 - y)*4.) / (hi[0] - lo[0])
            u = cx + scale * (x - centre[0])
            v = 78. + scale * (z - centre[2])
        else:
            continue
        coords.update(zip(ids, zip(u / w, v / h)))
    if len(centres) != 8 or len(coords) < 1200:
        raise ValueError('Check the trim islands against the retained mesh')
    mesh.vertices.foreach_set('co', (vertices * .001).astype(np.float32).ravel())
    mesh.update()
    for face in mesh.polygons:
        if face.vertices[0] in coords:
            face.material_index = slot
            for i in face.loop_indices:
                uv[i].uv = coords[mesh.loops[i].vertex_index]

    # Long brush grain with lower-frequency burnishing and narrow wear
    # peaks around the raised ribs. Share the profile with roughness.
    j, i = np.ogrid[0:h, 0:w]
    x = (i.astype(np.float32) + .5) / 6. - 228.
    arc = (j.astype(np.float32) + .5 - 462.) / 6.
    noise = rng.standard_normal((h, w), dtype=np.float32)
    grain = noise.copy()
    for shift in (1, 2, 4, 8):
        grain = .5 * (grain + np.roll(grain, shift, 1))
    polish = np.zeros_like(grain)
    cavity = np.zeros_like(grain)
    for rib in RIB_X:
        d = abs(x - rib - np.interp(abs(arc), [0., 8., 19.], [1., .1, -1.2]))
        region = np.clip((20. - abs(arc)) / 6., 0., 1.)
        cavity += np.exp(-((d - 2.74) / .80)**2) * region
        polish += np.exp(-((d - 1.04) / .55)**2) * region
    rim = np.minimum(abs(abs(arc)-29.6), abs(abs(arc)-35.))
    polish += .72 * np.exp(-(rim/.85)**2)
    oxide = patina(rng, h, w)
    polish *= np.clip(.44 + .76*oxide + .27*noise + .49*grain, 0., 1.)
    # Isolated, directional scuffs and rubbed spots interrupt the long glint.
    for _ in range(35):
        t = (x - rng.uniform(-220., 35.)) / rng.uniform(.7, 6.)
        cut = arc - rng.uniform(-12., 34.) + t*rng.uniform(-3., 3.)
        polish += rng.uniform(.22, .82) * np.maximum(1.-t*t, 0.) * np.exp(-(cut/.125)**2)
    # A broad patch of handling polish over the crown and at the fold.
    rubbed = np.exp(-((abs(arc) - 9.) / 9.)**2) + .76*np.exp(-((abs(arc) - 28.) / 4.)**2)
    rubbed = rubbed * np.clip(.59 + .73*oxide + .12*noise, 0., 1.)
    tone = (.035 + .021*rubbed + .007*oxide + .004*noise + .012*grain + .094*polish) * (1. - .55*cavity)
    rough = .55 - .070*rubbed - .055*oxide + .026*noise + .045*grain - .12*polish
    height = .003*noise + .010*grain - .012*polish
    # Two slim bands of the trim atlas hold the seam and pressed lip.
    seam = slice(162, 221)
    # Keep reflected sky off the horizontal shelf without crushing the
    # vertical joint below it to black.
    tone[seam] = np.where(j[seam] < 196, .019, .010) + .004*oxide[seam] + .002*noise[seam]
    rough[seam] = .74 + .03*oxide[seam]
    lip = slice(702, h)
    facet = np.clip((abs(j[lip] - 732.) - 18.) * .28, 0., 1.)
    tone[lip] = (.025 + .007 * oxide[lip] + .003*noise[lip]) * (1. - .43*facet)
    rough[lip] = .59 + .23*facet - .07*oxide[lip]
    for cx in centres.values():
        r = np.hypot(i - cx, j - 78.)
        ring = np.exp(-((r - 57.)/3.1)**2)
        brushed = np.sin(1.1*r + .2*noise)*.5
        cap = r <= 74
        # Round the normal at the edge of the otherwise flat stamped
        # faces. Let lighting pick up one side of the rim as it turns.
        crown = np.sqrt(np.clip(1. - (r/66.)**2, .02, 1.))
        height[cap] = (.002*brushed + .001*noise + .013*ring + 1.89*crown)[cap]
        tone[cap] = ((.036 + .006*brushed + .008*oxide + .005*noise + .031*ring)
                     * np.clip((72.-r)/12., .24, 1.))[cap]
        rough[cap] = (.485 + .032*noise + .041*oxide - .082*ring)[cap]
    dy, dx = np.gradient(height, 1./6.)
    normal = np.stack([-dx, -dy, np.ones_like(dx)], -1)
    normal /= np.linalg.norm(normal, axis=-1, keepdims=True)
    orm = np.stack([np.ones_like(rough), rough, np.full_like(rough, .92)], -1)
    color = tone[..., None] * np.array([.87, .965, 1.08], np.float32)
    pack_metal(finish, 'trim-', color, orm, normal)


def satin(rng):
    # Reuse the donor UVs and separate the wood and dark composite in this
    # mixed atlas by its original metalness blue channel.
    surface, orm = read('v2-rifle-atlas-orm', 1024)
    walnut()
    # The moulded resin UV island occupies the lower left of the mixed
    # atlas. Broaden its specular highlight without changing adjacent steel.
    resin = orm[:180, :192]
    rough = resin[..., 1]
    rough += np.clip(1. - resin[..., 2] * 8., 0., 1.) * (.51 - .63 * rough)
    # A narrower gloss range retains reflections as the world key moves.
    orm[..., 1] += orm[..., 2] * (.22 - .45 * orm[..., 1])
    pack(surface, orm)
    metal = np.clip((orm[..., 2] - .25) * 2., 0., 1.).repeat(2, 0).repeat(2, 1)
    image, rgba = read('v2-rifle-atlas-color')
    rgb = rgba[..., :3]
    light = luminance(rgb)
    brushed = rng.standard_normal(light.shape, dtype=np.float32)
    brushed = .5 * brushed + .25 * (np.roll(brushed, 1, 1) + np.roll(brushed, -1, 1))
    bright = np.clip((light - .025) * 10., 0., 1.)
    steel = (.027 + .66 * light + .037 * bright) * (1. + .065 * brushed)
    steel *= np.clip(light / .008, .15, 1.)
    # Retain the variation in the other mixed-atlas islands.
    wood = (1. - metal) * np.clip((rgb[..., 0] - rgb[..., 2]) * 36., 0., 1.)
    rgb *= (1. + .12 * wood * brushed)[..., None]
    rgb += metal[..., None] * (steel[..., None] * np.array([.92, .98, 1.04], np.float32) - rgb)

    pack(image, rgba)


def finish_materials():
    rng = np.random.default_rng(527)
    contact_min = fabric('glove', rng)
    fabric('trim', rng)
    fabric('sleeve', rng)
    satin(rng)
    panel(rng)
    trim_and_fasteners(rng)
    right_glove_contacts()
    return {
        'contactOcclusionMin': contact_min,
        'finish': 'Charcoal glove with crowned thumb ribs, finger gathers, burnished suede and rolled elastic. Slate ripstop with a woven cinch, sewn tab and two baked topstitch rows. Worn blued steel with tapered pressed ribs, smaller seated rivets, inset brass claw marks and lengthwise walnut grain.',
        'resolution': '2048 cloth atlases, 1664 by 768 trim and fasteners, 2000 by 320 receiver panel with separate colour, roughness, metalness and normal maps. Glove ORM blue stores fore-end contact on the fitted idle pose.',
        'process': 'Deterministic in-memory export pass over the retained scene. Right glove ambient contact baked to mesh colours. No external textures.',
    }
