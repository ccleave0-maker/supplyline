--!strict
-- The survivors, drawn as plain Roblox noobs, and the bodies of fallen friends waiting for a bandage.
local Players, RS = game:GetService("Players"), game:GetService("ReplicatedStorage")
local Shared = RS:WaitForChild("Shared")
local Config, State, Spec, Geo, Road = require(Shared.Config), require(Shared.State), require(Shared.TruckSpec), require(Shared.Geo), require(Shared.Road)
local MeshLib, View, WorldView = require(script.Parent.MeshLib), require(script.Parent.View), require(script.Parent.WorldView)
local People = {}
local me = Players.LocalPlayer
local folder: Folder?
local WALK = 13 -- same as Friends.WALK on the server
local A, CF = CFrame.Angles, CFrame.new
local HIDE = CF(0, -9000, 0)

local SKIN, SHIRT, TROUSERS = Color3.fromRGB(245, 205, 48), Color3.fromRGB(13, 105, 172), Color3.fromRGB(164, 189, 71)
type Noob = { name: string, parts: { [string]: BasePart }, gun: BasePart, head: BasePart, bubble: TextLabel, tag: BillboardGui, sayTill: number, phase: number, shot: number, aim: Vector3?, yaw: number, slot: number, greeted: boolean, flash: PointLight }
local noobs: { [string]: Noob } = {}
local order = 0

local function limb(parent: Instance, name: string, size: Vector3, color: Color3): BasePart
	local p = Instance.new("Part")
	p.Name, p.Size, p.Color, p.Material = name, size, color, Enum.Material.Plastic
	p.TopSurface, p.BottomSurface = Enum.SurfaceType.Smooth, Enum.SurfaceType.Smooth
	p.Anchored, p.CanCollide, p.CanQuery, p.CanTouch, p.CFrame = true, false, false, false, HIDE
	p.Parent = parent
	return p
end
-- the classic look: six blocks, a round head, the default smile
local function blocks(parent: Instance): { [string]: BasePart }
	local out = {
		torso = limb(parent, "Torso", Vector3.new(2, 2, 1), SHIRT), head = limb(parent, "Head", Vector3.new(2, 1, 1), SKIN),
		armL = limb(parent, "Left Arm", Vector3.new(1, 2, 1), SKIN), armR = limb(parent, "Right Arm", Vector3.new(1, 2, 1), SKIN),
		legL = limb(parent, "Left Leg", Vector3.new(1, 2, 1), TROUSERS), legR = limb(parent, "Right Leg", Vector3.new(1, 2, 1), TROUSERS),
	}
	local m = Instance.new("SpecialMesh")
	m.MeshType, m.Scale = Enum.MeshType.Head, Vector3.new(1.25, 1.25, 1.25)
	m.Parent = out.head
	local f = Instance.new("Decal")
	f.Name, f.Face, f.Texture = "face", Enum.NormalId.Front, "rbxasset://textures/face.png"
	f.Parent = out.head
	return out
end
-- root: between the feet, facing -Z. raise: how far each arm is up
local function stand(p: { [string]: BasePart }, root: CFrame, swing: number, raiseL: number, raiseR: number)
	p.torso.CFrame = root * CF(0, 3, 0)
	p.head.CFrame = root * CF(0, 4.5, 0)
	p.armL.CFrame = root * CF(-1.5, 3.5, 0) * A(raiseL - swing, 0, 0) * CF(0, -0.5, 0)
	p.armR.CFrame = root * CF(1.5, 3.5, 0) * A(raiseR + swing, 0, 0) * CF(0, -0.5, 0)
	p.legL.CFrame = root * CF(-0.5, 2, 0) * A(swing, 0, 0) * CF(0, -1, 0)
	p.legR.CFrame = root * CF(0.5, 2, 0) * A(-swing, 0, 0) * CF(0, -1, 0)
