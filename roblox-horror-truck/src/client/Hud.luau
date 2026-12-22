--!strict
-- Everything drawn on the glass. Built in code, sized for phones first.
local Players, RS, UIS = game:GetService("Players"), game:GetService("ReplicatedStorage"), game:GetService("UserInputService")
local Shared = RS:WaitForChild("Shared")
local Config, State, Net, Day = require(Shared.Config), require(Shared.State), require(Shared.Net), require(Shared.Day)
local View, Interact, Guns, Creatures, Mood = require(script.Parent.View), require(script.Parent.Interact), require(script.Parent.Guns), require(script.Parent.Creatures), require(script.Parent.Mood)
local me = Players.LocalPlayer
local Hud = { grabbed = nil :: Player?, benchOpen = false, onScrap = nil :: (() -> ())?, sellsScrap = nil :: (() -> boolean)? }

local BONE, DIM, BLOOD, INK = Color3.fromRGB(226, 218, 200), Color3.fromRGB(150, 143, 130), Color3.fromRGB(176, 26, 22), Color3.fromRGB(10, 9, 9)
local HEAD, BODY = Font.fromEnum(Enum.Font.SpecialElite), Font.fromEnum(Enum.Font.RobotoCondensed)
Hud.BONE, Hud.DIM, Hud.BLOOD, Hud.INK, Hud.HEAD, Hud.BODY = BONE, DIM, BLOOD, INK, HEAD, BODY

local function make(class: string, parent: Instance?, props: { [string]: any }): any
	local i = Instance.new(class)
	if i:IsA("GuiObject") then i.BorderSizePixel = 0 end
	for k, v in props do (i :: any)[k] = v end
	i.Parent = parent
	return i
end
Hud.make = make
local function label(parent: Instance, text: string, size: number, props: { [string]: any }): TextLabel
	local p: { [string]: any } = { BackgroundTransparency = 1, Text = text, TextSize = size, TextColor3 = BONE, FontFace = BODY, Size = UDim2.fromOffset(10, size + 4), AutomaticSize = Enum.AutomaticSize.X, TextXAlignment = Enum.TextXAlignment.Left }
	for k, v in props do p[k] = v end
	return make("TextLabel", parent, p)
end
Hud.label = label

local gui: ScreenGui, over: ScreenGui
local touch = UIS.TouchEnabled and not UIS.KeyboardEnabled
Hud.touch = touch
local hpFill: Frame, stFill: Frame, wound: TextLabel, ammo: TextLabel, gunName: TextLabel, stock: TextLabel, road: TextLabel, fuelFill: Frame, fuelText: TextLabel, warn: TextLabel
local prompt: TextButton, promptText: TextLabel, promptFill: Frame, cross: Frame, boss: Frame, bossFill: Frame, notes: Frame, grab: Frame, grabText: TextLabel, grabFill: Frame, grabHint: TextLabel
local vign: { Frame } = {}
local black: Frame, line: TextLabel, dead: TextLabel, bench: Frame, benchList: ScrollingFrame, benchScrap: TextLabel
local touchBar: Frame, status: Frame, hit: Frame
local buttons: { [string]: TextButton } = {}
local dayText: TextLabel, dayLeft: TextLabel, sun: Frame, shade: Frame

local function bar(parent: Instance, pos: UDim2, size: UDim2, color: Color3): (Frame, Frame)
	local back = make("Frame", parent, { Position = pos, Size = size, BackgroundColor3 = Color3.new(0, 0, 0), BackgroundTransparency = 0.45 })
	local fill = make("Frame", back, { Size = UDim2.fromScale(1, 1), BackgroundColor3 = color })
	return back, fill
end

