--!strict
--!native
-- What a rider can hit or ride on besides the snow: kickers, rails, trees, rocks and the edge of the open mountain.
-- Pure and allocation-free per call. `features.kickers[i].cf` and `features.rails[i].cf` are where the models belong
-- (origin at the start of the jump, -Z along it, tilted to the slope), so picture and physics always match.
local Types = require(script.Parent.Types)

local Features = {}
Features.__index = Features
Features.KICK = { { 14, 15, 3.0 }, { 21, 19, 5.6 }, { 30, 24, 9.4 } } -- length, width, lip height
Features.RAIL_LENGTH, Features.RAIL_HEIGHT = 40, 3.2 -- 3 to the pipe's axis, 0.2 pipe radius

export type Field = {
	height: (self: any, x: number, z: number) -> number,
	normal: (self: any, x: number, z: number) -> Vector3,
	surface: (self: any, x: number, z: number) -> number,
	inside: (self: any, x: number, z: number) -> boolean,
}
export type Ramp = {
	x: number, y: number, z: number,
	dx: number, dz: number, -- unit direction on the map
	c: number, s: number, -- cosine of the tilt, and rise per stud along (negative downhill)
	length: number, width: number, height: number,
	size: number, yaw: number, cf: CFrame,
}
export type Features = typeof(setmetatable({} :: {
	kickers: { Ramp },
	rails: { Ramp },
	field: Field,
	cells: { [number]: { number } }, -- 16-stud buckets: tree and rock ids
	ox: { number }, oy: { number }, oz: { number }, -- obstacle centre
	radius: { number }, top: { number }, soft: { boolean },
	count: number,
	ramps: { [number]: { number } }, -- 64-stud buckets, + kicker, - rail
	wall: buffer, -- distance to the edge of the open area, studs, 16-stud grid
}, Features))

local CELL, BUCKET, WALL, WN = 16, 64, 16, 321
local HALF = 2560
local floor, sqrt, max, min, clamp, abs = math.floor, math.sqrt, math.max, math.min, math.clamp, math.abs

local function key(x: number, z: number, size: number): number
	return floor((x + HALF) / size) * 4096 + floor((z + HALF) / size)
end
-- Trees and rocks may arrive as records {x=, y=, z=, scale=} or plain rows {x, y, z, scale, ...}.
local function row(t: any): (number, number, number, number)
	if t.x then return t.x, t.y, t.z, t.scale or t.s or 1 end
	if t.pos then return t.pos.X, t.pos.Y, t.pos.Z, t.scale or 1 end
	return t[1], t[2], t[3], t[4] or 1
end

local function ramp(field: Field, j: Types.Jump, length: number, width: number, height: number, clearance: number): Ramp
	local dx, dz = math.sin(j.yaw), math.cos(j.yaw)
	local x, z = j.x, j.z
	local y0, y1 = field:height(x, z), field:height(x + dx * length, z + dz * length)
	if clearance > 0 then
		-- a rail must stay above bumps in the snow under it
		local lift = 0
		for i = 0, 4 do
			local k = i / 4
			lift = max(lift, field:height(x + dx * length * k, z + dz * length * k) - (y0 + (y1 - y0) * k) - clearance)
		end
		y0 += lift
		y1 += lift
	end
	local rise = (y1 - y0) / length
	local c = 1 / sqrt(1 + rise * rise)
	local look = Vector3.new(dx * c, rise * c, dz * c)
	local pos = Vector3.new(x, y0, z)
	return { x = x, y = y0, z = z, dx = dx, dz = dz, c = c, s = rise * c, length = length, width = width, height = height, size = j.size, yaw = j.yaw, cf = CFrame.lookAt(pos, pos + look) }
end

