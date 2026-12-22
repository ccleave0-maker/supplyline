--!strict
--!native
-- Skis and snowboards on snow. A point rides the real height field; the edge angle bends its path, whatever the edge
-- cannot hold becomes a skid that scrubs speed and throws snow. Pure: no services, no instances.
local Types = require(script.Parent.Types)
local Features = require(script.Parent.Features)
local Tricks = require(script.Parent.Tricks)

local Ride = {}

type Internal = Types.RideState & {
	px: number, py: number, pz: number,
	vx: number, vy: number, vz: number,
	ux: number, uy: number, uz: number,
	ctl: number, -- edge asked for by the rider, before speed limits the lean
	mu: number, hold: number, -- smoothed friction and grip of the snow
	ramp: number, -- rail whose snow ramp is under us
	kick: number, skipKick: number, -- kicker being ridden, kicker entered from the side (ignored)
	railId: number, railAlong: number, railTime: number, railTurn: number, railOff: number,
	wSpin: number, wFlip: number, flips: number,
	grabs: { number },
	y0: number, fromSwitch: boolean,
	squash: number, -- landing compression
	crashTotal: number,
	side: number, -- skid side while braking a board
	switchTime: number, revert: number,
	near: number, nearGap: number, nearClock: number,
	comboClock: number, stuck: number,
}

Ride.GRAVITY = 42
local G = Ride.GRAVITY
local STEP = 1 / 120
local TOP = 104 -- soft speed limit, studs/s
local WALL_SOFT, WALL_HARD = 74, 46
local BODY = 0.9

--                 powder groomed rock  ice
local MU = { 0.034, 0.016, 0.30, 0.008 }
local GRIP = { 0.86, 1.0, 0.7, 0.45 }
local SNOW = { 1.35, 0.95, 0.25, 0.4 } -- how much there is to throw

local sin, cos, sqrt, abs, min, max, clamp, exp, atan2, pi, floor, ceil, sign = math.sin, math.cos, math.sqrt, math.abs, math.min, math.max, math.clamp, math.exp, math.atan2, math.pi, math.floor, math.ceil, math.sign
local function wrap(a: number): number return (a + pi) % (2 * pi) - pi end
local function lerp(a: number, b: number, t: number): number return a + (b - a) * t end
local function toward(a: number, b: number, d: number): number return if a < b then min(b, a + d) else max(b, a - d) end

function Ride.new(kind: Types.Kind, stats: Types.Stats, spawn: { pos: Vector3, yaw: number }): Types.RideState
	local p = spawn.pos
	local s: Internal = {
		kind = kind, stats = stats, pos = p, vel = Vector3.zero, yaw = spawn.yaw, up = Vector3.new(0, 1, 0), pitch = 0, roll = 0,
		edge = 0, crouch = 0.2, tuck = 0, brake = 0, grab = 0, air = false, rail = false, switch = false, crash = 0, slip = 0, spray = 0, surface = 1, time = 0,
		speed = 0, airTime = 0, spin = 0, load = 0, crashTime = 0, combo = 0, trail = nil, events = {},
		px = p.X, py = p.Y, pz = p.Z, vx = 0, vy = 0, vz = 0, ux = 0, uy = 1, uz = 0,
		ctl = 0, mu = MU[2], hold = 1, ramp = 0, kick = 0, skipKick = 0, railId = 0, railAlong = 0, railTime = 0, railTurn = 0, railOff = 0,
		wSpin = 0, wFlip = 0, flips = 0, grabs = { 0, 0, 0, 0 }, y0 = p.Y, fromSwitch = false, squash = 0, crashTotal = 2, side = 0, switchTime = 0, revert = 0,
		near = 0, nearGap = 9, nearClock = 0, comboClock = 0, stuck = 0,
	}
	return s
end

-- Height and slope of whatever is under (x, z): snow, or the kicker the rider is on.
local function ground(s: Internal, x: number, z: number, field: Features.Field, features: Features.Features): (number, number, number)
	local h = field:height(x, z)
	if s.kick ~= 0 then
		local kh, slope = features:kick(s.kick, x, z)
		if kh > h then
			local r = features.kickers[s.kick]
			return kh, slope * r.dx, slope * r.dz
		end
	elseif s.ramp ~= 0 then
		local r = features.rails[s.ramp]
		local d = ((x - r.x) * r.dx + (z - r.z) * r.dz) / r.c
		local kh = features:railHeight(s.ramp, d)
		if kh > h then
			local slope = (features:railHeight(s.ramp, d + 0.2) - features:railHeight(s.ramp, d - 0.2)) / (0.4 * r.c)
			return kh, slope * r.dx, slope * r.dz
		end
	end
	local n = field:normal(x, z)
	local ny = max(n.Y, 0.05)
	return h, -n.X / ny, -n.Z / ny
