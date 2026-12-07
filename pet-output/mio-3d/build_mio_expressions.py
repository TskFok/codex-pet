"""Derive Mio's surface charts from the existing skinned mesh and 4K albedo.

The artwork uses the source mesh's frontal projection. The mouth follows
source triangles, while the eye charts follow the fitted cheek and the
measured side-lock depth. Shape keys reveal the corresponding atlas regions.
"""
from pathlib import Path
import subprocess

import bpy
from mathutils.bvhtree import BVHTree
import numpy as np

from paint_mio_face import Canvas, eye, mouth

ROOT = Path(__file__).resolve().parent
SIZE = (960,656)
X_LIMIT = (-.226,.226)
Z_LIMIT = (.863,.554)
RIGHT = (157,237,440,491)
LEFT = (959-RIGHT[2],RIGHT[1],959-RIGHT[0],RIGHT[3])
MOUTH = (360,465,600,560)
CHARTS = {'R':RIGHT,'L':LEFT,'M':MOUTH}
EMOTIONS = ('happy','angry','sad','relaxed','surprised','excited','thinking','sleepy','smug','wink')
VISEMES = ('aa','ih','ou','ee','oh','mouthClosed')
BLINKS = ('blink','blinkLeft','blinkRight')
LOOKS = ('lookUp','lookDown','lookLeft','lookRight')
EXPRESSION_MAP = {
    'happy':'happy','excited':'excited','confused':'thinking','angry':'angry',
    'shy':'relaxed','sleepy':'sleepy','surprised':'surprised','sad':'sad',
    'dizzy':'sad','smug':'smug','wink':'wink',
}
ART = tuple((mode,side) for mode in EMOTIONS for side in CHARTS) + (
    ('blink','R'),('blink','L'),
) + tuple((mode,'M') for mode in VISEMES)
ATLAS_SIZE = (4096,2048)
TILE = (512,384)
PAD = 8


def smooth(a,b,v):
    t = np.clip((v-a)/(b-a),0,1)
    return t*t*(3-2*t)


def project(v):
    return np.column_stack(((v[:,0]-X_LIMIT[0])/(X_LIMIT[1]-X_LIMIT[0])*(SIZE[0]-1),
                            (v[:,2]-Z_LIMIT[0])/(Z_LIMIT[1]-Z_LIMIT[0])*(SIZE[1]-1)))


def sample_face(mesh):
    vertices = np.array([v.co[:] for v in mesh.data.vertices],dtype=np.float32)
    triangles = np.array([p.vertices[:] for p in mesh.data.polygons])
    uv = np.array([d.uv[:] for d in mesh.data.uv_layers.active.data]).reshape(-1,3,2)
    tree = BVHTree.FromPolygons(vertices,triangles,all_triangles=True)
    image = next(n.image for n in mesh.data.materials[0].node_tree.nodes
                 if n.type=='TEX_IMAGE' and n.image.colorspace_settings.name=='sRGB')
    w,h = image.size
    img = np.frombuffer(subprocess.run(['magick','-','-depth','8','RGB:-'],input=image.packed_file.data,
                       check=True,stdout=subprocess.PIPE).stdout,np.uint8).reshape(h,w,3)
    width,height = SIZE
    xs = np.linspace(*X_LIMIT,width)
    zs = np.linspace(*Z_LIMIT,height)
    ids = np.full((height,width),-1,np.int32)
    depth1 = np.full((height,width),np.nan,np.float32)
    depth2 = depth1.copy()
    region = (RIGHT[0]-3,232,LEFT[2]+4,566)
    for i in range(region[1],region[3]):
        for j in range(region[0],region[2]):
            hit,_,idx,_ = tree.ray_cast((xs[j],-.26,zs[i]),(0,1,0),.55)
            if hit is None:
                continue
            ids[i,j],depth1[i,j] = idx,hit.y
            second,_,_,_ = tree.ray_cast((xs[j],hit.y+.000023,zs[i]),(0,1,0),.48)
            if second is not None:
                depth2[i,j] = second.y
    a,b,c = np.moveaxis(vertices[triangles[ids]],2,0)
    u,v = b-a,c-a
    d = np.empty_like(a)
    d[:,:,0],d[:,:,1],d[:,:,2] = xs[None,:],depth1,zs[:,None]
    d -= a
    dot = lambda a,b: np.sum(a*b,axis=-1)
    uu,vv,uvdot = dot(u,u),dot(v,v),dot(u,v)
    det = uu*vv-uvdot**2
    with np.errstate(invalid='ignore', divide='ignore'):
        bu = (vv*dot(d,u)-uvdot*dot(d,v))/det
        bv = (uu*dot(d,v)-uvdot*dot(d,u))/det
    ua,ub,uc = np.moveaxis(uv[ids],2,0)
    tex = ua+bu[:,:,None]*(ub-ua)+bv[:,:,None]*(uc-ua)
    tex[~np.isfinite(tex)] = 0
    ind = np.clip((tex*[w,-h]+[0,h]).astype(int),[0,0],[w-1,h-1])
    rgb = img[ind[:,:,1],ind[:,:,0]]
    loop_indices=np.clip((uv*[w,-h]+[0,h]).astype(int),[0,0],[w-1,h-1])
    loop_rgb=img[loop_indices[:,:,1],loop_indices[:,:,0]]
    vertex_rgb=np.zeros_like(vertices)
    count=np.bincount(triangles.ravel(),minlength=len(vertices))
    for k in range(3):
        vertex_rgb[:,k]=np.bincount(triangles.ravel(),weights=loop_rgb[:,:,k].ravel(),
                                    minlength=len(vertices))/np.maximum(1,count)
    return vertices,triangles,rgb,depth1,depth2,vertex_rgb


