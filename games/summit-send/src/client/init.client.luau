--!strict
-- Summit Send, client entry: loads the look, builds a mountain, then runs the ride loop.
local Players = game:GetService("Players")
local ReplicatedStorage = game:GetService("ReplicatedStorage")
local RunService = game:GetService("RunService")

local Shared = ReplicatedStorage:WaitForChild("Shared")
local Types = require(Shared:WaitForChild("Types"))
local Net = require(Shared:WaitForChild("Net"))
local Ride = require(Shared:WaitForChild("Ride"))
local Features = require(Shared:WaitForChild("Features"))
local Packet = require(Shared:WaitForChild("Packet"))
local Layout = require(Shared:WaitForChild("Layout"))
local Progress = require(Shared:WaitForChild("Progress"))
local Assets = require(script:WaitForChild("Assets"))
local World = require(script:WaitForChild("World"))
local RiderView = require(script:WaitForChild("RiderView"))
local Effects = require(script:WaitForChild("Effects"))
local Weather = require(script:WaitForChild("Weather"))
local CameraRig = require(script:WaitForChild("CameraRig"))
local Audio = require(script:WaitForChild("Audio"))
local Sky = require(script:WaitForChild("Sky"))
local Input = require(script:WaitForChild("Input"))
local UI = require(script:WaitForChild("UI"))
local RunTracker = require(script:WaitForChild("RunTracker"))
local Collectibles = require(script:WaitForChild("Collectibles"))

local SEND_EVERY = 1 / 20
local PLAYBACK_DELAY = 0.16 -- other riders are drawn this far in the past, so they glide between packets

local player = Players.LocalPlayer
local remotes = Net.wait()
type Snapshot = { t: number, p: Types.PoseInput }
type Other = { view: any, look: Types.Look, name: string, mountain: string, snaps: { Snapshot } }

local profile: any = nil
local world: any = nil
local features: any = nil
local layout: any = nil
local state: Types.RideState? = nil
local view: any = nil
local look: Types.Look? = nil
local others: { [number]: Other } = {}
local mode = "loading" -- "loading" | "menu" | "ride"
local loadingId: string? = nil
local lastRun = { trail = 1, mode = "run" } -- what "again" repeats; mode "free" goes back to the top of `trail`
local sendClock = 0

local function trailSpawn(index: number): { pos: Vector3, yaw: number }
	local pts = world.meta.trails[index].points
	local a, b = pts[2], pts[4]
	local d = b - a
	return { pos = a, yaw = math.atan2(d.X, d.Z) }
end

local function refreshLook()
	if not profile then return end
	local l = Progress.look(profile)
	look = l
	if view then view:setLook(l) else view = RiderView.new(l) end
end

local function spawnAt(index: number)
	refreshLook()
	local s = Ride.new((look :: Types.Look).kind, Progress.stats(profile), trailSpawn(index))
	state = s
	CameraRig.reset(s)
end

local function startRun(index: number, runMode: string)
	if not world then return end
	lastRun = { trail = index, mode = runMode }
	RunTracker.stop()
	spawnAt(index)
	RunTracker.start(world, index, runMode)
	UI.close()
	UI.showHud(true)
	mode = "ride"
end

-- Skiing around for fun, from the top of the mountain or of one trail.
local function freeSki(from: number?)
	if not world then return end
	local index = if from and world.meta.trails[from] then from else RunTracker.summit(world.meta)
	lastRun = { trail = index, mode = "free" }
	RunTracker.free()
	spawnAt(index)
	UI.close()
	UI.showHud(true)
	mode = "ride"
end

local function again()
	if lastRun.mode == "free" then freeSki(lastRun.trail) else startRun(lastRun.trail, lastRun.mode) end
end

local function freeRide()
	-- closing a menu also lands here: a run in progress simply goes on, and without one it is free skiing from where you stand
	if not world then return end
	if not state then spawnAt(lastRun.trail) end
	if not RunTracker.info() then
		lastRun = { trail = RunTracker.summit(world.meta), mode = "free" }
		RunTracker.free()
	end
	UI.close()
	UI.showHud(true)
	mode = "ride"
end

local function openMenu(screen: string)
	if mode == "loading" then return end
	if UI.isOpen() then
		freeRide()
	else
		mode = "menu"
		UI.open(screen)
	end
end