end

local function takeoff(s: Internal)
	s.air, s.rail = true, false
	s.airTime, s.spin, s.flips, s.wFlip = 0, 0, 0, 0
	s.wSpin = s.edge * 0.8
	s.grabs[1], s.grabs[2], s.grabs[3], s.grabs[4] = 0, 0, 0, 0
	s.kick, s.ramp, s.y0, s.fromSwitch = 0, 0, s.py, s.switch
	table.insert(s.events, { kind = "takeoff", power = s.speed })
end
local function pop(s: Internal, boost: number)
	local v = (7.5 + 6.5 * s.stats.pop) * (0.4 + 0.6 * s.load) * (if s.kind == "board" then 1.08 else 1) * boost
	s.vx += s.ux * v
	s.vy += s.uy * v
	s.vz += s.uz * v
	s.load = 0
end
local function wreck(s: Internal, power: number)
	if s.crashTime > 0 then return end
	s.crashTotal = clamp(1.3 + power / 60, 1.4, 2.4)
	s.crashTime, s.crash = s.crashTotal, 1
	s.combo, s.load, s.grab, s.pitch, s.roll, s.wSpin, s.wFlip, s.kick = 0, 0, 0, 0, 0, 0, 0, 0
	s.rail, s.near, s.ramp = false, 0, 0
	table.insert(s.events, { kind = "crash", power = power })
end
local function score(s: Internal, name: string, points: number, clean: boolean, chain: boolean)
	if chain then
		s.combo += 1
		s.comboClock = 7
	end
	table.insert(s.events, { kind = "trick", name = name, points = floor(points * (if clean then 1 else 0.5) * Tricks.multiplier(s.combo) / 5 + 0.5) * 5, clean = clean })
end

local function land(s: Internal, gx: number, gz: number, surface: number)
	local m = 1 / sqrt(1 + gx * gx + gz * gz)
	local nx, ny, nz = -gx * m, m, -gz * m
	local into = -(s.vx * nx + s.vy * ny + s.vz * nz)
	local tx, ty, tz = s.vx + nx * into, s.vy + ny * into, s.vz + nz * into
	local flat = sqrt(tx * tx + tz * tz)
	local err, switch = 0, s.switch
	if flat > 7 then
		err = wrap(s.yaw - atan2(tx, tz))
		switch = abs(err) > pi / 2
		if switch then err = wrap(err - pi) end
	end
	local over = wrap(s.pitch)
	local limit = 56 + 12 * s.stats.pop + (if surface == 0 then 14 elseif surface == 2 then -12 else 0)
	local hard = into / limit
	if s.crashTime > 0 then
		s.vx, s.vy, s.vz = tx * 0.8, ty * 0.8, tz * 0.8
	elseif abs(err) > 1.05 or abs(over) > 1.0 or hard > 1 then
		s.vx, s.vy, s.vz = tx * 0.6, ty * 0.6, tz * 0.6
		s.air = false
		wreck(s, max(into, flat * 0.4))
	else
		local clean = abs(err) < 0.5 and abs(over) < 0.5 and hard < 0.8
		local keep = if clean then 1 else 0.86
		s.vx, s.vy, s.vz = tx * keep, ty * keep, tz * keep
		s.switch = switch
		table.insert(s.events, { kind = "land", power = into, clean = clean })
		local name, points = Tricks.name({ kind = s.kind, spin = s.spin, flips = s.flips, grabs = s.grabs, airTime = s.airTime, fromSwitch = s.fromSwitch, toSwitch = switch, drop = s.y0 - s.py })
		if name ~= "" then
			score(s, name, points, clean, true)
			if clean then
				local boost = 1 + min(0.06, points / 12000)
				s.vx *= boost; s.vy *= boost; s.vz *= boost
			end
		end
	end
	s.air, s.airTime, s.spin, s.flips, s.pitch, s.grab, s.wSpin, s.wFlip = false, 0, 0, 0, 0, 0, 0, 0
	s.squash = clamp(into / 34, 0.1, 1)
