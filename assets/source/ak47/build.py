"""Export the authored AK assembly and install its local runtime asset.

Run from the repository:
  Blender --background --python-exit-code 1 --python assets/source/ak47/build.py

viewmodel_v2.py authors the arm budget, finish, the anatomical idle support grip and
the Reload clip into ak47.blend. On the finished base from glove_finish.py,
the reload bake also sculpts the hands and tailors the sleeves. This exporter
applies final cloth relief, stitching and textures once in memory. Authored marks are
checked here against apps/client/src/runtime/weapons/ak47ReloadMarks.ts.
This exporter does not regenerate anatomy, solve the grip, or author reloads.
Pass -- --blend PATH to select a different input. Both paths install the GLB.
"""
from pathlib import Path
import importlib.util
import hashlib
import json
import math
import re
import shutil
import sys
import bpy

SOURCE = Path(__file__).resolve().parent
ROOT = SOURCE.parents[2]
OUT = SOURCE / 'exports'
RUNTIME = ROOT / 'apps/client/public/assets/models/weapons/ak47-next'
BLEND = Path(sys.argv[sys.argv.index('--blend') + 1]).resolve() if '--blend' in sys.argv else SOURCE / 'ak47.blend'
OUT.mkdir(exist_ok=True)
RUNTIME.mkdir(parents=True, exist_ok=True)

def md5(path):
    return hashlib.md5(path.read_bytes()).hexdigest()

def reload_marks():
    """The marks ak47.blend was authored to; they must still match the TypeScript source of truth."""
    text = (ROOT / 'apps/client/src/runtime/weapons/ak47ReloadMarks.ts').read_text()
    duration = re.search(r'export const AK47_RELOAD_DURATION_S\s*=\s*([0-9]*\.?[0-9]+)\s*;', text)
    block = re.search(r'export const AK47_RELOAD_MARKS\s*=\s*Object\.freeze\(\{(.*?)\}\);', text, re.S)
    if not duration or not block:
        raise RuntimeError('Cannot parse ak47ReloadMarks.ts')
    marks = {k: float(v) for k, v in re.findall(r'^\s*([A-Za-z_]\w*)\s*:\s*([0-9]*\.?[0-9]+)\s*,?\s*$', block.group(1), re.M)}
    authored = json.loads(bpy.context.scene.get('reloadMarks', '{}'))
    if authored != {'durationSeconds': float(duration.group(1)), **marks}:
        raise RuntimeError(f'ak47.blend was authored to {authored}; ak47ReloadMarks.ts now says {marks}. Re-run viewmodel_v2.py.')
    return authored

def runtime_pose():
    """Viewmodel placement as the runtime applies it (Ak47AnimatedViewModel.ts is the source of truth)."""
    text = (ROOT / 'apps/client/src/runtime/weapons/Ak47AnimatedViewModel.ts').read_text()
    position = re.search(r'const BASE_POSITION = new Vector3\(([^)]*)\);', text)
    roll = re.search(r'const BASE_ROLL = (-?[0-9]*\.?[0-9]+);', text)
    scale = re.search(r'const VIEWMODEL_SCALE = ([0-9]*\.?[0-9]+);', text)
    fov = re.search(r'viewModelCamera = new PerspectiveCamera\(([0-9.]+),', text)
    yaw = re.search(r'this\.modelRoot\.rotation\.y = Math\.PI / 2;', text)
    if not (position and roll and scale and fov and yaw):
        raise RuntimeError('Cannot parse the viewmodel placement from Ak47AnimatedViewModel.ts')
    return {'position': [float(v) for v in position.group(1).split(',')], 'roll': float(roll.group(1)),
            'scale': float(scale.group(1)), 'modelYaw': math.pi / 2, 'verticalFov': float(fov.group(1)), 'aspect': 16 / 9,
            'source': 'repo://apps/client/src/runtime/weapons/Ak47AnimatedViewModel.ts'}

