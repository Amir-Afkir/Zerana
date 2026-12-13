# /// script
# requires-python = ">=3.10"
# dependencies = ["numpy", "scipy"]
# ///
"""Refit the 1.8 m Grab3D Hiker to the game rig, offline.

uv run v2/scripts/fit-survivor-skin.py hiker.glb zerana-survivor.glb fitted.glb
The input mesh provides the final topology and clips. The original Hiker provides
the ankle and toe weights, so a previously fitted game mesh can be used as input.
"""

import argparse
import json
import struct
from functools import cache
from pathlib import Path

import numpy as np
from scipy.optimize import minimize
from scipy.sparse import coo_matrix, diags
from scipy.sparse.csgraph import connected_components, dijkstra
from scipy.spatial import cKDTree
from scipy.spatial.transform import Rotation, Slerp


class Hiker:
    def __init__(self, path):
        self.data = bytearray(path.read_bytes())
        length = struct.unpack_from('<I', self.data, 12)[0]
        self.doc = json.loads(self.data[20:20 + length])
        self.binary_start = 28 + length
        mesh = self.doc['meshes'][0]
        if mesh['name'] != 'hiker' or len(mesh['primitives']) != 1:
            raise ValueError('Expected the Grab3D Hiker mesh in its original coordinates')
        self.primitive = mesh['primitives'][0]
        self.attributes = {name: self.accessor(i) for name, i in self.primitive['attributes'].items()}
        self.nodes = self.doc['nodes']
        self.joints = self.doc['skins'][0]['joints']
        self.names = [self.nodes[i]['name'] for i in self.joints]

    def accessor(self, index):
        entry = self.doc['accessors'][index]
        view = self.doc['bufferViews'][entry['bufferView']]
        n = {'SCALAR': 1, 'VEC2': 2, 'VEC3': 3, 'VEC4': 4, 'MAT4': 16}[entry['type']]
        dtype = np.dtype({5121: 'u1', 5123: '<u2', 5125: '<u4', 5126: '<f4'}[entry['componentType']])
        offset = self.binary_start + view.get('byteOffset', 0) + entry.get('byteOffset', 0)
        return np.ndarray((entry['count'], n), dtype, self.data, offset,
                          (view.get('byteStride', n * dtype.itemsize), dtype.itemsize))

    def joint_world(self, translations, rotations, scales):
        rotation = Rotation.from_quat(rotations.reshape(-1, 4))
        local = np.broadcast_to(np.eye(4), (*rotations.shape[:2], 4, 4)).copy()
        local[:, :, :3, 3] = translations
        local[:, :, :3, :3] = rotation.as_matrix().reshape(*rotations.shape[:2], 3, 3) * scales[:, :, None, :]
        parents = {child: i for i, node in enumerate(self.nodes) for child in node.get('children', [])}

        @cache
        def world(i):
            matrix = local[:, i]
            return world(parents[i]) @ matrix if i in parents else matrix

        return np.stack([world(i) for i in self.joints], axis=1)

    def rest_trs(self, frames):
        return {key: np.repeat([[n.get(key, default) for n in self.nodes]], frames, axis=0).astype(float)
                for key, default in [('translation', [0, 0, 0]), ('rotation', [0, 0, 0, 1]), ('scale', [1, 1, 1])]}

    def pivots(self):
        trs = self.rest_trs(1)
        return self.joint_world(trs['translation'], trs['rotation'], trs['scale'])[0, :, :3, 3]

    def sampled_skin_matrices(self):
        inverse_bind = self.accessor(self.doc['skins'][0]['inverseBindMatrices']).reshape(-1, 4, 4).transpose(0, 2, 1)
        poses = []
        for clip in self.doc['animations']:
            samplers = clip['samplers']
            duration = max(self.accessor(s['input'])[-1, 0] for s in samplers)
            samples = np.arange(8) * duration / 8
            trs = self.rest_trs(len(samples))
            for channel in clip['channels']:
                node, path = channel['target']['node'], channel['target']['path']
                if path not in trs:
                    continue
                sampler = samplers[channel['sampler']]
                interpolation = sampler.get('interpolation', 'LINEAR')
                t = self.accessor(sampler['input']).ravel()
                v = self.accessor(sampler['output'])
                if interpolation == 'STEP' or len(t) == 1:
                    keys = (np.searchsorted(t, samples, side='right') - 1).clip(0, len(t) - 1)
                    trs[path][:, node] = v[keys]
                elif interpolation != 'LINEAR':
                    raise ValueError('Unsupported survivor clip interpolation: ' + interpolation)
                elif path == 'rotation':
                    trs[path][:, node] = Slerp(t, Rotation.from_quat(v))(samples.clip(t[0], t[-1])).as_quat()
                else:
                    trs[path][:, node] = np.column_stack([np.interp(samples, t, axis) for axis in v.T])
            poses.append(self.joint_world(trs['translation'], trs['rotation'], trs['scale']) @ inverse_bind)
        return np.concatenate(poses)


