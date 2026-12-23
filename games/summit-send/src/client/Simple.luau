--!strict
-- The look when Roblox does not allow meshes made at runtime (Experience Settings > Security > Allow Mesh / Image APIs is off):
-- every model again, from ordinary parts. Simple.make(name, infos) returns a whole asset as parts around its origin, or nil.
-- Everything is thin blades, wedges, cylinders and ellipsoids, so trees stay jagged and riders stay people.
local Simple = {}

export type Info = { lo: { number }, sz: { number }, m: string, avg: { number }, tint: number? }
export type Template = { part: BasePart, offset: Vector3, size: Vector3, tint: number, turn: CFrame }
type Kit = { list: { Template }, shadow: boolean }

local V3, CF, ANG, rgb = Vector3.new, CFrame.new, CFrame.Angles, Color3.fromRGB
local M = Enum.Material
local PLAIN, SNOWY, WOOD, METAL, CLOTH = M.SmoothPlastic, M.Snow, M.Wood, M.Metal, M.Fabric
local SNOW, SHADE = rgb(236, 241, 248), rgb(206, 217, 232)
local pi = math.pi

-- Repeatable random numbers: the same tree on every client.
local function dice(seed: number): (number, number) -> number
	local s = seed * 7919 % 2147483647 + 1
	return function(a: number, b: number): number
		s = s * 48271 % 2147483647
		return a + (b - a) * s / 2147483647
	end
end
local function add(k: Kit, part: Part, cf: CFrame, size: Vector3, color: Color3, material: Enum.Material, tint: number?): Part
	part.Size, part.Color, part.Material = size, color, material
	part.Anchored, part.CanCollide, part.CanTouch, part.CanQuery, part.CastShadow = true, false, false, false, k.shadow
	part.TopSurface, part.BottomSurface = Enum.SurfaceType.Smooth, Enum.SurfaceType.Smooth
	part.CFrame = cf
	table.insert(k.list, { part = part :: BasePart, offset = cf.Position, size = size, tint = tint or 0, turn = cf.Rotation })
	return part
end
local function shape(s: Enum.PartType): Part
	local p = Instance.new("Part")
	p.Shape = s
	return p
end
local function box(k: Kit, cf: CFrame, size: Vector3, c: Color3, m: Enum.Material?, tint: number?): Part return add(k, Instance.new("Part"), cf, size, c, m or PLAIN, tint) end
-- Full height at the back (+Z), nothing at the front.
local function wedge(k: Kit, cf: CFrame, size: Vector3, c: Color3, m: Enum.Material?, tint: number?): Part return add(k, shape(Enum.PartType.Wedge), cf, size, c, m or PLAIN, tint) end
local function ball(k: Kit, cf: CFrame, size: Vector3, c: Color3, m: Enum.Material?, tint: number?): Part
	local p = Instance.new("Part")
	local round = Instance.new("SpecialMesh")
	round.MeshType = Enum.MeshType.Sphere
	round.Parent = p
	return add(k, p, cf, size, c, m or PLAIN, tint)
end
local function rod(k: Kit, a: Vector3, b: Vector3, wide: number, c: Color3, m: Enum.Material?, tint: number?): Part
	local d = b - a
	local up = if math.abs(d.Unit.Y) > 0.95 then Vector3.xAxis else Vector3.yAxis
	return add(k, shape(Enum.PartType.Cylinder), CFrame.lookAt((a + b) / 2, b, up) * ANG(0, pi / 2, 0), V3(d.Magnitude, wide, wide), c, m or PLAIN, tint)
end
local function limb(k: Kit, a: Vector3, b: Vector3, wa: number, wb: number, c: Color3, m: Enum.Material, tint: number?)
	-- overlapping ellipsoids and a cylinder read as one padded sleeve
	local up = CFrame.lookAt(a, b, Vector3.zAxis) * ANG(pi / 2, 0, 0)
	local d = (b - a).Magnitude
	ball(k, up.Rotation + a, Vector3.one * wa, c, m, tint)
	ball(k, up.Rotation + b, Vector3.one * wb, c, m, tint)
	ball(k, up.Rotation + a:Lerp(b, 0.45), V3((wa + wb) * 0.53, d * 1.22, (wa + wb) * 0.53), c, m, tint)
	rod(k, a, b, math.min(wa, wb) * 0.97, c, m, tint)
end
local function bounds(infos: { Info }): (Vector3, Vector3)
	local lo, hi = Vector3.one * math.huge, Vector3.one * -math.huge
	for _, i in infos do
		local a = V3(i.lo[1], i.lo[2], i.lo[3])
		lo, hi = lo:Min(a), hi:Max(a + V3(i.sz[1], i.sz[2], i.sz[3]))
	end
	return lo, hi
end
-- The colour of the model's part with this material (the n-th one), so gear keeps its own colours.
local function paint(infos: { Info }, material: string, n: number, other: Color3): Color3
	local seen = 0
	for _, i in infos do
		if i.m == material then
			seen += 1
			if seen == n then return rgb(i.avg[1], i.avg[2], i.avg[3]) end
		end
	end
	return other
