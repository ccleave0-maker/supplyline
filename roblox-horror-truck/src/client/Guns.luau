--!strict
-- Hands: guns, flashlight, reloads, the mounted gun, and what other players are holding.
local Players, RS, UIS = game:GetService("Players"), game:GetService("ReplicatedStorage"), game:GetService("UserInputService")
local Shared = RS:WaitForChild("Shared")
local Config, State, Net, Spec = require(Shared.Config), require(Shared.State), require(Shared.Net), require(Shared.TruckSpec)
local MeshLib, View, Creatures, TruckView, Audio, Mood = require(script.Parent.MeshLib), require(script.Parent.View), require(script.Parent.Creatures), require(script.Parent.TruckView), require(script.Parent.Audio), require(script.Parent.Mood)
local Guns = { busy = false, firing = false, onHit = nil :: ((boolean) -> ())?, gun = "pistol" }
local me = Players.LocalPlayer
local folder: Folder
local models: { [string]: BasePart } = {}
local torch: BasePart, torchLight: SpotLight, flash: BasePart, flashLight: PointLight, tube: BasePart
local HIDE = CFrame.new(0, -9000, 0)
local MUZZLE = { pistol = Vector3.new(0, 0.28, -0.85), shotgun = Vector3.new(0, 0.24, -3.1), rifle = Vector3.new(0, 0.22, -3.6), smg = Vector3.new(0, 0.22, -2.8), flaregun = Vector3.new(0, 0.16, -1), turret = Vector3.new(0, 0.1, -5) }
local HOLD = { flaregun = Vector3.new(0.62, -0.76, -1.45), pistol = Vector3.new(0.62, -0.78, -1.5), shotgun = Vector3.new(0.66, -0.82, -1.15), rifle = Vector3.new(0.62, -0.84, -1.2), smg = Vector3.new(0.66, -0.86, -1.3) }
local nextShot, reloadEnd, kick, sway, bobT, aimLag = 0, 0, 0, Vector2.zero, 0, CFrame.identity
local shots: { [string]: number } = {} -- bullets fired but not yet confirmed by the server
local lastCam = CFrame.identity
local tracers: { { p: BasePart, t: number } } = {}
local others: { [Player]: { gun: BasePart?, name: string?, light: BasePart?, pitch: number } } = {}

local function beam(p: Player): Color3
	local s = Config.StyleById[p:GetAttribute("TorchOn") or "white"]
	return s and s.color or Color3.fromRGB(255, 240, 214)
end

function Guns.start()
	Guns.stop()
	folder = Instance.new("Folder")
	folder.Name = "Hands"
	folder.Parent = workspace
	for id, g in Config.Guns do
		if id ~= "turret" then
			local p = MeshLib.new(g.mesh, HIDE, folder)
			p.CastShadow = false
			models[id] = p
		end
	end
	tube = MeshLib.new("flashlight", HIDE, folder)
	tube.CastShadow = false
	local function holder(): BasePart
		local p = Instance.new("Part")
		p.Anchored, p.CanCollide, p.CanQuery, p.CanTouch, p.Transparency, p.Size, p.CFrame = true, false, false, false, 1, Vector3.one * 0.1, HIDE
		p.Parent = folder
		return p
	end
	torch, flash = holder(), holder()
	torchLight = Instance.new("SpotLight")
	torchLight.Face, torchLight.Range, torchLight.Angle, torchLight.Brightness, torchLight.Shadows = Enum.NormalId.Front, 85, 44, 4.5, true
	torchLight.Color = Color3.fromRGB(255, 240, 214)
	torchLight.Parent = torch
	flashLight = Instance.new("PointLight")
	flashLight.Range, flashLight.Brightness, flashLight.Color = 34, 0, Color3.fromRGB(255, 196, 120)
	flashLight.Parent = flash
	table.clear(shots)
	Guns.gun = "pistol"
end
function Guns.stop()
	if folder then folder:Destroy() end
	table.clear(models)
	table.clear(others)
	table.clear(tracers)
end

function Guns.current(): string return if me:GetAttribute("Turret") then "turret" else Guns.gun end
function Guns.mag(): number
	local g = Guns.current()
	return math.max(0, (me:GetAttribute("Mag_" .. g) or 0) - (shots[g] or 0))
end
function Guns.reloading(): boolean return os.clock() < reloadEnd end
for id in Config.Guns do
	me:GetAttributeChangedSignal("Mag_" .. id):Connect(function() shots[id] = math.max(0, (shots[id] or 0) - 1); if (me:GetAttribute("Mag_" .. id) or 0) >= Config.magOf(id, State.has("belt")) then shots[id] = 0 end end)
