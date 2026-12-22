--!strict
--!native
--!optimize 2
-- The rideable snow as smooth voxel terrain, written in 128-stud squares around the camera, nearest first.
-- Only a shell is filled, so a whole mountain stays light. The picture only: riding uses Field directly.
local Shared = game:GetService("ReplicatedStorage"):WaitForChild("Shared")
local Field = require(Shared:WaitForChild("Field"))

local SIDE, COLS, HALF, N = 128, 32, 2560, 641
local COUNT = 2 * HALF // SIDE
local SHELL = 32

type Chunk = { cx: number, cz: number, x: number, z: number, lo: number, hi: number, loaded: boolean }
local Ground = {}
Ground.__index = Ground
export type Ground = typeof(setmetatable({} :: { field: Field.Field, chunks: { Chunk }, queue: { Chunk }, everywhere: boolean, clock: number, radius: number, budget: number, lift: number }, Ground))

-- everywhere = true also fills the square outside the play corridor (used when scenery meshes are not available)
function Ground.new(field: Field.Field, snow: Color3, rock: Color3, everywhere: boolean): Ground
	pcall(function()
		local terrain = workspace.Terrain
		terrain:SetMaterialColor(Enum.Material.Snow, snow)
		terrain:SetMaterialColor(Enum.Material.Rock, rock)
		terrain:SetMaterialColor(Enum.Material.Glacier, snow:Lerp(Color3.fromRGB(150, 200, 232), 0.7))
	end)
	local chunks = {}
	for cz = 0, COUNT - 1 do
		for cx = 0, COUNT - 1 do
			local used = everywhere
			for j = cz * 16, cz * 16 + 16, 2 do
				if used then break end
				for i = cx * 16, cx * 16 + 16, 2 do
					if buffer.readu8(field.corridor, j * N + i) == 1 then
						used = true
						break
					end
				end
			end
			if used then table.insert(chunks, { cx = cx, cz = cz, x = -HALF + (cx + 0.5) * SIDE, z = -HALF + (cz + 0.5) * SIDE, lo = 0, hi = 0, loaded = false }) end
		end
	end
	return setmetatable({ field = field, chunks = chunks, queue = {}, everywhere = everywhere, clock = 0, radius = 450, budget = 0.005, lift = 0 }, Ground)
end

-- How much of the ground around (x, z) is rock and ice, 0..1, blended between the 8-stud cells.
local function weights(ground: buffer, x: number, z: number): (number, number)
	local gx, gz = math.clamp((x + HALF) / 8, 0, N - 1.001), math.clamp((z + HALF) / 8, 0, N - 1.001)
	local i, j = gx // 1, gz // 1
	local fx, fz = gx - i, gz - j
	local o = j * N + i
	local a, b, c, d = buffer.readu8(ground, o), buffer.readu8(ground, o + 1), buffer.readu8(ground, o + N), buffer.readu8(ground, o + N + 1)
	if a < 2 and b < 2 and c < 2 and d < 2 then return 0, 0 end
	local wa, wb, wc, wd = (1 - fx) * (1 - fz), fx * (1 - fz), (1 - fx) * fz, fx * fz
	return (if a == 2 then wa else 0) + (if b == 2 then wb else 0) + (if c == 2 then wc else 0) + (if d == 2 then wd else 0),
		(if a == 3 then wa else 0) + (if b == 3 then wb else 0) + (if c == 3 then wc else 0) + (if d == 3 then wd else 0)
end

-- Ragged, natural edges: two sizes of noise move the border, and gentle ledges keep their snow. steep = rise per stud.
function Ground.material(field: Field.Field, x: number, y: number, z: number, steep: number): number -- 0 snow, 2 rock, 3 ice
	local rock, ice = weights(field.ground, x, z)
	if rock < 0.12 and ice < 0.12 then return 0 end
	local n = 0.42 * math.noise(x / 25, y / 25, z / 25) + 0.34 * math.noise(x / 9 + 31.7, y / 9, z / 9)
	if rock + n + math.clamp((steep - 1) * 0.35, -0.3, 0.3) > 0.5 and steep > 0.6 + 0.25 * n then return 2 end
	if ice + n * 0.8 > 0.5 then return 3 end
	return 0
end

