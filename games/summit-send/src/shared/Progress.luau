--!strict
-- The rules for one player's save: coins, gear, unlocks, objectives, rewards. Pure: the server runs it, the client may read it.
local Catalog = require(script.Parent.Catalog)
local Types = require(script.Parent.Types)

export type MountainSave = {
	best: { [string]: number }, -- trail key -> seconds
	gates: { [string]: number }, -- trail key -> fewest gates missed in a slalom
	style: { [string]: number }, -- trail key -> best style in one run
	flakes: { [string]: number }, -- trail key -> bits, one per flake
	count: { [string]: number }, -- objective id -> progress
	done: { [string]: boolean }, -- objective id -> complete
	air: number,
	runs: number,
}
export type Profile = {
	v: number,
	coins: number,
	earned: number,
	kind: Types.Kind,
	owned: { [string]: boolean },
	equipped: { [string]: string }, -- ski, board, helmet, goggles, jacket, pants, spray
	upgrades: { [string]: number },
	unlocked: { [string]: boolean },
	mountains: { [string]: MountainSave },
	last: string,
	crown: boolean,
	recent: { string }, -- last trails ridden, for the variety bonus
	stats: { runs: number, tricks: number, flakes: number, metres: number, bestTrick: number },
}
export type RunReport = { trail: number, mode: string, time: number, style: number, air: number, gates: number, gatesTotal: number, medal: string }
export type Reward = { ok: boolean, total: number, lines: { { label: string, coins: number } }, medal: string, best: boolean, first: boolean, objectives: { string }, crown: boolean }

local Progress = {}
Progress.VERSION = 1
Progress.MAX = 1e9

local function key(trail: number): string return "t" .. trail end
Progress.key = key

local function newMountain(): MountainSave
	return { best = {}, gates = {}, style = {}, flakes = {}, count = {}, done = {}, air = 0, runs = 0 }
end

function Progress.new(): Profile
	local owned: { [string]: boolean } = {}
	for _, id in Catalog.starter do owned[id] = true end
	return {
		v = Progress.VERSION, coins = 0, earned = 0, kind = "ski", owned = owned, equipped = table.clone(Catalog.starter), upgrades = {},
		unlocked = { [Catalog.start] = true }, mountains = {}, last = Catalog.start, crown = false, recent = {},
		stats = { runs = 0, tricks = 0, flakes = 0, metres = 0, bestTrick = 0 },
	}
end

function Progress.mountain(p: Profile, id: string): MountainSave
	local m = p.mountains[id]
	if not m then
		m = newMountain()
		p.mountains[id] = m
	end
	return m
end

---------------------------------------------------------------- loading
local function num(v: any, lo: number, hi: number, default: number): number
	if type(v) ~= "number" or v ~= v then return default end
	return math.clamp(v, lo, hi)
end
local function whole(v: any, lo: number, hi: number, default: number): number return math.floor(num(v, lo, hi, default)) end
local function map(v: any, limit: number, fn: (string, any) -> any): any
	local out, n = {}, 0
	if type(v) == "table" then
		for k, x in v do
			if type(k) == "string" and #k <= 24 and n < limit then
				local y = fn(k, x)
				if y ~= nil then out[k] = y; n += 1 end
			end
		end
	end
	return out
end
local function trailKey(k: string): boolean
	local n = tonumber(string.match(k, "^t(%d%d?)$"))
	return n ~= nil and n >= 1 and n <= 40
end