end

function Guns.owned(): { string } return string.split(me:GetAttribute("Guns") or "pistol", ",") end
function Guns.select(i: number)
	local g = Guns.owned()[i]
	if g and g ~= Guns.gun then
		Guns.gun = g
		reloadEnd = 0
		kick = -4
		Net.Action:FireServer("gun", g)
		Audio.play("click")
	end
end
function Guns.cycle(d: number)
	local l = Guns.owned()
	local i = table.find(l, Guns.gun) or 1
	Guns.select((i - 1 + d) % #l + 1)
end
function Guns.reload()
	local g = Guns.current()
	local d = Config.Guns[g]
	if Guns.reloading() or Guns.mag() >= Config.magOf(g, State.has("belt")) then return end
	if d.ammo > 0 and State.num("Ammo") < d.ammo then return end
	reloadEnd = os.clock() + d.reload
	shots[g] = 0
	Net.Action:FireServer("reload", g)
	Audio.play("reload")
end
function Guns.torch()
	local on = me:GetAttribute("Light")
	if on ~= nil then Net.Action:FireServer("light", not on); Audio.play("click") end
end

local function free(): boolean
	local c = me.Character
	local h = c and c:FindFirstChildOfClass("Humanoid")
	if not h or h.Health <= 0 or View.cinematic or Guns.busy or View.driving or me:GetAttribute("Can") then return false end
	return not (me:GetAttribute("Grabbed"))
end
Guns.free = free

local function tracer(from: Vector3, to: Vector3)
	local d = (to - from).Magnitude
	if d < 4 then return end
	local p = Instance.new("Part")
	p.Anchored, p.CanCollide, p.CanQuery, p.CanTouch, p.CastShadow = true, false, false, false, false
	p.Material, p.Color, p.Transparency = Enum.Material.Neon, Color3.fromRGB(255, 214, 150), 0.35
	p.Size = Vector3.new(0.05, 0.05, d)
	p.CFrame = CFrame.lookAt(from, to) * CFrame.new(0, 0, -d / 2)
	p.Parent = folder
	table.insert(tracers, { p = p, t = 0.045 })
end
Guns.tracer = tracer
local function splat(at: Vector3)
	local a = Instance.new("Attachment")
	a.WorldPosition = at
	a.Parent = workspace.Terrain
	local e = Instance.new("ParticleEmitter")
	e.Color, e.LightInfluence = ColorSequence.new(Color3.fromRGB(70, 8, 8)), 0.7
	e.Size, e.Lifetime, e.Speed, e.SpreadAngle, e.Acceleration = NumberSequence.new(0.35, 0.05), NumberRange.new(0.25, 0.5), NumberRange.new(6, 14), Vector2.new(60, 60), Vector3.new(0, -40, 0)
	e.Enabled = false
	e.Parent = a
	e:Emit(9)
	game:GetService("Debris"):AddItem(a, 1)
end
Guns.splat = splat

-- a flare burns where it lands and shows everything around it
local function flareAt(at: Vector3)
	local a = Instance.new("Attachment")
	a.WorldPosition = at
	a.Parent = workspace.Terrain
	local l = Instance.new("PointLight")
	l.Range, l.Brightness, l.Color = 60, 4, Color3.fromRGB(255, 70, 40)
	l.Parent = a
	local e = Instance.new("ParticleEmitter")
	e.Color, e.LightEmission, e.LightInfluence, e.Rate = ColorSequence.new(Color3.fromRGB(255, 150, 90), Color3.fromRGB(255, 40, 20)), 1, 0, 60
	e.Size, e.Lifetime, e.Speed, e.SpreadAngle = NumberSequence.new(0.5, 0), NumberRange.new(0.2, 0.7), NumberRange.new(4, 14), Vector2.new(180, 180)
	e.Parent = a
	game:GetService("Debris"):AddItem(a, 3)
end

local ray = RaycastParams.new()
ray.FilterType = Enum.RaycastFilterType.Exclude
local function wall(from: Vector3, dir: Vector3, range: number): number
	local skip: { Instance } = { folder }
	for _, p in Players:GetPlayers() do if p.Character then table.insert(skip, p.Character) end end
	ray.FilterDescendantsInstances = skip
	local r = workspace:Raycast(from, dir * range, ray)
	return if r then r.Distance else range
end

local function fire()
	local id = Guns.current()
	local g = Config.Guns[id]
	if os.clock() < nextShot or Guns.reloading() then return end
	if Guns.mag() < 1 then
		nextShot = os.clock() + 0.3
		Audio.play("click")
		Guns.reload()
		return
	end
	nextShot = os.clock() + g.rate
	shots[id] = (shots[id] or 0) + 1
	local cf = workspace.CurrentCamera.CFrame
	local targets = Creatures.targets()
	local tally: { [string]: { any } } = {}
	local muzzle = flash.Position
	for _ = 1, g.pellets do
		local a, r = math.random() * 6.283, math.sqrt(math.random()) * math.rad(g.spread)
		local dir = (cf * CFrame.Angles(math.sin(a) * r, math.cos(a) * r, 0)).LookVector
		local far = wall(cf.Position, dir, g.range)
		local best = nil
		for _, t in targets do
			local d = t.at - cf.Position
			local along = d:Dot(dir)
			if along > 0 and along - t.r < far and (d - dir * along).Magnitude < t.r then
				far = math.max(0.5, along - t.r * 0.5)
				best = t
			end
		end
		tracer(muzzle, cf.Position + dir * far)
		if best then
			splat(cf.Position + dir * far)
			local key = best.id .. tostring(best.crit)
			local e = tally[key]
			if e then e[2] += 1 else tally[key] = { best.id, 1, best.crit } end
		end
	end
	local hits = {}
	for _, h in tally do table.insert(hits, h) end
	Net.Shoot:FireServer(id, cf.LookVector, hits)
	kick = math.min(kick + g.kick, 12)
	View.kick(0.18 + g.kick * 0.06)
	flashLight.Brightness = 6
	Mood.flash = 1
	if id == "turret" then TruckView.fired = os.clock() else Audio.play(g.sound, nil, 1) end
	if id == "flaregun" then flareAt(cf.Position + cf.LookVector * math.min(wall(cf.Position, cf.LookVector, 60), 60)) end
	if not g.auto then Guns.firing = false end
end

function Guns.remoteShot(p: Player, id: string, dir: Vector3)
	local c = p.Character
	local head = c and c:FindFirstChild("Head") :: BasePart?
	if head and folder and folder.Parent then
		tracer(head.Position + dir * 3, head.Position + dir * 90)
		local a = Instance.new("Attachment")
		a.WorldPosition = head.Position + dir * 3
		a.Parent = workspace.Terrain
		local l = Instance.new("PointLight")
		l.Range, l.Brightness, l.Color = 26, 4, Color3.fromRGB(255, 196, 120)
		l.Parent = a
		game:GetService("Debris"):AddItem(a, 0.06)
		local g = Config.Guns[id]
		if id == "turret" then TruckView.fired = os.clock() elseif g then Audio.play(g.sound, head) end
		if id == "flaregun" then flareAt(head.Position + dir * 50) end
	end
end

local lookSent = 0
Net.Look.OnClientEvent:Connect(function(p, pitch)
	local o = others[p]
	if o then o.pitch = pitch end
end)

local function showOthers()
	for _, p in Players:GetPlayers() do
		if p == me then continue end
		local c = p.Character
		local head = c and c:FindFirstChild("Head") :: BasePart?
		local hand = c and (c:FindFirstChild("RightHand") or c:FindFirstChild("Right Arm")) :: BasePart?
		local o = others[p]
		if not o then o = { gun = nil, name = nil, light = nil, pitch = 0 }; others[p] = o end
		local id = p:GetAttribute("Gun") or "pistol"
		local alive = c ~= nil and head ~= nil and hand ~= nil and p:GetAttribute("Alive") == true
		if o.name ~= id then
			if o.gun then o.gun:Destroy() end
			o.gun, o.name = MeshLib.new(Config.Guns[id].mesh, HIDE, folder), id
		end
		if not o.light then
			local l = torch:Clone()
			local s = l:FindFirstChildOfClass("SpotLight")
			if s then s.Shadows, s.Enabled = false, true end
			l.Parent = folder
			o.light = l
		end
		local bulb = o.light:FindFirstChildOfClass("SpotLight")
		if bulb then bulb.Color = beam(p) end
		local gun, light = o.gun :: BasePart, o.light :: BasePart
		if alive and head and hand then
			local aim = CFrame.new(hand.Position) * (head.CFrame - head.Position) * CFrame.Angles(o.pitch, 0, 0)
			gun.CFrame = if p:GetAttribute("Can") or p:GetAttribute("Turret") then HIDE else aim * CFrame.new(0, 0.1, -0.2) * CFrame.new(MeshLib.center(Config.Guns[id].mesh))
			light.CFrame = if p:GetAttribute("Light") then CFrame.new(head.Position) * (head.CFrame - head.Position) * CFrame.Angles(o.pitch, 0, 0) * CFrame.new(0.5, 0, -1) else HIDE
		else
			gun.CFrame, light.CFrame = HIDE, HIDE
		end
	end
	for p, o in others do
		if not p.Parent then
			if o.gun then o.gun:Destroy() end
			if o.light then o.light:Destroy() end
			others[p] = nil
		end
	end
end

-- runs after the camera has moved
function Guns.step(dt: number)
	if not folder or not folder.Parent then return end
	local cam = workspace.CurrentCamera.CFrame
	local ok = free()
	local id = Guns.current()
	if ok and Guns.firing then fire() end
	kick += (0 - kick) * math.min(1, dt * 11)
	flashLight.Brightness = math.max(0, flashLight.Brightness - dt * 90)
	for i = #tracers, 1, -1 do
		local t = tracers[i]
		t.t -= dt
		if t.t <= 0 then t.p:Destroy(); table.remove(tracers, i) end
	end
	-- the view model trails the camera and bobs with your steps
	local turn = lastCam:ToObjectSpace(cam)
	lastCam = cam
	local look = turn.LookVector
	sway = sway:Lerp(Vector2.new(math.clamp(look.X * 3, -0.25, 0.25), math.clamp(look.Y * 3, -0.25, 0.25)), math.min(1, dt * 9))
	local c = me.Character
	local h = c and c:FindFirstChildOfClass("Humanoid")
	local walk = if h then h.MoveDirection.Magnitude * h.WalkSpeed else 0
	bobT += dt * walk * 0.62
	local bob = Vector3.new(math.sin(bobT) * 0.035, -math.abs(math.cos(bobT)) * 0.045, 0) * math.min(1, walk / 15)
	local down = if Guns.reloading() then math.sin(math.clamp(1 - (reloadEnd - os.clock()) / Config.Guns[id].reload, 0, 1) * math.pi) else 0
	for g, p in models do
		if ok and g == id then
			local at = cam * CFrame.new(HOLD[g] + bob + Vector3.new(-sway.X, -sway.Y - down * 0.55, math.max(0, kick) * 0.035)) * CFrame.Angles(math.rad(kick * 1.5) - down * 0.7, sway.X * 0.4, down * 0.4)
			p.CFrame = at * CFrame.new(MeshLib.center(Config.Guns[g].mesh))
			flash.CFrame = at * CFrame.new(MUZZLE[g])
		else
			p.CFrame = HIDE
		end
	end
	if id == "turret" and TruckView.turret then
		local base = Spec.turretPivot * CFrame.Angles(0, math.pi, 0)
		local x, y = base:ToObjectSpace(cam):ToOrientation()
		TruckView.turretAim = CFrame.Angles(0, math.clamp(y, -1.5, 1.5), 0) * CFrame.Angles(math.clamp(x, -0.5, 0.9), 0, 0) * CFrame.new(0, 0, math.max(0, kick) * 0.03)
		flash.CFrame = base * TruckView.turretAim * CFrame.new(MUZZLE.turret)
	end
	-- the torch lags your eyes a little, like a real arm
	local lit = me:GetAttribute("Light") == true and h ~= nil and h.Health > 0 and not View.cinematic and not (View.chase and View.driving)
	aimLag = aimLag:Lerp(cam, math.min(1, dt * 16))
	torch.CFrame = if lit then CFrame.new((cam * CFrame.new(0.45, -0.35, -0.6)).Position) * (aimLag - aimLag.Position) else HIDE
	torchLight.Enabled = lit
	torchLight.Color = beam(me)
	local strong = me:GetAttribute("Beam") == true
	torchLight.Range = if strong then 120 else 75
	torchLight.Brightness = if Creatures.near < 60 and math.noise(os.clock() * 11, 2.2) > 0.2 then 1.1 elseif strong then 7.5 else 4.5
	tube.CFrame = if lit and ok and id == "pistol" then torch.CFrame * CFrame.new(-1.15, -0.45, -0.7) * CFrame.new(MeshLib.center("flashlight")) else HIDE
	showOthers()
	lookSent += dt
	if lookSent > 0.12 then
		lookSent = 0
		Net.Look:FireServer((cam:ToOrientation()))
	end
end

-- raise the right arm of everyone holding a gun; must run after animations
game:GetService("RunService").PreSimulation:Connect(function()
	for p, o in others do
		local c = p.Character
		local arm = c and c:FindFirstChild("RightUpperArm")
		local j = arm and arm:FindFirstChild("RightShoulder")
		if j and j:IsA("Motor6D") and not p:GetAttribute("Can") and p:GetAttribute("Alive") then j.Transform = CFrame.Angles(math.pi / 2 + o.pitch, 0, 0) end
	end
end)

return Guns
