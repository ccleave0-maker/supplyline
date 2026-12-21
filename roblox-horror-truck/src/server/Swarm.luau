--!strict
-- Packs of eyeballs that hunt the moving truck every few minutes. They fly in truck space (= workspace), so speed never matters.
local RS = game:GetService("ReplicatedStorage")
local Shared = RS:WaitForChild("Shared")
local Config, State, Spec = require(Shared.Config), require(Shared.State), require(Shared.TruckSpec)
local World = require(script.Parent.World)
local K = Config.Swarm
local Swarm = {}

type Eye = { id: number, kind: number, p: Vector3, v: Vector3, hp: number, max: number, cool: number, bite: number, daze: number, seed: number, yaw: number }
type Prey = { player: Player, pos: Vector3, aboard: boolean }
Swarm.list = {} :: { Eye }
Swarm.timer = 0
Swarm.age = 0
Swarm.waves = 0
local clock, serial, zap = 0, 0, 0
local rng = Random.new()

local function wait(): number return rng:NextNumber(K.minGap, K.maxGap) end
function Swarm.reset()
	Swarm.list, Swarm.timer, Swarm.age, Swarm.waves = {}, wait(), 0, 0
end
function Swarm.clear() Swarm.list = {}; Swarm.timer = math.max(Swarm.timer, 60) end
function Swarm.active(): boolean return #Swarm.list > 0 end
local function tail(): number return if State.has("trailer") then Spec.openEnd else Spec.boxEnd end

function Swarm.spawn(party: number)
	Swarm.waves += 1
	Swarm.age = 0
	local far = World.pose.s / Config.ROUTE
	local n = math.clamp(math.floor(1.6 + party * 0.8 + far * 2.2 + rng:NextNumber(0, 1.2)), 2, K.most)
	if party == 1 then n = math.min(n, 3) end -- nobody else to work the minigun
	n = math.min(n, 1 + Swarm.waves) -- two at first, then one more each time
	for i = 1, n do
		serial = serial % 60 + 1
		local side = if i % 2 == 0 then 1 else -1
		table.insert(Swarm.list, {
			id = 100 + serial, kind = rng:NextInteger(1, 3), p = Vector3.new(side * rng:NextNumber(4, 34), rng:NextNumber(6, 17), tail() + 135 + i * 11), v = Vector3.zero,
			hp = K.health, max = K.health, cool = rng:NextNumber(0.5, 2), bite = 0, daze = 0, seed = rng:NextNumber(0, 90), yaw = 0,
		})
	end
end

function Swarm.find(id: number): Eye?
	for _, e in Swarm.list do if e.id == id then return e end end
	return nil
end
function Swarm.position(id: number): Vector3?
	local e = Swarm.find(id)
	return e and e.p
end
-- how much scrap falls out of one of them
function Swarm.drop(kind: number): number return K.scrap - (if State.num("Party") > 2 then 1 else 0) + (if kind == 3 then 1 else 0) + (if State.has("magnet") then 2 else 0) end
function Swarm.hit(id: number, damage: number): (Eye?, boolean)
	for i, e in Swarm.list do
		if e.id == id then
			e.hp -= damage
			e.v += Vector3.new(0, 1.5, math.min(14, damage * 0.4)) -- bullets shove it back
			if e.hp <= 0 then table.remove(Swarm.list, i); return e, true end
			return e, false
		end
	end
	return nil, false
end
-- the blast horn throws the whole pack off the truck
function Swarm.blast(): boolean
	for _, e in Swarm.list do
		e.v += Vector3.new(math.sign(e.p.X) * 16, 12, 62)
		e.cool, e.daze = 3, 1.1
	end
	return #Swarm.list > 0
end