end

---------------------------------------------------------------- trees
type Fir = { dark: Color3, light: Color3, bark: Color3, snow: number, droop: number, tiers: number, full: number }
local FIRS: { [string]: Fir } = {
	SpruceA = { dark = rgb(34, 54, 42), light = rgb(56, 80, 58), bark = rgb(72, 58, 48), snow = 11, droop = 36, tiers = 8, full = 1 },
	SpruceB = { dark = rgb(38, 60, 44), light = rgb(64, 88, 60), bark = rgb(78, 62, 50), snow = 10, droop = 32, tiers = 8, full = 0.95 },
	SpruceC = { dark = rgb(32, 52, 44), light = rgb(52, 76, 60), bark = rgb(70, 58, 50), snow = 12, droop = 44, tiers = 8, full = 1.1 },
	SpruceDark = { dark = rgb(24, 40, 33), light = rgb(42, 62, 47), bark = rgb(60, 50, 43), snow = 8, droop = 38, tiers = 8, full = 1 },
	SpruceBaby = { dark = rgb(38, 60, 45), light = rgb(62, 88, 62), bark = rgb(74, 60, 50), snow = 9, droop = 30, tiers = 6, full = 1.15 },
	Ghost = { dark = rgb(156, 174, 184), light = rgb(210, 221, 232), bark = rgb(120, 118, 118), snow = 11, droop = 46, tiers = 8, full = 1.2 },
	-- larches lose their needles: thin tan boughs, a lot of trunk to see
	Larch = { dark = rgb(104, 82, 58), light = rgb(146, 116, 74), bark = rgb(94, 74, 60), snow = 9, droop = 8, tiers = 8, full = 0.5 },
}
type Bare = { bark: Color3, twig: Color3, wide: number, rise: number, snow: number }
local BARE: { [string]: Bare } = {
	Birch = { bark = rgb(214, 210, 202), twig = rgb(112, 96, 90), wide = 0.42, rise = 42, snow = 0.45 },
	Aspen = { bark = rgb(196, 194, 178), twig = rgb(134, 124, 110), wide = 0.5, rise = 36, snow = 0.4 },
}

-- A flat spray of needles: a thin right triangle, wide at the trunk, a point at the tip. r points outward, n is its upper side.
local function blade(k: Kit, at: Vector3, yaw: number, droop: number, roll: number, long: number, wide: number, thick: number, flip: number, c: Color3, m: Enum.Material)
	local f = CF(at) * ANG(0, yaw, 0) * ANG(-droop, 0, 0) * ANG(0, 0, roll)
	-- wedge axes: -Z along the branch, +Y sideways, X is its thickness
	local cf = f * CF(-flip * wide * 0.16, 0, -long / 2) * CFrame.fromMatrix(Vector3.zero, V3(0, flip, 0), V3(-flip, 0, 0), V3(0, 0, 1))
	wedge(k, cf, V3(thick, wide, long), c, m)