function Features.new(meta: Types.MountainMeta, trees: { any }, rocks: { any }, field: Field): Features
	local self = setmetatable({
		kickers = {}, rails = {}, field = field, cells = {}, ox = {}, oy = {}, oz = {}, radius = {}, top = {}, soft = {}, count = 0,
		ramps = {}, wall = buffer.create(WN * WN * 2),
	}, Features) :: Features

	local function bucket(r: Ramp, id: number, from: number)
		local seen = {}
		for a = from, r.length + 8, 12 do
			for _, off in { -r.width, 0, r.width } do
				local k = key(r.x + r.dx * a + r.dz * off, r.z + r.dz * a - r.dx * off, BUCKET)
				if not seen[k] then
					seen[k] = true
					local list = self.ramps[k]
					if list then table.insert(list, id) else self.ramps[k] = { id } end
				end
			end
		end
	end
	for _, t in meta.trails do
		for _, j in t.jumps do
			if j.rail then
				table.insert(self.rails, ramp(field, j, Features.RAIL_LENGTH, 1.6, Features.RAIL_HEIGHT, 1.4))
				bucket(self.rails[#self.rails], -#self.rails, -30)
			else
				local k = Features.KICK[clamp(j.size, 0, 2) + 1]
				table.insert(self.kickers, ramp(field, j, k[1], k[2], k[3], 0))
				bucket(self.kickers[#self.kickers], #self.kickers, -8)
			end
		end
	end

	local function put(x: number, y: number, z: number, radius: number, top: number, soft: boolean)
		local n = self.count + 1
		self.count = n
		self.ox[n], self.oy[n], self.oz[n], self.radius[n], self.top[n], self.soft[n] = x, y, z, radius, y + top, soft
		local r = radius + 3
		for cx = floor((x - r + HALF) / CELL), floor((x + r + HALF) / CELL) do
			for cz = floor((z - r + HALF) / CELL), floor((z + r + HALF) / CELL) do
				local k = cx * 4096 + cz
				local list = self.cells[k]
				if list then table.insert(list, n) else self.cells[k] = { n } end
			end
		end
	end
	for _, t in trees do
		local x, y, z, s = row(t)
		put(x, y, z, 0.35 + 0.35 * s, 15 * s, s < 0.62) -- young trees bend, they only slow you down
	end
	for _, t in rocks do
		local x, y, z, s = row(t)
		put(x, y, z, 3.2 * s, 2.9 * s, false)
	end

	-- distance to the edge of the open area (two-pass chamfer)
	local w, big = self.wall, 30000
	for j = 0, WN - 1 do
		for i = 0, WN - 1 do
			local edge = i < 2 or j < 2 or i > WN - 3 or j > WN - 3
			buffer.writeu16(w, (j * WN + i) * 2, if not edge and field:inside(i * WALL - HALF, j * WALL - HALF) then big else 0)
		end
	end
	local A, D = WALL, WALL * 1.4142
	local function relax(o: number, step: number, cost: number, v: number): number return min(v, buffer.readu16(w, (o + step) * 2) + cost) end
	for j = 1, WN - 2 do
		for i = 1, WN - 2 do
			local o = j * WN + i
			local v = buffer.readu16(w, o * 2)
			if v > 0 then buffer.writeu16(w, o * 2, relax(o, -1, A, relax(o, -WN, A, relax(o, -WN - 1, D, relax(o, -WN + 1, D, v))))) end
		end
	end
	for j = WN - 2, 1, -1 do
		for i = WN - 2, 1, -1 do
			local o = j * WN + i
			local v = buffer.readu16(w, o * 2)
			if v > 0 then buffer.writeu16(w, o * 2, relax(o, 1, A, relax(o, WN, A, relax(o, WN + 1, D, relax(o, WN - 1, D, v))))) end
		end
	end
	return self
end

-- Studs to the edge of the open area, and the direction away from it.
function Features.edge(self: Features, x: number, z: number): (number, number, number)
	local u, v = clamp((x + HALF) / WALL, 0, WN - 1.001), clamp((z + HALF) / WALL, 0, WN - 1.001)
	local i, j = floor(u), floor(v)
	local fu, fv, o, w = u - i, v - j, (j * WN + i) * 2, self.wall
	local a, b, c, d = buffer.readu16(w, o), buffer.readu16(w, o + 2), buffer.readu16(w, o + WN * 2), buffer.readu16(w, o + WN * 2 + 2)
	local gx, gz = (b - a) * (1 - fv) + (d - c) * fv, (c - a) * (1 - fu) + (d - b) * fu
	local m = sqrt(gx * gx + gz * gz)
	if m > 0 then gx /= m; gz /= m end
	return (a * (1 - fu) + b * fu) * (1 - fv) + (c * (1 - fu) + d * fu) * fv, gx, gz
end

-- Snow surface of kicker k at (x, z): height, slope along the kicker, and whether the point is on it.
-- `along` runs 0..length from the foot to the lip.
function Features.kick(self: Features, k: number, x: number, z: number): (number, number, number, number)
	local r = self.kickers[k]
	local rx, rz = x - r.x, z - r.z
	local d, off = rx * r.dx + rz * r.dz, rz * r.dx - rx * r.dz -- off: + right of travel
	-- d is horizontal; the profile lives on the tilted base: d = a*c - h*s
	local a = d / r.c
	local t = clamp(a / r.length, 0, 1)
	a = (d + r.height * t ^ 1.75 * r.s) / r.c
	t = clamp(a / r.length, 0, 1)
	a = (d + r.height * t ^ 1.75 * r.s) / r.c
	t = clamp(a / r.length, 0, 1)
	local h = r.height * t ^ 1.75
	local dh = 1.75 * r.height / r.length * t ^ 0.75
	return r.y + a * r.s + h * r.c, (r.s + dh * r.c) / max(0.2, r.c - dh * r.s), a, off
end
-- Which kicker covers (x, z), 0 = none.
function Features.kickerAt(self: Features, x: number, z: number): number
	local list = self.ramps[key(x, z, BUCKET)]
	if list then
		for _, id in list do
			if id > 0 then
				local r = self.kickers[id]
				local rx, rz = x - r.x, z - r.z
				local d = (rx * r.dx + rz * r.dz) / r.c
				if d > -0.5 and d < r.length + r.height and abs(rz * -r.dx + rx * r.dz) < r.width / 2 then
					local _, _, a = self:kick(id, x, z)
					if a <= r.length then return id end
				end
			end
		end
	end
	return 0
end
-- Rail near (x, z): id, distance along it, offset to its right (0 = none). `reach` widens the search sideways.
function Features.railAt(self: Features, x: number, z: number, reach: number): (number, number, number)
	local list = self.ramps[key(x, z, BUCKET)]
	if list then
		for _, id in list do
			if id < 0 then
				local r = self.rails[-id]
				local rx, rz = x - r.x, z - r.z
				local d, off = (rx * r.dx + rz * r.dz) / r.c, rz * r.dx - rx * r.dz
				if d > -30 and d < r.length and abs(off) < reach then return -id, d, off end
			end
		end
	end
	return 0, 0, 0
end
-- Top of rail k (or of the snow ramp leading onto it) `along` studs from its start.
function Features.railHeight(self: Features, k: number, along: number): number
	local r = self.rails[k]
	local h = r.height
	if along < -1.6 then
		h = -0.6 + 3.6 * clamp((along + 9) / 7.4, 0, 1) ^ 1.6 -- the snow ramp
	end
	return r.y + along * r.s + h * r.c
end

-- Nearest obstacle overlapping a rider at (x, y, z). Returns id, gap to its bark (negative = touching), push direction.
function Features.hit(self: Features, x: number, y: number, z: number, reach: number): (number, number, number, number)
	local list = self.cells[key(x, z, CELL)]
	local best, gap, nx, nz = 0, reach, 0, 0
	if list then
		for _, id in list do
			if y < self.top[id] and y > self.oy[id] - 12 then
				local dx, dz = x - self.ox[id], z - self.oz[id]
				local d = sqrt(dx * dx + dz * dz)
				local g = d - self.radius[id]
				if g < gap then
					best, gap = id, g
					if d > 1e-3 then nx, nz = dx / d, dz / d else nx, nz = 1, 0 end
				end
			end
		end
	end
	return best, gap, nx, nz
end

return Features