bpy.ops.wm.open_mainfile(filepath=str(BLEND))
if not bpy.context.scene.get('glove_finish'):
    raise RuntimeError(str(BLEND) + ' has no glove finish; run glove_finish.py after viewmodel_v2.py')
if not bpy.data.objects['L_Armature'].get('supportFit') or not all(
        bpy.data.objects[name].get('sculptedGlove') and bpy.data.objects[name].get('fittedClosure')
        for name in ('L_Armature', 'R_Armature')):
    raise RuntimeError('Bake the tailored viewmodel with viewmodel_v2.py --reload-only before export')
marks = reload_marks()
# ponytail: cap embedded textures at 2K for GitHub's file limit; use external
# asset storage if higher-resolution runtime textures become necessary.
for image in bpy.data.images:
    width, height = image.size
    if max(width, height) > 2048:
        scale = 2048 / max(width, height)
        image.scale(max(1, round(width * scale)), max(1, round(height * scale)))
        image.pack()
def export_pass(name):
    spec = importlib.util.spec_from_file_location(name, SOURCE / (name+'.py'))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module

stitch_triangles = export_pass('glove_detail').tailor()
material_pass = export_pass('finish_materials').finish_materials()
scene = bpy.context.scene
scene.frame_set(1)
root = bpy.data.objects['AK47_Rig']
rig = bpy.data.objects['L_Armature']
for name in ['MuzzleSocket', 'EjectionSocket', 'SupportGripAnchor', 'MagazineSeatedAnchor', 'MagazineGripAnchor', 'ThumbPadContact']:
    if name not in bpy.data.objects:
        raise RuntimeError('Missing authored anchor: ' + name)
if not bpy.data.objects.get('R_Armature') or not bpy.data.objects['R_Armature'].data.bones.get('GripHand'):
    raise RuntimeError('The two-hand assembly requires the mirrored right pistol-grip hand')
bpy.context.view_layer.update()
bpy.ops.object.select_all(action='DESELECT')
for ob in [root, *root.children_recursive]:
    ob.select_set(not ob.hide_render)
export = OUT / 'ak47.glb'
bpy.ops.export_scene.gltf(
    filepath=str(export), export_format='GLB', use_selection=True,
    export_animations=True, export_animation_mode='NLA_TRACKS',
    export_force_sampling=True, export_anim_slide_to_zero=True,
    export_yup=True, export_extras=True, export_vertex_color='ACTIVE',
    export_image_format='JPEG', export_jpeg_quality=90,
)

def step_magazine_scales(path):
    """The exporter samples every channel as LINEAR, so a magazine's show/hide scale key draws a part-size magazine
    between two frames (and puts the glove inside it). Magazines are shown at full size or hidden: their Reload
    scale channels are rewritten as STEP (the per-frame values are unchanged)."""
    data = path.read_bytes()
    json_len = int.from_bytes(data[12:16], 'little')
    gltf = json.loads(data[20:20 + json_len])
    rest = data[20 + json_len:]
    names = {i: node.get('name') for i, node in enumerate(gltf['nodes'])}
    # Count the actual exported skins. The editable file keeps the old
    # thumb guards hidden, so its modelling statistics include spare parts.
    triangles = sum(gltf['accessors'][part['indices']]['count'] // 3
                    for node in gltf['nodes'] if 'skin' in node
                    for part in gltf['meshes'][node['mesh']]['primitives'])
    stepped = 0
    for animation in gltf.get('animations', []):
        if animation.get('name') != 'Reload':
            continue
        for channel in animation['channels']:
            if channel['target']['path'] == 'scale' and names.get(channel['target'].get('node')) in ('Magazine', 'MagazineSpare'):
                animation['samplers'][channel['sampler']]['interpolation'] = 'STEP'
                stepped += 1
    if stepped != 2:
        raise RuntimeError(f'Expected the Reload scale channels of Magazine and MagazineSpare, found {stepped}')
    chunk = json.dumps(gltf, separators=(',', ':')).encode()
    chunk += b' ' * ((4 - len(chunk) % 4) % 4)
    body = len(chunk).to_bytes(4, 'little') + b'JSON' + chunk + rest
    path.write_bytes(data[:8] + (12 + len(body)).to_bytes(4, 'little') + body)
    return triangles