def sampled_palette(rgb):
    pieces = [(j,i) for j,i in [(320,303),(338,372),(338,343),(321,393),(333,412),(339,426)]]
    colors = []
    for x,y in pieces:
        tile = rgb[y-3:y+4,x-3:x+4]
        colors.append(tuple(np.rint(np.median(tile.reshape(-1,3),axis=0)).astype(int)))
    return colors


def sampled_lashes(rgb):
    # Mirror only for measuring; the two eye charts retain their own placement
    # and occlusion. Exclude the iris pupils and the pale brow.
    luma_weights = np.array((.2126,.7152,.0722))
    ink_samples, band_sizes, wing_sizes = [], [], []
    for side_rgb in (rgb,rgb[:,::-1]):
        region = side_rgb[283:402,191:408].astype(float)
        r,g,b = np.moveaxis(region,2,0)
        luma = region @ luma_weights
        silhouette = (luma<88) & (b>g+1) & (r>g-3)
        core = region[:64,69:181]
        ink_samples.append(core[silhouette[:64,69:181]])
        band_sizes.append(np.median(silhouette[:,104:185].sum(axis=0)))
        wing_sizes.append(np.percentile(silhouette[:,16:63].sum(axis=0),85))
    ink = np.concatenate(ink_samples)
    luminance = ink @ luma_weights

    def tone(percentile):
        level = np.percentile(luminance,percentile)
        return tuple(np.rint(np.median(ink[np.abs(luminance-level)<=1.3],axis=0)).astype(int))

    # Use the dark albedo from the origin, including its darker root tone.
    def charcoal(sample, shade):
        luma = round(np.dot(sample, luma_weights)*shade)
        return (luma, luma+1, luma+4)

    return (charcoal(tone(72),1.21),charcoal(tone(2.5),.68),
            float(np.mean(band_sizes)),float(np.mean(wing_sizes)))


def bilinear(data,x,y):
    i,j = x.astype(int),y.astype(int)
    u,v = x-i,y-j
    weights = ((1-u)*(1-v),u*(1-v),(1-u)*v,u*v)
    patches = (data[j,i],data[j,i+1],data[j+1,i],data[j+1,i+1])
    return sum((w[...,None]*p if p.ndim>w.ndim else w*p) for w,p in zip(weights,patches))


def soft_expand(mask, radius, feather):
    value = mask.astype(float)
    for axis in range(2):
        v = np.moveaxis(value,axis,0)
        pad = np.pad(v,[(radius,radius),(0,0)],mode='edge')
        v = np.maximum.reduce([pad[k:k+len(v)] for k in range(2*radius+1)])
        pad = np.pad(v,[(feather,feather),(0,0)],mode='edge')
        sums=np.cumsum(np.pad(pad,[(1,0),(0,0)]),axis=0)
        w=2*feather+1
        value=np.moveaxis((sums[w:]-sums[:-w])/w,0,axis)
    return value