function Hud.build()
	if gui then return end
	local pg = me:WaitForChild("PlayerGui")
	over = make("ScreenGui", pg, { Name = "Over", ResetOnSpawn = false, IgnoreGuiInset = true, DisplayOrder = 20 })
	gui = make("ScreenGui", pg, { Name = "Hud", ResetOnSpawn = false, DisplayOrder = 5, Enabled = false, ScreenInsets = Enum.ScreenInsets.CoreUISafeInsets })
	-- edges stay darker than the middle, underneath the numbers so those stay easy to read
	local edges = make("ScreenGui", pg, { Name = "Edges", ResetOnSpawn = false, IgnoreGuiInset = true, DisplayOrder = 1 })
	for i, d in { { UDim2.fromScale(0, 0), UDim2.fromScale(0.28, 1), 0 }, { UDim2.fromScale(0.72, 0), UDim2.fromScale(0.28, 1), 180 }, { UDim2.fromScale(0, 0), UDim2.fromScale(1, 0.3), 90 }, { UDim2.fromScale(0, 0.7), UDim2.fromScale(1, 0.3), 270 } } do
		local f = make("Frame", edges, { Position = d[1], Size = d[2], BackgroundColor3 = Color3.new(0, 0, 0), ZIndex = 1 })
		make("UIGradient", f, { Rotation = d[3], Transparency = NumberSequence.new(0.35, 1) })
		vign[i] = f
	end
	black = make("Frame", over, { Size = UDim2.fromScale(1, 1), BackgroundColor3 = Color3.new(0, 0, 0), ZIndex = 5 })
	line = make("TextLabel", over, { AnchorPoint = Vector2.new(0.5, 0.5), Position = UDim2.fromScale(0.5, 0.5), Size = UDim2.new(0.86, 0, 0, 120), BackgroundTransparency = 1, TextColor3 = BONE, FontFace = HEAD, TextSize = 26, TextWrapped = true, Text = "", ZIndex = 6 })

	-- you
	local you = make("Frame", gui, { AnchorPoint = Vector2.new(0, 1), Position = if touch then UDim2.new(0, 14, 0, 74) else UDim2.new(0, 18, 1, -18), Size = UDim2.fromOffset(190, 34), BackgroundTransparency = 1 })
	local _, h = bar(you, UDim2.fromOffset(0, 18), UDim2.new(1, 0, 0, 9), BLOOD)
	hpFill = h
	local _, s = bar(you, UDim2.fromOffset(0, 30), UDim2.new(1, 0, 0, 3), DIM)
	stFill = s
	wound = label(you, "", 14, { TextColor3 = Color3.fromRGB(214, 70, 58) })
	-- gun and supplies
	local r = make("Frame", gui, { AnchorPoint = Vector2.new(1, 1), Position = if touch then UDim2.new(1, -16, 0, 96) else UDim2.new(1, -18, 1, -16), Size = UDim2.fromOffset(200, 66), BackgroundTransparency = 1 })
	local right = { AnchorPoint = Vector2.new(1, 0), TextXAlignment = Enum.TextXAlignment.Right }
	ammo = label(r, "", 28, { AnchorPoint = right.AnchorPoint, Position = UDim2.new(1, 0, 0, 16), TextXAlignment = right.TextXAlignment, FontFace = HEAD })
	gunName = label(r, "", 14, { AnchorPoint = right.AnchorPoint, Position = UDim2.new(1, 0, 0, 0), TextXAlignment = right.TextXAlignment, TextColor3 = DIM })
	stock = label(r, "", 15, { AnchorPoint = right.AnchorPoint, Position = UDim2.new(1, 0, 0, 48), TextXAlignment = right.TextXAlignment })
	-- the truck
	status = make("Frame", gui, { AnchorPoint = Vector2.new(0.5, 1), Position = UDim2.new(0.5, 0, 1, -14), Size = UDim2.fromOffset(230, 44), BackgroundTransparency = 1 })
	road = label(status, "", 15, { AnchorPoint = Vector2.new(0.5, 0), Position = UDim2.new(0.5, 0, 0, 0), TextXAlignment = Enum.TextXAlignment.Center })
	local _, f = bar(status, UDim2.fromOffset(40, 27), UDim2.new(1, -40, 0, 5), Color3.fromRGB(196, 140, 52))
	fuelFill = f
	fuelText = label(status, "FUEL", 13, { Position = UDim2.fromOffset(0, 20), TextColor3 = DIM })
	warn = label(status, "", 14, { AnchorPoint = Vector2.new(0.5, 1), Position = UDim2.new(0.5, 0, 0, -4), TextColor3 = Color3.fromRGB(224, 84, 62), TextXAlignment = Enum.TextXAlignment.Center })

	cross = make("Frame", gui, { AnchorPoint = Vector2.new(0.5, 0.5), Position = UDim2.fromScale(0.5, 0.5), Size = UDim2.fromOffset(4, 4), BackgroundColor3 = BONE, BackgroundTransparency = 0.35 })
	make("UICorner", cross, { CornerRadius = UDim.new(1, 0) })
	hit = make("Frame", gui, { AnchorPoint = Vector2.new(0.5, 0.5), Position = UDim2.fromScale(0.5, 0.5), Size = UDim2.fromOffset(18, 18), Rotation = 45, BackgroundTransparency = 1 })
	make("UIStroke", hit, { Color = BLOOD, Thickness = 2, Transparency = 1 })

	prompt = make("TextButton", gui, { AnchorPoint = Vector2.new(0.5, 0), Position = UDim2.new(0.5, 0, 0.62, 0), Size = UDim2.fromOffset(60, 44), AutomaticSize = Enum.AutomaticSize.X, BackgroundColor3 = INK, BackgroundTransparency = 0.3, Text = "", AutoButtonColor = false, Visible = false })
	make("UIPadding", prompt, { PaddingLeft = UDim.new(0, 16), PaddingRight = UDim.new(0, 16) })
	promptText = label(prompt, "", 18, { Position = UDim2.new(0, 0, 0.5, -11) })
	promptFill = make("Frame", prompt, { AnchorPoint = Vector2.new(0, 1), Position = UDim2.new(0, 0, 1, 0), Size = UDim2.new(0, 0, 0, 3), BackgroundColor3 = BLOOD })
	prompt.InputBegan:Connect(function(i) if i.UserInputType == Enum.UserInputType.Touch or i.UserInputType == Enum.UserInputType.MouseButton1 then Interact.press(true) end end)
	prompt.InputEnded:Connect(function(i) if i.UserInputType == Enum.UserInputType.Touch or i.UserInputType == Enum.UserInputType.MouseButton1 then Interact.press(false) end end)

	notes = make("Frame", gui, { AnchorPoint = Vector2.new(0.5, 0), Position = UDim2.new(0.5, 0, 0.72, 0), Size = UDim2.fromOffset(420, 80), BackgroundTransparency = 1 })
	make("UIListLayout", notes, { HorizontalAlignment = Enum.HorizontalAlignment.Center, Padding = UDim.new(0, 2) })

	-- the day: a small sun or moon, the number, and how long the light lasts
	local day = make("Frame", gui, { AnchorPoint = Vector2.new(0.5, 0), Position = UDim2.new(0.5, 0, 0, 6), Size = UDim2.fromOffset(150, 46), BackgroundTransparency = 1 })
	sun = make("Frame", day, { Position = UDim2.fromOffset(18, 5), Size = UDim2.fromOffset(18, 18), BackgroundColor3 = Color3.fromRGB(246, 196, 84), ClipsDescendants = true })
	make("UICorner", sun, { CornerRadius = UDim.new(1, 0) })
	shade = make("Frame", sun, { Position = UDim2.fromOffset(6, -3), Size = UDim2.fromOffset(18, 18), BackgroundColor3 = Color3.fromRGB(20, 22, 30), Visible = false })
	make("UICorner", shade, { CornerRadius = UDim.new(1, 0) })
	dayText = label(day, "", 24, { Position = UDim2.fromOffset(44, 0), FontFace = HEAD })
	dayLeft = label(day, "", 14, { AnchorPoint = Vector2.new(0.5, 0), Position = UDim2.new(0.5, 0, 0, 28), TextXAlignment = Enum.TextXAlignment.Center })
	for _, l in { dayText, dayLeft, road, stock, gunName, fuelText } do make("UIStroke", l, { Color = Color3.new(0, 0, 0), Transparency = 0.25, Thickness = 1.5 }) end -- readable against snow in the sun
	boss = make("Frame", gui, { AnchorPoint = Vector2.new(0.5, 0), Position = UDim2.new(0.5, 0, 0, 60), Size = UDim2.new(0.6, 0, 0, 40), BackgroundTransparency = 1, Visible = false })
	label(boss, "THE SKINWALKER", 18, { AnchorPoint = Vector2.new(0.5, 0), Position = UDim2.fromScale(0.5, 0), FontFace = HEAD, TextXAlignment = Enum.TextXAlignment.Center })
	local _, bf = bar(boss, UDim2.fromOffset(0, 24), UDim2.new(1, 0, 0, 12), BLOOD)
	bossFill = bf

	grab = make("Frame", gui, { AnchorPoint = Vector2.new(0.5, 0), Position = UDim2.fromScale(0.5, 0.2), Size = UDim2.fromOffset(330, 78), BackgroundTransparency = 1, Visible = false })
	grabText = label(grab, "", 30, { AnchorPoint = Vector2.new(0.5, 0), Position = UDim2.fromScale(0.5, 0), FontFace = HEAD, TextColor3 = Color3.fromRGB(230, 60, 48), TextXAlignment = Enum.TextXAlignment.Center })
	grabHint = label(grab, "", 17, { AnchorPoint = Vector2.new(0.5, 0), Position = UDim2.new(0.5, 0, 0, 38), TextXAlignment = Enum.TextXAlignment.Center })
	local _, gf = bar(grab, UDim2.fromOffset(0, 66), UDim2.new(1, 0, 0, 6), BLOOD)
	grabFill = gf

	dead = label(gui, "", 20, { AnchorPoint = Vector2.new(0.5, 0), Position = UDim2.fromScale(0.5, 0.22), FontFace = HEAD, TextXAlignment = Enum.TextXAlignment.Center, Visible = false })

	-- bench
	bench = make("Frame", gui, { AnchorPoint = Vector2.new(0.5, 0.5), Position = UDim2.fromScale(0.5, 0.5), Size = UDim2.new(0.92, 0, 0.86, 0), BackgroundColor3 = Color3.fromRGB(17, 15, 14), BackgroundTransparency = 0.06, Visible = false })
	make("UISizeConstraint", bench, { MaxSize = Vector2.new(560, 620) })
	make("UIStroke", bench, { Color = Color3.fromRGB(66, 56, 46), Thickness = 1 })
	label(bench, "Workbench", 26, { Position = UDim2.fromOffset(18, 12), FontFace = HEAD })
	benchScrap = label(bench, "", 18, { AnchorPoint = Vector2.new(1, 0), Position = UDim2.new(1, -66, 0, 16), TextXAlignment = Enum.TextXAlignment.Right, TextColor3 = Color3.fromRGB(214, 168, 90) })
	local close = make("TextButton", bench, { AnchorPoint = Vector2.new(1, 0), Position = UDim2.new(1, -6, 0, 4), Size = UDim2.fromOffset(48, 48), BackgroundTransparency = 1, Text = "×", TextSize = 34, TextColor3 = BONE, FontFace = BODY, Modal = true })
	close.Activated:Connect(function() Hud.bench(false) end)
	benchList = make("ScrollingFrame", bench, { Position = UDim2.fromOffset(12, 106), Size = UDim2.new(1, -24, 1, -118), BackgroundTransparency = 1, ScrollBarThickness = 4, CanvasSize = UDim2.new(), AutomaticCanvasSize = Enum.AutomaticSize.Y })
	make("UIListLayout", benchList, { Padding = UDim.new(0, 6), SortOrder = Enum.SortOrder.LayoutOrder })

	-- touch controls
	touchBar = make("Frame", gui, { Size = UDim2.fromScale(1, 1), BackgroundTransparency = 1, Visible = touch })
	local function round(id: string, text: string, x: number, y: number, size: number)
		local b = make("TextButton", touchBar, { AnchorPoint = Vector2.new(0.5, 0.5), Position = UDim2.new(1, x, 1, y), Size = UDim2.fromOffset(size, size), BackgroundColor3 = INK, BackgroundTransparency = 0.45, Text = text, TextColor3 = BONE, TextSize = if size > 60 then 18 else 14, FontFace = BODY, AutoButtonColor = false })
		make("UICorner", b, { CornerRadius = UDim.new(1, 0) })
		make("UIStroke", b, { Color = BONE, Transparency = 0.7, Thickness = 1, ApplyStrokeMode = Enum.ApplyStrokeMode.Border })
		buttons[id] = b
	end
	round("fire", "FIRE", -150, -130, 78)
	round("reload", "Reload", -72, -186, 52)
	round("swap", "Swap", -218, -186, 52)
	round("torch", "Light", -150, -210, 52)
	round("view", "View", -66, -214, 52)
	round("horn", "Horn", -132, -214, 52)
	round("high", "High", -198, -214, 52)
	round("back", "Behind", -66, -278, 52)
