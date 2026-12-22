--!strict
-- Start and finish lines, slalom gates, golden flakes and piste poles for every trail.
-- Built from the trail line alone, so the server and every client get exactly the same answer. Pure.
-- Heights follow the trail centre: whoever draws something should drop it on `field:height(x, z)`.
local Trail = require(script.Parent.Trail)
local Types = require(script.Parent.Types)

export type Line = { pos: Vector3, yaw: number, along: number }
export type Gate = { pos: Vector3, left: Vector3, right: Vector3, yaw: number, along: number, offset: number, color: string } -- ride between the two flags
export type Flake = { pos: Vector3, lift: number, along: number } -- lift: studs above the snow
export type Marker = { pos: Vector3, side: number, along: number }
export type TrailLayout = {
	trail: Trail.Trail,
	spawn: Line, -- where a run begins, a little above the start line
	start: Line,
	finish: Line,
	gates: { Gate },
	flakes: { Flake },
	markers: { Marker },
}
export type Layout = { trails: { TrailLayout } }

local Layout = {}
Layout.GATE_HALF = 9 -- half the opening of a slalom gate
Layout.FLAKES = 6
Layout.KICK = { { 14, 15, 3.0 }, { 21, 19, 5.6 }, { 30, 24, 9.4 } } -- same table as Features

local function side(p: Vector3, yaw: number, off: number): Vector3 -- + right of travel
	return Vector3.new(p.X - math.cos(yaw) * off, p.Y, p.Z + math.sin(yaw) * off)
end
Layout.side = side

local function hash(seed: number, i: number): number
	local v = (seed * 7919 + i * 104729 + 12345) % 2147483647
	v = (v * 48271) % 2147483647
	v = (v * 48271) % 2147483647
	return v / 2147483647
end

function Layout.trail(meta: Types.TrailMeta, seed: number): TrailLayout
	local tr = Trail.new(meta.points, meta.width)
	local L, W = tr.length, meta.width
	local function line(along: number): Line
		local p, yaw = tr:at(along)
		return { pos = p, yaw = yaw, along = along }
	end
	local start, finish = line(34), line(L - 46)
	local jumps = {}
	for i, j in meta.jumps do
		local along = tr:project(Vector3.new(j.x, 0, j.z))
		jumps[i] = { from = along - 40, to = along + (if j.rail then 60 else 170), jump = j, along = along }
	end
	local function clear(a: number): boolean
		for _, j in jumps do
			if a > j.from and a < j.to then return false end
		end
		return true
	end

	local gates: { Gate } = {}
	local s, n = start.along + 90, 0
	while s < finish.along - 60 do
		if clear(s) then
			n += 1
			local p, yaw = tr:at(s)
			local off = (if n % 2 == 0 then 1 else -1) * (W / 2 - Layout.GATE_HALF - 3) * (0.55 + 0.4 * hash(seed, n))
			gates[n] = { pos = side(p, yaw, off), left = side(p, yaw, off - Layout.GATE_HALF), right = side(p, yaw, off + Layout.GATE_HALF), yaw = yaw, along = s, offset = off, color = if n % 2 == 0 then "blue" else "red" }
		end
		s += 62 + 16 * hash(seed, 500 + s // 1)
	end

	-- flakes: one over each of the first kickers, the rest spread along the run away from the centre line
	local flakes: { Flake } = {}
	for _, j in jumps do
		if #flakes < 3 and not j.jump.rail then
			local k = Layout.KICK[j.jump.size + 1]
			local reach = k[1] + 16 + 8 * j.jump.size
			local x, z = j.jump.x + math.sin(j.jump.yaw) * reach, j.jump.z + math.cos(j.jump.yaw) * reach
			local p = tr:at(j.along + reach)
			table.insert(flakes, { pos = Vector3.new(x, p.Y, z), lift = k[3] + 6 + 2 * j.jump.size, along = j.along + reach })
		end
	end
	local m, k = Layout.FLAKES - #flakes, 0
	while #flakes < Layout.FLAKES do
		k += 1
		local a = start.along + (finish.along - start.along) * (k - 0.5 + 0.5 * (hash(seed, 900 + k) - 0.5)) / m
		local p, yaw = tr:at(a)
		local off = (if hash(seed, 950 + k) < 0.5 then -1 else 1) * W * (0.18 + 0.26 * hash(seed, 980 + k))
		table.insert(flakes, { pos = side(p, yaw, off), lift = 3.2, along = a })
	end
	table.sort(flakes, function(a, b) return a.along < b.along end)

	local markers: { Marker } = {}
	local a = start.along + 60
	while a < finish.along - 30 do
		local p, yaw = tr:at(a)
		for _, sd in { -1, 1 } do table.insert(markers, { pos = side(p, yaw, sd * (W / 2 + 3)), side = sd, along = a }) end
		a += 130
	end
	return { trail = tr, spawn = line(16), start = start, finish = finish, gates = gates, flakes = flakes, markers = markers }
end

function Layout.build(meta: Types.MountainMeta): Layout
	local out = {}
	for i, t in meta.trails do out[i] = Layout.trail(t, i * 31 + #t.points) end
	return { trails = out }
end

-- Follows one rider down one trail and counts gates. The client uses it for the display, the server for the truth.
export type Follow = { layout: TrailLayout, along: number, offset: number, hint: number?, best: number, nextGate: number, passed: number, missed: number, slack: number }
function Layout.follow(t: TrailLayout, slack: number?): Follow
	return { layout = t, along = 0, offset = 0, hint = nil, best = 0, nextGate = 1, passed = 0, missed = 0, slack = slack or 1.5 }
end
-- returns +1 for a gate passed, -1 for a gate missed, 0 otherwise
function Layout.move(f: Follow, pos: Vector3): number
	local a, o, hint = f.layout.trail:project(pos, f.hint)
	local a0, o0, result = f.along, f.offset, 0
	local g = f.layout.gates[f.nextGate]
	while g and a >= g.along do
		local t = if a > a0 then math.clamp((g.along - a0) / (a - a0), 0, 1) else 1
		if math.abs(o0 + (o - o0) * t - g.offset) <= Layout.GATE_HALF + f.slack then f.passed += 1; result = 1 else f.missed += 1; result = -1 end
		f.nextGate += 1
		g = f.layout.gates[f.nextGate]
	end
	f.along, f.offset, f.hint, f.best = a, o, hint, math.max(f.best, a)
	return result
end

return Layout
