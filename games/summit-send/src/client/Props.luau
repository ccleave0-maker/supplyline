--!strict
-- Everything people built on the mountain: arches, piste poles, trail signs, jumps, rails, nets, snow guns, the lodge.
-- Positions come from shared/Layout and shared/Features, the same numbers the server and the physics use.
local Shared = game:GetService("ReplicatedStorage"):WaitForChild("Shared")
local Features = require(Shared:WaitForChild("Features"))
local Field = require(Shared:WaitForChild("Field"))
local Layout = require(Shared:WaitForChild("Layout"))
local Types = require(Shared:WaitForChild("Types"))
local Assets = require(script.Parent.Assets)
local Detail = require(script.Parent.Detail)

export type Site = { kind: string, cf: CFrame, radius: number }
export type Props = { sites: { Site }, folder: Folder, gates: Folder?, gatesFor: number?, layout: Layout.Layout }
local Props = {}
local HALF = 2560

local function forward(yaw: number): Vector3 return Vector3.new(math.sin(yaw), 0, math.cos(yaw)) end
local function drop(field: Field.Field, p: Vector3): Vector3 return Vector3.new(p.X, field:height(p.X, p.Z), p.Z) end
-- standing upright on the snow, facing along the trail
local function stand(field: Field.Field, p: Vector3, yaw: number): CFrame return CFrame.lookAlong(drop(field, p), forward(yaw)) end
-- lying on the slope, for things on skids or tracks
local function lay(field: Field.Field, p: Vector3, yaw: number): CFrame
	local up = field:normal(p.X, p.Z)
	local right = forward(yaw):Cross(up).Unit
	return CFrame.fromMatrix(drop(field, p), right, up)
end

-- Studs from (x, z) to the edge of the closest trail, negative on it.
function Props.clearance(meta: Types.MountainMeta, x: number, z: number): number
	local best = math.huge
	for _, t in meta.trails do
		for i = 1, #t.points, 2 do
			local p = t.points[i]
			local d = math.sqrt((p.X - x) ^ 2 + (p.Z - z) ^ 2) - t.width / 2
			if d < best then best = d end
		end
	end
	return best
end

-- The lodge goes on the flattest open spot near the lowest finish, cabins near other finishes.
function Props.sites(meta: Types.MountainMeta, layout: Layout.Layout, field: Field.Field): { Site }
	local order = {}
	for i in layout.trails do order[i] = i end
	table.sort(order, function(a, b) return layout.trails[a].finish.pos.Y < layout.trails[b].finish.pos.Y end)
	local sites: { Site } = {}
	for _, i in order do
		local kind = if #sites == 0 then "Lodge" else "Cabin"
		local reach, f = if #sites == 0 then 24 else 13, layout.trails[i].finish.pos
		local apart = true
		for _, s in sites do if (s.cf.Position - f).Magnitude < 420 then apart = false end end
		if #sites >= 4 or not apart then continue end
		local best, cost, top = nil :: Vector3?, 26, 0
		for ring = 60, 220, 20 do
			for a = 0, 23 do
				local x, z = f.X + math.cos(a / 12 * math.pi) * ring, f.Z + math.sin(a / 12 * math.pi) * ring
				if math.abs(x) > HALF - 90 or math.abs(z) > HALF - 90 then continue end
				local lo, hi = math.huge, -math.huge
				for dx = -reach, reach, reach / 2 do
					for dz = -reach, reach, reach / 2 do
						local h = field:height(x + dx, z + dz)
						lo, hi = math.min(lo, h), math.max(hi, h)
					end
				end
				local c = hi - lo + ring * 0.03
				if c >= cost or Props.clearance(meta, x, z) < reach + 16 then continue end
				local free = true
				for _, l in meta.lifts do
					local p, q = Vector3.new(l.a[1], 0, l.a[2]), Vector3.new(l.b[1], 0, l.b[2])
					local here = Vector3.new(x, 0, z)
					local t = math.clamp((here - p):Dot(q - p) / (q - p):Dot(q - p), 0, 1)
					if (p:Lerp(q, t) - here).Magnitude < reach + 26 then free = false end
				end
				if free then best, cost, top = Vector3.new(x, 0, z), c, math.min(hi - 0.5, lo + 6) end
			end
		end
		if best then
			local to = Vector3.new(f.X - best.X, 0, f.Z - best.Z)
			table.insert(sites, { kind = kind, cf = CFrame.lookAlong(Vector3.new(best.X, top, best.Z), to.Unit), radius = reach })
		end
	end
	return sites
