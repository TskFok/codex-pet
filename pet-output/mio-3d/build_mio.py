"""Build the packed Blender rig and export a standard GLB and a VRM 1.0.

Example: Blender -b --python-exit-code 1 --python build_mio.py
Set MIO_SOURCE to override the original GLB path. MIO_REDUCED may point to a
cached 76k-triangle Blender scene created by reduce_mesh during iteration.
"""
import bpy
import bmesh
import heapq
import json
import os
from pathlib import Path
import sys
import uuid

import numpy as np
from mathutils import Matrix, Vector

OUT = Path(__file__).resolve().parent
sys.dont_write_bytecode = True
sys.path.insert(0, str(OUT))
from measure_mio import measure, source_positions
from build_mio_expressions import EXPRESSION_MAP, build_expressions


AXIAL = ('hips','spine','chest','upperChest','neck','head')
ARM = ('Shoulder','UpperArm','LowerArm','Hand')
LEG = ('UpperLeg','LowerLeg','Foot','Toes')
SKIRT = ('F','FL','L','BL','B','BR','R','FR')
HAIR = ('FL','SL','BL','BR','SR','FR')
EAR = ('L','R')

# Unit-height (1.0m) finger bone joint offsets relative to {side}Hand head in Blender coords:
# (reach = relX * sign, relY = -front/+back, relZ = -palm/+dorsal).
FINGER_CHAINS = {
    'Thumb': (
        ('ThumbMetacarpal', 'ThumbProximal', 'ThumbDistal'),
        (
            (0.0110, -0.0200, -0.0105),
            (0.0260, -0.0320, -0.0120),
            (0.0385, -0.0375, -0.0130),
            (0.0490, -0.0405, -0.0135),
        ),
    ),
    'Index': (
        ('IndexProximal', 'IndexIntermediate', 'IndexDistal'),
        (
            (0.0430, -0.0220, +0.0045),
            (0.0580, -0.0232, +0.0062),
            (0.0700, -0.0240, +0.0068),
            (0.0800, -0.0243, +0.0072),
        ),
    ),
    'Middle': (
        ('MiddleProximal', 'MiddleIntermediate', 'MiddleDistal'),
        (
            (0.0450, -0.0055, +0.0048),
            (0.0640, -0.0048, +0.0058),
            (0.0790, -0.0045, +0.0068),
            (0.0910, -0.0044, +0.0080),
        ),
    ),
    'Ring': (
        ('RingProximal', 'RingIntermediate', 'RingDistal'),
        (
            (0.0450, +0.0140, +0.0038),
            (0.0640, +0.0144, +0.0046),
            (0.0780, +0.0148, +0.0058),
            (0.0900, +0.0148, +0.0072),
        ),
    ),
    'Little': (
        ('LittleProximal', 'LittleIntermediate', 'LittleDistal'),
        (
            (0.0430, +0.0330, +0.0008),
            (0.0560, +0.0338, +0.0005),
            (0.0660, +0.0340, +0.0008),
            (0.0750, +0.0342, +0.0016),
        ),
    ),
}
FINGER_NAMES = tuple(
    side + suffix
    for side in ('left', 'right')
    for suffixes, _ in FINGER_CHAINS.values()
    for suffix in suffixes
)


def normalize_mesh(mesh):
    v = positions(mesh)
    v[:,0] -= (v[:,0].max()+v[:,0].min())*.5
    v[:,2] -= v[:,2].min()
    mesh.data.vertices.foreach_set('co',v.ravel())
    mesh.data.update()
    return v


def positions(mesh):
    v = np.empty((len(mesh.data.vertices), 3), dtype=np.float32)
    mesh.data.vertices.foreach_get('co', v.ravel())
    return v


def reduce_mesh(src):
    bpy.ops.import_scene.gltf(filepath=str(src), merge_vertices=True)
    mesh = next(o for o in bpy.context.scene.objects if o.type == 'MESH')
    bpy.context.view_layer.objects.active = mesh
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
    normalize_mesh(mesh)
    bm = bmesh.new()
    bm.from_mesh(mesh.data)
    bmesh.ops.remove_doubles(bm, verts=bm.verts[:], dist=1e-6)
    bm.to_mesh(mesh.data)
    bm.free()
    decimate = mesh.modifiers.new('Surface reduction', 'DECIMATE')
    decimate.ratio = 76000 / len(mesh.data.polygons)
    decimate.use_collapse_triangulate = True
    bpy.ops.object.modifier_apply(modifier=decimate.name)
    return mesh


