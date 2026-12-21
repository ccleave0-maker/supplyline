"""Render exported meshes exactly as the game gets them. usage: preview.py out.png scene.json
scene: {cam:[x,y,z], look:[x,y,z], fov, w,h, light:"studio|night|flash", items:[{m, p:[x,y,z], r:[rx,ry,rz] deg, s}]}  (Roblox coordinates)"""
import bpy, sys, json, math, os, numpy as np
from mathutils import Matrix, Vector, Euler
out, sc = sys.argv[-2], json.load(open(sys.argv[-1])); D = os.environ.get("MESH_OUT", "/tmp/meshes")
bpy.ops.wm.read_factory_settings(use_empty=True); S = bpy.context.scene
C = Matrix(((1, 0, 0, 0), (0, 0, -1, 0), (0, 1, 0, 0), (0, 0, 0, 1)))
mat = bpy.data.materials.new("m"); mat.use_nodes = True; nt = mat.node_tree; b = nt.nodes["Principled BSDF"]
a = nt.nodes.new("ShaderNodeVertexColor"); a.layer_name = "Col"; g = nt.nodes.new("ShaderNodeGamma"); g.inputs[1].default_value = 2.2
nt.links.new(a.outputs[0], g.inputs[0]); nt.links.new(g.outputs[0], b.inputs["Base Color"]); b.inputs["Roughness"].default_value = 0.55
cache = {}
def mesh(n):
    if n in cache: return cache[n]
    z = np.load(f"{D}/{n}.npz"); me = bpy.data.meshes.new(n); me.from_pydata(z["p"].tolist(), [], z["t"].tolist())
    at = me.color_attributes.new("Col", "FLOAT_COLOR", "POINT"); at.data.foreach_set("color", np.c_[z["c"], np.ones(len(z["c"]))].astype(np.float32).ravel())
    me.shade_smooth(); me.normals_split_custom_set_from_vertices([tuple(k) for k in z["n"]]); me.materials.append(mat); cache[n] = me; return me
def box(it):
    k = [q / 2 for q in it["box"]]; me = bpy.data.meshes.new("b"); me.from_pydata([(x * k[0], y * k[1], z * k[2]) for x in (-1, 1) for y in (-1, 1) for z in (-1, 1)], [], [(0, 1, 3, 2), (4, 6, 7, 5), (0, 4, 5, 1), (2, 3, 7, 6), (0, 2, 6, 4), (1, 5, 7, 3)])
    m = bpy.data.materials.new("b"); m.use_nodes = True; m.node_tree.nodes["Principled BSDF"].inputs["Base Color"].default_value = (*it["col"], 1); me.materials.append(m); return me
for it in sc["items"]:
    o = bpy.data.objects.new("i", box(it) if "box" in it else mesh(it["m"])); S.collection.objects.link(o)
    if "cf" in it:
        c = it["cf"]; M = Matrix(((c[3], c[4], c[5], c[0]), (c[6], c[7], c[8], c[1]), (c[9], c[10], c[11], c[2]), (0, 0, 0, 1)))
    else:
        r = [math.radians(k) for k in it.get("r", (0, 0, 0))]; s = it.get("s", 1)
        M = Matrix.Translation(it.get("p", (0, 0, 0))) @ (Matrix.Rotation(r[1], 4, "Y") @ Matrix.Rotation(r[0], 4, "X") @ Matrix.Rotation(r[2], 4, "Z")) @ Matrix.Scale(s, 4)
    o.matrix_world = C @ M
def P(p): return C.to_3x3() @ Vector(p)
cam = bpy.data.objects.new("c", bpy.data.cameras.new("c")); S.collection.objects.link(cam); cam.location = P(sc["cam"])
cam.rotation_euler = (P(sc["look"]) - cam.location).to_track_quat("-Z", "Y").to_euler(); cam.data.angle = math.radians(sc.get("fov", 45)); cam.data.clip_end = 5000; S.camera = cam
def light(t, p, e, look=None, size=1, col=(1, 1, 1)):
    d = bpy.data.lights.new("l", t); d.energy = e; d.color = col
    if t == "AREA": d.size = size
    if t == "SPOT": d.spot_size = math.radians(size); d.spot_blend = 0.5; d.shadow_soft_size = 0.2
    o = bpy.data.objects.new("l", d); S.collection.objects.link(o); o.location = P(p)
    if look: o.rotation_euler = (P(look) - o.location).to_track_quat("-Z", "Y").to_euler()
W = bpy.data.worlds.new("w"); S.world = W; W.use_nodes = True; bg = W.node_tree.nodes["Background"]
L = sc.get("light", "studio"); lk = Vector(sc["look"]); d = (Vector(sc["cam"]) - lk).length
if L == "studio":
    bg.inputs[0].default_value = (0.35, 0.38, 0.42, 1); bg.inputs[1].default_value = 0.7
    light("AREA", lk + Vector((d * .6, d * .9, d * .5)), d * d * 14, lk, d * .5); light("AREA", lk + Vector((-d * .8, d * .4, -d * .3)), d * d * 5, lk, d * .5, (.7, .8, 1))
else:
    bg.inputs[0].default_value = (0.01, 0.013, 0.02, 1); bg.inputs[1].default_value = 0.25
    for q in sc.get("lights", []): light("SPOT", q["p"], q["e"], q["look"], q.get("size", 60), q.get("col", (1, .95, .85)))
if sc.get("ground"):
    me = bpy.data.meshes.new("g"); k = 400; me.from_pydata([(-k, -k, 0), (k, -k, 0), (k, k, 0), (-k, k, 0)], [], [(0, 1, 2, 3)]); o = bpy.data.objects.new("g", me); S.collection.objects.link(o)
    gm = bpy.data.materials.new("g"); gm.use_nodes = True; gm.node_tree.nodes["Principled BSDF"].inputs["Base Color"].default_value = (.06, .06, .05, 1); me.materials.append(gm)
S.render.engine = "CYCLES"; S.cycles.samples = sc.get("spp", 24); S.cycles.use_denoising = True; S.cycles.max_bounces = 3
S.render.resolution_x = sc.get("w", 900); S.render.resolution_y = sc.get("h", 700); S.view_settings.view_transform = "Standard"; S.render.threads_mode = "AUTO"
S.render.filepath = out; bpy.ops.render.render(write_still=True)
