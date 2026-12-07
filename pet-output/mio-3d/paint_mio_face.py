"""Cairo antialiased linework for Mio's measured frontal face charts.

Chart coordinates refer to the 960 x 656 projection in build_mio_expressions.
The right-eye drawings are mirrored for the left eye. Compositing uses the
sampled Mio albedo, not a flat skin-tone swatch.
"""
import ctypes as ct
import ctypes.util
import math

import numpy as np


def cairo_api():
    lib = ct.CDLL(ctypes.util.find_library('cairo') or '/opt/homebrew/lib/libcairo.2.dylib')
    ptr, integer, double, void = ct.c_void_p, ct.c_int, ct.c_double, None
    signatures = {
        'image_surface_create_for_data': (ptr, (ptr,integer,integer,integer,integer)),
        'surface_flush': (void,(ptr,)), 'surface_destroy': (void,(ptr,)),
        'create': (ptr,(ptr,)), 'destroy': (void,(ptr,)), 'save': (void,(ptr,)), 'restore': (void,(ptr,)),
        'new_path': (void,(ptr,)), 'move_to': (void,(ptr,double,double)), 'line_to': (void,(ptr,double,double)),
        'curve_to': (void,(ptr,*[double]*6)), 'close_path': (void,(ptr,)), 'clip': (void,(ptr,)),
        'fill': (void,(ptr,)), 'fill_preserve': (void,(ptr,)), 'stroke': (void,(ptr,)),
        'set_source_rgba': (void,(ptr,*[double]*4)), 'set_source': (void,(ptr,ptr)),
        'set_line_width': (void,(ptr,double)), 'set_line_cap': (void,(ptr,integer)),
        'set_line_join': (void,(ptr,integer)), 'translate': (void,(ptr,double,double)),
        'scale': (void,(ptr,double,double)), 'arc': (void,(ptr,*[double]*5)),
        'pattern_create_linear': (ptr,tuple([double]*4)), 'pattern_destroy': (void,(ptr,)),
        'pattern_add_color_stop_rgba': (void,(ptr,*[double]*5)),
    }
    for name,(ret,args) in signatures.items():
        f = getattr(lib,'cairo_'+name)
        f.restype,f.argtypes = ret,args
    return lib


CAIRO = cairo_api()


def rgba(color):
    return tuple(float(v)/255 for v in (*color,255)[:4])


class Canvas:
    def __init__(self, width, height, bounds, flip=False):
        self.raw = np.zeros((height,width,4),np.uint8)
        self.surface = CAIRO.cairo_image_surface_create_for_data(
            self.raw.ctypes.data,0,width,height,width*4)
        self.ctx = CAIRO.cairo_create(self.surface)
        x0,y0,x1,y1 = bounds
        self.call('scale',width/(x1-x0),height/(y1-y0))
        self.call('translate',-x0,-y0)
        if flip:
            self.call('translate',959,0)
            self.call('scale',-1,1)
        self.call('set_line_cap',1)
        self.call('set_line_join',1)

    def call(self, op, *args):
        getattr(CAIRO,'cairo_'+op)(self.ctx,*args)

    def set_color(self,color):
        self.call('set_source_rgba',*rgba(color))

    def path(self, commands):
        self.call('new_path')
        for command,*args in commands:
            self.call({'M':'move_to','L':'line_to','C':'curve_to','Z':'close_path'}[command],*args)

    def fill(self, commands, color):
        self.path(commands)
        self.set_color(color)
        self.call('fill')

    def stroke(self, commands, color, width):
        self.path(commands)
        self.set_color(color)
        self.call('set_line_width',width)
        self.call('stroke')

    def ellipse(self,x,y,rx,ry):
        self.call('new_path')
        self.call('save')
        self.call('translate',x,y)
        self.call('scale',rx,ry)
        self.call('arc',0,0,1,0,math.tau)
        self.call('restore')
        self.call('close_path')

    def oval(self,x,y,rx,ry,color):
        self.ellipse(x,y,rx,ry)
        self.set_color(color)
        self.call('fill')

    def gradient(self,y0,y1,stops):
        pat = CAIRO.cairo_pattern_create_linear(0,y0,0,y1)
        for fraction, color in stops:
            CAIRO.cairo_pattern_add_color_stop_rgba(pat,fraction,*rgba(color))
        self.call('set_source',pat)
        CAIRO.cairo_pattern_destroy(pat)

    def star(self,x,y,r,shade,ry=1.1):
        self.fill([('M',x,y-r*ry),('C',x+r*.16,y-r*.22,x+r*.23,y-r*.17,x+r,y),
                   ('C',x+r*.23,y+r*.17,x+r*.16,y+r*.22,x,y+r*ry),
                   ('C',x-r*.16,y+r*.22,x-r*.23,y+r*.17,x-r,y),
                   ('C',x-r*.23,y-r*.17,x-r*.16,y-r*.22,x,y-r*ry),('Z',)],shade)

    def finish(self):
        CAIRO.cairo_surface_flush(self.surface)
        CAIRO.cairo_destroy(self.ctx)
        CAIRO.cairo_surface_destroy(self.surface)
        return self.raw[:,:,[2,1,0,3]].astype(np.float32)/255