def create_rig(p):
    bones = {}
    for names, parent, tail in [(AXIAL, None, 'headTop')]:
        for a,b in zip(names, (*names[1:],tail)):
            bones[a] = (p[a],p[b],parent)
            parent = a
    for side in ('left','right'):
        for chain,parent,end in [(ARM,'upperChest','Fingertip'),(LEG,'hips','ToeTip')]:
            names = tuple(side+s for s in chain)
            for a,b in zip(names,(*names[1:],side+end)):
                bones[a] = (p[a],p[b],parent)
                parent = a
    human = tuple(bones)
    secondary = {}
    for family, directions, parent in [('ear',EAR,'head'),('hair',HAIR,'head'),('skirt',SKIRT,'hips')]:
        for azimuth in directions:
            key = f'{family}_{azimuth}'
            names = (key+'_01',key+'_02',key+'_02_tip')
            a,b,c = [np.array(p[f'{key}_{part}']) for part in ('root','middle','tip')]
            d = c + (c-b)*.16
            bones[names[0]] = (a,b,parent)
            bones[names[1]] = (b,c,names[0])
            bones[names[2]] = (c,d,names[1])
            secondary[key] = names
    arm = bpy.data.objects.new('Mio Rig',bpy.data.armatures.new('Mio Humanoid and Spring Bones'))
    bpy.context.collection.objects.link(arm)
    bpy.ops.object.select_all(action='DESELECT')
    bpy.context.view_layer.objects.active = arm
    arm.select_set(True)
    arm.show_in_front = True
    arm.data.display_type = 'STICK'
    bpy.ops.object.mode_set(mode='EDIT')
    for name,(a,b,parent) in bones.items():
        bone = arm.data.edit_bones.new(name)
        bone.head,bone.tail = a,b
        if name == 'hips':
            bone.tail = (a[0],a[1],b[2])
        if parent:
            bone.parent = arm.data.edit_bones[parent]
            # An unconnected neck and clavicle permit the measured pivots and consistent bone axes.
            bone.use_connect = (bone.head-bone.parent.tail).length < 1e-5
        if name.endswith('_tip'):
            bone.use_deform = False
    bpy.ops.object.mode_set(mode='OBJECT')
    finger_bones = add_finger_bones(arm)
    human = (*human, *finger_bones)
    for title, names in [('Humanoid', human), *[(f.title(),[n for k,c in secondary.items() if k.startswith(f+'_') for n in c]) for f in ('ear','hair','skirt')]]:
        coll = arm.data.collections.new(title)
        for n in names:
            coll.assign(arm.data.bones[n])
    return arm, human, secondary


def _finger_world_point(wrist, sign, offset):
    return Vector((wrist[0] + sign * offset[0], wrist[1] + offset[1], wrist[2] + offset[2]))


def add_finger_bones(arm):
    wrist_pos = {
        'left': np.array(arm.data.bones['leftHand'].head_local[:], dtype=np.float64),
        'right': np.array(arm.data.bones['rightHand'].head_local[:], dtype=np.float64),
    }
    bpy.ops.object.select_all(action='DESELECT')
    bpy.context.view_layer.objects.active = arm
    arm.select_set(True)
    bpy.ops.object.mode_set(mode='EDIT')
    created = []
    for side, sign in (('left', 1), ('right', -1)):
        wrist = wrist_pos[side]
        hand_eb = arm.data.edit_bones[side + 'Hand']
        for suffixes, pts in FINGER_CHAINS.values():
            parent_eb = hand_eb
            for idx, suffix in enumerate(suffixes):
                bname = side + suffix
                if bname in arm.data.edit_bones:
                    arm.data.edit_bones.remove(arm.data.edit_bones[bname])
                eb = arm.data.edit_bones.new(bname)
                eb.head = _finger_world_point(wrist, sign, pts[idx])
                eb.tail = _finger_world_point(wrist, sign, pts[idx + 1])
                eb.parent = parent_eb
                eb.use_connect = (idx > 0)
                eb.use_deform = True
                eb.align_roll(Vector((0, 0, 1)))
                parent_eb = eb
                created.append(bname)
    bpy.ops.object.mode_set(mode='OBJECT')
    human_coll = arm.data.collections.get('Humanoid')
    if human_coll:
        for bname in created:
            human_coll.assign(arm.data.bones[bname])
    return tuple(created)