end

local function obstacles(s: Internal, h: number, features: Features.Features)
	s.nearClock = max(0, s.nearClock - h)
	local id, gap, nx, nz = features:hit(s.px, s.py, s.pz, 3)
	if id ~= s.near and s.near ~= 0 then
		if s.crashTime <= 0 and s.nearGap < 2.4 and s.nearClock <= 0 then
			score(s, "Near Miss", 30 + 5 * floor((2.4 - s.nearGap) * 6), true, false)
			s.nearClock = 1.2
		end
		s.near, s.nearGap = 0, 9
	end
	if id == 0 then return end
	local v = sqrt(s.vx * s.vx + s.vz * s.vz)
	if features.soft[id] then
		if gap < BODY then
			local k = exp(-1.6 * h)
			s.vx *= k; s.vz *= k
			s.spray = 1
		end
		return
	end
	if v > 40 and s.crashTime <= 0 then s.near, s.nearGap = id, min(s.nearGap, gap) end
	if gap < BODY then
		local into = -(s.vx * nx + s.vz * nz)
		s.px += nx * (BODY - gap)
		s.pz += nz * (BODY - gap)
		if into > 0 then
			if s.crashTime <= 0 and into > 15 then
				s.vx = (s.vx + nx * into * 1.35) * 0.5
				s.vz = (s.vz + nz * into * 1.35) * 0.5
				wreck(s, into)
			else
				-- a glancing touch: slide round it, and turn the gear with the new direction
				s.vx += nx * into * 1.1
				s.vz += nz * into * 1.1
				s.yaw += wrap(atan2(s.vx, s.vz) + (if s.switch then pi else 0) - s.yaw) * min(1, 10 * h)
			end
		end
		if v < 12 and s.crashTime <= 0 and not s.air then
			-- pressed against the bark: step round it
			local hx, hz = sin(s.yaw), cos(s.yaw)
			local t = if nx * hz - nz * hx > 0 then -1 else 1
			local tx, tz = nz * t, -nx * t
			s.vx += (tx + nx * 0.4) * 40 * h
			s.vz += (tz + nz * 0.4) * 40 * h
			s.yaw += wrap(atan2(tx, tz) - s.yaw) * min(1, 6 * h)
			s.switch = false
		end
	end
end

-- Keeps everyone on the open mountain: a push that grows toward the edge, then a stop.
local function wall(s: Internal, h: number, features: Features.Features)
	local d, nx, nz = features:edge(s.px, s.pz)
	if d >= WALL_SOFT then return end
	local pen = clamp((WALL_SOFT - d) / (WALL_SOFT - WALL_HARD), 0, 1.5)
	local out = -(s.vx * nx + s.vz * nz)
	local push = max(0, out) * min(1, pen * 7 * h) + 26 * pen * h
	s.vx += nx * push
	s.vz += nz * push
	if d < WALL_HARD then
		s.px += nx * min(WALL_HARD - d, 1 + 60 * h)
		s.pz += nz * min(WALL_HARD - d, 1 + 60 * h)
	end
	if not s.air and out > 0 then
		s.yaw += wrap(atan2(s.vx + nx * 8, s.vz + nz * 8) + (if s.switch then pi else 0) - s.yaw) * min(1, 5 * pen * h)
	end
end

