--!strict
-- What a player keeps: coins, revives, scrap waiting for the next run, packed supplies, paint.
-- Nothing is ever written as a whole. Every change is one small operation with its own id inside UpdateAsync, so the lobby
-- server and the truck's own server can both write, and running the same operation twice changes nothing.
local DataStoreService, Players, RunService, HttpService = game:GetService("DataStoreService"), game:GetService("Players"), game:GetService("RunService"), game:GetService("HttpService")
local Save = {}

export type Doc = { v: number, Coins: number, Revives: number, Rescues: number, Scrap: number, packed: { string }, owned: { string }, Paint: string, Torch: string, ops: { string }, receipts: { string } }
-- cost: coins taken. add / take: counters. pack / own: item ids. unpack: takes packed items out. wear: slot -> id
export type Op = { id: string, receipt: boolean?, cost: number?, add: { [string]: number }?, take: { [string]: number }?, pack: string?, own: string?, unpack: { string }?, wear: { [string]: string }? }

local COUNTERS = { "Coins", "Revives", "Rescues", "Scrap" }
local MOST = 1_000_000
local STUDIO = RunService:IsStudio()
local STORE = if STUDIO then "LastHaul_studio_1" else "LastHaul_1" -- playtests never touch real players

-- Studio without API access keeps everything in memory, so the shop can still be tried out
local memory: { [string]: any } = {}
local store: any = nil
local reached = false -- the store has answered at least once
local function useMemory()
	store = {
		GetAsync = function(_, k) return if memory[k] then HttpService:JSONDecode(memory[k]) else nil end,
		UpdateAsync = function(_, k, f)
			local v = f(if memory[k] then HttpService:JSONDecode(memory[k]) else nil)
			if v ~= nil then memory[k] = HttpService:JSONEncode(v) end
			return v
		end,
	}
end
do
	local ok, got = pcall(function() return DataStoreService:GetDataStore(STORE) end)
	if ok then store = got elseif STUDIO then useMemory() end
end
local function call(f: () -> ()): (boolean, any)
	if not store then
		local ok, got = pcall(function() return DataStoreService:GetDataStore(STORE) end)
		if not ok then return false, got end
		store = got
	end
	local ok, err = pcall(f)
	if not ok and STUDIO and not reached and typeof(store) == "Instance" then useMemory(); ok, err = pcall(f) end
	reached = reached or ok
	return ok, err
end

local function strings(v: any): { string }
	local out = {}
	if type(v) == "table" then for _, s in v do if type(s) == "string" and #s < 80 then table.insert(out, s) end end end
	return out
end
local function clean(raw: any): Doc
	local d: any = if type(raw) == "table" then raw else {}
	local out: any = { v = 1, packed = strings(d.packed), owned = strings(d.owned), ops = strings(d.ops), receipts = strings(d.receipts) }
	for _, k in COUNTERS do
		local n = d[k]
		out[k] = if type(n) == "number" and n == n then math.clamp(math.floor(n), 0, MOST) else 0
	end
	out.Paint = if type(d.Paint) == "string" then d.Paint else "red"
	out.Torch = if type(d.Torch) == "string" then d.Torch else "white"
	return out
end

-- pure: may run more than once
local function change(d: any, op: Op): (boolean, string?)
	if op.cost and d.Coins < op.cost then return false, "Not enough coins" end
	for k, n in op.take or {} :: { [string]: number } do if d[k] < n then return false, "Already used" end end
	if op.pack and table.find(d.packed, op.pack) then return false, "Already packed" end
	if op.own and table.find(d.owned, op.own) then return false, "Already yours" end
	if op.cost then d.Coins -= op.cost end
	for k, n in op.take or {} :: { [string]: number } do d[k] -= n end
	for k, n in op.add or {} :: { [string]: number } do d[k] = math.min(MOST, d[k] + n) end
	if op.pack then table.insert(d.packed, op.pack) end
	if op.own then table.insert(d.owned, op.own) end
	for _, id in op.unpack or {} :: { string } do
		local i = table.find(d.packed, id)
		if i then table.remove(d.packed, i) end
	end
	for slot, id in op.wear or {} :: { [string]: string } do d[slot] = id end
	return true, nil
end

local docs: { [Player]: Doc } = {}
local loading: { [Player]: boolean } = {}
local lock: { [Player]: boolean } = {}
local busy = 0

local function show(p: Player, d: Doc)
	if not p.Parent then return end
	docs[p] = d
	for _, k in COUNTERS do p:SetAttribute(k, (d :: any)[k]) end
	p:SetAttribute("Packed", table.concat(d.packed, ","))
	p:SetAttribute("Owned", table.concat(d.owned, ","))
	p:SetAttribute("Paint", d.Paint)
	p:SetAttribute("Torch", d.Torch)
	p:SetAttribute("Saved", true)
end
local function key(p: Player): string return "player_" .. p.UserId end

function Save.get(p: Player): Doc? return docs[p] end
function Save.id(): string return HttpService:GenerateGUID(false) end

-- true once the change is safely stored. Yields
function Save.apply(p: Player, op: Op): (boolean, string?)
	busy += 1
	while lock[p] do task.wait() end
	lock[p] = true
	local k = key(p)
	local good, why, out = false, "Could not reach the save. Nothing was taken. Try again" :: string?, nil :: Doc?
	for try = 1, 4 do
		local fine, reason, doc = false, nil :: string?, nil :: Doc?
		local ok, err = call(function()
			store:UpdateAsync(k, function(raw)
				local d = clean(raw)
				local list = if op.receipt then d.receipts else d.ops
				doc = d
				if table.find(list, op.id) then fine, reason = true, nil; return nil end -- done before: an earlier answer got lost
				fine, reason = change(d, op)
				if not fine then return nil end
				table.insert(list, op.id)
				while #list > (if op.receipt then 200 else 40) do table.remove(list, 1) end
				return d
			end)
		end)
		if ok then good, why, out = fine, reason, doc; break end
		warn("save", try, err)
		task.wait(try)
	end
	if out then show(p, out) end
	lock[p] = nil
	busy -= 1
	return good, why
end

local function load(p: Player)
	if loading[p] or docs[p] then return end
	loading[p] = true
	while p.Parent and not docs[p] do
		local got: any
		local ok, err = call(function() got = store:GetAsync(key(p)) end)
		if ok then
			if not docs[p] then show(p, clean(got)) end
		else
			warn("load", err)
			task.wait(6)
		end
	end
	loading[p] = nil
end
-- the save, or nil when it cannot be read in time
function Save.wait(p: Player, seconds: number): Doc?
	local by = os.clock() + seconds
	task.spawn(load, p)
	while not docs[p] and p.Parent and os.clock() < by do task.wait(0.1) end
	return docs[p]
end
-- everything on its way has landed
function Save.settle(seconds: number)
	local by = os.clock() + seconds
	while busy > 0 and os.clock() < by do task.wait(0.05) end
end

function Save.start()
	Players.PlayerAdded:Connect(load)
	for _, p in Players:GetPlayers() do task.spawn(load, p) end
	Players.PlayerRemoving:Connect(function(p) docs[p] = nil end)
	game:BindToClose(function() Save.settle(25) end)
end
return Save