def skin_fingers(mesh, arm):
    """Split each side's Hand weights into palm + 15 articulated finger bones using geodesic partitioning."""
    bm = bmesh.new()
    bm.from_mesh(mesh.data)
    bm.verts.ensure_lookup_table()
    coords = np.array([v.co[:] for v in bm.verts], dtype=np.float64)
    adj = [[] for _ in range(len(bm.verts))]
    for e in bm.edges:
        u, v = e.verts[0].index, e.verts[1].index
        d = float(np.linalg.norm(coords[u] - coords[v]))
        adj[u].append((v, d))
        adj[v].append((u, d))
    bm.free()

    for bname in FINGER_NAMES:
        if bname not in mesh.vertex_groups:
            mesh.vertex_groups.new(name=bname)

    finger_keys = tuple(FINGER_CHAINS.keys())
    for side, sign in (('left', 1), ('right', -1)):
        wrist = np.array(arm.data.bones[side + 'Hand'].head_local[:], dtype=np.float64)
        local_names = [side + 'Hand'] + [
            side + suf for suffixes, _ in FINGER_CHAINS.values() for suf in suffixes
        ]
        vgs = [mesh.vertex_groups[n] for n in local_names]
        local_gis = {vg.index for vg in vgs}

        # Collect total existing hand+finger weight per vertex so repeated runs are idempotent.
        hand_verts = {}
        for v in mesh.data.vertices:
            total = sum(g.weight for g in v.groups if g.group in local_gis)
            if total > 1e-6:
                hand_verts[v.index] = total
        hv_set = set(hand_verts.keys())

        finger_pts = {
            fname: [np.array(_finger_world_point(wrist, sign, pt)[:], dtype=np.float64) for pt in pts]
            for fname, (_, pts) in FINGER_CHAINS.items()
        }

        # Seed the 5 finger shafts plus a dorsal/central palm guard to prevent thumb bleed onto the back of the hand.
        seeds = []
        for vi in hv_set:
            rel = coords[vi] - wrist
            r = rel[0] * sign
            y, z = rel[1], rel[2]
            if r > 0.030 and y < -0.033 and z < -0.005:
                seeds.append((0.0, vi, 1))
                continue
            if r > 0.052 and z > -0.010:
                if -0.032 <= y <= -0.017:
                    seeds.append((0.0, vi, 2))
                    continue
                if -0.011 <= y <= +0.002:
                    seeds.append((0.0, vi, 3))
                    continue
                if +0.009 <= y <= +0.021:
                    seeds.append((0.0, vi, 4))
                    continue
                if +0.027 <= y <= +0.042:
                    seeds.append((0.0, vi, 5))
                    continue
            if r < 0.034 and (z > 0.004 or y > -0.010):
                seeds.append((0.0, vi, 6))

        dist_map = {}
        label_map = {}
        pq = []
        for d, vi, lbl in seeds:
            dist_map[vi] = 0.0
            label_map[vi] = lbl
            heapq.heappush(pq, (0.0, vi, lbl))
        while pq:
            d, u, lbl = heapq.heappop(pq)
            if d > dist_map.get(u, 1e9):
                continue
            for v, w in adj[u]:
                if v not in hv_set:
                    continue
                nd = d + w
                if nd < dist_map.get(v, 1e9):
                    dist_map[v] = nd
                    label_map[v] = lbl
                    heapq.heappush(pq, (nd, v, lbl))

        w_mat = {vi: np.zeros(16, dtype=np.float64) for vi in hv_set}
        for vi in hv_set:
            lbl = label_map.get(vi, 6)
            if lbl == 6:
                w_mat[vi][0] = 1.0
                continue
            fidx = lbl - 1
            fname = finger_keys[fidx]
            pts = finger_pts[fname]
            axis = pts[3] - pts[0]
            u_dir = axis / float(np.linalg.norm(axis))
            s = float(np.dot(coords[vi] - pts[0], u_dir))
            s1 = float(np.dot(pts[1] - pts[0], u_dir))
            s2 = float(np.dot(pts[2] - pts[0], u_dir))
            hw0, hw1, hw2 = (0.0100, 0.0065, 0.0050) if fname == 'Thumb' else (0.0075, 0.0055, 0.0045)
            t0 = float(smooth(-hw0, hw0, s))
            t1 = float(smooth(s1 - hw1, s1 + hw1, s))
            t2 = float(smooth(s2 - hw2, s2 + hw2, s))
            base_ch = 1 + fidx * 3
            w_mat[vi][0] = 1.0 - t0
            w_mat[vi][base_ch + 0] = t0 * (1.0 - t1)
            w_mat[vi][base_ch + 1] = t1 * (1.0 - t2)
            w_mat[vi][base_ch + 2] = t2

        # Smooth transitions across palm/knuckles/webbing while keeping separated finger shafts frozen.
        for _ in range(5):
            next_w = {}
            for vi in hv_set:
                rel = coords[vi] - wrist
                r = rel[0] * sign
                lbl = label_map.get(vi, 6)
                if (lbl == 1 and r > 0.032 and rel[1] < -0.033) or (2 <= lbl <= 5 and r > 0.052):
                    next_w[vi] = w_mat[vi]
                    continue
                nbrs = [nv for nv, _ in adj[vi] if nv in hv_set]
                if not nbrs:
                    next_w[vi] = w_mat[vi]
                    continue
                next_w[vi] = 0.55 * w_mat[vi] + 0.45 * np.mean([w_mat[nv] for nv in nbrs], axis=0)
            w_mat = next_w

        for vi in hv_set:
            orig_hand_w = hand_verts[vi]
            combined = {
                g.group: g.weight
                for g in mesh.data.vertices[vi].groups
                if g.group not in local_gis and g.weight > 1e-6
            }
            lw = w_mat[vi]
            lw_sum = float(lw.sum())
            if lw_sum > 0:
                lw = lw / lw_sum
            for ch, val in enumerate(lw):
                w_final = float(val * orig_hand_w)
                if w_final > 1e-6:
                    combined[vgs[ch].index] = w_final
            items = sorted(combined.items(), key=lambda kv: kv[1], reverse=True)[:4]
            items = [(gi, w) for gi, w in items if w >= 0.0003]
            tot = sum(w for _, w in items)
            assert tot > 0
            items = [(gi, w / tot) for gi, w in items]
            keep = {gi for gi, _ in items}
            for g in list(mesh.data.vertices[vi].groups):
                if g.group not in keep:
                    mesh.vertex_groups[g.group].remove([vi])
            for gi, w in items:
                mesh.vertex_groups[gi].add([vi], w, 'REPLACE')


