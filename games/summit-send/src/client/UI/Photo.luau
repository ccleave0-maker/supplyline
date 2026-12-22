--!strict
-- The satellite thumbnail of each mountain as an image any ImageLabel can show. Decoded once, kept for the session.
local AssetService = game:GetService("AssetService")
local ReplicatedStorage = game:GetService("ReplicatedStorage")
local Shared = ReplicatedStorage:WaitForChild("Shared")
local Index = require(Shared:WaitForChild("Generated"):WaitForChild("MountainIndex"))

local Photo = {}
local cache: { [string]: any } = {} -- { content, image }: the image is kept so its Content stays valid; false when this device cannot make images
local waiting: { [string]: { any } } = {}
local queue: { string } = {}

local function decode(id: string): any
	local m = Index.byId[id]
	if not m or not m.thumb then return false end
	local Codec = require(Shared:WaitForChild("Codec")) :: any
	local w, h, pixels = Codec.image(Codec.inflate({ m.thumb }))
	local image = AssetService:CreateEditableImage({ Size = Vector2.new(w, h) })
	if not image then return false end
	image:WritePixelsBuffer(Vector2.zero, Vector2.new(w, h), pixels)
	return { Content.fromObject(image), image }
end

-- Shows the photo in `label` as soon as it is ready; the label stays plain dark glass if images are off.
function Photo.apply(label: any, id: string)
	local have = cache[id]
	if have then label.ImageContent = have[1] end
	if have ~= nil then return end
	if waiting[id] then table.insert(waiting[id], label); return end
	waiting[id] = { label }
	table.insert(queue, id)
	if #queue > 1 then return end
	task.spawn(function() -- one picture a frame, so ten cards never cost a visible stutter
		while queue[1] do
			task.wait()
			local now = queue[1]
			local ok, content = pcall(decode, now)
			cache[now] = if ok then content else false
			if cache[now] then
				for _, l in waiting[now] do
					if l.Parent then l.ImageContent = cache[now][1] end
				end
			end
			waiting[now] = nil
			table.remove(queue, 1)
		end
	end)
end

return Photo
