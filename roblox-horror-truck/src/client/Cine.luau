--!strict
-- Cutscenes: the start, the second grab, and the morning.
local Players, RS, RunService = game:GetService("Players"), game:GetService("ReplicatedStorage"), game:GetService("RunService")
local Shared = RS:WaitForChild("Shared")
local Config, Rig, Spec = require(Shared.Config), require(Shared.SkinRig), require(Shared.TruckSpec)
local MeshLib, View, Creatures, Hud, Audio, Mood, Drive = require(script.Parent.MeshLib), require(script.Parent.View), require(script.Parent.Creatures), require(script.Parent.Hud), require(script.Parent.Audio), require(script.Parent.Mood), require(script.Parent.Drive)
local Cine = {}
local me = Players.LocalPlayer
local token = 0

local function smooth(x: number): number x = math.clamp(x, 0, 1); return x * x * (3 - 2 * x) end

-- plays f(t, dt) every frame for `time` seconds; camera belongs to the scene when `take` is set
local function run(time: number, take: boolean, f: (number, number) -> ()): boolean
	token += 1
	local mine, t = token, 0
	if take then
		View.cinematic = true
		workspace.CurrentCamera.CameraType = Enum.CameraType.Scriptable
	end
	while t < time and token == mine do
		f(t, 0)
		t += RunService.RenderStepped:Wait()
	end
	if take and token == mine then View.cinematic = false end
	return token == mine
end

-- a cold light from the side for the outside shots, so the truck stands out against the black
local function rim(at: Vector3, power: number): Part
	local p = Instance.new("Part")
	p.Anchored, p.CanCollide, p.CanQuery, p.CanTouch, p.Transparency, p.Size, p.CFrame = true, false, false, false, 1, Vector3.one * 0.2, CFrame.new(at)
	p.Parent = workspace
	local l = Instance.new("PointLight")
	l.Color, l.Range, l.Brightness = Color3.fromRGB(150, 180, 230), 60, power
	l.Parent = p
	return p
end

function Cine.intro()
	Hud.show(false)
	View.started = false
	Hud.fade(1, 0)
	Hud.line("Two hundred and ten kilometres to the last gate.", 3.4, 28)
	task.wait(1.2)
	local lit, said, inside = false, false, false
	local cold: Part? = rim(Vector3.new(-30, 17, -34), 1.5)
	run(12.5, true, function(t)
		local cam = workspace.CurrentCamera
		if t > 6.6 and cold then cold:Destroy(); cold = nil end
		if t < 6.6 then
			local k = smooth(t / 6.6)
			cam.CFrame = CFrame.lookAt(Vector3.new(-26 + 16 * k, 3.2 + 2 * k, -62 + 14 * k), Vector3.new(0, 6.5, -14))
			cam.FieldOfView = 46
		else
			local k = smooth((t - 6.6) / 5.4)
			cam.CFrame = CFrame.lookAt(Vector3.new(1.2 - 1.6 * k, 9.6, 34 - 27 * k), Vector3.new(0, 8.6 + 0.6 * k, -20))
			cam.FieldOfView = 62
		end
		if t > 1.6 and not inside then inside = true; Hud.fade(0, 1.8) end
		if t > 3.2 and not lit then
			lit = true
			View.started = true
			View.kick(0.9)
			Audio.play("air_brake")
		end
		if t > 7.4 and not said then said = true; Hud.line("Fuel in the houses. Scrap for the bench. Do not stop for anything that calls your name.", 4, 21) end
	end)
	if cold then cold:Destroy() end
	View.started = true
	View.cinematic = false
	Hud.fade(0, 0.3)
	Hud.show(true)
end

-- a frozen copy of the victim that the scene can take apart
type Doll = { folder: Folder, body: { { p: BasePart, rel: CFrame } }, head: { { p: BasePart, rel: CFrame } }, neck: Vector3 }
local function doll(c: Model, parent: Instance): Doll?
	local root = c:FindFirstChild("HumanoidRootPart") :: BasePart?
	local head = c:FindFirstChild("Head") :: BasePart?
	if not root or not head then return nil end
	local d: Doll = { folder = parent :: Folder, body = {}, head = {}, neck = root.CFrame:PointToObjectSpace(head.Position - head.CFrame.UpVector * head.Size.Y * 0.5) }
	for _, p in c:GetDescendants() do
		if p:IsA("BasePart") and p ~= root and p.Transparency < 1 then
			local acc = p:FindFirstAncestorOfClass("Accessory")
			local onHead = p == head or (acc ~= nil and (p.Position - head.Position).Magnitude < 2.2)
			local q = p:Clone()
			for _, k in q:GetDescendants() do
				if k:IsA("JointInstance") or k:IsA("Constraint") or k:IsA("LuaSourceContainer") or k:IsA("WeldConstraint") or k:IsA("Attachment") or k:IsA("BillboardGui") then k:Destroy() end
			end
			q.Anchored, q.CanCollide, q.CanQuery, q.CanTouch, q.LocalTransparencyModifier = true, false, false, false, 0
			q.Parent = parent
			if onHead then table.insert(d.head, { p = q, rel = head.CFrame:ToObjectSpace(p.CFrame) }) else table.insert(d.body, { p = q, rel = root.CFrame:ToObjectSpace(p.CFrame) }) end
		end
	end
	return d
