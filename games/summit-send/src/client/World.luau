--!strict
--!native
-- One mountain, ready to ride: scenery meshes in their satellite photos, snow terrain around the camera, trees, lifts
-- and everything on the trails. Built at the world origin on each player's own machine.
local ReplicatedStorage = game:GetService("ReplicatedStorage")
local HttpService = game:GetService("HttpService")

local Shared = ReplicatedStorage:WaitForChild("Shared")
local Codec = require(Shared:WaitForChild("Codec"))
local Field = require(Shared:WaitForChild("Field"))
local Layout = require(Shared:WaitForChild("Layout"))
local Types = require(Shared:WaitForChild("Types"))
local Assets = require(script.Parent.Assets)
local Peaks = require(script.Parent.Peaks)
local Detail = require(script.Parent.Detail)
local Ground = require(script.Parent.Ground)
local Lifts = require(script.Parent.Lifts)
local Props = require(script.Parent.Props)
local Trees = require(script.Parent.Trees)

local HALF, CELL, N = 2560, 8, 641
local CANCELLED = "another mountain was chosen"
-- ground: radius of snow terrain. trees: how close a tree gets its full model. props: the same for everything else. count: trees in all.
local LEVELS = {
	{ ground = 288, budget = 0.003, trees = 90, near = 48, props = 70, count = 1800 },
	{ ground = 448, budget = 0.004, trees = 140, near = 140, props = 120, count = 4000 },
	{ ground = 640, budget = 0.005, trees = 180, near = 260, props = 170, count = math.huge },
}
local level = if Assets.touch then 1 else 3

local World = {}
World.__index = World
export type World = typeof(setmetatable({} :: {
	id: string, field: Field.Field, meta: Types.MountainMeta, trees: { Field.Thing }, rocks: { Field.Thing },
	folder: Folder?, ground: Ground.Ground?, woods: Trees.Trees?, lifts: Lifts.Lifts?, props: Props.Props?, detail: Detail.Detail?, pinned: boolean, clock: number,
}, World))

local current: World? = nil
local latest, busy = 0, false

local function tune(w: World)
	local q = LEVELS[level]
	if w.ground then
		w.ground.radius, w.ground.budget = if Assets.touch then math.min(q.ground, 320) else q.ground, q.budget
		if w.ground.everywhere and not Assets.touch then w.ground.radius *= 1.6 end -- no detailed scenery behind it
	end
	if w.woods then w.woods.radius, w.woods.limit = q.trees, q.near end
	if w.detail then w.detail.radius = q.props end
end
-- 1 low, 2 medium, 3 high. Distances change at once, photo size and the number of trees with the next mountain.
function World.setQuality(l: number)
	level = math.clamp(math.round(l), 1, 3)
	if current then tune(current) end
end

-- Where a point of the scenery is in its photo. 0 is the ground seen from above, 1..4 the peaks to the east, south, west, north.
function World.uv(tex: number, x: number, z: number): Vector2
	if tex == 0 then return Vector2.new((x + HALF) / (2 * HALF), (z + HALF) / (2 * HALF)) end
	local ax, az = math.abs(x), math.abs(z)
	local main = math.max(if tex % 2 == 1 then ax else az, 1)
	local u = (if tex == 1 then z elseif tex == 2 then -x elseif tex == 3 then -z else x) / main
	local out = math.max(ax, az) / HALF
	if math.abs(u) > 1 then out -= 0.95 * math.log(math.abs(u)) end -- just past the corner, seen from this side
	return Vector2.new(math.clamp(u, -1.04, 1.04) / 2.08 + 0.5, math.clamp((out - 0.93) / 1.94, 0, 1))
end

local function scenery(mesh: Codec.MeshData, skin: SurfaceAppearance?, plain: Color3, parent: Instance)
	local part = Assets.meshPart(mesh, true)
	if not part then return end
	Assets.dress(part)
	part.Name, part.Material, part.CastShadow = "Scenery", Enum.Material.SmoothPlastic, false
	part.Color = if skin then Color3.new(1, 1, 1) else plain
	if skin then skin:Clone().Parent = part end
	part.CFrame = CFrame.new(mesh.center)
	part.Parent = parent
end