local function flying(s: Internal, input: Types.InputState, h: number, field: Features.Field, features: Features.Features)
	local stats, board = s.stats, s.kind == "board"
	s.airTime += h
	s.vy -= G * h
	local sp = sqrt(s.vx * s.vx + s.vy * s.vy + s.vz * s.vz)
	local drag = 1 - 0.0006 * sp * h
	s.vx *= drag; s.vy *= drag; s.vz *= drag
	local oldY = s.py
	s.px += s.vx * h
	s.py += s.vy * h
	s.pz += s.vz * h
	local g, gx, gz = ground(s, s.px, s.pz, field, features)
	local id = features:kickerAt(s.px, s.pz)
	if id ~= 0 then
		local kh, slope = features:kick(id, s.px, s.pz)
		if kh > g and oldY > kh - 1.5 then
			local r = features.kickers[id]
			g, gx, gz = kh, slope * r.dx, slope * r.dz
			if s.py <= g then s.kick = id end
		end
	end
	local closing = gx * s.vx + gz * s.vz - s.vy
	local eta = if closing > 0.5 then max(0, s.py - g) / closing else 9

	if s.crashTime <= 0 then
		-- rotation: hold to spin, let go to spot the landing
		local want = if input.spin ~= 0 then input.spin else input.turn
		local rate = (6.0 + 3.4 * stats.spin) * (if board then 1.04 else 1)
		s.wSpin += (want * rate - s.wSpin) * min(1, (if want ~= 0 then 6 else 6.5) * h)
		s.wFlip += (input.flip * (5.0 + 2.4 * stats.spin) - s.wFlip) * min(1, (if input.flip ~= 0 then 7 else 5) * h)
		if eta < 0.8 then
			local v = sqrt(s.vx * s.vx + s.vz * s.vz)
			if abs(want) < 0.15 and v > 7 then
				local e = wrap(s.yaw - atan2(s.vx, s.vz))
				if abs(e) > pi / 2 then e = wrap(e - pi) end
				if abs(e) < 1.25 then s.wSpin += (clamp(e * 7, -4.2, 4.2) - s.wSpin) * min(1, 12 * h) end
			end
			if input.flip == 0 then
				local e = wrap(s.pitch)
				if abs(e) < 1.5 then s.wFlip += (clamp(-e * 7, -4.4, 4.4) - s.wFlip) * min(1, 12 * h) end
			end
		end
		s.yaw -= s.wSpin * h
		s.spin += s.wSpin * h
		s.pitch += s.wFlip * h
		s.flips += s.wFlip * h
		local cork = if abs(s.wSpin) > 2.5 and abs(s.wFlip) > 2 and eta > 0.35 then sign(s.wSpin) * 0.65 else 0
		s.roll += (cork - s.roll) * min(1, (if cork == 0 then 7 else 4) * h)
		local grab = if input.grab > 0 and eta > 0.12 then clamp(floor(input.grab), 1, 4) else 0
		s.grab = grab
		if grab > 0 then s.grabs[grab] += h end
	end
	-- level out, then meet the slope
	local k = min(1, (if eta < 0.6 then 7 else 1.2) * h)
	local m = 1 / sqrt(1 + gx * gx + gz * gz)
	local tx, ty, tz = 0, 1, 0
	if eta < 0.6 then tx, ty, tz = -gx * m, m, -gz * m end
	s.ux += (tx - s.ux) * k; s.uy += (ty - s.uy) * k; s.uz += (tz - s.uz) * k

	if s.crashTime <= 0 then
		local rail, along, off = features:railAt(s.px, s.pz, 2.4)
		if rail ~= 0 and along > -2 and along < Features.RAIL_LENGTH - 3 then
			local rh = features:railHeight(rail, along)
			if s.py <= rh + 0.15 and oldY >= rh - 1.2 and s.vy < 4 then
				local r = features.rails[rail]
				local v = s.vx * r.dx + s.vz * r.dz
				if v > 6 then
					s.railId, s.railAlong, s.railTime, s.railTurn, s.railOff = rail, along, 0, 0, off
					local name, points = Tricks.name({ kind = s.kind, spin = s.spin, flips = s.flips, grabs = s.grabs, airTime = s.airTime, fromSwitch = s.fromSwitch, toSwitch = false, drop = 0 })
					if name ~= "" then score(s, name .. " to Rail", points, true, true) end
					s.air, s.rail, s.airTime, s.spin, s.flips, s.pitch, s.grab = false, true, 0, 0, 0, 0, 0
					s.speed = v
					table.insert(s.events, { kind = "rail" })
					return
				end
			end
		end
	end
	if s.py <= g then
		s.py = g
		local surface = if s.kick ~= 0 then 1 else field:surface(s.px, s.pz)
		land(s, gx, gz, surface)
	end
end

