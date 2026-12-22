--!strict
--!native
-- The snow thrown by skis and boards: a small particle simulation made of picture cards.
-- Pure (no services), so Lune can run it; Effects.luau draws the result.
local Powder = {}

export type Card = {
	cell: number, -- picture in the snow atlas
	sheet: boolean, -- stretched along its flight instead of facing the camera flat on
	x: number, y: number, z: number,
	vx: number, vy: number, vz: number,
	age: number, life: number,
	s0: number, s1: number, -- size at birth and death, studs
	stretch: number,
	roll: number, rollRate: number,
	alpha: number,
	drag: number, grav: number,
	floor: number, -- last known snow height below
	tint: Color3?,
	slot: any, -- the part drawing this card, owned by Effects
}
export type Sim = { cards: { Card }, n: number, cap: number, dead: { Card }, wind: Vector3, seed: number, tick: number, acc: { [string]: { number } } }
type Rider = {
	pos: Vector3, vel: Vector3, yaw: number, up: Vector3, edge: number, brake: number, crash: number, slip: number, spray: number,
	surface: number, air: boolean, rail: boolean, kind: string, crouch: number,
}

function Powder.new(cap: number, seed: number?): Sim
	return { cards = {}, n = 0, cap = cap, dead = {}, wind = Vector3.zero, seed = seed or 7, tick = 0, acc = {} }
end

local function rnd(sim: Sim): number
	sim.seed = (sim.seed * 48271) % 2147483647
	return sim.seed / 2147483647
end
local function between(sim: Sim, a: number, b: number): number return a + (b - a) * rnd(sim) end

-- Adds a card. When the budget is spent the most worn-out of a few samples makes room, so a landing always shows.
local function add(sim: Sim, card: Card, important: boolean?)
	if sim.n >= sim.cap then
		local best, worn = 1, -1
		for _ = 1, 6 do
			local i = 1 + math.floor(rnd(sim) * sim.n)
			local c = sim.cards[i]
			if c and c.age / c.life > worn then best, worn = i, c.age / c.life end
		end
		if worn < (if important then 0 else 0.55) then return end
		table.insert(sim.dead, sim.cards[best])
		sim.cards[best] = card
	else
		sim.n += 1
		sim.cards[sim.n] = card
	end
end

local function spawn(sim: Sim, pos: Vector3, v: Vector3, cell: number, sheet: boolean, s0: number, s1: number, life: number, alpha: number, drag: number, grav: number, tint: Color3?, important: boolean?)
	add(sim, {
		cell = cell, sheet = sheet, x = pos.X, y = pos.Y, z = pos.Z, vx = v.X, vy = v.Y, vz = v.Z, age = 0, life = life, s0 = s0, s1 = s1,
		stretch = if sheet then between(sim, 1.4, 2.1) else 1, roll = between(sim, 0, 6.28), rollRate = between(sim, -1.1, 1.1),
		alpha = alpha, drag = drag, grav = grav, floor = pos.Y - 1.5, tint = tint, slot = nil,
	}, important)
end

local function sheet(sim: Sim, pos: Vector3, v: Vector3, size: number, tint: Color3?, important: boolean?)
	spawn(sim, pos, v, 6 + math.floor(rnd(sim) * 4), true, 0.8 + 0.25 * size, size, between(sim, 0.45, 0.85), between(sim, 0.55, 0.92), 0.85, 30, tint, important)
end
local function puff(sim: Sim, pos: Vector3, v: Vector3, size: number, alpha: number, life: number, tint: Color3?, important: boolean?)
	spawn(sim, pos, v, math.floor(rnd(sim) * 6), false, 0.3 * size, size, life, alpha, 2.4, 5, tint, important)
end
local function grain(sim: Sim, pos: Vector3, v: Vector3, size: number, tint: Color3?, important: boolean?)
	spawn(sim, pos, v, 10 + math.floor(rnd(sim) * 3), false, size * 0.7, size * 1.5, between(sim, 0.4, 0.8), 0.95, 0.5, 46, tint, important)