-- Rebuilds a save from whatever was stored: unknown items dropped, numbers bounded, missing fields filled in.
function Progress.sanitize(raw: any): Profile
	local p = Progress.new()
	if type(raw) ~= "table" then return p end
	p.coins = whole(raw.coins, 0, Progress.MAX, 0)
	p.earned = whole(raw.earned, 0, 1e12, p.coins)
	p.kind = if raw.kind == "board" then "board" else "ski"
	for id in map(raw.owned, 400, function(k, x) return if x == true and Catalog.item[k] then true else nil end) do p.owned[id] = true end
	if type(raw.equipped) == "table" then
		for slot in Catalog.starter do
			local id = raw.equipped[slot]
			local item = if type(id) == "string" then Catalog.item[id] else nil
			if item and p.owned[id] and (if item.slot == "gear" then item.kind :: any else item.slot) == slot then p.equipped[slot] = id end
		end
	end
	for _, u in Catalog.upgrades do p.upgrades[u.id] = whole(if type(raw.upgrades) == "table" then raw.upgrades[u.id] else 0, 0, u.max, 0) end
	-- unlocks only count as an unbroken chain from the first mountain
	if type(raw.unlocked) == "table" then
		for _, m in Catalog.mountains do
			if m.id ~= Catalog.start then
				if raw.unlocked[m.id] ~= true then break end
				p.unlocked[m.id] = true
			end
		end
	end
	if type(raw.mountains) == "table" then
		for _, m in Catalog.mountains do
			local r = raw.mountains[m.id]
			if type(r) == "table" and p.unlocked[m.id] then
				local s = Progress.mountain(p, m.id)
				s.best = map(r.best, 40, function(k, x) return if trailKey(k) and type(x) == "number" and x == x and x > 3 and x < 36000 then x else nil end)
				s.gates = map(r.gates, 40, function(k, x) return if trailKey(k) then whole(x, 0, 500, 500) else nil end)
				s.style = map(r.style, 40, function(k, x) return if trailKey(k) then whole(x, 0, 1e7, 0) else nil end)
				s.flakes = map(r.flakes, 40, function(k, x) return if trailKey(k) then whole(x, 0, 4294967295, 0) else nil end)
				for _, o in m.objectives do
					local d, c = if type(r.done) == "table" then r.done[o.id] else nil, if type(r.count) == "table" then r.count[o.id] else nil
					if d == true then s.done[o.id] = true end
					if c ~= nil then s.count[o.id] = whole(c, 0, 1e7, 0) end
				end
				s.air, s.runs = whole(r.air, 0, 1e7, 0), whole(r.runs, 0, 1e9, 0)
			end
		end
	end
	if type(raw.last) == "string" and p.unlocked[raw.last] then p.last = raw.last end
	p.crown = raw.crown == true
	if type(raw.recent) == "table" then
		for i = 1, 3 do
			local v = raw.recent[i]
			if type(v) == "string" and #v <= 32 then table.insert(p.recent, v) end
		end
	end
	if type(raw.stats) == "table" then
		for k in p.stats :: any do (p.stats :: any)[k] = whole(raw.stats[k], 0, 1e12, 0) end
	end
	return p
end

---------------------------------------------------------------- money
local function pay(p: Profile, coins: number): number
	coins = math.max(0, math.floor(coins))
	p.coins = math.min(Progress.MAX, p.coins + coins)
	p.earned += coins
	return coins
end
local function spend(p: Profile, price: number): boolean
	if price < 0 or price ~= price or p.coins < price then return false end
	p.coins -= price
	return true
end

function Progress.buy(p: Profile, itemId: any): (boolean, string)
	local item = if type(itemId) == "string" then Catalog.item[itemId] else nil
	if not item then return false, "That item does not exist." end
	if p.owned[item.id] then return false, "You already own that." end
	if not spend(p, item.price) then return false, string.format("You need %d more coins.", item.price - p.coins) end
	p.owned[item.id] = true
	Progress.equip(p, item.id)
	return true, item.name .. " is yours."
end

function Progress.equip(p: Profile, itemId: any): (boolean, string)
	local item = if type(itemId) == "string" then Catalog.item[itemId] else nil
	if not item or not p.owned[item.id] then return false, "You do not own that." end
	if item.slot == "gear" then
		p.kind = item.kind :: Types.Kind
		p.equipped[p.kind] = item.id
	else
		p.equipped[item.slot] = item.id
	end
	return true, item.name
end

function Progress.upgrade(p: Profile, id: any): (boolean, string)
	local u = if type(id) == "string" then Catalog.upgrade[id] else nil
	if not u then return false, "That upgrade does not exist." end
	local level = p.upgrades[u.id] or 0
	if level >= u.max then return false, "Already at the top level." end
	if not spend(p, u.prices[level + 1]) then return false, string.format("You need %d more coins.", u.prices[level + 1] - p.coins) end
	p.upgrades[u.id] = level + 1
	return true, string.format("%s level %d", u.name, level + 1)
end

---------------------------------------------------------------- objectives and unlocks
local function bits(n: number): number
	local c = 0
	while n > 0 do
		c += bit32.band(n, 1)
		n = bit32.rshift(n, 1)
	end
	return c
end
function Progress.flakeCount(p: Profile, id: string): number
	local m, n = p.mountains[id], 0
	if m then for _, b in m.flakes do n += bits(b) end end
	return n
end

