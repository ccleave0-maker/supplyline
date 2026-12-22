--!strict
-- Summit Send server: saves, money, unlocks, run results, and passing riders' positions around.
local DataStoreService = game:GetService("DataStoreService")
local HttpService = game:GetService("HttpService")
local Players = game:GetService("Players")
local ReplicatedStorage = game:GetService("ReplicatedStorage")
local RunService = game:GetService("RunService")
local ServerStorage = game:GetService("ServerStorage")

local Shared = ReplicatedStorage:WaitForChild("Shared")
local Net = require(Shared:WaitForChild("Net"))
local Catalog = require(Shared:WaitForChild("Catalog"))
local Progress = require(Shared:WaitForChild("Progress"))
local Actions = require(script.Actions)
local Mountains = require(script.Mountains)
local Rate = require(script.Rate)
local Relay = require(script.Relay)
local Runs = require(script.Runs)
local Store = require(script.Store)

local AUTOSAVE = 75
local RELAY_EVERY = 1 / 15

Players.CharacterAutoLoads = false
local remotes = Net.create()
local sourcePacks = ServerStorage:WaitForChild("Packs")
local livePacks = ReplicatedStorage:FindFirstChild("Packs") or Instance.new("Folder")
livePacks.Name, livePacks.Parent = "Packs", ReplicatedStorage

type Session = Actions.Session & { key: string, saving: boolean, board: { [string]: IntValue }, ready: boolean, closed: boolean }
local sessions: { [Player]: Session } = {}
local slots: { [number]: Player } = {}
local relay, rate = Relay.new(), Rate.new()

---------------------------------------------------------------- saves
local store: Store.Store? = nil
local writing = 0
do
	local ok, source = pcall(function() return DataStoreService:GetDataStore(if RunService:IsStudio() then "SummitSend_v1_studio" else "SummitSend_v1") end)
	if ok then store = Store.new(source, { session = if game.JobId ~= "" then game.JobId else "studio-" .. HttpService:GenerateGUID(false), clock = os.time, wait = function(s) task.wait(s) end, tries = if RunService:IsStudio() then 2 else 5 }) end
end

local function save(s: Session, release: boolean): boolean
	if not store or s.closed or s.key == "" then return true end
	while s.saving do task.wait(0.1) end
	if s.closed then return true end
	s.saving, s.dirty, writing = true, false, writing + 1 -- written even when nothing changed: it keeps the session lock fresh
	local result = store:save(s.key, s.profile, release)
	s.saving, writing = false, writing - 1
	if release and result == "ok" then s.closed = true end
	if result == "lost" then
		s.closed = true
		s.who:Kick("Your save was opened on another server. Please rejoin.")
	elseif result == "error" then
		s.dirty = true
		remotes.Notice:FireClient(s.who, "save", "Saving is having trouble. Trying again.")
	end
	return result == "ok"
end

---------------------------------------------------------------- what clients see
local function board(s: Session)
	local n = 0
	for _ in s.profile.unlocked do n += 1 end
	s.board.Coins.Value = math.min(s.profile.coins, 2147483647)
	s.board.Mountains.Value = n
	s.board["Best trick"].Value = math.min(s.profile.stats.bestTrick, 2147483647)
end
local function lookRow(s: Session): any
	return { slot = s.slot, userId = s.who.UserId, name = s.who.DisplayName, mountain = s.mountain, look = Progress.look(s.profile) }
end
local actions = Actions.new({
	mountain = function(id: string) return Mountains.get(id, sourcePacks) end,
	send = function(who: Player, remote: string, ...: any)
		remotes[remote]:FireClient(who, ...)
		local s = sessions[who]
		if remote == "Profile" and s then board(s) end
	end,
	enter = function(s: Actions.Session, id: string): boolean
		if not Mountains.get(id, sourcePacks) then return false end
		if not livePacks:FindFirstChild(id) then
			local copy = (sourcePacks:FindFirstChild(id) :: Instance):Clone()
			copy.Parent = livePacks
		end
		relay:move(s.who, id)
		s.who:SetAttribute("Mountain", id)
		return true
	end,
	looks = function(s: Actions.Session) remotes.Looks:FireAllClients({ lookRow(s :: any) }, false) end,
	now = os.clock,
})

---------------------------------------------------------------- joining and leaving
local function freeSlot(player: Player): number
	for i = 1, 255 do
		if not slots[i] then
			slots[i] = player
			return i
		end
	end
	return 0
