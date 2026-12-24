"""Fit the near mesh to the approved curved surface without flattening its UV seams."""
import bmesh
import bpy
import numpy as np
from mathutils import Vector

from wardrobe import is_trim


def _stable_edges(mesh, edges, obj, rig):
    """Exclude bends where a split would pull away from the skinned edge."""
    weights = np.zeros((len(mesh.verts), len(obj.vertex_groups)), np.float32)
    skin = mesh.verts.layers.deform.active
    for v in mesh.verts:
        for group, value in v[skin].items():
            weights[v.index, group] = value
    weights /= np.maximum(weights.sum(axis=1, keepdims=True), 1e-8)
    position = np.array([v.co for v in mesh.verts], np.float32)
    a, b = np.asarray([[v.index for v in edge.verts] for edge in edges]).T
    differences = weights[a] - weights[b]
    changing = np.flatnonzero(np.any(abs(differences) > 1e-5, axis=1))
    differences = differences[changing]
    vectors = (position[a] - position[b])[changing]
    peak = np.zeros(len(edges))
    animation = rig.animation_data
    scene = bpy.context.scene
    previous_frame = scene.frame_current
    samples = 0
    for track in animation.nla_tracks:
        action = track.strips[0].action
        animation.action = action
        animation.action_slot = action.slots[0]
        for frame in range(1, int(action.frame_range[1])+1):
            scene.frame_set(frame)
            rotations = np.array([
                (rig.pose.bones[g.name].matrix @ rig.data.bones[g.name].matrix_local.inverted()).to_3x3()
                for g in obj.vertex_groups
            ], np.float32)
            # Blending both positions and weights before skinning produces a
            # cross term of (Ma - Mb)(a - b)/4. Translations cancel exactly.
            delta = np.einsum('vk,kij->vij', differences, rotations)
            drift = .25*np.linalg.norm(np.einsum('vij,vj->vi', delta, vectors), axis=1)
            peak[changing] = np.maximum(peak[changing], drift)
            samples += 1
    animation.action = None
    scene.frame_set(previous_frame)
    return [e for e, error in zip(edges, peak) if error < .00042], samples


def _curvature(edge):
    """Tangent-plane midpoint of the master, tapered at creases and thin triangles."""
    a, b = edge.verts
    if min(a.co.z, b.co.z) < .012 or a.normal.dot(b.normal) < .4 or edge.calc_face_angle(1) > .79:
        return Vector()
    d = b.co - a.co
    delta = (b.normal - a.normal).dot(d) * .125
    altitude = min(f.calc_area() for f in edge.link_faces) * 2 / max(1e-7, d.length)
    limit = min(.00165 if a.co.z > 1.55 else .00095, altitude*.125, d.length*.072)
    return (a.normal + b.normal).normalized() * max(-limit, min(limit, delta))


def fit_hd_surface(obj, rig, triangle_budget):
    """Spend spare triangles on large silhouette errors. Fit the rest to the cage."""
    mesh = bmesh.new()
    mesh.from_mesh(obj.data)
    mesh.normal_update()
    uv = mesh.loops.layers.uv.active
    skin = mesh.verts.layers.deform.active
    faces = {f for f in mesh.faces if len(f.verts) == 3 and f.smooth and not is_trim(f, uv)}
    edges = [edge for edge in mesh.edges if all(f in faces or len(f.verts) == 3 for f in edge.link_faces)
             and any(f in faces for f in edge.link_faces)
             and len(set().union(*(v[skin].keys() for v in edge.verts))) <= 4]
    edges, frames = _stable_edges(mesh, edges, obj, rig)
    shifts = {edge: _curvature(edge) for edge in edges
              if edge.is_manifold and all(f in faces for f in edge.link_faces)}
    # Keep trim, hands, soles, hard features and rapidly changing skin weights
    # fixed. Fit the remaining smooth points to the average of adjacent arcs.
    offsets = {}
    for v in mesh.verts:
        if v.co.z > .012 and v.link_edges and all(e in shifts for e in v.link_edges):
            mean = sum((shifts[e] for e in v.link_edges), Vector()) / len(v.link_edges)
            offsets[v] = v.normal * (.6 * v.normal.dot(mean))

    # An interior split adds two triangles. Retain the exact HD midpoint at
    # the most visible arcs instead of paying for every interior tessellation.
    base = len(obj.data.loop_triangles)
    assert base <= triangle_budget
    ranked = sorted(shifts, key=lambda e: shifts[e].length * e.calc_length(), reverse=True)
    keep = ranked[:(triangle_budget-base)//2]
    # Blender can invalidate all BMesh references when splitting. Apply the
    # fit first. Resolve the new positions using the nearest split midpoint.
    arcs = [(e.verts[0], e.verts[1], shifts[e]) for e in keep]
    for v, offset in offsets.items():
        v.co += offset
    if keep:
        from mathutils.kdtree import KDTree
        targets = []
        lookup = KDTree(len(keep))
        for index, (a, b, shift) in enumerate(arcs):
            center = (a.co + b.co)*.5
            lookup.insert(center, index)
            targets.append(center + shift - (offsets.get(a, Vector()) + offsets.get(b, Vector()))*.5)
        lookup.balance()
        bmesh.ops.subdivide_edges(mesh, edges=keep, cuts=1, use_grid_fill=True)
        assigned = set()
        for v in mesh.verts:
            _, index, distance = lookup.find(v.co)
            if distance < .000001:
                assert index not in assigned
                v.co = targets[index]
                assigned.add(index)
        assert len(assigned) == len(keep)
    mesh.normal_update()
    mesh.to_mesh(obj.data)
    mesh.free()
    obj.data.update()
    obj.data.normals_split_custom_set([(0, 0, 0)] * len(obj.data.loops))
    return dict(clipFrames=frames, masterTriangles=base + 2*len(edges),
                retainedMidpoints=len(keep), fittedVertices=len(offsets))
