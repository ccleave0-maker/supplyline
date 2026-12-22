--!strict
-- The truck you see: Blender meshes, wheels, wipers of light in the dark, and every upgrade bolted on.
local RS = game:GetService("ReplicatedStorage")
local Shared = RS:WaitForChild("Shared")
local State, Spec, Config = require(Shared.State), require(Shared.TruckSpec), require(Shared.Config)
local MeshLib, View, Audio, Mood = require(script.Parent.MeshLib), require(script.Parent.View), require(script.Parent.Audio), require(script.Parent.Mood)
local TruckView = {}

local folder: Folder
local wheels: { { p: BasePart, at: CFrame, front: boolean } } = {}
local hub: BasePart, rearDoor: BasePart, broken: BasePart, sideDoor: BasePart, steps: BasePart
local glass: BasePart, lens: BasePart
local heads: { SpotLight } = {}
local barrels: BasePart?, shield: BasePart?, arc: PointLight?, spinB, rate = nil, nil, nil, 0, 0
TruckView.fired = -9 -- os.clock() of the last minigun round, anyone's
local high: Light
local beams: { Beam } = {}
local extras: { [string]: { Instance } } = {}
local spin, steerShow, rearK, sideK, clock = 0, 0, 0, 0, 0
TruckView.turret = nil :: BasePart?
TruckView.turretAim = CFrame.identity
TruckView.attack = nil :: string? -- "rear" / "hood" while it tears at the truck

local function anchor(cf: CFrame, name: string?): BasePart
	local p = Instance.new("Part")
	p.Name = name or "Light"
	p.Anchored, p.CanCollide, p.CanQuery, p.CanTouch, p.CastShadow = true, false, false, false, false
	p.Transparency, p.Size, p.CFrame = 1, Vector3.new(0.2, 0.2, 0.2), cf
	p.Parent = folder
	return p
end
TruckView.anchor = anchor
local rearLights: { SpotLight } = {}
local function spot(cf: CFrame, range: number, angle: number, power: number, color: Color3, shadows: boolean): SpotLight
	local l = Instance.new("SpotLight")
	l.Face, l.Range, l.Angle, l.Brightness, l.Color, l.Shadows = Enum.NormalId.Front, range, angle, power, color, shadows
	l.Parent = anchor(cf)
	return l
end
-- a soft visible cone in the damp air
local function cone(from: CFrame, length: number, w0: number, w1: number, power: number): Beam
	local a = anchor(from)
	local a0, a1 = Instance.new("Attachment"), Instance.new("Attachment")
	a0.Parent, a1.Parent = a, a
	a1.Position = Vector3.new(0, 0, -length)
	local b = Instance.new("Beam")
	b.Attachment0, b.Attachment1, b.Width0, b.Width1, b.FaceCamera, b.Segments = a0, a1, w0, w1, true, 12
	b.LightEmission, b.LightInfluence, b.Color = 1, 0, ColorSequence.new(Color3.fromRGB(255, 236, 200))
	b.Transparency = NumberSequence.new({ NumberSequenceKeypoint.new(0, 1 - power), NumberSequenceKeypoint.new(0.25, 1 - power * 0.45), NumberSequenceKeypoint.new(1, 1) })
	b.Parent = a
	return b
end

local HEAD, POOL = 4.4, 1.7 -- fresh snow throws most of the light back, so the lamps are turned down for it
local WARM, WHITE = Color3.fromRGB(255, 226, 178), Color3.fromRGB(226, 236, 255)

local function wheelsAt(zs: { number }, front: number?)
	for i, z in zs do
		for side = -1, 1, 2 do
			local at = CFrame.new(side * Spec.wheelX, Spec.wheelR, z) * CFrame.Angles(0, if side < 0 then math.pi else 0, 0)
			table.insert(wheels, { p = MeshLib.new("truck_wheel", at, folder), at = at, front = i == front })
		end
	end
end

-- a ceiling lamp and the light it gives
local function ceiling(at: Vector3): (BasePart, BasePart)
	local bulb = anchor(CFrame.new(at - Vector3.new(0, 1.7, 0)))
	local l = Instance.new("PointLight")
	l.Range, l.Brightness, l.Color, l.Shadows = 26, 1.9, Color3.fromRGB(255, 200, 136), true
	l.Parent = bulb
	return MeshLib.new("lamp", CFrame.new(at), folder), bulb
end
local fire: PointLight? = nil

