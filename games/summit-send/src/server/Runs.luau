--!strict
-- Referees every run from the positions the server relayed itself. The client only says "start" and "finish".
local Shared = game:GetService("ReplicatedStorage"):WaitForChild("Shared")
local Layout = require(Shared:WaitForChild("Layout"))
local Trail = require(Shared:WaitForChild("Trail"))

export type Report = { trail: number, mode: string, time: number, style: number, air: number, gates: number, gatesTotal: number, medal: string }
type Sample = { pos: Vector3, at: number }
type Run = { trail: number, mode: string, follow: Layout.Follow, t0: number, armed: boolean, last: number, samples: number, off: number, style: number, air: number, bad: string?, wasCrashed: boolean, keep: number }
type Row = { pos: Vector3?, at: number, recent: { Sample }, jumped: number, allowance: number, lastAir: number, airBudget: number, minute: number, minutePoints: number, taken: { [string]: number }, run: Run? }

local Runs = {
	SPEED = 165, -- studs a second a rider may cover; the physics tops out near 135
	SAVED = 330, -- unused distance that may be saved up, so two seconds of lost packets are forgiven
	MEAN = 105, -- fastest believable average; expert riders average 85 at most
	OFF = 9, -- seconds away from the trail
	AIR_RATE = 1300, -- style points one second in the air can be worth
	AIR_BASE = 500,
	GROUND = 60, -- and without any air: near misses
	MINUTE = 9000, -- style points in any minute
	FLAKE_REACH = 20,
	FLAKE_AGAIN = 60, -- seconds before the same flake pays again
	MISS = 1.5, -- seconds added for a missed slalom gate
}
Runs.modes = { run = true, slalom = true, bigair = true } :: { [string]: boolean }

local rows: { [any]: Row } = {}
local function row(who: any): Row
	local r = rows[who]
	if not r then
		r = { pos = nil, at = 0, recent = {}, jumped = -math.huge, allowance = Runs.SAVED, lastAir = -math.huge, airBudget = 0, minute = 0, minutePoints = 0, taken = {}, run = nil } :: Row
		rows[who] = r
	end
	return r
end

function Runs.forget(who: any) rows[who] = nil end
function Runs.leaveMountain(who: any)
	local r = row(who)
	r.pos, r.run, r.recent, r.airBudget = nil, nil, {}, 0
	table.clear(r.taken)
end
function Runs.active(who: any): Run? return row(who).run end
function Runs.cancel(who: any) row(who).run = nil end

-- every relayed state goes through here
function Runs.sample(who: any, pos: Vector3, air: boolean, crash: number, now: number)
	local r = row(who)
	local dt = math.clamp(now - r.at, 0, 0.5)
	if r.pos then
		r.allowance = math.min(r.allowance + Runs.SPEED * (now - r.at), Runs.SAVED) - (pos - r.pos).Magnitude
		if r.allowance < 0 then
			r.jumped, r.allowance = now, Runs.SAVED
			table.clear(r.recent)
			if r.run then r.run.bad = "That was faster than anyone can ride." end
		end
	end
	if air then
		r.lastAir = now
		if r.pos then r.airBudget = math.min(r.airBudget + dt, 6) end
	elseif now - r.lastAir > 1.5 then
		r.airBudget = 0 -- landed long ago: that air can no longer be claimed
	end
	r.pos, r.at = pos, now
	table.insert(r.recent, { pos = pos, at = now })
	while #r.recent > 40 or (r.recent[1] and now - r.recent[1].at > 1.6) do table.remove(r.recent, 1) end

	local run = r.run
	if not run or run.bad then return end
	local f = run.follow
	if not run.armed then
		local a, o, i = f.layout.trail:project(pos)
		if a <= f.layout.start.along + 70 and math.abs(o) <= f.layout.trail.width / 2 + 40 then
			run.armed = true
			f.along, f.offset, f.hint, f.best = a, o, i, a
		end
		run.last = now
		return
	end
	Layout.move(f, pos)
	run.samples += 1
	if math.abs(f.offset) > f.layout.trail.width / 2 + 80 then
		run.off += now - run.last
		if run.off > Runs.OFF then run.bad = "Too long away from the trail." end
	else
		run.off = 0
	end
	local crashed = crash > 0.3
	if crashed and not run.wasCrashed then run.style *= run.keep end
	run.wasCrashed = crashed
	run.last = now
end