def bind_vrm_human_bones(arm, bone_names):
    mapping = arm.data.vrm_addon_extension.vrm1.humanoid.human_bones
    for name in bone_names:
        key = ''.join('_' + c.lower() if c.isupper() else c for c in name)
        getattr(mapping, key).node.bone_name = name
    mapping.update_all_bone_name_candidates(bpy.context, arm.data.name)


def smooth(a, b, value):
    t = np.clip((value-a)/(b-a),0,1)
    return t*t*(3-2*t)


def weighted_skin(mesh, arm, v, p):
    x,y,z = v.T
    sx = abs(x)
    names = [b.name for b in arm.data.bones if b.use_deform]
    lookup = {name:i for i,name in enumerate(names)}
    weights = np.zeros((len(v),len(names)),np.float32)

    def add(name, value):
        weights[:,lookup[name]] += value

    # Z and depth separate the collar, side locks, jaw and sleeves in the source cross-sections.
    neck_core = (1-smooth(.052,.095,sx)) * (1-smooth(.012,.062,y)) * smooth(-.164,-.131,y)
    head_cut = np.interp(sx,[0,.085,.145,.205,.285,.38],[1.105,1.104,1.081,1.082,1.083,1.075])
    head_cut -= .018*smooth(.020,.098,y)
    head_cut += .014*(1-smooth(-.18,-.102,y))
    head = smooth(head_cut-.008,head_cut+.017,z)
    head = head*(1-neck_core) + smooth(1.092,1.135,z)*neck_core

    arm_under = np.interp(sx,[.13,.16,.185,.21,.25,.28],[.962,.941,.902,.882,.848,.824])
    collar_mask = 1-smooth(.986,1.075,z)*(1-smooth(.16,.27,sx))*.56
    arms = (1-head)*smooth(.111,.231,sx)*smooth(arm_under-.020,arm_under+.030,z)*collar_mask
    arms = np.maximum(arms, (1-head)*smooth(.229,.276,sx)*smooth(.794,.851,z)*(1-smooth(1.066,1.089,z)))
    arms = np.minimum(arms, 1-head)
    for side,sign in [('left',1),('right',-1)]:
        same = (x*sign > 0)
        collar = 1-smooth(.141,.219,sx)
        bend = smooth(abs(p[side+'LowerArm'][0])-.057,abs(p[side+'LowerArm'][0])+.067,sx)
        wrist = smooth(abs(p[side+'Hand'][0])-.022,abs(p[side+'Hand'][0])+.039,sx)
        strength = arms*same
        add(side+'Shoulder', strength*collar)
        add(side+'UpperArm', strength*(1-collar)*(1-bend))
        add(side+'LowerArm', strength*(1-collar)*bend*(1-wrist))
        add(side+'Hand', strength*(1-collar)*bend*wrist)

    # Below the hem the two leg shells have a gap. Where the source fuses at the
    # crotch, the bridge is pinned to the pelvis and each thigh fades separately.
    y_hip = p['hips'][1]
    phase = np.arctan2(x, -(y-y_hip))
    radius = np.hypot(x,y-y_hip)
    hem_boundary_ang = np.arange(9)*np.pi/4
    hem_boundary_rad = [.153,.199,.228,.172,.129,.172,.228,.199,.153]
    hem_border = np.interp(phase%(2*np.pi),hem_boundary_ang,hem_boundary_rad)
    inside = 1-smooth(hem_border-.011,hem_border+.014,radius)
    upper_shell = smooth(.510,.537,z)
    leg_core = (1-upper_shell) + upper_shell*inside
    leg_core *= 1-smooth(.577,.611,z)
    crotch = smooth(.525,.546,z)*(1-smooth(.006,.040,sx))
    moved_leg = leg_core*(1-crotch)
    for side,sign in [('left',1),('right',-1)]:
        strength = moved_leg*(x*sign>0)
        knee = 1-smooth(p[side+'LowerLeg'][2]-.074,p[side+'LowerLeg'][2]+.072,z)
        ankle = 1-smooth(.092,.195,z)
        toe = (1-smooth(.056,.096,z))*(1-smooth(-.181,-.133,y))
        add(side+'UpperLeg',strength*(1-knee))
        add(side+'LowerLeg',strength*knee*(1-ankle))
        add(side+'Foot',strength*knee*ankle*(1-toe))
        add(side+'Toes',strength*knee*ankle*toe)

    # Use two neighboring radial chains so the cloth can shear smoothly at the
    # pleats. The top of the coat stays with the torso as the hem gains influence.
    garment = np.maximum(0,1-head-arms-leg_core)
    skirt_angle = (phase%(2*np.pi))/(np.pi/4)
    skirt_influence = garment*(1-smooth(.648,.818,z))
    for i,d in enumerate(SKIRT):
        distance = abs((skirt_angle-i+4)%8-4)
        sector_weight = np.where(distance<.5,.75-distance**2,.5*np.maximum(1.5-distance,0)**2)
        total = skirt_influence*sector_weight
        distal = 1-smooth(p[f'skirt_{d}_tip'][2]+.018,p[f'skirt_{d}_middle'][2]+.040,z)
        add(f'skirt_{d}_01',total*(1-distal))
        add(f'skirt_{d}_02',total*distal)

    body = np.maximum(0,1-head-arms-moved_leg-skirt_influence)
    thresholds = [(.740,.862),(.833,.945),(.922,1.025),(1.020,1.107)]
    remaining = body
    for n,(a,b) in zip(AXIAL,thresholds):
        above = smooth(a,b,z)
        if n == 'upperChest':
            above *= (1-smooth(.052,.106,sx))*(1-smooth(.009,.055,y))
        add(n,remaining*(1-above))
        remaining = remaining*above
    add('neck',remaining)

    # Only the actual external locks move. The face, bangs and hair-clip roots
    # follow the head. Ear weights stay on the wedges above the crown.
    ear_bound = np.interp(z,[1.64,1.68,1.72,1.76,1.80,1.845],[.34,.315,.273,.228,.169,.14])
    ear_mass = head*smooth(ear_bound-.027,ear_bound+.026,sx)*smooth(1.636,1.800,z)
    ear_mass *= (1-smooth(.026,.10,y))*smooth(-.225,-.124,y)
    for d,sign in [('L',1),('R',-1)]:
        total = ear_mass*(x*sign>0)
        distal = smooth(p[f'ear_{d}_middle'][2]-.037,p[f'ear_{d}_middle'][2]+.040,z)
        add(f'ear_{d}_01',total*(1-distal))
        add(f'ear_{d}_02',total*distal)

    head_phase = np.arctan2(x,-(y-.028))%(2*np.pi)
    control = np.deg2rad([63,101,146,214,259,297])
    angle = np.where(head_phase<control[0],head_phase+2*np.pi,head_phase)
    edges = np.r_[control,control[0]+2*np.pi]
    sector = np.clip(np.searchsorted(edges,angle,side='right')-1,0,5)
    frac = smooth(edges[sector],edges[sector+1],angle)
    jaw_side = np.interp(z,[1.065,1.115,1.175,1.25,1.36],[.09,.124,.239,.314,.366])
    face_safe = np.maximum(smooth(jaw_side-.017,jaw_side+.055,sx),smooth(-.084,.067,y))
    front_gap = smooth(.28,.93,np.minimum(head_phase,2*np.pi-head_phase))
    lower_hair = (head-ear_mass)*face_safe*front_gap*(1-smooth(1.215,1.48,z))
    for i,d in enumerate(HAIR):
        total = lower_hair*((sector==i)*(1-frac)+((sector+1)%6==i)*frac)
        distal = 1-smooth(p[f'hair_{d}_tip'][2]+.037,p[f'hair_{d}_middle'][2]+.021,z)
        add(f'hair_{d}_01',total*(1-distal))
        add(f'hair_{d}_02',total*distal)
    add('head',head-ear_mass-lower_hair)

    # Limit after all smooth transitions have been combined. Dropping negligible
    # influences avoids exported seam copies with differences at float epsilon.
    np.maximum(weights,0,out=weights)
    top = np.argpartition(weights,-4,axis=1)[:,-4:]
    clean = np.zeros_like(weights)
    idx = np.arange(len(v))[:,None]
    clean[idx,top] = weights[idx,top]
    clean[clean<.0003] = 0
    sums = clean.sum(1)
    assert np.all(sums>0)
    clean /= sums[:,None]
    assert np.max((clean>0).sum(1)) <= 4
    assert np.max(abs(clean.sum(1)-1)) < 2e-7

    for side,sign in [('left',1),('right',-1)]:
        leg_indices = [lookup[side+n] for n in LEG]
        assert not clean[x*sign<0][:,leg_indices].any()
    excluded = [lookup[side+n] for side in ('left','right') for n in ARM]
    assert not clean[z>=1.122][:,excluded].any()
    groups = [mesh.vertex_groups.new(name=n) for n in names]
    for vi,gi in zip(*np.nonzero(clean)):
        groups[gi].add([int(vi)],float(clean[vi,gi]),'REPLACE')
    mod = mesh.modifiers.new('Mio Skin','ARMATURE')
    mod.object = arm
    mesh.parent = arm
    return clean,names,leg_core