def smooth(low, high, value):
    t = np.clip((value - low) / (high - low), 0, 1)
    return t * t * (3 - 2 * t)


def surface_graph(mesh):
    p, vertex, weld = np.unique(mesh.attributes['POSITION'].round(6), axis=0, return_index=True, return_inverse=True)
    faces = weld[mesh.accessor(mesh.primitive['indices']).reshape(-1, 3)]
    edges = np.vstack([faces[:, [0, 1]], faces[:, [1, 2]], faces[:, [2, 0]]])
    a, b = np.unique(np.sort(edges, axis=1), axis=0).T
    lengths = np.linalg.norm(p[a] - p[b], axis=1)
    graph = coo_matrix((lengths, (a, b)), shape=(len(p), len(p))).tocsr()
    graph = graph + graph.T
    weights = graph.copy()
    weights.data = 1 / np.maximum(weights.data, .003)
    diffuse = diags(1 / np.asarray(weights.sum(1)).ravel()) @ weights
    return p, vertex, weld, graph, diffuse, np.column_stack([a, b])


def relax_seams(mesh, p, edges, joints, weights):
    """Reduce changes in seam length under the clip library, holding the rest of the garment fixed."""
    x, y, z = p.T
    sleeves = (abs(x) > .045) & (abs(x) < .32) & (y > 1.10) & (y < 1.53) & (z > -.15)
    trousers = (abs(x) < .22) & (y > .64) & (y < 1.03)
    adjustable = (sleeves | trousers) & (weights[:, 1] > .005)
    edges = edges[adjustable[edges].any(axis=1)]
    vertices, local = np.unique(edges, return_inverse=True)
    a, b = local.reshape(-1, 2).T
    rest_lengths = np.linalg.norm(p[vertices[a]] - p[vertices[b]], axis=1)[:, None]
    original = weights[vertices].astype(float)
    transforms = mesh.sampled_skin_matrices()[:, joints[vertices]]
    # Each candidate surface point is a weighted sum of its four joint positions.
    # Axes are vertex, pose, influence, XYZ. Centre on the current skinned surface.
    basis = (np.einsum('fvjkq,vq->vfjk', transforms[:, :, :, :3, :3], p[vertices])
             + transforms[:, :, :, :3, 3].transpose(1, 0, 2, 3))
    del transforms
    reference = np.einsum('vfjk,vj->vfk', basis, original)
    basis -= reference[:, :, None, :]
    incidence = coo_matrix((np.r_[np.ones(len(a)), -np.ones(len(a))],
                            (np.r_[a, b], np.tile(np.arange(len(a)), 2))),
                           shape=(len(vertices), len(edges))).tocsr()

    def energy(values):
        values = values.reshape(original.shape)
        total = values.sum(axis=1, keepdims=True)
        normalized = values / total
        shift = np.einsum('vfjk,vj->vfk', basis, normalized - original)
        surface = reference + shift
        directions = surface[a] - surface[b]
        lengths = np.linalg.norm(directions, axis=2).clip(1e-8)
        change = lengths - rest_lengths
        # Allow fabric to flex. Weight excessive local extensions and compressions
        # more strongly than small changes, and penalize displacement of the silhouette.
        error = change - np.clip(change, -(.003 + .22 * rest_lengths), .004 + .18 * rest_lengths)
        penalty = 1 + 2 * (error / .022) ** 2
        loss = .5 * np.sum(error ** 2 + error ** 4 / .022 ** 2) + .009 * np.sum(shift ** 2)
        forces = directions * (error * penalty / lengths)[:, :, None]
        gradient = (incidence @ forces.reshape(len(a), -1)).reshape(reference.shape) + .018 * shift
        gradient = np.einsum('vfjk,vfk->vj', basis, gradient)
        gradient -= np.sum(gradient * normalized, axis=1, keepdims=True)
        return loss, (gradient / total).ravel()

    # Keep memberships local. Fixed boundary vertices anchor the solve and the
    # original four-influence palette rules out leakage across nearby surfaces.
    radius = .40 * adjustable[vertices, None] * (original > .0001)
    low, high = np.maximum(0, original - radius), np.minimum(1, original + radius)
    low[:, 0] = np.maximum(low[:, 0], 1e-5)
    result = minimize(energy, original.ravel(), jac=True, method='L-BFGS-B', bounds=list(zip(low.ravel(), high.ravel())),
                      options={'maxiter': 90, 'maxcor': 7, 'ftol': 1e-6, 'gtol': 3e-5})
    fitted = result.x.reshape(original.shape)
    weights[vertices] = fitted / fitted.sum(axis=1, keepdims=True)