def eye(canvas, mode, palette, side, lashes):
    iris_edge, pupil, dark_gold, gold, honey, flare = palette
    ink, root_ink, thickness, wing_depth = lashes
    edge_ink=tuple(round(a*.63+b*.37) for a,b in zip(ink,root_ink))
    c = canvas
    # Brow and eye on the same chart share curvature; the physical bangs mask the art.
    brows = {
        'angry':[(284,283),(324,272),(365,286),(394,305)],
        'sad':[(276,292),(320,286),(357,270),(391,269)],
        'thinking':[(278,278),(313,266),(345,267),(393,291)] if side=='R' else
                   [(277,296),(310,284),(354,278),(393,291)],
        'surprised':[(273,267),(309,247),(351,253),(393,271)],
        'sleepy':[(279,287),(315,278),(357,288),(395,298)],
    }
    brow=brows.get(mode,[(278,278),(317,263),(359,275),(391,286)])
    if mode != 'blink':
        c.stroke([('M',*brow[0]),('C',*(v for p in brow[1:] for v in p))],(150,106,83,195),4.6)

    if mode in ('happy','blink') or (mode=='wink' and side=='R'):
        if mode=='blink':
            cy=377
            band=thickness*.98
            tip=cy-32
            silhouette=[('M',190,tip),
                ('C',211,tip+8,234,tip+11,250,cy-3),
                ('C',273,cy+5,295,cy+7,319,cy+8),
                ('C',352,cy+8,376,cy+4,403,cy+5),
                ('C',379,cy+12,351,cy+band+8,318,cy+band+8),
                ('C',290,cy+band+8,265,cy+band+2,248,cy+band-4),
                ('C',242,cy+band-4,236,cy+band+1,237,cy+band+11),
                ('C',228,cy+band+5,214,cy-3,211,tip+22),
                ('C',208,tip+16,197,tip+9,190,tip),('Z',)]
        else:
            cy=363
            band=thickness*1.03
            tip=cy-23
            silhouette=[('M',190,tip),
                ('C',214,tip+8,235,tip+2,249,cy-15),
                ('C',267,cy-30,296,cy-37,321,cy-36),
                ('C',357,cy-34,387,cy-17,404,cy+10),
                ('C',374,cy-1,346,cy-13,320,cy-13),
                ('C',290,cy-17,263,cy-2,247,cy+9),
                ('C',240,cy+16,236,cy+band*.92,240,cy+band*1.60),
                ('C',223,cy+band*1.12,216,cy+5,211,cy-4),
                ('C',205,cy-10,198,cy-14,190,tip),('Z',)]
        c.path(silhouette)
        c.gradient(cy-36,cy+band+10,[(0,ink),(.49,ink),(.70,edge_ink),(.93,root_ink)])
        c.call('fill')
        c.stroke([('M',261,cy+34),('C',285,cy+44,324,cy+43,352,cy+36)],(196,137,121,84),2.2)
        return

    # Crown, outer tip, inner corner, lower sclera and iris dimensions.
    # Keep the same measured lash volume as the lid is raised or lowered.
    setup = {
        'excited':(286,308,339,442,375,49,65),
        'surprised':(275,303,325,440,373,38,57),
        'angry':(308,304,352,428,374,43,60),
        'thinking':(320 if side=='R' else 300,320,352 if side=='R' else 339,436,378,43,63),
        'sleepy':(331,335,365,431,389,41,66),
        'relaxed':(314,324,351,435,382,42,64),
        'smug':(319,319,357,430,380,44,61),
        'sad':(294,326,338,443,380,44,63),
        'wink':(299,317,347,439,378,44,62),
    }
    crown,tip,inner,bottom,cy,rx,ry=setup[mode]
    cx=335 if mode not in ('thinking','smug') else 343
    shoulder=tip+17
    center=crown+thickness*1.46
    curve = [('M',240,shoulder),
             ('C',254,center+6,289,center-3,320,center),
             ('C',350,center+1,376,inner-17,405,inner)]
    outline=[*curve,('C',416,bottom-19,365,bottom+8,330,bottom+5),
             ('C',275,bottom+5,241,bottom-24,240,shoulder),('Z',)]
    c.call('save')
    c.path(outline)
    c.call('clip')
    c.path(outline)
    c.gradient(crown,bottom,[(0,(239,214,215)),(.35,(255,251,245)),(1,(254,242,237))])
    c.call('fill')
    c.ellipse(cx,cy,rx,ry)
    c.set_color(iris_edge)
    c.call('fill')
    c.ellipse(cx+.6,cy+.5,rx-3.1,ry-3.5)
    c.call('save')
    c.call('clip')
    c.ellipse(cx+.6,cy+.5,rx-2.9,ry-3.2)
    c.gradient(cy-ry,cy+ry,[(0,dark_gold),(.33,dark_gold),(.57,gold),(.8,honey),(1,flare)])
    c.call('fill')
    for k in range(14):
        q=(k+1)/15
        ax=cx+(q-.5)*rx*1.76
        ay=cy+ry*math.sqrt(max(.05,1-((ax-cx)/rx)**2))*.92
        c.stroke([('M',ax,ay),('C',ax*.88+cx*.12,ay-9,ax*.85+cx*.15,cy+18,cx+(ax-cx)*.61,cy+11)],(*flare[:3],48+int(18*(k%3))),2.1)
    c.oval(cx+2,cy-2,10 if mode!='surprised' else 8,24 if mode!='excited' else 22,pupil)
    c.oval(cx+1,cy+ry*.79,rx*.40,ry*.15,(*flare[:3],148))
    if mode=='excited':
        c.star(cx-8,cy-12,18,(255,245,186),1.13)
        c.star(cx+17,cy+14,8,(255,233,164))
        c.star(cx-24,cy+21,7,(255,249,225))
        c.oval(cx+19,cy-30,4.1,4.6,(255,247,211))
    else:
        c.oval(cx-17,cy-31,9.3,12.3,(255,253,235))
        c.oval(cx+19,cy+19,3.8,4.1,(255,239,180))
        if mode in ('sad','surprised'):
            c.star(cx+15,cy+14,7,(255,252,225))
    c.call('restore')
    # Cast a narrow painted shadow immediately under the upper lid, across
    # both the whites and iris. The clipped curves cannot darken the cheek.
    c.stroke(curve,(29,32,41,64),17)
    c.stroke(curve,(19,20,26,105),7)
    c.stroke([('M',248,bottom-20),('C',279,bottom+9,353,bottom+21,390,bottom-16)],
             (106,65,49,170),2.3)
    c.call('restore')

    lower_tip = min(tip+wing_depth*1.07,bottom-8)
    band=[('M',190,tip-7),
          ('C',210,tip-3,230,tip-8,246,tip-12),
          ('C',266,crown+1,295,crown-4,320,crown),
          ('C',340,crown+2,362,inner-37,376,inner-24),
          ('C',384,inner-20,390,inner-20,397,inner-21),
          ('L',391,inner-16),
          ('C',398,inner-12,403,inner-7,408,inner-5),
          ('L',400,inner-7),
          ('L',405,inner),
          ('C',376,inner-17,350,center+1,320,center),
          ('C',289,center-3,254,center+6,240,shoulder),
          ('C',234,shoulder+14,244,lower_tip-13,252,lower_tip),
          ('C',231,lower_tip-9,219,shoulder+23,213,shoulder+5),
          ('C',207,tip+9,198,tip+3,190,tip-7),('Z',)]
    c.path(band)
    c.gradient(crown,lower_tip,[(0,ink),(.30,edge_ink),(.49,root_ink),(.73,edge_ink),(1,root_ink)])
    c.call('fill')

    if mode=='sad':
        drop=[('M',257,422),('C',258,431,270,442,269,452),
              ('C',266,467,247,466,245,453),('C',244,444,255,431,257,422),('Z',)]
        c.fill(drop,(112,176,207,216))
        c.stroke(drop,(80,144,177,151),1.8)
        c.oval(252,448,3.8,5.5,(249,250,237,222))
        c.oval(259,456,4,2.1,(189,225,237,230))

    if mode in ('happy','excited','relaxed','wink','angry','smug'):
        for k in range(4):
            x=268+k*10
            c.stroke([('M',x,463-abs(1.5-k)*1.1),('L',x+3.7,454-abs(1.5-k)*1.1)],
                     (219,117,128,115 if mode in ('relaxed','excited') else 68),2.5)


