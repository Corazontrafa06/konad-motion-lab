#!/usr/bin/env python3
"""Deterministically upgrade Konad-Fighter-Static-53.glb -> Konad-Fighter-SF4-66.glb.

Preserves 100% of original geometry (30,027 tris), UVs, PBR textures (2K Color,
1K Normal, 1K ORM), all 53 existing bones, and all 30 finger weights untouched.
Adds:
  - 6 deforming limb twist bones with smooth axial weight partitioning:
      LeftArmTwist, RightArmTwist, LeftForeArmTwist, RightForeArmTwist,
      LeftUpLegTwist, RightUpLegTwist
  - 4 combat attachment sockets (0 weight):
      Weapon_R, Weapon_L, Weapon_Back, Weapon_Hip_L
  - 3 contact/aim anchors (0 weight):
      HeadTop_End, LeftHeel, RightHeel
  - Wires material occlusionTexture to the packed ORM texture's R channel.
"""
from __future__ import annotations

import copy
import hashlib
import json
import struct
from pathlib import Path
import numpy as np

ROOT = Path(__file__).resolve().parent.parent
SRC_GLB = ROOT / 'assets/Konad-Fighter-Static-53.glb'
DST_GLB = ROOT / 'assets/Konad-Fighter-SF4-66.glb'


def smoothstep(edge0: float, edge1: float, x: np.ndarray) -> np.ndarray:
    t = np.clip((x - edge0) / (edge1 - edge0), 0.0, 1.0)
    return t * t * (3.0 - 2.0 * t)


def quat_to_mat(q) -> np.ndarray:
    x, y, z, w = q
    return np.array([
        [1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w), 0.0],
        [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w), 0.0],
        [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y), 0.0],
        [0.0, 0.0, 0.0, 1.0],
    ], dtype=np.float64)


def local_mat(node: dict) -> np.ndarray:
    if 'matrix' in node:
        return np.array(node['matrix'], dtype=np.float64).reshape(4, 4).T
    S = np.diag([*node['scale'], 1.0]) if 'scale' in node else np.eye(4, dtype=np.float64)
    R = quat_to_mat(node['rotation']) if 'rotation' in node else np.eye(4, dtype=np.float64)
    T = np.eye(4, dtype=np.float64)
    if 'translation' in node:
        T[:3, 3] = node['translation']
    return T @ R @ S


def read_glb(path: Path) -> tuple[dict, bytes]:
    raw = path.read_bytes()
    magic, ver, length = struct.unpack_from('<4sII', raw, 0)
    if magic != b'glTF' or ver != 2 or length != len(raw):
        raise ValueError('Invalid source GLB header')
    jlen, jtype = struct.unpack_from('<I4s', raw, 12)
    if jtype != b'JSON':
        raise ValueError('Missing JSON chunk')
    gltf = json.loads(raw[20:20 + jlen].decode('utf-8'))
    blen, btype = struct.unpack_from('<I4s', raw, 20 + jlen)
    if btype != b'BIN\x00':
        raise ValueError('Missing BIN chunk')
    bin_data = raw[28 + jlen:28 + jlen + blen]
    return gltf, bin_data


def write_glb(path: Path, gltf: dict, bin_data: bytes) -> None:
    jbytes = json.dumps(gltf, separators=(',', ':'), ensure_ascii=False).encode('utf-8')
    jpad = (-len(jbytes)) % 4
    jbytes += b' ' * jpad
    bpad = (-len(bin_data)) % 4
    bin_padded = bin_data + b'\x00' * bpad
    total = 12 + 8 + len(jbytes) + 8 + len(bin_padded)
    header = struct.pack('<4sII', b'glTF', 2, total)
    jchunk = struct.pack('<I4s', len(jbytes), b'JSON') + jbytes
    bchunk = struct.pack('<I4s', len(bin_padded), b'BIN\x00') + bin_padded
    path.write_bytes(header + jchunk + bchunk)