end
Hud.buttons = buttons
function Hud.root(): ScreenGui return over end
function Hud.show(on: boolean) gui.Enabled = on end

function Hud.fade(to: number, time: number) -- 0 clear, 1 black
	game:GetService("TweenService"):Create(black, TweenInfo.new(math.max(time, 0.01), Enum.EasingStyle.Sine), { BackgroundTransparency = 1 - to }):Play()
end
local lineToken = 0
function Hud.line(text: string, hold: number?, size: number?)
	lineToken += 1
	local mine = lineToken
	line.Text, line.TextSize = text, size or 26
	line.TextTransparency = 1
	local tw = game:GetService("TweenService")
	tw:Create(line, TweenInfo.new(0.8), { TextTransparency = 0 }):Play()
	if hold then
		task.delay(hold, function()
			if lineToken == mine then tw:Create(line, TweenInfo.new(1), { TextTransparency = 1 }):Play() end
		end)
	end
end
function Hud.note(text: string)
	local shown = {}
	for _, c in notes:GetChildren() do if c:IsA("TextLabel") then table.insert(shown, c) end end
	if #shown >= 3 then shown[1]:Destroy() end
	local n = label(notes, text, 18, { TextXAlignment = Enum.TextXAlignment.Center, ZIndex = 9 }) -- readable over the open bench too
	make("UIStroke", n, { Color = Color3.new(0, 0, 0), Transparency = 0.4, Thickness = 1.5 })
	task.delay(3.2, function() n:Destroy() end)
