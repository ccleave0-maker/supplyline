--!strict
-- The world on a treadmill: road tiles, forest and houses slide past a truck that never moves.
local Players, RS, UIS, TweenService = game:GetService("Players"), game:GetService("ReplicatedStorage"), game:GetService("UserInputService"), game:GetService("TweenService")
local Shared = RS:WaitForChild("Shared")
local Config, Road, WorldGen, Geo, State, Spec = require(Shared.Config), require(Shared.Road), require(Shared.WorldGen), require(Shared.Geo), require(Shared.State), require(Shared.TruckSpec)
local MeshLib, View = require(script.Parent.MeshLib), require(script.Parent.View)
local WorldView = {}
local me = Players.LocalPlayer
local SEG = Config.SEG

type Seg = { parts: { BasePart }, rel: { CFrame }, stop: number?, props: { [string]: BasePart } }
local segs: { [number]: Seg } = {}
local stops: { WorldGen.Stop } = {}
local wrecks: { WorldGen.Hazard } = {}
WorldView.wrecks = wrecks
WorldView.gone = {} :: { [number]: boolean }
local away: { [number]: boolean } = {} -- cars the crash solver is holding right now
WorldView.looted = {} :: { [string]: boolean }
WorldView.flare = nil :: Vector3?
local pool: { [string]: { BasePart } } = {}
local folder: Folder
local seed = 0
local HIDE = CFrame.new(0, -9000, 0)
local PHONE = UIS.TouchEnabled and not UIS.KeyboardEnabled
local shownFrame: Road.Frame? = nil
local boxes = 0

function WorldView.stops(): { WorldGen.Stop } return stops end
function WorldView.near(range: number): WorldGen.Stop?
	for _, st in stops do if math.abs(st.s - View.pose.s) < range then return st end end
	return nil
end
function WorldView.stopCF(st: WorldGen.Stop): CFrame return Road.segment(View.frame, st.seg) * st.cf end

function WorldView.start(newSeed: number, party: number)
	WorldView.stop()
	folder = Instance.new("Folder")
	folder.Name = "Road"
	folder.Parent = workspace
	seed = newSeed
	stops = WorldGen.stops(seed, party)
	wrecks = WorldGen.wrecks(seed, stops)
	WorldView.wrecks = wrecks
	table.clear(WorldView.gone)
	table.clear(away)
	table.clear(WorldView.looted)
	shownFrame = nil
end
function WorldView.stop()
	if folder then folder:Destroy() end
	table.clear(segs)
	table.clear(pool)
	stops = {}
end

function WorldView.folder(): Folder return folder end

local function take(name: string): BasePart
	local list = pool[name]
	if list and #list > 0 then return table.remove(list) :: BasePart end
	if name == "#box" then
		local p = Instance.new("Part")
		p.Name, p.Anchored, p.Transparency, p.CanTouch, p.CastShadow = "#box", true, 1, false, false
		p.Parent = folder
		return p
	end
	return MeshLib.new(name, HIDE, folder)
end
local function give(p: BasePart)
	local list = pool[p.Name]
	if not list then list = {}; pool[p.Name] = list end
	p.CFrame = HIDE
	table.insert(list, p)
end

local LOOT = { fuel = "jerrycan", ammo = "ammo", medkit = "medkit" }
WorldView.lootMesh = function(item: string, id: number): string return (LOOT :: any)[item] or ("scrap_" .. id % 3) end

