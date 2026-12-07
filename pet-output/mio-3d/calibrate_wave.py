"""Calibrate the existing shared waving clip for Mio's large head.
The temporal envelope, finger channels, body sway and clip length are retained.
"""
import json
import math
from pathlib import Path
import struct

HERE = Path(__file__).resolve().parent
SOURCE = HERE.parents[1] / 'apps/desktop/src/assets/animations/waving.vrma'
DEST = HERE / 'package/animations/waving.vrma'


def quaternion(rx, ry, rz):
    hx,hy,hz = [math.radians(r)*.5 for r in (rx,ry,rz)]
    cx,cy,cz = map(math.cos,(hx,hy,hz))
    sx,sy,sz = map(math.sin,(hx,hy,hz))
    return (sx*cy*cz+cx*sy*sz, cx*sy*cz-sx*cy*sz,
            cx*cy*sz+sx*sy*cz, cx*cy*cz-sx*sy*sz)


def smooth(v):
    t = min(max(v,0),1)
    return t*t*(3-2*t)


def lerp(a,b,t):
    return a+(b-a)*t


def main():
    data = bytearray(SOURCE.read_bytes())
    length, = struct.unpack_from('<I', data, 12)
    doc = json.loads(data[20:20+length])
    start = length+28
    human = doc['extensions']['VRMC_vrm_animation']['humanoid']['humanBones']
    animation = doc['animations'][0]

    def view(index):
        acc = doc['accessors'][index]
        assert acc['componentType']==5126
        b = doc['bufferViews'][acc['bufferView']]
        return start+b.get('byteOffset',0)+acc.get('byteOffset',0), acc['count']

    def shoulder(lift,wave):
        return (0,0,lerp(4,1,lift))

    def upper(lift,wave):
        return (lerp(-6,28,lift),lerp(6,44,lift),lerp(60,-38,lift))

    def lower(lift,wave):
        return (lerp(0,24,lift),lerp(14,12,lift),lerp(6,-47+18*wave,lift))

    for name, angles in [('rightShoulder',shoulder),('rightUpperArm',upper),('rightLowerArm',lower)]:
        channel = next(c for c in animation['channels'] if c['target']=={'node':human[name]['node'],'path':'rotation'})
        sampler = animation['samplers'][channel['sampler']]
        time, count = view(sampler['input'])
        values, _ = view(sampler['output'])
        duration, = struct.unpack_from('<f',data,time+(count-1)*4)
        for i in range(count):
            t, = struct.unpack_from('<f',data,time+i*4)
            u = t/duration
            lift = smooth(u/.22)*smooth((1-u)/.24)
            wave = math.sin(2*math.pi*u*3.2)*lift
            struct.pack_into('<4f',data,values+i*16,*quaternion(*angles(lift,wave)))
    DEST.parent.mkdir(parents=True,exist_ok=True)
    DEST.write_bytes(data)


if __name__=='__main__':
    main()