glove_report = json.loads(scene['gloveFinishReport'])
glove_report['contactOcclusionMin'] = material_pass['contactOcclusionMin']
glove_report['armTriangles'] = step_magazine_scales(export)
glove_report['stitchTriangles'] = stitch_triangles
glove_report['guards'].pop('Thumb guard', None)
# Source-space samples allow the capture tool to test glTF skinning parity.
positions = []
weight_errors = []
for ob in root.children_recursive:
    if ob.hide_render or ob.type != 'MESH' or not any(m.type == 'ARMATURE' for m in ob.modifiers):
        continue
    evaluated = ob.evaluated_get(bpy.context.evaluated_depsgraph_get())
    mesh = evaluated.to_mesh()
    positions.extend([list(ob.matrix_world @ v.co) for v in mesh.vertices])
    evaluated.to_mesh_clear()
    weight_errors.extend(abs(sum(g.weight for g in v.groups) - 1) for v in ob.data.vertices)
validation = {
    'joints': {bone.name: list(bone.head) for bone in rig.pose.bones},
    'deformedPositions': positions,
    'weightMaxError': max(weight_errors),
}
(OUT / 'idle-validation.json').write_text(json.dumps(validation) + '\n')
legacy = SOURCE / 'legacy/ak47.glb'
hand = SOURCE / 'hand-base-cc0.blend'
textures = ['urban-b-albedo.png', 'urban-b-normal.png', 'urban-b-occlusion.png']
material_sources = []
for asset, names in [
    ('leather_red_02', ['leather_red_02_coll1_4k.jpg', 'leather_red_02_nor_gl_4k.jpg', 'leather_red_02_arm_4k.jpg']),
    ('dark_wood', ['dark_wood_diff_4k.jpg', 'dark_wood_nor_gl_4k.jpg', 'dark_wood_arm_4k.jpg']),
    ('leather_white', ['leather_white_diff_4k.jpg', 'leather_white_nor_gl_4k.jpg', 'leather_white_arm_4k.jpg']),
    ('bi_stretch', ['bi_stretch_diff_2k.jpg', 'bi_stretch_nor_gl_2k.jpg', 'bi_stretch_arm_2k.jpg']),
    ('scuba_suede', ['scuba_suede_diff_2k.jpg', 'scuba_suede_nor_gl_2k.jpg', 'scuba_suede_arm_2k.jpg']),
    ('jersey_melange', ['jersey_melange_diff_2k.jpg', 'jersey_melange_nor_gl_2k.jpg', 'jersey_melange_arm_2k.jpg']),
]:
    for name in names:
        resolution = name.rsplit('_', 1)[1].split('.')[0]
        material_sources.append({
            'file': 'assets/source/ak47/textures/' + name,
            'source': 'https://dl.polyhaven.org/file/ph-assets/Textures/jpg/' + resolution + '/' + asset + '/' + name,
            'asset': 'https://polyhaven.com/a/' + asset,
            'license': 'CC0-1.0', 'md5': md5(SOURCE / 'textures' / name),
        })
finish_images = set()
for ob in root.children_recursive:
    if ob.type != 'MESH':
        continue
    for material in ob.data.materials:
        if not material or not material.node_tree:
            continue
        for node in material.node_tree.nodes:
            if node.type == 'TEX_IMAGE' and node.image and node.image.filepath:
                image_path = Path(bpy.path.abspath(node.image.filepath)).resolve()
                if image_path.parent == SOURCE / 'textures' and image_path.suffix == '.png':
                    finish_images.add(image_path)
