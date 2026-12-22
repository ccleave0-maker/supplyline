--!strict
-- Draws the Skinwalker, the eyeball horrors and the crawlers from the server's small updates.
local Players, RS = game:GetService("Players"), game:GetService("ReplicatedStorage")
local Shared = RS:WaitForChild("Shared")
local Rig, MRig, Geo, State, Spec, Road, Config = require(Shared.SkinRig), require(Shared.MonsterRig), require(Shared.Geo), require(Shared.State), require(Shared.TruckSpec), require(Shared.Road), require(Shared.Config)
local Net = require(Shared.Net)
local MeshLib, View, WorldView, Audio, TruckView = require(script.Parent.MeshLib), require(script.Parent.View), require(script.Parent.WorldView), require(script.Parent.Audio), require(script.Parent.TruckView)
local Creatures = { mode = "away", root = CFrame.new(0, -5000, 0), hidden = false, near = 1e9 }
local HIDE = CFrame.new(0, -9000, 0)
local KINDS = { "a", "b", "c" }

-- skinwalker -------------------------------------------------------------------
local skin: { [string]: BasePart } = {}
local voice: BasePart
local folder: Folder
local net = { mode = "away", ground = true, a = 0, b = 0, c = 0, yaw = 0, t = 0, at = 0 }
local cur = { s = 0, lat = 0, yaw = 0, phase = 0, speed = 0, cf = CFrame.identity, ground = true, t = 0, shown = false }
local pose = Rig.default()
local prev = Rig.default()
local fade, lastMode = 1, "away"
Creatures.victim = nil :: Player?