end

-- Printed lettering: a thin invisible board just in front of the model carries the text.
type Draw = (gui: SurfaceGui, w: number, h: number) -> ()
local function board(cf: CFrame, size: Vector3, parent: Instance, both: boolean, draw: Draw)
	local p = Instance.new("Part")
	p.Name, p.Transparency, p.Size, p.CFrame, p.CastShadow = "Text", 1, size, cf, false
	Assets.dress(p)
	local faces = { Enum.NormalId.Front }
	if both then faces[2] = Enum.NormalId.Back end
	for _, face in faces do
		local g = Instance.new("SurfaceGui")
		g.Face, g.SizingMode, g.PixelsPerStud = face, Enum.SurfaceGuiSizingMode.PixelsPerStud, 24
		g.LightInfluence, g.MaxDistance = 0.6, 650
		draw(g, size.X * 24, size.Y * 24)
		g.Parent = p
	end
	p.Parent = parent
end
local function text(parent: Instance, s: string, x: number, y: number, w: number, h: number, color: Color3, left: boolean?)
	local t = Instance.new("TextLabel")
	t.BackgroundTransparency, t.Text, t.TextColor3, t.TextScaled = 1, s, color, true
	t.Position, t.Size = UDim2.fromOffset(x, y), UDim2.fromOffset(w, h)
	t.Font = Enum.Font.GothamBold
	if left then t.TextXAlignment = Enum.TextXAlignment.Left end
	t.Parent = parent
end

local WHITE = Color3.fromRGB(248, 250, 252)
local COLORS = { novice = Color3.fromRGB(66, 190, 110), easy = Color3.fromRGB(58, 132, 246), intermediate = Color3.fromRGB(232, 62, 66), advanced = Color3.fromRGB(40, 44, 52), expert = Color3.fromRGB(40, 44, 52), freeride = Color3.fromRGB(255, 158, 58), extreme = Color3.fromRGB(255, 158, 58) } :: { [string]: Color3 }

-- An arch 60 studs wide, tipped a little with the slope so both legs reach the snow.
local function arch(field: Field.Field, line: Layout.Line): CFrame
	local f = forward(line.yaw)
	local r = Vector3.new(-f.Z, 0, f.X)
	local a, b = field:height(line.pos.X - r.X * 29, line.pos.Z - r.Z * 29), field:height(line.pos.X + r.X * 29, line.pos.Z + r.Z * 29)
	local mid = field:height(line.pos.X, line.pos.Z)
	local tip = math.clamp((b - a) / 58, -0.14, 0.14)
	local rest = math.max(mid - tip * 29 - a, mid + tip * 29 - b, 0) -- how far the lower leg would hang in the air
	return CFrame.fromMatrix(Vector3.new(line.pos.X, mid - math.max(0, rest - 3.5), line.pos.Z), (r + Vector3.new(0, tip, 0)).Unit, (Vector3.yAxis - r * tip).Unit)
end

