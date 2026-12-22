--!strict
-- The Skinwalker. One creature, one state machine, run by the server ~15 times a second.
-- Ground states use road coordinates (s, lat); truck states use truck space, which is also workspace.
local RS = game:GetService("ReplicatedStorage")
local Shared = RS:WaitForChild("Shared")
local Config, State, Net, Spec, Geo = require(Shared.Config), require(Shared.State), require(Shared.Net), require(Shared.TruckSpec), require(Shared.Geo)
local World = require(script.Parent.World)
local K = Config.Skin

export type Prey = { player: Player, root: BasePart, hum: Humanoid, pos: Vector3, aboard: boolean, seat: string?, wound: number }
export type Host = {
	prey: () -> { Prey }, party: () -> number,
	hurt: (Player, number, string) -> (), free: (Player) -> (), kill: (Player) -> (), hold: (Player, boolean) -> (), call: (number) -> (),
}

local S = {
	mode = "away", t = 0, timer = 30, ground = true,
	s = 0, lat = 0, yaw = 0, cf = CFrame.identity, -- cf: truck space
	scare = 0, boss = false, bossDead = false, hp = 0, maxHp = 0, nextStagger = 0,
	victim = nil :: Player?, saves = 0, grabs = 0, struggle = 0, spot = "rear", glimpsed = false, clock = 0, keepHp = 1, fight = 0, calls = 0, bleeding = false, hold = false, zap = 0, night = false,
}
local host: Host
local rng = Random.new()

function S.start(h: Host, again: boolean?)
	host = h
	S.keepHp = if again and S.boss and not S.bossDead then math.max(0.04, S.hp / math.max(1, S.maxHp) - K.bossWipe) else 1
	S.mode, S.t, S.timer, S.scare, S.victim, S.boss, S.glimpsed, S.grabs = "away", 0, 30, 0, nil, false, false, 0
	S.night, S.fight, S.calls = false, 0, 0
	S.bossDead = again == true and S.bossDead
	if S.bossDead then S.mode = "dead" end
	State.set("BossHP", nil)
end

local function go(mode: string) S.mode, S.t = mode, 0 end
local function fx(name: string, ...: any) Net.Fx:FireAllClients(name, ...) end
local function truckZ(): number return if State.has("trailer") then Spec.openEnd else Spec.boxEnd end

function S.position(): Vector3 -- rough body centre in workspace
	if S.ground then return (World.ground(S.s, S.lat) * CFrame.new(0, 9, 0)).Position end
	return S.cf * Vector3.new(0, 7.5, -3)
end
function S.active(): boolean return S.mode ~= "away" and S.mode ~= "dead" end

local function toGround()
	if not S.ground then
		local s, lat = World.toRoad(S.cf.Position)
		S.s, S.lat, S.ground = s, lat, true
		local _, y = S.cf:ToOrientation()
		S.yaw = y + World.pose.h
	end
end

local function letGo()
	local v = S.victim
	S.victim = nil
	if v then host.free(v) end
end

local function away(min: number?, max: number?)
	letGo()
	S.ground, S.scare, S.glimpsed = true, 0, false
	S.timer = rng:NextNumber(min or K.minAway, max or K.maxAway) * (if host.party() == 1 then 1.45 else 1) -- it plays longer with someone alone
	go("away")
end
S.away = away

local function flee()
	letGo()
	toGround()
	S.scare = 0
	fx("scream")
	go("scream")
end

-- somebody got back up in a burst of light: it lets go of the truck and runs, unless it is past being scared
function S.scareOff()
	if S.boss then
		if S.mode == "rear" or S.mode == "hood" or S.mode == "roof" or S.mode == "deck" or S.mode == "inside" then toGround(); go("stagger") end
	elseif S.mode ~= "away" and S.mode ~= "dead" and S.mode ~= "scream" and S.mode ~= "flee" and S.mode ~= "grab" and S.mode ~= "eat" then
		flee()
	end