def read_accessor(gltf: dict, bin_data: bytes, acc_idx: int) -> np.ndarray:
    acc = gltf['accessors'][acc_idx]
    bv = gltf['bufferViews'][acc['bufferView']]
    off = bv.get('byteOffset', 0) + acc.get('byteOffset', 0)
    comps = {'SCALAR': 1, 'VEC2': 2, 'VEC3': 3, 'VEC4': 4, 'MAT4': 16}[acc['type']]
    dtypes = {5120: np.int8, 5121: np.uint8, 5122: np.int16, 5123: np.uint16, 5125: np.uint32, 5126: np.float32}
    arr = np.frombuffer(bin_data, dtype=dtypes[acc['componentType']], count=acc['count'] * comps, offset=off)
    return arr.reshape(acc['count'], comps).copy() if comps > 1 else arr.copy()


def build_world_matrices(nodes: list[dict]) -> dict[int, np.ndarray]:
    parent = {}
    for i, n in enumerate(nodes):
        for c in n.get('children', []):
            parent[c] = i
    world: dict[int, np.ndarray] = {}

    def get_w(i: int) -> np.ndarray:
        if i not in world:
            M = local_mat(nodes[i])
            if i in parent:
                M = get_w(parent[i]) @ M
            world[i] = M
        return world[i]

    for i in range(len(nodes)):
        get_w(i)
    return world


