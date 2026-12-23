--!strict
-- Times one run on this client: start line, slalom gates, off-trail warning, finish. The server referees the same run by itself.
-- Free skiing is the absence of a run: the server hears nothing of it and pays tricks and flakes as it always does outside runs.
local ReplicatedStorage = game:GetService("ReplicatedStorage")
local Shared = ReplicatedStorage:WaitForChild("Shared")
local Layout = require(Shared:WaitForChild("Layout"))
local Net = require(Shared:WaitForChild("Net"))
local Progress = require(Shared:WaitForChild("Progress"))
local Types = require(Shared:WaitForChild("Types"))
local Audio = require(script.Parent:WaitForChild("Audio"))
local UI = require(script.Parent:WaitForChild("UI"))

local OFF_LIMIT = 7 -- seconds away from the trail before a run is called off (the server allows 9)
local RunTracker = {}
local remotes = Net.wait()

type Run = { follow: Layout.Follow, phase: string, t0: number, off: number, style: number, keep: number, info: Types.RunInfo }
local run: Run? = nil
local free: Types.RunInfo? = nil -- set while skiing around without a trail
local layouts: { [any]: Layout.Layout } = setmetatable({}, { __mode = "k" }) :: any
local profile: any = nil
local mountainId = ""
RunTracker.clock = os.clock
local function flakesFound(trail: number): number
	local saved = profile and profile.mountains and profile.mountains[mountainId]
	local bits, n = saved and saved.flakes and saved.flakes[Progress.key(trail)] or 0, 0
	for i = 0, Layout.FLAKES - 1 do if bit32.btest(bits, bit32.lshift(1, i)) then n += 1 end end
	return n
end
remotes.Profile.OnClientEvent:Connect(function(p: any)
	profile = p
	if run then run.info.flakes = flakesFound(run.info.trail) end
end)

function RunTracker.layout(world: any): Layout.Layout
	local l = layouts[world]
	if not l then
		l = Layout.build(world.meta)
		layouts[world] = l
	end
	return l
end

-- Puts the run in "ready": the clock starts when the rider crosses the start line.
function RunTracker.start(world: any, trail: number, mode: string)
	local meta: Types.TrailMeta = world.meta.trails[trail]
	local lay = RunTracker.layout(world).trails[trail]
	mountainId, free = world.id, nil
	local saved = profile and profile.mountains and profile.mountains[mountainId]
	run = {
		follow = Layout.follow(lay), phase = "ready", t0 = 0, off = 0, style = 0, keep = if profile then Progress.keep(profile) else 0.6,
		info = {
			active = true, mode = mode, trail = trail, name = meta.name, time = 0, progress = 0, style = 0, gates = 0,
			gatesTotal = if mode == "slalom" then #lay.gates else 0, flakes = flakesFound(trail), flakesTotal = #lay.flakes, offTrail = 0,
			best = if saved and saved.best then saved.best[Progress.key(trail)] else nil,
		},
	}
end

function RunTracker.stop()
	if run and run.phase == "riding" then remotes.RunCancel:FireServer() end
	run, free = nil, nil
end

-- Skiing around for fun: ends whatever run there was, and no start or finish line does anything until the next `start`.
function RunTracker.free()
	RunTracker.stop()
	free = {
		active = false, mode = "free", trail = 0, name = "Free Ski", time = 0, progress = 0, style = 0, gates = 0, gatesTotal = 0,
		flakes = 0, flakesTotal = 0, offTrail = 0, best = nil,
	}
end

-- The trail that begins highest: the top of the mountain.
function RunTracker.summit(meta: Types.MountainMeta): number
	local best, y = 1, -math.huge
	for i, t in meta.trails do
		if t.points[2].Y > y then best, y = i, t.points[2].Y end
	end
	return best
end

function RunTracker.step(dt: number, state: Types.RideState)
	local r = run
	if not r or r.phase == "done" then return end
	local f, info = r.follow, r.info
	local lay = f.layout
	local gate = Layout.move(f, state.pos)
	if r.phase == "ready" then
		f.passed, f.missed = 0, 0
		if f.along >= lay.start.along then
			r.phase = "riding"
			r.t0 = RunTracker.clock()
			remotes.RunStart:FireServer(info.trail, info.mode)
		end
	else
		info.time = RunTracker.clock() - r.t0 -- the server's clock does not stop in menus either
	end
	if gate ~= 0 and info.mode == "slalom" and r.phase == "riding" then
		UI.event("gate", { passed = gate > 0, count = f.passed, total = info.gatesTotal })
		if gate > 0 then Audio.play("gate") end
	end
	if math.abs(f.offset) > lay.trail.width / 2 + 70 then r.off += dt else r.off = 0 end
	info.gates, info.style = f.passed, math.floor(r.style)
	info.progress = math.clamp((f.best - lay.start.along) / (lay.finish.along - lay.start.along), 0, 1)
	info.offTrail = if r.off > 1 then math.max(0.01, OFF_LIMIT - r.off) else 0
	if r.off > OFF_LIMIT then
		if r.phase == "riding" then remotes.RunCancel:FireServer() end
		r.phase, info.active, info.offTrail = "done", false, 0
		UI.event("notice", { kind = "error", text = "Run cancelled: too far from the trail." })
	elseif r.phase == "riding" and f.along >= lay.finish.along then
		r.phase, info.active, info.progress = "done", false, 1
		remotes.RunFinish:FireServer(info.time)
	end
end

-- Every ride event passes through here, so the style score on screen matches the server's.
function RunTracker.event(e: Types.RideEvent)
	local r = run
	if not r or r.phase ~= "riding" then return end
	if e.kind == "trick" then r.style += e.points or 0 elseif e.kind == "crash" then r.style *= r.keep end
end

function RunTracker.info(): Types.RunInfo?
	return if run then run.info else free
end
return RunTracker
