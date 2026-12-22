--!strict
--!native
--!optimize 2
-- The snow surface of one mountain: a 641 x 641 grid of real heights, smoothed with a cubic B-spline. Pure.
local Codec = require(script.Parent.Codec)
local Types = require(script.Parent.Types)

local HALF, CELL, N = 2560, 8, 641
local readf32 = buffer.readf32

export type Field = {
	heights: buffer, -- f32
	ground: buffer, -- u8: 0 powder, 1 groomed, 2 rock, 3 ice
	corridor: buffer, -- u8: 1 where the detailed, rideable ground is
	height: (self: Field, x: number, z: number) -> number,
	normal: (self: Field, x: number, z: number) -> Vector3,
	surface: (self: Field, x: number, z: number) -> number,
	inside: (self: Field, x: number, z: number) -> boolean,
}
-- What one tree or boulder looks like in world.trees / world.rocks
export type Thing = { x: number, y: number, z: number, scale: number, yaw: number, rand: number, species: number }

local Field = {}
Field.__index = Field
Field.HALF, Field.CELL, Field.N = HALF, CELL, N

function Field.new(heights: buffer, surface: buffer, corridor: buffer): Field
	return (setmetatable({ heights = heights, ground = surface, corridor = corridor }, Field) :: any) :: Field
end

function Field.height(self: Field, x: number, z: number): number
	local h = self.heights
	local gx, gz = math.clamp((x + HALF) / CELL, 1, N - 2.001), math.clamp((z + HALF) / CELL, 1, N - 2.001)
	local i, j = gx // 1, gz // 1
	local t, s = gx - i, gz - j
	local t2, s2 = t * t, s * s
	local t3, s3, u, v = t2 * t, s2 * s, 1 - t, 1 - s
	local a0, a1, a2, a3 = u * u * u, 3 * t3 - 6 * t2 + 4, -3 * t3 + 3 * t2 + 3 * t + 1, t3
	local o = ((j - 1) * N + i - 1) * 4
	local r0 = readf32(h, o) * a0 + readf32(h, o + 4) * a1 + readf32(h, o + 8) * a2 + readf32(h, o + 12) * a3
	o += N * 4
	local r1 = readf32(h, o) * a0 + readf32(h, o + 4) * a1 + readf32(h, o + 8) * a2 + readf32(h, o + 12) * a3
	o += N * 4
	local r2 = readf32(h, o) * a0 + readf32(h, o + 4) * a1 + readf32(h, o + 8) * a2 + readf32(h, o + 12) * a3
	o += N * 4
	local r3 = readf32(h, o) * a0 + readf32(h, o + 4) * a1 + readf32(h, o + 8) * a2 + readf32(h, o + 12) * a3
	return (r0 * v * v * v + r1 * (3 * s3 - 6 * s2 + 4) + r2 * (-3 * s3 + 3 * s2 + 3 * s + 1) + r3 * s3) / 36
end

function Field.normal(self: Field, x: number, z: number): Vector3
	local h = self.heights
	local gx, gz = math.clamp((x + HALF) / CELL, 1, N - 2.001), math.clamp((z + HALF) / CELL, 1, N - 2.001)
	local i, j = gx // 1, gz // 1
	local t, s = gx - i, gz - j
	local t2, s2, u, v = t * t, s * s, 1 - t, 1 - s
	local a0, a1, a2, a3 = u * u * u, 3 * t2 * t - 6 * t2 + 4, -3 * t2 * t + 3 * t2 + 3 * t + 1, t2 * t
	local d0, d1, d2, d3 = -u * u, 3 * t2 - 4 * t, -3 * t2 + 2 * t + 1, t2 -- derivative / 3
	local b0, b1, b2, b3 = v * v * v, 3 * s2 * s - 6 * s2 + 4, -3 * s2 * s + 3 * s2 + 3 * s + 1, s2 * s
	local e0, e1, e2, e3 = -v * v, 3 * s2 - 4 * s, -3 * s2 + 2 * s + 1, s2
	local o = ((j - 1) * N + i - 1) * 4
	local dx, dz = 0, 0
	local p, q, r, w = readf32(h, o), readf32(h, o + 4), readf32(h, o + 8), readf32(h, o + 12)
	dx += b0 * (p * d0 + q * d1 + r * d2 + w * d3)
	dz += e0 * (p * a0 + q * a1 + r * a2 + w * a3)
	o += N * 4
	p, q, r, w = readf32(h, o), readf32(h, o + 4), readf32(h, o + 8), readf32(h, o + 12)
	dx += b1 * (p * d0 + q * d1 + r * d2 + w * d3)
	dz += e1 * (p * a0 + q * a1 + r * a2 + w * a3)
	o += N * 4
	p, q, r, w = readf32(h, o), readf32(h, o + 4), readf32(h, o + 8), readf32(h, o + 12)
	dx += b2 * (p * d0 + q * d1 + r * d2 + w * d3)
	dz += e2 * (p * a0 + q * a1 + r * a2 + w * a3)
	o += N * 4
	p, q, r, w = readf32(h, o), readf32(h, o + 4), readf32(h, o + 8), readf32(h, o + 12)
	dx += b3 * (p * d0 + q * d1 + r * d2 + w * d3)
	dz += e3 * (p * a0 + q * a1 + r * a2 + w * a3)
	return Vector3.new(-dx / (12 * CELL), 1, -dz / (12 * CELL)).Unit