-- The scenery has a hole in the middle of wide open slopes, where only snow terrain goes. Terrain ends some distance
-- from the camera, so a plain copy of the ground lies a little below it and is all one sees from far away.
local STEP = 3
local BM = (N - 1) // STEP -- squares per side
function World.backdrop(field: Field.Field): { Codec.MeshData }
	local far = buffer.create(BM * BM * 2) -- studs to the scenery, on the coarse grid
	for j = 0, BM - 1 do
		for i = 0, BM - 1 do
			local open = i > 0 and j > 0 and i < BM - 1 and j < BM - 1
			for q = 0, 8 do
				if open and buffer.readu8(field.corridor, (j * STEP + q // 3) * N + i * STEP + q % 3) == 0 then open = false end
			end
			buffer.writeu16(far, (j * BM + i) * 2, if open then 30000 else 0)
		end
	end
	for dir = 1, -1, -2 do
		for j = (if dir == 1 then 1 else BM - 2), (if dir == 1 then BM - 2 else 1), dir do
			for i = (if dir == 1 then 1 else BM - 2), (if dir == 1 then BM - 2 else 1), dir do
				local o = j * BM + i
				local function at(k: number, cost: number): number return buffer.readu16(far, (o + k * dir) * 2) + cost end
				buffer.writeu16(far, o * 2, math.min(buffer.readu16(far, o * 2), at(-1, 24), at(-BM, 24), at(-BM - 1, 34), at(-BM + 1, 34)))
			end
		end
	end
	local function low(i: number, j: number): number -- below the real snow everywhere around this corner
		local h = math.huge
		for q = math.max(j * STEP - 2, 0), math.min(j * STEP + 2, N - 1) do
			for p = math.max(i * STEP - 2, 0), math.min(i * STEP + 2, N - 1) do h = math.min(h, buffer.readf32(field.heights, (q * N + p) * 4)) end
		end
		return h - 3
	end
	local out: { Codec.MeshData } = {}
	local function tile(i0: number, j0: number, i1: number, j1: number)
		local ids: { [number]: number } = {}
		local pos, normals, uvs, faces = {}, {}, {}, {}
		local lo, hi = Vector3.one * math.huge, Vector3.one * -math.huge
		local function corner(i: number, j: number): number
			local k = j * (BM + 1) + i
			local v = ids[k]
			if v then return v end
			local x, z = i * STEP * CELL - HALF, j * STEP * CELL - HALF
			local p = Vector3.new(x, low(i, j), z)
			lo, hi = lo:Min(p), hi:Max(p)
			table.insert(pos, p)
			table.insert(normals, field:normal(x, z))
			table.insert(uvs, World.uv(0, x, z))
			ids[k] = #pos
			return #pos
		end
		for j = j0, j1 - 1 do
			for i = i0, i1 - 1 do
				if buffer.readu16(far, (j * BM + i) * 2) > 205 then
					local a, b, c, d = corner(i, j), corner(i + 1, j), corner(i, j + 1), corner(i + 1, j + 1)
					table.insert(faces, { a, c, b })
					table.insert(faces, { b, c, d })
				end
			end
		end
		if #faces == 0 then return end
		local size = hi - lo
		if size.Y > 1990 then -- a part may be 2048 studs tall at most
			local mi, mj = (i0 + i1) // 2, (j0 + j1) // 2
			tile(i0, j0, mi, mj)
			tile(mi, j0, i1, mj)
			tile(i0, mj, mi, j1)
			tile(mi, mj, i1, j1)
			return
		end
		local center = (lo + hi) / 2
		for k, p in pos do pos[k] = p - center end
		table.insert(out, { center = center, size = size, positions = pos, normals = normals, uvs = uvs, colors = nil, faces = faces } :: any)
	end
	for j = 0, BM - 1, 54 do
		for i = 0, BM - 1, 54 do tile(i, j, math.min(i + 54, BM), math.min(j + 54, BM)) end
	end
	return out
end

local function rgb(c: { number }?, or_: Color3): Color3 return if c then Color3.fromRGB(c[1], c[2], c[3]) else or_ end
local function comma(n: number): string return (string.gsub(tostring(n), "^(%d+)(%d%d%d)$", "%1,%2")) end

local function build(self: World, pack: Instance, tell: (number, string) -> (), pause: () -> ())
	local q = LEVELS[level]
	local half = Assets.touch or level == 1
	tell(0.02, "Reading the survey")
	local json = HttpService:JSONDecode((pack:WaitForChild("meta") :: StringValue).Value)
	while #pack:GetChildren() < json.files do
		task.wait()
		pause()
	end
	self.field, self.meta = Field.fromPack(pack), Field.meta(json)
	pause()
	local field, meta = self.field, self.meta
	local layout = Layout.build(meta)
	local folder = Instance.new("Folder")
	folder.Name = "Mountain"
	folder.Parent = workspace
	self.folder = folder
	local snow, rock = rgb(json.snow, Color3.fromRGB(232, 236, 242)), rgb(json.rock, Color3.fromRGB(112, 110, 110))

	-- far away first: photos, then the meshes that wear them
	local skins: { SurfaceAppearance? } = {}
	local photos: { Peaks.Photo } = {} -- kept only for the hand-built mountains
	for i = 0, 4 do
		tell(0.05 + i * 0.05, "Laying out satellite photos")
		if Assets.imagesOff() and not Assets.meshesOff() then break end
		local w, h, pixels = Codec.image(Codec.inflate(Codec.chunks(pack, "photo" .. i)), half, pause)
		if Assets.meshesOff() then
			photos[i + 1] = { w = w, h = h, pixels = pixels }
		else
			skins[i + 1] = Assets.surface(w, h, pixels, false)
		end
		pause()
	end
	tell(0.3, "Raising the peaks")
	local list: { any } = table.clone(json.meshes)
	local blob = Codec.inflate(Codec.chunks(pack, "mesh"))
	pause()
	if Assets.meshesOff() then
		Peaks.build(field, list, blob, photos, World.uv, snow, rock, folder, pause)
		tell(0.65, "Raising the peaks")
	else
		for _, m in World.backdrop(field) do table.insert(list, m) end
		pause()
		local done = 0
		Assets.each(list, 4, function(m: any)
			local mesh: Codec.MeshData = if m.positions then m else Codec.mesh(blob, m)
			local tex: number = m.tex or 0
			if not mesh.uvs then
				local uvs = table.create(#mesh.positions)
				for k, p in mesh.positions do uvs[k] = World.uv(tex, p.X + mesh.center.X, p.Z + mesh.center.Z) end
				mesh.uvs = uvs
			end
			pause()
			scenery(mesh, skins[tex + 1], snow, folder)
			done += 1
			tell(0.3 + 0.35 * done / #list, "Raising the peaks")
			pause()
		end)
	end

	-- trees and boulders, minus the ones in the way of the lifts and buildings
	tell(0.66, "Planting the forest")
	local trees, rocks = Field.things(Codec.inflate(Codec.chunks(pack, "place")), json.trees, json.rocks)
	local sites = Props.sites(meta, layout, field)
	pause()
	local function free(t: Field.Thing, lane: number): boolean
		for _, s in sites do
			if math.abs(t.x - s.cf.X) < s.radius + 12 and math.abs(t.z - s.cf.Z) < s.radius + 12 then return false end
		end
		for _, l in meta.lifts do
			local ax, az, bx, bz = l.a[1], l.a[2], l.b[1], l.b[2]
			local dx, dz = bx - ax, bz - az
			local k = math.clamp(((t.x - ax) * dx + (t.z - az) * dz) / (dx * dx + dz * dz), 0, 1)
			if (ax + dx * k - t.x) ^ 2 + (az + dz * k - t.z) ^ 2 < lane * lane then return false end
		end
		return true
	end
	local share = q.count / math.max(#trees, 1)
	for _, t in trees do
		-- picked by position, so fewer trees thins the forest evenly
		if (t.x * 7.13 + t.z * 3.77) % 1 < share and free(t, 13) then
			if field:inside(t.x, t.z) then
				local h = field:height(t.x, t.z)
				if math.abs(h - t.y) < 3 then t.y = math.min(t.y, h) end
			end
			t.y -= 0.3 * t.scale
			table.insert(self.trees, t)
		end
	end
	self.woods = Trees.new(table.clone(self.trees), folder, pause, field)
	tell(0.74, string.format("Planted %s trees", comma(#self.trees)))
	local detail = Detail.new(folder)
	self.detail = detail
	for i, r in rocks do
		if free(r, 9) then
			table.insert(self.rocks, r)
			detail:put(if r.species == 1 then "Rock_A" elseif r.species == 2 then "Rock_B" else "Rock_C", CFrame.new(r.x, r.y - 0.25 * r.scale, r.z) * CFrame.Angles(0, r.yaw, 0), r.scale)
		end
		if i % 60 == 0 then pause() end
	end

	tell(0.78, "Starting the lifts")
	local lifts = Lifts.new(meta.lifts, field, folder, detail, half, function(x, z) return Props.clearance(meta, x, z) < 4 end)
	self.lifts = lifts
	pause()
	tell(0.82, "Building jumps and setting gates")
	self.props = Props.build(meta, field, sites, layout, folder, detail, half, pause)
	-- riders can run into lift towers and buildings: the ride code knows trees (thin) and rocks (wide)
	local function solid(into: { Field.Thing }, p: Vector3, scale: number)
		table.insert(into, { x = p.X, y = p.Y, z = p.Z, scale = scale, yaw = 0, rand = 0, species = 1 })
	end
	for _, p in lifts.feet do
		if Props.clearance(meta, p.X, p.Z) > 0 then solid(self.trees, p, 2.6) end
	end
	for _, s in sites do
		if s.kind == "Lodge" then
			for _, x in { -11, 11 } do solid(self.rocks, (s.cf * CFrame.new(x, 0, 0)).Position, 5) end
		else
			solid(self.rocks, s.cf.Position, 3.4)
		end
	end

	tell(0.88, "Letting it snow")
	local ground = Ground.new(field, snow, rock, Assets.meshesOff())
	self.ground = ground
	tune(self)
	ground:calibrate(layout.trails[1].spawn.pos)
	ground:fill(layout.trails[1].spawn.pos, 300, pause)
	tell(1, "Ready")
end

local function shell(id: string): World
	return setmetatable({ id = id, field = nil :: any, meta = nil :: any, trees = {}, rocks = {}, folder = nil, ground = nil, woods = nil, lifts = nil, props = nil, detail = nil, pinned = false, clock = 0 }, World) :: any
end

-- Yields until the mountain stands. If another load starts meanwhile, this one cleans up and never returns.
function World.load(id: string, pack: Instance, onProgress: ((number, string) -> ())?): World
	latest += 1
	local mine = latest
	while busy do task.wait() end
	if mine ~= latest then coroutine.yield() end
	local self = shell(id)
	busy = true
	local ok, err = pcall(build :: any, self, pack, function(f: number, text: string)
		if onProgress and mine == latest then onProgress(f, text) end
	end, function()
		if mine ~= latest then error(CANCELLED, 0) end
		Assets.breathe()
	end)
	busy = false
	if not ok then
		self:destroy()
		if err ~= CANCELLED then error(err, 0) end
		coroutine.yield()
	end
	current = self
	return self
end

-- Slalom flags for one trail, nil for none. Without a call they follow the run the player is on.
function World.showGates(self: World, trail: number?)
	self.pinned = true
	if self.props then Props.showGates(self.props, self.field, trail) end
end

function World.step(self: World, dt: number, eye: Vector3)
	if self.ground then self.ground:step(dt, eye) end
	if self.woods then self.woods:step(dt, eye) end
	if self.lifts then self.lifts:step(dt, eye) end
	if self.detail then self.detail:step(dt, eye) end
	self.clock -= dt
	if self.clock <= 0 and self.props and not self.pinned then
		self.clock = 0.2
		local ok, info = pcall(function(): Types.RunInfo?
			return (require((script.Parent :: any).RunTracker) :: any).info()
		end)
		local racing = ok and info and info.active and info.mode == "slalom"
		Props.showGates(self.props, self.field, if racing and info then info.trail else nil)
	end
end

function World.destroy(self: World)
	if self.ground then self.ground:destroy() end
	if self.woods then self.woods:destroy() end
	if self.lifts then self.lifts:destroy() end
	if self.detail then self.detail:destroy() end
	if self.folder then self.folder:Destroy() end
	self.folder, self.ground, self.woods, self.lifts, self.props, self.detail = nil, nil, nil, nil, nil, nil
	if current == self then current = nil end
end

return World
