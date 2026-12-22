--!strict
-- Server view of the run: the truck pose, the houses near it, and collision helpers. No visuals live here.
local RS = game:GetService("ReplicatedStorage")
local Shared = RS:WaitForChild("Shared")
local Config, Road, WorldGen, Geo = require(Shared.Config), require(Shared.Road), require(Shared.WorldGen), require(Shared.Geo)
local World = {}

World.pose = { s = 40, lat = Config.Truck.lane, h = 0, v = 0, steer = 0 } :: Road.Pose
World.frame = Road.frame(World.pose)
World.stops = {} :: { WorldGen.Stop }
World.wrecks = {} :: { WorldGen.Hazard }
World.gone = {} :: { [number]: boolean } -- wrecks already smashed
World.seed = 1

function World.generate(seed: number, party: number)
	World.seed = seed
	World.stops = WorldGen.stops(seed, party)
	World.wrecks = WorldGen.wrecks(seed, World.stops)
	World.gone = {}
end

function World.refresh() World.frame = Road.frame(World.pose) end

function World.stopCF(st: WorldGen.Stop): CFrame return Road.segment(World.frame, st.seg) * st.cf end

-- the nearest stop, and everything in range: a town is several buildings side by side
function World.nearStop(range: number): WorldGen.Stop?
	local best, bd = nil, range
	for _, st in World.stops do
		local d = math.abs(st.s - World.pose.s)
		if not st.annex and d < bd then best, bd = st, d end
	end
	return best
end
function World.nearStops(range: number): { WorldGen.Stop }
	local out = {}
	for _, st in World.stops do if math.abs(st.s - World.pose.s) < range then table.insert(out, st) end end
	return out
end

-- workspace point <-> road coordinates
function World.toRoad(p: Vector3): (number, number) return Road.unplace(World.frame, p, World.pose.s - p.Z) end
function World.ground(s: number, lat: number): CFrame return Road.place(World.frame, s, lat) end

-- walls of a house kind, as flat boxes for circle pushing
type Box = { c: Vector3, hx: number, hz: number, r: Vector3, b: Vector3, y0: number, y1: number }
local boxes: { [string]: { Box } } = {}
local function boxesOf(kind: string): { Box }
	local got = boxes[kind]
	if got then return got end
	local out = {}
	for _, c in (Geo.houses :: any)[kind].col do
		local cf = CFrame.new(c[1], c[2], c[3], c[7], c[8], c[9], c[10])
		if cf.UpVector.Y > 0.98 and c[2] + c[5] / 2 > 1.6 then
			table.insert(out, { c = cf.Position, hx = c[4] / 2, hz = c[6] / 2, r = cf.RightVector, b = -cf.LookVector, y0 = c[2] - c[5] / 2, y1 = c[2] + c[5] / 2 })
		end
	end
	boxes[kind] = out
	return out
end

-- slides a circle of radius r at height y out of the walls (house space)
function World.push(kind: string, p: Vector3, r: number, y: number): Vector3
	for _, b in boxesOf(kind) do
		if y > b.y0 and y < b.y1 then
			local d = p - b.c
			local x, z = d:Dot(b.r), d:Dot(b.b)
			local cx, cz = math.clamp(x, -b.hx, b.hx), math.clamp(z, -b.hz, b.hz)
			local ox, oz = x - cx, z - cz
			local m = math.sqrt(ox * ox + oz * oz)
			if m < r then
				if m > 1e-3 then
					local k = (r - m) / m
					p += b.r * (ox * k) + b.b * (oz * k)
				elseif b.hx - math.abs(x) < b.hz - math.abs(z) then
					p += b.r * ((b.hx - math.abs(x) + r) * (if x < 0 then -1 else 1))
				else
					p += b.b * ((b.hz - math.abs(z) + r) * (if z < 0 then -1 else 1))
				end
			end
		end
	end
	return p
end

function World.inside(kind: string, p: Vector3): boolean
	local h = (WorldGen.HALF :: any)[kind] :: Vector3
	return math.abs(p.X) < h.X and math.abs(p.Z) < h.Z and p.Y > -2 and p.Y < 24
end

-- the building a workspace point is in, if any
function World.house(p: Vector3): WorldGen.Stop?
	for _, st in World.nearStops(230) do if World.inside(st.kind, World.stopCF(st):PointToObjectSpace(p)) then return st end end
	return nil
end
-- slides a circle at workspace point p out of every wall nearby. y: height above that building's ground
function World.slide(p: Vector3, r: number, y: number): Vector3
	for _, st in World.nearStops(230) do
		local cf = World.stopCF(st)
		local l = cf:PointToObjectSpace(p)
		if st.kind == "cave" or math.abs(l.X) < 36 and math.abs(l.Z) < 28 then
			local q = World.push(st.kind, l, r, y)
			if q ~= l then p = cf * q end
		end
	end
	return p
end

-- true when no wall stands between two points (house space)
function World.clear(kind: string, a: Vector3, b: Vector3): boolean
	local d = b - a
	local n = math.max(1, math.ceil(d.Magnitude / 0.8))
	for i = 1, n - 1 do
		local p = a + d * (i / n)
		for _, w in boxesOf(kind) do
			if p.Y > w.y0 and p.Y < w.y1 then
				local q = p - w.c
				if math.abs(q:Dot(w.r)) < w.hx and math.abs(q:Dot(w.b)) < w.hz then return false end
			end
		end
	end
	return true
end

return World
