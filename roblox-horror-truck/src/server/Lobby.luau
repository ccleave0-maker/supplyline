--!strict
-- Five squares. Step on an empty one and you host it: pick who can join and how many, then the countdown runs.
local Players, RS, TeleportService, RunService = game:GetService("Players"), game:GetService("ReplicatedStorage"), game:GetService("TeleportService"), game:GetService("RunService")
local HttpService = game:GetService("HttpService")
local Shared = RS:WaitForChild("Shared")
local Config, State, Net, LobbySpec = require(Shared.Config), require(Shared.State), require(Shared.Net), require(Shared.LobbySpec)
local Save, Shop = require(script.Parent.Save), require(script.Parent.Shop)
local Lobby = {}

type Pad = { host: Player?, mode: string, size: number, members: { Player }, at: number, open: boolean, busy: boolean }
local pads: { Pad } = {}
local launch: ({ Player }) -> ()
local on = false

local function publish(i: number)
	local p = pads[i]
	local names = {}
	for _, m in p.members do table.insert(names, m.DisplayName) end
	State.inst:SetAttribute("Pad" .. i, HttpService:JSONEncode({
		host = if p.host then p.host.UserId else 0, hostName = if p.host then p.host.DisplayName else "", mode = p.mode, size = p.size,
		names = names, open = p.open, left = if p.open then math.max(0, math.ceil(p.at - os.clock())) else -1, busy = p.busy,
	}))
end
local function clear(i: number)
	pads[i] = { host = nil, mode = "friends", size = Config.MAX_PARTY, members = {}, at = 0, open = false, busy = false }
	publish(i)
end

local function padUnder(p: Player): number?
	local c = p.Character
	local r = c and c:FindFirstChild("HumanoidRootPart") :: BasePart?
	if not r then return nil end
	for i, at in LobbySpec.pads do
		local d = r.Position - at
		if math.abs(d.X) < 6.4 and math.abs(d.Z) < 6.4 and math.abs(d.Y) < 9 then return i end
	end
	return nil
end

local function mayJoin(pad: Pad, p: Player): (boolean, string)
	if not pad.open then return false, "The host is still choosing" end
	if #pad.members >= pad.size then return false, "This truck is full" end
	if pad.mode == "solo" then return false, "This one is riding alone" end
	if pad.mode == "friends" and pad.host then
		local ok, friends = pcall(function() return (pad.host :: Player):IsFriendsWithAsync(p.UserId) end)
		if not (ok and friends) then return false, "Friends of the host only" end
	end
	return true, ""
end