-- bite(player, damage, why), door(damage), fx(name, ...). skinBusy: the Skinwalker has the stage
function Swarm.update(dt: number, prey: { Prey }, party: number, skinBusy: boolean, boss: boolean, bite: (Player, number, string) -> (), fx: (string, ...any) -> ())
	clock += dt
	if #Swarm.list == 0 then
		Swarm.timer -= dt
		if Swarm.timer <= 0 and not skinBusy and World.pose.v > 25 and #prey > 0 and World.pose.s < Config.ROUTE - 1500 then
			Swarm.timer = wait()
			Swarm.spawn(party)
			fx("swarm", #Swarm.list)
		end
		return
	end
	Swarm.age += dt
	local mercy = if party == 1 then K.alone else 1
	local leaving = Swarm.age > K.life or #prey == 0
	local rear, doorHp = tail(), State.num("Door")
	local shocked = false
	zap -= dt
	local st = World.nearStop(160)
	local scf = st and World.stopCF(st)
	for i = #Swarm.list, 1, -1 do
		local e = Swarm.list[i]
		e.cool = math.max(0, e.cool - dt)
		e.bite = math.max(0, e.bite - dt * 2.5)
		-- who can it reach? somebody on the open deck, in the doorway, or on foot outside
		local target: Prey?, bd = nil, math.huge
		for _, q in prey do
			local z = q.pos.Z
			local open = not q.aboard or z > 41 or (z > 4 and (doorHp <= 0 or State.get("RearOpen") == true))
			if open and not q.aboard and st and scf and World.inside(st.kind, scf:PointToObjectSpace(q.pos)) then open = false end
			if open then
				local d = (q.pos - e.p).Magnitude
				if d < bd then target, bd = q, d end
			end
		end
		local wob = Vector3.new(math.sin(clock * 1.7 + e.seed) * 2.6, math.sin(clock * 2.3 + e.seed * 2) * 1.4, math.cos(clock * 1.3 + e.seed) * 2.2)
		local goal: Vector3
		if leaving then goal = e.p + Vector3.new(math.sign(e.p.X) * 10, 6, 60)
		elseif target then
			local at = target.pos + Vector3.new(0, 1.2, 0)
			-- into the box only through the back door, never through its walls
			if target.aboard and target.pos.Z < 40 and e.p.Z > 41.5 and (math.abs(e.p.X) > 1.6 or e.p.Y > 11 or e.p.Y < 6) then at = Vector3.new(0, 8.4, 44) end
			goal = at + (if e.cool > 0.4 then wob + Vector3.new(math.sin(e.seed * 7) * 5, 3, 6) else Vector3.zero) -- backs off, then lunges
			if target.aboard and target.pos.Z < 40 and e.p.Z < 42 then goal = Vector3.new(math.clamp(goal.X, -3, 3), math.clamp(goal.Y, 6.5, 11), goal.Z) end
		else goal = Vector3.new(math.sin(e.seed * 5) * 3, 8.5 + math.sin(e.seed * 3) * 2.4, 43.4 + (if e.cool > 0.5 then 5 else 0)) + wob * 0.35 end
		local to = goal - e.p
		local fast = K.speed * (if to.Magnitude > 45 then 1.7 else 1)
		e.daze = math.max(0, e.daze - dt)
		e.v += (to.Unit * math.min(fast, to.Magnitude * 2.6) - e.v) * math.min(1, dt * (if e.daze > 0 then 0.4 else 3.2))
		for j, o in Swarm.list do -- they jostle, they never overlap
			if j ~= i then
				local d = e.p - o.p
				if d.Magnitude < 4 and d.Magnitude > 0.01 then e.v += d.Unit * (4 - d.Magnitude) * 9 * dt * 4 end
			end
		end
		e.p += e.v * dt
		e.p = Vector3.new(e.p.X, math.max(2.6, e.p.Y), e.p.Z)
		-- keep outside the steel box unless it came in through the door
		if e.p.Z < 41.8 and e.p.Z > -24 and math.abs(e.p.X) < 7 and e.p.Y < 16 and not (e.p.Z > 0 and math.abs(e.p.X) < 3.6 and e.p.Y > 5.5 and e.p.Y < 12 and (doorHp <= 0 or State.get("RearOpen") == true)) then e.p = Vector3.new(e.p.X, e.p.Y, 41.8) end
		local look = if target then target.pos - e.p else Vector3.new(0, 0, -1)
		local want = math.atan2(-look.X, -look.Z)
		e.yaw += ((want - e.yaw + math.pi) % (2 * math.pi) - math.pi) * math.min(1, dt * 9)
		if leaving then
			if e.p.Z > rear + 150 or Swarm.age > K.life + 12 then table.remove(Swarm.list, i) end
		elseif target and bd < 4.8 and e.cool <= 0 then
			e.cool, e.bite = K.bite, 1
			bite(target.player, K.damage * mercy, "eye")
		elseif not target and doorHp > 0 and e.cool <= 0 and (e.p - Vector3.new(0, 8.5, 42)).Magnitude < 7 then
			e.cool, e.bite = K.bite, 1
			doorHp = math.max(0, doorHp - K.gnaw * mercy * (if State.has("armor") then 0.4 else 1))
			State.set("Door", doorHp)
			if doorHp <= 0 then fx("broke", "Door") end
			if State.has("shock") and doorHp > 0 and zap <= 0 then shocked = true end
		end
	end
	if shocked then -- the live door bites back at everything on it
		zap = 3.5
		fx("zap")
		for _, e in table.clone(Swarm.list) do
			if (e.p - Vector3.new(0, 8.5, 42)).Magnitude < 9 then
				local m, dead = Swarm.hit(e.id, 40)
				if m and dead then
					local n = Swarm.drop(m.kind)
					State.set("Scrap", State.num("Scrap") + n)
					fx("mobdead", m.id, m.kind, n)
				end
			end
		end
	end
	if #Swarm.list == 0 then fx("swarmover") end
end

-- 11 bytes each, same layout as house monsters but at 1/50 stud, for the longer distances
function Swarm.write(b: buffer, at: number)
	for _, e in Swarm.list do
		buffer.writeu8(b, at, e.id)
		buffer.writeu8(b, at + 1, e.kind)
		buffer.writei16(b, at + 2, math.clamp(e.p.X * 50, -32000, 32000))
		buffer.writei16(b, at + 4, math.clamp(e.p.Y * 50, -32000, 32000))
		buffer.writei16(b, at + 6, math.clamp(e.p.Z * 50, -32000, 32000))
		buffer.writeu8(b, at + 8, math.floor((e.yaw % (2 * math.pi)) / (2 * math.pi) * 255))
		buffer.writeu8(b, at + 9, 128 + math.floor(e.bite * 100))
		buffer.writeu8(b, at + 10, math.clamp(math.ceil(e.hp / e.max * 255), 1, 255))
		at += 11
	end
end

return Swarm