def depth_terms(x,y):
    a,b=(x-320)/110,(y-361)/110
    return np.stack([a**i*b**j for i in range(5) for j in range(5-i)],axis=-1)


class FacialSurface:
    def __init__(self,rgb,near,far):
        y,x=np.indices(near.shape)
        r,g,b=np.moveaxis(rgb.astype(float),-1,0)
        good=(r>236)&(g>200)&(r-b>9)&(r-g>6)&(far>.05)&(y>239)&(y<496)
        self.coefs={}
        self.near=near
        # Fit the front of the side locks independently from the cheek. An
        # average of the nearest samples bridges narrow gaps between strands.
        self.side_lock_depth={}
        for side,field in [('R',near),('L',near[:,::-1])]:
            strip=field[263:437,173:274]
            self.side_lock_depth[side]=-soft_expand(-strip,3,5)
        u=np.minimum(x,959-x)
        corners=(u>171)&(u<430)&(y>276)&(y<425)&(near<-.095)
        self.ink=soft_expand(corners&(r<128)&(g<118),9,7)
        for side,u in [('R',x),('L',959-x)]:
            use=good&(u>205)&(u<437)&(x%2==0)&(y%2==0)&np.isfinite(near)
            terms=depth_terms(u[use],y[use])
            values=near[use]
            inlier=np.ones(len(values),bool)
            for _ in range(4):
                coef=np.linalg.lstsq(terms[inlier],values[inlier],rcond=None)[0]
                inlier=abs(terms@coef-values)<.0018
            self.coefs[side]=coef

    def depth(self,side,project_x,project_y):
        return depth_terms(np.clip(project_x,185,439),np.clip(project_y,240,486)) @ self.coefs[side]

    def wing_lift(self,side,u,y):
        front=bilinear(self.side_lock_depth[side],np.clip(u-173,0,99),np.clip(y-263,0,172))
        cheek=self.depth(side,u,y)
        across=smooth(171,186,u)*(1-smooth(240,270,u))
        along=smooth(270,287,y)*(1-smooth(409,432,y))
        return np.maximum(cheek-front+.0025,0)*across*along

    def reshape(self,p,cols):
        x,y=project(p).T
        u=np.where(x<480,x,959-x)
        target=np.where(x<480,self.depth('R',u,y),self.depth('L',u,y))
        dst=target+.0012-p[:,1]
        r,g,b=cols.T
        ink=(1-smooth(95,185,r))
        hair=smooth(2,13,b-g)*(1-smooth(2,11,r-b))*smooth(130,194,r)
        front=smooth(-.066,-.093,p[:,1])
        inside=eye_envelope(u,y)
        regular=(1-hair)*smooth(-.014,-.006,dst)*(1-smooth(.012,.029,dst))
        # Retract the sculpted Neutral lash tips into the corrective skin
        # surface while preserving the strands of hair around them.
        xi,yi=np.rint(x).astype(int).clip(0,SIZE[0]-1),np.rint(y).astype(int).clip(0,SIZE[1]-1)
        local=np.nan_to_num(self.near[yi,xi],nan=0)
        first=1-smooth(.0035,.025,abs(p[:,1]-local))
        raster_ink=self.ink[yi,xi]*first
        tips=np.maximum(ink*inside,raster_ink)*(1-smooth(.058,.075,abs(dst)))
        tip_retraction = raster_ink*(1-smooth(225,251,u))*smooth(.010,.024,dst)*.016
        return (np.clip(dst,-.008,.064)*np.maximum(inside*regular,tips)+tip_retraction)*front


def eye_envelope(u,y):
    outline=(abs(u-312)/124)**4+(abs(y-356)/98)**4
    wing=smooth(167,190,u)*(1-smooth(234,264,u))*smooth(282,302,y)*(1-smooth(403,431,y))
    return np.maximum(1-smooth(.86,1.29,outline),wing)


