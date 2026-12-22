--!strict
-- Things that stand still and exist many times: boulders, piste poles, lift towers, arches. From far away each is one
-- light mesh with its colours painted on (<Name>_Far); the full model takes its place when the camera comes close.
local Assets = require(script.Parent.Assets)

type Item = { name: string, cf: CFrame, scale: number, tint: Color3?, reach: number, far: { BasePart }, near: { BasePart }? }
local Detail = {}
Detail.__index = Detail
export type Detail = typeof(setmetatable({} :: { items: { Item }, pool: { [string]: { { BasePart } } }, folder: Folder, radius: number, clock: number }, Detail))

local AWAY = CFrame.new(0, -4000, 0)

function Detail.new(parent: Instance): Detail
	local folder = Instance.new("Folder")
	folder.Name = "Detail"
	folder.Parent = parent
	return setmetatable({ items = {}, pool = {}, folder = folder, radius = 160, clock = 0 }, Detail)
end

function Detail.put(self: Detail, name: string, cf: CFrame, scale: number, tint: Color3?)
	local light = Assets.templates(name .. "_Far")
	if not light then
		Assets.put(name, cf, scale, self.folder, tint)
		return
	end
	local size = 0
	for _, t in light do size = math.max(size, t.size.X, t.size.Y, t.size.Z) end
	local far = Assets.put(name .. "_Far", cf, scale, self.folder, tint)
	for _, p in far do p.CastShadow = size * scale > 7 end
	table.insert(self.items, { name = name, cf = cf, scale = scale, tint = tint, reach = math.clamp(size * scale / 14, 0.6, 2.2), far = far, near = nil })
end

local function show(self: Detail, item: Item)
	local pool, list = self.pool[item.name], Assets.templates(item.name)
	if not list then return end
	if pool and #pool > 0 then
		local parts = table.remove(pool) :: { BasePart }
		for i, t in list do
			local p = parts[i]
			p.Size = t.size * item.scale
			p.CFrame = item.cf * CFrame.new(t.offset * item.scale)
			if item.tint and t.tint == 1 then p.Color = item.tint end
		end
		item.near = parts
	else
		item.near = Assets.put(item.name, item.cf, item.scale, self.folder, item.tint)
	end
	for _, p in item.far do p.Transparency = 1 end
end

local function hide(self: Detail, item: Item)
	local parts = item.near
	if not parts then return end
	for _, p in parts do p.CFrame = AWAY end
	local pool = self.pool[item.name]
	if pool then table.insert(pool, parts) else self.pool[item.name] = { parts } end
	item.near = nil
	for _, p in item.far do p.Transparency = 0 end
end

function Detail.step(self: Detail, dt: number, eye: Vector3)
	self.clock -= dt
	if self.clock > 0 then return end
	self.clock = 0.2
	-- first give back, then take, so models are reused
	for _, item in self.items do
		if item.near and (item.cf.Position - eye).Magnitude > self.radius * item.reach * 1.15 then hide(self, item) end
	end
	for _, item in self.items do
		if not item.near and (item.cf.Position - eye).Magnitude < self.radius * item.reach then show(self, item) end
	end
end

function Detail.destroy(self: Detail)
	self.folder:Destroy()
	self.items, self.pool = {}, {}
end

return Detail
