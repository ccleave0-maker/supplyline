--!strict
-- The highway as pure maths. Positions stay in 64-bit numbers; only offsets from the truck ever become Vector3s,
-- which is why a 300,000 stud road has no floating point shake.
local Config = require(script.Parent.Config)
local Road = {}

local SEG = Config.SEG
local N = math.ceil(Config.ROUTE / SEG) + 40
local FIRST = -40
local X, Y, Z, YAW = {}, {}, {}, {}

local function curvature(s: number): number -- + bends left. radius never below ~900
	local gate = math.clamp(math.sin(s / 5300 + 1.1) * 1.7 + 0.25, 0, 1)
	local ends = math.clamp((s - 900) / 1500, 0, 1) * math.clamp((Config.ROUTE - 2500 - s) / 1500, 0, 1)
	return gate * ends * (math.sin(s / 1340) * 0.72 + math.sin(s / 610 + 2) * 0.4) / 1000
end
Road.curvature = curvature

local function height(s: number): number
	local ends = math.clamp((s - 600) / 2000, 0, 1) * math.clamp((Config.ROUTE - 1500 - s) / 2000, 0, 1)
	return ends * (math.sin(s / 2100) * 34 + math.sin(s / 870 + 0.7) * 13)
end

do
	local x, z, yaw = 0, 0, 0
	for i = 0, N do
		X[i], Y[i], Z[i], YAW[i] = x, height(i * SEG), z, yaw
		for k = 0, 3 do
			local s = (i + (k + 0.5) / 4) * SEG
			yaw += curvature(s) * SEG / 4
			x -= math.sin(yaw) * SEG / 4
			z -= math.cos(yaw) * SEG / 4
		end
	end
	for i = -1, FIRST, -1 do X[i], Y[i], Z[i], YAW[i] = 0, 0, -i * SEG, 0 end
end
Road.first, Road.last = FIRST, N - 1

local function locate(s: number): (number, number)
	local f = math.clamp(s / SEG, FIRST, N - 0.001)
	local i = math.floor(f)
	return i, f - i
end

-- 64-bit centreline position, yaw and pitch at distance s
function Road.at(s: number): (number, number, number, number, number)
	local i, t = locate(s)
	local over = s - (i + t) * SEG
	local j = i + 1
	local yaw = YAW[i] + (YAW[j] - YAW[i]) * t
	return X[i] + (X[j] - X[i]) * t - math.sin(yaw) * over, Y[i] + (Y[j] - Y[i]) * t,
		Z[i] + (Z[j] - Z[i]) * t - math.cos(yaw) * over, yaw, math.atan((Y[j] - Y[i]) / SEG)
end

export type Pose = { s: number, lat: number, h: number, v: number, steer: number }

-- a truck pose resolved to 64-bit world numbers
export type Frame = { x: number, y: number, z: number, inv: CFrame }
function Road.frame(p: Pose, sway: CFrame?): Frame
	local x, y, z, yaw, _ = Road.at(p.s)
	x += math.cos(yaw) * p.lat
	z -= math.sin(yaw) * p.lat
	-- grade measured over the truck's own length, so crests roll under it smoothly
	local _, ya = Road.at(p.s + 30)
	local _, yb = Road.at(p.s - 40)
	local pitch = math.atan((ya - yb) / 70)
	local rot = CFrame.Angles(0, yaw + p.h, 0) * CFrame.Angles(pitch, 0, 0)
	if sway then rot *= sway end
	return { x = x, y = y, z = z, inv = rot:Inverse() }
end

-- workspace CFrame of road segment i (tile centre) for a truck frame
function Road.segment(f: Frame, i: number): CFrame
	i = math.clamp(i, FIRST, N - 1)
	local x0, y0, z0, x1, y1, z1 = X[i], Y[i], Z[i], X[i + 1], Y[i + 1], Z[i + 1]
	local yaw = math.atan2(-(x1 - x0), -(z1 - z0))
	local pitch = math.atan((y1 - y0) / SEG)
	return f.inv * CFrame.new((x0 + x1) / 2 - f.x, (y0 + y1) / 2 - f.y, (z0 + z1) / 2 - f.z) * CFrame.Angles(0, yaw, 0) * CFrame.Angles(pitch, 0, 0)
end

-- workspace CFrame standing on the ground at road coordinates (s, lat), facing down the road
function Road.place(f: Frame, s: number, lat: number): CFrame
	local x, y, z, yaw, pitch = Road.at(s)
	return f.inv * CFrame.new(x + math.cos(yaw) * lat - f.x, y - f.y, z - math.sin(yaw) * lat - f.z) * CFrame.Angles(0, yaw, 0) * CFrame.Angles(pitch, 0, 0)
end

