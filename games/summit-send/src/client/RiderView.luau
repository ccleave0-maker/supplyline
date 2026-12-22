--!strict
-- One visible rider: smooth clothing segments, helmet, goggles, poles and skis or a board, put in place by the pose solver every frame.
local Shared = game:GetService("ReplicatedStorage"):WaitForChild("Shared")
local Types = require(Shared:WaitForChild("Types"))
local Pose = require(Shared:WaitForChild("Pose"))
local Assets = require(script.Parent.Assets)

local RiderView = {}
RiderView.__index = RiderView

type Handle = { model: Model, parts: { { part: BasePart, offset: CFrame } } }
type Piece = { key: string, handle: Handle }
export type RiderView = typeof(setmetatable({} :: {
	light: boolean, look: Types.Look, mark: string, pieces: { Piece }, parts: { BasePart }, frames: { CFrame },
	lift: number, tick: number, shown: boolean, name: string?, tag: BillboardGui?,
}, RiderView))

local folder: Folder? = nil
local function home(): Folder
	if folder and folder.Parent then return folder end
	local f = Instance.new("Folder")
	f.Name = "Riders"
	f.Parent = workspace
	folder = f
	return f
end

-- Drawn snow is voxel terrain, which can sit a little above or below the height the physics uses. How far, in studs.
local rays: RaycastParams? = nil
function RiderView.snowOffset(pos: Vector3): number
	local params = rays
	if not params then
		local p = RaycastParams.new()
		p.FilterType = Enum.RaycastFilterType.Include
		p.FilterDescendantsInstances = { workspace.Terrain }
		p.IgnoreWater = true
		rays, params = p, p
	end
	local hit = workspace:Raycast(pos + Vector3.new(0, 1.6, 0), Vector3.new(0, -3.2, 0), params)
	return if hit then math.clamp(hit.Position.Y - pos.Y, -0.9, 0.9) else 0
end

local function mark(l: Types.Look): string
	local s: { string } = { l.kind, l.gear, l.helmet, l.goggles }
	for _, c in { l.helmetColor, l.lens, l.jacket, l.accent, l.pants } do table.insert(s, c:ToHex()) end
	return table.concat(s, "|")
end

-- Main colour of each clothing segment; the panels, cuffs and gloves take the accent colour.
local function dye(model: string, l: Types.Look): Color3?
	if model == "Rider_Pelvis" or model == "Rider_Thigh" or model == "Rider_Shin" then return l.pants end
	return if string.sub(model, 1, 6) == "Rider_" then l.jacket else nil
end

-- light: the simplified copy, for riders that are not close to the camera (a full one has about 40,000 triangles).
function RiderView.new(look: Types.Look, light: boolean?): RiderView
	local self = setmetatable({ light = light == true, look = look, mark = "", pieces = {}, parts = {}, frames = {}, lift = 0, tick = 0, shown = true, name = nil, tag = nil }, RiderView) :: any
	self:setLook(look)
	return self
end

function RiderView.setLook(self: RiderView, look: Types.Look)
	local m = mark(look) .. tostring(self.light)
	self.look = look
	if m == self.mark then return end
	self.mark = m
	for _, p in self.pieces do p.handle.model:Destroy() end
	self.pieces, self.tag = {}, nil
	local function add(key: string, asset: string, tint: Color3?)
		local h = Assets.make(if self.light and Assets.has(asset .. "_Far") then asset .. "_Far" else asset, tint, look.accent) :: Handle
		h.model.Name = key
		h.model.Parent = if self.shown then home() else nil
		table.insert(self.pieces, { key = key, handle = h })
	end
	for _, p in Pose.PARTS[look.kind] do add(p.key, if p.model == "Gear" then look.gear else p.model, dye(p.model, look)) end
	add("Rider_Head", look.helmet, look.helmetColor)
	add("Rider_Head", look.goggles, look.lens)
	if self.name then self:setName(self.name) end
end

function RiderView.setLight(self: RiderView, light: boolean)
	if light == self.light then return end
	self.light = light
	self:setLook(self.look)
end

function RiderView.setName(self: RiderView, name: string?)
	self.name = name
	if self.tag then self.tag:Destroy(); self.tag = nil end
	if not name then return end
	for _, p in self.pieces do
		local host = p.handle.parts[1]
		if p.key == "Rider_Head" and host then
			local gui = Instance.new("BillboardGui")
			gui.Size, gui.StudsOffsetWorldSpace, gui.MaxDistance = UDim2.fromOffset(180, 26), Vector3.new(0, 2.4, 0), 320
			gui.LightInfluence, gui.ResetOnSpawn = 0, false
			local text = Instance.new("TextLabel")
			text.Size, text.BackgroundTransparency = UDim2.fromScale(1, 1), 1
			text.FontFace = Font.new("rbxasset://fonts/families/BuilderSans.json", Enum.FontWeight.SemiBold)
			text.TextSize, text.TextColor3, text.TextStrokeTransparency = 18, Color3.new(1, 1, 1), 0.55
			text.Text = name
			text.Parent = gui
			gui.Adornee = host.part
			gui.Parent = host.part
			self.tag = gui
			return
		end
	end
end

-- detail: 1 close, 0.5 far away (every other frame), 0 too far to see.
function RiderView.update(self: RiderView, p: Types.PoseInput, dt: number, detail: number)
	local show = detail > 0
	if show ~= self.shown then
		self.shown = show
		for _, q in self.pieces do q.handle.model.Parent = if show then home() else nil end
	end
	if not show then return end
	self.tick += 1
	if detail < 1 and self.tick % 2 == 0 then return end
	local want = if p.air or p.rail then 0 else RiderView.snowOffset(p.pos)
	self.lift += (want - self.lift) * (1 - math.exp(-14 * dt))
	local up, pose = Vector3.new(0, self.lift, 0), Pose.solve(p)
	table.clear(self.parts)
	table.clear(self.frames)
	for _, q in self.pieces do
		local cf = pose[q.key]
		if cf then Assets.collect(q.handle, cf + up, self.parts, self.frames) end
	end
	workspace:BulkMoveTo(self.parts, self.frames, Enum.BulkMoveMode.FireCFrameChanged)
end

function RiderView.destroy(self: RiderView)
	for _, p in self.pieces do p.handle.model:Destroy() end
	self.pieces, self.tag = {}, nil
end

return RiderView