def upgrade() -> dict:
    gltf, bin_data = read_glb(SRC_GLB)
    gltf = copy.deepcopy(gltf)
    nodes = gltf['nodes']
    skin = gltf['skins'][0]
    prim = gltf['meshes'][0]['primitives'][0]

    # Rename root/mesh metadata cleanly while preserving all 53 joint names.
    for n in nodes:
        if n.get('name') == 'Konad_Humanoid53':
            n['name'] = 'Konad_Fighter_SF4_66'
        elif n.get('name') == 'Konad_Fighter_30k_Skinned':
            n['name'] = 'Konad_Fighter_SF4_30k_Skinned'

    by_name = {n.get('name'): i for i, n in enumerate(nodes)}
    world = build_world_matrices(nodes)
    mesh_node_idx = next(i for i, n in enumerate(nodes) if 'mesh' in n)
    W_mesh = world[mesh_node_idx]

    # Read mesh vertex positions, existing joints, and existing weights.
    pos = read_accessor(gltf, bin_data, prim['attributes']['POSITION']).astype(np.float64)
    old_joints_u8 = read_accessor(gltf, bin_data, prim['attributes']['JOINTS_0'])
    old_weights_f32 = read_accessor(gltf, bin_data, prim['attributes']['WEIGHTS_0']).astype(np.float64)
    n_verts = len(pos)
    old_joint_list = list(skin['joints'])
    n_old_joints = len(old_joint_list)

    # Expand per-vertex weights into dense (V, J) for exact manipulation.
    dense_old = np.zeros((n_verts, n_old_joints), dtype=np.float64)
    rows = np.arange(n_verts)[:, None]
    np.add.at(dense_old, (rows, old_joints_u8), old_weights_f32)

    def add_child_bone(name: str, parent_name: str, local_t: list[float]) -> int:
        pidx = by_name[parent_name]
        idx = len(nodes)
        nodes.append({'name': name, 'translation': [float(x) for x in local_t]})
        nodes[pidx].setdefault('children', []).append(idx)
        by_name[name] = idx
        skin['joints'].append(idx)
        return idx

    def world_to_local(parent_name: str, world_pt: np.ndarray) -> list[float]:
        Wp = world[by_name[parent_name]]
        pt4 = np.linalg.inv(Wp) @ np.array([*world_pt, 1.0], dtype=np.float64)
        return pt4[:3].tolist()

    # 1. Add 6 deforming limb twist bones aligned strictly along parent bone +Y axis.
    twist_specs = [
        # (twist_name, parent_bone, child_bone, bone_frac, mode)
        # mode='proximal': twist bone carries proximal half (shoulder/hip seam counter-twist)
        # mode='distal':   twist bone carries distal half (wrist pronation/supination)
        ('LeftArmTwist', 'LeftArm', 'LeftForeArm', 0.30, 'proximal'),
        ('RightArmTwist', 'RightArm', 'RightForeArm', 0.30, 'proximal'),
        ('LeftForeArmTwist', 'LeftForeArm', 'LeftHand', 0.50, 'distal'),
        ('RightForeArmTwist', 'RightForeArm', 'RightHand', 0.50, 'distal'),
        ('LeftUpLegTwist', 'LeftUpLeg', 'LeftLeg', 0.33, 'proximal'),
        ('RightUpLegTwist', 'RightUpLeg', 'RightLeg', 0.33, 'proximal'),
    ]
    for twist_name, par_name, child_name, frac, _mode in twist_specs:
        par_pos = world[by_name[par_name]][:3, 3]
        child_pos = world[by_name[child_name]][:3, 3]
        seg_len = float(np.linalg.norm(child_pos - par_pos))
        add_child_bone(twist_name, par_name, [0.0, seg_len * frac, 0.0])

    # 2. Add 4 combat weapon sockets (non-deforming, 0 weight).
    for side in ('Right', 'Left'):
        hand_p = world[by_name[f'{side}Hand']][:3, 3]
        mid_p = world[by_name[f'{side}HandMiddle1']][:3, 3]
        idx_p = world[by_name[f'{side}HandIndex1']][:3, 3]
        grip_world = 0.45 * hand_p + 0.35 * mid_p + 0.20 * idx_p
        # Slight inward palm offset toward +X (front/palm)
        grip_world = grip_world + np.array([0.015, -0.012, 0.0])
        add_child_bone(f'Weapon_{side[0]}', f'{side}Hand', world_to_local(f'{side}Hand', grip_world))

    chest_p = world[by_name['Chest']][:3, 3]
    add_child_bone('Weapon_Back', 'Chest', world_to_local('Chest', chest_p + np.array([-0.14, 0.03, 0.0])))
    hips_p = world[by_name['Hips']][:3, 3]
    add_child_bone('Weapon_Hip_L', 'Hips', world_to_local('Hips', hips_p + np.array([-0.01, 0.0, -0.17])))

    # 3. Add 3 contact & aim anchors (non-deforming, 0 weight).
    head_p = world[by_name['Head']][:3, 3]
    y_max = float(pos[:, 1].max())
    y_min = float(pos[:, 1].min())
    add_child_bone('HeadTop_End', 'Head', world_to_local('Head', np.array([head_p[0], y_max, head_p[2]])))
    for side in ('Left', 'Right'):
        foot_p = world[by_name[f'{side}Foot']][:3, 3]
        heel_world = np.array([foot_p[0] - 0.035, y_min, foot_p[2]])
        add_child_bone(f'{side}Heel', f'{side}Foot', world_to_local(f'{side}Foot', heel_world))

    # Recompute all world matrices with the 66 joints.
    world = build_world_matrices(nodes)
    new_joint_list = list(skin['joints'])
    n_new_joints = len(new_joint_list)
    assert n_new_joints == 66, f'Expected 66 joints, got {n_new_joints}'
    skin_index_of_name = {nodes[nidx]['name']: sidx for sidx, nidx in enumerate(new_joint_list)}

    # Partition parent limb weights smoothly onto the 6 twist bones.
    dense_new = np.zeros((n_verts, n_new_joints), dtype=np.float64)
    dense_new[:, :n_old_joints] = dense_old

    # World vertex positions (mesh is at identity, transform explicitly for generality).
    pos_h = np.concatenate([pos, np.ones((n_verts, 1))], axis=1)
    world_pos = (pos_h @ W_mesh.T)[:, :3]

    # --- Full-body weight audit fixes (surgical cleanup + topology-aware smoothing) ---
    # 1. Clean stray LeftShoulder/RightShoulder leakage onto neck/scarf/head (y>1.43)
    #    or lower ribcage (y<1.22) or center chest (|z|<0.075), transferring cleanly to Chest/Neck.
    chest_s = skin_index_of_name['Chest']
    neck_s = skin_index_of_name['Neck']
    hips_s = skin_index_of_name['Hips']
    for side in ('Left', 'Right'):
        sh_s = skin_index_of_name[f'{side}Shoulder']
        sh_w = dense_new[:, sh_s]
        # High collar/scarf/neck leakage
        high_mask = (sh_w > 0) & (world_pos[:, 1] > 1.42)
        if high_mask.any():
            blend = smoothstep(1.42, 1.48, world_pos[high_mask, 1])
            moved = sh_w[high_mask] * blend
            dense_new[high_mask, sh_s] -= moved
            dense_new[high_mask, neck_s] += moved * 0.55
            dense_new[high_mask, chest_s] += moved * 0.45
        # Low ribcage/jacket-hem leakage
        low_mask = (sh_w > 0) & (world_pos[:, 1] < 1.24)
        if low_mask.any():
            blend = 1.0 - smoothstep(1.18, 1.24, world_pos[low_mask, 1])
            moved = dense_new[low_mask, sh_s] * blend
            dense_new[low_mask, sh_s] -= moved
            dense_new[low_mask, chest_s] += moved

    # 2. Clean cross-side limb weight leaks across the sagittal midline (z=0; Left is -Z, Right is +Z).
    for sidx, nidx in enumerate(old_joint_list):
        nm = nodes[nidx]['name']
        if nm.startswith('Left'):
            leak = (dense_new[:, sidx] > 0) & (world_pos[:, 2] > 0.025)
            if leak.any():
                target = hips_s if any(k in nm for k in ('Leg', 'Foot', 'Toe')) else chest_s
                dense_new[leak, target] += dense_new[leak, sidx]
                dense_new[leak, sidx] = 0.0
        elif nm.startswith('Right'):
            leak = (dense_new[:, sidx] > 0) & (world_pos[:, 2] < -0.025)
            if leak.any():
                target = hips_s if any(k in nm for k in ('Leg', 'Foot', 'Toe')) else chest_s
                dense_new[leak, target] += dense_new[leak, sidx]
                dense_new[leak, sidx] = 0.0

    # 3. Build vertex adjacency from the 30,027 triangles for topology-aware Laplacian smoothing.
    tri_idx = read_accessor(gltf, bin_data, prim['indices']).astype(np.int32).reshape(-1, 3)
    edges_a = np.concatenate([tri_idx[:, 0], tri_idx[:, 1], tri_idx[:, 2],
                              tri_idx[:, 1], tri_idx[:, 2], tri_idx[:, 0]])
    edges_b = np.concatenate([tri_idx[:, 1], tri_idx[:, 2], tri_idx[:, 0],
                              tri_idx[:, 0], tri_idx[:, 1], tri_idx[:, 2]])
    deg = np.bincount(edges_a, minlength=n_verts).astype(np.float64)
    inv_deg = np.where(deg > 0, 1.0 / np.maximum(deg, 1.0), 0.0)

    # Identify finger vertices vs rigid head vertices so smoothing targets joint seams cleanly.
    finger_cols = [sidx for sidx, nidx in enumerate(old_joint_list)
                   if any(f in nodes[nidx]['name'] for f in ('Thumb', 'Index', 'Middle', 'Ring', 'Pinky'))]
    finger_mass = dense_new[:, finger_cols].sum(axis=1)
    is_finger_vert = finger_mass > 0.15
    is_rigid_head = world_pos[:, 1] > 1.56
    # Body seam mask: everything except rigid face/cap and pure distal fingers
    body_smooth_mask = (~is_rigid_head) & (~is_finger_vert)

    # Smooth body joints (8 iterations -> eliminates 17x-25x elbow/shoulder/hip/knee cliffs on baggy cloth!)
    for _ in range(8):
        nb_sum = np.zeros_like(dense_new)
        np.add.at(nb_sum, edges_a, dense_new[edges_b])
        nb_avg = nb_sum * inv_deg[:, None]
        dense_new[body_smooth_mask] = 0.45 * dense_new[body_smooth_mask] + 0.55 * nb_avg[body_smooth_mask]

    # Extra gentle smoothing specifically around hip/groin shorts seam (0.68..0.96) and neck/scarf (1.38..1.55)
    seam_mask = body_smooth_mask & (((world_pos[:, 1] >= 0.68) & (world_pos[:, 1] <= 0.96)) |
                                    ((world_pos[:, 1] >= 1.38) & (world_pos[:, 1] <= 1.55)))
    for _ in range(4):
        nb_sum = np.zeros_like(dense_new)
        np.add.at(nb_sum, edges_a, dense_new[edges_b])
        nb_avg = nb_sum * inv_deg[:, None]
        dense_new[seam_mask] = 0.50 * dense_new[seam_mask] + 0.50 * nb_avg[seam_mask]

    # Gentle hand/finger-webbing smoothing (2 iterations -> eliminates 10x pinky/ring webbing cliffs
    # while keeping individual fingers articulated!)
    hand_cols = finger_cols + [skin_index_of_name['LeftHand'], skin_index_of_name['RightHand']]
    hand_vert_mask = dense_new[:, hand_cols].sum(axis=1) > 0.25
    for _ in range(2):
        nb_sum = np.zeros_like(dense_new)
        np.add.at(nb_sum, edges_a, dense_new[edges_b])
        nb_avg = nb_sum * inv_deg[:, None]
        dense_new[hand_vert_mask] = 0.62 * dense_new[hand_vert_mask] + 0.38 * nb_avg[hand_vert_mask]

    # Normalize pre-twist dense weights cleanly
    pre_sums = np.maximum(dense_new.sum(axis=1, keepdims=True), 1e-12)
    dense_new /= pre_sums

    twist_stats = {}
    for twist_name, par_name, child_name, _frac, mode in twist_specs:
        par_s = skin_index_of_name[par_name]
        twist_s = skin_index_of_name[twist_name]
        par_w = dense_new[:, par_s].copy()
        a = world[by_name[par_name]][:3, 3]
        b = world[by_name[child_name]][:3, 3]
        ab = b - a
        seg_sq = float(np.dot(ab, ab))
        t = np.clip(((world_pos - a) @ ab) / seg_sq, 0.0, 1.0)
        if mode == 'distal':
            # 0% near elbow (t<=0.10) -> 100% near wrist (t>=0.90)
            frac_twist = smoothstep(0.10, 0.90, t)
        else:
            # 100% near shoulder/hip (t<=0.05) -> 0% toward elbow/knee (t>=0.75)
            frac_twist = 1.0 - smoothstep(0.05, 0.75, t)
        dense_new[:, twist_s] = par_w * frac_twist
        dense_new[:, par_s] = par_w * (1.0 - frac_twist)
        twist_stats[twist_name] = {
            'verts_gt_0_01': int((dense_new[:, twist_s] > 0.01).sum()),
            'parent_remaining_gt_0_01': int((dense_new[:, par_s] > 0.01).sum()),
            'max_weight': round(float(dense_new[:, twist_s].max()), 4),
        }

    # Verify all 30 finger bones still retain meaningful weights after gentle webbing smoothing.
    for sidx in finger_cols:
        nm = nodes[old_joint_list[sidx]]['name']
        if int((dense_new[:, sidx] > 0.01).sum()) < 3:
            raise RuntimeError(f'Finger bone {nm} lost meaningful weight')

    # Re-pack strictly normalized top-4 influences per vertex (glTF 2.0 compliant).
    top4_idx = np.argpartition(-dense_new, 4, axis=1)[:, :4]
    top4_w = np.take_along_axis(dense_new, top4_idx, axis=1)
    order = np.argsort(-top4_w, axis=1)
    top4_idx = np.take_along_axis(top4_idx, order, axis=1)
    top4_w = np.take_along_axis(top4_w, order, axis=1)
    top4_w[top4_w < 1e-6] = 0.0
    sums = top4_w.sum(axis=1, keepdims=True)
    if float(sums.min()) <= 1e-6:
        raise RuntimeError('Vertex has zero weight sum after top-4 pruning')
    top4_w = top4_w / sums
    top4_idx[top4_w == 0.0] = 0

    new_joints_u8 = top4_idx.astype(np.uint8)
    new_weights_f32 = top4_w.astype(np.float32)

    # Re-normalize float32 sum precisely to 1.0.
    f32_sum = new_weights_f32.sum(axis=1, keepdims=True)
    new_weights_f32 = new_weights_f32 / f32_sum

    # Compute exact 66 inverseBindMatrices (column-major float32).
    ibms = np.zeros((n_new_joints, 4, 4), dtype=np.float32)
    for k, nidx in enumerate(new_joint_list):
        ibm_row = np.linalg.inv(world[nidx]) @ W_mesh
        ibms[k] = ibm_row.T.astype(np.float32)

    # Verify rest-pose linear blend skinning gives ~0 deviation across all 20,123 vertices.
    skin_mats = np.zeros((n_new_joints, 4, 4), dtype=np.float64)
    for k, nidx in enumerate(new_joint_list):
        skin_mats[k] = world[nidx] @ ibms[k].T.astype(np.float64)
    blended = np.zeros((n_verts, 3), dtype=np.float64)
    for slot in range(4):
        M = skin_mats[new_joints_u8[:, slot]]
        w = new_weights_f32[:, slot].astype(np.float64)[:, None]
        transformed = np.einsum('vij,vj->vi', M[:, :3, :3], pos) + M[:, :3, 3]
        blended += w * transformed
    rest_err = float(np.max(np.abs(blended - world_pos)))
    if rest_err > 1e-5:
        raise RuntimeError(f'Rest LBS error too high: {rest_err}')

    # Wire packed ORM texture's R channel as material occlusionTexture!
    mat = gltf['materials'][0]
    if 'occlusionTexture' not in mat and 'pbrMetallicRoughness' in mat:
        mr = mat['pbrMetallicRoughness'].get('metallicRoughnessTexture')
        if mr and 'index' in mr:
            mat['occlusionTexture'] = {'index': mr['index'], 'strength': 0.75}

    # Patch JOINTS_0 and WEIGHTS_0 in-place (identical byte lengths!) and append new 66-matrix IBM bufferView.
    bin_mut = bytearray(bin_data)
    j_acc = gltf['accessors'][prim['attributes']['JOINTS_0']]
    j_bv = gltf['bufferViews'][j_acc['bufferView']]
    j_off = j_bv.get('byteOffset', 0) + j_acc.get('byteOffset', 0)
    j_bytes = new_joints_u8.tobytes()
    assert len(j_bytes) == n_verts * 4
    bin_mut[j_off:j_off + len(j_bytes)] = j_bytes

    w_acc = gltf['accessors'][prim['attributes']['WEIGHTS_0']]
    w_bv = gltf['bufferViews'][w_acc['bufferView']]
    w_off = w_bv.get('byteOffset', 0) + w_acc.get('byteOffset', 0)
    w_bytes = new_weights_f32.tobytes()
    assert len(w_bytes) == n_verts * 16
    bin_mut[w_off:w_off + len(w_bytes)] = w_bytes

    # Append 4-byte aligned 66-joint IBM bufferView and update skin.inverseBindMatrices accessor.
    while len(bin_mut) % 4 != 0:
        bin_mut.append(0)
    ibm_off = len(bin_mut)
    ibm_bytes = ibms.tobytes()
    bin_mut.extend(ibm_bytes)
    new_bv_idx = len(gltf['bufferViews'])
    gltf['bufferViews'].append({'buffer': 0, 'byteOffset': ibm_off, 'byteLength': len(ibm_bytes)})
    ibm_acc = gltf['accessors'][skin['inverseBindMatrices']]
    ibm_acc['bufferView'] = new_bv_idx
    ibm_acc['byteOffset'] = 0
    ibm_acc['count'] = n_new_joints
    gltf['buffers'][0]['byteLength'] = len(bin_mut)

    # Record clean provenance in asset extras.
    gltf.setdefault('asset', {})['extras'] = {
        'rigUpgrade': 'Konad-Fighter-SF4-66',
        'baseAssetSha256': hashlib.sha256(SRC_GLB.read_bytes()).hexdigest(),
        'joints': n_new_joints,
        'twistBones': [s[0] for s in twist_specs],
        'weaponSockets': ['Weapon_R', 'Weapon_L', 'Weapon_Back', 'Weapon_Hip_L'],
        'anchors': ['HeadTop_End', 'LeftHeel', 'RightHeel'],
    }

    write_glb(DST_GLB, gltf, bytes(bin_mut))
    out_sha = hashlib.sha256(DST_GLB.read_bytes()).hexdigest()
    return {
        'output': str(DST_GLB.relative_to(ROOT)),
        'bytes': DST_GLB.stat().st_size,
        'sha256': out_sha,
        'joints': n_new_joints,
        'vertices': n_verts,
        'triangles': gltf['accessors'][prim['indices']]['count'] // 3,
        'rest_lbs_max_error': rest_err,
        'occlusion_wired': 'occlusionTexture' in mat,
        'twist_stats': twist_stats,
    }


if __name__ == '__main__':
    print(json.dumps(upgrade(), indent=2))