end

-- the nearest prey that satisfies `ok`
local function nearest(from: Vector3, ok: (Prey) -> boolean): (Prey?, number)
	local best, bd = nil, math.huge
	for _, p in host.prey() do
		if ok(p) then
			local d = (p.pos - from).Magnitude
			if d < bd then best, bd = p, d end
		end
	end
	return best, bd
end

local function grab(p: Prey)
	S.victim, S.saves, S.struggle, S.scare = p.player, 0, 0, 0
	S.grabs += 1
	host.hold(p.player, true)
	State.set("GrabT", K.grabTime)
	fx("grab", p.player)
	go("grab")
end

local function beginChase()
	S.ground, S.s, S.lat = true, math.max(-600, World.pose.s - truckZ() - 250), World.pose.lat + rng:NextNumber(-8, 8)
	S.scare = 0
	fx("chase")
	go("chase")
end

local function moveGround(ts: number, tl: number, speed: number, dt: number): number
	local ds, dl = ts - S.s, tl - S.lat
	local d = math.sqrt(ds * ds + dl * dl)
	if d > 0.1 then
		local k = math.min(1, speed * dt / d)
		S.s += ds * k
		S.lat += dl * k
		local want = math.atan2(-dl, ds) -- facing -Z = down the road
		local diff = (want - S.yaw + math.pi) % (2 * math.pi) - math.pi
		S.yaw += diff * math.min(1, dt * 7)
	end
	-- too big for doorways: slides around houses
	local here = World.ground(S.s, S.lat).Position
	local out = World.slide(here, 3.4, 6)
	if (out - here).Magnitude > 0.01 then S.s, S.lat = World.toRoad(out) end
	return d
end

local function bossDies()
	letGo()
	toGround()
	S.bossDead = true
	go("dead")
	fx("bossdead")
end

-- called for every accepted bullet. returns true when it counted
function S.hit(player: Player?, damage: number): boolean
	if S.mode == "away" or S.mode == "dead" or S.mode == "eat" or S.mode == "scream" or S.mode == "flee" or S.mode == "rise" then return false end
	if S.boss then
		S.hp = math.max(0, S.hp - damage)
		State.set("BossHP", S.hp / S.maxHp)
	end
	if S.mode == "grab" then
		if player ~= S.victim then S.saves += damage / 18 end
		if S.saves >= K.rescueHits then
			fx("saved", player or S.victim, S.victim)
			if S.boss then letGo(); toGround(); go("stagger") else flee() end
		end
		return true
	end
	if S.boss then
		if S.hp <= 0 then
			bossDies()
		elseif S.hp <= S.nextStagger and S.mode ~= "stagger" then
			S.nextStagger = S.hp - S.maxHp * K.bossStagger
			toGround()
			fx("stagger")
			go("stagger")
			S.calls += 1
			if S.calls % 2 == 1 then host.call(2 + host.party()); fx("called") end -- it screams for help
		end
		return true
	end
	S.scare += damage
	local need = K.scareDamage * (0.7 + 0.45 * host.party()) * (if S.ground then 1 else 1.5)
	if S.mode == "stand" or S.scare >= need then flee() end
	return true
end

function S.tryStruggle(player: Player)
	if S.mode ~= "grab" or player ~= S.victim then return end
	S.struggle += 1
	-- alone you can fight loose. With living friends it only buys them time
	if #host.prey() <= 1 and S.struggle >= math.min(38, 20 + S.grabs * 4) then
		fx("saved", player, player)
		if S.boss then letGo(); toGround(); go("stagger") else flee() end
	elseif S.struggle % 5 == 0 and S.struggle <= 20 then
		S.t = math.max(0, S.t - 0.5)
	end
end