def body_samples(rgb, side, width, height):
    x0,y0,x1,y1 = CHARTS[side]
    x,y = np.meshgrid(np.linspace(x0,x1,width),np.linspace(y0,y1,height))
    rgb = bilinear(rgb,x,y)/255
    u = x if side!='L' else 959-x
    r,g,b = np.moveaxis(rgb,2,0)
    skin = (r>.90)&(g>.76)&(r-b>.033)&(r-g>.020)&(r-b<.17)
    lip = (r-g>.085)&(r-b>.075)&(y>488)&(y<532)&(abs(x-479)<47)
    cool = (r>.58)&(r-b<.032)&(g-b<-.006)
    skin_fit = skin & ~lip
    # Fit local tint and the warm cheek gradient to many genuine skin texels.
    px = (x-(x1+x0)/2)/140
    py = (y-(y1+y0)/2)/100
    fit = np.stack((np.ones_like(px),px,py,px*px,py*py,px*py),axis=-1)
    keep = skin_fit[::3,::3]
    coef = np.linalg.lstsq(fit[::3,::3][keep],rgb[::3,::3][keep],rcond=None)[0]
    backdrop = np.clip(fit@coef,.55,1)
    if side=='M':
        erase = soft_expand(lip,8,13)
        match = skin & ~lip
        backdrop = np.where(match[:,:,None],rgb,backdrop)
    else:
        frame = (u>176)&(u<430)&(y>259)&(y<447)
        whites = (r>.90)&(r-b<.033)&(g-b>-.006)
        amber = (r-b>.135)&(r-g>.039)
        feature = frame & ((r<.86) | amber | (whites & (y>306)))
        feature &= ~cool
        edge_field = ((u-316)/117)**2+((y-360)/96)**2
        erase = np.maximum(soft_expand(feature,12,15),.82*(1-smooth(.53,1.67,edge_field)))
        # Where there is no painted pigment, the atlas uses the original skin
        # texel exactly. The fitted tint fills the baked iris, lash and sclera.
        match = skin*(1-.12*erase)
        backdrop = backdrop*(1-match[:,:,None])+rgb*match[:,:,None]
    return x,y,u,rgb,backdrop,erase


def atlas(rgb,surface,destination):
    width,height = TILE[0]-2*PAD,TILE[1]-2*PAD
    image = np.zeros((ATLAS_SIZE[1],ATLAS_SIZE[0],4),np.uint8)
    samples = {s:body_samples(rgb,s,width,height) for s in CHARTS}
    palette = sampled_palette(rgb)
    lashes = sampled_lashes(rgb)
    print('MIO_LASH_REFERENCE',lashes,flush=True)

    def tile(i,side,base,alpha):
        x,y,_,original,_,_=samples[side]
        x0,y0,x1,y1=CHARTS[side]
        dist=np.minimum.reduce([x-x0,x1-x,y-y0,y1-y])
        straight=base/np.maximum(alpha[:,:,None],.0001)
        alpha=alpha*smooth(0,7,dist)
        straight[alpha<.003]=original[alpha<.003]
        sx,sy=i%8*TILE[0]+PAD,i//8*TILE[1]+PAD
        rgba=np.dstack((straight,alpha))
        image[sy:sy+height,sx:sx+width]=np.clip(np.rint(rgba*255),0,255).astype(np.uint8)

    # The patch behind each outer wing erases the retracted Neutral lashes
    # without carrying any skin pigment out over the hair.
    eye_erase={}
    for j,side in enumerate(('R','L')):
        _,y,u,_,background,erase=samples[side]
        lift=surface.wing_lift(side,u,y)
        retained=erase*(1-smooth(.003,.011,lift))
        eye_erase[side]=retained
        # Extend the cleanup inward past the lifted wing. Viewed obliquely,
        # the wing and the retracted Neutral lashes are offset by parallax.
        skin=erase*(1-smooth(273,290,u))*smooth(270,281,y)*(1-smooth(420,430,y))
        tile(len(ART)+j,side,background*skin[:,:,None],skin)

    for i,(mode,side) in enumerate(ART):
        c=Canvas(width,height,CHARTS[side],flip=side=='L')
        if side=='M':
            mouth(c,mode)
        else:
            eye(c,mode,palette,side,lashes)
        rgba=c.finish()
        _,y,u,_,background,erase=samples[side]
        erase=eye_erase.get(side,erase)
        # All colors below are straight sRGB until composited to premultiplied art.
        blush_strength={'happy':.22,'excited':.25,'relaxed':.32,'wink':.22,'smug':.17,'angry':.15}
        blush=(blush_strength.get(mode,0)*np.exp(-((u-290)/34)**2-((y-456)/15)**2)
               if side!='M' else np.zeros_like(y))
        base=np.array([.96,.55,.59])*blush[:,:,None]+background*erase[:,:,None]*(1-blush[:,:,None])
        alpha=blush+erase*(1-blush)
        base=rgba[:,:,:3]+base*(1-rgba[:,:,3,None])
        alpha=rgba[:,:,3]+alpha*(1-rgba[:,:,3])
        tile(i,side,base,alpha)
    subprocess.run(['magick','-size',f'{ATLAS_SIZE[0]}x{ATLAS_SIZE[1]}','-depth','8','rgba:-',
                    '-strip','-define','png:color-type=6','-define','png:compression-level=9',
                    '-define','png:compression-filter=5','-define','png:compression-strategy=1',
                    str(destination)],input=image.tobytes(),check=True)
    packed = bpy.data.images.load(str(destination),check_existing=False)
    packed.name = 'Mio_Expression_Atlas.png'
    packed.alpha_mode = 'STRAIGHT'
    packed.pack()
    packed.filepath = '//Mio_Expression_Atlas.png'
    return packed