export type ObjectiveState = { id: string, text: string, done: boolean, value: number, goal: number }
function Progress.objectives(p: Profile, id: string): { ObjectiveState }
	local out, m = {}, p.mountains[id]
	for _, o in Catalog.mountain[id].objectives do
		local counted = o.kind == "style" or o.kind == "air" or o.kind == "trick" or o.kind == "flakes"
		local goal = if counted then o.goal or 1 else 1
		local done = m ~= nil and m.done[o.id] == true
		local value = if done then goal elseif not m or not counted then 0 elseif o.kind == "flakes" then Progress.flakeCount(p, id) else m.count[o.id] or 0
		table.insert(out, { id = o.id, text = o.text, done = done, value = math.min(value, goal), goal = goal })
	end
	return out
end
function Progress.complete(p: Profile, id: string): boolean
	for _, o in Progress.objectives(p, id) do
		if not o.done then return false end
	end
	return true
end

function Progress.canUnlock(p: Profile, id: any): (boolean, string)
	local m = if type(id) == "string" then Catalog.mountain[id] else nil
	if not m then return false, "That mountain does not exist." end
	if p.unlocked[m.id] then return false, "You already have that lift pass." end
	local before = Catalog.mountains[m.order - 1]
	if not p.unlocked[before.id] then return false, "Unlock " .. before.name .. " first." end
	if not Progress.complete(p, before.id) then return false, "Finish every objective on " .. before.name .. " first." end
	if p.coins < m.price then return false, string.format("The lift pass costs %d more coins.", m.price - p.coins) end
	return true, ""
end
function Progress.unlock(p: Profile, id: any): (boolean, string)
	local ok, why = Progress.canUnlock(p, id)
	if not ok then return false, why end
	local m = Catalog.mountain[id]
	if not spend(p, m.price) then return false, "Not enough coins." end
	p.unlocked[m.id] = true
	return true, m.name .. " is open!"
end

local function check(p: Profile, id: string, o: Catalog.Objective, value: number, reached: boolean, out: { string })
	local m = Progress.mountain(p, id)
	if m.done[o.id] then return end
	m.count[o.id] = math.max(m.count[o.id] or 0, value)
	if reached then
		m.done[o.id] = true
		table.insert(out, o.text)
	end
