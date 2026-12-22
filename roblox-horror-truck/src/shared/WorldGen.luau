--!strict
-- Deterministic world: the same seed gives the server and every client the same houses, trees and wrecks.
local Config = require(script.Parent.Config)
local Geo = require(script.Parent.Geo)
local WorldGen = {}
local SEG = Config.SEG

export type Stop = { id: number, s: number, seg: number, side: number, kind: string, cf: CFrame, eyes: number, crawlers: number, loot: { { at: number, item: string, n: number } }, chest: { cf: CFrame, gold: boolean, coins: number }? }
export type Prop = { mesh: string, cf: CFrame, solid: boolean? }

local LAT = { station = 92, barn = 84, house_a = 80, house_b = 80 } -- from the middle of the highway
WorldGen.HALF = { house_a = Vector3.new(14, 0, 9.5), house_b = Vector3.new(11.5, 0, 11), barn = Vector3.new(11, 0, 14), station = Vector3.new(13, 0, 8) } -- footprints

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
		if not at then continue end -- stations have none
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
	local bossStart = Config.ROUTE - Config.BOSS_LENGTH
	while s < bossStart - 1500 do
		i += 1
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
		table.insert(out, {
			id = i, s = (seg + 0.5) * SEG, seg = seg, side = side, kind = kind, eyes = eyes, crawlers = crawlers, loot = loot,
			cf = CFrame.new(side * (LAT :: any)[kind], -0.1, 0) * CFrame.Angles(0, -side * math.pi / 2, 0),
		})
		s += Config.STOP_SPACING * r:NextNumber(0.8, 1.2)
	end
	hideChests(seed, out)
	return out
end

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
	local near: Stop? = nil
	for _, st in stops do if math.abs(st.seg - i) <= 1 then near = st end end
	local s = i * SEG
	local gate = Config.ROUTE
	local bridge = WorldGen.bridge(i, stops)
	local function blocked(x: number, z: number): boolean
		if near and math.sign(x) == near.side and math.abs((near.seg - i) * -SEG - z) < 34 and math.abs(x) < 122 then return true end
		return math.abs(s - z - gate) < 60 or bridge and math.abs(z) < 16 and math.abs(x) < 100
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
	if math.abs(s - gate) > 700 then
		if i % 3 == 0 and not bridge then table.insert(out, { mesh = "streetlamp", cf = CFrame.new(0, 0.2, 0) * CFrame.Angles(0, (if i % 2 == 0 then 1 else -1) * math.pi / 2, 0) }) end -- dead for years
		for side = -1, 1, 2 do table.insert(out, { mesh = "marker", cf = CFrame.new(side * 40.6, 0.4, 0) * CFrame.Angles(0, 0, r:NextNumber(-0.12, 0.12)) }) end
	end
	if bridge then table.insert(out, { mesh = "overpass", cf = CFrame.identity }) end
	if near == nil and not bridge then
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