end
local function fir(k: Kit, s: Fir, name: string, lo: Vector3, hi: Vector3)
	local roll = dice(#name * 31 + string.byte(name, #name))
	local top, reach = hi.Y, (hi.X - lo.X + hi.Z - lo.Z) / 4
	rod(k, V3(0, lo.Y, 0), V3(0, top * 0.55, 0), reach * 0.17, s.bark, WOOD)
	rod(k, V3(0, top * 0.5, 0), V3(0, top - 0.5, 0), reach * 0.08, s.bark, WOOD)
	local turn, boughs = 0, {}
	for i = 0, s.tiers - 1 do
		local t = (i / (s.tiers - 1)) ^ 0.92
		local size = reach * (1.12 * (1 - t) ^ 0.8 + 0.2)
		local count = if t < 0.4 then 5 elseif t < 0.66 then 4 else 3
		local droop = math.rad(s.droop * (1 - 0.12 * t))
		turn += 0.95
		for j = 1, count do
			local yaw = turn + (j - 1) * 2 * pi / count + roll(-0.28, 0.28)
			local long = size * roll(0.8, 1.16) / math.cos(droop)
			local wide = long * roll(0.5, 0.72) * s.full * (if count == 3 then 1.6 elseif count == 4 then 1.25 else 1)
			local bend, tilt = droop + math.rad(roll(-8, 8)), math.rad(roll(-15, 15))
			local flip = if roll(0, 1) > 0.5 then 1 else -1
			local at = V3(0, top * (0.2 + 0.72 * t) + roll(-0.4, 0.4), 0)
			blade(k, at, yaw, bend, tilt, long, wide, 0.16, flip, s.dark:Lerp(s.light, roll(0, 1)), M.Grass)
			table.insert(boughs, { at = at, yaw = yaw, bend = bend, tilt = tilt, long = long, wide = wide, flip = flip })
		end
	end
	-- the snow some boughs carry, a little smaller so a dark fringe stays; spread evenly from the bottom to the top
	for n = 1, s.snow do
		local q = boughs[math.floor((n - roll(0.1, 0.9)) * #boughs / s.snow) + 1]
		local up = (ANG(0, q.yaw, 0) * ANG(-q.bend, 0, 0) * ANG(0, 0, q.tilt)).UpVector
		blade(k, q.at + up * 0.17, q.yaw + 0.03, q.bend - 0.03, q.tilt, q.long * roll(0.84, 0.94), q.wide * roll(0.72, 0.86), 0.2, q.flip, SNOW:Lerp(SHADE, roll(0, 0.5)), SNOWY)
	end
	wedge(k, CF(0, top - 0.9, 0) * ANG(0, 0.4, 0) * CF(0, 0, -0.16), V3(0.2, 1.8, 0.34), SNOW, PLAIN) -- the leader
end
local function bare(k: Kit, s: Bare, name: string, lo: Vector3, hi: Vector3)
	local roll = dice(#name * 53 + string.byte(name, 1))
	local top, reach = hi.Y, (hi.X - lo.X + hi.Z - lo.Z) / 4
	local lean = V3(roll(-0.04, 0.04), 1, roll(-0.04, 0.04))
	local mid = lean * (top * 0.45)
	rod(k, lean * lo.Y, mid, s.wide, s.bark, WOOD)
	rod(k, mid, lean * (top * 0.78), s.wide * 0.62, s.bark, WOOD)
	rod(k, lean * (top * 0.76), lean * (top - 0.1), s.wide * 0.28, s.twig, WOOD)
	for i = 0, 10 do
		local t = i / 10
		local yaw, rise = i * 2.4 + roll(-0.3, 0.3), math.rad(s.rise + roll(-8, 8))
		local y = top * (0.34 + 0.5 * t)
		local long = reach * (1.05 - 0.55 * t) * roll(0.85, 1.1) / math.cos(rise)
		local from = lean * y
		local f = CF(from) * ANG(0, yaw, 0) * ANG(rise, 0, 0)
		rod(k, from, f * V3(0, 0, -long), 0.13, s.twig, WOOD)
		-- each branch forks
		local a, b = f * V3(0, 0, -long * 0.45), f * V3(0, 0, -long * 0.6)
		rod(k, a, (f * ANG(0.35, 0.6, 0)) * V3(0, 0, -long * 0.95), 0.08, s.twig, WOOD)
		rod(k, b, (f * ANG(0.3, -0.5, 0)) * V3(0, 0, -long * 1.02), 0.07, s.twig, WOOD)
		if roll(0, 1) < s.snow then box(k, f * CF(0, 0.09, -long * 0.42) * ANG(0, 0, roll(-0.1, 0.1)), V3(0.17, 0.1, long * 0.66), SNOW, SNOWY) end
	end
end
-- Far away: three quarters of a pyramid around the trunk, each with its own height and reach. Pointed from every side, never even.
local function far(k: Kit, kind: string, lo: Vector3, hi: Vector3)
	local f, b = FIRS[kind], BARE[kind]
	local roll = dice(#kind * 17 + string.byte(kind, #kind))
	local top, reach = hi.Y - 0.6, (hi.X - lo.X + hi.Z - lo.Z) / 4
	if f then
		local cold = if kind == "Ghost" then 0.5 elseif kind == "Larch" then 0.3 else 0.1
		local base = f.dark:Lerp(f.light, 0.4)
		local thin = if kind == "Larch" then 0.55 else 1
		-- foot, tip, reach, frost: steps in the outline like layers of boughs
		for j, q in { { 0.16, 1, 0.8, cold }, { 0.03, 0.72, 1.22, cold + 0.14 }, { 0.1, 0.88, 1, math.max(0.62, cold) } } do
			local tall, wide = top * (q[2] - q[1]) * roll(0.96, 1.04), reach * q[3] * thin * roll(0.93, 1.07)
			-- a corner wedge has its peak above the +X, -Z corner: that corner goes to the trunk
			local quarter = ANG(0, (if j == 1 then 0 elseif j == 2 then pi - 0.5 else pi / 2 + 0.25) + 0.3, 0)
			add(k, shape(Enum.PartType.CornerWedge), quarter * CF(-wide / 2, top * q[1] + tall / 2, wide / 2), V3(wide, tall, wide), base:Lerp(SHADE, q[4]), PLAIN)
		end
	elseif b then
		rod(k, V3(0, lo.Y, 0), V3(0, top * 0.92, 0), b.wide, b.bark, PLAIN)
		local twigs = b.twig:Lerp(SHADE, 0.3)
		for s = -1, 1, 2 do rod(k, V3(0, top * (0.44 + 0.06 * s), 0), V3(s * reach * 0.62, top * (0.86 + 0.05 * s), s * reach * 0.3), 0.26, twigs, PLAIN) end
	end
end

---------------------------------------------------------------- the rider; -Z is forward, limbs hang down -Y
local NAVY, BLACK = rgb(34, 36, 43), rgb(24, 25, 29)
local BODY: { [string]: (Kit) -> () } = {
	Rider_Torso = function(k)
		local W = Color3.new(1, 1, 1)
		-- ribs of a down jacket, wider toward the shoulders
		for i = 0, 3 do ball(k, CF(0, 0.02 + i * 0.33, 0.01), V3(1.06 + i * 0.09, 0.62, 0.82 + i * 0.03), W, CLOTH, 1) end
		box(k, CF(0, 0.55, 0), V3(0.86, 1.05, 0.62), W, CLOTH, 1)
		ball(k, CF(0, 1.33, 0.01), V3(1.52, 0.78, 0.94), W, CLOTH, 2) -- yoke
		for s = -1, 1, 2 do ball(k, CF(s * 0.6, 1.4, 0), V3(0.5, 0.52, 0.58), W, CLOTH, 2) end
		ball(k, CF(0, 1.7, 0.28) * ANG(0.35, 0, 0), V3(0.92, 0.42, 0.56), W, CLOTH, 2) -- hood on the back
		rod(k, V3(0, 1.45, 0), V3(0, 1.88, -0.02), 0.56, BLACK, CLOTH) -- collar
		box(k, CF(0, 0.75, -0.455) * ANG(-0.06, 0, 0), V3(0.05, 1.45, 0.05), BLACK) -- zip
		ball(k, CF(0, -0.18, 0.01), V3(1.08, 0.36, 0.84), W, CLOTH, 1)
	end,
	Rider_Pelvis = function(k)
		local W = Color3.new(1, 1, 1)
		ball(k, CF(0, 0.12, 0.02), V3(1.12, 0.86, 0.86), W, CLOTH, 1)
		for s = -1, 1, 2 do ball(k, CF(s * 0.3, -0.06, 0.02), V3(0.62, 0.74, 0.76), W, CLOTH, 1) end
		ball(k, CF(0, 0.38, 0.01), V3(1.06, 0.2, 0.82), BLACK, CLOTH) -- belt
	end,
	Rider_Thigh = function(k)
		limb(k, V3(0, 0, 0), V3(0, -1.3, 0), 0.68, 0.56, Color3.new(1, 1, 1), CLOTH, 1)
		ball(k, CF(0, -1.26, -0.12), V3(0.46, 0.5, 0.4), NAVY, CLOTH) -- knee patch
	end,
	Rider_Shin = function(k)
		limb(k, V3(0, 0, 0), V3(0, -0.98, 0), 0.56, 0.62, Color3.new(1, 1, 1), CLOTH, 1)
		rod(k, V3(0, -0.86, 0), V3(0, -1.12, 0), 0.62, NAVY, CLOTH) -- gaiter
	end,
	Rider_UpperArm = function(k)
		limb(k, V3(0, 0, 0), V3(0, -1, 0), 0.52, 0.48, Color3.new(1, 1, 1), CLOTH, 1)
		ball(k, CF(0, 0, 0), V3(0.55, 0.56, 0.57), Color3.new(1, 1, 1), CLOTH, 2)
	end,
	Rider_Forearm = function(k)
		limb(k, V3(0, 0, 0), V3(0, -0.8, 0), 0.48, 0.42, Color3.new(1, 1, 1), CLOTH, 1)
		rod(k, V3(0, -0.76, 0), V3(0, -0.97, 0), 0.42, BLACK, CLOTH) -- cuff
	end,
	Rider_Hand = function(k)
		ball(k, CF(0, -0.17, -0.02), V3(0.37, 0.54, 0.42), NAVY, M.Leather)
		ball(k, CF(0, -0.32, -0.12), V3(0.36, 0.28, 0.32), NAVY, M.Leather)
		ball(k, CF(0, -0.12, -0.2) * ANG(0.5, 0, 0), V3(0.15, 0.32, 0.15), BLACK, M.Leather)
		rod(k, V3(0, 0.12, 0), V3(0, 0.0, 0), 0.4, Color3.new(1, 1, 1), CLOTH, 2)
	end,
	Rider_Head = function(k)
		ball(k, CF(0, 0.52, -0.05), V3(0.56, 0.86, 0.66), rgb(40, 42, 48), CLOTH)
		rod(k, V3(0, -0.12, 0), V3(0, 0.35, 0), 0.46, rgb(40, 42, 48), CLOTH)
		ball(k, CF(0, 0.3, -0.26), V3(0.36, 0.34, 0.34), rgb(50, 52, 60), CLOTH) -- chin and mouth under the buff
	end,
	Pole = function(k)
		rod(k, V3(0, 0.02, 0), V3(0, -3.02, 0), 0.075, rgb(150, 155, 164), METAL)
		rod(k, V3(0, 0.24, 0), V3(0, -0.24, 0), 0.13, BLACK, M.Rubber)
		rod(k, V3(0, -2.72, 0), V3(0, -2.78, 0), 0.36, BLACK, M.Rubber)
		rod(k, V3(0, -0.8, 0), V3(0, -1.1, 0), 0.085, rgb(214, 70, 52))
	end,
}
local function helmet(k: Kit, name: string)
	local W = Color3.new(1, 1, 1)
	ball(k, CF(0, 0.7, 0), V3(0.78, 0.82, 0.88), W, PLAIN, 1)
	ball(k, CF(0, 0.78, 0.02), V3(0.76, 0.76, 0.84), W, PLAIN, 1)
	for s = -1, 1, 2 do -- ear pads
		ball(k, CF(s * 0.32, 0.36, 0.03), V3(0.16, 0.5, 0.42), BLACK, CLOTH)
		box(k, CF(s * 0.17, 1.03, 0) * ANG(0, 0, -s * 0.42), V3(0.05, 0.05, 0.36), BLACK) -- vents
	end
	ball(k, CF(0, 0.84, -0.36) * ANG(0.25, 0, 0), V3(0.62, 0.08, 0.28), if name == "Helmet_2" or name == "Helmet_4" then BLACK else W, PLAIN, if name == "Helmet_2" or name == "Helmet_4" then 0 else 1) -- brim
	if name == "Helmet_4" then
		for s = -1, 1, 2 do rod(k, V3(s * 0.34, 0.32, -0.1), V3(s * 0.12, 0.24, -0.54), 0.09, W, PLAIN, 1) end
		rod(k, V3(-0.13, 0.24, -0.54), V3(0.13, 0.24, -0.54), 0.09, W, PLAIN, 1)
	end
end
local function goggles(k: Kit)
	local W = Color3.new(1, 1, 1)
	ball(k, CF(0, 0.64, -0.3), V3(0.66, 0.38, 0.4), BLACK, M.Rubber)
	ball(k, CF(0, 0.64, -0.33), V3(0.6, 0.31, 0.39), W, PLAIN, 1).Reflectance = 0.25
	for s = -1, 1, 2 do box(k, CF(s * 0.385, 0.64, -0.02), V3(0.03, 0.15, 0.56), BLACK, CLOTH) end -- strap
	box(k, CF(0, 0.64, 0.435), V3(0.56, 0.15, 0.03), BLACK, CLOTH)
end
local function gear(k: Kit, infos: { Info }, hi: Vector3, board: boolean)
	local top, side = paint(infos, "SmoothPlastic", 2, rgb(60, 70, 90)), paint(infos, "SmoothPlastic", 3, rgb(40, 44, 54))
	local glow = nil :: Color3?
	for _, i in infos do if i.m == "Neon" then glow = rgb(i.avg[1], i.avg[2], i.avg[3]) end end
	top = top:Lerp(Color3.new(1, 1, 1), 0.12)
	local long, wide = hi.Z, if board then 1.0 else 0.44
	local y, flat = 0.09, long * 0.78
	box(k, CF(0, y, 0), V3(wide, 0.07, flat * 2), top)
	box(k, CF(0, y - 0.035, 0), V3(wide + 0.03, 0.03, flat * 2), rgb(120, 124, 132), METAL) -- edges
	for s = -1, 1, 2 do -- raised nose and tail: two bends, each narrower
		local rise = if s < 0 or board then 1 else 0.35
		local a = CF(0, y, s * flat) * ANG(-s * 0.2 * rise, 0, 0)
		local step = (long - flat) * 0.55
		box(k, a * CF(0, 0, s * step / 2), V3(wide * 0.97, 0.065, step + 0.05), side)
		local b = a * CF(0, 0, s * step) * ANG(-s * 0.3 * rise, 0, 0)
		rod(k, (b * CF(0, -0.03, 0)).Position, (b * CF(0, 0.03, 0)).Position, wide * 0.95, side)
	end
	if glow then for s = -1, 1, 2 do box(k, CF(s * wide * 0.5, y, 0), V3(0.035, 0.05, flat * 1.9), glow, M.Neon) end end
	-- stripe and bindings with boots
	box(k, CF(0, y + 0.037, -flat * 0.62) * ANG(0, 0.25, 0), V3(wide * 0.5, 0.012, flat * 0.3), side)
	local boot = if board then paint(infos, "Leather", 1, NAVY) else rgb(52, 55, 64)
	local feet: { number } = if board then { -1, 1 } else { 0 }
	for _, z in feet do
		local f = CF(0, y, z) * ANG(0, if board then -pi / 2 else 0, 0)
		box(k, f * CF(0, 0.07, 0), V3(0.42, 0.1, 1.1), BLACK, M.Rubber)
		ball(k, f * CF(0, 0.24, -0.14), V3(0.44, 0.36, 0.96), boot, PLAIN)
		rod(k, (f * CF(0, 0.2, 0.12)).Position, (f * CF(0, 0.82, 0.04)).Position, 0.5, boot, PLAIN)
		box(k, f * CF(0, 0.34, -0.2) * ANG(0.45, 0, 0), V3(0.5, 0.09, 0.14), if glow then glow else top) -- buckle or strap
		box(k, f * CF(0, 0.56, -0.02) * ANG(0.1, 0, 0), V3(0.55, 0.09, 0.5), if glow then glow else top)
		if board then wedge(k, f * CF(0, 0.5, 0.36) * ANG(0, 0, 0), V3(0.44, 0.8, 0.12), BLACK, M.Rubber) end -- highback
	end
end

---------------------------------------------------------------- rocks, jumps, lifts, buildings
local function rock(k: Kit, name: string, infos: { Info }, lo: Vector3, hi: Vector3)
	local roll = dice(string.byte(name, #name) * 3)
	local size, mid = hi - lo, (hi + lo) / 2
	local c = paint(infos, infos[1].m, 1, rgb(104, 101, 99))
	local mat = if name == "Rock_B" then M.Rock else M.Slate
	-- tilted broken blocks, taller in the middle, each under its own soft pillow of snow
	for i, q in { { -0.05, 0, 0.5, 0.86, 0.62 }, { 0.27, 0.1, 0.34, 0.58, 0.55 }, { -0.29, -0.08, 0.32, 0.5, 0.6 }, { 0.07, 0.27, 0.42, 0.44, 0.32 }, { -0.04, -0.28, 0.46, 0.38, 0.3 } } do
		local block = V3(size.X * q[3], size.Y * q[4], size.Z * q[5])
		local f = CF(mid.X + size.X * q[1], lo.Y + block.Y * 0.5, mid.Z + size.Z * q[2]) * ANG(roll(-0.16, 0.16), roll(-0.3, 0.3), roll(-0.2, 0.2))
		local shade = c:Lerp(rgb(66, 66, 72), roll(0, 0.5))
		box(k, f, block, shade, mat)
		-- a chipped edge: a wedge leaning on the outer side
		wedge(k, f * CF(0, -block.Y * 0.12, -block.Z * 0.62) * ANG(0, roll(-0.2, 0.2), 0), V3(block.X * 0.7, block.Y * 0.7, block.Z * 0.3), shade:Lerp(rgb(120, 118, 116), 0.25), mat)
		ball(k, f * CF(0, block.Y * 0.5, 0), V3(block.X * 1.02, math.max(0.7, size.Y * (if i == 1 then 0.2 else 0.16)), block.Z * 1.02), SNOW:Lerp(SHADE, roll(0, 0.3)), SNOWY)
	end
end
local function kicker(k: Kit, lo: Vector3, hi: Vector3)
	-- the ramp the ride code uses: origin at the start, -Z along it, curving up to the lip
	local deep = -lo.Z
	local lip = hi.Y - 1.2
	local wide = hi.X * 0.92
	local n = 8
	local function y(t: number): number return lip * t ^ 1.75 end
	for i = 0, n - 1 do
		local a, b = i / n, (i + 1) / n
		local pa, pb = V3(0, y(a), -deep * a), V3(0, y(b), -deep * b)
		local d = pb - pa
		box(k, CFrame.lookAt((pa + pb) / 2, pb) * CF(0, -0.5, 0), V3(wide * 2, 1, d.Magnitude + 0.35), SNOW:Lerp(SHADE, 0.25 * (i % 2)), SNOWY)
		if y(b) > 0.8 then box(k, CF(0, y(a) / 2 - 1.3, -deep * (a + b) / 2), V3(wide * 1.96, y(a) + 1.4, deep / n), SHADE, SNOWY) end
	end
	for s = -1, 1, 2 do box(k, CF(s * wide, y(1) + 1, -deep + 0.4), V3(0.16, 3, 0.16), rgb(214, 64, 40)) end
	box(k, CF(0, y(1) + 0.04, -deep + 0.2), V3(wide * 2, 0.1, 0.4), rgb(214, 64, 40))
end
local function rail(k: Kit, lo: Vector3, hi: Vector3)
	local long = -lo.Z
	box(k, CF(0, hi.Y - 1.5, -long / 2), V3(0.7, 0.3, long), rgb(196, 58, 44), METAL)
	for i = 0, 4 do box(k, CF(0, (hi.Y - 1.6) / 2 - 0.5, -long * (0.06 + 0.22 * i)), V3(0.3, hi.Y - 0.6, 0.3), rgb(70, 72, 78), METAL) end
	wedge(k, CF(0, 0.5, 3.5) * ANG(0, pi, 0) * CF(0, 0, 0), V3(4.4, 1, 7), SNOW, SNOWY)
end
local function tower(k: Kit, lo: Vector3, hi: Vector3)
	local grey = rgb(112, 116, 122)
	rod(k, V3(0, lo.Y, 0), V3(0, hi.Y - 1.5, 0), 2.1, grey, METAL)
	rod(k, V3(0, lo.Y, 0), V3(0, 2.2, 0), 3, rgb(150, 150, 150), M.Concrete)
	box(k, CF(0, hi.Y - 1.4, 0), V3(hi.X * 2, 0.8, 0.9), grey, METAL)
	for s = -1, 1, 2 do
		box(k, CF(s * (hi.X - 1), hi.Y - 2.2, 0), V3(0.35, 0.5, 6.4), rgb(64, 66, 72), METAL)
		for i = -2, 2 do rod(k, V3(s * (hi.X - 1) - 0.2, hi.Y - 1.9, i * 1.35), V3(s * (hi.X - 1) + 0.2, hi.Y - 1.9, i * 1.35), 0.95, BLACK, M.Rubber) end
		box(k, CF(s * hi.X / 2, hi.Y - 0.9, 0), V3(hi.X * 0.9, 0.22, 0.95), SNOW, SNOWY)
	end
	for i = 0, 5 do box(k, CF(1.15, hi.Y * (0.3 + i * 0.11), 0), V3(0.5, 0.1, 0.9), rgb(80, 82, 88), METAL) end
end
local function chair(k: Kit, infos: { Info }, lo: Vector3)
	local metal, seat = rgb(96, 100, 108), paint(infos, "Leather", 1, rgb(37, 48, 65))
	rod(k, V3(0, 0.1, 0), V3(0, lo.Y + 4.4, 0.5), 0.2, metal, METAL)
	rod(k, V3(-3.3, lo.Y + 4.4, 0.5), V3(3.3, lo.Y + 4.4, 0.5), 0.2, metal, METAL)
	for s = -1, 1, 2 do rod(k, V3(s * 3.3, lo.Y + 4.4, 0.5), V3(s * 3.3, lo.Y + 1.3, 0.3), 0.18, metal, METAL) end
	box(k, CF(0, lo.Y + 1.5, -0.5), V3(6.5, 0.3, 1.7), seat, M.Leather)
	box(k, CF(0, lo.Y + 2.6, 0.35) * ANG(0.14, 0, 0), V3(6.5, 1.8, 0.25), seat, M.Leather)
	box(k, CF(0, lo.Y + 1.72, -0.4), V3(6.2, 0.14, 1.4), SNOW, SNOWY)
	rod(k, V3(-3.2, lo.Y + 2.7, -1.4), V3(3.2, lo.Y + 2.7, -1.4), 0.14, metal, METAL)
	rod(k, V3(0, lo.Y + 0.4, -1.5), V3(0, lo.Y + 2.7, -1.4), 0.12, metal, METAL)
end
local function gondola(k: Kit, infos: { Info }, lo: Vector3, hi: Vector3)
	local red, glass = paint(infos, "SmoothPlastic", 1, rgb(164, 28, 35)), rgb(58, 76, 92)
	local h, w, d, y = 7, hi.X * 1.84, hi.Z * 1.84, lo.Y + 0.2
	rod(k, V3(0, 0.2, 0), V3(0, lo.Y + h, 0), 0.34, rgb(80, 84, 90), METAL)
	box(k, CF(0, y + 1.3, 0), V3(w, 2.2, d), red)
	box(k, CF(0, y + 3.9, 0), V3(w * 0.96, 3.1, d * 0.96), glass, M.Glass).Reflectance = 0.2
	for sx = -1, 1, 2 do for sz = -1, 1, 2 do box(k, CF(sx * w * 0.47, y + 3.9, sz * d * 0.47), V3(0.4, 3.2, 0.4), red) end end
	box(k, CF(0, y + 5.7, 0), V3(w, 0.7, d), red)
	box(k, CF(0, y + 6.2, 0), V3(w * 0.96, 0.4, d * 0.96), SNOW, SNOWY)
	box(k, CF(w * 0.52, y + 2.2, 0), V3(0.12, 2.6, d * 0.7), rgb(200, 202, 206), METAL) -- ski rack
end
local function house(k: Kit, lo: Vector3, hi: Vector3, floors: number)
	-- timber on stone, a steep roof under deep snow, warm windows
	local w, d, mid = hi.X * 0.8, (hi.Z - lo.Z) * 0.36, (hi.Z + lo.Z) / 2
	local walls = hi.Y * (if floors > 1 then 0.42 else 0.4)
	local timber, dark = rgb(104, 72, 48), rgb(66, 46, 34)
	box(k, CF(0, (lo.Y + 3) / 2, mid), V3(w * 2 + 1, 3 - lo.Y, d * 2 + 1), rgb(112, 108, 104), M.Cobblestone)
	box(k, CF(0, 3 + (walls - 3) / 2, mid), V3(w * 2, walls - 3, d * 2), timber, M.WoodPlanks)
	local tall, run = hi.Y * 0.88 - walls, w + 3
	for s = -1, 1, 2 do
		-- gable ends
		wedge(k, CF(s * w / 2, walls + tall * (w / run) / 2, mid) * ANG(0, s * -pi / 2, 0), V3(d * 2, tall * (w / run), w), timber, M.WoodPlanks)
		local a = math.atan2(tall, run)
		local f = CF(s * run / 2, walls + tall * (w / run) - tall / 2, mid) * ANG(0, 0, -s * a)
		local len = math.sqrt(tall * tall + run * run) + 0.6
		box(k, f * CF(0, 0.3, 0), V3(len, 0.6, d * 2 + 5), dark, WOOD)
		box(k, f * CF(-s * 0.2, 1.15, 0), V3(len * 0.98, 1.2, d * 2 + 4.6), SNOW, SNOWY)
	end
	for fl = 0, floors - 1 do
		local y = 5.6 + fl * 6.2
		if y > walls - 1.5 then break end
		for _, sz in { -1, 1 } do
			for i = -2, 2 do
				if fl == 0 and i == 0 and sz < 0 then
					box(k, CF(0, 4.6, mid + sz * d), V3(3.6, 6.4, 0.5), dark, WOOD)
				else
					box(k, CF(i * w * 0.36, y, mid + sz * d), V3(2.7, 2.9, 0.4), dark, WOOD)
					box(k, CF(i * w * 0.36, y, mid + sz * (d + 0.1)), V3(2.2, 2.4, 0.4), rgb(255, 206, 130), M.Neon)
				end
			end
		end
		if fl > 0 then
			box(k, CF(0, y - 2.6, mid - d - 1.6), V3(w * 1.9, 0.4, 3.4), dark, WOOD) -- balcony
			box(k, CF(0, y - 1.2, mid - d - 3.2), V3(w * 1.9, 0.3, 0.3), dark, WOOD)
			for i = -4, 4 do box(k, CF(i * w * 0.23, y - 1.8, mid - d - 3.2), V3(0.25, 1.4, 0.25), dark, WOOD) end
		end
	end
	for _, sz in { -1, 1 } do -- windows under the roof
		for i = -1, 1 do
			local y = walls + tall * (if i == 0 then 0.42 else 0.16)
			box(k, CF(i * w * 0.36, y, mid + sz * d), V3(2.7, 2.9, 0.4), dark, WOOD)
			box(k, CF(i * w * 0.36, y, mid + sz * (d + 0.1)), V3(2.2, 2.4, 0.4), rgb(255, 206, 130), M.Neon)
		end
	end
	box(k, CF(w * 0.45, hi.Y * 0.82, mid + d * 0.4), V3(3, hi.Y * 0.3, 3), rgb(112, 108, 104), M.Cobblestone)
	box(k, CF(w * 0.45, hi.Y * 0.98, mid + d * 0.4), V3(3.3, 0.7, 3.3), SNOW, SNOWY)
end
local function gate(k: Kit, lo: Vector3, hi: Vector3, c: Color3)
	for s = -1, 1, 2 do rod(k, V3(s * 2.3, lo.Y, 0), V3(s * 2.3, hi.Y, 0), 0.26, c) end
	box(k, CF(0, hi.Y - 2.2, 0), V3(4.6, 2.8, 0.08), c, CLOTH)
	box(k, CF(0, hi.Y - 2.2, 0), V3(4.6, 0.6, 0.1), Color3.new(1, 1, 1), CLOTH)
end

function Simple.make(name: string, infos: { Info }): { Template }?
	if #infos == 0 then return nil end
	local k: Kit = { list = {}, shadow = false }
	local lo, hi = bounds(infos)
	local kind = string.match(name, "^Tree_(%w+)")
	local farKind = string.match(name, "^TreeFar_(%w+)")
	local plain = string.gsub(name, "_Far$", "")
	if kind then
		if FIRS[kind] then fir(k, FIRS[kind], kind, lo, hi) elseif BARE[kind] then bare(k, BARE[kind], kind, lo, hi) end
		-- one tall shadow per tree is enough: trunk and the lowest blades
		for i = 1, math.min(#k.list, 9) do k.list[i].part.CastShadow = true end
	elseif farKind then
		far(k, farKind, lo, hi)
	elseif BODY[plain] then
		k.shadow = true
		BODY[plain](k)
	elseif string.match(plain, "^Helmet_") then
		k.shadow = true
		helmet(k, plain)
	elseif string.match(plain, "^Goggles_") then
		goggles(k)
	elseif string.match(plain, "^Ski_") or string.match(plain, "^Board_") then
		k.shadow = true
		gear(k, infos, hi, string.sub(plain, 1, 1) == "B")
	elseif string.match(plain, "^Rock_") then
		k.shadow = true
		rock(k, plain, infos, lo, hi)
	elseif string.match(plain, "^Kicker_") then kicker(k, lo, hi)
	elseif plain == "Rail" then rail(k, lo, hi)
	elseif plain == "LiftTower" then tower(k, lo, hi)
	elseif plain == "Chair" then chair(k, infos, lo)
	elseif plain == "Gondola" then gondola(k, infos, lo, hi)
	elseif plain == "Lodge" then house(k, lo, hi, 3)
	elseif plain == "Cabin" then house(k, lo, hi, 1)
	elseif plain == "GateRed" then gate(k, lo, hi, rgb(196, 34, 42))
	elseif plain == "GateBlue" then gate(k, lo, hi, rgb(28, 80, 184))
	end
	return if #k.list > 0 then k.list else nil
end

return Simple