end
local function crown(p: Profile, id: string): boolean
	if p.crown or id ~= Catalog.mountains[#Catalog.mountains].id or not Progress.complete(p, id) then return false end
	p.crown = true
	pay(p, Catalog.crown)
	return true
end

---------------------------------------------------------------- rewards
function Progress.runReward(p: Profile, id: string, trail: Types.TrailMeta, r: RunReport): { { label: string, coins: number } }
	local cat, m, lines = Catalog.mountain[id], Progress.mountain(p, id), {}
	local base = (14 + trail.realLength * 0.018 + trail.realDrop * 0.03) * (Catalog.difficulty[trail.diff] or 1) * cat.coins
	local function line(label: string, coins: number)
		coins = math.floor(coins + 0.5)
		if coins > 0 then table.insert(lines, { label = label, coins = coins }) end
	end
	line("Run", base)
	if r.mode == "slalom" then
		if r.gatesTotal > 0 then line(string.format("Gates %d/%d", r.gates, r.gatesTotal), base * 0.9 * (r.gates / r.gatesTotal) ^ 2) end
	elseif r.mode == "bigair" then
		line("Best trick", math.min(r.air, 3000) / 5 * cat.coins ^ 0.8)
	else
		line(r.medal .. " medal", base * ((Catalog.medals[r.medal] or 1) - 1))
	end
	line("Style", math.min(r.style, 12000) / 12 * cat.coins ^ 0.8)
	if not m.style[key(r.trail)] then line("First time down", base * 0.6) end
	if not table.find(p.recent, id .. r.trail) then line("Fresh trail", base * 0.25) end
	return lines
end

-- Applies one finished, already verified run.
function Progress.finishRun(p: Profile, id: string, trail: Types.TrailMeta, r: RunReport): Reward
	local m, k = Progress.mountain(p, id), key(r.trail)
	local lines, total = Progress.runReward(p, id, trail, r), 0
	for _, l in lines do total += pay(p, l.coins) end
	local first = m.style[k] == nil
	local best = r.mode == "run" and (m.best[k] == nil or r.time < m.best[k])
	if best then m.best[k] = math.floor(r.time * 1000 + 0.5) / 1000 end
	if r.mode == "slalom" then m.gates[k] = math.min(m.gates[k] or 500, r.gatesTotal - r.gates) end
	m.style[k] = math.max(m.style[k] or 0, math.floor(r.style))
	m.air = math.max(m.air, math.floor(r.air))
	m.runs += 1
	p.stats.runs += 1
	p.stats.metres += trail.realDrop
	table.insert(p.recent, 1, id .. r.trail)
	p.recent[3] = nil

	local done: { string } = {}
	for _, o in Catalog.mountain[id].objectives do
		if o.kind == "finish" and o.trail == trail.name then check(p, id, o, 1, true, done)
		elseif o.kind == "medal" and o.trail == trail.name and r.mode ~= "slalom" then check(p, id, o, 0, Catalog.medalRank[r.medal] >= Catalog.medalRank[o.medal or "gold"], done)
		elseif o.kind == "style" then check(p, id, o, math.floor(r.style), r.style >= (o.goal or 0), done)
		elseif o.kind == "gates" and o.trail == trail.name and r.mode == "slalom" then check(p, id, o, 0, r.gatesTotal - r.gates <= (o.misses or 0), done) end
	end
	return { ok = true, total = total, lines = lines, medal = r.medal, best = best, first = first, objectives = done, crown = crown(p, id) }
end

local function named(trick: string, wanted: string): boolean
	for _, w in string.split(wanted, "|") do if string.find(trick, w, 1, true) then return true end end
	return false
end
-- A landed trick. `paid`: free riding pays at once, in a run the points go into the run's style instead.
function Progress.trick(p: Profile, id: string, name: string, points: number, paid: boolean): (number, { string })
	local done: { string } = {}
	p.stats.tricks += 1
	p.stats.bestTrick = math.max(p.stats.bestTrick, math.floor(points))
	local m, low = Progress.mountain(p, id), string.lower(name)
	m.air = math.max(m.air, math.floor(points))
	for _, o in Catalog.mountain[id].objectives do
		if o.kind == "trick" and not m.done[o.id] and named(low, o.trick or "?") then
			local n = (m.count[o.id] or 0) + 1
			check(p, id, o, n, n >= (o.goal or 1), done)
		elseif o.kind == "air" then check(p, id, o, math.floor(points), points >= (o.goal or 0), done) end
	end
	local coins = if paid then pay(p, math.min(points, 3000) / 20 * Catalog.mountain[id].coins ^ 0.8) else 0
	if #done > 0 then crown(p, id) end
	return coins, done
end

-- A golden flake. New ones are worth much more than ones found before.
function Progress.flake(p: Profile, id: string, trail: number, index: number): (number, boolean, { string })
	local m, k, done = Progress.mountain(p, id), key(trail), {} :: { string }
	local bit = bit32.lshift(1, index - 1)
	local new = bit32.band(m.flakes[k] or 0, bit) == 0
	if new then
		m.flakes[k] = bit32.bor(m.flakes[k] or 0, bit)
		p.stats.flakes += 1
	end
	local coins = pay(p, (if new then 14 else 3) * Catalog.mountain[id].coins)
	local n = Progress.flakeCount(p, id)
	for _, o in Catalog.mountain[id].objectives do
		if o.kind == "flakes" then check(p, id, o, n, n >= (o.goal or 0), done) end
	end
	if #done > 0 then crown(p, id) end
	return coins, new, done
end

---------------------------------------------------------------- what the rider looks like and how the gear rides
local function level(p: Profile, id: string): number return (p.upgrades[id] or 0) * Catalog.upgrade[id].step end
function Progress.stats(p: Profile): Types.Stats
	local s = Catalog.item[p.equipped[p.kind]].stats :: Types.Stats
	return {
		speed = math.min(1, s.speed + level(p, "wax")),
		turn = math.min(1, s.turn + level(p, "edges")),
		pop = math.min(1, s.pop + level(p, "pop")),
		float = s.float,
		spin = math.min(1, s.spin + level(p, "pop") * 0.5),
	}
end
-- share of the style points a rider keeps after a crash
function Progress.keep(p: Profile): number return math.min(1, 0.6 + level(p, "armour")) end

function Progress.look(p: Profile): Types.Look
	local function item(slot: string): Catalog.Item return Catalog.item[p.equipped[slot]] end
	local function colour(slot: string, name: string): Color3 return ((item(slot).colours :: any) or {})[name] end
	return {
		kind = p.kind,
		gear = item(p.kind).model :: string,
		helmet = item("helmet").model :: string,
		goggles = item("goggles").model :: string,
		helmetColor = colour("helmet", "helmet"),
		lens = colour("goggles", "lens"),
		jacket = colour("jacket", "jacket"),
		accent = colour("jacket", "accent"),
		pants = colour("pants", "pants"),
		spray = colour("spray", "spray"),
	}
end

return Progress
