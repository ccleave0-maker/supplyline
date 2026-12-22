--!strict
--!native
-- Every tree is a photograph of itself until you get close, then a full needle-branch model takes its place.
local Shared = game:GetService("ReplicatedStorage"):WaitForChild("Shared")
local Field = require(Shared:WaitForChild("Field"))
local Assets = require(script.Parent.Assets)

local CELL, HALF = 64, 2560
type Slot = { near: BasePart?, kind: string, far: BasePart?, cf: CFrame, scale: number }

local Trees = {}
Trees.__index = Trees
export type Trees = typeof(setmetatable({} :: {
	trees: { Field.Thing }, slots: { Slot }, cells: { [number]: { number } }, near: { [number]: boolean },
	pool: { [string]: { BasePart } }, folder: Folder, radius: number, limit: number, clock: number,
}, Trees))

local function key(x: number, z: number): number return (x + HALF) // CELL * 1024 + (z + HALF) // CELL end

function Trees.new(trees: { Field.Thing }, parent: Instance, pause: () -> ()): Trees
	local folder = Instance.new("Folder")
	folder.Name = "Trees"
	local names = Assets.species()
	local self = setmetatable({ trees = trees, slots = {}, cells = {}, near = {}, pool = {}, folder = folder, radius = 180, limit = 240, clock = 0 }, Trees)
	for i, t in trees do
		local kind = names[t.species] or names[1]
		local cf = CFrame.new(t.x, t.y, t.z) * CFrame.Angles(0, t.yaw, 0)
		local far = Assets.put("TreeFar_" .. kind, cf, t.scale, folder)[1]
		if far then far.CastShadow = false end
		self.slots[i] = { near = nil, kind = kind, far = far, cf = cf, scale = t.scale }
		local k = key(t.x, t.z)
		local c = self.cells[k]
		if c then table.insert(c, i) else self.cells[k] = { i } end
		if i % 50 == 0 then pause() end
	end
	folder.Parent = parent
	return self
end

local function take(self: Trees, i: number)
	local s = self.slots[i]
	local list = Assets.templates("Tree_" .. s.kind)
	local t = list and list[1]
	if not t then return end
	local pool = self.pool[s.kind]
	local p: BasePart
	if pool and #pool > 0 then
		p = table.remove(pool) :: BasePart
	else
		p = t.part:Clone()
		p.Parent = self.folder
	end
	p.Size = t.size * s.scale
	p.CFrame = s.cf * CFrame.new(t.offset * s.scale)
	s.near = p
	if s.far then s.far.Transparency = 1 end
	self.near[i] = true
end

local AWAY = CFrame.new(0, -4000, 0)
local function give(self: Trees, i: number)
	local s = self.slots[i]
	local p = s.near
	if p then
		p.CFrame = AWAY
		local pool = self.pool[s.kind]
		if pool then table.insert(pool, p) else self.pool[s.kind] = { p } end
	end
	s.near = nil
	if s.far then s.far.Transparency = 0 end
	self.near[i] = nil
end

function Trees.step(self: Trees, dt: number, eye: Vector3)
	self.clock -= dt
	if self.clock > 0 then return end
	self.clock = 0.12
	local r = self.radius
	local found: { { d: number, i: number } } = {}
	for gx = (eye.X - r + HALF) // CELL, (eye.X + r + HALF) // CELL do
		for gz = (eye.Z - r + HALF) // CELL, (eye.Z + r + HALF) // CELL do
			local cell = self.cells[gx * 1024 + gz]
			if not cell then continue end
			for _, i in cell do
				local t = self.trees[i]
				local d = math.sqrt((t.x - eye.X) ^ 2 + (t.y - eye.Y) ^ 2 + (t.z - eye.Z) ^ 2)
				if d < r then table.insert(found, { d = d, i = i }) end
			end
		end
	end
	local crowded = #found > self.limit
	if crowded then table.sort(found, function(a, b) return a.d < b.d end) end
	local want: { [number]: boolean } = {}
	for k = 1, math.min(#found, self.limit) do want[found[k].i] = true end
	for i in table.clone(self.near) do
		if not want[i] then
			local t = self.trees[i]
			-- a little slack, so a tree on the border does not flicker
			if crowded or (Vector3.new(t.x, t.y, t.z) - eye).Magnitude > r * 1.12 then give(self, i) end
		end
	end
	for i in want do
		if not self.near[i] then take(self, i) end
	end
end

function Trees.destroy(self: Trees)
	self.folder:Destroy()
	self.trees, self.slots, self.cells, self.near, self.pool = {}, {}, {}, {}, {}
end

return Trees
