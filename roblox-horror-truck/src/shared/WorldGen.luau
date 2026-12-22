--!strict
-- Deterministic world: the same seed gives the server and every client the same houses, trees and wrecks.
local Config = require(script.Parent.Config)
local Geo = require(script.Parent.Geo)
local WorldGen = {}
local SEG = Config.SEG

export type Stop = { id: number, s: number, seg: number, side: number, kind: string, cf: CFrame, eyes: number, crawlers: number, loot: { { at: number, item: string, n: number } }, chest: { cf: CFrame, gold: boolean, coins: number }?, town: number?, people: { string }?, annex: boolean? } -- annex: a town house. Its monsters belong to the hotel
export type Prop = { mesh: string, cf: CFrame, solid: boolean? }

local LAT = { hotel = 84, station = 92, barn = 84, house_a = 80, house_b = 80 } -- from the middle of the highway
WorldGen.HALF = { hotel = Vector3.new(27, 0, 13), cave = Vector3.zero, house_a = Vector3.new(14, 0, 9.5), house_b = Vector3.new(11.5, 0, 11), barn = Vector3.new(11, 0, 14), station = Vector3.new(13, 0, 8) } -- footprints

-- where a secret chest can hide, in house space: behind the furniture, under the stairs, out back in the snow
local HIDING = {
	house_a = { CFrame.new(-12.2, 0.7, 8.4) * CFrame.Angles(0, math.pi, 0), CFrame.new(11.6, 0.7, -8.5), CFrame.new(-9, -0.15, -11.7) * CFrame.Angles(0, math.pi, 0) },
	house_b = { CFrame.new(-9.2, 0.7, -9.6), CFrame.new(8.8, 9.8, 10.08) * CFrame.Angles(0, math.pi, 0), CFrame.new(-7, -0.15, -13.2) * CFrame.Angles(0, math.pi, 0) },
	barn = { CFrame.new(-9.3, 0.35, -12.8), CFrame.new(8.8, 0.35, 12.8) * CFrame.Angles(0, math.pi, 0), CFrame.new(7, -0.15, -16) * CFrame.Angles(0, math.pi, 0) },
} :: { [string]: { CFrame } }
WorldGen.HIDING = HIDING

