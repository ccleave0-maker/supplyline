--!strict
--!native
-- Every tree is a photograph of itself until you get close, then a full needle-branch model takes its place.
-- Without runtime meshes a tree is made of many small parts (Simple.luau): then only PARTS of them stand in the distance, the
-- closest CROWD get branches, and at most FRESH trees change per step.
local Shared = game:GetService("ReplicatedStorage"):WaitForChild("Shared")
local Field = require(Shared:WaitForChild("Field"))
local Assets = require(script.Parent.Assets)

local CELL, HALF = 64, 2560
local PARTS, CROWD, FRESH = 9000, 150, 12
type Slot = { near: Tree?, kind: string, far: { BasePart }, cf: CFrame, scale: number }
type Tree = { parts: { BasePart }, scale: number }

local Trees = {}
Trees.__index = Trees
export type Trees = typeof(setmetatable({} :: {
	trees: { Field.Thing }, slots: { Slot }, cells: { [number]: { number } }, near: { [number]: boolean },
	pool: { [string]: { Tree } }, folder: Folder, radius: number, limit: number, clock: number, simple: boolean,
}, Trees))

local function key(x: number, z: number): number return (x + HALF) // CELL * 1024 + (z + HALF) // CELL end

-- Which trees keep a shape in the distance when there are not enough parts for all: everything close to a trail first, then an
-- even share of every 64-stud square. The others still get their branches (and still stop a rider) up close.
local function thin(trees: { Field.Thing }, cost: (Field.Thing) -> number, field: Field.Field?): { [number]: boolean }
	local keep: { [number]: boolean } = {}
	local first, rest, total = 0, 0, 0
	for _, t in trees do
		local c = cost(t)
		total += c
		if field and field:inside(t.x, t.z) then first += c else rest += c end
	end
	local a = if first > 0 then math.min(1, PARTS * 0.8 / first) else 1
	local b = if rest > 0 then math.clamp((PARTS - first * a) / rest, 0, 1) else 1
	local carry: { [number]: number } = {}
	for i, t in trees do
		local close = field ~= nil and field:inside(t.x, t.z)
		local k = key(t.x, t.z) * 2 + (if close then 1 else 0)
		-- squares start at different fractions, so sparse ones do not all lose their only tree
		local n = (carry[k] or (k * 0.618034) % 1) + (if total <= PARTS then 1 elseif close then a else b)
		if n >= 1 then
			keep[i] = true
			n -= 1
		end
		carry[k] = n
	end
	return keep
end

function Trees.new(trees: { Field.Thing }, parent: Instance, pause: () -> (), field: Field.Field?): Trees
	local folder = Instance.new("Folder")
	folder.Name = "Trees"
	local names = Assets.species()
	local self = setmetatable({ trees = trees, slots = {}, cells = {}, near = {}, pool = {}, folder = folder, radius = 180, limit = 240, clock = 0, simple = false }, Trees)
	local function kindOf(t: Field.Thing): string return names[t.species] or names[1] end
	for _, n in names do self.simple = self.simple or #(Assets.templates("Tree_" .. n) or {}) > 1 end
	local keep = if self.simple then thin(trees, function(t) return #(Assets.templates("TreeFar_" .. kindOf(t)) or {}) end, field) else nil
	for i, t in trees do
		local kind = kindOf(t)
		local cf = CFrame.new(t.x, t.y, t.z) * CFrame.Angles(0, t.yaw, 0)
		local far: { BasePart } = if not keep or keep[i] then Assets.put("TreeFar_" .. kind, cf, t.scale, folder) else {}
		for _, p in far do p.CastShadow = false end
		self.slots[i] = { near = nil, kind = kind, far = far, cf = cf, scale = t.scale }
		local k = key(t.x, t.z)
		local c = self.cells[k]
		if c then table.insert(c, i) else self.cells[k] = { i } end
		if i % 50 == 0 then pause() end
	end
	folder.Parent = parent
	return self
end

local function show(parts: { BasePart }, on: boolean)
	for _, p in parts do p.Transparency = if on then 0 else 1 end
end
-- Puts the branches of tree i in place; the caller moves everything collected in `parts` and `frames` in one go.
local function take(self: Trees, i: number, parts: { BasePart }, frames: { CFrame })
	local s = self.slots[i]
	local list = Assets.templates("Tree_" .. s.kind)
	if not list or #list == 0 then return end
	local pool = self.pool[s.kind]
	local tree: Tree? = if pool then table.remove(pool) else nil
	local fresh = not tree
	local new: Tree = tree or { parts = {}, scale = 0 }
	for k, t in list do
		local p = new.parts[k]
		if not p then
			p = t.part:Clone()
			new.parts[k] = p
		end
		if new.scale ~= s.scale then p.Size = t.size * s.scale end
		local at = s.cf * CFrame.new(t.offset * s.scale)
		if t.turn then at *= t.turn end
		if fresh then
			p.CFrame = at
			p.Parent = self.folder
		else
			table.insert(parts, p)
			table.insert(frames, at)
		end
	end
	new.scale = s.scale
	s.near = new
	show(s.far, false)
	self.near[i] = true
end

local AWAY = CFrame.new(0, -4000, 0)
local function give(self: Trees, i: number, parts: { BasePart }, frames: { CFrame })
	local s = self.slots[i]
	local tree = s.near
	if tree then
		for _, p in tree.parts do
			table.insert(parts, p)
			table.insert(frames, AWAY)
		end
		local pool = self.pool[s.kind]
		if pool then table.insert(pool, tree) else self.pool[s.kind] = { tree } end
	end
	s.near = nil
	show(s.far, true)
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
	local limit = if self.simple then math.min(self.limit, CROWD) else self.limit
	local crowded = #found > limit
	if crowded or self.simple then table.sort(found, function(a, b) return a.d < b.d end) end
	local want: { [number]: boolean } = {}
	for k = 1, math.min(#found, limit) do want[found[k].i] = true end
	local parts: { BasePart }, frames: { CFrame } = {}, {}
	for i in table.clone(self.near) do
		if not want[i] then
			local t = self.trees[i]
			-- a little slack, so a tree on the border does not flicker
			if crowded or (Vector3.new(t.x, t.y, t.z) - eye).Magnitude > r * 1.12 then give(self, i, parts, frames) end
		end
	end
	if #parts > 0 then workspace:BulkMoveTo(parts, frames, Enum.BulkMoveMode.FireCFrameChanged) end
	parts, frames = {}, {}
	local left = if self.simple then FRESH else math.huge
	for k = 1, math.min(#found, limit) do
		local i = found[k].i
		if self.near[i] then continue end
		if left <= 0 then break end
		left -= 1
		take(self, i, parts, frames)
	end
	if #parts > 0 then workspace:BulkMoveTo(parts, frames, Enum.BulkMoveMode.FireCFrameChanged) end
end

function Trees.destroy(self: Trees)
	self.folder:Destroy()
	self.trees, self.slots, self.cells, self.near, self.pool = {}, {}, {}, {}, {}
end

return Trees
