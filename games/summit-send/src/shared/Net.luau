--!strict
-- Every remote in one place. The server creates them, clients wait for them.
--
-- Client -> server
--   Travel(mountainId)            ride another unlocked mountain
--   Buy(itemId) Equip(itemId) Upgrade(upgradeId) Unlock(mountainId)
--   RunStart(trailIndex, mode)    fired as the rider crosses the start line; mode "run" | "slalom" | "bigair"
--   RunFinish(clientSeconds)      fired as the rider crosses the finish line
--   RunCancel()
--   Trick(name, points)           a landed trick, in a run or free riding
--   Flake(trailIndex, flakeIndex) touched a golden flake
--   State(buffer)                 unreliable, Packet.encode of the rider, about 20 a second
-- Server -> client
--   Profile(profile)              whole profile after every change
--   Riders(buffer)                unreliable, repeated [u8 slot][u8 length][packet]; slot = Player:GetAttribute("Slot")
--   Looks(list, full)             {{slot, userId, name, mountain, look}}; full = replace everything you know; a row without look = gone
--   RunResult(result)             Progress.Reward plus time, trail and mode; result.ok = false carries result.reason
--   Notice(kind, text)            "coins" | "unlock" | "objective" | "error" | "save" | "travel" | "flake" | "trick"
local ReplicatedStorage = game:GetService("ReplicatedStorage")

export type Remotes = { [string]: any }

local Net = {}
Net.up = { "Travel", "Buy", "Equip", "Upgrade", "Unlock", "RunStart", "RunFinish", "RunCancel", "Trick", "Flake", "Ready" }
Net.down = { "Profile", "Looks", "RunResult", "Notice" }
Net.fast = { "State", "Riders" }

function Net.create(): Remotes
	local folder = Instance.new("Folder")
	folder.Name = "Remotes"
	local r: Remotes = {}
	for _, list in { Net.up, Net.down } do
		for _, n in list do
			local e = Instance.new("RemoteEvent")
			e.Name, e.Parent, r[n] = n, folder, e
		end
	end
	for _, n in Net.fast do
		local e = Instance.new("UnreliableRemoteEvent")
		e.Name, e.Parent, r[n] = n, folder, e
	end
	folder.Parent = ReplicatedStorage
	return r
end

local cached: Remotes? = nil
function Net.wait(): Remotes
	if cached then return cached end
	local folder = ReplicatedStorage:WaitForChild("Remotes")
	local r: Remotes = {}
	for _, list in { Net.up, Net.down, Net.fast } do
		for _, n in list do r[n] = folder:WaitForChild(n) end
	end
	cached = r
	return r
end

return Net