local function make(i: number): Seg
	local g: Seg = { parts = {}, rel = {}, props = {} }
	local function add(name: string, cf: CFrame): BasePart
		local p = take(name)
		table.insert(g.parts, p)
		table.insert(g.rel, cf * CFrame.new(MeshLib.center(name)))
		return p
	end
	local function box(cf: CFrame, size: Vector3)
		local p = take("#box")
		p.Size = size
		table.insert(g.parts, p)
		table.insert(g.rel, cf)
	end
	add(if i % 2 == 0 then "road" else "road_b", CFrame.new(0, 0.05, 0))
	add("ground_" .. i % 2, CFrame.identity)
	box(CFrame.new(0, -3.95, 0), Vector3.new(520, 8, SEG + 12))
	local skip = 0
	for _, p in WorldGen.scenery(seed, i, stops) do
		-- full trees along the road, lighter ones behind them; phones get the lighter ones everywhere
		if string.find(p.mesh, "pine") then add(if PHONE or math.abs(p.cf.X) > 66 then p.mesh .. "_far" else p.mesh, p.cf)
		elseif PHONE and p.mesh == "grass" then
			skip += 1
			if skip % 2 == 0 then add(p.mesh, p.cf) end
		else add(p.mesh, p.cf) end
	end
	for _, st in stops do
		if st.seg == i then
			g.stop = st.id
			-- a burning flare on the shoulder: somebody marked this one
			for k = -1, 1, 2 do
				local at = CFrame.new(st.side * 37.6, 0.2, 16 * k) * CFrame.Angles(0, k, 0)
				add("flare", at)
				local tip = add("flare_tip", at)
				if not tip:FindFirstChildOfClass("PointLight") then
					local l = Instance.new("PointLight")
					l.Color, l.Range, l.Brightness = Color3.fromRGB(255, 52, 34), 34, 2.4
					l.Parent = tip
				end
				g.props["flare" .. k] = tip
			end
			add(st.kind .. "_ext", st.cf)
			add(st.kind .. "_int", st.cf)
			local house = (Geo.houses :: any)[st.kind]
			for _, c in house.col do box(st.cf * CFrame.new(c[1], c[2], c[3], c[7], c[8], c[9], c[10]), Vector3.new(c[4], c[5], c[6])) end
			if st.chest then
				local at, kind = st.cf * st.chest.cf, if st.chest.gold then "chest_gold" else "chest"
				local shut = not WorldView.looted["chest" .. st.id]
				local lidded = add(kind .. (if shut then "_shut" else "_open"), at)
				if shut then g.props["chest" .. st.id] = lidded end
				local l = lidded:FindFirstChildOfClass("PointLight") -- a faint glint is all that gives it away
				if not l then
					local n = Instance.new("PointLight")
					n.Color, n.Range, n.Shadows = Color3.fromRGB(255, 196, 92), 9, true
					n.Parent = lidded
					l = n
				end
				(l :: PointLight).Brightness = if shut then 0.35 else 1.1
				box(at * CFrame.new(0, 0.8, 0), Vector3.new(2.4, 1.6, 1.5))
			end
			for k, item in st.loot do
				local key = st.id .. ":" .. k
				if not WorldView.looted[key] then
					local at = house.loot[item.at]
					g.props[key] = add(WorldView.lootMesh(item.item, k), st.cf * CFrame.new(at[1], at[2], at[3]) * CFrame.Angles(0, k * 1.7, 0))
				end
			end
		end
	end
	for _, w in wrecks do
		if math.floor(w.s / SEG) == i and not away[w.id] then
			local gone = WorldView.gone[w.id]
			local cf = CFrame.new(if gone then w.lat + math.sign(w.lat) * 9 else w.lat, 0.1, (i + 0.5) * SEG - w.s) * CFrame.Angles(0, w.yaw + (if gone then 1.1 else 0), if gone then 0.25 else 0)
			g.props["w" .. w.id] = add(w.mesh, cf)
			if not gone then
				box(cf * CFrame.new(0, if w.mesh == "wreck_van" then 4.1 else 2.7, 0), if w.mesh == "wreck_van" then Vector3.new(6.5, 8.2, 17.4) else Vector3.new(6.1, 5.4, 14.8))
				g.props["wb" .. w.id] = g.parts[#g.parts]
			end
		end
	end
	if i % 75 == 30 and not WorldGen.bridge(i, stops) then
		add("gantry", CFrame.identity)
		local p = add("gantry_sign", CFrame.new(18, 24.4, 1.5) * CFrame.Angles(0, math.pi, 0))
		local gui = p:FindFirstChildOfClass("SurfaceGui") :: SurfaceGui?
		if not gui then
			local ng = Instance.new("SurfaceGui")
			ng.Face, ng.SizingMode, ng.PixelsPerStud, ng.LightInfluence = Enum.NormalId.Front, Enum.SurfaceGuiSizingMode.PixelsPerStud, 40, 1
			ng.MaxDistance = 420
			local t = Instance.new("TextLabel")
			t.BackgroundTransparency, t.Size, t.TextColor3, t.TextScaled = 1, UDim2.new(1, -60, 1, -90), Color3.fromRGB(225, 230, 220), true
			t.Position = UDim2.fromOffset(30, 45)
			t.FontFace = Font.fromEnum(Enum.Font.Highway)
			t.Parent = ng
			ng.Parent = p
			gui = ng
		end
		local label = (gui :: SurfaceGui):FindFirstChildOfClass("TextLabel")
		if label then label.Text = string.format("LAST GATE  %d km", math.max(1, math.floor((Config.ROUTE - i * SEG) / Config.ROUTE * 210))) end
	end
	local gateSeg = math.floor(Config.ROUTE / SEG)
	if i == gateSeg then
		local mid = CFrame.new(Config.Truck.lane, 0, 0) -- it stands across our side; its walls close the other
		add("gate", mid)
		for _, c in (Geo.colliders :: any).gate do box(mid * CFrame.new(c[1], c[2], c[3], c[7], c[8], c[9], c[10]), Vector3.new(c[4], c[5], c[6])) end
		for side = -1, 1, 2 do
			g.props["leaf" .. side] = add("gate_leaf", mid * CFrame.new(side * 6.4, 0, 0))
			g.props["leafIndex" .. side] = g.parts[#g.parts]
		end
		box(mid * CFrame.new(0, 8, 0), Vector3.new(26, 16, 1.5))
		g.props.bar = g.parts[#g.parts]
	end
	-- concrete barriers narrow the road down to the gate
	if i >= gateSeg - 8 and i < gateSeg then
		for k = 0, 3 do
			local at = (i + (k + 0.5) / 4) * SEG
			local lo, hi = Road.walls(at)
			local lo2, hi2 = Road.walls(at + 8)
			for side, x in { [-1] = lo - 6.2, [1] = hi + 6.2 } do
				local lean = math.atan2(if side < 0 then lo2 - lo else hi2 - hi, 8)
				add("jersey", CFrame.new(x, 0.1, SEG / 2 - (k + 0.5) * 16) * CFrame.Angles(0, -lean, 0))
			end
		end
	end
	boxes += 1
	return g
end

local function drop(g: Seg)
	for _, p in g.parts do
		if p.Name == "#box" then p.CanCollide, p.CanQuery = true, true end
		give(p)
	end
end

local function pull(key: string)
	for _, g in segs do
		local p = g.props[key]
		if p then
			local i = table.find(g.parts, p)
			if i then table.remove(g.parts, i); table.remove(g.rel, i) end
			g.props[key] = nil
			give(p)
		end
	end
end
function WorldView.setLooted(key: string)
	WorldView.looted[key] = true
	pull(key)
end
-- the lid goes up and a handful of coins jumps out
function WorldView.openChest(id: number)
	WorldView.looted["chest" .. id] = true
	for _, st in stops do
		if st.id ~= id or not st.chest or not segs[st.seg] then continue end
		drop(segs[st.seg])
		segs[st.seg] = make(st.seg)
		shownFrame = nil
		local at = WorldView.stopCF(st) * st.chest.cf
		for k = 1, 9 do
			local c = MeshLib.new("coin", at * CFrame.new(math.random(-8, 8) / 10, 1.1, math.random(-4, 4) / 10) * CFrame.Angles(k, k * 2, 0), folder)
			local up = c.CFrame * CFrame.Angles(4, 3, 0) + Vector3.new(math.random(-14, 14) / 10, 2.4 + math.random() * 1.6, math.random(-14, 14) / 10)
			TweenService:Create(c, TweenInfo.new(0.55, Enum.EasingStyle.Quad, Enum.EasingDirection.Out), { CFrame = up }):Play()
			task.delay(0.55, function() TweenService:Create(c, TweenInfo.new(0.45, Enum.EasingStyle.Quad, Enum.EasingDirection.In), { CFrame = up - Vector3.new(0, 3.2, 0), Size = c.Size * 0.2 }):Play() end)
			task.delay(1.05, function() c:Destroy() end)
		end
	end
end
-- hand a car over to the crash solver, and take the spot back once it is done
function WorldView.detach(id: number)
	away[id] = true
	pull("w" .. id)
	pull("wb" .. id)
end
function WorldView.attach(id: number) away[id] = nil end
function WorldView.smash(id: number)
	WorldView.gone[id] = true
	for _, w in wrecks do
		if w.id == id then
			local i = math.floor(w.s / SEG)
			local g = segs[i]
			if g then drop(g); segs[i] = nil end
		end
	end
end

local gateOpen = 0
local list, frames = {}, {}
-- call after View.pose changed. Moves everything, carries anyone standing on the ground along
function WorldView.update(dt: number)
	if not folder then return end
	local old = shownFrame
	local f = Road.frame(View.pose, View.sway)
	View.frame = f
	local i0 = math.floor(View.pose.s / SEG)
	local changed = false
	for i, g in segs do
		if i < i0 - Config.VIEW_BEHIND - 1 or i > i0 + Config.VIEW_AHEAD + 1 then drop(g); segs[i] = nil; changed = true end
	end
	local built = 0
	for k = 0, Config.VIEW_AHEAD do
		for _, i in if k <= Config.VIEW_BEHIND and k > 0 then { i0 + k, i0 - k } else { i0 + k } do
			if not segs[i] and i >= Road.first and i <= Road.last and (built < 1 or old == nil) then
				segs[i] = make(i)
				built += 1
				changed = true
			end
		end
	end
	WorldView.flare = nil
	for _, g in segs do -- flares gutter
		for k = -1, 1, 2 do
			local tip = g.props["flare" .. k]
			local l = tip and tip:FindFirstChildOfClass("PointLight")
			if tip then WorldView.flare = tip.Position end
			if l then l.Brightness = 2.4 + math.noise(os.clock() * 7, k * 5) * 1.6 end
		end
	end
	local open = State.get("Gate") == true
	if open and gateOpen < 1 then gateOpen = math.min(1, gateOpen + dt / 5); changed = true elseif not open then gateOpen = 0 end
	if not changed and old and old.x == f.x and old.z == f.z and old.inv == f.inv then return end

	-- players and dropped things on the ground move with the world
	local c = me.Character
	local r = c and c:FindFirstChild("HumanoidRootPart") :: BasePart?
	if old and r and not r.Anchored and not Spec.aboard(r.Position, State.has("trailer")) then
		local s, lat = Road.unplace(old, r.Position, View.pose.s - r.Position.Z)
		if math.abs(s - View.pose.s) < 900 then
			local move = Road.place(f, s, lat) * Road.place(old, s, lat):Inverse()
			if (move.Position + move:VectorToWorldSpace(r.Position) - r.Position).Magnitude > 1e-4 then r.CFrame = move * r.CFrame end
		end
	end
	shownFrame = f
	table.clear(list)
	table.clear(frames)
	local n = 0
	for i, g in segs do
		local base = Road.segment(f, i)
		if g.props.bar then
			g.props.bar.CanCollide = gateOpen < 0.6
			for side = -1, 1, 2 do
				local ix = table.find(g.parts, g.props["leaf" .. side])
				if ix then
					local e = gateOpen * gateOpen * (3 - 2 * gateOpen)
					g.rel[ix] = CFrame.new(Config.Truck.lane + side * (6.4 + 12.4 * e), 0, 1.2) * CFrame.new(MeshLib.center("gate_leaf"))
				end
			end
		end
		for k, p in g.parts do
			n += 1
			list[n] = p
			frames[n] = base * g.rel[k]
		end
	end
	workspace:BulkMoveTo(list, frames, Enum.BulkMoveMode.FireCFrameChanged)
end
function WorldView.partCount(): number return #list end

return WorldView
