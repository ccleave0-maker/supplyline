--!strict
-- One run of the highway: players, truck state, loot, crafting, bullets, endings.
local Players, RS, RunService = game:GetService("Players"), game:GetService("ReplicatedStorage"), game:GetService("RunService")
local Shared = RS:WaitForChild("Shared")
local Config, State, Net, Spec, Geo, Road, Day = require(Shared.Config), require(Shared.State), require(Shared.Net), require(Shared.TruckSpec), require(Shared.Geo), require(Shared.Road), require(Shared.Day)
local World, Skin, Mobs, Swarm, Friends, Save, Shop = require(script.Parent.World), require(script.Parent.Skin), require(script.Parent.Mobs), require(script.Parent.Swarm), require(script.Parent.Friends), require(script.Parent.Save), require(script.Parent.Shop)
local T = Config.Truck
local Match = {}

type Rec = { last: { [string]: number }, tokens: number, tokenAt: number, loading: boolean }
local party: { [Player]: Rec } = {}
local running = false
local conns: { RBXScriptConnection } = {}
local truck: Folder
local driverSeat: Seat, passengerSeat: Seat
local rearDoor: BasePart, sideDoor: BasePart, ramp: BasePart, deck: Folder?
local milestone, onFinish = 0, nil :: ((boolean) -> ())?
local turretUser: Player? = nil
local poseAt, wipeAt, hornAt = 0, 0, 0
local looted: { [string]: boolean } = {}
local safe: { [Player]: number } = {} -- until when nothing can touch someone who just got back up
local given: { [string]: boolean } = {} -- what each player already got this run, so leaving and coming back pays nothing twice
type Body = { aboard: boolean, p: Vector3, s: number, lat: number, y: number }
local bodies: { [Player]: Body } = {} -- where the dead lie: in the truck, or somewhere along the road
local soloAt = 0
local bought = 0 -- paid scrap still unspent: a wipe never takes it

local function fx(name: string, ...: any) Net.Fx:FireAllClients(name, ...) end
local function tell(p: Player, name: string, ...: any) Net.Fx:FireClient(p, name, ...) end

-- collision ------------------------------------------------------------------
local function block(parent: Instance, name: string, cf: CFrame, size: Vector3, collide: boolean?): Part
	local p = Instance.new("Part")
	p.Name, p.Anchored, p.Transparency, p.Size, p.CFrame = name, true, 1, size, cf
	p.CanCollide, p.CanTouch, p.CanQuery, p.CastShadow = collide ~= false, false, collide ~= false, false
	p.Material = Enum.Material.Metal
	p.Parent = parent
	return p
end
local function solids(parent: Instance, name: string, at: CFrame)
	for _, c in (Geo.colliders :: any)[name] do
		local p = block(parent, name, at * CFrame.new(c[1], c[2], c[3], c[7], c[8], c[9], c[10]), Vector3.new(c[4], c[5], c[6]))
		if name == "truck_cab" and c[6] == 0.3 then p.CanQuery = false end -- you can shoot out through the windshield
	end
end

function Match.buildTruck()
	if truck then truck:Destroy() end
	truck = Instance.new("Folder")
	truck.Name = "Truck"
	solids(truck, "truck_cab", CFrame.identity)
	solids(truck, "trailer_box", CFrame.identity)
	rearDoor = block(truck, "RearDoor", Spec.rearDoor, Vector3.new(5.6, 8.2, 0.4))
	sideDoor = block(truck, "SideDoor", Spec.sideDoor, Vector3.new(0.4, 8.2, 4.2))
	ramp = block(truck, "Ramp", Spec.sideRamp, Spec.sideRampSize, false)
	local function seat(name: string, cf: CFrame): Seat
		local s = Instance.new("Seat")
		s.Name, s.Anchored, s.Transparency, s.Size, s.CFrame = name, true, 1, Vector3.new(2, 0.6, 2), cf
		s.CanTouch, s.CanCollide, s.CanQuery = false, false, false
		s.Parent = truck
		return s
	end
	driverSeat, passengerSeat = seat("Driver", Spec.seat), seat("Passenger", Spec.passenger)
	deck = nil
	truck.Parent = workspace
end

local function doors()
	rearDoor.CanCollide = State.num("Door") > 0 and not State.get("RearOpen")
	rearDoor.CanQuery, sideDoor.CanQuery = false, false -- bullets go through thin doors
	local open = State.get("SideOpen") == true
	sideDoor.CanCollide, ramp.CanCollide, ramp.CanQuery = not open, open, open
end

local function buildDeck()
	if deck then return end
	local f = Instance.new("Folder")
	f.Name = "Deck"
	solids(f, "trailer_open", Spec.open)
	f.Parent = truck
	deck = f
end

-- players --------------------------------------------------------------------
local function parts(p: Player): (Model?, Humanoid?, BasePart?)
	local c = p.Character
	if not c then return nil, nil, nil end
	return c, c:FindFirstChildOfClass("Humanoid"), c:FindFirstChild("HumanoidRootPart") :: BasePart?
end

