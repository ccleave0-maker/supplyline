--!strict
-- The guide in the lobby: a few short cards that open by themselves the first time, and again from the "How to play" button.
local Players, RS, GuiService, UIS = game:GetService("Players"), game:GetService("ReplicatedStorage"), game:GetService("GuiService"), game:GetService("UserInputService")
local Shared = RS:WaitForChild("Shared")
local Config, Net = require(Shared.Config), require(Shared.Net)
local Hud, Audio, Store = require(script.Parent.Hud), require(script.Parent.Audio), require(script.Parent.Store)
local Tutorial = { open = false, page = 1 }
local me = Players.LocalPlayer

local mins = Config.Day.length / 60
Tutorial.PAGES = {
	{ "Get in a truck", "Step on a square to host a truck. Pick friends, anyone or ride alone. You can also step on someone else's square to join them." },
	{ "Drive to the cave", "The road is " .. Config.KM .. " km long. Red flares mark houses: pull over, get out, take the fuel and scrap, then get back in." },
	{ "Build at the bench", "Spend scrap at the workbench in the trailer: guns, lights, armor, a minigun, a plow. Always keep a few bandages." },
	{ "Day and night", "A day lasts " .. mins .. " minutes. In daylight you only meet the eyes and the crawlers. At night the Skinwalker hunts you." },
	{ "Towns", "In each abandoned town someone is locked in the hotel. Find the key in one of the houses, free them, and they ride along and shoot." },
	{ "Friend down?", "Go to their body and hold the button to use a bandage. They get back up right there." },
	{ "The cave", "At the end you drive into its cave and the way out is blocked. Fight it there. Bring ammo." },
}
local card: Frame?, title: TextLabel, body: TextLabel, count: TextLabel, nextBtn: TextButton, backBtn: TextButton, again: TextButton
local asked = false

local function paint()
	local p = Tutorial.PAGES[Tutorial.page]
	title.Text, body.Text = p[1], p[2]
	count.Text = Tutorial.page .. " / " .. #Tutorial.PAGES
	nextBtn.Text = if Tutorial.page == #Tutorial.PAGES then "Got it" else "Next"
	backBtn.Text = if Tutorial.page == 1 then "Skip" else "Back"
end
function Tutorial.show(on: boolean)
	Tutorial.open = on
	if on then
		Tutorial.page = 1
		paint()
		if UIS:GetLastInputType() == Enum.UserInputType.Gamepad1 then GuiService.SelectedObject = nextBtn end
	else
		if GuiService.SelectedObject == nextBtn or GuiService.SelectedObject == backBtn then GuiService.SelectedObject = nil end
		Net.Shop:FireServer("seen")
	end
end
function Tutorial.next()
	Audio.play("click")
	if Tutorial.page == #Tutorial.PAGES then return Tutorial.show(false) end
	Tutorial.page += 1
	paint()
end
function Tutorial.back()
	Audio.play("click")
	if Tutorial.page == 1 then return Tutorial.show(false) end
	Tutorial.page -= 1
	paint()
end

local function build()
	local gui = Hud.make("ScreenGui", me:WaitForChild("PlayerGui"), { Name = "Guide", ResetOnSpawn = false, DisplayOrder = 22, ScreenInsets = Enum.ScreenInsets.CoreUISafeInsets })
	local c = Hud.make("Frame", gui, { AnchorPoint = Vector2.new(0.5, 0.5), Position = UDim2.fromScale(0.5, 0.42), Size = UDim2.new(0.92, 0, 0, 216), BackgroundColor3 = Color3.fromRGB(17, 15, 14), BackgroundTransparency = 0.05, Visible = false })
	Hud.make("UISizeConstraint", c, { MaxSize = Vector2.new(460, 216) })
	Hud.make("UIStroke", c, { Color = Color3.fromRGB(70, 58, 46), Thickness = 1 })
	title = Hud.label(c, "", 25, { Position = UDim2.fromOffset(20, 16), FontFace = Hud.HEAD })
	count = Hud.label(c, "", 16, { AnchorPoint = Vector2.new(1, 0), Position = UDim2.new(1, -20, 0, 21), TextXAlignment = Enum.TextXAlignment.Right, TextColor3 = Hud.DIM })
	body = Hud.make("TextLabel", c, { Position = UDim2.fromOffset(20, 56), Size = UDim2.new(1, -40, 0, 90), BackgroundTransparency = 1, Text = "", TextSize = 18, TextWrapped = true, TextColor3 = Hud.BONE, FontFace = Hud.BODY, TextXAlignment = Enum.TextXAlignment.Left, TextYAlignment = Enum.TextYAlignment.Top })
	local function button(pos: UDim2, color: Color3, f: () -> ()): TextButton
		local b = Hud.make("TextButton", c, { AnchorPoint = Vector2.new(0, 1), Position = pos, Size = UDim2.new(0.5, -25, 0, 46), BackgroundColor3 = color, Text = "", TextSize = 18, TextColor3 = Hud.BONE, FontFace = Hud.BODY })
		b.Activated:Connect(f)
		return b
	end
	backBtn = button(UDim2.new(0, 20, 1, -16), Color3.fromRGB(38, 33, 29), Tutorial.back)
	nextBtn = button(UDim2.new(0.5, 5, 1, -16), Hud.BLOOD, Tutorial.next)
	again = Hud.make("TextButton", gui, { AnchorPoint = Vector2.new(0, 0.5), Position = UDim2.new(0, 14, 0.42, 66), Size = UDim2.fromOffset(150, 46), BackgroundColor3 = Color3.fromRGB(17, 15, 14), BackgroundTransparency = 0.1, Text = "How to play", TextSize = 18, TextColor3 = Hud.BONE, FontFace = Hud.BODY, Visible = false })
	Hud.make("UIStroke", again, { Color = Hud.DIM, Transparency = 0.5, Thickness = 1, ApplyStrokeMode = Enum.ApplyStrokeMode.Border })
	again.Activated:Connect(function() Audio.play("click"); Store.show(false); Tutorial.show(true) end)
	card = c
end

-- busy: the panel of a truck is open, which needs the same room on a phone
function Tutorial.step(lobby: boolean, busy: boolean)
	if not card then build() end
	if lobby and not asked and me:GetAttribute("Saved") then
		asked = true
		if not table.find(string.split(me:GetAttribute("Owned") or "", ","), "tutorial") then Tutorial.show(true) end
	end
	local free = lobby and not busy and not Store.open;
	(card :: Frame).Visible = Tutorial.open and free
	again.Visible = lobby and not Tutorial.open and not Store.open
end
return Tutorial