def mouth(c, mode):
    ink=(138,60,70)
    closed={
        'thinking':[('M',451,510),('C',468,499,471,500,480,508),('C',491,517,499,504,513,509)],
        'angry':[('M',446,515),('C',460,496,475,500,484,508),('C',496,517,507,499,517,511)],
        'sad':[('M',453,515),('C',462,510,468,498,478,507),('C',487,515,493,507,505,517)],
        'mouthClosed':[('M',457,511),('C',473,503,486,501,503,509)],
        'smug':[('M',445,500),('C',451,518,468,525,480,512),('C',494,522,508,511,514,494)],
        'relaxed':[('M',451,505),('C',458,521,471,520,480,511),('C',487,519,499,519,507,503)],
    }
    if mode in closed:
        c.stroke(closed[mode],(180,105,105,144),6)
        c.stroke(closed[mode],ink,3.65)
        if mode in ('smug','relaxed'):
            c.stroke([('M',470,528),('C',478,530,487,529,491,528)],(216,142,141,86),2.35)
        return

    mouths={
        'happy': (441,516,505,533,508,False),
        'excited':(427,532,499,551,507,True),
        'wink':(439,522,501,541,507,True),
        'sleepy':(460,500,500,530,519,False),
        'surprised':(454,507,488,541,526,False),
        'aa':(434,525,494,548,511,True),
        'ih':(451,511,504,524,512,True),
        'ou':(462,498,499,521,516,False),
        'ee':(437,526,500,530,513,True),
        'oh':(451,509,490,542,526,False),
    }
    l,r,t,b,top_mid,teeth=mouths[mode]
    mid=(l+r)/2
    if mode in ('ou','oh','sleepy','surprised','aa'):
        shape=[('M',mid,t),('C',r-7,t,r+1,b-21,r,b-11),('C',r-3,b+6,l+4,b+6,l,b-8),
               ('C',l-4,b-20,l+7,t,mid,t),('Z',)]
    else:
        shape=[('M',l,t+4),('C',mid-15,top_mid+2,mid+15,top_mid+1,r,t),
               ('C',r-4,b-13,mid+18,b+3,mid,b),('C',mid-20,b,l+9,b-14,l,t+4),('Z',)]
    c.path(shape)
    c.gradient(t,b,[(0,(89,35,58)),(.60,(128,48,68)),(1,(173,64,82))])
    c.call('fill')
    c.call('save')
    c.path(shape)
    c.call('clip')
    if teeth:
        c.fill([('M',l+3,t-5),('L',r-5,t-5),('C',r-7,t+18,mid+8,t+20,l+5,t+12),('Z',)],(253,232,214))
    c.ellipse(mid+2,b+1,(r-l)*.30,max(5,(b-t)*.29))
    c.gradient(b-12,b+3,[(0,(220,111,129)),(1,(240,148,148))])
    c.call('fill')
    c.call('restore')
    c.stroke(shape,(125,51,66,190),2.7)
    c.stroke([('M',mid-8,b+5),('C',mid-3,b+6,mid+5,b+6,mid+9,b+4)],(207,136,136,83),2)
