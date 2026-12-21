--!strict
--!native
-- What happens to a car the truck hits. The world is a treadmill, so Roblox physics cannot do it: this is a small rigid-body
-- solver of its own. Every car is a solid box with weight and spin, in road coordinates: X = across the road, Y = up, -Z = down the road.
local Players, RS, Debris = game:GetService("Players"), game:GetService("ReplicatedStorage"), game:GetService("Debris")
local Shared = RS:WaitForChild("Shared")
local Config, Road, State, Net, Spec = require(Shared.Config), require(Shared.Road), require(Shared.State), require(Shared.Net), require(Shared.TruckSpec)
local MeshLib, View, WorldView, Audio = require(script.Parent.MeshLib), require(script.Parent.View), require(script.Parent.WorldView), require(script.Parent.Audio)
local Crash = {}
local V = Vector3.new

export type Body = {
	id: number, part: BasePart, off: CFrame, s0: number, half: Vector3, ii: Vector3, -- ii: inverse inertia per unit of mass
	p: Vector3, r: CFrame, v: Vector3, w: Vector3, pts: { Vector3 }, asleep: boolean, still: number, hit: boolean, small: boolean, age: number, thud: number,
}
local HALF = { wreck = V(3.05, 2.7, 7.4), wreck_b = V(3.05, 2.9, 7.4), wreck_van = V(3.25, 4.1, 8.7), debris_0 = V(1.1, 0.12, 1.9), debris_1 = V(0.5, 1.2, 1.2), debris_2 = V(2.8, 0.4, 0.5), debris_3 = V(0.8, 0.1, 0.8) }
local GRAVITY, STEP = 46, 1 / 120
local bodies: { Body } = {}
Crash.bodies = bodies
local puffs: { { p: BasePart, s: number, lat: number, t: number } } = {}
local lastS, lastLat, lastH = 0, 0, 0
local list, frames = {}, {}

local function ground(x: number): (number, number) -- height and slope across the road; the ploughed bank stands along both shoulders
	local a = math.abs(x)
	local d = (a - 43.6) / 2.6
	if math.abs(d) > 3 then return 0.1, 0 end
	local h = 1.5 * math.exp(-d * d)
	return 0.1 + h, -2 * d / 2.6 * h * math.sign(x)
end

local function add(name: string, id: number, s: number, lat: number, y: number, yaw: number, small: boolean): Body
	local h = (HALF :: any)[name] :: Vector3
	local ix, iy, iz = h.X * 2, h.Y * 2, h.Z * 2
	local pts = {}
	for a = -1, 1, 2 do for b = -1, 1, 2 do for c = -1, 1, 2 do table.insert(pts, h * V(a, b, c)) end end end
	local part = MeshLib.new(name, CFrame.new(0, -9000, 0), WorldView.folder())
	local b: Body = {
		id = id, part = part, s0 = s, half = h, ii = V(12 / (iy * iy + iz * iz), 12 / (ix * ix + iz * iz), 12 / (ix * ix + iy * iy)),
		off = if small then CFrame.identity else CFrame.new(0, -h.Y, 0) * CFrame.new(MeshLib.center(name)),
		p = V(lat, y + (if small then 0 else h.Y), 0), r = CFrame.Angles(0, yaw, 0), v = Vector3.zero, w = Vector3.zero, pts = pts, asleep = not small, still = 0, hit = false, small = small, age = 0, thud = 0,
	}
	if not small then part.CanCollide, part.CanQuery = true, true end
	table.insert(bodies, b)
	return b
end
local function wake(b: Body)
	if not b.asleep then return end
	b.asleep, b.still = false, 0
	b.part.CanCollide, b.part.CanQuery = false, false -- a tumbling car must not shove people through walls
end