local function finishGrab()
	local v = S.victim
	if not v then return go("scream") end
	local wound = v:GetAttribute("Wound") or 0
	if wound == 0 then
		v:SetAttribute("Wound", 1)
		fx("maul", v)
		letGo()
		host.hurt(v, Config.Player.health / 2, "maul")
		toGround()
		if S.boss then go("stagger") else fx("scream"); go("flee") end
	else
		fx("execute", v)
		go("eat")
	end
end

local spots: { [string]: (number) -> CFrame } = {
	rear = function() return Spec.clingRear end,
	hood = function() return Spec.clingHood end,
	roof = function(t) return CFrame.new(0, 14.2, 30 - math.min(t * 9, 42)) end,
	deck = function(t) return CFrame.new(0, 4.5, 60 - math.min(t * 7, 11)) end,
}

function S.update(dt: number, night: boolean)
	S.t += dt
	S.clock += dt
	local pose = World.pose
	local boss = not S.bossDead and pose.s >= Config.ROUTE + Config.Cave.wake
	if boss and not S.boss then
		S.boss = true
		S.maxHp = K.bossHealth + K.bossPerPlayer * (host.party() - 1)
		S.hp = S.maxHp * S.keepHp
		S.nextStagger = S.hp - S.maxHp * K.bossStagger
		State.set("BossHP", S.keepHp)
		State.set("Phase", "boss")
		fx("boss")
		letGo()
		local nest = Config.Cave.nest
		S.ground, S.s, S.lat = true, Config.ROUTE + Config.Cave.tunnel + Config.Cave.hall / 2 - nest.Z - 14, nest.X - 10
		S.yaw, S.scare, S.bleeding, S.fight, S.calls = 2.5, 0, false, 0, 0
		go("rise")
	end
	-- the fight always ends: hold out long enough and its wounds catch up with it, unless it has someone in its hands
	if S.boss and not S.bossDead and #host.prey() > 0 then S.fight += dt end
	if S.boss and not S.bossDead and S.fight > K.bossBleedAfter and #host.prey() > 0 then
		if not S.bleeding then S.bleeding = true; fx("bleeding") end
		S.hp = math.max(0, S.hp - S.maxHp * K.bossBleed * dt)
		State.set("BossHP", S.hp / S.maxHp)
		if S.hp <= 0 and S.mode ~= "grab" and S.mode ~= "eat" then return bossDies() end
	end
	if S.victim and not S.victim.Parent then S.victim = nil; if S.mode == "grab" or S.mode == "eat" then toGround(); go("flee") end end

	-- it owns the night and only the night. Near the mountain it is already waiting inside
	night = night and pose.s < Config.ROUTE - 2500
	if night and not S.night then S.timer = rng:NextNumber(K.firstNight[1], K.firstNight[2]) end
	S.night = night
	if not night and not S.boss and S.mode ~= "away" and S.mode ~= "dead" and S.mode ~= "scream" and S.mode ~= "flee" and S.mode ~= "grab" and S.mode ~= "eat" then
		fx("sunrise")
		flee()
	end
	if S.mode == "rise" then
		if S.t > 3.4 then go("hunt") end
	elseif S.mode == "away" then
		if S.bossDead or not night or #host.prey() == 0 then return end
		S.timer -= dt
		if S.hold and S.timer < 25 then S.timer = 25 end -- one horror at a time: it lets the eyeballs finish
		if not S.boss and not S.glimpsed and S.timer < 40 and pose.v > 30 and S.timer > 18 then
			S.glimpsed = true
			if rng:NextNumber() < 0.65 then
				S.ground, S.s, S.lat = true, pose.s + 300, pose.lat + (if pose.lat > 0 then -1 else 1) * rng:NextNumber(9.5, 15) -- in the next lane, at the edge of the light
				S.yaw = math.pi
				return go("stand")
			end
			fx("distant")
		end
		if S.timer <= 0 then
			local outside = nearest(Vector3.zero, function(p) return not p.aboard end)
			if pose.v < 8 then
				local side = if rng:NextNumber() < 0.5 then -1 else 1
				S.ground, S.s, S.lat, S.scare = true, pose.s - 90, side * 138, 0
				fx(if outside then "hunt" else "chase")
				go("hunt")
			else
				beginChase()
			end
		end

	elseif S.mode == "stand" then -- it just watches
		S.yaw = math.atan2(S.lat - pose.lat, pose.s - S.s)
		if S.s - pose.s < 75 or S.t > 14 then go("cross"); fx("stinger") end
	elseif S.mode == "cross" then
		moveGround(S.s + 30, if S.lat < pose.lat then pose.lat + 110 else pose.lat - 110, 95, dt) -- right across the headlights
		if S.t > 1.3 then local keep = S.timer; away(); S.timer = keep; S.glimpsed = true end

	elseif S.mode == "chase" then
		local rear = pose.s - truckZ() - 9
		local gap = rear - S.s
		local speed = pose.v + K.chaseGain * math.clamp(gap / 130, 0.38, 1.4)
		moveGround(math.max(rear, S.s + 1), pose.lat, math.max(speed, 42), dt)
		if pose.v < 4 and nearest(Vector3.zero, function(p) return not p.aboard end) then go("hunt")
		elseif rear - S.s < 3 then
			local r = rng:NextNumber()
			local solo = #host.prey() <= 1
			local glassWeight = if solo then 0.6 else 0.35
			S.spot = if r < glassWeight then "roof" elseif State.has("trailer") then "deck" else "rear"
			S.ground = false
			S.cf = CFrame.new(0, 0, truckZ() + 9)
			fx("leap", S.spot)
			go("leap")
		end

	elseif S.mode == "leap" then
		local k = math.clamp(S.t / 0.75, 0, 1)
		local to = spots[S.spot](0)
		S.cf = CFrame.new(0, 0, truckZ() + 9):Lerp(to, k) + Vector3.new(0, math.sin(k * math.pi) * 6, 0)
		if k >= 1 then fx("land", S.spot); go(S.spot) end

	elseif S.mode == "roof" then
		S.cf = spots.roof(S.t)
		if S.t > 5 then S.spot = "hood"; fx("land", "hood"); go("hood") end

	elseif S.mode == "deck" then
		S.cf = spots.deck(S.t)
		local p, d = nearest(S.cf * Vector3.new(0, 4, -5), function(q) return q.aboard and q.pos.Z > 41 end)
		if p and d < 9 and S.t > 1.2 then grab(p)
		elseif S.t > 1.8 then S.spot = "rear"; go("rear") end

	elseif S.mode == "rear" or S.mode == "hood" then
		local rear = S.mode == "rear"
		local key, armor = if rear then "Door" else "Glass", State.has(if rear then "armor" else "cage")
		if rear and State.has("shock") and State.num("Door") > 0 and S.t > 2.5 and S.clock > S.zap then
			S.zap = S.clock + 9
			fx("zap")
			S.hit(nil, 60)
			if S.mode ~= "rear" then return end
		end
		S.cf = spots[S.mode](S.t)
		local hp = State.num(key)
		if hp > 0 then
			local rate = (if rear then K.doorDps else K.glassDps) * (if armor then 0.4 else 1) * (if S.boss then 1.5 else 1)
			hp = math.max(0, hp - rate * dt)
			State.set(key, hp)
			if hp <= 0 then fx("broke", key) end
			if S.t > 15 then -- gives up on it for now and drops off
				toGround()
				if S.boss then go("stagger") else fx("scream"); go("flee") end
			end
		elseif rear then
			go("inside")
		else
			local p = nearest(Vector3.new(0, 8, -9), function(q) return q.aboard and q.pos.Z < 3 end)
			if p and S.t > 1 then grab(p) elseif S.t > 5 then S.spot = "rear"; go(if State.has("trailer") then "deck" else "rear") end
		end

	elseif S.mode == "inside" then -- crawls up the trailer towards whoever is nearest
		local z = S.cf.Position.Z
		if S.t < 0.1 then z = 47 end
		local p = nearest(Vector3.new(0, 8, z), function(q) return q.aboard and q.pos.Z < z + 6 and q.pos.Z > -14 end)
		if not p then p = nearest(Vector3.new(0, 8, z), function(q) return q.aboard end) end
		if p then
			local goal = math.clamp(p.pos.Z + 7.5, 8, 47)
			z += math.clamp(goal - z, -5.5 * dt, 7 * dt)
			S.cf = CFrame.new(0, 3.3, z)
			local reach = (p.pos - Vector3.new(0, 8, z - 5)).Magnitude
			if reach < (if p.seat then 14 else 8.5) and S.t > 1 then grab(p) end
		elseif S.t > 4 then
			toGround()
			go(if #host.prey() > 0 then "hunt" else "flee")
		end
		if S.t > 22 then flee() end

	elseif S.mode == "hunt" then
		local here = World.ground(S.s, S.lat).Position
		local st = World.nearStop(200)
		local scf = st and World.stopCF(st)
		local p, d = nearest(here, function(q)
			if q.aboard then return false end
			local h = World.house(q.pos) -- out of reach indoors, except right behind the door
			return not h or (q.pos - World.stopCF(h) * Vector3.new(table.unpack((Geo.houses :: any)[h.kind].door))).Magnitude <= 13
		end)
		if p then
			local ts, tl = World.toRoad(p.pos)
			moveGround(ts, tl, K.footSpeed * (if S.boss then 1.15 else 1), dt)
			if d < K.footReach + 3 then grab(p) end
		elseif pose.v > 8 and not S.boss then
			go("chase")
		elseif nearest(here, function(q) return q.aboard end) then
			-- everyone is locked in the truck: come to the back door
			if moveGround(pose.s - truckZ() - 9, pose.lat, 34, dt) < 3 then
				S.ground, S.spot, S.cf = false, (if S.boss and rng:NextNumber() < 0.45 then "roof" elseif State.has("trailer") then "deck" else "rear"), CFrame.new(0, 0, truckZ() + 9)
				fx("leap", S.spot)
				go("leap")
			end
		else -- all hiding in the house: it circles outside
			if st then
				local a = S.clock * 0.35
				local c, _ = scf :: CFrame, 0
				local ts, tl = World.toRoad(c * Vector3.new(math.cos(a) * 27, 0, math.sin(a) * 27))
				moveGround(ts, tl, 13, dt)
			end
			if S.t > 45 and not S.boss then flee() end
		end
		if S.t > 80 and not S.boss then flee() end

	elseif S.mode == "grab" then
		State.set("GrabT", math.max(0, K.grabTime - S.t))
		if S.t >= K.grabTime then finishGrab() end

	elseif S.mode == "eat" then
		if S.t > 6.6 then
			local v = S.victim
			S.victim = nil
			if v then host.free(v); host.kill(v) end
			toGround()
			go(if S.boss then "stagger" else "flee")
		end

	elseif S.mode == "scream" then
		if S.t > 1.5 then go("flee") end
	elseif S.mode == "flee" then
		moveGround(S.s - 60, if S.lat >= 0 then S.lat + 80 else S.lat - 80, K.fleeSpeed, dt)
		if S.t > 2.6 then away() end
	elseif S.mode == "stagger" then
		if S.t > K.bossStaggerTime then if S.boss or pose.v < 8 then go("hunt") else beginChase() end end
	end
end

-- what clients need to draw it: mode, ground?, a,b,c, yaw, time in mode
function S.wire(): (string, boolean, number, number, number, number, number)
	if S.ground then return S.mode, true, S.s - World.pose.s, S.lat, 0, S.yaw, S.t end
	local p = S.cf.Position
	return S.mode, false, p.X, p.Y, p.Z, 0, S.t
end

return S