def configure_vrm(arm, human, secondary, p, scale):
    ext = arm.data.vrm_addon_extension
    ext.spec_version = '1.0'
    mapping = ext.vrm1.humanoid.human_bones
    mapping.initial_automatic_bone_assignment = False
    for name in human:
        key = ''.join('_'+c.lower() if c.isupper() else c for c in name)
        getattr(mapping,key).node.bone_name = name
    meta = ext.vrm1.meta
    meta.vrm_name = 'Mio'
    meta.version = '1.0'
    meta.authors.add().value = '原模型作者未注明；骨骼与蒙皮由 Codex 制作'
    meta.references.add().value = 'Source asset supplied by the project owner: mio.glb'
    meta.avatar_permission = 'onlySeparatelyLicensedPerson'
    meta.commercial_usage = 'personalNonProfit'
    meta.allow_redistribution = False
    meta.modification = 'prohibited'
    meta.credit_notation = 'required'

    sb = ext.spring_bone1

    def collider(name, bone, center, radius, tail=None):
        item = sb.colliders.add()
        item.uuid = uuid.uuid4().hex
        item.node.bone_name = bone
        item.shape_type = 'Sphere' if tail is None else 'Capsule'
        item.reset_bpy_object(bpy.context,arm)
        inv = arm.data.bones[bone].matrix_local.inverted()
        if tail is None:
            item.shape.sphere.offset = inv @ (Vector(tuple(center))*scale)
            bpy.context.view_layer.update()
            item.shape.sphere.radius = radius*scale
        else:
            item.shape.capsule.offset = inv @ (Vector(tuple(center))*scale)
            bpy.context.view_layer.update()
            item.shape.capsule.tail = inv @ (Vector(tuple(tail))*scale)
            bpy.context.view_layer.update()
            item.shape.capsule.radius = radius*scale
        bpy.context.view_layer.update()
        item.bpy_object.name = 'Collider • '+name
        return item.uuid

    skull = collider('Skull','head',(0,.024,1.433),.270)
    core = [collider('Collar','upperChest',(0,-.036,1.001),.068),
            collider('Rib cage','chest',(0,-.053,.859),.102,(0,-.042,.972))]
    for side in ('left','right'):
        a = p[side+'UpperArm']
        core.append(collider(side+' shoulder','upperChest',(a[0]*.83,a[1],a[2]+.011),.070))
    pelvis = collider('Pelvis','hips',(0,p['hips'][1],.598),.111)
    thigh, shin = [], []
    for side in ('left','right'):
        a,b,c = [np.array(p[side+n]) for n in ('UpperLeg','LowerLeg','Foot')]
        thigh.append(collider(side+' thigh',side+'UpperLeg',a+.095*(b-a),.081,tail=a+.91*(b-a)))
        shin.append(collider(side+' shin',side+'LowerLeg',b+.06*(c-b),.071,tail=b+.83*(c-b)))

    def group(name, ids):
        g = sb.collider_groups.add()
        g.uuid = uuid.uuid4().hex
        g.vrm_name = name
        for cid in ids:
            g.colliders.add().collider_uuid = cid
        return g.uuid

    def thigh_support(side, facing):
        name = side+'UpperLeg'
        base = np.asarray(p[name])
        # The front skin surface of a thigh becomes an upper contact plane
        # during flexion. Keep it scoped to the corresponding front cloth.
        sign = -1 if facing == 'front' else 1
        center = base + np.array([0,sign*.082,-.025])
        item_id = collider(side+' '+facing+' cloth contact',name,center,.005)
        item = next(c for c in sb.colliders if c.uuid==item_id)
        ext_shape = item.extensions.vrmc_spring_bone_extended_collider
        ext_shape.enabled = True
        ext_shape.shape_type = ext_shape.SHAPE_TYPE_EXTENDED_PLANE.identifier
        inv = arm.data.bones[name].matrix_local.inverted()
        direction = Vector((0,sign,0))
        ext_shape.shape.plane.offset = inv @ (Vector(tuple(center))*scale)
        bpy.context.view_layer.update()
        ext_shape.shape.plane.normal = inv.to_3x3() @ direction
        bpy.context.view_layer.update()
        return group(side.title()+' '+facing+' thigh contact',[item_id])

    cloth_support = {(side,facing):thigh_support(side,facing)
                     for facing in ('front','back') for side in ('left','right')}
    skull_group = group('Head',[skull])
    collar_group = group('Shoulders and torso',core)
    pelvis_group = group('Pelvis',[pelvis])
    leg_group = group('Thighs and shins',thigh+shin)
    for prefix, names in secondary.items():
        family = prefix.split('_')[0]
        spring = sb.springs.add()
        spring.vrm_name = prefix
        spring.center.bone_name = 'head' if family != 'skirt' else 'hips'
        if family == 'ear':
            settings = ((.014,3.8,.008,.81),(.011,3.1,.010,.78))
            reference_groups = [skull_group]
        elif family == 'hair':
            settings = ((.022,3.6,.015,.78),(.019,2.9,.021,.74))
            reference_groups = [skull_group,collar_group]
        else:
            settings = ((.034,1.12,.013,.79),(.032,.95,.019,.77))
            direction = prefix.split('_')[1]
            supported = {'F':(('left','front'),('right','front')),
                         'FL':(('left','front'),), 'FR':(('right','front'),),
                         'BL':(('left','back'),), 'BR':(('right','back'),)}
            reference_groups = [cloth_support[pair] for pair in supported.get(direction,())]
            reference_groups += [pelvis_group]
            if direction not in ('F','FL','FR'):
                reference_groups.append(leg_group)
        for i,n in enumerate(names):
            j = spring.joints.add()
            j.node.bone_name = n
            j.hit_radius,j.stiffness,j.gravity_power,j.drag_force = settings[min(i,1)]
            j.hit_radius *= scale
            j.gravity_power *= scale
            j.gravity_dir = (0,0,-1)
        for g in reference_groups:
            spring.collider_groups.add().collider_group_uuid = g

    arm.data.vrm_addon_extension.vrm1.humanoid.human_bones.update_all_bone_name_candidates(bpy.context,arm.data.name)