-- one contact: bounce along n, rub against it. sv = speed of the thing it touches
local function touch(b: Body, at: Vector3, n: Vector3, sv: Vector3, bounce: number, mu: number): number
	local r = at - b.p
	local rel = b.v + b.w:Cross(r) - sv
	local vn = rel:Dot(n)
	if vn >= 0 then return 0 end
	local function turn(t: Vector3): Vector3 return b.r:VectorToWorldSpace(b.r:VectorToObjectSpace(t) * b.ii) end
	local j = -(1 + (if vn < -4 then bounce else 0)) * vn / (1 + n:Dot(turn(r:Cross(n)):Cross(r)))
	b.v += n * j
	b.w += turn(r:Cross(n * j))
	local slide = rel - n * vn
	local m = slide.Magnitude
	if m > 0.01 then
		local t = slide / m
		local jt = math.min(mu * j, m / (1 + t:Dot(turn(r:Cross(t)):Cross(r))))
		b.v -= t * jt
		b.w -= turn(r:Cross(t * jt))
	end
	return j
end

-- the truck as a solid moving hull. q = a point in truck space. Gives the way out and how deep it is
local function hull(q: Vector3, plow: boolean, back: number, side: number): (Vector3?, number)
	if q.Y > 13.5 or q.Z > back then return nil, 0 end
	local ax = math.abs(q.X)
	if plow and q.Y < 6 and ax < Spec.plowHalf then
		local face = Spec.nose - Spec.plowReach * (1 - ax / Spec.plowHalf)
		local d = q.Z - face
		if d > 0 and d < 8 then
			local s = if ax < 1.2 then side else math.sign(q.X)
			return V(s * 0.6, 0.42, -0.7).Unit, d * 0.72 -- the curled blade throws it sideways and up
		end
	end
	if q.Z > Spec.nose and ax < Spec.noseHalf + 0.5 then
		local d = q.Z - Spec.nose
		if d < 7 then return V(math.clamp(q.X * 0.05 + side * 0.12, -0.32, 0.32), 0.1, -1).Unit, d end
		return V(math.sign(q.X), 0, 0), Spec.noseHalf + 0.5 - ax
	end
	return nil, 0
end

local function puff(s: number, lat: number, power: number)
	local p = Instance.new("Part")
	p.Anchored, p.CanCollide, p.CanQuery, p.CanTouch, p.CastShadow, p.Transparency, p.Size = true, false, false, false, false, 1, V(4, 1, 4)
	p.Parent = WorldView.folder()
	local e = Instance.new("ParticleEmitter") -- snow thrown up; carried by the road, not by the truck
	e.Color, e.LightInfluence, e.LockedToPart = ColorSequence.new(Color3.fromRGB(226, 232, 240)), 1, true
	e.Size = NumberSequence.new({ NumberSequenceKeypoint.new(0, 1.2), NumberSequenceKeypoint.new(1, 8) })
	e.Transparency = NumberSequence.new({ NumberSequenceKeypoint.new(0, 0.45), NumberSequenceKeypoint.new(1, 1) })
	e.Lifetime, e.Speed, e.SpreadAngle, e.Acceleration, e.Drag = NumberRange.new(0.7, 1.6), NumberRange.new(8, 22 + power * 10), Vector2.new(75, 75), V(0, -14, 0), 1.4
	e.Enabled = false
	e.Parent = p
	e:Emit(math.floor(16 + power * 24))
	table.insert(puffs, { p = p, s = s, lat = lat, t = 0 })
end
local function sparks(at: Vector3)
	local a = Instance.new("Attachment")
	a.WorldPosition = at
	a.Parent = workspace.Terrain
	local e = Instance.new("ParticleEmitter")
	e.Color, e.LightEmission, e.LightInfluence = ColorSequence.new(Color3.fromRGB(255, 190, 90), Color3.fromRGB(255, 70, 20)), 1, 0
	e.Size, e.Lifetime, e.Speed, e.SpreadAngle, e.Acceleration = NumberSequence.new(0.22, 0.02), NumberRange.new(0.2, 0.7), NumberRange.new(20, 60), Vector2.new(80, 80), V(0, -60, 0)
	e.Enabled = false
	e.Parent = a
	e:Emit(34)
	local l = Instance.new("PointLight")
	l.Range, l.Brightness, l.Color = 34, 5, Color3.fromRGB(255, 170, 80)
	l.Parent = a
	Debris:AddItem(l, 0.09)
	Debris:AddItem(a, 1)
