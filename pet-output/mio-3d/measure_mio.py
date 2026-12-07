"""Surface measurements in Blender coordinates from the original GLB.

Run with Blender's bundled Python (NumPy). The landmark windows were located in
orthographic renders and textured cross-sections. The joint centers and chain
endpoints are calculated from the original samples within those windows.
"""
import json
import os
import struct
import sys
from pathlib import Path

import numpy as np


def source_positions(path):
    with path.open('rb') as f:
        f.seek(12)
        size, _ = struct.unpack('<II', f.read(8))
        doc = json.loads(f.read(size))
        binary = f.tell() + 8
        attr = doc['meshes'][0]['primitives'][0]['attributes']
        acc = doc['accessors'][attr['POSITION']]
        view = doc['bufferViews'][acc['bufferView']]
        f.seek(binary + view.get('byteOffset', 0) + acc.get('byteOffset', 0))
        raw = np.frombuffer(f.read(acc['count'] * 12), dtype='<f4').reshape(-1, 3)
    xyz = raw[:, [0, 2, 1]].astype(np.float64)
    xyz[:, 1] *= -1
    xyz[:, 0] -= (xyz[:, 0].min() + xyz[:, 0].max()) / 2
    xyz[:, 2] -= xyz[:, 2].min()
    return xyz


def measure(v):
    x, y, z = v.T
    landmarks = {}

    def add(name, p, total):
        assert total >= 10, (name, total)
        landmarks[name] = {'xyz': np.round(p, 6).tolist(), 'samples': int(total)}
        return np.asarray(p)

    def centered(name, selected, fixed=(), quantiles=(2, 98)):
        q = v[selected]
        p = np.mean(np.percentile(q, quantiles, axis=0), axis=0)
        for axis, value in fixed:
            p[axis] = value
        return add(name, p, len(q))

    def band(axis, center, half=.006):
        return abs(axis - center) < half

    def torso(name, height, width=.155):
        return centered(name, band(z, height) & (abs(x) < width), ((0, 0), (2, height)))

    torso('hips', .614, .18)
    # Use the knitted leg shell to locate the pivot depth, independently of the flared skirt.
    hip_y = centered('pelvisInterior', band(z, .561) & (abs(x) < .201) &
                     (y > -.177) & (y < .060), ((0, 0),))[1]
    landmarks['hips']['xyz'][1] = round(float(hip_y), 6)
    torso('spine', .795)
    torso('chest', .895)
    torso('upperChest', .973)
    centered('neck', band(z,1.057) & (abs(x)<.055) & (y<.009), ((0,0),))
    centered('head', band(z, 1.112) & (abs(x)<.061) & (y < .01), ((0, 0),))
    centered('headCenter', band(z, 1.456), ((0, 0),))
    centered('headTop', (z > 1.812) & (abs(x) < .13), ((0, 0),), (55, 100))
    add('sole', (0, 0, z.min()), np.count_nonzero(z < .003))
    for side, sign in [('left', 1), ('right', -1)]:
        sx = x * sign
        arm = (z > .846) & (z < 1.074)
        shoulder = centered(side+'UpperArm', band(sx, .184) & arm & (y > -.15) & (y < .073))
        clavicle = centered(side+'Shoulder', band(sx, .074) & band(z, 1.002, .012) &
                            (y < .065) & (y > -.174))
        elbow = centered(side+'LowerArm', band(sx, .351) & arm)
        wrist = centered(side+'Hand', band(sx, .544) & arm)
        centered(side+'Fingertip', sx > np.max(sx)-.009, quantiles=(15, 85))

        leg_upper = (sx > .018) & (sx < .204) & (y > -.175) & (y < .062)
        thigh = centered(side+'UpperLeg', band(z, .564) & leg_upper)
        thigh[2] += .025
        landmarks[side+'UpperLeg']['xyz'] = np.round(thigh,6).tolist()
        centered(side+'LowerLeg', band(z, .343, .010) & (sx > 0))
        centered(side+'Foot', band(z, .111, .010) & (sx > 0))
        toe = centered(side+'Toes', band(z, .047, .01) & (sx>0) & (y < -.145) & (y > -.18))
        centered(side+'ToeTip', band(z, .039, .01) & (sx>0) & (y < -.191), quantiles=(10,90))

        suffix = 'L' if sign>0 else 'R'
        centered('ear_'+suffix+'_root', band(z, 1.747,.012) & (sx > .195) & (sx < .307) & (y > -.155) & (y < .024))
        centered('ear_'+suffix+'_middle', band(z, 1.823,.012) & (sx > .17) & (y < .045))
        centered('ear_'+suffix+'_tip', (z > np.max(z[sx>0])-.009) & (sx > .19),
                 quantiles=(12, 88))

    def radial_chain(prefix, centre_y, directions, select, root_z, middle_z):
        angle = np.arctan2(x, -(y-centre_y))
        r = np.hypot(x, y-centre_y)
        for key, degrees in directions:
            target = np.deg2rad(degrees)
            delta = np.arctan2(np.sin(angle-target), np.cos(angle-target))
            sector = (abs(delta) < np.deg2rad(9)) & select
            low = np.percentile(z[sector], 1.6)
            # Hem landmarks use the lowest occupied band, excluding isolated extrema.
            for part, height, window, inset in [
                ('root', root_z, .013, .018), ('middle', middle_z, .014, .009),
                ('tip', low+.009, .016, .004),
            ]:
                q = sector & band(z,height,window)
                reach = np.percentile(r[q], 78)-inset
                add(f'{prefix}_{key}_{part}',
                    (np.sin(target)*reach, centre_y-np.cos(target)*reach, height), q.sum())

    skirt = list(zip(('F','FL','L','BL','B','BR','R','FR'), range(0,360,45)))
    radial_chain('skirt', hip_y, skirt,
                 (z<.836)&(z>.501)&((abs(x)>.215)|(y<-.185)|(y>.060)),
                 .785, .646)
    hair = [('FL',63),('SL',101),('BL',146),('BR',214),('SR',259),('FR',297)]
    radial_chain('hair', .028, hair,
                 (z>1.048)&(z<1.59)&((abs(x)>.145)|(y>.06)),
                 1.437, 1.254)
    return landmarks


if __name__ == '__main__':
    src = Path(sys.argv[1] if len(sys.argv)>1 else os.getenv('MIO_SOURCE','/Users/ushopal/Downloads/mio.glb'))
    output = Path(sys.argv[2]) if len(sys.argv)>2 else Path(__file__).with_name('mio-landmarks.json')
    vertex = source_positions(src)
    data = {'source': src.name, 'bounds': [vertex.min(0).tolist(), vertex.max(0).tolist()],
            'landmarks': measure(vertex)}
    output.write_text(json.dumps(data, indent=2)+'\n', encoding='utf-8')