function Runs.start(who: any, layout: Layout.Layout, trail: any, mode: any, keep: number, now: number): (boolean, string)
	if type(trail) ~= "number" or trail % 1 ~= 0 or not layout.trails[trail] then return false, "No such trail." end
	if type(mode) ~= "string" or not Runs.modes[mode] then return false, "No such mode." end
	local r = row(who)
	local run: Run = { trail = trail, mode = mode, follow = Layout.follow(layout.trails[trail], 5), t0 = now, armed = false, last = now, samples = 0, off = 0, style = 0, air = 0, bad = nil, wasCrashed = false, keep = keep }
	r.run = run
	if r.pos and now - r.at < 0.5 then Runs.sample(who, r.pos, false, 0, now) end
	return true, ""
end

function Runs.finish(who: any, claimed: any, now: number): (Report?, string)
	local r = row(who)
	local run = r.run
	r.run = nil
	if not run then return nil, "No run in progress." end
	if type(claimed) ~= "number" or claimed ~= claimed or claimed <= 0 or claimed > 7200 then return nil, "Bad time." end
	if run.bad then return nil, run.bad :: string end
	if not run.armed then return nil, "The run has to begin at the start gate." end
	local f, elapsed = run.follow, now - run.t0
	local lay = f.layout
	if f.best < lay.finish.along - 70 then return nil, "The finish line was not reached." end
	if now - run.last > 2 or run.samples < elapsed * 4 then return nil, "The connection dropped during the run." end
	local time = if math.abs(claimed - elapsed) <= 1 then claimed else elapsed -- the client's clock is smoother, but only trusted this far
	if time < (lay.finish.along - lay.start.along) / Runs.MEAN then return nil, "That was faster than anyone can ride." end
	local gates, total = f.passed, #lay.gates
	if run.mode == "slalom" then time += (total - gates) * Runs.MISS end
	return {
		trail = run.trail, mode = run.mode, time = time, style = math.floor(run.style), air = math.floor(run.air),
		gates = if run.mode == "slalom" then gates else 0, gatesTotal = if run.mode == "slalom" then total else 0,
		medal = if run.mode == "run" then Trail.medal(lay.trail, time) else "none",
	}, ""
end

-- Points allowed for a landed trick: never more than the time in the air could earn.
function Runs.trick(who: any, name: any, points: any, now: number): (number, boolean)
	if type(name) ~= "string" or #name == 0 or #name > 80 or type(points) ~= "number" or points ~= points or points <= 0 or points > 1e6 then return 0, false end
	local r = row(who)
	if not r.pos or now - r.at > 1.5 then return 0, false end
	local allowed = math.min(points, if r.airBudget > 0.08 then Runs.AIR_BASE + Runs.AIR_RATE * r.airBudget else Runs.GROUND)
	r.airBudget = 0
	if now - r.minute > 60 then r.minute, r.minutePoints = now, 0 end
	allowed = math.floor(math.clamp(allowed, 0, Runs.MINUTE - r.minutePoints))
	r.minutePoints += allowed
	local run = r.run
	local inRun = run ~= nil and run.armed and not run.bad
	if run and inRun then
		run.style += allowed
		run.air = math.max(run.air, allowed)
	end
	return allowed, inRun
end

function Runs.flake(who: any, layout: Layout.Layout, trail: any, index: any, now: number): boolean
	if type(trail) ~= "number" or type(index) ~= "number" or trail % 1 ~= 0 or index % 1 ~= 0 then return false end
	local t = layout.trails[trail]
	local flake = t and t.flakes[index]
	local r = row(who)
	if not flake or now - r.jumped < 1.5 then return false end
	local k = trail .. "/" .. index
	if r.taken[k] and now - r.taken[k] < Runs.FLAKE_AGAIN then return false end
	for i, s in r.recent do
		local a = if i > 1 then r.recent[i - 1].pos else s.pos
		local dx, dz = s.pos.X - a.X, s.pos.Z - a.Z
		local l2 = dx * dx + dz * dz
		local u = if l2 > 0 then math.clamp(((flake.pos.X - a.X) * dx + (flake.pos.Z - a.Z) * dz) / l2, 0, 1) else 0
		local ex, ez = a.X + dx * u - flake.pos.X, a.Z + dz * u - flake.pos.Z
		if ex * ex + ez * ez <= Runs.FLAKE_REACH ^ 2 and math.abs(s.pos.Y - flake.pos.Y) < 60 then
			r.taken[k] = now
			return true
		end
	end
	return false
end
return Runs
