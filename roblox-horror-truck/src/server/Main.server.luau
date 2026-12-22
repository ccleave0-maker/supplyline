--!strict
local Players, RS, RunService, TeleportService, Lighting = game:GetService("Players"), game:GetService("ReplicatedStorage"), game:GetService("RunService"), game:GetService("TeleportService"), game:GetService("Lighting")
local Shared = RS:WaitForChild("Shared")
local State = require(Shared.State)
require(Shared.Net)
Players.CharacterAutoLoads = false
workspace.FallenPartsDestroyHeight = -400
Lighting.ClockTime, Lighting.Brightness = 0, 0

local Lobby, Match, Shop = require(script.Parent.Lobby), require(script.Parent.Match), require(script.Parent.Shop)
Shop.start()
local reserved = game.PrivateServerId ~= "" and game.PrivateServerOwnerId == 0 and not RunService:IsStudio()

local function home()
	if reserved then
		for _ = 1, 3 do
			if pcall(function() TeleportService:TeleportAsync(game.PlaceId, Players:GetPlayers()) end) then return end
			task.wait(3)
		end
	else
		Match.stop()
		Lobby.start(function(members) Lobby.stop(); Match.begin(members, home) end)
	end
end

if reserved then
	-- this server is one truck. Wait for the party, then roll
	local want, first = 1, 0
	local function arrived(p: Player)
		if Match.active() then return Match.join(p) end
		local ok, data = pcall(function() return p:GetJoinData().TeleportData end)
		if ok and type(data) == "table" and type(data.n) == "number" then want = math.clamp(data.n, 1, 5) end
		if first == 0 then first = os.clock() end
	end
	Players.PlayerAdded:Connect(arrived)
	for _, p in Players:GetPlayers() do arrived(p) end
	while first == 0 or (#Players:GetPlayers() < want and os.clock() - first < 25) do task.wait(0.5) end
	Match.begin(Players:GetPlayers(), home)
else
	Players.PlayerAdded:Connect(function(p)
		if State.get("Phase") == "lobby" then Lobby.spawn(p) end
	end)
	home()
end