end
local function text(parent: Instance, y: number, h: number, size: UDim2, color: Color3, font: Enum.Font): (BillboardGui, TextLabel)
	local b = Instance.new("BillboardGui")
	b.Size, b.StudsOffsetWorldSpace, b.LightInfluence, b.MaxDistance = size, Vector3.new(0, y, 0), 0, 90
	local l = Instance.new("TextLabel")
	l.BackgroundTransparency, l.Size, l.TextScaled, l.TextColor3, l.FontFace = 1, UDim2.fromScale(1, 1), true, color, Font.fromEnum(font)
	l.Parent = b
	local s = Instance.new("UIStroke")
	s.Color, s.Thickness, s.Transparency = Color3.new(0, 0, 0), 1.5, 0.3
	s.Parent = l
	b.Parent = parent
	return b, l
end

local function noob(name: string): Noob
	local n = noobs[name]
	if n then return n end
	order += 1
	local parts = blocks(folder :: Folder)
	local tag, label = text(parts.head, 1.5, 0, UDim2.fromScale(5, 0.9), Color3.fromRGB(226, 218, 200), Enum.Font.SpecialElite)
	label.Text = name
	local _, bubble = text(parts.head, 2.9, 0, UDim2.fromScale(11, 1.5), Color3.fromRGB(255, 236, 190), Enum.Font.RobotoCondensed)
	bubble.Text = "";
	(bubble.Parent :: BillboardGui).AlwaysOnTop = true -- you hear them through a wall
	local gun = MeshLib.new("gun_rifle", HIDE, folder :: Folder)
	local flash = Instance.new("PointLight")
	flash.Color, flash.Range, flash.Brightness = Color3.fromRGB(255, 200, 120), 18, 0
	flash.Parent = gun
	n = { name = name, parts = parts, gun = gun, head = parts.head, bubble = bubble, tag = tag, sayTill = 0, phase = order, shot = -9, aim = nil, yaw = math.pi, slot = 0, greeted = false, flash = flash }
	noobs[name] = n
	return n
end
function People.say(name: string, line: string, time: number?)
	local n = noobs[name]
	if n then n.bubble.Text, n.sayTill = line, os.clock() + (time or 4) end
end
-- one of them fired at something
function People.shot(name: string, at: Vector3): Vector3?
	local n = noobs[name]
	if not n then return nil end
	n.shot, n.aim = os.clock(), at
	n.flash.Brightness = 5
	local muzzle = (n.gun.CFrame * CF(0, 0, -n.gun.Size.Z / 2)).Position
	return muzzle
end

-- the dead ----------------------------------------------------------------------
export type Doll = { body: { { p: BasePart, rel: CFrame } }, head: { { p: BasePart, rel: CFrame } }, neck: Vector3 }
-- a frozen copy of a character that a scene can move, or take apart
function People.doll(c: Model, parent: Instance): Doll?
	local root = c:FindFirstChild("HumanoidRootPart") :: BasePart?
	local head = c:FindFirstChild("Head") :: BasePart?
	if not root or not head then return nil end
	local d: Doll = { body = {}, head = {}, neck = root.CFrame:PointToObjectSpace(head.Position - head.CFrame.UpVector * head.Size.Y * 0.5) }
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

type Dead = { key: string, folder: Folder, parts: { { p: BasePart, rel: CFrame } }, pool: BasePart, at: Vector3 }
local dead: { [Player]: Dead } = {}
local LYING = CF(0, 0.62, 0) * A(-math.pi / 2, 0, 0) * CF(0, -0.4, 0)
local function bury(p: Player)
	local d = dead[p]
	if d then d.folder:Destroy(); dead[p] = nil end