def key(obj,name,coords):
    block = obj.shape_key_add(name=name,from_mix=False)
    block.data.foreach_set('co',coords.astype(np.float32).ravel())
    return block


def delta_for(mode,p,corrective=None):
    uv = project(p)
    x,y = uv.T
    ax = np.where(x<480,x,959-x)
    eye_local = np.exp(-((ax-335)/57)**4-((y-376)/67)**4)
    cheek = np.exp(-((ax-295)/56)**2-((y-459)/27)**2)
    lip = np.exp(-((x-480)/60)**2-((y-511)/32)**2)
    face = (p[:,1]<-.095) & (y>249)&(y<559)&(x>223)&(x<736)
    out = np.zeros_like(p)
    if mode in LOOKS:
        # Move the original baked pupils and nearby sclera continuously. The
        # eyelash crease and the boundary of each eye remain pinned.
        iris = np.exp(-((ax-336)/51)**4-((y-381)/49)**4)
        iris *= smooth(322,350,y)*(1-smooth(418,440,y))*face
        sx = {'lookLeft':.006,'lookRight':-.006}.get(mode,0)
        sz = {'lookUp':.0047,'lookDown':-.0047}.get(mode,0)
        out[:,0] = iris*sx
        out[:,2] = iris*sz
    elif mode in EMOTIONS:
        strength = {'happy':.0010,'angry':.00105,'sad':.00035,'relaxed':.00082,'surprised':-.00030,
                    'excited':.00080,'thinking':.00032,'sleepy':.00026,'smug':.00073,'wink':.00068}[mode]
        out[:,1] = -(cheek*strength+eye_local*.00005)*face
        out[:,2] = cheek*strength*.48*face
        out[:,1] -= lip*.00021*face
    elif mode in BLINKS:
        gate = np.ones_like(x) if mode=='blink' else ((x>480) if mode=='blinkLeft' else (x<480))
        out[:,1] = .00025*eye_local*face*gate
    else:
        out[:,1] = lip*face*({'aa':-.00057,'ih':-.00023,'ou':-.00033,'ee':-.00026,
                               'oh':-.00050,'mouthClosed':-.00010}[mode])
    if corrective is not None and (mode in EMOTIONS or mode in BLINKS):
        gate = 1 if mode not in ('blinkLeft','blinkRight','wink') else (
            (x>480) if mode=='blinkLeft' else (x<480) if mode=='blinkRight' else
            np.where(x<480,1.,.95))
        out[:,1] += corrective*gate
    out[abs(out)<.000008] = 0
    return out


