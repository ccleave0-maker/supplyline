--!strict
-- Turns the save, the catalog and the real mountain data into exactly what the screens show.
local ReplicatedStorage = game:GetService("ReplicatedStorage")
local HttpService = game:GetService("HttpService")
local Shared = ReplicatedStorage:WaitForChild("Shared")
local Catalog = require(Shared:WaitForChild("Catalog"))
local Progress = require(Shared:WaitForChild("Progress"))
local Trail = require(Shared:WaitForChild("Trail"))
local Index = require(Shared:WaitForChild("Generated"):WaitForChild("MountainIndex"))
local Kit = require(script.Parent.Kit)

local Model = {}
local fresh = Progress.new()
local COUNTRY: { [string]: string } = { USA = "US", Canada = "CA", Japan = "JP", France = "FR", Austria = "AT", Switzerland = "CH" }

local function country(place: string): string return COUNTRY[string.match(place, "([%a]+)%s*$") or ""] or "" end
function Model.region(id: string): string
	local c = Catalog.mountain[id]
	local code = if c then country(c.place) else ""
	return if code == "US" or code == "CA" then "na" elseif code == "JP" then "jp" else "eu"
end

function Model.known(id: string): boolean return Catalog.mountain[id] ~= nil end

function Model.mountains(profile: any, current: string?): { any }
	local p, out = profile or fresh, {}
	for _, c in Catalog.mountains do
		local real, longest = Index.byId[c.id], 0
		if real then for _, t in real.trails do longest = math.max(longest, t.length) end end
		local open = p.unlocked[c.id] == true
		local can, why = Progress.canUnlock(p, c.id)
		local before = Catalog.mountains[c.order - 1]
		local short = ""
		if not open and not can and before then
			short = if not p.unlocked[before.id] then "Unlock " .. before.name .. " first"
				elseif not Progress.complete(p, before.id) then "Finish " .. before.name .. " first"
				else "Needs " .. Kit.comma(c.price - p.coins) .. " more coins"
		end
		local goals = {}
		for _, o in Progress.objectives(p, c.id) do table.insert(goals, { text = o.text, done = o.done, have = o.value, goal = o.goal }) end
		table.insert(out, {
			id = c.id, order = c.order, name = c.name, place = c.place, blurb = c.blurb, price = c.price, flag = country(c.place),
			top = if real then real.topMetres else 0, base = if real then real.baseMetres else 0, longest = longest, trails = if real then #real.trails else 0,
			unlocked = open, current = c.id == current, canUnlock = can, reason = short, detail = why, complete = Progress.complete(p, c.id), objectives = goals,
		})
	end
	return out
end

-- Ground truth that ships with the mountain's pack: real elevation of the floor and the time targets.
type Ground = { emin: number, par: { any } }
local ground: { [string]: Ground } = {}
local function readPack(id: string): Ground
	local packs = ReplicatedStorage:FindFirstChild("Packs")
	local pack = packs and packs:FindFirstChild(id)
	local value = pack and pack:FindFirstChild("meta")
	local meta = HttpService:JSONDecode((value :: any).Value)
	local par = {}
	for i, t in meta.trails do
		local pts: { Vector3 } = {}
		for k = 1, #t.points - 2, 3 do table.insert(pts, Vector3.new(t.points[k], t.points[k + 1], t.points[k + 2])) end -- x, y, z in one flat list
		if #pts > 1 then par[i] = Trail.par(Trail.new(pts, t.width)) end
	end
	return { emin = meta.emin or 0, par = par }
end
function Model.ground(id: string): Ground
	local g = ground[id]
	if g then return g end
	local ok, r = pcall(readPack, id)
	if ok then ground[id] = r; return r end -- the pack may still be on its way, so a miss is not remembered
	local real = Index.byId[id]
	return { emin = if real then real.baseMetres else 0, par = {} }
end