def manifest(v, p, clean, names, scale):
    x,y,z = v.T
    core = np.sum(clean[:,[names.index(n) for n in ('hips','spine','chest','upperChest')]],axis=1)
    skirt = np.sum(clean[:,[i for i,n in enumerate(names) if n.startswith('skirt_')]],axis=1)
    sections = []
    for height in (.526,.560,.616,.67,.726,.781,.838,.896,.95,1.007,1.048):
        q = (abs(z-height)<.014)&((core+skirt)>.83)
        assert q.sum()>8
        sections.append({'y':round((height-p['hips'][2])*scale,4),'radiusX':round(float(np.percentile(abs(x[q]),98))*scale,4),
                         'radiusZ':round(float(np.percentile(abs(y[q]-p['hips'][1]),98))*scale,4)})
    obj = {'version':2,'id':'mio-3d','name':'Mio',
           'model':{'path':'model.vrm','scale':1.00,'yOffset':0,'cameraFov':26,'cameraDistance':2.35,'cameraTargetY':.49},
           'armClearance':{'sections':sections,'margin':round(.018*scale,4),'smoothingRate':14,'useMeshEnvelope':True,
                           'skirtSpring':{'jointPrefixes':['skirt_'],'stiffnessScale':.82,'minHitRadius':round(.030*scale,4)}}}
    obj['expressionMap'] = EXPRESSION_MAP
    if (OUT/'package'/'animations'/'waving.vrma').exists():
        obj['animationOverrides'] = {'waving':'animations/waving.vrma'}
    (OUT/'package'/'pet.json').write_text(json.dumps(obj,indent=2)+'\n',encoding='utf-8')