local samples = table.create(64 * 64, 0)
function Ground.write(self: Ground, c: Chunk)
	local field, everywhere, lift = self.field, self.everywhere, self.lift
	local x0, z0 = -HALF + c.cx * SIDE, -HALF + c.cz * SIDE
	for i = 0, 63 do
		for k = 0, 63 do samples[i * 64 + k + 1] = field:height(x0 + i * 2 + 1, z0 + k * 2 + 1) + lift end
	end
	local lo, hi = math.huge, -math.huge
	local floors, kinds = table.create(COLS * COLS, 0), table.create(COLS * COLS, -1)
	for i = 0, COLS - 1 do
		for k = 0, COLS - 1 do
			local x, z = x0 + i * 4 + 2, z0 + k * 4 + 2
			if everywhere or field:inside(x, z) or field:inside(x - 8, z) or field:inside(x + 8, z) or field:inside(x, z - 8) or field:inside(x, z + 8) then
				local s = i * 128 + k * 2 + 1
				local a, b, d, e = samples[s], samples[s + 1], samples[s + 64], samples[s + 65]
				local mn, mx = math.min(a, b, d, e), math.max(a, b, d, e)
				local o = i * COLS + k + 1
				floors[o] = (mn - SHELL - 4 * (mx - mn)) // 4 -- thicker on cliffs, so no gap opens between columns
				kinds[o] = Ground.material(field, x, (mn + mx) / 2, z, math.sqrt((a + b - d - e) ^ 2 + (a + d - b - e) ^ 2) / 4)
				lo, hi = math.min(lo, floors[o]), math.max(hi, mx // 4 + 1)
			end
		end
	end
	c.loaded = true
	if hi < lo then return end
	c.lo, c.hi = lo * 4, hi * 4
	local ny = hi - lo
	local AIR = Enum.Material.Air
	local NAMES = { [0] = Enum.Material.Snow, [2] = Enum.Material.Rock, [3] = Enum.Material.Glacier } :: { [number]: Enum.Material }
	local mats, occs = table.create(COLS), table.create(COLS)
	for i = 0, COLS - 1 do
		local mx, ox = table.create(ny), table.create(ny)
		for y = 1, ny do
			mx[y], ox[y] = table.create(COLS, AIR), table.create(COLS, 0)
		end
		for k = 0, COLS - 1 do
			local o = i * COLS + k + 1
			if kinds[o] >= 0 then
				local s = i * 128 + k * 2 + 1
				local a, b, d, e = samples[s] / 4, samples[s + 1] / 4, samples[s + 64] / 4, samples[s + 65] / 4
				local y, top = math.min(a, b, d, e) // 1, math.max(a, b, d, e)
				local m = NAMES[kinds[o]]
				for q = floors[o], y - 1 do
					mx[q - lo + 1][k + 1], ox[q - lo + 1][k + 1] = m, 1
				end
				while y < top do
					local v = (math.clamp(a - y, 0, 1) + math.clamp(b - y, 0, 1) + math.clamp(d - y, 0, 1) + math.clamp(e - y, 0, 1)) / 4
					if v > 0.004 then mx[y - lo + 1][k + 1], ox[y - lo + 1][k + 1] = m, v end
					y += 1
				end
			end
		end
		mats[i + 1], occs[i + 1] = mx, ox
	end
	workspace.Terrain:WriteVoxels(Region3.new(Vector3.new(x0, c.lo, z0), Vector3.new(x0 + SIDE, c.hi, z0 + SIDE)), 4, mats, occs)
end

local function erase(c: Chunk)
	c.loaded = false
	if c.hi > c.lo then
		local x0, z0 = c.x - SIDE / 2, c.z - SIDE / 2
		workspace.Terrain:FillRegion(Region3.new(Vector3.new(x0, c.lo, z0), Vector3.new(x0 + SIDE, c.hi, z0 + SIDE)), 4, Enum.Material.Air)
	end
	c.lo, c.hi = 0, 0
end

local function away(c: Chunk, p: Vector3): number return math.max(math.abs(c.x - p.X), math.abs(c.z - p.Z)) end

function Ground.plan(self: Ground, eye: Vector3)
	local q = {}
	for _, c in self.chunks do
		local d = away(c, eye)
		if c.loaded then
			if d > self.radius * 1.35 + SIDE then erase(c) end
		elseif d < self.radius + SIDE / 2 then
			table.insert(q, c)
		end
	end
	table.sort(q, function(a, b) return away(a, eye) > away(b, eye) end) -- nearest last, popped first
	self.queue = q
end

function Ground.step(self: Ground, dt: number, eye: Vector3)
	self.clock -= dt
	if self.clock <= 0 then
		self.clock = 0.25
		self:plan(eye)
	end
	local t0, n = os.clock(), #self.queue
	-- right after a jump to another trail the ground under the camera comes first, even if a frame takes longer
	local budget = if n > 0 and away(self.queue[n], eye) < 170 then self.budget * 5 else self.budget
	while #self.queue > 0 and os.clock() - t0 < budget do self:write(table.remove(self.queue) :: Chunk) end
end

-- The engine smooths voxels its own way, so the visible snow can sit a little above or below the numbers written.
-- Write one square, measure it with rays, and shift all snow by the difference so skis touch it exactly.
function Ground.calibrate(self: Ground, eye: Vector3)
	local best: Chunk? = nil
	for _, c in self.chunks do
		if not best or away(c, eye) < away(best, eye) then best = c end
	end
	if not best then return end
	self:write(best)
	task.wait()
	local params = RaycastParams.new()
	params.FilterType = Enum.RaycastFilterType.Include
	params.FilterDescendantsInstances = { workspace.Terrain }
	local off = {}
	for i = 1, 10 do
		for k = 1, 10 do
			local x, z = best.x - SIDE / 2 + i * 11.5, best.z - SIDE / 2 + k * 11.5
			if self.field:inside(x, z) and self.field:normal(x, z).Y > 0.88 then
				local h = self.field:height(x, z)
				local hit = workspace:Raycast(Vector3.new(x, h + 30, z), Vector3.new(0, -60, 0), params)
				if hit then table.insert(off, hit.Position.Y - h) end
			end
		end
	end
	if #off < 10 then return end
	table.sort(off)
	local lift = math.clamp(-off[#off // 2 + 1], -2.5, 2.5)
	if math.abs(lift) > 0.04 then
		erase(best)
		self.lift = lift
	end
end

-- Everything within `radius` of a point, for the loading screen.
function Ground.fill(self: Ground, eye: Vector3, radius: number, pause: () -> ())
	for _, c in self.chunks do
		if not c.loaded and away(c, eye) < radius then
			self:write(c)
			pause()
		end
	end
end

function Ground.destroy(self: Ground)
	self.queue, self.chunks = {}, {}
	workspace.Terrain:Clear()
end

return Ground