function Model.trails(id: string, profile: any): ({ any }, { any }, string)
	local real, out = Index.byId[id], {}
	if not real then return out, {}, "eu" end
	local save, par = (profile or fresh).mountains[id], Model.ground(id).par
	for i, t in real.trails do
		local best, goal = save and save.best[Progress.key(i)], par[i]
		local medal, next = nil :: string?, nil :: string?
		if goal then
			local s = best or math.huge
			medal = if s <= goal.gold then "gold" elseif s <= goal.silver then "silver" elseif s <= goal.bronze then "bronze" else nil
			if medal ~= "gold" then
				local up = if medal == "silver" then "gold" elseif medal == "bronze" then "silver" else "bronze"
				next = (if up == "gold" then "Gold " elseif up == "silver" then "Silver " else "Bronze ") .. Kit.clock(goal[up])
			end
		end
		out[i] = { name = t.name, diff = t.diff, length = t.length, drop = t.drop, jumps = t.jumps, path = t.path, best = best, medal = medal, next = next }
	end
	return out, real.lifts, Model.region(id)
end

-- One real fact at a time for the loading screen.
function Model.facts(id: string): { string }
	local real, c = Index.byId[id], Catalog.mountain[id]
	if not real or not c then return { "Ten real mountains, mapped from space." } end
	local long, steep = nil :: any, nil :: any
	for _, t in real.trails do
		if not long or t.length > long.length then long = t end
		if not steep or t.drop / t.length > steep.drop / steep.length then steep = t end
	end
	local out = { c.blurb, string.format("The top here is %s metres above the sea, %s metres above the bottom of the map.", Kit.comma(real.topMetres), Kit.comma(real.topMetres - real.baseMetres)) }
	if long then table.insert(out, string.format("%s runs %s metres and drops %s.", long.name, Kit.comma(long.length), Kit.comma(long.drop))) end
	if steep and steep ~= long then table.insert(out, string.format("%s falls %d metres for every 100 you ride.", steep.name, math.floor(steep.drop / steep.length * 100 + 0.5))) end
	table.insert(out, "Every slope comes from real elevation data, every trail from the real piste map.")
	return out
end

Model.sections = {
	{ id = "ski", name = "Skis" }, { id = "board", name = "Boards" }, { id = "helmet", name = "Helmets" }, { id = "goggles", name = "Goggles" },
	{ id = "jacket", name = "Jackets" }, { id = "pants", name = "Pants" }, { id = "spray", name = "Snow spray" }, { id = "upgrades", name = "Upgrades" },
}
Model.statNames = { { "speed", "Speed" }, { "turn", "Edge hold" }, { "pop", "Pop" }, { "float", "Float" }, { "spin", "Spin" } }

function Model.items(section: string, profile: any): { any }
	local p, out = profile or fresh, {}
	for _, i in Catalog.items do
		if (if i.slot == "gear" then i.kind else i.slot) == section then
			local worn = p.equipped[section] == i.id
			table.insert(out, {
				id = i.id, name = i.name, blurb = i.blurb, price = i.price, stats = i.stats, colours = i.colours, model = i.model, slot = i.slot,
				owned = p.owned[i.id] == true, equipped = worn and (i.slot ~= "gear" or p.kind == i.kind), afford = p.coins >= i.price,
			})
		end
	end
	table.sort(out, function(a, b) return a.price < b.price end)
	return out
end
-- What this section rides like now, to compare with.
function Model.worn(section: string, profile: any): any
	local p = profile or fresh
	local id = p.equipped[section]
	return id and Catalog.item[id]
end
function Model.upgrades(profile: any): { any }
	local p, out = profile or fresh, {}
	for _, u in Catalog.upgrades do
		local level = p.upgrades[u.id] or 0
		table.insert(out, { id = u.id, name = u.name, blurb = u.blurb, level = level, max = u.max, price = u.prices[level + 1], afford = level < u.max and p.coins >= u.prices[level + 1] })
	end
	return out
end

return Model