def fit(source, mesh):
    p, vertex, weld, graph, diffuse, edges = surface_graph(mesh)
    x, y, z = p.T
    ax = abs(x)
    joints = {name: i for i, name in enumerate(mesh.names)}
    if mesh.names != source.names:
        raise ValueError('Game and source joint palettes must match')
    # Decimation keeps original vertices. A nearest-surface transfer also verifies scale.
    dist, nearest = cKDTree(source.attributes['POSITION']).query(mesh.attributes['POSITION'][vertex])
    if dist.max() > 1e-5:
        raise ValueError('Game vertices no longer match their source in bind space')
    original = np.zeros((len(p), len(joints)))
    np.add.at(original, (np.arange(len(p))[:, None], source.attributes['JOINTS_0'][nearest]),
              source.attributes['WEIGHTS_0'][nearest])
    pivots = mesh.pivots()

    def region(inside, outside):
        to_in, to_out = [dijkstra(graph, indices=np.flatnonzero(seed), min_only=True, directed=False)
                         for seed in (inside, outside)]
        field = smooth(0, 1, to_out / (to_in + to_out + 1e-12))
        for _ in range(3):
            field = .55 * field + .45 * (diffuse @ field)
        return field.clip(0, 1)

    # Cut below the armpits. The sleeves are disconnected here even where they
    # almost touch the jacket. Measurements below are in metres in the bind pose.
    lower = np.flatnonzero(y < 1.239)
    _, parts = connected_components(graph[lower][:, lower], directed=False)
    arms = np.zeros(len(p), dtype=bool)
    for part in np.unique(parts):
        section = lower[parts == part]
        if ax[section].max() > .42:
            arms[section] = True
    body = (y < 1.239) & ~arms
    sleeve = region(arms | ((ax > .27) & (y < 1.427) & (z > -.088) & (z < .115)),
                    body | (ax < .11) | (y > 1.515) | ((z < -.10) & (ax < .195)))
    pack = region((z < -.158) & (y > 1.08) & (y < 1.62) & (ax < .178),
                  arms | (y < .973) | (z > .045) | ((y > 1.55) & (z > -.065)) | (ax > .22))
    head = region((y > 1.612) & (ax < .11) & (z > -.062),
                  (y < 1.485) | (ax > .145) | (z < -.123))

    # Ribcage carries the backpack. Only the shoulder caps follow the clavicles.
    torso = np.zeros_like(original)
    low, middle, high = smooth(.94, 1.15, y), smooth(1.11, 1.31, y), smooth(1.24, 1.45, y)
    for bone, fraction in [('Hips', 1 - low), ('Spine02', low * (1 - middle)),
                           ('Spine01', middle * (1 - high)), ('Spine', high)]:
        torso[:, joints[bone]] = fraction
    torso /= torso.sum(1)[:, None]
    neck = smooth(1.445, 1.56, y) * (1 - smooth(1.51, 1.61, y)) * (1 - pack)
    torso *= ((1 - neck) * (1 - head))[:, None]
    torso[:, joints['neck']] += neck * (1 - head)
    torso[:, joints['Head']] += head
    torso *= 1 - pack[:, None]
    torso[:, joints['Spine01']] += .85 * pack
    torso[:, joints['Spine']] += .15 * pack

    for side, sign in [('Left', 1), ('Right', -1)]:
        clavicle, arm, forearm, hand = [joints[side + bone] for bone in ('Shoulder', 'Arm', 'ForeArm', 'Hand')]
        cap = (smooth(.075, .230, ax) * (1 - smooth(.16, .27, abs(z - .035)))
               * smooth(1.22, 1.415, y) * (1 - smooth(1.445, 1.54, y)) * (1 - head) * (1 - pack) * (x * sign > 0))
        torso *= 1 - cap[:, None]
        torso[:, clavicle] += cap
        upper_axis = pivots[forearm] - pivots[arm]
        lower_axis = pivots[hand] - pivots[forearm]
        upper_axis /= np.linalg.norm(upper_axis)
        lower_axis /= np.linalg.norm(lower_axis)
        elbow = smooth(-.097, .098, (p - pivots[forearm]) @ ((upper_axis + lower_axis) / 2))
        wrist = smooth(-.051, .053, (p - pivots[hand]) @ lower_axis)
        amount = sleeve * (x * sign > 0)
        torso *= 1 - amount[:, None]
        torso[:, arm] += amount * (1 - elbow)
        torso[:, forearm] += amount * elbow * (1 - wrist)
        torso[:, hand] += amount * elbow * wrist

    # Route each trouser leg through its own connected surface up to the crotch.
    lower = np.flatnonzero((y < .783) & (ax < .33))
    _, parts = connected_components(graph[lower][:, lower], directed=False)
    vertex_ids = np.arange(len(p))
    left_leg = np.isin(vertex_ids, lower[parts == parts[np.argmax(x[lower])]])
    right_leg = np.isin(vertex_ids, lower[parts == parts[np.argmin(x[lower])]])
    left = region(left_leg | ((x > .085) & (x < .29) & (y < .952)),
                  right_leg | ((x < -.085) & (x > -.29) & (y < .952)))
    outer = smooth(.018, .138, ax)
    hips = smooth(.69 + .085 * outer, .94 + .06 * outer, y)
    legs = np.zeros_like(original)
    legs[:, joints['Hips']] = hips
    for side, fraction in [('Left', left), ('Right', 1 - left)]:
        thigh, *below = [joints[side + bone] for bone in ('UpLeg', 'Leg', 'Foot', 'ToeBase')]
        amount = fraction * (1 - hips)
        legs[:, thigh] = amount * (1 - original[:, below].sum(1).clip(0, 1))
        legs[:, below] = original[:, below] * amount[:, None]

    upper = np.maximum(smooth(.92, 1.02, y), sleeve)[:, None]
    fitted = legs * (1 - upper) + torso * upper
    for _ in range(10):
        fitted = .57 * fitted + .43 * (diffuse @ fitted)
    strongest = np.argsort(-fitted, axis=1, kind='stable')[:, :4]
    weights = np.take_along_axis(fitted, strongest, axis=1)
    weights /= weights.sum(1)[:, None]
    relax_seams(mesh, p, edges, strongest, weights)
    if not np.all(np.isfinite(weights)) or np.any(weights < 0):
        raise ValueError('Invalid skin weights')
    mesh.attributes['JOINTS_0'][:] = strongest[weld]
    mesh.attributes['WEIGHTS_0'][:] = weights[weld]


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('source', type=Path)
    parser.add_argument('game_mesh', type=Path)
    parser.add_argument('output', type=Path)
    args = parser.parse_args()
    mesh = Hiker(args.game_mesh)
    fit(Hiker(args.source), mesh)
    args.output.write_bytes(mesh.data)