local function grinding(s: Internal, input: Types.InputState, h: number, features: Features.Features)
	local r = features.rails[s.railId]
	local v = s.speed
	v += (-G * r.s - 0.03 * G - 0.0012 * v * v) * h
	v = max(v, 5)
	s.speed = v
	s.railAlong += v * h
	s.railTime += h
	s.railOff *= exp(-9 * h)
	local want = if input.spin ~= 0 then input.spin else input.turn
	s.wSpin += (want * 5.5 - s.wSpin) * min(1, 9 * h)
	s.yaw -= s.wSpin * h
	s.railTurn = max(s.railTurn, abs(sin(s.yaw - r.yaw)))
	local a = s.railAlong
	s.px = r.x + r.dx * a * r.c - r.dz * s.railOff
	s.pz = r.z + r.dz * a * r.c + r.dx * s.railOff
	s.py = features:railHeight(s.railId, a)
	s.vx, s.vy, s.vz = r.dx * r.c * v, r.s * v, r.dz * r.c * v
	local k = min(1, 10 * h)
	s.ux += (-r.dx * r.s - s.ux) * k; s.uy += (r.c - s.uy) * k; s.uz += (-r.dz * r.s - s.uz) * k
	local leave = a >= r.length
	if input.jump then
		s.load = min(1, s.load + h / 0.4)
	elseif s.load > 0 then
		leave = true
	end
	if leave then
		local name, points = Tricks.rail(s.kind, math.asin(min(1, s.railTurn)), s.railTime)
		table.insert(s.events, { kind = "railEnd", name = name, points = points })
		score(s, name, points, true, true)
		local w = s.wSpin
		if s.load > 0 then pop(s, 1) else s.vy += 3.5 end
		takeoff(s)
		s.wSpin = w
	end
end

local function mount(s: Internal, rail: number, along: number, off: number, speed: number)
	s.railId, s.railAlong, s.railTime, s.railTurn, s.railOff = rail, along, 0, 0, off
	s.rail, s.speed, s.wSpin, s.ramp = true, speed, 0, 0
	table.insert(s.events, { kind = "rail" })
end

