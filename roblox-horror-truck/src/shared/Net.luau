--!strict
-- One table of remotes, created by the server before anything else runs.
local RS, RunService = game:GetService("ReplicatedStorage"), game:GetService("RunService")
local names = {
	RemoteEvent = { "Fx", "Action", "Shoot", "Party", "Drive", "Shop" }, -- Fx: server -> client events. The rest: client requests
	UnreliableRemoteEvent = { "Pose", "Ents", "Look" },
}
local folder: Instance
if RunService:IsServer() and not RS:FindFirstChild("Remotes") then
	folder = Instance.new("Folder")
	folder.Name = "Remotes"
	for class, list in names do
		for _, n in list do
			local r = Instance.new(class :: any) :: Instance
			r.Name = n
			r.Parent = folder
		end
	end
	folder.Parent = RS
else
	folder = RS:WaitForChild("Remotes")
end
return {
	Fx = folder:WaitForChild("Fx") :: RemoteEvent, Action = folder:WaitForChild("Action") :: RemoteEvent, Shoot = folder:WaitForChild("Shoot") :: RemoteEvent,
	Party = folder:WaitForChild("Party") :: RemoteEvent, Drive = folder:WaitForChild("Drive") :: RemoteEvent, Shop = folder:WaitForChild("Shop") :: RemoteEvent,
	Pose = folder:WaitForChild("Pose") :: UnreliableRemoteEvent, Ents = folder:WaitForChild("Ents") :: UnreliableRemoteEvent, Look = folder:WaitForChild("Look") :: UnreliableRemoteEvent,
}