local function hideChests(seed: number, stops: { Stop })
	local r = Random.new(seed + 501) -- its own dice, so chests never change the rest of the world
	local wait = r:NextInteger(Config.Chest.every[1], Config.Chest.every[2])
	for _, st in stops do
		local at = HIDING[st.kind]
		if not at or st.town then continue end -- stations and towns have none
		wait -= 1
		if wait > 0 then continue end
		wait = r:NextInteger(Config.Chest.every[1], Config.Chest.every[2])
		local gold = r:NextNumber() < Config.Chest.goldOdds
		st.chest = { cf = at[r:NextInteger(1, #at)], gold = gold, coins = if gold then Config.Chest.gold else Config.Chest.coins }
	end
end

function WorldGen.stops(seed: number, party: number): { Stop }
	local r = Random.new(seed)
	local out: { Stop } = {}
	local s, i = Config.FIRST_STOP, 0
	local bossStart = Config.ROUTE - 3000 -- the road is empty from there to the cave
	local towns = 0
	local function put_(kind: string, seg: number, side: number, eyes: number, crawlers: number, loot: any): Stop
		local st: Stop = {
			id = #out + 1, s = (seg + 0.5) * SEG, seg = seg, side = side, kind = kind, eyes = eyes, crawlers = crawlers, loot = loot,
			cf = CFrame.new(side * ((LAT :: any)[kind] or 0), if side == 0 then 0 else -0.1, 0) * CFrame.Angles(0, -side * math.pi / 2, 0),
		}
		table.insert(out, st)
		return st
	end
	local function fill(kind: string, items: { { any } }): any -- each item on its own spot
		local loot, slots = {}, {}
		for k, at in (Geo.houses :: any)[kind].loot do
			-- nothing useful behind the locked door of a hotel
			if not (kind == "hotel" and at[1] > -17.5 and at[1] < -8 and at[3] < -2.6) then table.insert(slots, k) end
		end
		r:Shuffle(slots)
		for _, it in items do
			local at = table.remove(slots)
			if at then table.insert(loot, { at = at, item = it[1], n = it[2] }) end
		end
		return loot
	end
	-- an abandoned town: a hotel with somebody locked in, three houses, and the key in one of them
	local function town(n: number, seg: number)
		local spec = Config.Towns[n]
		local keyIn = r:NextInteger(1, 3)
		local function rest(k: number, more: { any }): { { any } }
			local l = { { "scrap", r:NextInteger(1, 3) }, { "scrap", r:NextInteger(1, 3) }, more }
			if k == keyIn then table.insert(l, { "key", 1 }) end
			return l
		end
		local function house(kind: string, at: number, side: number, k: number, more: { any })
			local st = put_(kind, at, side, 0, 0, fill(kind, rest(k, more)))
			st.town, st.annex = n, true
		end
		house("house_a", seg - 1, 1, 1, { "fuel", 1 })
		local h = put_("hotel", seg, 1, 3, math.min(3 + party + n, 9), fill("hotel", { { "fuel", 1 }, { "scrap", 3 }, { "scrap", 2 }, { "scrap", 3 }, { "ammo", 30 }, { "medkit", 1 }, { "bandage", 1 } }))
		h.town, h.people = n, spec.people
		house("house_b", seg + 1, 1, 2, { "ammo", 15 })
		house("house_a", seg, -1, 3, { "bandage", 1 })
	end
	while s < bossStart - 1500 do
		i += 1
		local nextTown = Config.Towns[towns + 1]
		if nextTown and s >= nextTown.at * bossStart then
			towns += 1
			town(towns, math.floor(s / SEG) + 1)
			s += Config.STOP_SPACING * r:NextNumber(0.9, 1.2)
		end
		local kind = if i % Config.STATION_EVERY == 0 then "station" else ({ "house_a", "house_b", "house_a", "barn" })[r:NextInteger(1, 4)]
		if i == 1 then kind = "house_a" end
		if s + Config.STOP_SPACING * 1.2 >= bossStart - 1500 then kind = "station" end -- always fuel up before the last stretch
		local side = if i == 1 or r:NextNumber() < 0.75 then 1 else -1
		local seg = math.floor(s / SEG)
		local house = (Geo.houses :: any)[kind]
		local progress = s / bossStart
		-- three eyeballs wait in some of the houses, never in the first one
		local eyes = if i > 1 and kind ~= "station" and (i == 3 or r:NextNumber() < 0.5) then 3 else 0
		local crawlers = if i == 1 then 1 else math.min(party + 2, 6, r:NextInteger(1, 2) + math.floor(progress * 3) + math.floor(party / 3))
		local loot, slots = {}, {}
		for k = 1, #house.loot do slots[k] = k end
		r:Shuffle(slots)
		local function put(item: string, n: number)
			local at = table.remove(slots)
			if at then table.insert(loot, { at = at, item = item, n = n }) end
		end
		for _ = 1, (if r:NextNumber() < 0.75 then 2 else 1) do put("fuel", 1) end
		for _ = 1, 3 + (if eyes > 0 then 1 else 0) do put("scrap", r:NextInteger(1, 3) + (if party == 1 then 1 else 0)) end
		if r:NextNumber() < 0.55 then put("ammo", 15) end
		if r:NextNumber() < 0.3 then put("medkit", 1) end
		if r:NextNumber() < 0.3 then put("bandage", 1) end
		put_(kind, seg, side, eyes, crawlers, loot)
		s += Config.STOP_SPACING * r:NextNumber(0.8, 1.2)
	end
	-- the hall under the mountain is the last stop of all
	local C = Config.Cave
	put_("cave", math.floor((Config.ROUTE + C.tunnel + C.hall / 2) / SEG), 0, 0, 0, fill("cave", { { "ammo", 45 }, { "ammo", 45 }, { "ammo", 30 }, { "medkit", 1 }, { "medkit", 1 }, { "bandage", 1 }, { "bandage", 1 }, { "scrap", 5 }, { "scrap", 5 } }))
	hideChests(seed, out)
	return out
end
-- is this road tile inside the mountain?
function WorldGen.cave(i: number): boolean return i * SEG >= Config.ROUTE and i * SEG < Config.ROUTE + Config.Cave.exit end

export type Hazard = { id: number, s: number, lat: number, yaw: number, mesh: string }
function WorldGen.wrecks(seed: number, stops: { Stop }): { Hazard }
	local r = Random.new(seed + 77)
	local out, s, id = {}, 5200, 0
	while s < Config.ROUTE - 3000 do
		local clear = true
		for _, st in stops do if math.abs(st.s - s) < 420 then clear = false end end
		if clear then
			local lanes = Config.LANES
			local function leave(at: number, lane: number, side: number)
				id += 1
				table.insert(out, { id = id, s = at, lat = side * (lanes[lane] + r:NextNumber(-0.8, 0.8)), yaw = r:NextNumber(-0.4, 0.4) + (if side < 0 then math.pi else 0), mesh = ({ "wreck", "wreck", "wreck_b", "wreck_b", "wreck_van" })[r:NextInteger(1, 5)] })
			end
			if r:NextNumber() < 0.3 and s < Config.ROUTE - 4000 then -- a jam nobody drove out of. One lane is always open, and it stays the same lane
				local open = r:NextInteger(1, 3)
				for k = 0, r:NextInteger(3, 6) do
					local lane = open % 3 + 1
					if k % 2 == 1 then lane = lane % 3 + 1 end
					leave(s + k * 24 + r:NextNumber(-3, 3), lane, 1)
					if r:NextNumber() < 0.6 then leave(s + k * 24, r:NextInteger(1, 3), -1) end
				end
				s += 160
			else
				leave(s, r:NextInteger(1, 3), if r:NextNumber() < 0.6 then 1 else -1)
			end
		end
		s += r:NextNumber(900, 3400)
	end
	return out
end

-- a road crosses over this segment
function WorldGen.bridge(i: number, stops: { Stop }): boolean
	if i % 150 ~= 70 or i < 20 or i * SEG > Config.ROUTE - 2000 then return false end
	for _, st in stops do if math.abs(st.seg - i) <= 3 then return false end end
	return true
end

-- scenery for one segment, relative to the tile centre (-Z is down the road)
function WorldGen.scenery(seed: number, i: number, stops: { Stop }): { Prop }
	local r = Random.new(seed * 31 + i * 7919 + 13)
	local out: { Prop } = {}
	if WorldGen.cave(i) then return out end
	local near: { Stop } = {}
	for _, st in stops do if math.abs(st.seg - i) <= 1 then table.insert(near, st) end end
	local s = i * SEG
	local gate = Config.ROUTE
	local bridge = WorldGen.bridge(i, stops)
	local function blocked(x: number, z: number): boolean
		for _, st in near do if math.sign(x) == st.side and math.abs((st.seg - i) * -SEG - z) < 34 and math.abs(x) < 122 then return true end end
		return s - z > gate - 75 and s - z < gate + Config.Cave.exit + 75 or bridge and math.abs(z) < 16 and math.abs(x) < 100
	end
	local dense = 0.75 + 0.5 * math.noise(i * 0.09, seed % 97 + 0.5)
	for side = -1, 1, 2 do
		for _ = 1, math.floor(9 * dense) do
			local x = side * (52 + r:NextNumber() ^ 1.7 * 92)
			local z = r:NextNumber(-32, 32)
			local m = if r:NextNumber() < 0.14 then "dead_" .. r:NextInteger(0, 1) else "pine_" .. r:NextInteger(0, 2)
			local spin, lean = r:NextNumber(0, 6.28), r:NextNumber(-0.05, 0.05)
			if not blocked(x, z) then table.insert(out, { mesh = m, cf = CFrame.new(x, -0.4, z) * CFrame.Angles(lean, spin, lean) }) end
		end
		for _ = 1, 7 do
			local x = side * (46 + r:NextNumber() ^ 1.4 * 28)
			local z = r:NextNumber(-32, 32)
			local m = ({ "grass", "grass", "grass", "bush", "rock_0", "rock_1", "rock_2" })[r:NextInteger(1, 7)]
			local spin = r:NextNumber(0, 6.28)
			if not blocked(x, z) or m == "grass" then table.insert(out, { mesh = m, cf = CFrame.new(x, -0.3, z) * CFrame.Angles(0, spin, 0) }) end
		end
	end
	if i % 2 == 0 then table.insert(out, { mesh = "pole", cf = CFrame.new(50, 0, 20) * CFrame.Angles(0, r:NextNumber(-0.05, 0.05), r:NextNumber(-0.04, 0.02)) }) end
	if s < gate - 700 or s > gate + Config.Cave.exit + 200 then
		if i % 3 == 0 and not bridge then table.insert(out, { mesh = "streetlamp", cf = CFrame.new(0, 0.2, 0) * CFrame.Angles(0, (if i % 2 == 0 then 1 else -1) * math.pi / 2, 0) }) end -- dead for years
		for side = -1, 1, 2 do table.insert(out, { mesh = "marker", cf = CFrame.new(side * 40.6, 0.4, 0) * CFrame.Angles(0, 0, r:NextNumber(-0.12, 0.12)) }) end
	end
	if bridge then table.insert(out, { mesh = "overpass", cf = CFrame.identity }) end
	if #near == 0 and not bridge then
		local roll = r:NextNumber()
		if i % 40 > 30 then
			for k = 0, 3 do table.insert(out, { mesh = "rail", cf = CFrame.new(-45.4, 0.2, -24 + k * 16) * CFrame.Angles(0, math.pi, 0) }) end
		elseif roll < 0.1 then
			for k = 0, 3 do table.insert(out, { mesh = "fence", cf = CFrame.new(49, 0, -24 + k * 13) }) end
		elseif roll < 0.13 then
			table.insert(out, { mesh = "sign_warn", cf = CFrame.new(43, 0.6, 0) * CFrame.Angles(0, math.pi, 0) })
		end
	end
	return out
end

return WorldGen