end

-- How much loose snow each surface gives: powder, groomed, rock, ice.
local LOOSE = { [0] = 1.25, [1] = 0.8, [2] = 0.1, [3] = 0.4 }
local NONE = Vector3.zero

local function axes(p: Rider): (Vector3, Vector3)
	local f = Vector3.new(math.sin(p.yaw), 0, math.cos(p.yaw))
	f = (f - p.up * f:Dot(p.up)).Unit
	return f, f:Cross(p.up)
end

-- Which way the snow flies: +1 right, -1 left. Skis sliding right shove snow right; a clean right carve throws it out to the left.
function Powder.side(p: { slip: number, edge: number }): number
	if math.abs(p.slip) > 1.5 then return math.sign(p.slip) end
	return if p.edge > 0 then -1 else 1
end

-- Everything one rider throws up during dt. detail 0..1 scales the amount for riders further away.
function Powder.ride(sim: Sim, key: string, p: Rider, tint: Color3?, detail: number, dt: number)
	local acc = sim.acc[key]
	if not acc then acc = { 0, 0, 0, 0, 0, 0, 0, 0 }; sim.acc[key] = acc end
	local vel, speed = p.vel, p.vel.Magnitude
	local loose = LOOSE[p.surface] or 0.8
	local grounded = not p.air and not p.rail
	local fast = math.min(1, speed / 70)
	-- a clean carve only reads about 0.4 on the physics' scale but should already throw a real fan
	local throw = if grounded then (1 - (1 - math.clamp(p.spray, 0, 1)) ^ 1.9) * math.min(1, speed / 18) * loose else 0
	local function count(i: number, rate: number): number
		local a = math.min(acc[i] + rate * detail * dt, 6)
		local n = math.floor(a)
		acc[i] = a - n
		return n
	end
	if speed < 1.5 and p.crash <= 0 then return end
	local f, r = axes(p)
	local up, side = p.up, Powder.side(p)
	local out = r * side
	local half = if p.kind == "board" then 2.3 else 2.6

	-- carve and skid: tall curling sheets off the working edge, grain in front of them, soft cloud behind
	if throw > 0.05 then
		for _ = 1, count(1, 66 * throw) do
			local k = between(sim, 0.55, 1.4)
			local v = vel * between(sim, 0.32, 0.62) + out * ((6 + 14 * throw) * k) + up * ((7 + 17 * throw) * k) + f * between(sim, -3, 2)
			sheet(sim, p.pos + f * between(sim, -half, half * 0.9) + out * between(sim, 0.3, 0.8) + up * 0.2, v, 3.6 + 6.4 * throw * k, tint)
		end
		for _ = 1, count(2, 34 * throw) do
			local k = between(sim, 0.4, 1.2)
			puff(sim, p.pos + f * between(sim, -half, half) + out * between(sim, 0.2, 1.4) + up * 0.6, vel * 0.42 + out * ((4 + 9 * throw) * k) + up * ((5 + 12 * throw) * k), between(sim, 5, 11) * (0.6 + 0.4 * throw), between(sim, 0.3, 0.58), between(sim, 1, 2.1), tint)
		end
		for _ = 1, count(3, 30 * throw) do
			local k = between(sim, 0.7, 1.6)
			grain(sim, p.pos + f * between(sim, -half, half) + out * 0.5 + up * 0.3, vel * between(sim, 0.4, 0.8) + out * ((8 + 13 * throw) * k) + up * ((8 + 15 * throw) * k), between(sim, 1.1, 2.4), tint)
		end
	end

	-- rooster tail: the plume that follows a fast rider even on a straight line
	if grounded and speed > 18 then
		for _ = 1, count(4, 18 * fast * math.min(1, loose) * (if p.surface == 0 then 1.25 else 0.5)) do
			puff(sim, p.pos - f * half + r * between(sim, -0.7, 0.7) + up * 0.3, vel * 0.22 + up * (3 + 11 * fast * loose * rnd(sim)) + r * between(sim, -3, 3), between(sim, 3, 6.5) * (0.55 + 0.45 * fast), between(sim, 0.16, 0.34), between(sim, 0.9, 1.9), tint)
		end
	end

	-- deep snow: a bow wave off the tips that comes up over the chest
	if grounded and p.surface == 0 and speed > 14 then
		for _ = 1, count(5, 13 * fast + 9 * throw) do
			local s = if rnd(sim) < 0.5 then -1 else 1
			sheet(sim, p.pos + f * half * 0.9 + r * s * 0.4, vel * between(sim, 0.7, 0.92) + r * s * between(sim, 3, 8) + up * between(sim, 5, 11 + 6 * throw), between(sim, 2, 3.8), tint)
		end
		if throw > 0.8 then
			for _ = 1, count(6, 9 * throw) do
				puff(sim, p.pos + f * 1.6 + up * between(sim, 1.5, 4), vel * between(sim, 0.7, 0.95) + up * between(sim, 3, 8), between(sim, 2.5, 5), between(sim, 0.3, 0.5), between(sim, 0.4, 0.8), tint)
			end
		end
	end

	-- hard braking: a wall of snow in front of the skis
	local stop = if grounded then p.brake * math.min(1, speed / 24) * loose else 0
	if stop > 0.1 then
		for _ = 1, count(7, 46 * stop) do
			local v = vel * between(sim, 0.6, 0.95) + r * between(sim, -10, 10) + up * ((6 + 15 * stop) * between(sim, 0.5, 1.3))
			local at = p.pos + r * between(sim, -1.6, 1.6) + vel.Unit * 0.8 + up * 0.3
			if rnd(sim) < 0.62 then sheet(sim, at, v, 3 + 4 * stop, tint) else puff(sim, at, v * 0.8, between(sim, 4, 8), between(sim, 0.3, 0.5), between(sim, 0.8, 1.6), tint) end
		end
	end

	-- tumbling: a ragged cloud around the body; in the air a little snow falls off the bases
	if p.crash > 0 then
		for _ = 1, count(8, 34 * math.min(1, speed / 16)) do
			local v = vel * between(sim, 0.2, 0.7) + Vector3.new(between(sim, -10, 10), between(sim, 3, 17), between(sim, -10, 10))
			if rnd(sim) < 0.4 then sheet(sim, p.pos + up, v, between(sim, 3, 6), tint) else puff(sim, p.pos + up, v, between(sim, 4, 8), between(sim, 0.3, 0.55), between(sim, 0.8, 1.8), tint) end
		end
	elseif p.air then
		for _ = 1, count(8, 9) do grain(sim, p.pos + f * between(sim, -half, half), vel * 0.9 + Vector3.new(between(sim, -2, 2), between(sim, -3, 1), between(sim, -2, 2)), between(sim, 0.6, 1.3), tint) end
	end
