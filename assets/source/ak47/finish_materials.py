"""Final first-person texture pass, run once in the exporter's in-memory scene.

Work on the retained packed image buffers. Normal/roughness details stay on
the same UV islands as the colour. Preserve the blue idle contact mask.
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
    names = (shell, lining, 'R_Palm overlay rolled seam',
             'R_Palm overlay stitching', 'R_Palm overlay stitching.001')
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


def triangle_samples(tri, uv, xyz, size):
    """Rasterize one UV triangle and return its wrist or joint coordinates."""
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
    x,y,z = np.stack([1-f-g, f, g], axis=1).dot(xyz).T
    return (j[inside],i[inside]), (x,y,z)


def apply_relief(name, relief):
    normal, texels = read(name)
    dy, dx = np.gradient(relief)
    n = texels[...,:3]*2.-1.
    n[...,0] -= 2.2*dx
    n[...,1] -= 2.2*dy
    changed = (abs(dx)+abs(dy)) > .0001
    texels[changed,:3] = .5 + .5*n[changed]/np.maximum(.001,np.linalg.norm(n[changed],axis=1,keepdims=True))
    pack(normal, texels)


def thumb_gusset(light, roughness):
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
    uv = np.array([tuple(loop.uv) for loop in mesh.uv_layers['UVMap'].data])*light.shape[0]-.5
    relief = np.zeros_like(light)
    for tri in mesh.loop_triangles:
        coords = pos[list(tri.vertices)]
        if coords[:,1].min() > 81 or coords[:,1].max() < -26 or coords[:,0].min() > 36:
            continue
        sample = triangle_samples(tri, uv, coords, light.shape[0])
        if sample is None:
            continue
        pixels, (x,y,z) = sample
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
        relief[pixels] = weight*(.21*inside+.21*bead-.15*ditch+.075*stitch+.17*fold)
        light[pixels] *= 1.+weight*(-.44*inside+.16*bead-.49*ditch+.87*stitch+.19*fold)
        roughness[pixels] -= weight*(.095*inside+.035*bead)
    apply_relief('v3-glove-normal', relief)


def suede_pleats(light, roughness):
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
                light[pixels] *= 1. + cover*(-.46 + .19*hem - .24*print_mask)
                roughness[pixels] -= cover*(.095+.11*print_mask)
                crease += .11*hem - .16*np.exp(-(join/.36)**2) + .085*print_mask
            relief[pixels] += edge*crease
    light *= 1. + 1.4*relief
    roughness -= .22*relief
    apply_relief('v3-trim-normal', relief)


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
        light *= 1.08 - .48 * warm
        # The old printed grip dots went nearly mirror-smooth. Keep the
        # relief and colour but limit how polished the print can get.
        orm, channels = read('v3-trim-orm')
        roughness = channels[..., 1]
        roughness[:] = .45 + .55 * roughness
        suede_pleats(light, roughness)
        pack(orm, channels)
        tint = (.79, .82, .86)
        detail = .108 * fleck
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
            thumb_gusset(light, channels[..., 1])
            pack(orm, channels)
            tint = (.79, .83, .89)
        else:
            tint = (.60, .74, .82)
            # Emphasise the existing 5 mm ripstop grid in the cylindrical UVs.
            period = 2048 * .005 / .5395
            line = lambda t: np.exp(-np.square(((t + .5 + period/2) % period - period/2) / 1.25))
            detail -= .09 * np.maximum(line(x), line(y))
    rgb[:] = (light * (1. + detail))[..., None] * np.array(tint, np.float32)
    pack(image, rgba)


def walnut(metalness):
    """Follow the grain around the curved faces without a visible UV break.
    The scanned wood uses DetailUV, distinct from the metal's UVMap.
    """
    mesh = bpy.data.objects['AK47_Rig_Surfaces'].data
    uv = mesh.uv_layers['DetailUV'].data
    original = mesh.uv_layers['UVMap'].data
    wood = mesh.materials.find('Oiled walnut handguard')
    for face in mesh.polygons:
        if face.material_index != wood:
            # Original donor colour selection missed desaturated varnish
            # on the top lip. Classify that island by metalness instead.
            if not (.06 < face.center.x < .21 and .038 < face.center.z < .09):
                continue
            coords = [original[i].uv for i in face.loop_indices]
            u, v = (int(1024 * sum(axis) / len(coords)) for axis in zip(*coords))
            if not (176 <= u < 407 and 296 <= v < 465 and metalness[v, u] < .15):
                continue
            face.material_index = wood
        for i in face.loop_indices:
            x, y, z = mesh.vertices[mesh.loops[i].vertex_index].co
            # Offset a knot to one end and bend the longitudinal scan into
            # it. All three scanned channels follow the same coordinates.
            s, t = x / .355, (z + .52 * y) / .147
            bend = .031 * np.sin(7. * s + 3. * t) + .042 * np.exp(-38. * (s - .45) ** 2)
            knot = np.exp(-((s-.37)/.106)**2 - ((t-.45)/.11)**2)
            uv[i].uv = (s + .235 - .012*knot, t + bend + .15 + .031*knot)
    image, rgba = read('close-walnut-roughness')
    rgba[..., :3] = .50 + .56 * rgba[..., :3]
    pack(image, rgba)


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
    inset = np.hypot(np.maximum(abs(x - 271.5) - 9., 0.), np.maximum(abs(y - 37.) - 1., 0.)) - 5.3
    height += .21 * ridge(inset - .78, .47) - 1.25 * np.clip(.5 - inset * .45, 0., 1.)
    for cx, cy in [(168, 20), (185, 21), (199, 21), (222, 22), (222, 30), (263, 22), (282, 23)]:
        r = np.hypot(x - cx, y - cy)
        height += .1 * ridge(r - 2.9, .42) - .34 * ridge(r, 1.65)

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
    wear = np.clip(.55 + .4 * grain + 1.45 * brush, 0., 1.) * np.exp(-np.maximum(edge, 0.) * .86)
    for _ in range(42):
        cx, cy = rng.uniform(12, 386), rng.uniform(0, 55)
        u = (x - cx) / rng.uniform(.9, 8.)
        v = y - cy - u * rng.uniform(-3., 3.)
        wear += rng.uniform(.08, .78) * ridge(v, .12) * np.maximum(0., 1. - u * u)
    height += .014 * grain + .042 * brush - .10 * wear
    dy, dx = np.gradient(height, 1. / density)
    normal = np.stack([-dx, -dy, np.ones_like(dx)], -1)
    normal /= np.linalg.norm(normal, axis=-1, keepdims=True)
    polish = np.clip(wear + .55 * np.hypot(dx, dy), 0., 1.)
    # Sparse satin patches vary the reflection as the panel turns.
    rubbed = ridge(x - 293., 40.) * ridge(y - 39., 16.) + .78 * ridge(x - 110., 66.) * ridge(y - 12., 21.)
    shade = .74 + .26 * np.clip((y - top) / 9., 0., 1.)
    tone = (.025 + .003 * grain + .012 * brush + .070 * polish + .006 * rubbed) * shade
    tone *= np.clip(1. + .53 * height, .2, 1.1)
    color = tone[..., None] * np.array([.93, .98, 1.06], np.float32)
    color += mark[..., None] * np.array([.18, .093, .025], np.float32)
    rough = .46 - .11 * polish + .024 * grain + .068 * brush - .037 * rubbed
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


def trim_and_fasteners(rng):
    """Wrap the top shell by arc length. The fastener heads previously
    shared only 14 source texels each. Give them separate radial detail
    strips below the shell on this same atlas. Retain the underlying mesh.
    """
    mesh = bpy.data.objects['AK47_Rig_Surfaces'].data
    uv = mesh.uv_layers['UVMap'].data
    steel = bpy.data.materials['Material_44']
    finish = steel.copy()
    finish.name = 'Satin graphite trim'
    slot = len(mesh.materials)
    mesh.materials.append(finish)
    vertices = np.array([v.co[:] for v in mesh.vertices]) * 1000.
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
        if (lo[0] > -222 and hi[0] < 39 and lo[2] > 75 and hi[2] < 119
                and lo[1] > -20 and hi[1] < 20 and len(ids) > 50):
            u = (x + 228.) * 6.
            v = 462. + 96. * np.arctan2(y, z - 96.)
        elif (lo[1] > 18 and hi[1] > 21 and
              (np.allclose(hi-lo, (8.48, 2.56, 8.48), atol=.06)
               or np.allclose((hi-lo)[[0,2]], (10.64, 10.48), atol=.06))):
            # Three of the larger rounds have separate cap and wall
            # components. Give each pair a continuous disk and outer lip.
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
    for rib in (-136.2, -63.1, 9.7):
        d = abs(x-rib) - 4.42
        region = np.clip((22. - abs(arc)) / 7., 0., 1.)
        cavity += np.exp(-((d-1.) / 1.75)**2) * region
        polish += np.exp(-((d+.58) / .65)**2) * region
    rim = np.minimum(abs(abs(arc)-27.), abs(abs(arc)-37.))
    polish += .84 * np.exp(-(rim/1.1)**2)
    # Isolated, directional scuffs and rubbed spots interrupt the long glint.
    for _ in range(60):
        t = (x-rng.uniform(-224., 35.))/rng.uniform(.8, 10.)
        cut = arc-rng.uniform(-36., 36.)+t*rng.uniform(-3., 3.)
        polish += np.maximum(1.-t*t, 0.) * np.exp(-(cut/.116)**2)
    polish *= np.clip(.72 + .32*noise + .8*grain, .05, 1.)
    mottling = grain.copy()
    for s in (1, 2, 4, 8, 16, 32):
        mottling = .25*(mottling + np.roll(mottling, s, 0)
                       + np.roll(mottling, s, 1) + np.roll(mottling, (-s, s), (0, 1)))
    glaze = np.clip(.4 + 36.*mottling + .2*np.sin(.13*x+.06*arc), 0., 1.)
    tone = (.026 + .0065*glaze + .004*noise + .010*grain + .085*polish) * (1. - .52*cavity)
    rough = .581 - .063*glaze + .036*noise + .059*grain - .11*polish
    height = .0035*noise + .011*grain - .011*polish
    for cx in centres.values():
        r = np.hypot(i - cx, j - 78.)
        ring = np.exp(-((r - 55.)/2.6)**2)
        brushed = np.sin(1.1*r + .2*noise)*.5
        cap = r <= 74
        # Round the normal at the edge of the otherwise flat stamped
        # faces. Let lighting pick up one side of the rim as it turns.
        crown = np.clip(1. - (r/62.)**2, 0., 1.)
        height[cap] = (.004*brushed + .001*noise + .031*ring + 1.45*crown)[cap]
        tone[cap] = ((.033 + .005*brushed + .005*noise + .019*ring)
                     * np.clip((73.-r)/23., .22, 1.))[cap]
        rough[cap] = (.41 + .04*noise - .084*ring)[cap]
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
    walnut(orm[..., 2])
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
    for name in ('glove', 'trim', 'sleeve'):
        fabric(name, rng)
    satin(rng)
    panel(rng)
    trim_and_fasteners(rng)
    right_glove_contacts()
    return {
        'finish': 'Charcoal knit with a stitched thumb gusset, printed fingertip caps, slate ripstop, satin steel, separate graphite relief with inlaid claw motif and reprojected walnut',
        'resolution': '2048 cloth atlas, 1664 by 768 cylindrical trim and fasteners, 2000 by 320 camera-facing relief with its own colour, roughness, metalness and normal maps. Refit the dorsal shadow and removed the old thumb tab shadow and dust. Retained the blue idle contact bake.',
        'process': 'Deterministic in-memory export pass over the retained scene. Right glove ambient contact baked to mesh colours. No external textures.',
    }