local function alive(p: Player): boolean return p:GetAttribute("Alive") == true end
local function prey(): { Skin.Prey }
	local out = {}
	for p in party do
		local _, h, r = parts(p)
		if alive(p) and h and r and h.Health > 0 and os.clock() > (safe[p] or 0) then
			local seat = if driverSeat.Occupant == h then "drive" elseif passengerSeat.Occupant == h then "ride" else nil
			table.insert(out, { player = p, root = r, hum = h, pos = r.Position, aboard = Spec.aboard(r.Position, State.has("trailer")), seat = seat, wound = p:GetAttribute("Wound") or 0 })
		end
	end
	return out
end
local function count(): number
	local n = 0
	for _ in party do n += 1 end
	return math.max(1, n)
end

local function leaveTurret(p: Player)
	if turretUser == p then
		turretUser = nil
		p:SetAttribute("Turret", nil)
		local _, _, r = parts(p)
		if r then r.Anchored = false end
	end
end

-- remembers where somebody fell, and tells every machine where to lay the body
local function lay(p: Player)
	local _, _, r = parts(p)
	local at = if r then r.Position else Vector3.new(-1.5, 7.6, 12)
	if at.Magnitude > 500 then at = Vector3.new(-1.5, 7.6, 12) end -- left behind: the others find them back in the trailer
	local onDeck = State.has("trailer")
	if Spec.aboard(at, onDeck) or math.abs(at.X) < 6.5 and at.Z > -28 and at.Z < (if onDeck then 77 else 50) then
		-- on the floor of the trailer or the deck, never on the hood, the roof or under the wheels
		local z = if at.Z > 41 and onDeck then math.clamp(at.Z, 45, 72) else math.clamp(at.Z, 5, 36)
		bodies[p] = { aboard = true, p = Vector3.new(math.clamp(at.X, -2.4, 1.6), 4.5, z), s = 0, lat = 0, y = 0 }
	else
		local s, lat = World.toRoad(at)
		local h = World.house(at)
		local y = 0
		if h then -- on the floor they were standing on
			local l = World.stopCF(h):PointToObjectSpace(at)
			y = if l.Y > 9.5 and h.kind == "house_b" then 9.8 else 0.7
		end
		bodies[p] = { aboard = false, p = Vector3.zero, s = s, lat = lat, y = y }
	end
	local b = bodies[p]
	p:SetAttribute("Body", if b.aboard then string.format("t,%.2f,%.2f,%.2f", b.p.X, b.p.Y, b.p.Z) else string.format("g,%.2f,%.2f,%.2f", b.s, b.lat, b.y))
end
local function bodyAt(p: Player): Vector3?
	local b = bodies[p]
	if not b then return nil end
	return if b.aboard then b.p else (World.ground(b.s, b.lat) * CFrame.new(0, b.y, 0)).Position
end
local function rise(p: Player)
	bodies[p] = nil
	p:SetAttribute("Body", nil)
end