local function riding(s: Internal, input: Types.InputState, h: number, field: Features.Field, features: Features.Features)
	local stats, board = s.stats, s.kind == "board"
	local down = s.crashTime > 0
	local x, z = s.px, s.pz
	local _, gx, gz = ground(s, x, z, field, features)
	local v = sqrt(s.vx * s.vx + s.vy * s.vy + s.vz * s.vz)
	local surface = if s.kick ~= 0 then 1 else field:surface(x, z)
	s.surface = surface
	local blend = min(1, 9 * h)
	s.mu += (MU[surface + 1] - (if surface == 0 then 0.014 * stats.float else 0) - s.mu) * blend
	s.hold += (GRIP[surface + 1] - s.hold) * blend

	local turn = if down then 0 else clamp(input.turn, -1, 1)
	local brake = not down and input.brake
	local tuck = not down and input.tuck and not brake
	s.brake = toward(s.brake, if brake then 1 else 0, 5 * h)
	s.tuck = toward(s.tuck, if tuck and v > 14 then 1 else 0, 4 * h)

	-- ---- steering: the edge first, then the gear follows it
	local quick = if board then 3.9 + 1.8 * stats.turn else 5.6 + 2.6 * stats.turn
	if s.ctl * turn < 0 then quick *= 1.35 end
	s.ctl = toward(s.ctl, turn * (1 - 0.35 * s.tuck), quick * h)
	local way = if s.switch then -1 else 1
	local travel = if v > 1.5 then atan2(s.vx, s.vz) else s.yaw + (if s.switch then pi else 0)
	local delta = wrap(s.yaw + (if s.switch then pi else 0) - travel) -- + = gear points left of travel
	local aMax = (if board then lerp(64, 98, stats.turn) else lerp(72, 108, stats.turn)) * (0.55 + 0.45 * s.hold)
	local pivot = if board then 2.2 + 0.7 * stats.turn else 2.6 + 0.8 * stats.turn
	local omega = s.ctl * min(pivot * min(1, 0.45 + v / 40), aMax * 1.1 / max(v, 1))
	local grab, scrub = 1, 0.55
	local sideways = brake and v > 9 and (board or abs(turn) > 0.45)
	if down then
		omega, grab, scrub = 0, 0, 0
	elseif sideways then
		-- hockey stop, or a board thrown across the slope (heel side unless you steer the other way)
		if abs(turn) > 0.3 then s.side = -sign(turn) elseif s.side == 0 then s.side = 1 end
		local want = s.side * (if board then 1.3 else 1.15)
		s.yaw += clamp(wrap(want - delta) * 9, -6, 6) * h
		grab, scrub = 0.12, if board then 0.86 else 0.92
		omega = 0
		local bend = turn * 0.75 * h -- a skid can still be steered
		local c, d = cos(bend), sin(bend)
		s.vx, s.vz = s.vx * c - s.vz * d, s.vz * c + s.vx * d
	else
		s.side = 0
		if brake then omega *= 0.75 end
		-- do not let the gear run far ahead of the turn
		if -omega * delta > 0 then omega *= clamp(1 - (abs(delta) - 0.32) / 0.4, 0, 1) end
	end
	s.yaw -= omega * h
	if s.revert ~= 0 then -- skis swing back to pointing forward
		local d = clamp(s.revert, -7 * h, 7 * h)
		s.yaw += d
		s.revert -= d
	end

	-- ---- gear axes on the slope
	local m = 1 / sqrt(1 + gx * gx + gz * gz)
	local nx, ny, nz = -gx * m, m, -gz * m
	local fx, fz = sin(s.yaw), cos(s.yaw)
	local fy = gx * fx + gz * fz
	local q = 1 / sqrt(1 + fy * fy)
	fx *= q; fy *= q; fz *= q
	local rx, ry, rz = fy * nz - fz * ny, fz * nx - fx * nz, fx * ny - fy * nx
	local along, side = (s.vx * fx + s.vy * fy + s.vz * fz), (s.vx * rx + s.vy * ry + s.vz * rz)

	-- gravity: free along the gear, held by the edges across it
	local free = if down or sideways then 1 else 1 - 0.93 * s.hold
	along -= G * fy * h
	side -= G * ry * free * h

	if not down then
		-- the edge turns sideways slide into forward glide, as fast as the snow can take it
		local speed = sqrt(along * along + side * side)
		if speed > 0.5 and s.revert == 0 then
			local a = atan2(side, along * way)
			local step = aMax * 1.04 * grab / max(speed, 6) * h
			a -= clamp(a, -step, step)
			along, side = cos(a) * speed * way, sin(a) * speed
		end
		-- slow or facing uphill: skate, and let the slope pull the nose round
		local fall = sqrt(gx * gx + gz * gz)
		local toFall = if fall > 0.02 then wrap(atan2(-gx, -gz) - (s.yaw + (if s.switch then pi else 0))) else 0
		if not brake then
			if abs(turn) < 0.1 then s.yaw += clamp(toFall, -1, 1) * 0.3 * min(fall, 0.8) * h end
			local ahead = along * way
			if ahead < 9 then
				ahead += ((if ahead < 0 then 26 else 11) + G * clamp(fy * way, 0, 0.7)) * h -- herringbone up a short rise
				if abs(turn) < 0.1 and abs(toFall) > 0.9 or fy * way > 0.03 and abs(toFall) > 0.3 then s.yaw += sign(toFall) * 1.7 * h end
			elseif tuck and ahead < 22 then
				ahead += (7.5 + 0.7 * G * clamp(fy * way, 0, 0.5)) * h
			end
			along = ahead * way
		end
	end

	-- ---- what slows you down
	local speed = sqrt(along * along + side * side)
	if speed > 1e-3 then
		local skid = abs(side) / speed
		local k = lerp(0.0041, 0.0029, stats.speed) * (1 - 0.4 * s.tuck) * (if board then 1.07 else 1)
		if surface == 0 then k += 0.0004 + 0.0014 * (1 - stats.float) * (if board then 0.8 else 1) end
		local slow = k * speed * speed + s.mu * G + G * scrub * skid * (0.4 + 0.6 * s.hold) + 0.05 * G * abs(s.ctl)
		if brake and not sideways then slow += 27 * (0.5 + 0.5 * s.hold) end
		if down then slow = 0.62 * G + 0.004 * speed * speed end
		if speed > TOP then slow += 0.05 * (speed - TOP) ^ 2 end
		local f = max(0, speed - slow * h) / speed
		along *= f
		side *= f
		speed *= f
	end
	s.vx, s.vy, s.vz = fx * along + rx * side, fy * along + ry * side, fz * along + rz * side
	s.slip = side
	local lean = clamp(speed / 26, 0.18, 1)
	local e = s.ctl * lean
	if abs(side) > 7 and (sideways or s.revert ~= 0) then e = -sign(side) * clamp(abs(side) / 40, 0.2, 0.62) end
	s.edge += (e - s.edge) * min(1, 14 * h)

	-- ---- steering onto rails
	if not down then
		local rail, d, off = features:railAt(x, z, 5.5)
		if rail ~= 0 then
			local r = features.rails[rail]
			local onto = s.vx * r.dx + s.vz * r.dz
			if d < -1.6 then
				if onto > 0.86 * speed and speed > 12 and s.kick == 0 then
					local pull = off * min(1, 2.6 * h)
					s.px += r.dz * pull
					s.pz -= r.dx * pull
					s.yaw += wrap(r.yaw + (if s.switch then pi else 0) - s.yaw) * min(1, 2.2 * h)
				end
			elseif d < 3 and abs(off) < 1.8 and onto > 8 and s.py > features:railHeight(rail, d) - 1.4 then
				mount(s, rail, d, off, speed)
				return
			end
		end
	end

	obstacles(s, h, features)
	wall(s, h, features)

	-- ---- move, then decide whether the snow is still there
	local oldKick = s.kick
	x, z = s.px + s.vx * h, s.pz + s.vz * h
	if s.kick == 0 then
		local id = features:kickerAt(x, z)
		if id == 0 then
			s.skipKick = 0
		elseif id ~= s.skipKick then
			local r = features.kickers[id]
			local _, _, a = features:kick(id, x, z)
			if a < r.length * 0.22 + 1 and s.vx * r.dx + s.vz * r.dz > 0 then s.kick = id else s.skipKick = id end
		end
	else
		local r = features.kickers[s.kick]
		local _, _, a, off = features:kick(s.kick, x, z)
		if a > r.length then
			-- over the lip
			s.px, s.pz = x, z
			s.py += s.vy * h
			if s.load > 0 then pop(s, 1.2) else s.vy += 1.5 end
			takeoff(s)
			return
		elseif a < -0.5 or abs(off) > r.width / 2 then
			s.kick, s.skipKick = 0, s.kick
		end
	end
	if s.kick == 0 and not down then
		local rail, d, off = features:railAt(x, z, 1.9)
		if rail ~= 0 and s.ramp == rail and d >= -1.6 and speed > 8 then
			mount(s, rail, d, off, speed)
			return
		elseif rail ~= 0 and d > -9 and d < 0 then
			local r = features.rails[rail]
			if s.ramp ~= 0 or d < -6 and s.vx * r.dx + s.vz * r.dz > 0.7 * speed then s.ramp = rail end
		else
			s.ramp = 0
		end
	else
		s.ramp = 0
	end
	local g, hx, hz = ground(s, x, z, field, features)
	local rise = hx * s.vx + hz * s.vz
	if (s.vy - rise) / h > G * 1.1 or s.py + s.vy * h > g + 1.2 then
		-- legs soak up small bumps; a real drop opens a gap within a third of a second
		local gap = s.py + s.vy * h - g
		for i = 1, 3 do
			local t = i * 0.11
			gap = max(gap, s.py + s.vy * t - G / 2 * t * t - field:height(s.px + s.vx * t, s.pz + s.vz * t))
		end
		if gap > 1.9 and speed > 8 then
			s.px, s.pz = x, z
			s.py = max(g, s.py + s.vy * h)
			if s.load > 0.5 then pop(s, 0.7) end
			takeoff(s)
			return
		end
	end
	s.px, s.pz, s.py = x, z, g
	-- follow the snow without gaining or losing energy, except in a hard compression
	local before = sqrt(s.vx * s.vx + s.vy * s.vy + s.vz * s.vz)
	local jolt = rise - s.vy
	s.vy = rise
	local after = sqrt(s.vx * s.vx + s.vy * s.vy + s.vz * s.vz)
	if after > 1e-3 then
		local f = before / after * (if jolt > 9 then 1 - clamp((jolt - 9) / 60, 0, 0.35) else 1)
		s.vx *= f; s.vy *= f; s.vz *= f
	end
	s.squash = max(s.squash, clamp(jolt / h / 700, 0, 0.45))
	local k = min(1, 11 * h)
	s.ux += (nx - s.ux) * k; s.uy += (ny - s.uy) * k; s.uz += (nz - s.uz) * k

	-- ---- jump: hold to load, let go to pop
	if not down then
		if input.jump then
			s.load = min(1, s.load + h / 0.42)
		elseif s.load > 0 then
			pop(s, if oldKick ~= 0 then 1.15 else 1)
			takeoff(s)
			return
		end
	end

	-- ---- riding backwards on skis: swing round after a moment
	if s.switch and not down then
		s.switchTime += h
		if not board and s.switchTime > 1.4 and s.revert == 0 and not input.jump and s.kick == 0 then
			s.revert = if s.ctl > 0 then -pi else pi
			s.switch = false
		end
	else
		s.switchTime = 0
	end

	local throw = (max(0, abs(side) - 1.5) / 20 + abs(s.edge) * speed / 95 + (if brake and not sideways then speed / 55 else 0) + (if surface == 0 then speed / 190 else 0)) * SNOW[surface + 1]
	if down then throw = speed / 28 end
	s.spray += (clamp(throw, 0, 1) - s.spray) * min(1, 16 * h)
