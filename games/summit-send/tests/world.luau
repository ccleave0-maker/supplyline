local fs = require("@lune/fs")
local serde = require("@lune/serde")
local process = require("@lune/process")
local luau = require("@lune/luau")
local roblox = require("@lune/roblox")
local task = require("@lune/task")

-- Loads a module with the fake globals passed in as locals, so it still runs as native code (photos decode ~10x faster).
local function loader(H, env, cache)
	env, cache = env or H.env, cache or {}
	local function req(what)
		local path = if type(what) == "string" then what else rawget(what, "__path")
		if cache[path] ~= nil then return cache[path] end
		local file = if fs.isFile(path .. ".luau") then path .. ".luau" else path .. "/init.luau"
		local names, values = { "script", "require" }, { H.node(path), nil }
		values[2] = req
		for k, v in env do
			if k ~= "require" then
				table.insert(names, k)
				table.insert(values, v)
			end
		end
		local fn = luau.load("local " .. table.concat(names, ",") .. " = ... " .. fs.readFile(file), { debugName = file, codegenEnabled = not process.env.SEND_SLOW })
		cache[path] = fn(table.unpack(values, 1, #names))
		return cache[path]
	end
	return req
end

-- A stand-in for the engine: the mesh, image and terrain calls check their arguments the way Roblox documents them,
-- and remember what was built. off = true behaves like an experience without "Allow Mesh / Image APIs".
local active
local registered = false
local function engine(H, off)
	local Enum, Instance, Vector3 = roblox.Enum, roblox.Instance, roblox.Vector3
	local E = { meshes = 0, tris = 0, images = 0, pixels = 0, live = 0, chunks = {}, writes = 0, writeTime = 0, moved = 0, warnings = {}, cleared = 0, put = {}, offset = 0.7 }
	local A = {}
	local function denied() if off then error("This API is not enabled for this experience") end end
	local function whole(n, max, what) assert(n % 1 == 0 and n >= 1 and n <= max, what .. " " .. n) end
	function A.CreateEditableMesh()
		denied()
		E.live += 1
		local em = { kind = "mesh", v = {}, f = {}, set = {} }
		function em:BatchAdd(attr, list)
			local ids = {}
			assert(#list > 0 and not self.gone)
			if attr == Enum.MeshAttribute.Vertex then
				assert(#list <= 60000, "too many vertices")
				for i, p in list do assert(typeof(p) == "Vector3" and p.X == p.X, "vertex"); self.v[i], ids[i] = p, { "v", i } end
			else
				assert(attr == Enum.MeshAttribute.Face and #list <= 20000, "too many triangles")
				for i, f in list do
					assert(#f == 3)
					for _, id in f do assert(id[1] == "v" and self.v[id[2]], "face uses a missing vertex") end
					self.f[i], ids[i] = f, { "f", i }
				end
			end
			return ids
		end
		function em:BatchGetVertexAttributes(attr, ids)
			assert(#self.f > 0, "vertices have no normal, UV or colour before their faces exist")
			local used, out = {}, {}
			for _, f in self.f do for _, id in f do used[id[2]] = true end end
			for i, id in ids do out[i] = if used[id[2]] then { { attr.Name, id[2] } } else {} end
			return out
		end
		local kinds = { Normal = "Vector3", UV = "Vector2", Color = "Color3" }
		function em:BatchSetValues(ids, values)
			assert(#ids == #values)
			for i, id in ids do assert(typeof(values[i]) == kinds[id[1]], id[1] .. " got " .. typeof(values[i])) end
			self.set[ids[1][1]] = #ids
		end
		function em:Destroy() assert(not self.gone); self.gone = true; E.live -= 1 end
		return em
	end
	function A.CreateEditableMeshAsync(_, content, o)
		local src = content.object
		assert(not src.gone and o.FixedSize)
		local em = A.CreateEditableMesh()
		em.v, em.f, em.set = src.v, src.f, src.set
		return em
	end
	function A.CreateDataModelContentAsync(_, content)
		assert(not content.object.gone)
		return Enum.CreateContentResult.Success, { object = table.clone(content.object), still = true }
	end
	function A.CreateMeshPartAsync(_, content, o)
		denied()
		local m = content.object
		assert(m.kind == "mesh" and not m.gone and m.set.Normal and typeof(o.CollisionFidelity) == "EnumItem")
		local lo, hi = Vector3.one * math.huge, Vector3.one * -math.huge
		for _, p in m.v do lo, hi = lo:Min(p), hi:Max(p) end
		local size = hi - lo
		assert(math.max(size.X, size.Y, size.Z) <= 2048, "part larger than 2048 studs")
		assert(((lo + hi) / 2).Magnitude < 0.05, "mesh is not centred, the part would shift")
		E.meshes += 1
		E.tris += #m.f
		local part = Instance.new("MeshPart")
		part.Size = size
		part:SetAttribute("Tris", #m.f)
		return part
	end
	function A.CreateEditableImage(_, o)
		denied()
		whole(o.Size.X, 1024, "image width"); whole(o.Size.Y, 1024, "image height")
		E.live += 1
		local im = { kind = "image", size = o.Size }
		function im:WritePixelsBuffer(_, size, b)
			assert(size == self.size and buffer.len(b) == size.X * size.Y * 4, "pixel buffer size")
			self.full = true
		end
		function im:Destroy() assert(not self.gone); self.gone = true; E.live -= 1 end
		return im
	end
	function A.CreateSurfaceAppearanceAsync(_, maps)
		local im = maps.ColorMap.object
		assert(im.kind == "image" and im.full and not im.gone)
		E.images += 1
		E.pixels += im.size.X * im.size.Y
		return Instance.new("SurfaceAppearance")
	end

	local game = Instance.new("DataModel")
	E.workspace = game:GetService("Workspace")
	local terrain = Instance.new("Terrain")
	terrain.Parent = E.workspace
	local function key(r) local p = r.CFrame.Position - r.Size / 2; return p.X .. "," .. p.Z end
	active = E
	if not registered then
		registered = true
		local on = roblox.implementMethod
		on("Terrain", "Clear", function() active.chunks = {}; active.cleared += 1 end)
		on("Terrain", "WriteVoxels", function(_, r, res, mats, occ)
			local s, p = r.Size / 4, r.CFrame.Position - r.Size / 2
			assert(res == 4 and p.X % 4 == 0 and p.Y % 4 == 0 and p.Z % 4 == 0, "region is off the voxel grid")
			assert(s.X * s.Y * s.Z <= 4194304 and #mats == s.X and #occ == s.X)
			for i, plane in mats do
				assert(#plane == s.Y and #occ[i] == s.Y)
				for j, row in plane do assert(#row == s.Z and #occ[i][j] == s.Z) end
			end
			assert(not active.chunks[key(r)], "wrote the same square twice")
			active.writes += 1
			active.chunks[key(r)] = { lo = p, size = s, mats = mats, occ = occ }
		end)
		on("Terrain", "FillRegion", function(_, r, _, m)
			local c = active.chunks[key(r)]
			assert(m == Enum.Material.Air and c and (c.size * 4 - r.Size).Magnitude < 0.01, "must remove exactly what was written")
			active.chunks[key(r)] = nil
		end)
		on("Workspace", "BulkMoveTo", function(_, parts, frames) assert(#parts == #frames); active.moved += #parts end)
		-- the visible surface sits a little above the voxel sum, as a real engine might round it
		on("Workspace", "Raycast", function(_, from, dir)
			local h = active.top(from.X, from.Z)
			if not h or h > from.Y or h < from.Y + dir.Y then return nil end
			return { Position = Vector3.new(from.X, h, from.Z) }
		end)
	end

	-- top of the snow at (x, z) as the voxels have it, and its material
	function E.top(x, z)
		local c = E.chunks[(x // 128 * 128) .. "," .. (z // 128 * 128)]
		if not c then return nil end
		local i, k = (x - c.lo.X) // 4 + 1, (z - c.lo.Z) // 4 + 1
		local h, m = 0, nil
		for y = 1, c.size.Y do
			local v = c.occ[i][y][k]
			h += v
			if v > 0 then m = c.mats[i][y][k].Name end
		end
		if not m then return nil end
		local floor = 1
		while c.occ[i][floor][k] == 0 do floor += 1 end
		return c.lo.Y + (floor - 1 + h) * 4 + E.offset, m, h * 4
	end

	local env, services = table.clone(H.env), table.clone(H.services)
	services.AssetService = A
	services.UserInputService = { TouchEnabled = false, MouseEnabled = true }
	services.TweenService = services.TweenService or {}
	local store = {}
	services.ReplicatedStorage = { Shared = H.node("src/shared"), WaitForChild = function(_, n) return store[n] or H.node("src/shared") end, FindFirstChild = function(_, n) return store[n] end }
	env.game = { GetService = function(_, n) return services[n] or error("no service " .. n) end }
	env.workspace, env.Content = E.workspace, { fromObject = function(o) return { object = o } end }
	env.RaycastParams = { new = function() return {} end }
	env.warn = function(m) table.insert(E.warnings, m) end
	E.store, E.cache, E.run = store, {}, nil
	E.cache["src/client/RunTracker"] = { info = function() return E.run end }
	E.req = loader(H, env, E.cache)

	-- models the art build has not delivered yet get a small rock in their place, so every line of code still runs
	store.AssetPack = H.folder("src/data/assets")
	local head = serde.decode("json", store.AssetPack:FindFirstChild("head").Value)
	E.missing = {}
	for _, n in { "Kicker_1", "Kicker_2", "Kicker_3", "Rail", "StartGate", "FinishGate", "GateRed", "GateBlue", "PisteMarker", "TrailSign", "Net", "LiftTower", "Chair", "Gondola", "LiftStation", "Lodge", "Cabin", "SnowGun", "Snowcat", "Snowman" } do
		if not head.assets[n] then
			head.assets[n] = { head.assets.Rock_A[1] }
			table.insert(E.missing, n)
		end
	end
	store.AssetPack:FindFirstChild("head").Value = serde.encode("json", head)
	E.assets = E.req("src/client/Assets")
	local put = E.assets.put
	E.assets.put = function(name, cf, scale, parent, tint)
		if string.find(name, "^Gate") then
			local list = E.put[name] or {}
			E.put[name] = list
			table.insert(list, cf)
		end
		assert(cf.X == cf.X and cf.Y == cf.Y and cf.Z == cf.Z and scale > 0, name .. " placed at nan")
		return put(name, cf, scale, parent, tint)
	end
	local detail = E.req("src/client/Detail")
	local place = detail.put
	detail.put = function(self, name, cf, scale, tint)
		local list = E.put[name] or {}
		E.put[name] = list
		table.insert(list, cf)
		assert(cf.X == cf.X and cf.Y == cf.Y and cf.Z == cf.Z and scale > 0, name .. " placed at nan")
		return place(self, name, cf, scale, tint)
	end
	return E
end

return function(H)
	local req = loader(H)
	local Vector3 = H.env.Vector3
	local CACHE = process.env.SEND_CACHE or "/tmp/claude-0/s/577987072042/scratchpad/cache"
	local id = "zermatt"
	local Codec, Field = req("src/shared/Codec"), req("src/shared/Field")
	local pack = H.folder("src/data/packs/" .. id)
	local check = if fs.isFile(CACHE .. "/check_" .. id .. ".json") then serde.decode("json", fs.readFile(CACHE .. "/check_" .. id .. ".json")) else nil
	local meta = serde.decode("json", pack:FindFirstChild("meta").Value)
	local field = Field.fromPack(pack)
	local function near(a, b, tol, what) assert(math.abs(a - b) <= tol, string.format("%s: got %.4f, want %.4f", what, a, b)) end

	H.test("ground: heights, surface and corridor match the Blender build", function()
		if not check then return print("        (no check file, skipped)") end
		for _, c in check.cells do
			local k = c[1] * 641 + c[2]
			near(buffer.readf32(field.heights, k * 4), c[3], 1e-3, "height cell " .. k)
			assert(buffer.readu8(field.ground, k) == c[4] and buffer.readu8(field.corridor, k) == c[5], "surface cell " .. k)
		end
		for _, s in check.spline do near(field:height(s[1], s[2]), s[3], 0.01, "spline") end
	end)
	H.test("ground: normals agree with the height function", function()
		for i = 1, 200 do
			local x, z = (i * 137.13) % 4900 - 2450, (i * 311.7) % 4900 - 2450
			local e = 0.05
			local dx, dz = (field:height(x + e, z) - field:height(x - e, z)) / (2 * e), (field:height(x, z + e) - field:height(x, z - e)) / (2 * e)
			local n = field:normal(x, z)
			near(-n.X / n.Y, dx, 0.02, "slope x")
			near(-n.Z / n.Y, dz, 0.02, "slope z")
		end
	end)
	H.test("photos decode to the pixels Python decodes, full and half size", function()
		if not check then return end
		local w, h, a = Codec.image(Codec.inflate(Codec.chunks(pack, "photo0")))
		local _, _, b = Codec.image(Codec.inflate(Codec.chunks(pack, "photo2")))
		assert(w == 1024 and h == 1024)
		for _, p in check.photo do
			for c = 0, 2 do
				near(buffer.readu8(a, (p[1] * 1024 + p[2]) * 4 + c), p[3 + c], 2, "photo0")
				near(buffer.readu8(b, (p[1] * 1024 + p[2]) * 4 + c), p[6 + c], 2, "photo2")
			end
		end
		local hw, _, s = Codec.image(Codec.inflate(Codec.chunks(pack, "photo0")), true)
		assert(hw == 512)
		local err = 0
		for i = 1, 400 do
			local x, y = (i * 97) % 512, (i * 389) % 512
			local o, want = (y * 512 + x) * 4, 0
			for _, d in { 0, 1, 1024, 1025 } do want += buffer.readu8(a, ((y * 2) * 1024 + x * 2 + d) * 4 + 1) / 4 end
			err += math.abs(buffer.readu8(s, o + 1) - want) / 400
		end
		assert(err < 4, "half size differs by " .. err)
	end)
	H.test("scenery meshes: triangle count, surface area and limits", function()
		if not check then return end
		local b = Codec.inflate(Codec.chunks(pack, "mesh"))
		local tris, area, down = 0, 0, 0
		for _, m in meta.meshes do
			local d = Codec.mesh(b, m)
			assert(#d.positions <= 60000 and #d.faces <= 20000 and math.max(d.size.X, d.size.Y, d.size.Z) <= 2048)
			for _, f in d.faces do
				local p, q, r = d.positions[f[1]], d.positions[f[2]], d.positions[f[3]]
				local n = (q - p):Cross(r - p)
				area += n.Magnitude / 2
				if n.Y < -0.1 * n.Magnitude and n.Magnitude > 2 then down += 1 end
			end
			tris += #d.faces
		end
		assert(tris == check.tris and down == 0, down .. " triangles face down")
		near(area / check.area, 1, 1e-3, "area")
	end)
	H.test("trees land where Blender planted them", function()
		if not check then return end
		local trees, rocks = Field.things(Codec.inflate(Codec.chunks(pack, "place")), meta.trees, meta.rocks)
		assert(#trees == meta.trees and #rocks == meta.rocks)
		local s = Vector3.zero
		for _, t in trees do s += Vector3.new(t.x, t.y, t.z) end
		for i, v in { s.X, s.Y, s.Z } do near(v / #trees, check.tree[i] / #trees, 0.05, "tree mean") end
	end)

	---------------------------------------------------------------- the whole mountain, start to finish
	local E = engine(H, false)
	local World, Props, Features = E.req("src/client/World"), E.req("src/client/Props"), E.req("src/shared/Features")
	local w
	H.test("assets: every model is built within the limits, nothing editable is left behind", function()
		local last = 0
		E.assets.load(function(f) assert(f >= last and f <= 1); last = f end)
		assert(last == 1 and #E.warnings == 0, E.warnings[1])
		for _, n in { "Rock_A", "Rider_Torso", "Tree_SpruceA", "TreeFar_Birch" } do assert(E.assets.has(n), n) end
		assert(E.live == 0, E.live .. " editable objects still in memory")
		local h = E.assets.make("Rider_UpperArm", roblox.Color3.fromRGB(255, 0, 0), roblox.Color3.fromRGB(0, 0, 255))
		assert(#h.parts > 0 and h.model.Name == "Rider_UpperArm")
		if #E.missing > 0 then print("        still to come from the art build: " .. table.concat(E.missing, ", ")) end
	end)
	H.test("World.load builds the mountain end to end", function()
		local t, last, words = os.clock(), 0, {}
		w = World.load(id, pack, function(f, text) assert(f >= last - 1e-9 and f <= 1, "progress went back"); last = f; words[text] = true end)
		print(string.format("        %.2f s here, %d meshes, %d triangles, %d photos, %d terrain squares, %d parts", os.clock() - t, E.meshes, E.tris, E.images, E.writes, #E.workspace:GetDescendants()))
		assert(last == 1 and w.id == id and #w.meta.trails == 9 and #w.trees > 1000 and #w.rocks > 400 and #E.warnings == 0, E.warnings[1])
		assert(E.live == 0)
	end)
	H.test("kickers and rails stand exactly where the physics has them", function()
		local f = Features.new(w.meta, w.trees, w.rocks, w.field)
		local n = { 0, 0, 0 }
		for _, k in f.kickers do
			local s = math.clamp(k.size, 0, 2) + 1
			n[s] += 1
			local cf = E.put["Kicker_" .. s][n[s]]
			assert((cf.Position - k.cf.Position).Magnitude < 1e-3 and (cf.LookVector - k.cf.LookVector).Magnitude < 1e-4, "kicker " .. n[s])
			local dir = roblox.Vector3.new(k.dx, 0, k.dz)
			assert(cf.LookVector:Dot(dir) > 0.7, "the lip must point down the trail")
		end
		for i, r in f.rails do
			local cf = E.put.Rail[i]
			assert((cf.Position - r.cf.Position).Magnitude < 1e-3 and (cf.LookVector - r.cf.LookVector).Magnitude < 1e-4, "rail " .. i)
		end
		local total = 0
		for i = 1, 3 do assert(#(E.put["Kicker_" .. i] or {}) == n[i], "kickers without physics"); total += n[i] end
		assert(total + #f.rails == 31 and #(E.put.Rail or {}) == #f.rails, "jumps " .. total + #f.rails)
	end)
	H.test("snow terrain has the height and thickness the ride expects", function()
		local spawn = E.req("src/shared/Layout").build(w.meta).trails[1].spawn.pos
		local worst, sum, count, thin = 0, 0, 0, math.huge
		for i = -40, 40 do
			for k = -40, 40 do
				local x, z = (spawn.X + i * 5) // 4 * 4 + 2, (spawn.Z + k * 5) // 4 * 4 + 2
				local h, _, deep = E.top(x, z)
				if h and w.field:inside(x, z) then
					local n = w.field:normal(x, z)
					local d = math.abs(h - w.field:height(x, z)) * n.Y -- across the slope, the distance a rider would notice
					worst, sum, count, thin = math.max(worst, d), sum + d, count + 1, math.min(thin, deep)
				end
			end
		end
		print(string.format("        %d columns, average error %.2f studs, worst %.2f, thinnest %.0f studs", count, sum / count, worst, thin))
		assert(count > 1500 and sum / count < 0.5 and worst < 4 and thin >= 31)
		local c = E.workspace.Terrain:GetMaterialColor(roblox.Enum.Material.Snow)
		near(c.R * 255, meta.snow[1], 1.01, "snow takes the photo's colour")
	end)
	H.test("the plain copy under the snow never pokes through and closes the middle", function()
		local seen = 0
		for _, m in World.backdrop(w.field) do
			for _, f in m.faces do
				local a, b, c = m.positions[f[1]] + m.center, m.positions[f[2]] + m.center, m.positions[f[3]] + m.center
				local n = (b - a):Cross(c - a)
				assert(n.Y > 0, "faces down")
				for _, p in { a, (a + b) / 2, (b + c) / 2, (a + b + c) / 3 } do assert(p.Y < w.field:height(p.X, p.Z) - 1, "above the snow") end
				seen += 1
			end
		end
		print("        " .. seen .. " triangles")
	end)
	H.test("photo coordinates match the ones Blender painted with", function()
		for _, c in { { 1, 5000, 1000 }, { 2, 1000, 5000 }, { 3, -5000, 1000 }, { 4, 1000, -5000 } } do
			local s = c[1]
			local sx, sz = ({ 1, 0, -1, 0 })[s], ({ 0, 1, 0, -1 })[s]
			local W = c[2] * sx + c[3] * sz
			local U = if sx ~= 0 then c[3] * sx / W else -c[2] * sz / W
			local uv = World.uv(s, c[2], c[3])
			near(uv.X, U / 2.08 + 0.5, 1e-6, "u " .. s)
			near(uv.Y, math.clamp((W / 2560 - 0.93) / 1.94, 0, 1), 1e-6, "v " .. s)
		end
	end)
	H.test("lodge, trees and lifts keep clear of the trails and each other", function()
		assert(#E.put.Lodge == 1)
		for _, s in w.props.sites do
			assert(Props.clearance(w.meta, s.cf.X, s.cf.Z) >= s.radius + 15, s.kind .. " on a trail")
			for _, t in w.woods.trees do assert((t.x - s.cf.X) ^ 2 + (t.z - s.cf.Z) ^ 2 > s.radius ^ 2, "tree in the " .. s.kind) end
		end
		local towers, on = 0, 0
		for _, cf in E.put.LiftTower do
			towers += 1
			if Props.clearance(w.meta, cf.X, cf.Z) < 0 then on += 1 end
		end
		print(string.format("        %d sites, %d towers (%d could not avoid a trail), %d nets, %d snow guns, %d piste poles", #w.props.sites, towers, on, #(E.put.Net or {}), #(E.put.SnowGun or {}), #E.put.PisteMarker))
		assert(on <= towers * 0.1)
		assert(#E.put.StartGate == 9 and #E.put.FinishGate == 9 and #E.put.TrailSign == 9)
	end)
	H.test("close up a kicker is the full model on the physics transform, from afar the light copy", function()
		local f = Features.new(w.meta, {}, {}, w.field)
		local k = f.kickers[1]
		local name = "Kicker_" .. math.clamp(k.size, 0, 2) + 1
		local item
		for _, i in w.detail.items do
			if i.name == name and (i.cf.Position - k.cf.Position).Magnitude < 1e-3 then item = i end
		end
		local up = roblox.Vector3.new(0, 1, 0)
		w.detail:step(1, k.cf.Position + up * 2000)
		assert(item.near == nil and item.far[1].Transparency == 0)
		w.detail:step(1, k.cf.Position + up * 20)
		assert(item.near and item.far[1].Transparency == 1)
		for i, t in E.assets.templates(name) do
			local want = k.cf * roblox.CFrame.new(t.offset)
			assert((item.near[i].CFrame.Position - want.Position).Magnitude < 1e-3 and (item.near[i].CFrame.LookVector - want.LookVector).Magnitude < 1e-4)
		end
	end)
	H.test("riding down: snow, trees and chairs follow the camera within their limits", function()
		local pts = w.meta.trails[1].points
		local most, slow, holes, heavy = 0, 0, 0, 0
		for i = 2, #pts, 2 do
			local eye = pts[i] + roblox.Vector3.new(0, 12, 0)
			for _ = 1, 24 do
				local t = os.clock()
				w:step(1 / 60, eye)
				slow = math.max(slow, os.clock() - t)
			end
			if not E.top(pts[i].X, pts[i].Z) then holes += 1 end
			local n = 0
			for _ in w.woods.near do n += 1 end
			most = math.max(most, n)
			if i % 40 == 2 then -- everything that is not hidden, in every direction
				local tris = 0
				for _, d in E.workspace:GetDescendants() do
					if d:IsA("MeshPart") and d.Transparency < 1 and d.CFrame.Position.Y > -3000 then tris += d:GetAttribute("Tris") or 0 end
				end
				heavy = math.max(heavy, tris)
			end
		end
		local loaded = 0
		for _ in E.chunks do loaded += 1 end
		print(string.format("        %d squares loaded at the end, at most %d full trees, %d thousand triangles in the whole world, slowest step %.1f ms", loaded, most, heavy // 1000, slow * 1000))
		assert(heavy < 1.6e6, "too heavy")
		assert(holes == 0, holes .. " points of the trail had no snow under them")
		assert(most > 0 and most <= w.woods.limit and E.moved > 0 and loaded < 230)
	end)
	H.test("slalom flags appear for the run and go away after it", function()
		local n = #(E.put.GateRed or {})
		E.run = { active = true, mode = "slalom", trail = 2 }
		w:step(0.3, roblox.Vector3.zero)
		local g = E.req("src/shared/Layout").build(w.meta).trails[2].gates
		assert(#E.put.GateRed + #E.put.GateBlue - n == 2 * #g and w.props.gates)
		E.run = nil
		w:step(0.3, roblox.Vector3.zero)
		assert(w.props.gates == nil)
	end)
	H.test("quality and leaving: distances change, nothing stays behind", function()
		World.setQuality(1)
		assert(w.ground.radius == 288 and w.woods.limit == 48)
		w:step(1, w.meta.trails[1].points[5])
		local n = 0
		for _ in w.woods.near do n += 1 end
		assert(n <= 48)
		w:destroy()
		assert(E.cleared == 1 and next(E.chunks) == nil and #E.workspace:GetChildren() == 1)
	end)
	H.test("changing your mind while loading: only the last mountain is built", function()
		local got = {}
		for _, m in { "chamonix", "verbier", "niseko" } do
			task.spawn(function() table.insert(got, World.load(m, H.folder("src/data/packs/" .. m)).id) end)
			task.wait(0.05)
		end
		local t = os.clock()
		while #got == 0 and os.clock() - t < 30 do task.wait() end
		task.wait(0.1)
		assert(#got == 1 and got[1] == "niseko", table.concat(got, " "))
		local n = 0
		for _, c in E.workspace:GetChildren() do if c.Name == "Mountain" then n += 1 end end
		assert(n == 1 and E.live == 0, "leftovers of a cancelled mountain")
	end)
	H.test("every mountain loads, with its jumps where the physics has them", function()
		World.setQuality(3)
		for _, m in { "deervalley", "niseko", "courchevel", "valthorens", "kitzbuehel", "whistler", "verbier", "jackson", "chamonix" } do
			E.put, E.meshes, E.tris = {}, 0, 0
			local t = os.clock()
			local v = World.load(m, H.folder("src/data/packs/" .. m))
			t = os.clock() - t
			local f, k = Features.new(v.meta, v.trees, v.rocks, v.field), { 0, 0, 0 }
			for _, q in f.kickers do
				local s = math.clamp(q.size, 0, 2) + 1
				k[s] += 1
				assert((E.put["Kicker_" .. s][k[s]].Position - q.cf.Position).Magnitude < 1e-3, m)
			end
			for i, r in f.rails do assert((E.put.Rail[i].Position - r.cf.Position).Magnitude < 1e-3, m) end
			for _, s in v.meta.trails do for i = 3, #s.points - 3 do assert(v.field:inside(s.points[i].X, s.points[i].Z), m .. " trail leaves the open ground") end end
			local parts = 0
			for _, d in E.workspace:GetDescendants() do if d:IsA("BasePart") then parts += 1 end end
			print(string.format("        %-11s %.2f s  %3d meshes %6d triangles  %5d parts  %d sites  %d nets", m, t, E.meshes, E.tris, parts, #v.props.sites, #(E.put.Net or {})))
			v:destroy()
		end
	end)
	H.test("without the mesh and image API the game still loads, and says why once", function()
		local F = engine(H, true)
		F.assets.load()
		assert(F.assets.meshesOff() and F.assets.imagesOff())
		local h = F.assets.make("Rock_A")
		assert(#h.parts > 0)
		local plain = F.req("src/client/World").load("valthorens", H.folder("src/data/packs/valthorens"))
		for _ = 1, 30 do plain:step(1 / 60, plain.meta.trails[1].points[2]) end
		assert(#F.warnings == 2 and string.find(F.warnings[1], "Allow Mesh / Image APIs", 1, true), "warnings " .. #F.warnings)
		assert(plain.ground.everywhere)
		plain:destroy()
	end)
end
