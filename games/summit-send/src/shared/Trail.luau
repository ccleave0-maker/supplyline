--!strict
--!native
-- A real trail as a line you can measure along. Pure.
export type Trail = {
	points: { Vector3 },
	dist: { number }, -- distance along at each point, measured across the map
	length: number,
	width: number,
	project: (self: Trail, pos: Vector3, hint: number?) -> (number, number, number),
	at: (self: Trail, along: number) -> (Vector3, number),
}

local Trail = {}
Trail.__index = Trail

function Trail.new(points: { Vector3 }, width: number): Trail
	local dist, d = table.create(#points, 0), 0
	for i = 2, #points do
		local a, b = points[i - 1], points[i]
		d += math.sqrt((b.X - a.X) ^ 2 + (b.Z - a.Z) ^ 2)
		dist[i] = d
	end
	return (setmetatable({ points = points, dist = dist, length = d, width = width }, Trail) :: any) :: Trail
end

local function segment(self: Trail, i: number, x: number, z: number): (number, number, number)
	local a, b = self.points[i], self.points[i + 1]
	local dx, dz = b.X - a.X, b.Z - a.Z
	local l2 = dx * dx + dz * dz
	local t = if l2 > 0 then math.clamp(((x - a.X) * dx + (z - a.Z) * dz) / l2, 0, 1) else 0
	local ox, oz = x - (a.X + dx * t), z - (a.Z + dz * t)
	return ox * ox + oz * oz, t, dx * oz - dz * ox -- third value > 0: right of travel
end

-- distance along, sideways offset (+ right of travel), index to pass back as the hint
function Trail.project(self: Trail, pos: Vector3, hint: number?): (number, number, number)
	local n, x, z = #self.points - 1, pos.X, pos.Z
	local best, bi, bt, bs = math.huge, 1, 0, 0
	local lo, hi = 1, n
	if hint then lo, hi = math.max(1, hint - 6), math.min(n, hint + 14) end
	for i = lo, hi do
		local d, t, s = segment(self, i, x, z)
		if d < best then best, bi, bt, bs = d, i, t, s end
	end
	local a = self.dist[bi]
	return a + (self.dist[bi + 1] - a) * bt, math.sqrt(best) * (if bs < 0 then -1 else 1), bi
end

-- centre of the trail and its heading (yaw) at a distance along
function Trail.at(self: Trail, along: number): (Vector3, number)
	local n = #self.points
	along = math.clamp(along, 0, self.length)
	local lo, hi = 1, n - 1
	while lo < hi do
		local mid = (lo + hi + 1) // 2
		if self.dist[mid] <= along then lo = mid else hi = mid - 1 end
	end
	local a, b = self.points[lo], self.points[lo + 1]
	local span = self.dist[lo + 1] - self.dist[lo]
	local t = if span > 0 then (along - self.dist[lo]) / span else 0
	local p, q = self.points[math.max(1, lo - 1)], self.points[math.min(n, lo + 2)]
	return a:Lerp(b, t), math.atan2(q.X - p.X, q.Z - p.Z)
end

-- Gold, silver and bronze seconds: a point mass running down the real profile, losing speed to snow, air and bends.
-- tests/economy.luau checks the numbers against riders driven by the real physics.
Trail.START, Trail.END = 34, 46 -- the clock runs from here to this far before the end (see Layout)
Trail.pace = { gravity = 42, air = 0.0032, snow = 0.03, bend = 0.02, slowest = 18, fastest = 110, silver = 1.16, bronze = 1.4 }
export type Par = { gold: number, silver: number, bronze: number }
local pars: { [any]: Par } = setmetatable({}, { __mode = "k" }) :: any
function Trail.par(self: Trail): Par
	local known = pars[self]
	if known then return known end
	local k, p, d = Trail.pace, self.points, self.dist
	local v2, t = 100, 0
	for i = 2, #p do
		local ds = d[i] - d[i - 1]
		if ds > 0 then
			local dy = p[i - 1].Y - p[i].Y
			local l = math.sqrt(ds * ds + dy * dy)
			local bend = 0
			if i < #p then
				local turn = math.atan2(p[i + 1].X - p[i].X, p[i + 1].Z - p[i].Z) - math.atan2(p[i].X - p[i - 1].X, p[i].Z - p[i - 1].Z)
				bend = math.abs((turn + math.pi) % (2 * math.pi) - math.pi) / ds
			end
			v2 = math.clamp((v2 + 2 * l * k.gravity * (dy / l - k.snow)) / (1 + 2 * l * (k.air + k.bend * bend)), k.slowest ^ 2, k.fastest ^ 2)
			if d[i] > Trail.START and d[i] <= self.length - Trail.END then t += l / math.sqrt(v2) end
		end
	end
	local function round(x: number): number return math.ceil(x * 10) / 10 end
	local par = { gold = round(t), silver = round(t * k.silver), bronze = round(t * k.bronze) }
	pars[self] = par
	return par
end
function Trail.medal(self: Trail, seconds: number): string
	local p = Trail.par(self)
	return if seconds <= p.gold then "gold" elseif seconds <= p.silver then "silver" elseif seconds <= p.bronze then "bronze" else "none"
end

return Trail
