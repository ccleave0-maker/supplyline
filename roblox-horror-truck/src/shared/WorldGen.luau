--!strict
-- Deterministic world: the same seed gives the server and every client the same houses, trees and wrecks.
local Config = require(script.Parent.Config)
local Geo = require(script.Parent.Geo)
local WorldGen = {}
local SEG = Config.SEG

export type Stop = { id: number, s: number, seg: number, side: number, kind: string, cf: CFrame, eyes: number, crawlers: number, loot: { { at: number, item: string, n: number } } }
export type Prop = { mesh: string, cf: CFrame, solid: boolean? }

local LAT = { station = 58, barn = 50, house_a = 46, house_b = 46 }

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
		local side = if i == 1 or r:NextNumber() < 0.55 then 1 else -1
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
		for _ = 1, 3 + (if eyes > 0 then 1 else 0) do put("scrap", r:NextInteger(1, 3) + (if party > 2 then 1 else 0)) end
		if r:NextNumber() < 0.55 then put("ammo", 15) end
		if r:NextNumber() < 0.3 then put("medkit", 1) end
		table.insert(out, {
			id = i, s = (seg + 0.5) * SEG, seg = seg, side = side, kind = kind, eyes = eyes, crawlers = crawlers, loot = loot,
			cf = CFrame.new(side * (LAT :: any)[kind], -0.1, 0) * CFrame.Angles(0, -side * math.pi / 2, 0),
		})
		s += Config.STOP_SPACING * r:NextNumber(0.8, 1.2)
	end
	return out
end

export type Hazard = { id: number, s: number, lat: number, yaw: number }
function WorldGen.wrecks(seed: number, stops: { Stop }): { Hazard }
	local r = Random.new(seed + 77)
	local out, s, id = {}, 5200, 0
	while s < Config.ROUTE - 3000 do
		local clear = true
		for _, st in stops do if math.abs(st.s - s) < 420 then clear = false end end
		if clear then
			id += 1
			table.insert(out, { id = id, s = s, lat = (if r:NextNumber() < 0.5 then -1 else 1) * r:NextNumber(3.4, 5.6), yaw = r:NextNumber(-0.6, 0.6) })
		end
		s += r:NextNumber(2600, 7200)
	end
	return out
end

-- scenery for one segment, relative to the tile centre (-Z is down the road)
function WorldGen.scenery(seed: number, i: number, stops: { Stop }): { Prop }
	local r = Random.new(seed * 31 + i * 7919 + 13)
	local out: { Prop } = {}
	local near: Stop? = nil
	for _, st in stops do if math.abs(st.seg - i) <= 1 then near = st end end
	local s = i * SEG
	local gate = Config.ROUTE
	local function blocked(x: number, z: number): boolean
		if near and math.sign(x) == near.side and math.abs((near.seg - i) * -SEG - z) < 34 and math.abs(x) < 86 then return true end
		return math.abs(s - z - gate) < 60
	end
	local dense = 0.75 + 0.5 * math.noise(i * 0.09, seed % 97 + 0.5)
	for side = -1, 1, 2 do
		for _ = 1, math.floor(9 * dense) do
			local x = side * (21 + r:NextNumber() ^ 1.7 * 92)
			local z = r:NextNumber(-32, 32)
			local m = if r:NextNumber() < 0.14 then "dead_" .. r:NextInteger(0, 1) else "pine_" .. r:NextInteger(0, 2)
			local spin, lean = r:NextNumber(0, 6.28), r:NextNumber(-0.05, 0.05)
			if not blocked(x, z) then table.insert(out, { mesh = m, cf = CFrame.new(x, -0.4, z) * CFrame.Angles(lean, spin, lean) }) end
		end
		for _ = 1, 7 do
			local x = side * (11.5 + r:NextNumber() ^ 1.4 * 26)
			local z = r:NextNumber(-32, 32)
			local m = ({ "grass", "grass", "grass", "bush", "rock_0", "rock_1" })[r:NextInteger(1, 6)]
			local spin = r:NextNumber(0, 6.28)
			if not blocked(x, z) or m == "grass" then table.insert(out, { mesh = m, cf = CFrame.new(x, -0.3, z) * CFrame.Angles(0, spin, 0) }) end
		end
	end
	if i % 2 == 0 then table.insert(out, { mesh = "pole", cf = CFrame.new(18.5, 0, 20) * CFrame.Angles(0, r:NextNumber(-0.05, 0.05), r:NextNumber(-0.04, 0.02)) }) end
	if near == nil then
		local roll = r:NextNumber()
		if i % 40 > 30 then
			for k = 0, 3 do table.insert(out, { mesh = "rail", cf = CFrame.new(-11.2, 0, -24 + k * 16) * CFrame.Angles(0, math.pi, 0) }) end
		elseif roll < 0.1 then
			for k = 0, 3 do table.insert(out, { mesh = "fence", cf = CFrame.new(15.5, 0, -24 + k * 13) }) end
		elseif roll < 0.13 then
			table.insert(out, { mesh = "sign_warn", cf = CFrame.new(12.5, 0, 0) * CFrame.Angles(0, math.pi, 0) })
		end
	end
	return out
end

return WorldGen