local function spawnPlayer(p: Player, slot: number, health: number, at: Vector3?)
	local rec = party[p]
	if not rec or rec.loading then return end
	rec.loading = true
	local ok, err = pcall(function() p:LoadCharacterAsync() end)
	rec.loading = false
	if not ok then warn("character load failed", err); return end
	local c, h, r = parts(p)
	if not (c and h and r) then return end
	rise(p)
	c:PivotTo(if at then CFrame.new(at + Vector3.new(0, 3.2, 0)) else Spec.spawns[(slot - 1) % #Spec.spawns + 1])
	h.BreakJointsOnDeath = false
	h.MaxHealth, h.Health = Config.Player.health, health
	h.WalkSpeed = Config.Player.walk
	p:SetAttribute("Alive", true)
	p:SetAttribute("Grabbed", nil)
	p:SetAttribute("Can", nil)
	h.Died:Once(function()
		leaveTurret(p)
		p:SetAttribute("Alive", false)
		p:SetAttribute("Can", nil)
		lay(p)
		fx("died", p)
		task.delay(0.6, function() -- the clients have laid out a copy by now
			if p.Character == c and not alive(p) then c:Destroy() end
		end)
	end)
end

local function setup(p: Player)
	party[p] = { last = {}, tokens = 12, tokenAt = os.clock(), loading = false }
	p:SetAttribute("Alive", nil)
	p:SetAttribute("Wound", 0)
	rise(p)
	for _, r in Config.Recipes do if r.personal then p:SetAttribute(r.id, nil) end end
	p:SetAttribute("Light", nil)
	p:SetAttribute("FreeRevive", nil)
	p:SetAttribute("Guns", "pistol")
	for id, g in Config.Guns do p:SetAttribute("Mag_" .. id, g.mag) end
end

local function reviveAll(health: number): number
	local n, slot = 0, 0
	for p in party do
		slot += 1
		if not alive(p) then
			n += 1
			p:SetAttribute("Wound", 0)
			task.spawn(spawnPlayer, p, slot, health)
		end
	end
	return n
end

-- a bandage: they get up exactly where they lie
local function patch(p: Player, by: Player)
	local at = bodyAt(p)
	if not at or alive(p) or State.num("Bandages") < 1 or party[p].loading then return end
	State.set("Bandages", State.num("Bandages") - 1)
	p:SetAttribute("Wound", 0)
	safe[p] = os.clock() + 8
	fx("bandaged", p, by)
	task.spawn(function()
		spawnPlayer(p, 1, Config.Bandage.health, bodyAt(p) or at)
		safe[p] = os.clock() + 3
	end)
end

-- paid or free, straight back into the trailer. Whatever was on the truck runs from it
local function comeback(who: { Player })
	local slot = 0
	for p in party do
		slot += 1
		if table.find(who, p) and not alive(p) then
			p:SetAttribute("Wound", 0)
			safe[p] = os.clock() + Config.ReviveSafe + 2
			task.spawn(function()
				spawnPlayer(p, slot, Config.Player.health)
				safe[p] = os.clock() + Config.ReviveSafe
			end)
			fx("revived", p)
		end
	end
	Skin.scareOff()
	Swarm.blast()
end

local function addGun(p: Player, id: string)
	if table.find(string.split(p:GetAttribute("Guns") or "", ","), id) then return end
	p:SetAttribute("Guns", (p:GetAttribute("Guns") or "pistol") .. "," .. id)
	p:SetAttribute("Gun", id)
end
local PACKED: { [string]: (Player) -> () } = {
	flashlight = function(p) if p:GetAttribute("Light") == nil then p:SetAttribute("Light", true) end end,
	scrap = function() State.set("Scrap", State.num("Scrap") + 8) end,
	ammo = function() State.set("Ammo", State.num("Ammo") + 60) end,
	can = function() State.set("Cans", State.num("Cans") + 1) end,
	Boots = function(p) p:SetAttribute("Boots", true) end,
	Vest = function(p) p:SetAttribute("Vest", true) end,
	shotgun = function(p) addGun(p, "shotgun") end,
}
-- passes, packed supplies, bought scrap and paint, as soon as the save is here. Safe to call again
local function perks(p: Player)
	local function first(what: string): boolean
		local k = p.UserId .. what
		if given[k] then return false end
		given[k] = true
		return true
	end
	if Shop.has(p, "starter") then
		PACKED.flashlight(p)
		if first("starter") then State.set("Scrap", State.num("Scrap") + 6) end
	end
	if Shop.has(p, "second") and first("second") then p:SetAttribute("FreeRevive", true) end
	local doc = Save.wait(p, 20)
	if not doc or not running or not party[p] then return end
	if #doc.packed > 0 and first("packed") then
		local list = table.clone(doc.packed)
		if Save.apply(p, { id = Save.id(), unpack = list }) and running and party[p] then
			for _, id in list do if PACKED[id] then PACKED[id](p) end end
			tell(p, "note", "Your packed supplies are on board")
		else
			given[p.UserId .. "packed"] = nil
		end
	end
	Shop.deliver(p)
	if (State.get("Paint") or "red") == "red" then State.set("Paint", Shop.style(p, "Paint")) end
	p:SetAttribute("TorchOn", Shop.style(p, "Torch"))
end

local host = {
	prey = prey, party = count,
	hurt = function(p: Player, n: number, why: string)
		local _, h = parts(p)
		if h and os.clock() > (safe[p] or 0) then
			if why ~= "maul" then n *= (if p:GetAttribute("Vest") then 0.6 else 1) * (if turretUser == p and State.has("shield") then 0.5 else 1) end
			h.Health = if why == "maul" then math.max(8, h.Health - n) else h.Health - n
			tell(p, "hurt", n, why)
		end
	end,
	hold = function(p: Player)
		local _, h, r = parts(p)
		leaveTurret(p)
		if h then h.Sit = false end
		if r then r.Anchored = true end
		p:SetAttribute("Grabbed", true)
	end,
	free = function(p: Player)
		local c, _, r = parts(p)
		p:SetAttribute("Grabbed", nil)
		if r then r.Anchored = false end
		if c and r and Spec.aboard(r.Position, true) then c:PivotTo(CFrame.new(math.random(-15, 10) / 10, 7.6, 10)) end
	end,
	call = function(n: number) Mobs.call(n) end,
	kill = function(p: Player)
		local _, h = parts(p)
		if h then h.Health = 0 end
	end,
}

-- requests ---------------------------------------------------------------------
local function near(p: Player, at: Vector3, d: number): boolean
	local _, _, r = parts(p)
	return r ~= nil and (r.Position - at).Magnitude <= d
end
local function allowed(p: Player): Rec?
	local rec = party[p]
	if not running or not rec then return nil end
	local now = os.clock()
	rec.tokens = math.min(12, rec.tokens + (now - rec.tokenAt) * 10)
	rec.tokenAt = now
	if rec.tokens < 1 then return nil end
	rec.tokens -= 1
	return rec
end
local function owns(p: Player, gun: string): boolean
	if gun == "turret" then return turretUser == p end
	return table.find(string.split(p:GetAttribute("Guns") or "", ","), gun) ~= nil
end

local actions: { [string]: (Player, Rec, any, any) -> () } = {}
-- a carried can goes on the rack in the trailer, to be poured in later
local function stow(p: Player)
	if p:GetAttribute("Can") then
		p:SetAttribute("Can", nil)
		State.set("Cans", State.num("Cans") + 1)
		tell(p, "note", "Fuel can stowed. Pour it in at the tank on the right side of the cab.")
	end
end
function actions.stow(p) if near(p, Spec.stash, 12) then stow(p) end end
function actions.sit(p, _, which)
	local seat = if which == "drive" then driverSeat elseif which == "ride" then passengerSeat else nil
	local _, h = parts(p)
	if seat and h and not seat.Occupant and near(p, seat.Position, 13) then stow(p); seat:Sit(h) end
end
function actions.side()
	if World.pose.v < 1.5 then State.set("SideOpen", not State.get("SideOpen")); doors(); fx("door", "side") end
end
function actions.rear(p)
	if near(p, Spec.rearDoor.Position, 11) and State.num("Door") > 0 then State.set("RearOpen", not State.get("RearOpen")); doors(); fx("door", "rear") end
end
function actions.light(p, _, on) if p:GetAttribute("Light") ~= nil then p:SetAttribute("Light", on == true) end end
function actions.gun(p, _, id) if type(id) == "string" and owns(p, id) then p:SetAttribute("Gun", id) end end
function actions.horn(p) if driverSeat.Occupant and driverSeat.Occupant.Parent == p.Character then
		fx("horn")
		if State.has("airhorn") and os.clock() > hornAt then
			hornAt = os.clock() + 15
			local on = Skin.mode == "rear" or Skin.mode == "hood" or Skin.mode == "roof" or Skin.mode == "deck"
			if on and not Skin.boss then Skin.hit(nil, 30) end
			if Swarm.blast() or on then fx("blast") end
		end
	end end
function actions.high(p, _, on) if driverSeat.Occupant and driverSeat.Occupant.Parent == p.Character then State.set("High", on == true) end end
function actions.struggle(p) Skin.tryStruggle(p) end
function actions.turret(p, _, on)
	local _, h, r = parts(p)
	if on and State.has("turret") and not turretUser and h and r and near(p, Spec.turretStand.Position, 9) and alive(p) then
		turretUser = p
		stow(p)
		h.Sit = false
		r.Anchored = true
		r.CFrame = Spec.turretStand
		p:SetAttribute("Turret", true)
	elseif not on then leaveTurret(p) end
end
function actions.loot(p, _, stopId, index)
	if type(stopId) ~= "number" or type(index) ~= "number" then return end
	local st = World.stops[stopId]
	local item = st and st.loot[index]
	local key = stopId .. ":" .. index
	if not item or looted[key] or not alive(p) then return end
	local at = (Geo.houses :: any)[st.kind].loot[item.at]
	if not near(p, World.stopCF(st) * Vector3.new(at[1], at[2] + 1, at[3]), 13) then return end
	if item.item == "fuel" then
		if p:GetAttribute("Can") then return tell(p, "note", "You can only carry one fuel can") end
		p:SetAttribute("Can", true)
	elseif item.item == "scrap" then State.set("Scrap", State.num("Scrap") + item.n + (if Shop.has(p, "scavenger") then 1 else 0))
	elseif item.item == "ammo" then State.set("Ammo", State.num("Ammo") + item.n)
	elseif item.item == "bandage" then State.set("Bandages", State.num("Bandages") + item.n)
	elseif item.item == "key" then State.set("Key" .. (st.town or 0), true)
	elseif item.item == "medkit" then
		local _, h = parts(p)
		if h then h.Health = math.min(h.MaxHealth, h.Health + 60) end
	end
	looted[key] = true
	fx("loot", stopId, index, p, item.item, item.n + (if item.item == "scrap" and Shop.has(p, "scavenger") then 1 else 0))
end
-- the locked room in a hotel
function actions.unlock(p, _, stopId)
	local st = type(stopId) == "number" and World.stops[stopId]
	if not st or not st.people or looted["lock" .. st.id] or not alive(p) then return end
	local at = (Geo.houses :: any)[st.kind].lock
	if not near(p, World.stopCF(st) * Vector3.new(at[1], at[2], at[3]), 13) then return end
	if not State.get("Key" .. (st.town or 0)) then return tell(p, "note", "Locked. The key must be in one of the houses here") end
	looted["lock" .. st.id] = true
	Friends.free(st.id, st.people)
	fx("freed", st.id, p)
end
function actions.bandage(p, _, userId)
	local q = type(userId) == "number" and Players:GetPlayerByUserId(userId)
	if not q or not party[q] or q == p or not alive(p) then return end
	local at = bodyAt(q)
	if not at or not near(p, at, 12) then return end
	if State.num("Bandages") < 1 then return tell(p, "note", "No bandages left. Make one at the workbench") end
	patch(q, p)
end
-- a secret chest: once per run, and everyone riding in this truck gets the coins
function actions.chest(p, _, stopId)
	local st = type(stopId) == "number" and World.stops[stopId]
	local c = st and st.chest
	if not st or not c or looted["chest" .. st.id] or not alive(p) or not near(p, World.stopCF(st) * c.cf.Position, 13) then return end
	looted["chest" .. st.id] = true
	fx("chest", st.id, p, c.coins)
	for q in party do
		task.spawn(function()
			if not Save.apply(q, { id = Save.id(), add = { Coins = c.coins * (if Shop.has(q, "double") then 2 else 1) } }) then tell(q, "note", "Your coins could not be saved") end
		end)
	end
end
function actions.drop(p) if p:GetAttribute("Can") then p:SetAttribute("Can", nil) end end
function actions.pour(p)
	if not near(p, Spec.fuelPoint, 12) then return end
	if p:GetAttribute("Can") or State.num("Cans") > 0 then
		if p:GetAttribute("Can") then p:SetAttribute("Can", nil) else State.set("Cans", State.num("Cans") - 1) end
		State.set("Fuel", math.min(State.num("Tank"), State.num("Fuel") + T.canFuel))
		fx("fuel", p)
	end
end
function actions.pump(p, _, stopId)
	local st = type(stopId) == "number" and World.stops[stopId]
	if not st or st.kind ~= "station" or looted["pump" .. st.id] then return end
	if math.abs(st.s - World.pose.s) > 75 or World.pose.v > 1 then return tell(p, "note", "Park the truck beside the pumps first") end
	for _, at in (Geo.houses :: any).station.pumps do
		if near(p, World.stopCF(st) * Vector3.new(at[1], at[2], at[3]), 13) then
			looted["pump" .. st.id] = true
			State.set("Fuel", State.num("Tank"))
			fx("fuel", p)
			return
		end
	end
end
function actions.craft(p, _, id)
	local r = type(id) == "string" and Config.RecipeById[id]
	if not r or not alive(p) or not near(p, Spec.benchPoint, 14) then return end
	local scrap = State.num("Scrap")
	if scrap < r.cost then return tell(p, "note", "Not enough scrap") end
	if r.once and State.has(id) then return end
	if r.needs and not State.has(r.needs) then return tell(p, "note", "You need the " .. string.lower(Config.RecipeById[r.needs].name) .. " first") end
	local _, h = parts(p)
	if r.gun then
		if owns(p, id) then return end
		addGun(p, id)
	elseif id == "flashlight" then
		if p:GetAttribute("Light") ~= nil then return end
		p:SetAttribute("Light", true)
	elseif r.personal then
		if p:GetAttribute(id) then return end
		if id == "Beam" and p:GetAttribute("Light") == nil then return tell(p, "note", "You need a flashlight first") end
		p:SetAttribute(id, true)
	elseif id == "ammo" then State.set("Ammo", State.num("Ammo") + 30)
	elseif id == "ammocase" then State.set("Ammo", State.num("Ammo") + 100)
	elseif id == "distill" then
		if State.num("Fuel") >= State.num("Tank") - 1 then return tell(p, "note", "The tank is full") end
		State.set("Fuel", math.min(State.num("Tank"), State.num("Fuel") + 25))
	elseif id == "medkit" then
		if h then h.Health = h.MaxHealth end
		p:SetAttribute("Wound", 0)
	elseif id == "door" then
		if State.num("Door") >= T.door then return tell(p, "note", "The door is fine") end
		State.set("Door", T.door)
		State.set("RearOpen", false)
	elseif id == "glass" then
		if State.num("Glass") >= T.glass then return tell(p, "note", "The windshield is fine") end
		State.set("Glass", T.glass)
	elseif id == "bandage" then
		State.set("Bandages", State.num("Bandages") + 1)
	elseif r.once then
		if id == "trailer" and World.pose.v > 1 then return tell(p, "note", "Stop the truck to hook up the trailer") end
		State.set("Up_" .. id, true)
		if id == "trailer" then buildDeck() end
		if id == "bigtank" then State.set("Tank", T.tank + T.bigTank) end
	end
	State.set("Scrap", scrap - r.cost)
	bought = math.min(bought, scrap - r.cost) -- found scrap is spent first
	doors()
	fx("craft", p, id)
end
function actions.reload(p, rec, gun)
	if type(gun) ~= "string" or not owns(p, gun) or rec.last.reload and os.clock() < rec.last.reload then return end
	local g = Config.Guns[gun]
	local have = p:GetAttribute("Mag_" .. gun) or 0
	local size = Config.magOf(gun, State.has("belt"))
	if have >= size or (g.ammo > 0 and State.num("Ammo") < g.ammo) then return end
	rec.last.reload = os.clock() + g.reload
	fx("reload", p, gun)
	task.delay(g.reload, function()
		if not party[p] or not alive(p) then return end
		local want = size - (p:GetAttribute("Mag_" .. gun) or 0)
		if g.ammo > 0 then
			want = math.min(want, math.floor(State.num("Ammo") / g.ammo))
			State.set("Ammo", math.max(0, math.floor(State.num("Ammo") - want * g.ammo)))
		end
		p:SetAttribute("Mag_" .. gun, (p:GetAttribute("Mag_" .. gun) or 0) + want)
	end)
end

-- a hit on anything: 0 the Skinwalker, up to 99 the monsters of a house, from 100 the pack behind the truck
local function strike(id: number, dmg: number, by: Player?): boolean
	if id == 0 then return Skin.hit(by, dmg) end
	local m: any, dead
	if id >= 100 then m, dead = Swarm.hit(id, dmg) else m, dead = Mobs.hit(id, dmg) end
	if m and dead then -- eyeballs are full of scrap they swallowed
		local got = if id >= 100 then Swarm.drop(m.kind) elseif m.kind < 4 then 2 else 0
		State.set("Scrap", State.num("Scrap") + got)
		fx("mobdead", id, m.kind, got)
	end
	return m ~= nil
end
-- what the rescued aim at: the pack first, then crawlers, then the big one
local function pick(from: Vector3, range: number): (number?, Vector3?)
	local id, at, bd = nil, nil, range
	for _, e in Swarm.list do
		local d = (e.p - from).Magnitude
		if d < bd then id, at, bd = e.id, e.p, d end
	end
	if id then return id, at end
	id, at = Mobs.nearest(from, 90)
	if id then return id, at end
	local m = Skin.mode
	if Skin.active() and m ~= "rise" and m ~= "scream" and m ~= "flee" and m ~= "eat" and m ~= "grab" then
		local q = Skin.position()
		if (q - from).Magnitude < range then return 0, q end
	end
	return nil, nil
end

local function onShoot(p: Player, gun: any, dir: any, hits: any)
	local rec = party[p]
	if not running or not rec or not alive(p) or type(gun) ~= "string" or typeof(dir) ~= "Vector3" or type(hits) ~= "table" then return end
	local g = Config.Guns[gun]
	if not g or not owns(p, gun) or (p:GetAttribute("Grabbed") and #prey() > 1) or dir.Magnitude < 0.5 or dir ~= dir then return end
	local now = os.clock()
	local mag = p:GetAttribute("Mag_" .. gun) or 0
	-- the allowance is a running budget, so network bunching never eats an honest shot
	local nextAt = math.max(rec.last[gun] or 0, now - g.rate * 1.5)
	if mag < 1 or nextAt > now + 0.02 or (rec.last.reload and now < rec.last.reload - 0.15) then return end
	rec.last[gun] = nextAt + g.rate * 0.95
	p:SetAttribute("Mag_" .. gun, mag - 1)
	dir = dir.Unit
	for q in party do if q ~= p then tell(q, "shot", p, gun, dir) end end
	local _, _, root = parts(p)
	if not root then return end
	local from = root.Position + Vector3.new(0, 1.5, 0)
	local left = g.pellets
	for i = 1, math.min(#hits, 4) do
		local h = hits[i]
		if type(h) ~= "table" or type(h[1]) ~= "number" or type(h[2]) ~= "number" or h[2] ~= h[2] then continue end
		local n = math.clamp(math.floor(h[2]), 0, left)
		if n < 1 then continue end
		local at = if h[1] == 0 then Skin.position() elseif h[1] >= 100 then Swarm.position(h[1]) else Mobs.position(h[1])
		if not at then continue end
		local to = at - from
		local slack = math.atan((if h[1] == 0 then 13 else 6) / math.max(to.Magnitude, 1)) + 0.12
		if to.Magnitude > g.range + 25 or (to.Magnitude > 14 and math.acos(math.clamp(to.Unit:Dot(dir), -1, 1)) > slack) then continue end
		left -= n
		local crit = if h[3] == true then 1.6 else 1
		local dmg = n * g.damage * crit * (if gun == "turret" and State.has("rounds") then 1.5 else 1)
		if h[1] == 0 then
			if gun == "flaregun" then dmg *= Config.FlareFear end
		end
		if strike(h[1], dmg, p) then tell(p, "hit", h[1]) end
	end
end

-- driving ----------------------------------------------------------------------
local function driver(): Player?
	local h = driverSeat.Occupant
	return if h then Players:GetPlayerFromCharacter(h.Parent :: Model) else nil
end
local function limits(): (number, number) return Road.range(State.get("Sealed") == true, State.get("Gate") == true) end

local function onPose(p: Player, s: any, lat: any, h: any, v: any, steer: any)
	if not running or driver() ~= p then return end
	for _, n in { s, lat, h, v, steer } do if type(n) ~= "number" or n ~= n then return end end
	local pose = World.pose
	local now = os.clock()
	local dt = math.clamp(now - poseAt, 0.005, 1)
	poseAt = now
	local top = T.maxSpeed * (if State.has("engine") then Config.TunedSpeed else 1)
	v = math.clamp(v, T.reverse - 2, top + 3)
	if State.num("Fuel") <= 0 then v = math.min(v, math.max(T.fumes + 1, pose.v)) end
	local room = (top + 10) * dt * 1.4 + 3
	local ds = math.clamp(s - pose.s, -room, room)
	local back, front = limits()
	pose.s = math.clamp(pose.s + ds, back, front)
	local lo, hi = Road.walls(pose.s)
	pose.lat = math.clamp(lat, lo, hi)
	pose.h, pose.v, pose.steer = math.clamp(h, -0.9, 0.9), v, math.clamp(steer, -1, 1)
	State.set("Fuel", math.max(0, State.num("Fuel") - math.abs(ds) * T.burnPerStud))
end

local function onDrive(p: Player, what: any, id: any)
	if not running or driver() ~= p then return end
	if what == "wreck" and type(id) == "number" and not World.gone[id] then
		local w = World.wrecks[id]
		if w and math.abs(w.s - World.pose.s) < 130 then
			World.gone[id] = true
			fx("wreck", id, State.has("plow"))
			if State.has("plow") then State.set("Scrap", State.num("Scrap") + 1)
			else State.set("Glass", math.max(0, State.num("Glass") - (if State.has("cage") then 4 else 10))) end
		end
	end
end

-- flow -------------------------------------------------------------------------
local function checkpoint(): number
	if Skin.bossDead then return Config.ROUTE + Config.Cave.farthest - 60 end
	if World.pose.s > Config.ROUTE - 1500 then return Config.ROUTE - 700 end -- the last bend before the mountain
	return math.max(40, math.floor(World.pose.s / Config.CHECKPOINT) * Config.CHECKPOINT)
end

local function restart()
	local s = checkpoint()
	World.pose = { s = s, lat = T.lane, h = 0, v = 0, steer = 0 }
	World.refresh()
	Mobs.stop, Mobs.list = nil, {}
	Swarm.clear()
	Skin.start(host, true)
	State.set("Phase", if Skin.bossDead then "dawn" else "drive")
	State.set("Sealed", false)
	State.set("Door", T.door)
	State.set("Glass", T.glass)
	State.set("RearOpen", false)
	State.set("SideOpen", false)
	State.set("Fuel", math.max(State.num("Fuel"), 55))
	State.set("Scrap", bought + math.floor((State.num("Scrap") - bought) / 2))
	doors()
	fx("restart", s)
	reviveAll(Config.Player.health)
end

local acc, relay = 0, 0
local function step(dt: number)
	if not running then return end
	local pose = World.pose
	local d = driver()
	local back, front = limits()
	if not d then
		-- nobody at the wheel: it rolls to a stop along the road
		if pose.v ~= 0 then
			Road.drive(pose, 0, 0, dt, false, true, front, nil, nil, back)
			pose.h *= 1 - math.min(1, dt * 2)
		end
		poseAt = os.clock()
	elseif os.clock() - poseAt > 0.6 and pose.v ~= 0 then
		Road.drive(pose, 0, 0, dt, false, true, front, nil, nil, back) -- driver's connection stalled
	end
	World.refresh()
	if pose.v > 3 and State.get("SideOpen") then State.set("SideOpen", false); doors() end
	relay += dt
	if relay >= 1 / 20 then
		relay = 0
		Net.Pose:FireAllClients(pose.s, pose.lat, pose.h, pose.v, pose.steer, workspace:GetServerTimeNow())
	end
	acc += dt
	if acc < 1 / 15 then return end
	local tick = acc
	acc = 0
	local wasDoor = State.num("Door")
	Skin.update(tick, Day.now().night)
	if (wasDoor > 0) ~= (State.num("Door") > 0) then doors() end
	local list = prey()
	if Skin.boss and not Skin.bossDead and not State.get("Sealed") then -- the way in comes down behind the truck
		State.set("Sealed", true)
		for i, q in list do
			local s = World.toRoad(q.pos)
			if not q.aboard and s < Config.ROUTE + Config.Cave.seal + 14 then (q.player.Character :: Model):PivotTo(Spec.spawns[(i - 1) % #Spec.spawns + 1]) end
		end
	end
	Friends.update(tick, pick, function(id, dmg) strike(id, if id == 0 and Skin.boss then Config.Friend.boss else dmg, nil) end, fx)
	-- slow comforts: the stove, a medic, somebody handy with a hammer
	local warm = (if State.has("stove") then Config.Stove else 0) + (if Friends.heals() then Config.Friend.heal else 0)
	if warm > 0 then for _, q in list do if q.aboard and q.hum.Health < q.hum.MaxHealth then q.hum.Health = math.min(q.hum.MaxHealth, q.hum.Health + warm * tick) end end end
	if Friends.mends() and Skin.mode ~= "rear" and not Swarm.active() and State.num("Door") > 0 and State.num("Door") < T.door then State.set("Door", math.min(T.door, State.num("Door") + Config.Friend.mend * tick)) end
	Mobs.update(tick, list, host.hurt)
	Swarm.update(tick, list, count(), Skin.active() and not Skin.boss, Skin.boss, host.hurt, fx)
	Skin.hold = Swarm.active()
	if (wasDoor > 0) ~= (State.num("Door") > 0) then doors() end
	local wire = Mobs.wire(#Swarm.list)
	Swarm.write(wire, buffer.len(wire) - #Swarm.list * 11)
	Net.Ents:FireAllClients(wire, Skin.wire())
	for _, p in list do
		if not p.aboard and (p.pos.Z > 620 or p.pos.Z < -620 or math.abs(p.pos.X) > 420) and not p.player:GetAttribute("Grabbed") then
			fx("taken", p.player)
			p.hum.Health = 0
		end
	end
	-- the dead come back at every milestone
	-- the truck drove off without somebody: the others find them on the trailer floor
	for p, b in bodies do
		if not b.aboard and math.abs(pose.s - b.s) > Config.Bandage.leash then
			bodies[p] = { aboard = true, p = Vector3.new(-1.5, 4.5, 14), s = 0, lat = 0, y = 0 }
			p:SetAttribute("Body", "t,-1.50,4.50,14.00")
			fx("carried", p)
		end
	end
	local m = math.floor(pose.s / (Config.ROUTE / Config.MILESTONES))
	if m > milestone then
		milestone = m
		fx("milestone", m, reviveAll(70))
	end
	if State.get("Phase") == "won" then return end
	if Skin.bossDead and not State.get("Gate") then
		State.set("Gate", true)
		State.set("BossHP", nil)
		State.set("Phase", "dawn")
		Day.morning() -- and outside the sun is up
	end
	if pose.s > Config.ROUTE + Config.Cave.win then
		State.set("Phase", "won")
		fx("won")
		task.delay(30, function() if running and onFinish then onFinish(true) end end)
		return
	end
	local lost = next(party) ~= nil and #list == 0
	for p, rec in party do if rec.loading or p:GetAttribute("Alive") ~= false then lost = false end end
	-- alone with a bandage on board you can still save yourself
	if lost and count() == 1 and State.num("Bandages") > 0 then
		if soloAt == 0 then soloAt = os.clock() end
		if os.clock() - soloAt < Config.Bandage.solo then return end
		soloAt = 0
		for p in party do
			bodies[p] = { aboard = true, p = Vector3.new(-1.5, 4.5, 12), s = 0, lat = 0, y = 0 }
			patch(p, p)
		end
		Skin.scareOff()
		Swarm.blast()
		return
	end
	soloAt = 0
	if lost then
		if wipeAt == 0 then wipeAt = os.clock(); fx("wiped") end
		local gone = os.clock() - wipeAt
		if gone > 10 and (gone > 45 or not Shop.holding()) then wipeAt = 0; restart() end
	else
		if wipeAt ~= 0 then fx("back") end
		wipeAt = 0
	end
end

function Match.begin(members: { Player }, finish: (boolean) -> ())
	Match.stop()
	onFinish = finish
	milestone, wipeAt, bought, soloAt = 0, 0, 0, 0
	table.clear(bodies)
	table.clear(looted)
	table.clear(given)
	table.clear(safe)
	World.pose = { s = 40, lat = T.lane, h = 0, v = 0, steer = 0 }
	World.generate(math.random(1, 1_000_000), #members)
	World.refresh()
	Mobs.reset()
	Swarm.reset()
	Friends.reset()
	Day.start()
	for n in Config.Towns do State.set("Key" .. n, nil) end
	for _, r in Config.Recipes do if r.once then State.set("Up_" .. r.id, nil) end end
	for k, v in { Seed = World.seed, Party = #members, Scrap = Config.StartScrapPerPlayer * #members, Ammo = 40, Cans = 0, Fuel = T.startFuel, Tank = T.tank, Door = T.door, Glass = T.glass, RearOpen = false, SideOpen = false, High = false, Gate = false, Sealed = false, Bandages = Config.Bandage.start, Paint = "red" } do State.set(k, v) end
	Match.buildTruck()
	doors()
	for _, p in members do setup(p) end
	Skin.start(host)
	State.set("BossHP", nil)
	State.set("Phase", "drive")
	running = true
	poseAt = os.clock()
	Shop.run = {
		member = function(p) return running and party[p] ~= nil and State.get("Phase") ~= "won" end,
		down = function(p) return p:GetAttribute("Alive") == false and not party[p].loading end,
		anyDown = function() for p in party do if p:GetAttribute("Alive") == false then return true end end; return false end,
		revive = function(p) comeback({ p }) end,
		rescue = function() local all = {}; for p in party do table.insert(all, p) end; comeback(all) end,
		scrap = function(p, n)
			State.set("Scrap", State.num("Scrap") + n)
			bought += n
			fx("gift", p, n)
		end,
		perks = perks,
	}
	for _, p in members do task.spawn(perks, p) end
	for i, p in members do task.spawn(spawnPlayer, p, i, Config.Player.health) end
	table.insert(conns, RunService.Heartbeat:Connect(step))
	table.insert(conns, Net.Pose.OnServerEvent:Connect(onPose))
	table.insert(conns, Net.Drive.OnServerEvent:Connect(onDrive))
	table.insert(conns, Net.Shoot.OnServerEvent:Connect(onShoot))
	table.insert(conns, Net.Look.OnServerEvent:Connect(function(p, pitch)
		if party[p] and type(pitch) == "number" and pitch == pitch then Net.Look:FireAllClients(p, math.clamp(pitch, -1.5, 1.5)) end
	end))
	table.insert(conns, Net.Action.OnServerEvent:Connect(function(p, what, a, b)
		local rec = allowed(p)
		local f = rec and type(what) == "string" and actions[what]
		if not f then return end
		if p:GetAttribute("Grabbed") and what ~= "struggle" then return end
		f(p, rec :: Rec, a, b)
	end))
	table.insert(conns, Players.PlayerRemoving:Connect(function(p)
		leaveTurret(p)
		party[p], safe[p], bodies[p] = nil, nil, nil
		if not next(party) then Match.stop() end
	end))
	fx("begin")
end

-- a friend whose teleport arrived late
function Match.join(p: Player)
	if not running or party[p] or count() >= Config.MAX_PARTY and next(party) then return end
	setup(p)
	task.spawn(perks, p)
	task.spawn(spawnPlayer, p, count(), Config.Player.health)
	local got = {}
	for k in looted do table.insert(got, k) end
	local gone = {}
	for id in World.gone do table.insert(gone, id) end
	tell(p, "sync", got, gone)
	tell(p, "begin")
end
function Match.active(): boolean return running end

function Match.stop()
	running = false
	Shop.run = nil
	for _, c in conns do c:Disconnect() end
	table.clear(conns)
	table.clear(party)
	turretUser = nil
end

return Match
