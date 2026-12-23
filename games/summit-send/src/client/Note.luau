--!strict
-- One note on screen when Roblox refuses the detailed models: what to switch on, and the engine's own words for whoever helps.
local Players = game:GetService("Players")
local Note = {}

-- What to say. `saved` = the place lives on Roblox (it has an id) rather than being a file on this computer. Pure.
function Note.text(reason: string, saved: boolean): (string, string)
	local fix = if saved
		then "To turn them on: in Studio open File > Experience Settings > Security, switch on \"Allow Mesh / Image APIs\", save, then press Play again."
		else "Roblox turned them down on this computer. Send a picture of this note so it can be fixed."
	return "Simple graphics are on: Roblox is blocking this game's detailed models", fix .. "\nReason from Roblox: " .. string.sub(string.gsub(reason, "%s+", " "), 1, 170)
end

function Note.show(reason: string)
	local player = Players.LocalPlayer
	if not player then return end
	local title, body = Note.text(reason, game.PlaceId ~= 0)
	local gui = Instance.new("ScreenGui")
	gui.Name, gui.ResetOnSpawn, gui.DisplayOrder = "ModelNote", false, 60
	local box = Instance.new("Frame")
	box.AnchorPoint, box.Position, box.Size = Vector2.new(0.5, 0), UDim2.new(0.5, 0, 0, 8), UDim2.new(0.92, 0, 0, 0)
	box.AutomaticSize, box.BackgroundColor3, box.BorderSizePixel = Enum.AutomaticSize.Y, Color3.fromRGB(250, 244, 226), 0
	local limit = Instance.new("UISizeConstraint")
	limit.MaxSize = Vector2.new(640, math.huge)
	limit.Parent = box
	local corner = Instance.new("UICorner")
	corner.CornerRadius = UDim.new(0, 8)
	corner.Parent = box
	local pad = Instance.new("UIPadding")
	pad.PaddingTop, pad.PaddingBottom, pad.PaddingLeft, pad.PaddingRight = UDim.new(0, 12), UDim.new(0, 12), UDim.new(0, 16), UDim.new(0, 16)
	pad.Parent = box
	local list = Instance.new("UIListLayout")
	list.Padding, list.SortOrder = UDim.new(0, 6), Enum.SortOrder.LayoutOrder
	list.Parent = box
	for i, t in { title, body } do
		local l = Instance.new("TextLabel")
		l.LayoutOrder, l.Size, l.AutomaticSize = i, UDim2.fromScale(1, 0), Enum.AutomaticSize.Y
		l.BackgroundTransparency, l.TextWrapped, l.TextXAlignment = 1, true, Enum.TextXAlignment.Left
		l.TextColor3, l.TextSize, l.Text = Color3.fromRGB(52, 40, 12), if i == 1 then 18 else 15, t
		l.Font = if i == 1 then Enum.Font.GothamBold else Enum.Font.Gotham
		l.Parent = box
	end
	local ok = Instance.new("TextButton")
	ok.LayoutOrder, ok.Size, ok.Text, ok.TextSize, ok.Font = 3, UDim2.fromOffset(120, 44), "Got it", 16, Enum.Font.GothamBold
	ok.BackgroundColor3, ok.TextColor3, ok.BorderSizePixel = Color3.fromRGB(52, 40, 12), Color3.fromRGB(250, 244, 226), 0
	corner:Clone().Parent = ok
	ok.Activated:Connect(function() gui:Destroy() end)
	ok.Parent = box
	box.Parent = gui
	gui.Parent = player:WaitForChild("PlayerGui")
end

return Note