manifest = {
    'name': 'AK47 Slate two-hand viewmodel',
    'source': 'repo://assets/source/ak47/build.py',
    'sourceMd5': md5(Path(__file__)),
    'blendSource': 'repo://assets/source/ak47/ak47.blend',
    'blendMd5': md5(BLEND),
    'maxEmbeddedTextureSize': 2048,
    'license': 'Existing AK: CC-BY-NC-4.0; hand topology: CC0; new rig and finish: project-original',
    'dependencies': [
        {'file': str(legacy.relative_to(ROOT)), 'source': 'https://sketchfab.com/3d-models/ak-47-384565b1779c450b90397232163e4e6d', 'author': 'lokeig', 'license': 'CC-BY-NC-4.0', 'md5': md5(legacy), 'usage': 'Existing repository weapon geometry and textures retained'},
        {'file': str(hand.relative_to(ROOT)), 'source': 'https://www.blender.org/download/demo-files/', 'author': 'Dan Ulrich / Blender Studio', 'license': 'CC0', 'md5': md5(hand), 'usage': 'Anatomical topology, mirrored and rigged as a left hand'},
    ],
    'generatedTexture': {
        'usage': 'Previous color atlas retained as the source of the idle contact-occlusion bake; live materials use the close-view finish below',
        'source': 'OpenAI built-in image_gen; user-selected B Urban Breacher design',
        'license': 'Project-original (AI-generated)',
        'prompt': 'assets/source/ak47/imagegen-prompt.txt',
        'promptMd5': md5(SOURCE / 'imagegen-prompt.txt'),
        'files': [{'file': 'assets/source/ak47/textures/' + name, 'md5': md5(SOURCE / 'textures' / name)} for name in textures],
        'derivatives': 'Tangent normals and idle contact occlusion baked in Blender from the generated atlas and source geometry',
    },
    'closeViewFinish': {
        'source': 'repo://assets/source/ak47/refine.py',
        'sourceMd5': md5(SOURCE / 'refine.py'),
        'license': 'CC0 scan derivatives and project-original geometry/ripstop',
        'materialSources': material_sources,
        'textures': [{'file': str(path.relative_to(ROOT)), 'md5': md5(path)} for path in sorted(finish_images)],
        'construction': 'Decimated anatomical glove with continuous palm/thumb/fingertip reinforcement, double stitching, sewn closure and pull tab, rolled cuff binding, tailored ripstop sleeve, machined rifle edge radii; glove, trims and sleeve finished by glove_finish.py (below)',
        'runtimeLighting': 'World-sampled sun key with shade detection, 2048px animated self-shadows, 16x anisotropic filtering',
    },
    'tailoring': {
        'scripts': [{'file': 'assets/source/ak47/' + name, 'md5': md5(SOURCE / name)}
                    for name in ['arm_tailoring.py', 'glove_sculpt.py', 'glove_detail.py', 'finish_materials.py']],
        'construction': 'Two palm joints and three skin correctives shape the thumb base, dorsal arch and wrist. The yoke follows the knit. Export contours the fingers and heel, rolls the elastic between fitted hems and follows the original seams with crowned strips in one mesh per glove. Sleeve topstitch and webbing use the retained cloth atlases.',
        'materials': material_pass,
    },
    'gloveFinish': {
        'source': 'repo://assets/source/ak47/glove_finish.py',
        'sourceMd5': md5(SOURCE / 'glove_finish.py'),
        'report': glove_report,
        'construction': 'Moulded knuckle bridge and proximal finger guards, flexible segmented relief over each thumb, reinforced suede palm with grip print, arched dorsal panel, fitted cuff and slate ripstop sleeves with a continuous hem and double topstitch',
        'bakes': 'Cycles rest-pose surface position, normal, ambient occlusion and guard curvature. The export pass updates the contact mask on the posed support hand and bakes the flexible thumb ribs into the existing maps.',
        'atlases': 'Glove (UVMap), trims and guards (BakeUV), sleeve (cylindrical BakeUV), each 2048 px colour, normal and ORM shared by both hands; ORM blue carries the left glove contact occlusion (metallic factor 0)',
        'materials': 'KHR_materials_sheen on the knit shell, cuff, suede, binding, strap and sleeve; persistent glTF occlusion on every arm material; the runtime multiplies the contact term in and fades it while the hand is away',
    },
    'coordinates': 'Metres; Blender +X forward, +Z up, -Y right; glTF +X forward, +Y up, +Z right',
    'runtimePose': runtime_pose(),
    'attachments': ['MuzzleSocket', 'EjectionSocket', 'SupportGripAnchor', 'RightGripAnchor', 'GripHand', 'MagazineSeatedAnchor', 'MagazineGripAnchor', 'ThumbPadContact', 'ThumbPadContact1', 'ThumbPadContact2'],
    'rightHand': {
        'source': 'repo://assets/source/ak47/right_hand.py',
        'sourceMd5': md5(SOURCE / 'right_hand.py'),
        'construction': 'Accepted left glove and skeleton mirrored into a right hand with corrected face winding; guards lifted onto the right glove from the left patches; trims sample the left atlases through the mirror',
        'grip': 'Right/rear palm support, three curled fingers on the pistol grip, opposed thumb and a fitted index pad just clear of the trigger',
        'animation': 'Anchored wrist with delayed flexion across the thumb, middle joints and outside fingers',
    },
    'animations': ['Idle', 'Fire', 'Reload'],
    'reload': {
        'source': 'repo://assets/source/ak47/viewmodel_v2.py',
        'sourceMd5': md5(SOURCE / 'viewmodel_v2.py'),
        'clips': {'Reload': marks['durationSeconds']},
        'timeline': 'repo://apps/client/src/runtime/weapons/ak47ReloadMarks.ts',
        'audioMarks': {k: v for k, v in marks.items() if k != 'durationSeconds'},
        'sequence': 'The support hand opens during the reach, closes around the magazine and carries it out of frame. The incoming pose has its own wrist, thumb and four finger shapes. The thumb and fingers release the prop before the hand returns to its idle pose.',
        'magazines': 'Magazine rocks about its front lug (0.008, 0, 0.055) in AK47_Rig space; MagazineSpare is the fresh magazine with a MagazineSpare_TopRound child; the two swap invisibly at the latch, co-located at the seat',
        'rifleMotion': 'Tilt and presentation authored in the clip on AK47_Rig, pivoting about the pistol grip, with small damped reactions to the paddle push, the yank, the incoming magazine, the hook, the pre-seat anticipation and the seat tap; no runtime procedural tilt',
        'handMotion': 'Baked arm IK shares rotation across the forearm. The upright first hold contrasts with a lower wrist-led second entrance and an inward turn. Separate finger arcs and pressure shapes gather the outer pair on the return.',
        'grips': {
            'helper': {'file': 'assets/source/ak47/hand_pose.py', 'md5': md5(SOURCE / 'hand_pose.py'), 'usage': 'Anatomical joint angles to digit quaternions (thumb MCP/IP flex about the calibrated pad hinge)'},
            'specs': [{'file': 'assets/source/ak47/grips/' + p.name, 'md5': md5(p)} for p in sorted((SOURCE / 'grips').glob('*.json'))],
            'usage': 'reload-fit defines the two grip poses and their motion. The idle file defines the handguard grip. The remove, insert and reach files document earlier poses.',
        },
        'armTriangles': '%d for both arms with the guards and sleeve folds (source 634k)' % glove_report['armTriangles'],
    },
    'files': [{'file': export.name, 'md5': md5(export)}],
}
(OUT / 'provenance.json').write_text(json.dumps(manifest, indent=2) + '\n')
shutil.copyfile(export, RUNTIME / 'ak47.glb')
shutil.copyfile(OUT / 'provenance.json', RUNTIME / 'provenance.json')
print(json.dumps({'source': str(BLEND), 'runtime': str(RUNTIME / 'ak47.glb'), 'md5': md5(export), 'weightMaxError': validation['weightMaxError']}))