local mobs: { [number]: any } = {}
local few: { [string]: any } = {} -- the ones that chase the truck carry fewer stalks: up to seven of them move at once
for _, k in KINDS do few[k] = table.move((Geo.stalks :: any)[k], 1, math.min(6, #(Geo.stalks :: any)[k]), 1, {}) end
local loot: { { p: BasePart, at: Vector3, v: Vector3, t: number } } = {}
local mobStop = 0

function Creatures.start()
	if folder then folder:Destroy() end
	folder = Instance.new("Folder")
	folder.Name = "Creatures"
	folder.Parent = workspace
	table.clear(mobs)
	table.clear(loot)
	for _, n in Rig.PARTS do
		skin[n] = MeshLib.new(n, HIDE, folder)
	end
	voice = Instance.new("Part")
	voice.Anchored, voice.CanCollide, voice.CanQuery, voice.Transparency, voice.Size = true, false, false, 1, Vector3.one
	voice.CFrame = HIDE
	voice.Parent = folder
	-- its eyes throw back a little light of their own
	local l = Instance.new("PointLight")
	l.Name, l.Color, l.Range, l.Brightness = "Eyes", Color3.fromRGB(255, 196, 120), 5, 0.5
	l.Parent = skin.sw_eyes
	local lit = voice:Clone()
	lit.Parent = folder
	local g = Instance.new("PointLight")
	glow = g
	g.Color, g.Range, g.Brightness, g.Enabled = Color3.fromRGB(255, 176, 140), 16, 1.6, false
	g.Parent = lit
	Creatures.mode, net.mode = "away", "away"
end
function Creatures.stop() if folder then folder:Destroy() end; table.clear(mobs); table.clear(loot) end
function Creatures.voice(): BasePart return voice end
function Creatures.skull(): BasePart return skin.sw_skull end
local glow: PointLight? -- so whoever it holds can see what is holding them
function Creatures.face(on: boolean, at: Vector3?)
	local l = glow
	if not l or not l.Parent then return end -- the match has not started yet
	if at then (l.Parent :: BasePart).CFrame = CFrame.new(at) end
	l.Enabled = on
end

-- draw a pose with the creature's root at cf (also used by the cutscenes)
function Creatures.draw(cf: CFrame, p: Rig.Pose)
	local o = Rig.solve(p)
	for n, part in skin do
		local at = o[n]
		part.CFrame = if at then cf * at * CFrame.new(MeshLib.center(n)) else HIDE
	end
	voice.CFrame = cf * CFrame.new(0, 11, -6)
	Creatures.root = cf
end
function Creatures.hide() for _, p in skin do p.CFrame = HIDE end; voice.CFrame = HIDE; Creatures.root = CFrame.new(0, -5000, 0) end

Net.Ents.OnClientEvent:Connect(function(b: buffer, mode, ground, a, bb, c, yaw, t)
	net.mode, net.ground, net.a, net.b, net.c, net.yaw, net.t, net.at = mode, ground, a, bb, c, yaw, t, os.clock()
	if not folder then return end
	local stop, n = buffer.readu8(b, 0), buffer.readu8(b, 1)
	if stop ~= mobStop then
		for id, m in mobs do
			if not m.truck then
				for _, p in m.parts do p:Destroy() end
				mobs[id] = nil
			end
		end
		mobStop = stop
	end
	local seen = {}
	local extra = buffer.readu8(b, 2 + n * 11)
	for i = 0, n + extra - 1 do
		local truck = i >= n -- the second list: eyeballs hunting the truck, in truck space
		local o = 2 + i * 11 + (if truck then 1 else 0)
		local unit = if truck then 50 else 100
		local id, kind = buffer.readu8(b, o), buffer.readu8(b, o + 1)
		local pos = Vector3.new(buffer.readi16(b, o + 2) / unit, buffer.readi16(b, o + 4) / unit, buffer.readi16(b, o + 6) / unit)
		local y, st, hp = buffer.readu8(b, o + 8) / 255 * 2 * math.pi, buffer.readu8(b, o + 9), buffer.readu8(b, o + 10) / 255
		seen[id] = true
		local m = mobs[id]
		if not m then
			m = { id = id, kind = kind, pos = pos, yaw = y, parts = {}, phase = math.random(), die = nil, truck = truck, stalks = if kind == 4 then nil elseif truck then few[KINDS[kind]] else (Geo.stalks :: any)[KINDS[kind]] }
			local names = if kind == 4 then MRig.CRAWLER else MRig.eyeballParts(KINDS[kind], m.stalks)
			for k, name in names do m.parts[k] = MeshLib.new(name, HIDE, folder); m.centers = m.centers or {}; m.centers[k] = CFrame.new(MeshLib.center(name)) end
			local bar = Instance.new("BillboardGui")
			bar.Size, bar.StudsOffsetWorldSpace, bar.LightInfluence, bar.MaxDistance = UDim2.new(1.6, 0, 0.16, 0), Vector3.new(0, if kind == 4 then 1.7 else 3.1, 0), 0, if truck then 130 else 60
			if truck then -- wet, and faintly lit from inside, so you can find them in the dark
				local l = Instance.new("PointLight")
				l.Color, l.Range, l.Brightness = Color3.fromRGB(255, 90, 60), 9, 0.8
				l.Parent = m.parts[1]
			end
			bar.Enabled = false
			local back = Instance.new("Frame")
			back.Size, back.BackgroundColor3, back.BorderSizePixel, back.BackgroundTransparency = UDim2.fromScale(1, 1), Color3.new(0, 0, 0), 0, 0.35
			back.Parent = bar
			local fill = Instance.new("Frame")
			fill.Name, fill.Size, fill.BackgroundColor3, fill.BorderSizePixel = "Fill", UDim2.fromScale(1, 1), Color3.fromRGB(186, 32, 26), 0
			fill.Parent = back
			bar.Parent = m.parts[1]
			m.bar, m.fill = bar, fill
			mobs[id] = m
		end
		if st >= 128 and not m.awake then Audio.play(if kind == 4 then "crawler_screech" else "eye_chatter", m.parts[1]) end
		m.tp, m.ty, m.awake, m.bite, m.hp = pos, y, st >= 128, (st % 128) / 100, hp
		m.bar.Enabled = hp < 0.999 or m.awake
		m.fill.Size = UDim2.fromScale(hp, 1)
	end
	for id, m in mobs do if not seen[id] and not m.die then m.die = 0; m.bar.Enabled = false end end
end)

-- one died: down it goes, and `n` pieces of scrap come out
function Creatures.kill(id: number, n: number)
	local m = mobs[id]
	if not m then return end
	if not m.die then m.die = 0; m.bar.Enabled = false end
	if m.truck and folder then
		for i = 1, math.min(n, 5) do
			local p = MeshLib.new("scrap_" .. i % 3, HIDE, folder)
			table.insert(loot, { p = p, at = m.pos, v = Vector3.new(math.random(-14, 14), math.random(0, 12), math.random(-6, 10)), t = -0.06 * i })
		end
	end
end

-- targets for the guns: id, centre, radius, head?
function Creatures.targets(): { { id: number, at: Vector3, r: number, crit: boolean } }
	local out = {}
	if cur.shown and Creatures.mode ~= "dead" and Creatures.mode ~= "eat" then
		local function add(n: string, r: number, crit: boolean) table.insert(out, { id = 0, at = skin[n].Position, r = r, crit = crit }) end
		add("sw_skull", 1.5, true); add("sw_chest", 2.8, false); add("sw_pelvis", 1.9, false); add("sw_neck", 1.3, false)
		for _, n in { "sw_armup_L", "sw_armup_R", "sw_armlo_L", "sw_armlo_R", "sw_thigh_L", "sw_thigh_R", "sw_shin_L", "sw_shin_R" } do add(n, 1.3, false) end
	end
	for id, m in mobs do
		if not m.die then table.insert(out, { id = id, at = m.parts[1].Position, r = if m.kind == 4 then 1.3 else 1.9, crit = false }) end
	end
	return out
end

local function gaitFor(speed: number, t: number): Rig.Pose
	return Rig.gait(cur.phase, math.clamp((speed - 8) / 26, 0, 1), t)
end

function Creatures.pack(): boolean -- eyeballs after the truck
	for _, m in mobs do if m.truck and not m.die then return true end end
	return false
end
local clock = 0
function Creatures.step(dt: number)
	if not folder or not folder.Parent then return end
	clock += dt
	-- small ones
	local stop = if mobStop > 0 then WorldView.stops()[mobStop] else nil
	if next(mobs) then
		local yard = if stop then WorldView.stopCF(stop) else CFrame.identity
		local head = workspace.CurrentCamera.CFrame.Position
		local parts, cfs = {}, {}
		for id, m in mobs do
			local base = if m.truck then CFrame.identity else yard
			if m.die then
				m.die += dt
				if m.truck then m.tp += Vector3.new(0, -m.die * 34, View.pose.v * 0.8 + 6) * dt; m.pos = m.tp end -- dropped, and left behind
				if m.die > 0.9 then for _, p in m.parts do p:Destroy() end; mobs[id] = nil; continue end
			end
			local before = m.pos
			local k = math.min(1, dt * 9)
			m.pos += (m.tp - m.pos) * k
			m.yaw += ((m.ty - m.yaw + math.pi) % (2 * math.pi) - math.pi) * k
			m.phase += (m.pos - before).Magnitude / 2.4
			local fall = m.die and m.die * m.die * 9 or 0
			local root = base * CFrame.new(m.pos - Vector3.new(0, if m.kind == 4 then fall * 0.1 else math.min(fall, 3), 0)) * CFrame.Angles(0, m.yaw, 0) * CFrame.Angles(if m.die then m.die * 1.6 else 0, 0, if m.die then m.die * 2 else 0)
			local list = if m.kind == 4 then MRig.crawler(root, m.phase, clock + id, m.bite)
				else MRig.eyeball(root, m.stalks, clock + id * 3, root:VectorToObjectSpace(head - root.Position), m.bite)
			for i, cf in list do
				table.insert(parts, m.parts[i])
				table.insert(cfs, cf * m.centers[i])
			end
		end
		workspace:BulkMoveTo(parts, cfs, Enum.BulkMoveMode.FireCFrameChanged)
	end

	for i = #loot, 1, -1 do -- scrap tumbles in from what you shot
		local q = loot[i]
		q.t += dt / 0.75
		if q.t >= 1 then q.p:Destroy(); table.remove(loot, i); continue end
		local to = Spec.stash + Vector3.new(0, 4, 0)
		q.p.CFrame = CFrame.new(q.at:Lerp(to, q.t * q.t) + Vector3.new(0, math.sin(q.t * math.pi) * 7, 0) + q.v * (1 - q.t) * q.t) * CFrame.Angles(clock * 9 + i, clock * 7, 0)
	end

	-- the big one
	Creatures.mode = net.mode
	TruckView.attack = if net.mode == "rear" or net.mode == "inside" then "rear" elseif net.mode == "hood" or net.mode == "roof" then "hood" else nil
	if Creatures.hidden then return end -- a cutscene is drawing it
	if net.mode == "away" then
		if cur.shown then cur.shown = false; Creatures.hide() end
		Creatures.near = 1e9
		for _, n in { "sw_steps", "sw_breath" } do Audio.loop(n, 0, nil, voice) end
		lastMode = "away"
		return
	end
	if net.mode ~= lastMode then
		prev, fade, lastMode = pose, 0, net.mode
		cur.t = net.t
	end
	fade = math.min(1, fade + dt * (if net.mode == "leap" or net.mode == "scream" then 7 else 3.5))
	cur.t += dt
	local cf: CFrame
	if net.ground then
		local ts, tl = View.pose.s + net.a, net.b
		if not cur.shown or not cur.ground or math.abs(cur.s - ts) > 90 then cur.s, cur.lat, cur.yaw = ts, tl, net.yaw end
		local s0, l0 = cur.s, cur.lat
		local k = math.min(1, dt * 8)
		-- carried along by its last speed so it never stutters between updates
		cur.s += (ts - cur.s) * k
		cur.lat += (tl - cur.lat) * k
		cur.yaw += ((net.yaw - cur.yaw + math.pi) % (2 * math.pi) - math.pi) * k
		local speed = math.sqrt((cur.s - s0) ^ 2 + (cur.lat - l0) ^ 2) / math.max(dt, 1e-3)
		cur.speed += (math.min(speed, 130) - cur.speed) * math.min(1, dt * 5)
		cf = Road.place(View.frame, cur.s, cur.lat) * CFrame.Angles(0, cur.yaw, 0)
	else
		local to = CFrame.new(net.a, net.b, net.c)
		if net.mode == "hood" then to = Spec.clingHood elseif net.mode == "rear" then to = Spec.clingRear end
		if net.mode == "grab" or net.mode == "eat" then
			to = if net.c < 0 then Spec.clingHood elseif math.abs(net.c - Spec.clingRear.Position.Z) < 0.5 and net.b < 3 then Spec.clingRear else to
		end
		if not cur.shown or cur.ground then cur.cf = if cur.shown then Creatures.root else to end
		cur.cf = cur.cf:Lerp(to, math.min(1, dt * 10))
		cur.speed = if net.mode == "roof" or net.mode == "deck" then 12 else 0
		cf = cur.cf
	end
	cur.shown, cur.ground = true, net.ground
	cur.phase += cur.speed * dt / (9 + math.clamp((cur.speed - 8) / 26, 0, 1) * 9)

	local m, want = net.mode, nil
	if m == "scream" or m == "rise" then want = Rig.roar(math.clamp(cur.t * 5, 0, 1), clock)
	elseif m == "stagger" then
		want = Rig.gait(cur.phase, 0, clock)
		want.hipY -= 3.2; want.chestPitch = -0.5 + math.sin(clock * 13) * 0.06; want.headPitch = 0.5; want.jaw = 0.7
	elseif m == "stand" then
		want = Rig.gait(0.1, 0, clock)
		want.headRoll = 0.55 * math.sin(clock * 0.8)
	elseif m == "dead" then
		local k = math.clamp(cur.t / 2.2, 0, 1)
		want = Rig.roar(1 - k, clock)
		want.hipY = 11.6 - 9.4 * k * k; want.jaw = 1; want.hipRoll = 0.9 * k; want.headPitch = 0.6 * k
	elseif m == "rear" or m == "hood" or m == "inside" then
		local reach = 0.5 + 0.5 * math.sin(clock * 7)
		want = Rig.cling(clock, reach, Vector3.new(math.sin(clock * 3.5) * 1.6, 6.5, -9.5))
	elseif m == "grab" or m == "eat" then
		want = Rig.cling(clock, 1, Vector3.new(0.6, 8.6, -8.4))
		want.gripR, want.handRollR = true, math.pi
		want.headYaw, want.headRoll = -0.15, math.sin(clock * 5) * 0.12
		want.jaw = 0.5 + math.sin(clock * 9) * 0.2
	elseif m == "roof" or m == "deck" then
		want = Rig.blend(Rig.cling(clock, 0), Rig.gait(cur.phase, 0.25, clock), 0.6)
		if m == "roof" then cf *= CFrame.Angles(0, 0, 0) end
	elseif m == "leap" then want = Rig.roar(0.55, clock)
	else want = gaitFor(cur.speed, clock) end
	pose = Rig.blend(prev, want :: Rig.Pose, fade * fade * (3 - 2 * fade))
	Creatures.draw(cf, pose)
	-- whoever it holds hangs from its right hand on every screen
	if m == "grab" and Creatures.victim then
		local c = Creatures.victim.Character
		local r = c and c:FindFirstChild("HumanoidRootPart") :: BasePart?
		if r and r.Anchored then
			local g = Rig.solve(pose).sw_grip_R or CFrame.new(0.6, 8.6, -8.4)
			r.CFrame = CFrame.new(cf * (g.Position + Vector3.new(0, -2.1, -1.5))) * (cf - cf.Position) * CFrame.Angles(0, math.pi, math.sin(clock * 11) * 0.12)
		end
	end
	Creatures.near = (workspace.CurrentCamera.CFrame.Position - (cf * Vector3.new(0, 9, -4))).Magnitude
	Audio.loop("sw_steps", if net.ground and cur.speed > 6 then 1 else 0, 0.7 + math.clamp(cur.speed / 60, 0, 1) * 0.5, voice)
	Audio.loop("sw_breath", 1, nil, voice)
end

return Creatures