end

local function sub(s: Internal, input: Types.InputState, h: number, field: Features.Field, features: Features.Features)
	if s.crashTime > 0 then
		s.crashTime = max(0, s.crashTime - h)
		s.crash = s.crashTime / s.crashTotal
		if s.crashTime == 0 then
			if s.air then
				s.crashTime = h -- wait for the ground
			else
				local _, gx, gz = ground(s, s.px, s.pz, field, features)
				s.crash, s.switch, s.ctl, s.edge, s.pitch, s.roll, s.revert = 0, false, 0, 0, 0, 0, 0
				local v = sqrt(s.vx * s.vx + s.vz * s.vz)
				s.yaw = if v > 5 then atan2(s.vx, s.vz) elseif abs(gx) + abs(gz) > 0.02 then atan2(-gx, -gz) else s.yaw
				table.insert(s.events, { kind = "recover" })
			end
		end
	end
	if s.combo > 0 and not s.air and not s.rail then
		s.comboClock -= h
		if s.comboClock <= 0 then s.combo = 0 end
	end
	s.squash = max(0, s.squash - 2.6 * h)
	if s.air then
		flying(s, input, h, field, features)
		obstacles(s, h, features)
		wall(s, h, features)
		s.spray = max(0, s.spray - 5 * h)
		s.slip = 0
		s.tuck, s.brake = max(0, s.tuck - 3 * h), max(0, s.brake - 4 * h)
		s.edge += ((if input.spin ~= 0 then input.spin else input.turn) * 0.25 - s.edge) * min(1, 5 * h)
	elseif s.rail then
		grinding(s, input, h, features)
		s.spray, s.slip, s.tuck, s.brake = 0, 0, 0, 0
		s.edge *= 1 - min(1, 8 * h)
	else
		riding(s, input, h, field, features)
	end
	local bend = if s.air then 0.4 else 0.16 + 0.28 * s.tuck + 0.1 * abs(s.edge)
	bend = max(bend, s.load * 0.95, s.squash)
	s.crouch += (clamp(bend, 0, 1) - s.crouch) * min(1, 11 * h)