function Props.build(meta: Types.MountainMeta, field: Field.Field, sites: { Site }, layout: Layout.Layout, parent: Instance, detail: Detail.Detail, low: boolean, pause: () -> ()): Props
	local folder = Instance.new("Folder")
	folder.Name = "Props"
	-- the same colours and signs as on the trail map
	local signs: any, region = nil, "eu"
	pcall(function()
		local ui = script.Parent:FindFirstChild("UI") :: any
		signs = require(ui.Kit) :: any
		region = (require(ui.Model) :: any).region(meta.id)
	end)

	local park = Features.new(meta, {}, {}, field)
	for _, k in park.kickers do detail:put("Kicker_" .. math.clamp(k.size, 0, 2) + 1, k.cf, 1) end
	for _, r in park.rails do detail:put("Rail", r.cf, 1) end
	pause()

	for i, t in layout.trails do
		local m = meta.trails[i]
		local color = if signs then signs.trailColor(region, m.diff) else COLORS[m.diff] or WHITE
		for k, line in { t.start, t.finish } do
			local cf = arch(field, line)
			detail:put(if k == 1 then "StartGate" else "FinishGate", cf, 1)
			for _, x in { -18, 18 } do
				board(cf * CFrame.new(x, 18.1, 0), Vector3.new(19, 2, 2.3), folder, true, function(g, w, h) text(g, m.name, 0, 0, w, h, WHITE) end)
			end
		end
		for _, p in t.markers do -- the disc faces uphill, to the people coming down
			local _, yaw = t.trail:at(p.along)
			detail:put("PisteMarker", stand(field, p.pos, yaw + math.pi), 1, color)
		end
		pause()

		-- name board beside the start, turned toward whoever stands at the top
		local sign = stand(field, Layout.side(t.start.pos, t.start.yaw, m.width / 2 + 9), t.start.yaw + math.pi - 0.35)
		detail:put("TrailSign", sign, 1)
		board(sign * CFrame.new(0, 6.78, -0.5), Vector3.new(9.2, 2.6, 0.2), folder, false, function(g, w, h)
			if signs then
				signs.sign(g, region, m.diff, { x = h * 0.12, y = h * 0.2, w = h * 0.6, h = h * 0.6 })
			else
				local dot = Instance.new("Frame")
				dot.Position, dot.Size, dot.BackgroundColor3, dot.BorderSizePixel = UDim2.fromOffset(h * 0.15, h * 0.22), UDim2.fromOffset(h * 0.55, h * 0.55), color, 0
				dot.Parent = g
			end
			text(g, m.name, h * 0.85, h * 0.14, w - h * 0.95, h * 0.42, WHITE, true)
			text(g, string.format("%.1f km   %d m down", m.realLength / 1000, m.realDrop), h * 0.85, h * 0.6, w - h * 0.95, h * 0.24, WHITE, true)
		end)

		-- safety nets on the outside of sharp bends on the hard runs, snow guns along the groomed ones
		local tr, half = t.trail, m.width / 2
		local hard = m.diff == "advanced" or m.diff == "expert"
		local gun, sd = 160, if i % 2 == 0 then 1 else -1
		for a = t.start.along + 50, t.finish.along - 50, 12 do
			local p, yaw = tr:at(a)
			if hard and not low then
				local _, before = tr:at(a - 30)
				local _, after = tr:at(a + 30)
				local bend = (after - before + math.pi) % (2 * math.pi) - math.pi -- + turns left, the outside is right
				if math.abs(bend) > 0.45 then
					local out = if bend > 0 then 1 else -1
					local q = Layout.side(p, yaw, out * (half + 7))
					if Props.clearance(meta, q.X, q.Z) > 4 then detail:put("Net", stand(field, q, yaw + math.pi / 2), 1) end
				end
			end
			gun += 12
			if gun >= 380 and field:surface(p.X, p.Z) == 1 then
				local q = Layout.side(p, yaw, sd * (half + 9))
				if Props.clearance(meta, q.X, q.Z) > 6 then
					detail:put("SnowGun", stand(field, q, yaw + sd * math.pi / 2), 1)
					gun, sd = 0, -sd
				end
			end
		end
		pause()
	end

	for _, s in sites do
		detail:put(s.kind, s.cf, 1)
		if s.kind == "Lodge" then
			local function beside(x: number, z: number): Vector3 return (s.cf * CFrame.new(x, 0, z)).Position end
			local _, yaw = s.cf:ToOrientation()
			local cat, man = beside(42, -6), beside(-20, -36)
			if Props.clearance(meta, cat.X, cat.Z) > 10 then detail:put("Snowcat", lay(field, cat, yaw + math.pi), 1) end
			if Props.clearance(meta, man.X, man.Z) > 4 then detail:put("Snowman", stand(field, man, yaw + math.pi), 1) end
		end
	end
	folder.Parent = parent
	return { sites = sites, folder = folder, gates = nil, gatesFor = nil, layout = layout }
end

-- Slalom flags stand only on the trail that is being raced.
function Props.showGates(self: Props, field: Field.Field, trail: number?)
	if self.gatesFor == trail then return end
	self.gatesFor = trail
	if self.gates then self.gates:Destroy() end
	self.gates = nil
	local t = if trail then self.layout.trails[trail] else nil
	if not t then return end
	local f = Instance.new("Folder")
	f.Name = "Gates"
	for _, g in t.gates do
		for _, p in { g.left, g.right } do Assets.put(if g.color == "red" then "GateRed" else "GateBlue", stand(field, p, g.yaw), 1, f) end
	end
	f.Parent = self.folder
	self.gates = f
end

return Props