end
local function layOut(p: Player, key: string)
	bury(p)
	local f = Instance.new("Folder")
	f.Name = "Body"
	f.Parent = folder
	local list: { { p: BasePart, rel: CFrame } } = {}
	local c = p.Character
	local root = c and c:FindFirstChild("HumanoidRootPart") :: BasePart?
	local d = if c then People.doll(c, f) else nil
	if d and c and root and #d.body > 0 then
		local head = c:FindFirstChild("Head") :: BasePart
		list = d.body
		for _, h in d.head do table.insert(list, { p = h.p, rel = root.CFrame:ToObjectSpace(head.CFrame) * h.rel }) end
		for _, q in c:GetDescendants() do if q:IsA("BasePart") then q.LocalTransparencyModifier = 1 end end -- the real one is about to go
	else -- joined later: the character is gone already
		local b = blocks(f)
		stand(b, CFrame.identity, 0, 0, 0)
		for _, q in b do table.insert(list, { p = q, rel = q.CFrame * CF(0, 0, 0) + Vector3.new(0, -3, 0) }) end
	end
	local pool = limb(f, "Blood", Vector3.new(0.06, 5.4, 4.2), Color3.fromRGB(74, 8, 8))
	pool.Shape, pool.CastShadow = Enum.PartType.Cylinder, false
	local mark, label = text(pool, 3.4, 0, UDim2.fromOffset(170, 26), Color3.fromRGB(236, 92, 74), Enum.Font.SpecialElite)
	mark.AlwaysOnTop, mark.MaxDistance = true, 320
	label.Text = if p == me then "" else p.DisplayName .. " needs a bandage"
	dead[p] = { key = key, folder = f, parts = list, pool = pool, at = Vector3.zero }
end
-- everyone lying on the floor: who, and where
function People.fallen(): { [Player]: Vector3 }
	local out = {}
	for p, d in dead do out[p] = d.at end
	return out
end
function People.bodyPart(p: Player): BasePart?
	local d = dead[p]
	return d and d.pool
end

function People.start()
	People.stop()
	local f = Instance.new("Folder")
	f.Name = "People"
	f.Parent = workspace
	folder = f
	order = 0
end
function People.stop()
	if folder then folder:Destroy() end
	folder = nil
	table.clear(noobs)
	table.clear(dead)
end