local function loadMountain(id: string)
	if loadingId == id then return end
	loadingId, mode = id, "loading"
	RunTracker.stop()
	UI.showHud(false)
	UI.close()
	UI.loading(0, id)
	state, features = nil, nil
	if world then
		Collectibles.clear()
		world:destroy()
		world = nil
	end
	local pack = ReplicatedStorage:WaitForChild("Packs"):WaitForChild(id, 60)
	if loadingId ~= id then return end
	if not pack then
		loadingId, mode = nil, "menu"
		UI.loading(1, "")
		UI.open("Mountains")
		UI.event("notice", { kind = "error", text = "That mountain did not load. Pick it again to retry." })
		return
	end
	local w = World.load(id, pack, function(f: number, text: string) UI.loading(f, text) end)
	if loadingId ~= id then
		w:destroy()
		return
	end
	world = w
	features = Features.new(w.meta, w.trees, w.rocks, w.field)
	layout = Layout.build(w.meta)
	Collectibles.load(w, layout)
	Effects.setField(w.field)
	Sky.apply(w.meta)
	Weather.start(id, w.field)
	lastRun = { trail = 1, mode = "run" }
	spawnAt(1)
	loadingId = nil
	UI.loading(1, "")
	mode = "menu"
	UI.open("Trails")
end

local function dropOther(slot: number)
	local o = others[slot]
	if o then
		if o.view then o.view:destroy() end
		others[slot] = nil
		Effects.forget(slot)
	end
end

local function lerpPose(a: Types.PoseInput, b: Types.PoseInput, k: number): Types.PoseInput
	local r = table.clone(if k < 0.5 then a else b)
	r.pos, r.vel = a.pos:Lerp(b.pos, k), a.vel:Lerp(b.vel, k)
	local up = a.up:Lerp(b.up, k)
	r.up = if up.Magnitude > 1e-3 then up.Unit else Vector3.yAxis
	local function angle(x: number, y: number): number return x + ((y - x + math.pi) % (2 * math.pi) - math.pi) * k end
	r.yaw, r.pitch, r.roll = angle(a.yaw, b.yaw), angle(a.pitch, b.pitch), angle(a.roll, b.roll)
	for _, f in { "edge", "crouch", "tuck", "brake", "crash", "slip", "spray", "time" } do
		(r :: any)[f] = (a :: any)[f] + ((b :: any)[f] - (a :: any)[f]) * k
	end
	return r
end

local function playback(o: Other, now: number): Types.PoseInput?
	local s, t = o.snaps, now - PLAYBACK_DELAY
	while #s > 2 and s[2].t <= t do table.remove(s, 1) end
	local a, b = s[1], s[2]
	if not a then return nil end
	if not b then
		if now - a.t > 4 then return nil end
		return a.p
	end
	return lerpPose(a.p, b.p, math.clamp((t - a.t) / math.max(b.t - a.t, 1e-3), 0, 1.25))
end

remotes.Profile.OnClientEvent:Connect(function(p: any)
	profile = p
	UI.setProfile(p)
	refreshLook()
	if state then
		(state :: any).stats = Progress.stats(p)
		if look and (state :: any).kind ~= (look :: Types.Look).kind then (state :: any).kind = (look :: Types.Look).kind end
	end
end)
remotes.Looks.OnClientEvent:Connect(function(list: { any }, full: boolean)
	local mine = player:GetAttribute("Slot")
	local seen = {}
	for _, row in list do
		seen[row.slot] = true
		if row.slot ~= mine then
			local o = others[row.slot]
			if not row.look then
				dropOther(row.slot)
			elseif o then
				o.look, o.mountain = row.look, row.mountain
				if o.view then o.view:setLook(row.look) end
			else
				others[row.slot] = { view = nil, look = row.look, name = row.name, mountain = row.mountain, snaps = {} }
			end
		end
	end
	if full then
		for slot in others do if not seen[slot] then dropOther(slot) end end
	end
end)
remotes.Riders.OnClientEvent:Connect(function(b: buffer)
	local mine, o, n, now = player:GetAttribute("Slot"), 0, buffer.len(b), os.clock()
	while o + 2 <= n do
		local slot, len = buffer.readu8(b, o), buffer.readu8(b, o + 1)
		o += 2
		if len == 0 or o + len > n then break end
		local other = others[slot]
		if slot ~= mine and other then table.insert(other.snaps, { t = now, p = (Packet.decode(b, o)) }) end
		o += len
	end
end)
remotes.RunResult.OnClientEvent:Connect(function(result: any)
	UI.event("result", result)
	if result.ok then Audio.play("finish") end
end)
remotes.Notice.OnClientEvent:Connect(function(kind: string, text: string)
	UI.event("notice", { kind = kind, text = text })
	if kind == "coins" or kind == "flake" then Audio.play("coin") elseif kind == "unlock" then Audio.play("unlock") end
end)