end
-- the same note, also when the game HUD is hidden (lobby) or the screen is black
local toastAt: TextLabel? = nil
function Hud.toast(text: string)
	if toastAt then toastAt:Destroy() end
	local n = label(over, text, 19, { AnchorPoint = Vector2.new(0.5, 0), Position = UDim2.fromScale(0.5, 0.11), TextXAlignment = Enum.TextXAlignment.Center, ZIndex = 9 })
	make("UIStroke", n, { Color = Color3.new(0, 0, 0), Transparency = 0.3, Thickness = 1.5 })
	toastAt = n
	task.delay(3.4, function() if toastAt == n then toastAt = nil end; n:Destroy() end)
end
local hitT = 0
function Hud.hit() hitT = 0.16 end

local rows: { [string]: { b: TextButton, cost: TextLabel, name: TextLabel } } = {}
local function rowState(r: any): (string, boolean)
	if r.once and State.has(r.id) then return "Built", false end
	if r.gun and table.find(Guns.owned(), r.id) then return "Owned", false end
	if r.id == "flashlight" and me:GetAttribute("Light") ~= nil or r.personal and me:GetAttribute(r.id) then return "Owned", false end
	if r.needs and not State.has(r.needs) then return if r.needs == "turret" then "Needs minigun" else "Needs trailer", false end
	return r.cost .. " scrap", State.num("Scrap") >= r.cost