end

local function drip(at: Attachment, rate: number): ParticleEmitter
	local e = Instance.new("ParticleEmitter")
	e.Color, e.LightInfluence, e.Rate = ColorSequence.new(Color3.fromRGB(58, 5, 6)), 0.8, rate
	e.Size, e.Lifetime, e.Speed, e.SpreadAngle, e.Acceleration = NumberSequence.new(0.22, 0.06), NumberRange.new(0.4, 0.9), NumberRange.new(1, 4), Vector2.new(35, 35), Vector3.new(0, -32, 0)
	e.Parent = at
	return e
end

function Cine.execute(victim: Player)
	local c = victim.Character
	if not c then return end
	local folder = Instance.new("Folder")
	folder.Name = "Scene"
	folder.Parent = workspace
	local d = doll(c, folder)
	if not d then folder:Destroy(); return end
	local take = victim == me or me:GetAttribute("Alive") ~= true
	local at = Creatures.root
	-- flat footing for the scene, wherever it caught them
	local _, yaw = at:ToOrientation()
	-- caught in or on the truck: it drags them up onto the roof, where there is room to stand and be seen
	local onTruck = Spec.aboard(at.Position + Vector3.new(0, 4, 0), true) or math.abs(at.X) < 6 and at.Z > -30 and at.Z < 80 and at.Y > 0.9
	local base = if onTruck then CFrame.new(0, 14.25, 30) else CFrame.new(at.Position) * CFrame.Angles(0, yaw, 0)
	if take then Hud.fade(1, 0); task.delay(0.12, function() Hud.fade(0, 0.35) end) end
	Creatures.hidden = true
	local spine: { BasePart } = {}
	local gore = Config.GORE
	if gore then
		for i = 1, 19 do spine[i] = MeshLib.new("gore_vertebra", CFrame.new(0, -9000, 0), folder) end
	end
	local stumpA = MeshLib.new("gore_stump", CFrame.new(0, -9000, 0), folder)
	local stumpB = MeshLib.new("gore_stump", CFrame.new(0, -9000, 0), folder)
	local key = Instance.new("Part")
	key.Anchored, key.CanCollide, key.CanQuery, key.Transparency, key.Size = true, false, false, 1, Vector3.one * 0.2
	key.CFrame = base * CFrame.new(-7, 13, -19)
	key.Parent = folder
	local kl = Instance.new("PointLight")
	kl.Color, kl.Range, kl.Brightness, kl.Shadows = Color3.fromRGB(255, 176, 120), 34, 1.3, true
	kl.Parent = key
	local bleed: Attachment? = nil
	local wobble, ripped, roared, cut = 0, false, false, false
	local tail = Vector3.zero
	Audio.play("sw_breath", Creatures.voice())
	local PULL, OUT = 2.5, 4.3
	run(6.5, take, function(t)
		-- its body: hauls them up, sniffs, then braces and pulls
		local up = smooth(t / 1.3)
		local brace = smooth((t - 1.5) / 0.9)
		local pull = smooth((t - PULL) / (OUT - PULL))
		local after = smooth((t - OUT - 0.1) / 1)
		local strain = if t > 1.6 and t < OUT then math.sin(t * 47) * 0.05 * brace else 0
		local p = Rig.cling(t, 0)
		p.hipY = 8.6 + up * 2.2 + strain
		p.hipPitch, p.chestPitch = -0.1 + after * 0.35, -0.22 + brace * 0.12 + after * 0.25 + strain
		p.neckPitch, p.headPitch = 0.15 - after * 0.3, 0.1 - after * 0.35
		p.headYaw, p.headRoll = 0, math.sin(t * 1.4) * 0.3 * (1 - brace) + strain * 2
		p.jaw = 0.25 + brace * 0.35 + after * 0.6
		local hold = Vector3.new(-1.75, 5.3 + up * 1.6, -8.7) -- fist round the ribs
		local grip = Vector3.new(0.35 + pull * 0.35, 8.55 + up * 1.6 + pull * 5.6 + strain, -8.35 + pull * 0.5) -- palm over the skull
		p.handL, p.handR = hold, grip
		p.gripL, p.gripR = true, true
		p.handPitchL, p.handPitchR = 1.5, 1.45
		p.handRollL, p.handRollR = -math.pi / 2, math.pi
		Creatures.draw(base, p)
		-- the body hangs from the left fist
		wobble = math.sin(t * 6) * 0.05 * (1 - brace) + strain
		local slump = smooth((t - OUT) / 0.7)
		local body = base * CFrame.new(-0.2, 5.0 + up * 1.6 - slump * 0.5, -9.9) * CFrame.Angles(slump * 0.35, math.pi, wobble)
		for _, b in d.body do b.p.CFrame = body * b.rel end
		local neck = body * d.neck
		local lift = pull * 5.6
		local twist = CFrame.Angles(0, math.pi + strain * 3, 0) * CFrame.Angles(-0.1 - pull * 0.15, 0, strain * 2)
		local headCF = CFrame.new(neck) * CFrame.new(0, 0.62 + lift, 0) * (base - base.Position) * twist
		headCF += base:VectorToWorldSpace(Vector3.new(0.35, 0, 0.5) * pull)
		for _, h in d.head do h.p.CFrame = headCF * h.rel end
		if t > PULL and not ripped then
			ripped = true
			Audio.play("spine_rip", Creatures.voice())
			if take then View.kick(1.6) end
			local a = Instance.new("Attachment")
			a.Parent = d.body[1] and d.body[1].p or key
			a.WorldPosition = neck
			bleed = a
			if gore then drip(a, 46) end
		end
		if t > OUT + 0.1 and not roared then roared = true; Audio.play("sw_roar", Creatures.voice()); if take then View.kick(1.4) end end
		if not gore and t > PULL - 0.15 and not cut then cut = true; if take then Hud.fade(1, 0.05) end end
		if gore and ripped then
			local top = (headCF * CFrame.new(0, -0.62, 0)).Position
			stumpA.CFrame = CFrame.new(neck) * (body - body.Position) * CFrame.new(MeshLib.center("gore_stump"))
			stumpB.CFrame = CFrame.new(top) * (headCF - headCF.Position) * CFrame.Angles(math.pi, 0, 0) * CFrame.new(MeshLib.center("gore_stump"))
			-- the column runs from the skull down into the body until its end comes free, then it swings
			local GAP = 0.285
			local len = #spine * GAP
			local free = smooth((lift - len * 0.86) / 0.7)
			local hang = top + Vector3.new(math.sin(t * 5.2) * 0.9 * free, -len, math.cos(t * 4.1) * 0.5 * free)
			tail = if tail == Vector3.zero then hang else tail:Lerp(hang, 0.16)
			local bottom = top + (Vector3.new(neck.X, top.Y - len, neck.Z) - top):Lerp(tail - top, free)
			for i, v in spine do
				local k = (i - 0.5) / #spine
				local straight = top:Lerp(bottom, k)
				local bend = base.LookVector * (math.sin(k * math.pi) * (0.28 + 0.3 * free))
				local q = straight + bend
				local nk = math.min(1, k + 0.05)
				local nxt = top:Lerp(bottom, nk) + base.LookVector * (math.sin(nk * math.pi) * (0.28 + 0.3 * free))
				local inside = q.Y < neck.Y - 0.25 and free < 0.5
				v.CFrame = if inside then CFrame.new(0, -9000, 0) else CFrame.lookAt(q, nxt, base.LookVector) * CFrame.Angles(math.pi / 2, 0, 0) * CFrame.new(MeshLib.center("gore_vertebra"))
			end
		end
		if bleed then (bleed :: Attachment).WorldPosition = neck end
		-- hide the real one
		local real = victim.Character
		if real then for _, q in real:GetDescendants() do if q:IsA("BasePart") then q.LocalTransparencyModifier = 1 end end end
		if take then
			local cam = workspace.CurrentCamera
			local k = smooth(t / 6)
			local ang = -0.95 + k * 0.7
			local focus = base * Vector3.new(0, 9 + up * 1.4 + pull * 2.6, -8.4)
			local eye = base * CFrame.new(0, 0, -9) * CFrame.Angles(0, ang, 0) * Vector3.new(0, 7.2 + pull * 1.6, -13.5 + k * 2.5)
			cam.CFrame = CFrame.lookAt(eye, focus) * CFrame.Angles(math.noise(t * 3) * 0.02, math.noise(t * 3, 5) * 0.02, strain * 0.25)
			cam.FieldOfView = 54 - pull * 6
		end
		if take and t > 5.7 and not cut then cut = true; Hud.fade(1, 0.6) end
	end)
	Creatures.hidden = false
	folder:Destroy()
	if take then
		View.cinematic = false
		task.wait(0.5)
		Hud.fade(0, 1.2)
	end
end

function Cine.won()
	Hud.show(false)
	local cold = { rim(Vector3.new(34, 20, -14), 1.3), rim(Vector3.new(30, 22, 34), 1.1) }
	run(26, true, function(t)
		local cam = workspace.CurrentCamera
		local k = smooth(t / 24)
		cam.CFrame = CFrame.lookAt(Vector3.new(34 - 20 * k, 7 + 26 * k, -50 + 130 * k), Vector3.new(0, 9 + 4 * k, 10 - 60 * k))
		cam.FieldOfView = 52
		if t > 3 and t < 3.1 then Hud.line("YOU MADE IT", 5, 54) end
		if t > 10 and t < 10.1 then Hud.line("It does not cross into the light.", 5, 26) end
		if t > 17 and t < 17.1 then
			local names = {}
			for _, p in Players:GetPlayers() do table.insert(names, p.DisplayName .. (if p:GetAttribute("Alive") then "" else "  †")) end
			Hud.line(table.concat(names, "\n"), 7, 26)
		end
	end)
	Hud.fade(1, 1.5)
	task.wait(2)
	for _, p in cold do p:Destroy() end
	View.cinematic = false
end

function Cine.stop() token += 1; View.cinematic = false end
return Cine