end

local function cell(x: number, z: number): number
	return math.clamp((z + HALF) / CELL + 0.5, 0, N - 1) // 1 * N + math.clamp((x + HALF) / CELL + 0.5, 0, N - 1) // 1
end
function Field.surface(self: Field, x: number, z: number): number return buffer.readu8(self.ground, cell(x, z)) end
function Field.inside(self: Field, x: number, z: number): boolean
	return math.abs(x) <= HALF and math.abs(z) <= HALF and buffer.readu8(self.corridor, cell(x, z)) == 1
end

-- Reads the `ground` stream of a mountain pack.
function Field.fromPack(pack: Instance): Field
	local b = Codec.inflate(Codec.chunks(pack, "ground"))
	local n = N * N
	local heights, surface, corridor = buffer.create(n * 4), buffer.create(n), buffer.create(n)
	local above, row = table.create(N + 1, 0), table.create(N + 1, 0)
	for j = 0, N - 1 do
		for i = 0, N - 1 do
			local k = j * N + i
			local z = buffer.readu8(b, k) + buffer.readu8(b, n + k) * 256
			local v = (row[i + 1] + above[i + 2] - above[i + 1] + (if z % 2 == 0 then z // 2 else -(z + 1) // 2)) % 65536
			row[i + 2] = v
			buffer.writef32(heights, k * 4, v / 16)
		end
		above, row = row, above
		row[1], above[1] = 0, 0
	end
	buffer.copy(surface, 0, b, 2 * n, n)
	buffer.copy(corridor, 0, b, 3 * n, n)
	return Field.new(heights, surface, corridor)
end

-- meta.txt -> MountainMeta (trail points as Vector3, jumps with names)
function Field.meta(json: any): Types.MountainMeta
	local trails = {}
	for i, t in json.trails do
		local p, points, jumps = t.points, {}, {}
		for k = 1, #p, 3 do table.insert(points, Vector3.new(p[k], p[k + 1], p[k + 2])) end
		for k, j in t.jumps do jumps[k] = { x = j[1], z = j[2], yaw = j[3], size = j[4], rail = j[5] == 1 } end
		trails[i] = { name = t.name, diff = t.diff, width = t.width, realLength = t.realLength, realDrop = t.realDrop, points = points, jumps = jumps }
	end
	local m = table.clone(json)
	m.trails = trails
	return m :: any
end

-- The `place` stream -> trees, rocks
function Field.things(b: buffer, trees: number, rocks: number): ({ Thing }, { Thing })
	local function list(at: number, n: number): { Thing }
		local out = table.create(n, nil :: any) :: { Thing }
		local function u16(o: number): number return buffer.readu8(b, o) + buffer.readu8(b, o + n) * 256 end
		for i = 0, n - 1 do
			local o = at + i
			out[i + 1] = {
				x = u16(o) / 12.8 - HALF,
				y = u16(o + 2 * n) / 16,
				z = u16(o + 4 * n) / 12.8 - HALF,
				scale = buffer.readu8(b, o + 6 * n) / 64,
				yaw = buffer.readu8(b, o + 7 * n) / 256 * 2 * math.pi,
				rand = buffer.readu8(b, o + 8 * n) / 255,
				species = buffer.readu8(b, o + 9 * n) + 1,
			}
		end
		return out
	end
	return list(0, trees), list(trees * 10, rocks)
end

return Field