end

-- A landing or a hit: a crown of sheets, a rolling cloud and flying clumps. power 0..1.
function Powder.burst(sim: Sim, pos: Vector3, power: number, vel: Vector3?, tint: Color3?, detail: number?)
	local k, carry = math.clamp(power, 0, 1), (vel or NONE) * 0.45
	local q = (0.4 + 0.6 * k) * (detail or 1)
	local a0 = between(sim, 0, 6.28)
	local n = math.floor(20 * q)
	for i = 1, n do
		local a = a0 + i / n * 6.2832 + between(sim, -0.2, 0.2)
		local d = Vector3.new(math.cos(a), 0, math.sin(a))
		sheet(sim, pos + d * 0.8 + Vector3.new(0, 0.2, 0), carry + d * ((7 + 15 * k) * between(sim, 0.7, 1.2)) + Vector3.new(0, (7 + 19 * k) * between(sim, 0.6, 1.25), 0), 2.6 + 5.4 * k, tint, true)
	end
	for _ = 1, math.floor(15 * q) do
		local a = between(sim, 0, 6.28)
		local d = Vector3.new(math.cos(a), 0, math.sin(a))
		puff(sim, pos + d * between(sim, 0, 1.6), carry * 1.1 + d * between(sim, 3, 10 + 10 * k) + Vector3.new(0, between(sim, 2, 6 + 12 * k), 0), between(sim, 5, 8 + 6 * k), between(sim, 0.3, 0.55), between(sim, 1.1, 2.6), tint, true)
	end
	for _ = 1, math.floor(12 * q) do
		grain(sim, pos, carry * 1.2 + Vector3.new(between(sim, -16, 16), between(sim, 8, 14 + 20 * k), between(sim, -16, 16)), between(sim, 1.2, 2.8), tint, true)
	end