-- live game: a private server just for this truck. Studio or failure: play right here
local function send(members: { Player })
	for _, p in members do Net.Fx:FireClient(p, "launch") end
	task.wait(1.6)
	Save.settle(4) -- whatever they just bought has to be stored before the next server reads it
	if RunService:IsStudio() or game.PlaceId == 0 then return launch(members) end
	local opts = Instance.new("TeleportOptions")
	opts.ReservedServerId = HttpService:GenerateGUID(false)
	opts:SetTeleportData({ n = #members })
	for try = 1, 3 do
		local ok, err = pcall(function() TeleportService:TeleportAsync(game.PlaceId, members, opts) end)
		if ok then return end
		warn("teleport try", try, err)
		task.wait(2 * try)
	end
	for _, p in members do Net.Fx:FireClient(p, "note", "Could not open the road. Step off and try again.") end
	for _, p in members do Net.Fx:FireClient(p, "launchfailed") end
end

-- VIPs carry a gold tag over their head in the lobby
local function tag(p: Player)
	local head = p.Character and p.Character:FindFirstChild("Head")
	if not on or not head or not Shop.has(p, "vip") or head:FindFirstChild("Vip") then return end
	local b = Instance.new("BillboardGui")
	b.Name, b.Size, b.StudsOffset, b.MaxDistance, b.LightInfluence = "Vip", UDim2.fromScale(2.4, 0.9), Vector3.new(0, 2.6, 0), 70, 0
	local l = Instance.new("TextLabel")
	l.BackgroundTransparency, l.Size, l.TextScaled, l.Text, l.TextColor3 = 1, UDim2.fromScale(1, 1), true, "VIP", Color3.fromRGB(232, 184, 72)
	l.FontFace = Font.fromEnum(Enum.Font.SpecialElite)
	l.Parent = b
	b.Parent = head
end

local function spawnLobby(p: Player)
	pcall(function() p:LoadCharacterAsync() end)
	local c = p.Character
	if c then
		task.defer(tag, p)
		c:PivotTo(CFrame.new(LobbySpec.spawn + Vector3.new(math.random(-10, 10), 0, math.random(-4, 4))) * CFrame.Angles(0, LobbySpec.face, 0))
		local h = c:FindFirstChildOfClass("Humanoid")
		if h then h.Died:Once(function() task.wait(3); if on and p.Parent then spawnLobby(p) end end) end
	end
end
Lobby.spawn = spawnLobby

function Lobby.start(onLaunch: ({ Player }) -> ())
	launch = onLaunch
	on = true
	Shop.lobby = tag
	State.set("Dawn", nil) -- the lobby is always at night
	State.set("Phase", "lobby")
	if not workspace:FindFirstChild("LobbyBase") then
		local f = Instance.new("Folder")
		f.Name = "LobbyBase"
		for _, b in LobbySpec.solids do
			local p = Instance.new("Part")
			p.Anchored, p.Transparency, p.CFrame, p.Size, p.CastShadow = true, 1, b[1], b[2], false
			p.Parent = f
		end
		f.Parent = workspace
	end
	for i = 1, #LobbySpec.pads do clear(i) end
	for _, p in Players:GetPlayers() do task.spawn(spawnLobby, p) end
end

function Lobby.stop() on = false; Shop.lobby = nil end

local denied: { [Player]: number } = {}
local joining: { [Player]: boolean } = {}
Players.PlayerRemoving:Connect(function(p) denied[p], joining[p] = nil, nil end)

Net.Party.OnServerEvent:Connect(function(p, what, mode, size)
	if not on then return end
	for i, pad in pads do
		if pad.host == p and not pad.busy then
			if what == "open" and not pad.open and (mode == "friends" or mode == "anyone" or mode == "solo") and type(size) == "number" and size == size then
				pad.mode = mode
				pad.size = if mode == "solo" then 1 else math.clamp(math.floor(size), 1, Config.MAX_PARTY)
				pad.open = true
				pad.at = os.clock() + (if pad.size == 1 then 4 else Config.LOBBY_COUNTDOWN)
			elseif what == "go" and pad.open then
				pad.at = math.min(pad.at, os.clock() + 3)
			end
			publish(i)
		end
	end
end)

task.spawn(function()
	while true do
		task.wait(0.25)
		if not on then continue end
		local under: { [Player]: number } = {}
		for _, p in Players:GetPlayers() do
			local i = padUnder(p)
			if i then under[p] = i end
		end
		for i, pad in pads do
			if pad.busy then continue end
			for k = #pad.members, 1, -1 do
				if under[pad.members[k]] ~= i then table.remove(pad.members, k) end
			end
			if pad.host and not table.find(pad.members, pad.host) then
				clear(i) -- the host walked away
				continue
			end
			if pad.open and os.clock() >= pad.at and #pad.members > 0 then
				pad.busy = true
				publish(i)
				local go = table.clone(pad.members)
				task.spawn(function()
					send(go)
					task.wait(6)
					clear(i)
				end)
			end
			publish(i)
		end
		for p, i in under do
			local pad = pads[i]
			if pad.busy or table.find(pad.members, p) then continue end
			if not pad.host then
				pad.host = p
				table.insert(pad.members, p)
				Net.Fx:FireClient(p, "host", i)
				publish(i)
			elseif os.clock() > (denied[p] or 0) and not joining[p] then
				joining[p] = true
				task.spawn(function()
					local ok, why = mayJoin(pad, p)
					joining[p] = nil
					if ok and #pad.members < pad.size and not pad.busy and pads[i] == pad then
						if not table.find(pad.members, p) then table.insert(pad.members, p) end
						publish(i)
					elseif not ok then
						denied[p] = os.clock() + 2.5
						Net.Fx:FireClient(p, "note", why)
					end
				end)
			end
		end
	end
end)

return Lobby