-- inverse: workspace position -> (s, lat). hint = a nearby s, normally the truck's
function Road.unplace(f: Frame, p: Vector3, hint: number): (number, number)
	local w = f.inv:Inverse() * p
	local px, pz = f.x + w.X, f.z + w.Z
	local s, lat = hint, 0
	for _ = 1, 4 do
		local x, _, z, yaw = Road.at(s)
		local dx, dz = px - x, pz - z
		s += -math.sin(yaw) * dx - math.cos(yaw) * dz
		lat = math.cos(yaw) * dx - math.sin(yaw) * dz
	end
	return s, lat
end

-- how far left and right the truck can go at s. The road narrows into the cave and opens again behind it
function Road.walls(s: number): (number, number)
	local T = Config.Truck
	local past = s - Config.ROUTE
	local k = math.clamp((past + 520) / 400, 0, 1) * (1 - math.clamp((past - Config.Cave.exit - 40) / 200, 0, 1))
	local half = T.wall + (24 - T.wall) * k
	return -half, half
end

-- how far back and forward it can go: rock blocks the far side of the cave until the boss is dead, and the way in while it lives
function Road.range(sealed: boolean, open: boolean): (number, number)
	local C = Config.Cave
	return if sealed and not open then Config.ROUTE + C.nearest else 0, Config.ROUTE + (if open then C.exit + 700 else C.farthest)
end

-- one step of truck motion in road coordinates. throttle -1..1, steer -1..1 (right +)
function Road.drive(p: Pose, throttle: number, steer: number, dt: number, fuel: boolean, handbrake: boolean, maxS: number, engine: boolean?, chains: boolean?, minS: number?)
	local top = Config.Truck.maxSpeed * (if engine then Config.TunedSpeed else 1)
	local grip = if chains then 1.3 else 1
	local T = Config.Truck
	dt = math.min(dt, 0.1)
	-- wheels turn at a finite rate and self-centre; less lock at speed
	local limit = T.maxSteer / (1 + (math.abs(p.v) / 17) ^ 1.55)
	local want = math.clamp(steer, -1, 1) * limit
	local rate = (if math.abs(steer) > 0.05 then T.steerRate else T.returnRate) * dt * limit * 1.6
	p.steer += math.clamp(want - p.steer, -rate, rate)
	local v = p.v
	local _, _, _, _, grade = Road.at(p.s)
	local a = 0
	if handbrake then
		a -= math.sign(v) * T.brake * grip
	elseif throttle > 0.05 then
		if v < -0.5 then a += T.brake
		elseif fuel then
			-- gears: strong pull low down, breathing out near the top
			local x = math.clamp(v / top, 0, 1)
			a += T.accel * (if engine then Config.TunedPull else 1) * throttle * (1.35 - 1.3 * x * x) * (if x >= 1 then 0 else 1)
		end
	elseif throttle < -0.05 then
		if v > 0.5 then a -= T.brake * grip * -throttle
		elseif v > (if fuel then T.reverse else -T.fumes) then a -= T.accel * 0.6 end
	else
		a -= math.sign(v) * T.engineBrake * 0.35
	end
	if not fuel and throttle > 0.05 and v < T.fumes then a += 3 * throttle end -- running on fumes: never stranded, just slow
	a -= v * math.abs(v) * T.drag / 9000
	if math.abs(v) > 1 then a -= math.sin(grade) * 24 end
	local off = math.abs(p.lat) - T.laneHalf
	if off > 0 and math.abs(v) > 14 then a -= math.sign(v) * T.offroadDrag * (if chains then 0.35 else 1) * math.clamp(off / 4, 0.3, 1) end
	local nv = v + a * dt
	if (handbrake or math.abs(throttle) < 0.05) and v ~= 0 and (nv * v < 0 or math.abs(nv) < 0.25) then nv = 0 end
	p.v = math.clamp(nv, T.reverse, top)
	local k = curvature(p.s)
	local ds = p.v * math.cos(p.h) / (1 + k * p.lat) * dt
	p.h += -p.v / T.wheelbase * math.tan(p.steer) * dt - k * ds
	p.h = math.clamp(p.h, -0.85, 0.85)
	p.s = math.clamp(p.s + ds, minS or 0, maxS)
	if minS and p.s <= minS and p.v < 0 then p.v = 0 end
	if p.s >= maxS and p.v > 0 then p.v = 0 end
	p.lat -= p.v * math.sin(p.h) * dt
	local lo, hi = Road.walls(p.s)
	if p.lat < lo or p.lat > hi then
		p.lat = math.clamp(p.lat, lo, hi)
		if hi - lo > T.wall * 1.9 then p.v *= 1 - 2.5 * dt end -- the funnel only guides
		p.h *= 1 - 3 * dt
	end
end

return Road