end

function Ride.step(state: Types.RideState, input: Types.InputState, dt: number, field: Features.Field, features: Features.Features)
	local s = state :: Internal
	if dt <= 0 then return end
	dt = min(dt, 0.25)
	local n = ceil(dt / STEP - 1e-6)
	local h = dt / n
	for _ = 1, n do sub(s, input, h, field, features) end
	s.time += dt
	if s.px ~= s.px or s.py ~= s.py or s.vx ~= s.vx or s.vy ~= s.vy or s.yaw ~= s.yaw then
		-- never let a bad number escape: stand still where we last were
		local p = s.pos
		s.px, s.py, s.pz, s.vx, s.vy, s.vz = p.X, p.Y, p.Z, 0, 0, 0
		s.ux, s.uy, s.uz, s.edge, s.ctl, s.pitch, s.roll, s.wSpin, s.wFlip, s.air, s.rail, s.kick = 0, 1, 0, 0, 0, 0, 0, 0, 0, false, false, 0
		if s.yaw ~= s.yaw then s.yaw = 0 end
	end
	s.yaw = wrap(s.yaw)
	s.pos = Vector3.new(s.px, s.py, s.pz)
	s.vel = Vector3.new(s.vx, s.vy, s.vz)
	s.speed = s.vel.Magnitude
	local um = sqrt(s.ux * s.ux + s.uy * s.uy + s.uz * s.uz)
	s.up = if um > 1e-4 then Vector3.new(s.ux / um, s.uy / um, s.uz / um) else Vector3.new(0, 1, 0)
end

return Ride