def main():
    src = Path(os.environ.get('MIO_SOURCE','/Users/ushopal/Downloads/mio.glb'))
    (OUT/'package').mkdir(exist_ok=True)
    raw = source_positions(src)
    report = measure(raw)
    p = {n:r['xyz'] for n,r in report.items()}
    (OUT/'mio-landmarks.json').write_text(json.dumps({'source':src.name,'bounds':[raw.min(0).tolist(),raw.max(0).tolist()],
                                                    'landmarks':report},indent=2)+'\n', encoding='utf-8')
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.preferences.addon_enable(module='bl_ext.blender_org.vrm')
    if cache := os.environ.get('MIO_REDUCED'):
        bpy.ops.wm.open_mainfile(filepath=cache)
        mesh = next(o for o in bpy.context.scene.objects if o.type=='MESH')
    else:
        mesh = reduce_mesh(src)
    mesh.name = 'Mio'
    mesh.data.name = 'Mio • UV surface'
    v = normalize_mesh(mesh)
    assert np.isfinite(v).all() and v[:,2].min()==0
    assert 30000<=len(v)<=45000 and 60000<=len(mesh.data.polygons)<=85000
    assert mesh.data.uv_layers.active and mesh.matrix_world == Matrix.Identity(4)
    assert not mesh.data.validate(verbose=True), 'Invalid mesh data'
    # Author in the desktop's unit-height scale so three-vrm's world-space
    # collider radii match the normalized model without a runtime special case.
    scale = 1 / float(v[:,2].max())
    mesh.data.vertices.foreach_set('co',(v*scale).ravel())
    mesh.data.update()
    rig_points = {n:np.asarray(co)*scale for n,co in p.items()}
    arm,human,secondary = create_rig(rig_points)
    clean,names,leg_core = weighted_skin(mesh,arm,v,p)
    skin_fingers(mesh, arm)
    # Only the concealed trouser shell above the lower hem is fitted here.
    # This reduces cloth contacts without changing the standing leg outline.
    concealed = smooth(.529,.561,v[:,2])*(1-smooth(.574,.602,v[:,2]))*leg_core
    fitted = v.copy()
    for sign,side in [(1,'left'),(-1,'right')]:
        q = p[side+'UpperLeg']
        strength = concealed*(v[:,0]*sign>0)*.13
        fitted[:,:2] -= (v[:,:2]-q[:2])*strength[:,None]
    mesh.data.vertices.foreach_set('co',(fitted*scale).ravel())
    mesh.data.update()
    configure_vrm(arm,human,secondary,p,scale)
    overlay = build_expressions(mesh,arm,OUT)
    manifest(v,p,clean,names,scale)
    bpy.ops.file.pack_all()
    bpy.context.preferences.filepaths.save_version = 0
    bpy.context.scene.render.engine = 'CYCLES'
    bpy.context.view_layer.objects.active = arm
    bpy.ops.object.select_all(action='DESELECT')
    arm.select_set(True)
    for screen in bpy.data.screens:
        for area in screen.areas:
            if area.type == 'VIEW_3D':
                space = area.spaces.active
                space.region_3d.view_distance = 3.35*scale
                space.region_3d.view_location = (0,0,.95*scale)
                space.region_3d.view_rotation = Vector((0,-1,0)).to_track_quat('Z','Y')
                space.region_3d.view_perspective = 'ORTHO'
    assert bpy.ops.wm.save_as_mainfile(filepath=str(OUT/'mio-rigged.blend')) == {'FINISHED'}
    mesh.select_set(True)
    overlay.select_set(True)
    assert bpy.ops.export_scene.gltf(filepath=str(OUT/'mio-rigged.glb'),export_format='GLB',
                                     use_selection=True,export_animations=False,export_tangents=True,
                                     export_try_sparse_sk=True) == {'FINISHED'}
    path = OUT/'package'/'model.vrm'
    assert bpy.ops.export_scene.vrm(filepath=str(path),armature_object_name=arm.name,
                                    export_only_selections=True,enable_advanced_preferences=True,
                                    export_try_sparse_sk=True,ignore_warning=False) == {'FINISHED'}
    assert path.stat().st_size <= 32*1024**2
    print('DELIVERY',len(v),len(mesh.data.polygons),len(arm.data.bones),path.stat().st_size,flush=True)