end

local function join(player: Player)
	local slot = freeSlot(player)
	if slot == 0 then
		player:Kick("The server is full.")
		return
	end
	local function release() if slots[slot] == player then slots[slot] = nil end end
	player:SetAttribute("Slot", slot)
	local key, raw, unsaved = "player_" .. player.UserId, nil :: any, false
	if store then
		local r = store:load(key)
		if player.Parent == nil then
			if r.status == "ok" then store:save(key, r.data, true) end
			release()
			return
		end
		if r.status == "locked" then
			release()
			player:Kick("Your save is still open on another server. Please rejoin in a few minutes.")
			return
		elseif r.status == "error" then
			if not RunService:IsStudio() then
				release()
				player:Kick("Your save could not be loaded, so nothing was changed. Please rejoin.")
				return
			end
			unsaved = true -- Studio without API access: play, but do not save
		end
		raw = r.data
	else
		unsaved = true
	end
	local stats = Instance.new("Folder")
	stats.Name = "leaderstats"
	local values: { [string]: IntValue } = {}
	for _, n in { "Coins", "Mountains", "Best trick" } do
		local v = Instance.new("IntValue")
		v.Name, v.Parent, values[n] = n, stats, v
	end
	stats.Parent = player
	local s: Session = { who = player, slot = slot, profile = Progress.sanitize(raw), mountain = nil, dirty = true, key = if unsaved then "" else key, saving = false, board = values, ready = false, closed = false }
	sessions[player] = s
	relay:join(player, slot)
	remotes.Profile:FireClient(player, s.profile)
	board(s)
	if not actions:Travel(s, s.profile.last) then actions:Travel(s, Catalog.start) end
	if unsaved then remotes.Notice:FireClient(player, "save", "Studio has no data store access, so progress will not be saved. Turn on Studio access to API services in the game settings.") end
end

local function leave(player: Player)
	local s = sessions[player]
	for i, p in slots do if p == player then slots[i] = nil end end
	relay:leave(player)
	rate:forget(player)
	Runs.forget(player)
	if s then
		sessions[player] = nil
		remotes.Looks:FireAllClients({ { slot = s.slot } }, false)
		save(s, true)
	end
end

---------------------------------------------------------------- remotes
remotes.Ready.OnServerEvent:Connect(function(player: Player)
	if not rate:allow(player, "Ready", os.clock()) then return end
	local s = sessions[player]
	if s then remotes.Profile:FireClient(player, s.profile) end
	local rows = {}
	for _, o in sessions do table.insert(rows, lookRow(o)) end
	remotes.Looks:FireClient(player, rows, true)
end)
for _, name in Net.up do
	if name ~= "Ready" then
		remotes[name].OnServerEvent:Connect(function(player: Player, a: any, b: any)
			local s = sessions[player]
			if s and rate:allow(player, name, os.clock()) then actions[name](actions, s, a, b) end
		end)
	end
end
remotes.State.OnServerEvent:Connect(function(player: Player, data: any)
	local now = os.clock()
	if not sessions[player] or not rate:allow(player, "State", now) then return end
	local r = relay:receive(player, data, now)
	if r then Runs.sample(player, r.pos, r.air, r.crash, now) end
end)

---------------------------------------------------------------- loops
Players.PlayerAdded:Connect(join)
Players.PlayerRemoving:Connect(leave)
for _, p in Players:GetPlayers() do task.spawn(join, p) end

local clock = 0
RunService.Heartbeat:Connect(function(dt: number)
	clock += dt
	if clock < RELAY_EVERY then return end
	clock %= RELAY_EVERY
	local batches = relay:batches(os.clock())
	for player, s in sessions do
		local list = if s.mountain then batches[s.mountain] else nil
		if list then for _, b in list do remotes.Riders:FireClient(player, b) end end
	end
end)

task.spawn(function()
	while true do
		task.wait(AUTOSAVE)
		for _, s in sessions do
			task.spawn(save, s, false)
			task.wait(0.2) -- spread the writes
		end
	end
end)

game:BindToClose(function()
	for _, s in sessions do task.spawn(save, s, true) end
	task.wait(0.2)
	local stop = os.clock() + 25
	while writing > 0 and os.clock() < stop do task.wait(0.1) end -- also waits for players who just left
end)