local build: { [string]: (add: (Instance) -> ()) -> () } = {
	lamps = function(add)
		for _, z in { 3, 25 } do
			local lamp, bulb = ceiling(Vector3.new(0, 13.8, z))
			add(lamp)
			add(bulb)
		end
	end,
	hatch = function(add) add(MeshLib.new("hatch", Spec.hatch, folder)) end,
	stove = function(add)
		local at = Spec.stove
		add(MeshLib.new("stove", at, folder))
		add(MeshLib.new("stove_fire", at, folder))
		local glow = anchor(CFrame.new(Spec.stove.Position + Vector3.new(1.6, 1.8, 0)))
		local l = Instance.new("PointLight")
		l.Color, l.Range, l.Brightness = Color3.fromRGB(255, 130, 54), 12, 1
		l.Parent = glow
		fire = l
		add(glow)
	end,
	lightbar = function(add)
		add(MeshLib.new("lightbar", Spec.lightbar, folder))
		local ln = MeshLib.new("lightbar_lens", Spec.lightbar, folder)
		ln.Material = Enum.Material.Neon
		add(ln)
		add(spot(Spec.lightbar * CFrame.Angles(-0.1, 0, 0), 120, 100, 5, WHITE, false).Parent :: Instance)
		add(spot(CFrame.new(0, 24, -105) * CFrame.Angles(-0.12, 0, 0), 120, 110, 3.4, WHITE, false).Parent :: Instance)
		add(spot(CFrame.new(0, 26, -205) * CFrame.Angles(-0.12, 0, 0), 120, 110, 2.6, WHITE, false).Parent :: Instance)
		add(cone(Spec.lightbar, 80, 7, 60, 0.035).Parent :: Instance)
	end,
	sidelight = function(add)
		for _, cf in Spec.sideFloods do
			add(MeshLib.new("flood", cf, folder))
			local ln = MeshLib.new("flood_lens", cf, folder)
			ln.Material = Enum.Material.Neon
			add(ln)
			add(spot(cf, 95, 105, 3, WHITE, false).Parent :: Instance)
		end
	end,
	rearlight = function(add)
		for i, cf in Spec.rearFloods do
			add(MeshLib.new("flood", cf, folder))
			local ln = MeshLib.new("flood_lens", cf, folder)
			ln.Material = Enum.Material.Neon
			add(ln)
			local l = spot(cf, 120, 80, 4, WHITE, i == 1)
			table.insert(rearLights, l)
			add(l.Parent :: Instance)
		end
	end,
	armor = function(add) add(MeshLib.new("armor", Spec.armor, folder)) end,
	plow = function(add) add(MeshLib.new("plow", Spec.plow, folder)) end,
	cage = function(add) add(MeshLib.new("cage", Spec.cage, folder)) end,
	shock = function(add)
		add(MeshLib.new("shockdoor", Spec.shockdoor, folder))
		local a = anchor(CFrame.new(0, 8.5, 42.5))
		local l = Instance.new("PointLight")
		l.Color, l.Range, l.Brightness = Color3.fromRGB(150, 200, 255), 10, 0.25
		l.Parent = a
		arc = l
		add(a)
	end,
	halogen = function(add) for _, at in Spec.headlights do add(cone(CFrame.new(at) * CFrame.Angles(-0.045, 0, 0), 95, 0.9, 30, 0.045).Parent :: Instance) end end,
	magnet = function(add) add(MeshLib.new("magnet", Spec.magnet, folder)) end,
	decklight = function(add)
		for i, cf in Spec.deckFloods do
			add(MeshLib.new("flood", cf, folder))
			local ln = MeshLib.new("flood_lens", cf, folder)
			ln.Material = Enum.Material.Neon
			add(ln)
			add(spot(cf, 120, 85, 4, WHITE, i == 1).Parent :: Instance)
		end
	end,
	shield = function(add)
		local g = MeshLib.new("gun_shield", Spec.turretPivot, folder)
		shield = g
		add(g)
	end,
	trailer = function(add)
		add(MeshLib.new("trailer_open", Spec.open, folder))
		wheelsAt(Spec.openAxles)
	end,
	turret = function(add)
		add(MeshLib.new("turret_base", Spec.turret, folder))
		local g = MeshLib.new("turret_gun", Spec.turretPivot * CFrame.Angles(0, math.pi, 0), folder)
		TruckView.turret = g
		add(g)
		local b = MeshLib.new("turret_barrels", Spec.turretPivot, folder)
		barrels = b
		add(b)
	end,
}