def update_fingers_from_blend():
    """Update the existing rigged blend in-place with 30 VRM 1.0 finger bones and re-export GLB/VRM."""
    blend_path = OUT / 'mio-rigged.blend'
    bpy.ops.wm.open_mainfile(filepath=str(blend_path))
    bpy.ops.preferences.addon_enable(module='bl_ext.blender_org.vrm')
    arm = next(o for o in bpy.data.objects if o.type == 'ARMATURE')
    mesh = bpy.data.objects['Mio']
    overlay = bpy.data.objects['FacialExpressionsOverlay']
    finger_bones = add_finger_bones(arm)
    skin_fingers(mesh, arm)
    bind_vrm_human_bones(arm, finger_bones)
    bpy.ops.file.pack_all()
    bpy.context.preferences.filepaths.save_version = 0
    bpy.ops.object.select_all(action='DESELECT')
    bpy.context.view_layer.objects.active = arm
    arm.select_set(True)
    assert bpy.ops.wm.save_as_mainfile(filepath=str(blend_path)) == {'FINISHED'}
    mesh.select_set(True)
    overlay.select_set(True)
    assert bpy.ops.export_scene.gltf(
        filepath=str(OUT / 'mio-rigged.glb'),
        export_format='GLB',
        use_selection=True,
        export_animations=False,
        export_tangents=True,
        export_try_sparse_sk=True,
    ) == {'FINISHED'}
    path = OUT / 'package' / 'model.vrm'
    assert bpy.ops.export_scene.vrm(
        filepath=str(path),
        armature_object_name=arm.name,
        export_only_selections=True,
        enable_advanced_preferences=True,
        export_try_sparse_sk=True,
        ignore_warning=False,
    ) == {'FINISHED'}
    assert path.stat().st_size <= 32 * 1024**2, f'VRM too large: {path.stat().st_size}'
    print('DELIVERY_FINGERS', len(mesh.data.vertices), len(mesh.data.polygons), len(arm.data.bones), path.stat().st_size, flush=True)


if __name__=='__main__':
    if os.environ.get('MIO_UPDATE_FINGERS') == '1':
        update_fingers_from_blend()
    else:
        main()