end

-- Moves every card. ground(x, z) is the snow height; each card asks for it every fourth step only.
function Powder.step(sim: Sim, dt: number, ground: ((number, number) -> number)?)
	dt = math.min(dt, 0.1)
	sim.tick += 1
	local cards, wind = sim.cards, sim.wind
	local i = 1
	while i <= sim.n do
		local c = cards[i]
		c.age += dt
		if c.age >= c.life then
			table.insert(sim.dead, c)
			cards[i] = cards[sim.n]
			cards[sim.n] = nil :: any
			sim.n -= 1
			continue
		end
		local k = 1 - math.exp(-c.drag * dt)
		local w = if c.sheet then 0.4 else 1
		c.vx += (wind.X * w - c.vx) * k
		c.vy += (wind.Y * w - c.vy) * k - c.grav * dt
		c.vz += (wind.Z * w - c.vz) * k
		c.x += c.vx * dt
		c.y += c.vy * dt
		c.z += c.vz * dt
		if ground and (sim.tick + i) % 4 == 0 then c.floor = ground(c.x, c.z) end
		local low = c.floor + (if c.sheet then 0.05 else 0.22 * Powder.size(c))
		if c.y < low then
			c.y = low
			if c.vy < 0 then c.vy = 0 end
			c.vx *= 1 - 0.5 * k
			c.vz *= 1 - 0.5 * k
			if c.sheet or c.grav > 40 then c.age += dt * 1.5 end -- heavy snow is swallowed where it lands
		end
		c.roll += c.rollRate * dt
		i += 1
	end
end

function Powder.size(c: Card): number
	local t = 1 - math.min(1, c.age / c.life)
	return c.s0 + (c.s1 - c.s0) * (1 - t * t)
end

-- Opacity 0..1, softened right in front of the lens so nothing slaps across the whole screen.
function Powder.opacity(c: Card, camDist: number): number
	local t = c.age / c.life
	local a = c.alpha * math.min(1, c.age / 0.05) * (1 - t * t) * (1 - 0.35 * t)
	return a * math.clamp((camDist - 1.5) / 6, 0, 1)
end

-- Card frame for the current camera, plus width and height.
function Powder.frame(c: Card, cam: CFrame): (CFrame, number, number)
	local pos, s = Vector3.new(c.x, c.y, c.z), Powder.size(c)
	if c.sheet then
		local v = Vector3.new(c.vx, c.vy, c.vz)
		local m = v.Magnitude
		if m > 0.5 then
			local x = v / m
			local to = cam.Position - pos
			local z = to - x * to:Dot(x)
			local l = z.Magnitude
			if l > 0.15 * to.Magnitude then
				z /= l
				return CFrame.fromMatrix(pos, x, z:Cross(x), z), s * c.stretch, s
			end
		end
	end
	local cs, sn = math.cos(c.roll), math.sin(c.roll)
	local R, U = cam.RightVector, cam.UpVector
	return CFrame.fromMatrix(pos, R * cs + U * sn, U * cs - R * sn, -cam.LookVector), s, s
end

return Powder