local cab: BasePart? = nil
function TruckView.repaint()
	if not folder then return end
	if cab then cab:Destroy() end
	local id = State.get("Paint") or "red"
	local s = Config.StyleById[id]
	cab = MeshLib.paint("truck_cab", id, s and s.color, CFrame.identity, folder)
end
function TruckView.start()
	TruckView.stop()
	folder = Instance.new("Folder")
	folder.Name = "TruckMeshes"
	folder.Parent = workspace
	TruckView.repaint()
	for _, n in { "trailer_box", "trailer_int" } do MeshLib.new(n, CFrame.identity, folder) end
	glass = MeshLib.new("truck_glass", CFrame.identity, folder)
	lens = MeshLib.new("truck_lens", CFrame.identity, folder)
	hub = MeshLib.new("truck_wheelhub", Spec.hub, folder)
	MeshLib.new("bench", Spec.bench, folder)
	rearDoor, broken = MeshLib.new("door_rear", Spec.rearDoor, folder), MeshLib.new("door_broken", Spec.rearDoor + Vector3.new(0, -500, 0), folder)
	sideDoor = MeshLib.new("door_side", Spec.sideDoor, folder)
	steps = MeshLib.new("steps", Spec.sideStep + Vector3.new(0, -500, 0), folder)
	wheelsAt(Spec.axles, 1)
	heads = {}
	for _, at in Spec.headlights do
		local cf = CFrame.new(at) * CFrame.Angles(-0.045, 0, 0)
		table.insert(heads, spot(cf, 120, 62, HEAD, WARM, true))
		table.insert(beams, cone(cf, 62, 0.9, 24, 0.05))
	end
	-- the pool of light further down the road, past the 120 stud limit of one lamp
	table.insert(heads, spot(CFrame.new(0, 13, -92) * CFrame.Angles(-0.16, 0, 0), 120, 82, POOL, WARM, false))
	high = spot(CFrame.new(0, 18, -180) * CFrame.Angles(-0.14, 0, 0), 120, 80, 0, WARM, false)
	-- tail lamps and a breath of light on the dash and over the bench
	for x = -1, 1, 2 do
		local t = anchor(CFrame.new(x * 4.4, 4, 40.9))
		local l = Instance.new("PointLight")
		l.Name, l.Color, l.Range, l.Brightness = "Tail", Color3.fromRGB(255, 20, 10), 11, 0.9
		l.Parent = t
	end
	-- the inside is lit from the first metre: a dome lamp in the cab, two in the trailer
	for _, at in Spec.lamps do ceiling(at) end
	local dome = anchor(CFrame.new(Spec.dome))
	local d = Instance.new("PointLight")
	d.Color, d.Range, d.Brightness = Color3.fromRGB(255, 214, 160), 13, 1
	d.Parent = dome
	local dash = anchor(CFrame.new(-1.8, 9.2, -10.2))
	local l = Instance.new("PointLight")
	l.Color, l.Range, l.Brightness = Color3.fromRGB(120, 210, 160), 6, 0.35
	l.Parent = dash
	local pilot = anchor(CFrame.new(3.4, 9.6, 11))
	local b = Instance.new("PointLight")
	b.Color, b.Range, b.Brightness = Color3.fromRGB(255, 120, 50), 9, 0.3
	b.Parent = pilot
	for id in build do if State.has(id) then TruckView.upgrade(id) end end
end

function TruckView.upgrade(id: string)
	local f = build[id]
	if not folder or not f or extras[id] then return end
	local got = {}
	extras[id] = got
	f(function(i) table.insert(got, i) end)
end

function TruckView.stop()
	if folder then folder:Destroy() end
	table.clear(wheels)
	table.clear(beams)
	table.clear(extras)
	table.clear(rearLights)
	TruckView.turret, barrels, shield, arc, cab, fire = nil, nil, nil, nil, nil, nil
end
function TruckView.zap()
	if arc then arc.Brightness, arc.Range = 9, 40 end
end