end
local tab = "Supplies"
local tabs: { [string]: TextButton } = {}
local moreScrap: TextButton? = nil
local refreshBench: () -> ()
function refreshBench()
	for i, t in Config.Tabs do
		local b = tabs[t]
		if not b then
			b = make("TextButton", bench, { Position = UDim2.new((i - 1) / #Config.Tabs, if i == 1 then 12 else 4, 0, 54), Size = UDim2.new(1 / #Config.Tabs, if i == 1 or i == #Config.Tabs then -14 else -6, 0, 44), Text = t, TextSize = 16, FontFace = BODY, AutoButtonColor = true })
			b.Activated:Connect(function() tab = t; benchList.CanvasPosition = Vector2.zero; refreshBench() end)
			tabs[t] = b
		end
		b.BackgroundColor3 = if t == tab then Color3.fromRGB(74, 30, 24) else Color3.fromRGB(32, 28, 25)
		b.TextColor3 = if t == tab then BONE else DIM
	end
	benchScrap.Text = State.num("Scrap") .. " scrap"
	if not moreScrap then -- a quiet line at the end of Supplies
		local b = make("TextButton", benchList, { Size = UDim2.new(1, -6, 0, 44), BackgroundColor3 = Color3.fromRGB(24, 21, 19), Text = "Short on scrap? Open the shop", TextSize = 16, TextColor3 = DIM, FontFace = BODY, LayoutOrder = 999 })
		b.Activated:Connect(function() if Hud.onScrap then Hud.onScrap() end end)
		moreScrap = b
	end
	(moreScrap :: TextButton).Visible = tab == "Supplies" and Hud.sellsScrap ~= nil and Hud.sellsScrap()
	for i, r in Config.Recipes do
		local row = rows[r.id]
		if not row then
			local b = make("TextButton", benchList, { Size = UDim2.new(1, -6, 0, 56), BackgroundColor3 = Color3.fromRGB(32, 28, 25), Text = "", AutoButtonColor = true, LayoutOrder = i })
			local nm = label(b, r.name, 18, { Position = UDim2.fromOffset(12, 8) })
			label(b, r.desc, 14, { Position = UDim2.fromOffset(12, 30), TextColor3 = DIM })
			local cost = label(b, "", 17, { AnchorPoint = Vector2.new(1, 0.5), Position = UDim2.new(1, -12, 0.5, 0), TextXAlignment = Enum.TextXAlignment.Right })
			b.Activated:Connect(function() Net.Action:FireServer("craft", r.id) end)
			row = { b = b, cost = cost, name = nm }
			rows[r.id] = row
		end
		row.b.Visible = r.cat == tab
		if r.cat ~= tab then continue end
		local text, ok = rowState(r)
		row.cost.Text = text
		row.cost.TextColor3 = if ok then Color3.fromRGB(214, 168, 90) else DIM
		row.name.TextColor3 = if ok then BONE else DIM
	end
end
function Hud.bench(on: boolean)
	Hud.benchOpen = on
	bench.Visible = on
	Guns.busy = on
	if on then refreshBench() end
end
Interact.onBench = function() Hud.bench(true) end

function Hud.step(dt: number, stamina: number)
	if not gui.Enabled then return end
	local c = me.Character
	local h = c and c:FindFirstChildOfClass("Humanoid")
	local hp = if h then h.Health / h.MaxHealth else 0
	hpFill.Size = UDim2.fromScale(math.clamp(hp, 0, 1), 1)
	stFill.Size = UDim2.fromScale(math.clamp(stamina, 0, 1), 1)
	wound.Text = if me:GetAttribute("Wound") == 1 then "WOUNDED. It will not let go twice." else ""
	local g = Guns.current()
	local d = Config.Guns[g]
	local free = Guns.free()
	gunName.Text = if me:GetAttribute("Can") then "Fuel can" else d.name
	ammo.Text = if me:GetAttribute("Can") then "" elseif Guns.reloading() then "reloading" else Guns.mag() .. (if d.ammo == 0 then " / ∞" else " / " .. math.floor(State.num("Ammo") / d.ammo))
	stock.Text = (if State.num("Cans") > 0 then "Fuel cans " .. State.num("Cans") .. "    " else "") .. "Bandages " .. State.num("Bandages") .. "    Scrap " .. State.num("Scrap") .. "    Ammo " .. State.num("Ammo")
	local left = math.max(0, Config.ROUTE - View.pose.s) / Config.ROUTE * Config.KM
	local v = math.abs(View.pose.v)
	road.Text = (if v > 1 then math.floor(v * 1.45) .. " km/h   " else "") .. (if left >= 1 then string.format("%.0f km to the tunnel", left) elseif left > 0 then "The tunnel is ahead" elseif View.pose.s < Config.ROUTE + Config.Cave.exit then "In the mountain" else "Out the other side")
	local now = Day.now()
	dayText.Text = "DAY " .. now.n
	dayLeft.Text = string.format(if now.night then "Sunrise in %d:%02d" else "Night in %d:%02d", now.left // 60, now.left % 60)
	dayLeft.TextColor3 = if now.night or now.left < 60 then Color3.fromRGB(224, 104, 82) else BONE
	sun.BackgroundColor3 = if now.night then Color3.fromRGB(198, 208, 226) else Color3.fromRGB(246, 196, 84)
	shade.Visible = now.night
	for i, f in vign do f.BackgroundTransparency = Mood.light * (if i == 4 then 0.3 else 0.92) end -- the bottom stays shaded: the numbers sit there, over snow
	local fuel = State.num("Fuel") / math.max(1, State.num("Tank"))
	fuelFill.Size = UDim2.fromScale(math.clamp(fuel, 0, 1), 1)
	fuelText.TextColor3 = if fuel < 0.2 and os.clock() % 1 < 0.5 then BLOOD else DIM
	local door, glass = State.num("Door") / Config.Truck.door, State.num("Glass") / Config.Truck.glass
	warn.Text = if door <= 0 then "REAR DOOR GONE" elseif Creatures.mode == "rear" then "REAR DOOR " .. math.ceil(door * 100) .. "%"
		elseif glass <= 0 then "WINDSHIELD GONE" elseif Creatures.mode == "hood" then "WINDSHIELD " .. math.ceil(glass * 100) .. "%"
		elseif fuel <= 0 then "OUT OF FUEL" elseif State.get("RearOpen") then "Rear door is open" else ""
	cross.Visible = free or me:GetAttribute("Turret") == true
	hitT -= dt
	local stroke = hit:FindFirstChildOfClass("UIStroke")
	if stroke then stroke.Transparency = if hitT > 0 then 0 else 1 end
	-- prompt
	local text = if Hud.benchOpen or Interact.quiet then nil else Interact.text
	prompt.Visible = text ~= nil
	if text then
		promptText.Text = (if touch then "" elseif UIS:GetLastInputType() == Enum.UserInputType.Gamepad1 then "X   " else "E   ") .. text
		promptFill.Size = UDim2.new(if Interact.hold > 0 then math.clamp(Interact.progress / Interact.hold, 0, 1) else 0, 0, 0, 3)
	end
	-- boss
	local bh = State.get("BossHP")
	boss.Visible = bh ~= nil
	if bh then bossFill.Size = UDim2.fromScale(math.clamp(bh, 0, 1), 1) end
	-- grab
	local v2 = Hud.grabbed
	grab.Visible = v2 ~= nil and v2.Parent ~= nil and v2:GetAttribute("Grabbed") == true and Creatures.mode == "grab"
	if grab.Visible and v2 then
		grabText.Text = if v2 == me then "IT HAS YOU" else "IT HAS " .. string.upper(v2.DisplayName)
		grabHint.Text = if v2 == me then (if touch then "Tap FIRE to fight" else "Mash E to fight") else "Shoot it off"
		grabFill.Size = UDim2.fromScale(math.clamp(State.num("GrabT") / Config.Skin.grabTime, 0, 1), 1)
	end
	dead.Visible = me:GetAttribute("Alive") == false
	if dead.Visible then dead.Text = if State.num("Party") <= 1 then (if State.num("Bandages") > 0 then "Patching yourself up..." else "No bandages left.") elseif State.num("Bandages") > 0 then "You are down. A friend can bandage you." else "You are down. Your friends need a bandage from the bench." end
	if Hud.benchOpen then
		refreshBench()
		local r = c and c:FindFirstChild("HumanoidRootPart") :: BasePart?
		if not r or (r.Position - require(Shared.TruckSpec).benchPoint).Magnitude > 13 or me:GetAttribute("Grabbed") or hp <= 0 then Hud.bench(false) end
	end
	if touch then
		local drv = View.driving
		for _, id in { "view", "horn", "high", "back" } do buttons[id].Visible = drv end
		for _, id in { "reload", "swap" } do buttons[id].Visible = not drv and h ~= nil and (h.SeatPart == nil or true) end
		buttons.fire.Visible = not drv
		buttons.torch.Visible = not drv and me:GetAttribute("Light") ~= nil
	end
end
return Hud