local CALLS = { "Is somebody out there?", "Hey! I am locked in!", "Room 6! Please!", "The key is in one of the houses!" }
local WATCH = { "Nothing behind us.", "I hate the snow.", "Keep driving.", "I will keep the eyes off you.", "Do we have any food?", "Get to that tunnel before it does." }
local clock, chatter = 0, 20
function People.step(dt: number)
	local f = folder
	if not f then return end
	clock += dt
	local eye = workspace.CurrentCamera.CFrame.Position
	local slot = 0
	local seen: { [string]: boolean } = {}
	local guards = {}
	for i, town in Config.Towns do
		for j, name in town.people do
			local st: any = nil
			for _, q in WorldView.stops() do if q.town == i and q.people then st = q; break end end
			local how = State.get("F_" .. name)
			if how == "aboard" then
				table.insert(guards, name)
				seen[name] = true
			elseif st and math.abs(st.s - View.pose.s) < 420 then
				seen[name] = true
				local n = noob(name)
				local cf = WorldView.stopCF(st)
				local house = (Geo.houses :: any)[st.kind]
				n.gun.CFrame = HIDE
				local function pt(t: { number }): Vector3 return cf * Vector3.new(t[1], t[2], t[3]) end
				if how == nil then -- locked in, waving at the door
					local at = pt(house.wait[(j - 1) % #house.wait + 1])
					local door = pt(house.lock)
					local look = CFrame.lookAt(at, Vector3.new(door.X, at.Y, door.Z))
					local wave = 2.6 + math.sin(clock * 6 + j) * 0.35
					stand(n.parts, look * CF(0, math.abs(math.sin(clock * 3 + j)) * 0.12, 0), 0, 0, wave)
					local d = (at - eye).Magnitude
					if d < 46 and clock > chatter then
						chatter = clock + 5
						People.say(name, CALLS[math.random(1, #CALLS)], 3.4)
					end
				else
					local t0 = tonumber(string.match(how, "([%d%.]+)$")) or 0
					local k = math.clamp((workspace:GetServerTimeNow() - t0) / WALK, 0, 1)
					local path = { pt(house.wait[(j - 1) % #house.wait + 1]) }
					for _, t in house.way do table.insert(path, pt(t)) end
					table.insert(path, Vector3.new(8.5, 0, 22 + j * 2))
					local total = 0
					for q = 2, #path do total += (path[q] - path[q - 1]).Magnitude end
					local go = total * k - (j - 1) * 3
					local at, dir = path[1], path[2] - path[1]
					for q = 2, #path do
						local leg = path[q] - path[q - 1]
						if go <= leg.Magnitude or q == #path then at, dir = path[q - 1] + leg.Unit * math.clamp(go, 0, leg.Magnitude), leg; break end
						go -= leg.Magnitude
					end
					n.phase += dt * 11
					stand(n.parts, CFrame.lookAt(at, at + Vector3.new(dir.X, 0, dir.Z)), math.sin(n.phase) * 0.8, 0, 0)
				end
			end
		end
	end
	local posts = if State.has("trailer") then Spec.deckPosts else Spec.roofPosts
	for _, name in guards do
		slot += 1
		local n = noob(name)
		local post = posts[(slot - 1) % #posts + 1]
		local aiming = n.aim ~= nil and clock > 0 and os.clock() - n.shot < 2.4
		local want = math.pi
		local pitch = 0
		if aiming and n.aim then
			local d = n.aim - (post.Position + Vector3.new(0, 3.5, 0))
			want = math.atan2(-d.X, -d.Z)
			pitch = math.clamp(math.asin(math.clamp(d.Unit.Y, -1, 1)), -0.8, 1)
		else
			want += math.sin(clock * 0.4 + slot * 2) * 0.6 -- looks around
		end
		n.yaw += ((want - n.yaw + math.pi) % (2 * math.pi) - math.pi) * math.min(1, dt * 9)
		local kick = math.max(0, 0.16 - (os.clock() - n.shot)) * 2.2
		local root = CF(post.Position) * A(0, n.yaw, 0)
		local up = if aiming then math.pi / 2 + pitch + kick else 0.75
		stand(n.parts, root, 0, up, up)
		local hold = root * CF(0.55, 3.5, 0) * A(up - math.pi / 2, 0, 0) * CF(0, -0.1, -2.1)
		n.gun.CFrame = hold
		n.flash.Brightness = math.max(0, n.flash.Brightness - dt * 60)
		if not aiming and clock > chatter and (n.head.Position - eye).Magnitude < 60 then
			chatter = clock + math.random(25, 55)
			People.say(name, WATCH[math.random(1, #WATCH)])
		end
	end
	for name, n in noobs do
		if not seen[name] then
			for _, p in n.parts do p.CFrame = HIDE end
			n.gun.CFrame = HIDE
		end
		if os.clock() > n.sayTill then n.bubble.Text = "" end
	end
	-- bodies stay where they fell: in the truck, or on a road that slides away
	for p in dead do if not p.Parent or p:GetAttribute("Body") == nil then bury(p) end end
	for _, p in Players:GetPlayers() do
		local key = p:GetAttribute("Body")
		if not key then continue end
		if not dead[p] or dead[p].key ~= key then layOut(p, key) end
		local d = dead[p]
		local v = string.split(key, ",")
		local a, b, c = tonumber(v[2]) or 0, tonumber(v[3]) or 0, tonumber(v[4]) or 0
		local at = if v[1] == "t" then CF(a, b, c) elseif math.abs(a - View.pose.s) < 700 then Road.place(View.frame, a, b) * CF(0, c, 0) else HIDE
		d.at = at.Position
		for _, q in d.parts do q.p.CFrame = at * LYING * q.rel end
		d.pool.CFrame = at * CF(0, 0.04, -0.2) * A(0, 0, math.pi / 2)
	end
end
return People
