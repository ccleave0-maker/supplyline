--!strict
-- Eyeball horrors (inside) and crawlers (outside). They live in the space of the house they haunt.
local RS = game:GetService("ReplicatedStorage")
local Shared = RS:WaitForChild("Shared")
local Config, Geo, WorldGen = require(Shared.Config), require(Shared.Geo), require(Shared.WorldGen)
local World = require(script.Parent.World)
local Mobs = {}

export type Mob = { id: number, kind: number, p: Vector3, yaw: number, hp: number, max: number, awake: boolean, bite: number, cool: number, home: Vector3, wander: number, dir: number, seen: number }
export type Prey = { player: Player, pos: Vector3, aboard: boolean }

Mobs.list = {} :: { Mob }
Mobs.stop = nil :: WorldGen.Stop?
Mobs.dead = {} :: { [string]: boolean } -- "stop:slot", so killed monsters stay dead when you come back
local rng = Random.new()

function Mobs.reset()
	Mobs.list, Mobs.stop, Mobs.dead = {}, nil, {}
end

local function spawn(st: WorldGen.Stop)
	Mobs.stop, Mobs.list = st, {}
	local house = (Geo.houses :: any)[st.kind]
	local function add(id: number, kind: number, p: Vector3, hp: number)
		if Mobs.dead[st.id .. ":" .. id] then return end
		table.insert(Mobs.list, { id = id, kind = kind, p = p, yaw = rng:NextNumber(-3, 3), hp = hp, max = hp, awake = false, bite = 0, cool = 0, home = p, wander = 0, dir = 0, seen = 0 })
	end
	for i = 1, math.min(st.eyes, #house.spots) do add(i, i, Vector3.new(house.spots[i][1], house.spots[i][2], house.spots[i][3]), Config.Eye.health) end
	for i = 1, st.crawlers do
		local a = rng:NextNumber(0, math.pi) -- front half, between the house and the road
		-- a town's crawlers are spread over the whole street
		add(10 + i, 4, if st.town then Vector3.new(rng:NextNumber(-85, 85), 0, rng:NextNumber(24, 44)) else Vector3.new(math.cos(a) * rng:NextNumber(17, 26), 0, 12 + math.sin(a) * rng:NextNumber(3, 14)), Config.Crawler.health)
	end
end

-- the Skinwalker calls them out of the cracks: n crawlers around the hall, wide awake
function Mobs.call(n: number)
	local st = Mobs.stop
	if not st then return end
	for id = 11, 24 do
		if n < 1 then break end
		local used = false
		for _, m in Mobs.list do if m.id == id then used = true end end
		if used then continue end
		n -= 1
		local p = Vector3.new((if rng:NextNumber() < 0.5 then -1 else 1) * rng:NextNumber(38, 60), 0, rng:NextNumber(-90, 90))
		table.insert(Mobs.list, { id = id, kind = 4, p = p, yaw = 0, hp = Config.Crawler.health, max = Config.Crawler.health, awake = true, bite = 0, cool = 1, home = p, wander = 0, dir = 0, seen = 0 })
	end
end
-- the closest one a guard on the truck can see: nothing that is still inside a house
function Mobs.nearest(from: Vector3, range: number): (number?, Vector3?)
	local st = Mobs.stop
	local id, at, bd = nil, nil, range
	if not st then return nil, nil end
	local cf = World.stopCF(st)
	for _, m in Mobs.list do
		if m.awake and not World.inside(st.kind, m.p) then
			local p = cf * (m.p + Vector3.new(0, 1, 0))
			local d = (p - from).Magnitude
			if d < bd then id, at, bd = m.id, p, d end
		end
	end
	return id, at
end

function Mobs.hit(id: number, damage: number): (Mob?, boolean)
	for i, m in Mobs.list do
		if m.id == id then
			m.hp -= damage
			m.awake = true
			if m.hp <= 0 then
				table.remove(Mobs.list, i)
				if Mobs.stop then Mobs.dead[Mobs.stop.id .. ":" .. id] = true end
				return m, true
			end
			return m, false
		end
	end
	return nil, false
end

function Mobs.position(id: number): Vector3?
	local st = Mobs.stop
	if not st then return nil end
	for _, m in Mobs.list do
		if m.id == id then return World.stopCF(st) * (m.p + Vector3.new(0, if m.kind == 4 then 1.2 else 0, 0)) end
	end
	return nil
end

function Mobs.update(dt: number, prey: { Prey }, bite: (Player, number, string) -> ())
	local st = Mobs.stop
	if st and math.abs(st.s - World.pose.s) > 520 then Mobs.stop, Mobs.list, st = nil, {}, nil end
	if not st then
		st = World.nearStop(430)
		if not st then return end
		spawn(st)
	end
	local cf = World.stopCF(st :: any)
	local kind = (st :: any).kind
	local hall = kind == "cave"
	local locals = {}
	for _, p in prey do
		if not p.aboard then table.insert(locals, { player = p.player, p = cf:PointToObjectSpace(p.pos), house = World.house(p.pos) }) end
	end
	-- both sides of a building's front door, in the space these monsters live in
	local function door(h: WorldGen.Stop): (Vector3, Vector3)
		local d = (Geo.houses :: any)[h.kind].door
		local rel = cf:ToObjectSpace(World.stopCF(h))
		local a, b = rel * Vector3.new(d[1], 0, d[3] + 1), rel * Vector3.new(d[1], 0, math.max(0, d[3] - 11))
		return a * Vector3.new(1, 0, 1), b * Vector3.new(1, 0, 1)
	end
	for _, m in Mobs.list do
		local eye = m.kind < 4
		local spec = if eye then Config.Eye else Config.Crawler
		m.cool = math.max(0, m.cool - dt)
		m.bite = math.max(0, m.bite - dt * 2.5)
		local best, bd = nil, math.huge
		for _, q in locals do
			local dd = (q.p - m.p).Magnitude
			if dd < bd then best, bd = q, dd end
		end
		local goal = m.home
		local speed = spec.speed * 0.3
		if best and (m.awake or bd < (if eye then Config.Eye.wake else 42)) and bd < (if hall then 400 else 95) then
			local inA, inB = World.house(cf * (m.p + Vector3.yAxis)), best.house
			if not m.awake and (not eye or World.clear(kind, m.p, best.p)) then m.awake = true end
			if m.awake then
				speed = spec.speed
				goal = best.p
				if inA ~= inB then
					local h = (inA or inB) :: WorldGen.Stop
					local doorOut, doorIn = door(h)
					local gate = if inA then doorOut else doorIn
					local gateNear = if inA then doorIn else doorOut
					local flat = Vector3.new(m.p.X, 0, m.p.Z)
					local side = (gate - gateNear).Unit:Cross(Vector3.yAxis) -- how far off the line through the door
					goal = if (flat - gateNear).Magnitude > 3 and math.abs((flat - gateNear):Dot(side)) > 1.6 then gateNear else gate
				end
				if bd < (if eye then 4.6 else 3.4) and m.cool <= 0 then
					m.cool, m.bite = (spec :: any).bite, 1
					bite(best.player, spec.damage, if eye then "eye" else "crawler")
				end
			end
		else
			m.awake = m.awake and bd < 95
		end
		if m.wander > 0 then -- unstick: slide sideways for a moment
			m.wander -= dt
			goal = m.p + Vector3.new(math.sin(m.dir) * 5, 0, math.cos(m.dir) * 5)
		end
		local to = Vector3.new(goal.X - m.p.X, 0, goal.Z - m.p.Z)
		local before = m.p
		if to.Magnitude > (if m.awake then 1.8 else 0.5) then
			local step = to.Unit * math.min(to.Magnitude, speed * dt)
			local y0 = m.p.Y
			m.p = if (st :: any).town and not eye then cf:PointToObjectSpace(World.slide(cf * (m.p + step), 1, y0 + 1.5)) else World.push(kind, m.p + step, if eye then 1.5 else 1.0, y0 + 1.5)
			m.p = Vector3.new(m.p.X, y0, m.p.Z)
			local want = math.atan2(-to.X, -to.Z)
			m.yaw += ((want - m.yaw + math.pi) % (2 * math.pi) - math.pi) * math.min(1, dt * 8)
			if m.awake and m.wander <= 0 then
				m.seen = if (m.p - before).Magnitude < step.Magnitude * 0.25 then m.seen + dt else 0
				if m.seen > 0.8 then m.seen, m.wander, m.dir = 0, 0.7, rng:NextNumber(-math.pi, math.pi) end
			end
		end
		-- height: eyeballs float at face level, crawlers follow the floor
		local floor = if not eye and World.house(cf * (m.p + Vector3.yAxis)) then 0.7 else 0
		local y = if eye then (if m.awake and best then math.clamp(best.p.Y + 0.6, 3.2, 17) else m.home.Y) else floor
		m.p += Vector3.new(0, (y - m.p.Y) * math.min(1, dt * 3), 0)
	end
end

-- 11 bytes per monster
function Mobs.wire(extra: number): buffer
	local st = Mobs.stop
	local n = if st then #Mobs.list else 0
	local b = buffer.create(2 + n * 11 + 1 + extra * 11)
	buffer.writeu8(b, 2 + n * 11, extra) -- Swarm.write fills the rest
	buffer.writeu8(b, 0, if st then st.id else 0)
	buffer.writeu8(b, 1, n)
	for i = 1, n do
		local m, o = Mobs.list[i], 2 + (i - 1) * 11
		buffer.writeu8(b, o, m.id)
		buffer.writeu8(b, o + 1, m.kind)
		buffer.writei16(b, o + 2, math.clamp(m.p.X * 100, -32000, 32000))
		buffer.writei16(b, o + 4, math.clamp(m.p.Y * 100, -32000, 32000))
		buffer.writei16(b, o + 6, math.clamp(m.p.Z * 100, -32000, 32000))
		buffer.writeu8(b, o + 8, math.floor((m.yaw % (2 * math.pi)) / (2 * math.pi) * 255))
		buffer.writeu8(b, o + 9, (if m.awake then 128 else 0) + math.floor(m.bite * 100))
		buffer.writeu8(b, o + 10, math.clamp(math.ceil(m.hp / m.max * 255), 1, 255))
	end
	return b
end

return Mobs
