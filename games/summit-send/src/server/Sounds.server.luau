--!strict
-- Finds real recordings in Roblox's free sound library, so nothing has to be uploaded. A sound is used only when Roblox
-- endorses it or it was published by Roblox or its library partner; the clients play it once it has loaded.
local AssetService = game:GetService("AssetService")
local MarketplaceService = game:GetService("MarketplaceService")
local ReplicatedStorage = game:GetService("ReplicatedStorage")
local Library = require(ReplicatedStorage:WaitForChild("Shared"):WaitForChild("SoundLibrary"))

local picks = Instance.new("Folder")
picks.Name = "SoundPicks"
picks.Parent = ReplicatedStorage

local function patient(fn: () -> any): any -- the search allows few requests a minute
	for try = 1, 3 do
		local ok, result = pcall(fn)
		if ok then return result end
		task.wait(6 * try)
	end
	return nil
end

local function official(id: number, entry: any): boolean
	if entry.IsEndorsed == true then return true end
	local info = patient(function() return (MarketplaceService :: any):GetProductInfoAsync(id, Enum.InfoType.Asset) end)
	return info ~= nil and Library.publisher(info.Creator)
end

local function find(cue: Library.Cue): number?
	for _, words in cue.search do
		local params = Instance.new("AudioSearchParams")
		params.SearchKeyword, params.AudioSubType = words, Enum.AudioSubType.SoundEffect
		params.MinDuration, params.MaxDuration = cue.min, cue.max
		local pages = patient(function() return (AssetService :: any):SearchAudioAsync(params) end)
		local ranked = Library.rank(cue, if pages then pages:GetCurrentPage() else {})
		for i = 1, math.min(4, #ranked) do
			if official(ranked[i].id, ranked[i].entry) then return ranked[i].id end
		end
		task.wait(1)
	end
	return nil
end

for _, cue in Library.CUES do
	local ok, id = pcall(find, cue)
	if ok and id then
		picks:SetAttribute(cue.name, string.format("rbxassetid://%d", id))
		print(`[Summit Send] sound "{cue.name}": {id}`)
	end
end
