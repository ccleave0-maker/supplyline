--!strict
-- Trail data of every mountain, read from the packs in ServerStorage the first time somebody goes there.
local HttpService = game:GetService("HttpService")
local ReplicatedStorage = game:GetService("ReplicatedStorage")
local Shared = ReplicatedStorage:WaitForChild("Shared")
local Field = require(Shared:WaitForChild("Field"))
local Layout = require(Shared:WaitForChild("Layout"))
local Types = require(Shared:WaitForChild("Types"))

export type Mountain = { meta: Types.MountainMeta, layout: Layout.Layout }
local Mountains = {}
local cache: { [string]: Mountain } = {}

function Mountains.get(id: string, packs: Instance): Mountain?
	if cache[id] then return cache[id] end
	local pack = packs:FindFirstChild(id)
	local meta = pack and pack:FindFirstChild("meta")
	if not meta then return nil end
	local m = Field.meta(HttpService:JSONDecode((meta :: StringValue).Value))
	cache[id] = { meta = m, layout = Layout.build(m) }
	return cache[id]
end
return Mountains