def patch_data(mesh,p,t,depth,surface):
    uv=project(p)
    normal=np.array([v.normal[:] for v in mesh.data.vertices],np.float32)
    n = np.array([f.normal[:] for f in mesh.data.polygons])
    centers=p[t].mean(axis=1)
    coords=project(centers)
    xi,yi = coords.round().astype(int).T
    xi=np.clip(xi,0,SIZE[0]-1)
    yi=np.clip(yi,0,SIZE[1]-1)
    front=(abs(depth[yi,xi]-centers[:,1])<.0024)&(n[:,1]<-.08)&(centers[:,1]<-.075)
    # Smooth source normals and a fraction-of-a-millimeter camera-facing bias
    # remove coincident depth without lifting the silhouette off the face.
    off = normal*.00030
    off[:,1] -= .00042

    def eye_grid(side,columns,rows,wing):
        columns=columns if side=='R' else 959-columns[::-1]
        x,y=np.meshgrid(columns,rows)
        nx,ny=len(columns),len(rows)
        u=x if side=='R' else 959-x
        yy=surface.depth(side,u,y)
        if wing:
            yy-=surface.wing_lift(side,u,y)
        coords=np.column_stack((X_LIMIT[0]+(X_LIMIT[1]-X_LIMIT[0])*x.ravel()/(SIZE[0]-1),
                                yy.ravel()-(.00125 if wing else .00080),
                                Z_LIMIT[0]+(Z_LIMIT[1]-Z_LIMIT[0])*y.ravel()/(SIZE[1]-1)))
        # Down in chart pixels is -Z, thus this winding faces -Y.
        faces=[]
        for j in range(ny-1):
            for i in range(nx-1):
                k=j*nx+i
                faces.extend(((k,k+nx,k+1),(k+1,k+nx,k+nx+1)))
        return coords.copy(),coords,np.column_stack((x.ravel(),y.ravel())),np.array(faces)

    out = {}
    for side,(x0,y0,x1,y1) in CHARTS.items():
        if side != 'M':
            # Use closer spacing around the contour of the external side lock.
            columns=np.r_[157,175:253:7,256:278:7,285:440:12,440]
            rows=np.r_[237,251,265,278:430:8,439,452,468,491]
            out[side]=eye_grid(side,columns,rows,wing=True)
            out['skin',side]=eye_grid(side,np.r_[170:261:10,276,292],
                                      np.r_[270:425:10,430],wing=False)
        else:
            support=(coords[:,0]>x0-7)&(coords[:,0]<x1+7)&(coords[:,1]>y0-6)&(coords[:,1]<y1+6)
            chosen=t[front&support]
            indices,inv=np.unique(chosen,return_inverse=True)
            out[side]=(p[indices],p[indices]+off[indices],uv[indices],inv.reshape(-1,3))
    return out


def overlay_object(mesh,arm,p,t,depth,image,surface):
    patches=patch_data(mesh,p,t,depth,surface)
    active,base,uv_all,polys=[],[],[],[]
    spans=[]
    k=0
    pivot=np.array([0,-.016,.718],dtype=np.float32)
    for i,(mode,side) in enumerate(ART):
        layers=[(i,patches[side])]
        if side!='M':
            skin_tile=len(ART)+int(side=='L')
            layers.insert(0,(skin_tile,patches['skin',side]))
        posed_parts=[]
        start=k
        x0,y0,x1,y1=CHARTS[side]
        for tile,(original,posed,uv,tri) in layers:
            posed_parts.append(posed+delta_for(mode,original))
            base.append(pivot+(original-pivot)*.003)
            u=np.clip((uv[:,0]-x0)/(x1-x0),-.010,1.010)*(TILE[0]-2*PAD-1)+tile%8*TILE[0]+PAD
            v=np.clip((uv[:,1]-y0)/(y1-y0),-.010,1.010)*(TILE[1]-2*PAD-1)+tile//8*TILE[1]+PAD
            uv_all.append(np.column_stack(((u+.5)/ATLAS_SIZE[0],1-(v+.5)/ATLAS_SIZE[1])))
            polys.append(tri+k)
            k+=len(original)
        active.append((mode,side,np.concatenate(posed_parts)))
        spans.append(slice(start,k))
    base=np.concatenate(base)
    polys=np.concatenate(polys)
    data=bpy.data.meshes.new('Mio • Facial Expression Charts')
    data.from_pydata(base.tolist(),[],polys.tolist())
    data.update()
    layer=data.uv_layers.new(name='Expression Atlas')
    atlas_uv=np.concatenate(uv_all)
    layer.data.foreach_set('uv',atlas_uv[polys.ravel()].astype(np.float32).ravel())
    data.polygons.foreach_set('use_smooth',np.ones(len(polys),np.bool_))
    o=bpy.data.objects.new('FacialExpressionsOverlay',data)
    bpy.context.collection.objects.link(o)
    o.parent=arm
    group=o.vertex_groups.new(name='head')
    group.add(list(range(len(base))),1,'REPLACE')
    mod=o.modifiers.new('Head Skin','ARMATURE')
    mod.object=arm
    material=bpy.data.materials.new('Mio • Painted Facial Expressions')
    material.surface_render_method='BLENDED'
    material.use_backface_culling=True
    material.use_nodes=True
    nt=material.node_tree
    shader=next(n for n in nt.nodes if n.type=='BSDF_PRINCIPLED')
    shader.inputs['Roughness'].default_value=.96
    shader.inputs['Specular IOR Level'].default_value=.42
    tex=nt.nodes.new('ShaderNodeTexImage')
    tex.image=image
    tex.extension='CLIP'
    nt.links.new(tex.outputs['Color'],shader.inputs['Base Color'])
    nt.links.new(tex.outputs['Alpha'],shader.inputs['Alpha'])
    data.materials.append(material)
    key(o,'Basis',base)
    for span,(mode,side,coords) in zip(spans,active):
        target=base.copy()
        target[span]=coords
        key(o,f'Art.{mode}.{side}',target)
    print('MIO_FACE_OVERLAY',len(base),len(polys),'triangles',flush=True)
    return o