end

local rng = Random.new()
local function struck(b: Body, speed: number, at: Vector3)
	b.hit = true
	local plow = State.has("plow")
	local power = math.clamp(speed / 80, 0.15, 1.3)
	-- a car is never hit dead square: real ones always leave with some spin
	b.w += V(rng:NextNumber(-1, 1) * 1.2, rng:NextNumber(-1, 1) * 1.6, -math.sign(b.p.X - lastLat) * 1.8) * power
	Audio.play("car_crash", V(at.X, 3, at.Z), 1.05 - power * 0.12, 0.5 + power * 0.5)
	View.kick((if plow then 0.9 else 2.2) * power + 0.4)
	sparks(V(at.X, 3, at.Z))
	puff(b.s0 - b.p.Z, b.p.X, power)
	local bits = 0
	for _, o in bodies do if o.small then bits += 1 end end
	if bits < 10 then
		for _ = 1, math.floor(1 + power * 3.5) do -- what comes off
			local d = add("debris_" .. rng:NextInteger(0, 3), 0, b.s0 - b.p.Z, b.p.X + rng:NextNumber(-2, 2), 2.5, rng:NextNumber(0, 6), true)
			d.v = b.v * rng:NextNumber(0.5, 1.1) + V(rng:NextNumber(-16, 16), rng:NextNumber(10, 34), rng:NextNumber(-20, 8)) * power
			d.w = V(rng:NextNumber(-9, 9), rng:NextNumber(-9, 9), rng:NextNumber(-9, 9))
		end
	end
	if View.driving then
		View.pose.v *= if plow then 0.975 else 1 - 0.34 * math.min(1, power + 0.2)
		if not WorldView.gone[b.id] then Net.Drive:FireServer("wreck", b.id) end
	end
	WorldView.gone[b.id] = true
end

local function hold(w: any): Body -- the car stops being scenery and becomes a thing with weight
	WorldView.detach(w.id)
	return add(w.mesh, w.id, w.s, w.lat, 0.1, w.yaw, false)
end
local held: { [number]: Body } = {}
local waiting: { [number]: number } = {}

-- somebody else's machine says this car was hit
function Crash.launch(id: number)
	local b = held[id]
	if b and b.hit or WorldView.gone[id] and not b then return end
	for _, w in WorldView.wrecks do if w.id == id then waiting[id] = 0.25 end end
end
local function free(i: number)
	local b = table.remove(bodies, i) :: Body
	if b.part.Parent then b.part:Destroy() end
	if b.id > 0 then held[b.id] = nil; WorldView.attach(b.id) end
end
function Crash.clear()
	for i = #bodies, 1, -1 do free(i) end
	for _, q in puffs do q.p:Destroy() end
	table.clear(puffs)
	table.clear(held)
	table.clear(waiting)
end