function TruckView.step(dt: number)
	for _, l in rearLights do l.Brightness = if State.has("turret") then 0.8 else 4 end -- they shine on the gunner's back and turn the gun plates white
	if not folder or not folder.Parent then return end
	clock += dt
	local pose = View.pose
	for id in build do
		if State.has(id) and not extras[id] then TruckView.upgrade(id) end
	end
	spin = (spin - pose.v * dt / Spec.wheelR) % (2 * math.pi)
	steerShow += (pose.steer - steerShow) * math.min(1, dt * 12)
	for _, w in wheels do
		local flip = w.at.LookVector.Z > 0
		w.p.CFrame = w.at * CFrame.Angles(0, if w.front then -steerShow else 0, 0) * CFrame.Angles(if flip then -spin else spin, 0, 0) * CFrame.new(MeshLib.center("truck_wheel"))
	end
	hub.CFrame = Spec.hub * CFrame.Angles(0, 0, -steerShow * 7) * CFrame.new(MeshLib.center("truck_wheelhub"))
	-- doors
	local gone = State.num("Door") <= 0
	local shake = if TruckView.attack == "rear" then CFrame.Angles(math.noise(clock * 19) * 0.09, math.noise(clock * 23, 4) * 0.05, 0) else CFrame.identity
	rearK += ((if State.get("RearOpen") then 1 else 0) - rearK) * math.min(1, dt * 5)
	rearDoor.CFrame = if gone then CFrame.new(0, -900, 0) else Spec.rearDoor:Lerp(Spec.rearDoorOpen, rearK) * shake * CFrame.new(MeshLib.center("door_rear"))
	broken.CFrame = if gone then Spec.rearDoor * shake * CFrame.new(MeshLib.center("door_broken")) else CFrame.new(0, -900, 0)
	sideK += ((if State.get("SideOpen") then 1 else 0) - sideK) * math.min(1, dt * 5)
	sideDoor.CFrame = Spec.sideDoor:Lerp(Spec.sideDoorOpen, sideK) * CFrame.new(MeshLib.center("door_side"))
	steps.CFrame = if sideK > 0.4 then Spec.sideStep * CFrame.new(MeshLib.center("steps")) else CFrame.new(0, -900, 0)
	local cracked = 1 - State.num("Glass") / Config.Truck.glass
	glass.Transparency = if State.num("Glass") <= 0 then 1 else 0.86 - cracked * 0.45
	glass.Color = Color3.fromRGB(205, 220, 225):Lerp(Color3.fromRGB(235, 235, 235), cracked)
	-- lights sag and flicker when it is on the truck
	local flick = if TruckView.attack and math.noise(clock * 9, 3.3) > 0.12 then 0.25 else 1
	local on = View.started
	local hot = State.has("halogen")
	for i, h in heads do
		h.Brightness = (if not on then 0 elseif i < 3 then HEAD else POOL) * flick * (if hot then 1.55 else 1)
		h.Color = if hot then WHITE else WARM
	end
	if fire then fire.Brightness = 1 + math.noise(clock * 6, 2.2) * 0.7 end
	if arc then
		arc.Brightness += (0.25 + math.noise(clock * 14) * 0.2 - arc.Brightness) * math.min(1, dt * 7)
		arc.Range += (10 - arc.Range) * math.min(1, dt * 7)
	end
	high.Brightness = if on and State.get("High") then 1.6 * flick else 0
	lens.Material = if on then Enum.Material.Neon else Enum.Material.SmoothPlastic
	for _, b in beams do b.Enabled = on and flick == 1 and Mood.light < 0.6 end
	-- turret follows its gunner
	local g = TruckView.turret
	if g then
		local at = Spec.turretPivot * CFrame.Angles(0, math.pi, 0) * TruckView.turretAim
		local hot = os.clock() - TruckView.fired < 0.16
		rate += ((if hot then 34 else 0) - rate) * math.min(1, dt * (if hot then 9 else 2.2))
		spinB = (spinB + rate * dt) % (2 * math.pi)
		g.CFrame = at * CFrame.new(MeshLib.center("turret_gun"))
		if barrels then barrels.CFrame = at * CFrame.new(0, 0, -1.05) * CFrame.Angles(0, 0, spinB) * CFrame.new(MeshLib.center("turret_barrels")) end
		if shield then shield.CFrame = at * CFrame.new(MeshLib.center("gun_shield")) end
		Audio.loop("minigun", if hot then 1 else 0, 1, g, 14)
	end
	-- engine and road
	local v = math.abs(pose.v)
	if on then
		Audio.loop("engine_idle", math.clamp(1 - v / 22, 0, 1), 0.95 + View.throttle * 0.15)
		local gear = (v % 20) / 20
		Audio.loop("engine_drive", math.clamp(v / 12, 0, 1) * (0.55 + math.max(0, View.throttle) * 0.45), 0.72 + v / 82 * 0.35 + gear * 0.22)
		Audio.loop("road_rumble", math.clamp(v / 55, 0, 1), 0.7 + v / 160)
	end
end

return TruckView