def bind(arm,mesh,overlay):
    ext = arm.data.vrm_addon_extension.vrm1
    expressions=ext.expressions
    expressions.custom.clear()
    for name in ('excited','thinking','sleepy','smug','wink','mouthClosed'):
        expressions.custom.add().custom_name=name
    registry=expressions.all_name_to_expression_dict()
    for name in (*EMOTIONS,*VISEMES,*BLINKS,*LOOKS):
        expr=registry[name]
        expr.morph_target_binds.clear()
        expr.is_binary=name not in LOOKS
        for channel in ('blink','look_at','mouth'):
            blocked=name in EMOTIONS or (name in BLINKS and channel=='look_at')
            setattr(expr,'override_'+channel,'block' if blocked else 'none')
        if name in EMOTIONS:
            art=tuple(f'Art.{name}.{s}' for s in CHARTS)
        elif name in BLINKS:
            art=tuple(f'Art.blink.{s}' for s in
                      (('R','L') if name=='blink' else ('L',) if name=='blinkLeft' else ('R',)))
        elif name in VISEMES:
            art=(f'Art.{name}.M',)
        else:
            art=()
        for obj, shape in [(mesh,f'Face.{name}'),*((overlay,s) for s in art)]:
            b=expr.morph_target_binds.add()
            b.node.mesh_object_name=obj.name
            b.index=shape
            b.weight=1
    ext.look_at.type='expression'
    ext.look_at.offset_from_head_bone=(0,.146,0)
    for range_map in (ext.look_at.range_map_horizontal_inner,ext.look_at.range_map_horizontal_outer,
                      ext.look_at.range_map_vertical_down,ext.look_at.range_map_vertical_up):
        range_map.input_max_value=12
        range_map.output_scale=1


def build_expressions(mesh,arm,output=ROOT):
    if old:=bpy.data.objects.get('FacialExpressionsOverlay'):
        old_mesh=old.data
        old_materials=list(old_mesh.materials)
        bpy.data.objects.remove(old,do_unlink=True)
        if not old_mesh.users:
            bpy.data.meshes.remove(old_mesh)
        for material in old_materials:
            if material is None or material.users:
                continue
            old_atlases={node.image for node in material.node_tree.nodes
                         if node.type=='TEX_IMAGE' and node.image
                         and node.image.name.startswith('Mio_Expression_Atlas.png')}
            bpy.data.materials.remove(material)
            for old_atlas in old_atlases:
                if not old_atlas.users:
                    bpy.data.images.remove(old_atlas)
    if mesh.data.shape_keys:
        mesh.shape_key_clear()
    p,t,rgb,d1,d2,cols=sample_face(mesh)
    surface=FacialSurface(rgb,d1,d2)
    correction=surface.reshape(p,cols)
    image=atlas(rgb,surface,Path(output)/'Mio_Expression_Atlas.png')
    o=overlay_object(mesh,arm,p,t,d1,image,surface)
    key(mesh,'Basis',p)
    for name in (*EMOTIONS,*VISEMES,*BLINKS,*LOOKS):
        key(mesh,'Face.'+name,p+delta_for(name,p,correction))
    bind(arm,mesh,o)
    bpy.context.view_layer.update()
    return o