UI.init({
	travel = function(id)
		if not world and loadingId == nil and player:GetAttribute("Mountain") == id then task.spawn(loadMountain, id) else remotes.Travel:FireServer(id) end
	end,
	unlock = function(id) remotes.Unlock:FireServer(id) end,
	buy = function(item) remotes.Buy:FireServer(item) end,
	equip = function(item) remotes.Equip:FireServer(item) end,
	upgrade = function(id) remotes.Upgrade:FireServer(id) end,
	startRun = startRun,
	freeRide = freeRide,
	freeSki = freeSki,
	retry = again,
	quality = function(level)
		Effects.setQuality(level)
		World.setQuality(level)
		Sky.setQuality(level)
	end,
	volume = Audio.setVolume,
})
Input.init()
Input.on("Map", function() openMenu("Trails") end)
Input.on("Mountains", function() openMenu("Mountains") end)
Input.on("Shop", function() openMenu("Shop") end)
Input.on("Retry", function() if mode == "ride" then again() end end)

local IDLE: Types.InputState = { turn = 0, tuck = false, brake = true, jump = false, spin = 0, flip = 0, grab = 0, look = Vector2.zero }

local function rideEvents(s: Types.RideState)
	for _, e in s.events do
		if e.kind == "land" or e.kind == "crash" then
			local power = math.clamp((e.power or 0) / 60, 0, 1)
			Effects.burst(s.pos, if e.kind == "crash" then math.max(power, 0.7) else power)
			CameraRig.kick(power)
			Audio.play(if e.kind == "crash" then "crash" else "land")
		elseif e.kind == "trick" and (e.points or 0) > 0 then
			remotes.Trick:FireServer(e.name, e.points)
		end
		RunTracker.event(e)
		UI.event(e.kind, e)
	end
	table.clear(s.events)
end

local function step(dt: number)
	local cam = workspace.CurrentCamera
	if not cam or not world then return end
	local now, server = os.clock(), workspace:GetServerTimeNow()
	local s = state
	if s and features then
		local input = if mode == "ride" and not UI.isOpen() then Input.read() else IDLE
		Ride.step(s, input, dt, world.field, features)
		rideEvents(s)
		if mode == "ride" then
			RunTracker.step(dt, s)
			Collectibles.step(dt, s.pos)
			CameraRig.step(dt, s, world.field, input)
		else
			CameraRig.orbit(dt, s.pos, world.field)
		end
		if view and look then
			view:update(s, dt, 1)
			Effects.rider(0, s, look :: Types.Look, true, dt)
		end
		Audio.rider(s, dt)
		UI.hud(s, RunTracker.info(), Weather.state(world.id, server).name)
		sendClock += dt
		if sendClock >= SEND_EVERY then
			sendClock %= SEND_EVERY
			remotes.State:FireServer(Packet.encode(s))
		end
	end
	local eye, full = cam.CFrame.Position, 0
	for slot, o in others do
		local p = if o.mountain == world.id then playback(o, now) else nil
		if p then
			local far = (p.pos - eye).Magnitude
			if not o.view then
				o.view = RiderView.new(o.look, true)
				o.view:setName(o.name)
			end
			-- the full model for the three nearest at most
			local close = far < (if o.view.light then 38 else 50) and full < 3
			if close then full += 1 end
			o.view:setLight(not close)
			o.view:update(p, dt, if far < 160 then 1 elseif far < 700 then 0.5 else 0)
			if far < 500 then Effects.rider(slot, p, o.look, false, dt) end
		elseif o.view then
			o.view:destroy()
			o.view = nil
		end
	end
	world:step(dt, eye)
	Weather.step(dt, cam.CFrame, server)
	Sky.step(dt, server)
	Effects.step(dt, cam.CFrame)
	Audio.step(dt, Weather.state(world.id, server).wind)
end

task.spawn(function()
	UI.loading(0, "")
	Assets.load(function(f: number) UI.loading(f * 0.5, "") end)
	local blocked = Assets.problem()
	if blocked then require(script.Note).show(blocked) end
	Audio.init()
	Effects.init()
	remotes.Ready:FireServer()
	while not profile do task.wait(0.1) end
	local function arrive()
		local id = player:GetAttribute("Mountain")
		if type(id) == "string" and (not world or world.id ~= id) then loadMountain(id) end
	end
	player:GetAttributeChangedSignal("Mountain"):Connect(arrive)
	arrive()
end)
RunService:BindToRenderStep("SummitSend", Enum.RenderPriority.Camera.Value, function(dt: number) step(math.min(dt, 0.1)) end)