local function substep(dt: number, tr: CFrame, ti: CFrame, tv: Vector3, s0: number, plow: boolean, back: number)
	for _, b in bodies do
		local off = V(0, 0, s0 - b.s0) -- body space is anchored at its own spot on the road, so numbers stay small on a 300,000 stud road
		-- against the truck
		if not b.small then
			local mid = ti * (b.p + off)
			local reach = b.half.Magnitude
			if math.abs(mid.X) < reach + 7 and mid.Z > Spec.nose - 6 - reach and mid.Z < back + reach and mid.Y < 22 then
				local side = if mid.X >= 0 then 1 else -1
				local h = b.half
				local deep, out = 0, nil :: Vector3?
				for a = -1, 1 do
					for c = -2, 2 do
						for e = -1, 1, 2 do
							local q = b.p + b.r:VectorToWorldSpace(V(h.X * a, h.Y * e * 0.8, h.Z * c / 2))
							local n, d = hull(ti * (q + off), plow, back, side)
							if n and d > 0 then
								if d > deep then deep, out = d, n end
								local nw = tr:VectorToWorldSpace(n)
								local hard = (tv - b.v):Dot(nw)
								if b.asleep and hard < 1 and hard > -1 then continue end
								wake(b)
								if not b.hit and hard > 7 then
									touch(b, q, nw, tv, if plow then 0.5 else 0.15, 0.25)
									struck(b, hard, ti * (q + off))
								else touch(b, q, nw, tv, if plow then 0.3 else 0.08, 0.25) end
							end
						end
					end
				end
				if out then
					b.p += tr:VectorToWorldSpace(out :: Vector3) * math.min(deep * 0.35, 1.6)
				elseif not b.hit and math.abs(mid.X) < reach then
					-- the steel prow is thinner than the gaps between those points: test it the other way round
					local tip = tr * V(0, 2, Spec.nose - (if plow then Spec.plowReach else 0)) - off
					local l = b.r:VectorToObjectSpace(tip - b.p)
					if math.abs(l.X) < h.X and math.abs(l.Y) < h.Y + 1 and math.abs(l.Z) < h.Z then
						local n = tr:VectorToWorldSpace(if plow then V(side * 0.6, 0.42, -0.7).Unit else V(side * 0.12, 0.1, -1).Unit)
						local hard = (tv - b.v):Dot(n)
						if hard > 1 then
							wake(b)
							touch(b, tip, n, tv, if plow then 0.5 else 0.15, 0.25)
							if hard > 7 then struck(b, hard, ti * (tip + off)) end
						end
					end
				end
			end
		end
		if b.asleep then continue end
		b.v += V(0, -GRAVITY * dt, 0)
		b.v *= 1 - 0.12 * dt
		b.w *= 1 - 0.35 * dt
		if b.w.Magnitude > 10 then b.w = b.w.Unit * 10 end
		b.p += b.v * dt
		local spin = b.w.Magnitude
		if spin > 1e-4 then b.r = CFrame.fromAxisAngle(b.w / spin, spin * dt) * b.r end
		-- against the ground
		local soft = math.abs(b.p.X) > 47 -- deep snow swallows it, the packed road lets it slide
		local low, felt = 0, 0
		for _, c in b.pts do
			local q = b.p + b.r:VectorToWorldSpace(c)
			local g, slope = ground(q.X)
			if q.Y < g then
				low = math.max(low, g - q.Y)
				local n = if slope == 0 then Vector3.yAxis else V(-slope, 1, 0).Unit
				felt = math.max(felt, touch(b, q, n, Vector3.zero, if soft then 0.05 else 0.24, if soft then 0.9 else 0.42))
			end
		end
		if low > 0 then
			b.p += V(0, low * 0.5, 0)
			if felt > 9 and b.age > b.thud then
				b.thud = b.age + 0.35
				if not b.small then
					Audio.play("roof_slam", tr:Inverse() * (b.p + off), 1.2, math.clamp(felt / 60, 0.1, 0.6))
					puff(b.s0 - b.p.Z, b.p.X, math.clamp(felt / 40, 0.1, 0.8))
				end
			end
			if b.v.Magnitude < 1.4 and b.w.Magnitude < 0.35 then b.still += dt else b.still = 0 end
			if b.still > 0.4 then
				b.asleep, b.v, b.w = true, Vector3.zero, Vector3.zero
				if not b.small then b.part.CanCollide, b.part.CanQuery = true, true end
			end
		end
	end
	-- cars into cars: three balls along each body
	for i, a in bodies do
		if a.small then continue end
		for k = i + 1, #bodies do
			local b = bodies[k]
			if b.small or a.asleep and b.asleep then continue end
			local off = V(0, 0, a.s0 - b.s0) -- b's space -> a's space
			if (b.p + off - a.p).Magnitude > a.half.Z + b.half.Z + 1 then continue end
			for x = -1, 1 do
				local pa = a.p + a.r:VectorToWorldSpace(V(0, 0, x * (a.half.Z - 3)))
				for y = -1, 1 do
					local pb = b.p + b.r:VectorToWorldSpace(V(0, 0, y * (b.half.Z - 3))) + off
					local d = pb - pa
					local m = d.Magnitude
					if m < 6 and m > 0.05 then
						local n = d / m
						local hard = (a.v - b.v):Dot(n)
						if hard > 2 then
							wake(a); wake(b)
							local at = (pa + pb) / 2
							local shared = (a.v + b.v) / 2 -- equal weights meet in the middle
							touch(b, at - off, n, shared, 0.3, 0.3)
							touch(a, at, -n, shared, 0.3, 0.3)
							if hard > 14 and a.age > a.thud then a.thud = a.age + 0.4; Audio.play("car_crash", ti * (at + V(0, 0, s0 - a.s0)), 1.15, 0.6) end
							WorldView.gone[a.id], WorldView.gone[b.id] = true, true
						end
						if not (a.asleep and b.asleep) then
							if not a.asleep then a.p -= n * (6 - m) * 0.2 end
							if not b.asleep then b.p += n * (6 - m) * 0.2 end
						end
					end
				end
			end
		end
	end
