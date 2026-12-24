"""Raider garment detailing in neutral, skinned coordinates. Blender +X is forward."""
import math
from pathlib import Path
import subprocess
import tempfile

import bmesh
import bpy
import numpy as np
import OpenImageIO as oiio
from mathutils import Vector
from mathutils.bvhtree import BVHTree


# Unused UV gutter in the retained donor. Keep a mip margin around each
# swatch. The gloves and hard trim share the character atlas and draw call.
_FINISHES = {
    'rubber': ((29, 26, 23), .68, .0),
    'glove': ((51, 48, 43), .78, .0),
    'plate': ((70, 68, 63), .48, .18),
    'khaki': ((161, 126, 82), .78, .0),
    'edge': ((98, 87, 70), .60, .0),
    'brass': ((170, 139, 81), .40, .72),
    'leather': ((103, 65, 40), .55, .0),
    'webbing': ((89, 79, 50), .76, .0),
    'hem': ((125, 94, 61), .71, .0),
    'flap': ((125, 109, 70), .76, .0),
    'welt': ((68, 48, 32), .65, .0),
    'buckle': ((46, 47, 41), .44, .22),
}
PALETTE = {name: ((56 + 80 * (i % 4)) / 4096, 1 - (1384 + 64 * (i // 4)) / 4096)
           for i, name in enumerate(_FINISHES)}

# Centers and half-widths in the 4096 atlas. Leave 18 px of mip bleed
# around the high-visibility panels in otherwise unused donor gutters.
PANELS = {
    'palm': (3886, 186, 150),
    'mask': (1716, 3356, 150),
    'finger': (3462, 182, 150),
    'cuff': (2136, 172, 146),
    'guard': (1538, 3946, 114),
    'strap': (418, 782, 96),
    'hide': (2496, 452, 90),
    'binding': (2278, 1830, 92),
}


def panel_uv(name, s, t):
    x, y, half = PANELS[name]
    return (x + (2*s-1)*(half-18))/4096, 1 - (y + (1-2*t)*(half-18))/4096


def _panels(color, normal, orm, positions, rng):
    for key, (cx, cy, half) in PANELS.items():
        x, y, h = cx*2, cy*2, half*2
        patch = np.s_[y-h:y+h, x-h:x+h]
        assert positions[patch][:,:,2].max() < -100, f'UV conflict on {key}'
        t, s = np.indices((2*h, 2*h), np.float32)
        s = np.clip(.5 + (s+.5-h)/(2*h-72), 0, 1)
        t = np.clip(.5 - (t+.5-h)/(2*h-72), 0, 1)
        noise = rng.standard_normal(s.shape, dtype=np.float32)
        weave = np.sin(365*s + 62*t)*np.sin(321*t - 84*s)
        rib = np.cos(135*t)*.5 + .5
        value = 1 + .063*noise + .09*weave
        relief = .065*noise + .095*weave
        roughness = .76

        def stitch(across, along, width=.008):
            groove = np.exp(-(across/(2*width))**2)
            thread = np.exp(-((across-2*width)/width)**2)*((along*8)%1 < .65)
            value[:] += .68*thread - .34*groove
            relief[:] += .64*thread - .42*groove

        if key == 'mask':
            base = (43, 41, 38)
            ridge = t-.13*(s-.5)**2
            folds = np.cos(36*ridge+1.4*np.sin(7*s)) * np.sin(3.14*t)
            value += .13*folds + .045*np.sin(s*310)
            relief += .92*folds
            stitch(ridge-.927, s)
            stitch(abs(s-.5)-.23+.06*t, t)
        elif key == 'palm':
            base = (53, 48, 42)
            panel = abs(s-.5) - .154 - .025*np.sin(11*t)
            value += .13*(panel < 0) - .27*np.exp(-((t-.94)/.06)**2)
            stitch(panel, t, .004)
            stitch(t-.24, s, .004)
            stitch(t-.84, s, .004)
        elif key == 'finger':
            base = (54, 49, 43)
            fold = np.minimum(abs(t-.29), abs(t-.60))
            value += .14*np.exp(-((fold-.07)/.04)**2) - .32*np.exp(-(fold/.023)**2)
            relief += .16*rib*np.exp(-(fold/.10)**2)
            stitch(abs(s-.5)-.24, t, .006)
        elif key in ('cuff', 'guard'):
            base = (46, 42, 37) if key == 'cuff' else (64, 60, 53)
            roughness = .56
            value += .095*rib - .35*np.cos(3.14*t)**8
            relief += .32*rib
            stitch(abs(t-.5)-.33, s)
        else:
            base = {'strap': (94, 81, 52), 'hide': (78, 52, 36), 'binding': (132, 106, 72)}[key]
            roughness = .58 if key == 'hide' else .73
            value += .12*rib - .36*np.cos(3.14*s)**8
            relief += .22*rib
            stitch(abs(s-.5)-.36, t, .021)
        color[patch] = np.clip(value[:,:,None]*base, 0, 255)
        dy, dx = np.gradient(relief, .5)
        norm = np.sqrt(1 + dx*dx + dy*dy)
        normal[patch] = np.stack([128-127*dx/norm, 128+127*dy/norm, 128+127/norm], axis=2)
        orm[cy-half:cy+half, cx-half:cx+half] = (255, roughness*255, 0)


def _project(mesh, size, points):
    """Rasterize vertex attributes into the atlas, preserving all UV splits."""
    field = np.full((size, size, points.shape[1]), -2048, np.float32)
    uv = np.asarray([v.uv[:] for v in mesh.uv_layers.active.data], np.float32)
    uv[:, 1] = 1 - uv[:, 1]
    uv = uv * size - .5
    for tri in mesh.loop_triangles:
        (u, v), (s, t), (r, w) = uv[list(tri.loops)]
        det = (s-u)*(w-v) - (r-u)*(t-v)
        if abs(det) < .001:
            continue
        a, b, c = points[list(tri.vertices)]
        x0 = max(0, int(min(u, s, r)))
        y0 = max(0, int(min(v, t, w)))
        patch = field[y0:int(max(v, t, w))+1, x0:int(max(u, s, r))+1]
        h, width = patch.shape[:2]
        x = np.arange(width, dtype=np.float32) + x0 - u
        y = np.arange(h, dtype=np.float32)[:, None] + y0 - v
        ab = (x*(w-v) - y*(r-u)) / det
        ac = (y*(s-u) - x*(t-v)) / det
        live = (ab >= 0) & (ac >= 0) & (ab + ac <= 1)
        patch[live] = a + ab[live, None]*(b-a) + ac[live, None]*(c-a)
    return field


def _occlusion(mesh, size):
    """Cosine-weighted short rays on the bind pose. Keep broad light unbaked."""
    surface = BVHTree.FromPolygons([v.co for v in mesh.vertices],
                                   [t.vertices for t in mesh.loop_triangles], all_triangles=True)
    rays = []
    for i in range(48):
        r = math.sqrt((i+.5)/48)
        a = 2.39996323*i
        rays.append(Vector((r*math.cos(a), r*math.sin(a), math.sqrt(1-r*r))))
    values = np.empty((len(mesh.vertices), 1), np.float32)
    for v in mesh.vertices:
        origin = v.co + v.normal*.0015
        orient = v.normal.to_track_quat('Z','Y')
        blocked = 0
        for ray in rays:
            distance = surface.ray_cast(origin, orient @ ray, .115)[3]
            if distance is not None:
                blocked += (1-distance/.115)**2
        values[v.index,0] = 255*(1-.42*blocked/len(rays))
    image = _project(mesh, size, values)[:,:,0]
    # Dilation into the unused gutter prevents a white rim around UV islands.
    for _ in range(4):
        border = image < 0
        maximum = image.copy()
        for axis in (0, 1):
            for step in (-1, 1):
                np.maximum(maximum, np.roll(image, step, axis), out=maximum)
        image[border] = maximum[border]
    return np.where(image < 0, 255, image).astype(np.uint8)


def _read(path):
    image = oiio.ImageInput.open(str(path))
    data = image.read_image(format=oiio.UINT8)
    image.close()
    return data[:, :, :3].copy()


def _install(node, path, pixels, quality):
    # Keep JPEG chroma at the same resolution as luminance. In particular,
    # reducing chroma discards high-frequency normal information.
    h, w = pixels.shape[:2]
    spec = oiio.ImageSpec(w, h, 3, oiio.UINT8)
    if path.suffix == '.jpg':
        spec.attribute('CompressionQuality', quality)
        spec.attribute('jpeg:subsampling', '4:4:4')
    out = oiio.ImageOutput.create(str(path))
    if not out.open(str(path), spec) or not out.write_image(pixels):
        raise RuntimeError(f'Cannot write {path}: {out.geterror()}')
    out.close()
    image = bpy.data.images.load(str(path), check_existing=False)
    image.colorspace_settings.name = node.image.colorspace_settings.name
    image.pack()
    node.image = image


def finish_rifle(weapon, review):
    """Preserve the donor grain and soften the black crush on the dark receiver."""
    with tempfile.TemporaryDirectory(dir=review) as folder:
        for node in weapon.data.materials[0].node_tree.nodes:
            if node.type != 'TEX_IMAGE':
                continue
            is_normal = any(link.to_node.type == 'NORMAL_MAP' for link in node.outputs['Color'].links)
            is_color = node.image.colorspace_settings.name == 'sRGB'
            channel = 'albedo' if is_color else 'normal' if is_normal else 'orm'
            source = Path(folder) / (channel + '.png')
            source.write_bytes(node.image.packed_file.data)
            pixels = _read(source)
            assert pixels.shape == (1024, 1024, 3)
            if is_color:
                rgb = pixels.astype(np.float32)
                # Preserve hue in the stock, adding cooler, reflected colour
                # to the blued metal at the dark end of the range.
                wood = np.clip((rgb[:,:,0]-rgb[:,:,2])/35, 0, 1)
                tint = np.array([9, 11, 13]) + wood[:,:,None]*np.array([1, -5, -9])
                rgb += tint * np.exp(-rgb/83)
                pixels = np.clip(rgb, 0, 255).astype(np.uint8)
            elif not is_normal:
                pixels[:,:,1] = np.maximum(pixels[:,:,1], 79)
            _install(node, review / f'raider-rifle-{channel}.jpg', pixels, 92 if is_normal else 90)


def _fabric(points, albedo, normal, orm, fleck, y0):
    """Panel construction, edge wear and stitch relief, evaluated in UV tiles."""
    x, y, z = points.transpose(2, 0, 1)
    rgb = albedo.astype(np.float32)
    red, green, blue = rgb.transpose(2, 0, 1)
    cloth = np.clip((red - blue - 12) / 27, 0, 1)
    hide = (red > green * 1.37) & (red > 45)
    valid = z > -100
    hood = (x > -12) & (x < 460) & (z > 1490) & (y < 68) & (y > -255) & (cloth > .36)
    sleeves = (z > 1180) & (z < 1490) & (abs(y) > 185) & (x > -112) & (x < 166)
    pants = (z > 264) & (z < 890) & (red > 60)
    boot = (z < 230) & valid
    vest = (z > 1030) & (z < 1235) & (x > 163) & (x < 310)
    pack = (x < -190) & (z > 1110) & (z < 1640)
    holster = (y < -184) & (z > 623) & (z < 900) & (red < 95)
    skin = (x > 90) & (z > 1170) & (z < 1450) & (red > 148) & (red > 1.29*green) & (green > 1.23*blue)

    # Dry canvas over the jacket, tightly woven olive webbing and a darker
    # saddle leather on the pack. Preserve the baked-in donor occlusion.
    rgb[hood] *= (1.03, 1.036, 1.08)
    rgb[pants] *= (.93, .96, 1.0)
    rgb[pack] *= (.86, .93, .99)
    rgb[vest] *= (.85, .91, .87)
    rgb[skin] *= (.965, 1.00, 1.055)

    # Ripstop and diagonal twill. Use low amplitude normals for fine yarns,
    # with the stronger relief reserved for the cut and sewn construction.
    u = np.arange(x.shape[1], dtype=np.float32)
    v = np.arange(y0, y0+x.shape[0], dtype=np.float32)[:, None]
    u, v = .5*u-.25, .5*v-.25
    yarn = np.sin(1.4*u + .55*v) * np.sin(1.46*v - .53*u)
    grain = cloth * np.where(hide, .36, 1).astype(np.float32)
    height = (.112*yarn + .024*fleck) * grain
    light = 1 + (.053*yarn + .016*fleck)*grain
    check = (np.cos(.33*u)**18 + np.cos(.33*v)**18)
    light[pants | hood | sleeves] -= .046*check[pants | hood | sleeves]
    height[pants | hood | sleeves] -= .07*check[pants | hood | sleeves]

    # Higher frequency thread ridges and edge fibres in the same weave.
    thread = (.65*np.sin(2.82*u + 1.1*v) + .35*np.cos(2.92*v - 1.06*u)) * (1+.16*fleck)
    textile = ((hood | pants | sleeves | vest) & ~hide) * np.clip((red-40)/54,0,1)
    light += (.048*thread + .017*fleck + .029*yarn) * textile
    height += (.071*thread + .016*fleck + .048*yarn) * textile
    light[hood | pants | sleeves] -= .019*check[hood | pants | sleeves]
    # Preserve the leather panels, with fine non-directional grain instead of twill.
    leather = (pack | boot) & (red > 35)
    pebble = .57*fleck + .215*(np.roll(fleck,1,0)+np.roll(fleck,-1,1))
    light[leather] += .058*pebble[leather]
    height[leather] += .085*pebble[leather]

    # Supple forearms have pores and soft colour variation, no textile checks.
    skin_mottle = np.sin(.37*x+.19*y)*np.cos(.26*z-.23*y) + .5*np.cos(.65*y+.82*z)
    light[skin] = 1 + .027*skin_mottle[skin] + .031*fleck[skin]
    height[skin] = .023*pebble[skin]

    # Shallow compressed folds around the elbow and above the boot. Long
    # directional gradients carry the change in tension across UV seams.
    for region, d in ((sleeves & ~skin, z-1310+.28*x+.0009*y*y),
                      (pants, z-400+.18*x-.0008*y*y+.24*y)):
        t = d[region]
        folded = np.exp(-.00024*t*t)*np.sin(.107*t + .55*np.sin(.208*t+.025*y[region]))
        light[region] += .039*folded
        height[region] += .65*folded

    def seam(mask, distance, along):
        # A folded dark channel, rolled lip and short spaced stitches.
        band = mask & (abs(distance) < 6)
        d = distance[band]
        hem = np.exp(-.32*d*d)
        lip = np.exp(-.48*(d-2.1)**2)
        stitch = np.exp(-1.1*(d-3.7)**2) * (along[band] % 6.5 < 4)
        light[band] += -.42*hem + .12*lip + .46*stitch
        height[band] += -.92*hem + .33*lip + .55*stitch

    # Two curved hood panels and a reinforced band just above the face.
    seam(hood & (z > 1560), abs(y+103+.24*(x-210)) - 71 - .13*(z-1700), x+z*.4)
    seam(hood & (x > 313) & (z > 1615), x + .56*(z-1650) - 428 + .002*(y+151)**2, y)
    seam(sleeves & (x < 90), z - 1372 + .35*x, x+y*.23)
    seam(pants & (abs(y) > 179) & (z > 324), x - .4*z + 78, z)
    seam(pants, z - 322 + .09*x, x + .5*y)
    seam(pants & (x > 176), z - 590 - .0018*(abs(y)-160)**2, y)
    seam(pack, z - 1504 + .53*(x+277), y + x*.24)
    seam(pack & (x < -334), z - 1260, y + x*.33)
    seam(hood & (z > 1560), abs(y+103+.24*(x-210)) - 77 - .13*(z-1700), x+z*.4)

    seam(vest, z - 1059 + .07*y, y)
    for center in (-191, -102, 8, 126):
        seam(vest, abs(y-center-.024*(z-1110))-31, z)
    seam(holster, z - 754 + .92*x, x + z*.17)
    seam(holster, x + .82*(z-752) - 88, z - x*.15)

    # The outsole curves up at the toe. Give leather a stitched welt and
    # leave the hard wearing tread substantially darker than the uppers.
    profile = z - 45 - .00054*(x-100)**2
    light[boot & (profile < -4)] *= .50
    seam(boot, profile, x + .6*y)
    seam(boot & (z > 57), x - 164 + .003*(abs(y)-172)**2, y + z*.36)
    seam(boot, z - 176, x-y*.33)

    # True tangent-space relief. The atlas is stored top down.
    dy, dx = np.gradient(height,.5)
    nx = (normal[:, :, 0].astype(np.float32)-127.5)/127.5 - dx
    ny = (normal[:, :, 1].astype(np.float32)-127.5)/127.5 + dy
    nz = np.maximum(.1, (normal[:, :, 2].astype(np.float32)-127.5)/127.5)
    length = np.sqrt(nx*nx + ny*ny + nz*nz)
    for i, axis in enumerate((nx, ny, nz)):
        normal[:, :, i] = 127.5 + 127.5*axis/length
    albedo[:] = np.clip(rgb*light[:, :, None]+.5, 0, 255)

    # Unpainted polymer and leather should not reflect like polished metal.
    rough = orm[:, :, 1]
    for mask, value in ((hood | sleeves | pants, 195), (pack, 175), (vest, 175),
                        (holster, 186), (boot, 141), (boot & (profile < -4), 175)):
        region = mask[::2, ::2]
        rough[region] = np.maximum(rough[region], value)
    orm[:, :, 2][(holster | pack | boot | hood | vest)[::2, ::2]] = 0
    orm[:, :, 1][skin[::2, ::2]] = 166


def _resolve(samples, normal=False):
    """Filter two samples per axis. Renormalize after averaging unit normals."""
    size = samples.shape[0] // 2
    result = np.empty((size, size, 3), np.uint8)
    for row in range(0, size, 128):
        block = samples[2*row:2*row+256].astype(np.float32)
        pixels = block.reshape(-1, 2, size, 2, 3).mean(axis=(1, 3))
        if normal:
            pixels -= 127.5
            pixels *= 127.5 / np.maximum(np.linalg.norm(pixels, axis=2, keepdims=True), 1)
            pixels += 127.5
        result[row:row+128] = np.clip(pixels + .5, 0, 255)
    return result


def _donor_maps(nodes, review):
    # Read packed donor bytes before replacing the node images. Blender and
    # the renderer share one atlas for both meshes and all ten enemies.
    with tempfile.TemporaryDirectory(dir=review) as folder:
        folder = Path(folder)
        for channel, node in nodes.items():
            (folder / (channel + '.jpg')).write_bytes(node.image.packed_file.data)
        subprocess.run(['node', str(Path(__file__).with_name('resample.cjs')), str(folder)], check=True)
        color, normal = (np.fromfile(folder / (key + '.raw'), np.uint8).reshape(8192, 8192, 3)
                         for key in ('albedo', 'normal'))
        orm = _read(folder / 'orm.jpg')
    rough = orm[:, :, 1].astype(np.float32) / 255
    cloth = np.clip((rough - .48) / .16, 0, 1)
    orm[:, :, 1] = np.round(255 * np.minimum(.92, rough + .10*cloth*cloth*(3-2*cloth)))
    return color, normal, orm


def is_trim(face, uv):
    if all(loop[uv].uv.x < .08 and .615 < loop[uv].uv.y < .674 for loop in face.loops):
        return True
    p = face.loops[0][uv].uv
    for x, y, half in PANELS.values():
        if abs(4096*p.x-x) < half and abs(4096*(1-p.y)-y) < half:
            return all(abs(4096*lp[uv].uv.x-x) < half and abs(4096*(1-lp[uv].uv.y)-y) < half for lp in face.loops)
    return False


def bake_wardrobe(hero, exports, review):
    """Bake the approved 8K weave after fitting the arms and reducing the wrist openings."""
    nodes = {}
    for node in hero.data.materials[0].node_tree.nodes:
        if node.type == 'TEX_IMAGE':
            is_normal = any(link.to_node.type == 'NORMAL_MAP' for link in node.outputs['Color'].links)
            channel = 'albedo' if node.image.colorspace_settings.name == 'sRGB' else 'normal' if is_normal else 'orm'
            nodes[channel] = node
    color, normal, orm = _donor_maps(nodes, review)
    size = color.shape[0]
    # Only project the original UV islands. Separate glove, mask and trim faces
    # deliberately reuse the same small set of finish swatches.
    surface = hero.data.copy()
    bm = bmesh.new()
    bm.from_mesh(surface)
    uv = bm.loops.layers.uv.active
    trim = [face for face in bm.faces if is_trim(face, uv)]
    bmesh.ops.delete(bm, geom=trim, context='FACES')
    bm.to_mesh(surface)
    bm.free()
    points = np.asarray([v.co[:] for v in surface.vertices], np.float32) * 1000
    positions = _project(surface, size, points)
    orm[:,:,0] = _occlusion(surface, size//2)
    bpy.data.meshes.remove(surface)
    rng = np.random.default_rng(314)
    fleck = rng.standard_normal((size, size), dtype=np.float32)
    # Evaluate with a four-sample halo. Keep the donor intact for neighboring
    # tiles to prevent the seam masks feeding back into the next tile.
    output_color, output_normal = np.empty_like(color), np.empty_like(normal)
    for start in range(0, size, 128):
        a, b = max(0, start-4), min(size, start+132)
        tile, row = slice(a, b), slice(start, start+128)
        rgb, nrm = color[tile].copy(), normal[tile].copy()
        _fabric(positions[tile], rgb, nrm, orm[a//2:b//2], fleck[tile], a)
        output_color[row] = rgb[start-a:start-a+128]
        output_normal[row] = nrm[start-a:start-a+128]
    color, normal = output_color, output_normal
    del fleck
    for key, ((r, g, b), rough, metal) in _FINISHES.items():
        u, v = PALETTE[key]
        x, y = int(u*size), int((1-v)*size)
        swatch = np.s_[y-64:y+64, x-80:x+80]
        assert positions[swatch][:, :, 2].max() < -100, 'Donor UVs overlap trim swatches'
        grain = rng.standard_normal((128, 160, 1), dtype=np.float32)
        color[swatch] = (1 + .057*grain) * (r, g, b)
        relief = grain[:, :, 0] * .036
        if key in ('welt', 'flap', 'webbing'):
            for rail in (-26, 26):
                for offset in range(-36, 36, 14):
                    color[y+offset:y+offset+8, x+rail-2:x+rail+2] = (158, 133, 91)
                    relief[64+offset:64+offset+8, 80+rail-2:80+rail+2] += .31
        ny, nx = np.gradient(relief)
        norm = np.sqrt(1 + nx*nx + ny*ny)
        normal[swatch] = np.stack([128-127*nx/norm, 128+127*ny/norm, 128+127/norm], axis=2)
        orm[y//2-32:y//2+32, x//2-40:x//2+40] = (255, rough*255, metal*255)
    _panels(color, normal, orm, positions, rng)
    del positions
    _install(nodes['albedo'], exports / 'raider-albedo.jpg', _resolve(color), 91)
    _install(nodes['normal'], exports / 'raider-normal.jpg', _resolve(normal, normal=True), 88)
    _install(nodes['orm'], exports / 'raider-orm.png', _resolve(orm), 100)


def _smooth(a, b, value):
    f = max(0, min(1, (value-a)/(b-a)))
    return f*f*(3-2*f)


def _weight_gear(obj):
    # Constrain the hard outer shell to the thigh, keeping the inner fabric
    # and retaining straps flexible. Hang the pack from its shoulder yoke.
    for v in obj.data.vertices:
        x, y, z = v.co
        # Fold the stray tip of the right lace under the cuff.
        if .018 < x < .09 and -.13 < y < -.07 and .135 < z < .19:
            v.co.y -= .025 * _smooth(.13, .104, -y) * _smooth(.19, .17, z)
        shell = _smooth(.224, .258, -y) * _smooth(.92, .86, z) * _smooth(.59, .635, z)
        pack = _smooth(-.13, -.255, x) * _smooth(1.075, 1.185, z) * _smooth(-.2, -.075, y)
        if shell or pack:
            blend = max(shell, pack)
            target = obj.vertex_groups.get('Pack' if pack else 'Thigh_R')
            if not target:
                continue
            weights = {g.group: g.weight*(1-blend) for g in v.groups}
            weights[target.index] = weights.get(target.index, 0) + blend
            for group, w in weights.items():
                obj.vertex_groups[group].add([v.index], w, 'REPLACE')


def _tailor(obj, detailed):
    """Seat bands on the actual mesh, resampling the lower LOD separately."""
    mesh = bmesh.new()
    mesh.from_mesh(obj.data)
    base_faces = list(mesh.faces)
    surface = BVHTree.FromBMesh(mesh)
    uv = mesh.loops.layers.uv.active
    skin = mesh.verts.layers.deform.active

    def pin(out, sample, thickness):
        p, _, idx, _ = surface.ray_cast(sample*.001, -out, 1)
        if p is None:
            raise ValueError(f'No trim support under {sample}')
        face = base_faces[idx]
        a, b, c = face.verts[:3]
        u, v = b.co-a.co, c.co-a.co
        n = u.cross(v)
        ab = (p-a.co).cross(v).dot(n)/n.length_squared
        ac = u.cross(p-a.co).dot(n)/n.length_squared
        weights = {}
        for donor, f in zip((a, b, c), (1-ab-ac, ab, ac)):
            for bone, value in donor[skin].items():
                weights[bone] = weights.get(bone, 0) + value*max(0, f)
        vertex = mesh.verts.new(p + out*(thickness*.001))
        for bone, value in weights.items():
            if value > .001:
                vertex[skin][bone] = value
        return vertex

    def quad(corners, finish, out):
        face = mesh.faces.new(corners)
        face.normal_update()
        panel = {'webbing':'strap', 'welt':'hide', 'leather':'hide', 'hem':'binding'}.get(finish)
        for lp, (a,b) in zip(face.loops, ((-1,-1), (1,-1), (1,1), (-1,1))):
            if panel:
                lp[uv].uv = panel_uv(panel, .5+.5*a, .5+.5*b)
            else:
                u, v = PALETTE[finish]
                lp[uv].uv = u+.004*a, v+.004*b
        if face.normal.dot(out) < 0:
            face.normal_flip()

    # Coordinates here are millimetres in the skinned neutral pose. The
    # front of each strap is raised while the sides sink into the garment.
    def strip(out, along, path, width, finish, rise=5, edge='welt'):
        out = Vector(out).normalized()
        along = Vector(along).normalized()
        if detailed:
            profile = ((-.5, -2), (-.40, rise), (.40, rise), (.5, -2))
        else:
            profile = ((-.48, rise), (.48, rise))
        prior = []
        for center in path:
            row = [pin(out, Vector(center) + along*(width*offset), h) for offset,h in profile]
            if prior:
                for j in range(len(row)-1):
                    color = edge if detailed and j != 1 else finish
                    quad((prior[j], prior[j+1], row[j+1], row[j]), color, out)
            prior = row

    def rivet(center, out, radius, height):
        out = Vector(out).normalized()
        across = out.orthogonal().normalized()
        up = out.cross(across)
        def ring(scale, lift):
            return [pin(out, Vector(center) + radius*scale*(a*across+b*up), lift)
                    for a,b in ((-1,-.48),(-.48,-1),(.48,-1),(1,-.48),(1,.48),(.48,1),(-.48,1),(-1,.48))]
        outer, cap = ring(1, height-3), ring(.77, height)
        for j in range(8):
            quad((outer[j-1], outer[j], cap[j], cap[j-1]), 'buckle', out)
        face = mesh.faces.new(cap)
        u,v = PALETTE['brass']
        for j, lp in enumerate(face.loops):
            lp[uv].uv = u + .003*math.sin(j*math.pi/4), v + .003*math.cos(j*math.pi/4)

    # Four insert pouches, each with a dark webbing pull tab, keeper and snap.
    for y, width in ((-191,46), (-102,61), (8,67), (126,60)):
        # Rounded flap with a dark binding around its lower edge.
        if detailed:
            prior = []
            for z, scale, height in ((1114,.54,0), (1124,.94,5), (1148,1,5), (1186,1,5), (1218,.97,0)):
                profile = ((-.50,0),(-.42,height),(0,height),(.42,height),(.50,0))
                row = [pin(Vector((1,0,0)),Vector((311,y+width*scale*off,z)),h) for off,h in profile]
                if prior:
                    for j in range(4):
                        finish = 'webbing' if j in (0,3) or z == 1124 else 'flap'
                        quad((prior[j],prior[j+1],row[j+1],row[j]),finish,Vector((1,0,0)))
                prior = row
        zs = (1083,1093,1109,1136,1162,1192,1220) if detailed else (1083,1118,1154,1212)
        strip((1,0,0),(0,1,0),[(311,y+.024*(z-1110),z) for z in zs], 21, 'webbing', 8)
        if detailed:
            strip((1,0,0),(0,0,1),[(311,y+off,1131) for off in (-19,-9,9,19)], 13, 'buckle', 12)
            rivet((311,y,1100), (1,0,0), 6, 11)

    # Canvas backpack, compression bands with reinforced leather fasteners.
    for y in (70, 244):
        zs = (1208,1235,1265,1294,1320,1350,1376,1403,1429,1463,1499)
        strip((-1,0,0),(0,1,0),[(-520,y+.05*(z-1350),z) for z in (zs if detailed else zs[::2])], 28, 'welt')
        for z in (1284,1404):
            offset = y+.05*(z-1350)
            strip((-1,0,0),(0,0,1),[(-520,offset+j,z) for j in (-21,-10,10,21)], 18, 'leather', 10)
            if detailed:
                rivet((-520,offset,z), (-1,0,0), 6, 13)
    # Rigid holster on the outside of the thigh. A webbing strap is
    # stitched over the shell while the paired retaining studs stay rigid.
    strip((0,-1,0),(1,0,-1),[(x,-430,766+x) for x in (-45,-35,-22,-12,0,9,15,28,36,47)], 24, 'buckle', 10)
    if detailed:
        for off in (0,108):
            strip((0,-1,0),(1,0,1),[(x+off,-430,742-x) for x in (-55,-40,-24,-7,12,31,46)], 10, 'plate', 6, 'rubber')
        for x in (-35, 22):
            rivet((x,-430,766+x),(0,-1,0), 6, 13)
    # Snap tabs on the cargo pocket.
    for x in (82,187):
        strip((0,1,0),(1,0,0),[(x,420,z) for z in (750,774,788,798,806,818,828,836)], 18, 'hem', 6)
        if detailed:
            rivet((x,420,764),(0,1,0),5,9)
    # Thread the laces over the boot upper, below the trouser cuff.
    for sign in (-1,1):
        normal = Vector((1,0,1)).normalized()
        rise = Vector((-1,0,1)).normalized()
        center = Vector((300, -183 if sign < 0 else 175, 300))
        for i in range(4):
            for d in (-1,1):
                step = Vector((0, 1, 0))*d
                across = rise*65 - step*23
                offsets = (-.5,-.28,0,.28,.5) if detailed else (-.5,0,.5)
                path = [center + step*(65*t) + rise*(i*21-12+21*t) for t in offsets]
                strip(normal,across,path,5,'welt',3 if d<0 else 5,'leather')
        if detailed:
            for d in (-1,1):
                path = [center + Vector((0,d*32,0)) + rise*j for j in (-24,-11,0,19,39,55,65)]
                strip(normal, (0,1,0), path, 9, 'welt', 4, 'leather')
    mesh.to_mesh(obj.data)
    mesh.free()
    obj.data.update()


def finish_wardrobe(hero, body):
    for obj in (hero, body):
        _weight_gear(obj)
        _tailor(obj, obj == hero)