end

function Crash.step(dt: number)
	local pose = View.pose
	local ds, dl, dh = pose.s - lastS, pose.lat - lastLat, pose.h - lastH
	local fromS, fromLat, fromH = lastS, lastLat, lastH
	lastS, lastLat, lastH = pose.s, pose.lat, pose.h
	if math.abs(ds) > 45 or math.abs(dl) > 12 then Crash.clear(); return end -- a restart, not a drive
	if dt <= 0 then return end
	-- cars within reach become solid; the ones left far behind go back to being scenery
	for _, w in WorldView.wrecks do
		local d = w.s - pose.s
		if d > -90 and d < 150 and not held[w.id] and not WorldView.gone[w.id] then held[w.id] = hold(w) end
	end
	for i = #bodies, 1, -1 do
		local b = bodies[i]
		local d = b.s0 - b.p.Z - pose.s
		b.age += dt
		if d < -430 or d > 700 or b.small and (b.age > 14 or b.p.Y < -8) then free(i) end
	end
	for id, t in waiting do
		local b = held[id]
		if not b or b.hit then waiting[id] = nil; WorldView.gone[id] = true; continue end
		waiting[id] = t - dt
		if t <= 0 then -- our copy of the truck missed it by a hair: give it the same blow anyway
			waiting[id] = nil
			local side = if b.p.X >= pose.lat then 1 else -1
			wake(b)
			b.v += V(side * 0.6, 0.32, -0.8) * math.max(18, pose.v)
			struck(b, math.max(20, pose.v), V(side * 3, 3, Spec.nose))
		end
	end
	local plow, back = State.has("plow"), if State.has("trailer") then Spec.openEnd else Spec.boxEnd + 1
	local awake = math.abs(ds) + math.abs(dl) > 1e-3
	if not awake then for _, b in bodies do if not b.asleep then awake = true; break end end end
	if awake and #bodies > 0 then
		local n = math.clamp(math.ceil(dt / STEP), 1, 12)
		local h = dt / n
		local tv = V(dl / dt, 0, -ds / dt)
		for k = 1, n do
			local t = k / n
			-- truck in road coordinates anchored at its own start of the frame
			local tr = CFrame.new(fromLat + dl * t, 0, -ds * t) * CFrame.Angles(0, fromH + dh * t, 0)
			substep(h, tr, tr:Inverse(), tv, fromS, plow, back)
		end
	end
	table.clear(list)
	table.clear(frames)
	for i, b in bodies do
		list[i] = b.part
		frames[i] = Road.place(View.frame, b.s0 - b.p.Z, b.p.X) * CFrame.new(0, b.p.Y, 0) * b.r * b.off
	end
	for i = #puffs, 1, -1 do
		local q = puffs[i]
		q.t += dt
		if q.t > 1.7 then q.p:Destroy(); table.remove(puffs, i)
		else table.insert(list, q.p); table.insert(frames, Road.place(View.frame, q.s, q.lat) * CFrame.new(0, 1, 0)) end
	end
	if #list > 0 then workspace:BulkMoveTo(list, frames, Enum.BulkMoveMode.FireCFrameChanged) end
end

return Crash
