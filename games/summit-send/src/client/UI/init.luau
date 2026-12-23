--!strict
-- Every window of the game. One safe-area gui for what you touch, one full-screen gui for what lies behind it.
-- Layouts are rebuilt from scratch when the screen, the input device or the save changes; nothing here runs per frame but Hud.update.
local Players = game:GetService("Players")
local Lighting = game:GetService("Lighting")
local GuiService = game:GetService("GuiService")
local RunService = game:GetService("RunService")
local UserInputService = game:GetService("UserInputService")
local ReplicatedStorage = game:GetService("ReplicatedStorage")

local Types = require(ReplicatedStorage:WaitForChild("Shared"):WaitForChild("Types"))
local Input = require(script.Parent:WaitForChild("Input"))
local Metrics = require(script.Metrics)
local Kit = require(script.Kit)
local Model = require(script.Model)
local Hud = require(script.Hud)
local Loading = require(script.Loading)
local SCREENS: { [string]: any } = { Mountains = require(script.Mountains), Trails = require(script.Trails), Shop = require(script.Shop), Settings = require(script.Settings), Finish = require(script.Finish) }
local TABS = { { "Mountains", "Mountains" }, { "Trails", "Trails" }, { "Shop", "Gear" }, { "Settings", "Settings" } }
local rect = Metrics.rect

local UI = {}
local front: any, back: any, blur: any = nil, nil, nil
local m: Metrics.Metrics = Metrics.new(1280, 720, false)
local hud: any, menu: any, loader: any, hint: any = nil, nil, nil, nil
local screen: string? = nil
local hudOn, hinted, ready = false, false, false
local load = { on = false, id = nil :: string?, value = 0, fact = 1 }
local combo, free = 0, false -- free: skiing around, no run whose style a fall could cost
local spinner: any = nil
local scroll: { [string]: Vector2 } = {}

local ctx: any = { callbacks = nil, profile = nil, mountain = "", input = Input, memory = {}, settings = { quality = 3, volume = 0.75 }, result = nil, counted = false }

local function player(): any return Players.LocalPlayer end
local function mountain(): string
	local id = player():GetAttribute("Mountain")
	return if type(id) == "string" then id else load.id or ""
end

-- ---------------------------------------------------------------- menu window
local function setBlur(on: boolean)
	if not blur or blur.Parent ~= Lighting then blur = Kit.new("BlurEffect", { Name = "MenuBlur", Size = 0, Enabled = false, Parent = Lighting }) end
	if on then blur.Enabled = true end
	Kit.tween(blur, 0.3, { Size = if on then 20 else 0 })
	if not on then task.delay(0.35, function() if not screen and blur then blur.Enabled = false end end) end
end

local function clearMenu()
	if spinner then spinner:Disconnect(); spinner = nil end
	if menu then menu.front:Destroy(); menu.back:Destroy(); menu = nil end
end

local function scrollers(o: any, fn: (any) -> ())
	for _, d in o:GetDescendants() do if d:IsA("ScrollingFrame") then fn(d) end end
end

local function draw(fresh: boolean?)
	if not front or not screen then return end
	local focus: string? = nil
	if menu then
		local at = GuiService.SelectedObject
		if at and at:IsDescendantOf(menu.front) then focus = at.Name end
		if fresh then table.clear(scroll) else scrollers(menu.front, function(s) scroll[s.Name] = s.CanvasPosition end) end
	end
	clearMenu()
	ctx.mountain = mountain()
	local shade = Kit.frame(back, rect(0, 0, 1, 1), Kit.ink, if screen == "Finish" then 0.62 else 0.3); shade.Name = "MenuBack"; shade.Size = UDim2.fromScale(1, 1)
	local root = Kit.frame(front, rect(0, 0, m.w, m.h)); root.Name = "Menu"; root.Active = true
	root.SelectionGroup = true
	for _, side in { "Up", "Down", "Left", "Right" } do root["SelectionBehavior" .. side] = Enum.SelectionBehavior.Stop end
	menu = { front = root, back = shade }
	local page = SCREENS[screen :: string]
	local first: any
	if screen == "Finish" then
		first = page.build(ctx, root, m)
	else
		local s = Metrics.shell(m)
		Kit.label(root, page.title, s.title, { size = m.display, font = Kit.light, name = "Title" })
		local g = if m.phone then 4 else 8
		local tw = math.min(math.floor((s.tabs.w - g * (#TABS - 1)) / #TABS), math.floor(170 * m.k))
		for i, t in TABS do
			Kit.button(root, t[2], rect(s.tabs.x + (i - 1) * (tw + g), s.tabs.y, tw, s.tabs.h), { name = "Tab_" .. t[1], style = "tab", size = m.body, selected = t[1] == screen }, function() ctx.show(t[1]) end)
		end
		local c = s.coins
		local d = math.floor(m.title * 1.1)
		Kit.icon(root, "coin", rect(c.x + c.w - d, c.y + (c.h - d) / 2, d, d), Kit.gold)
		Kit.label(root, Kit.comma(ctx.coins()), rect(c.x, c.y, c.w - d - 6, c.h), { size = m.title, color = Kit.gold, align = "right", name = "Coins" })
		local close = Kit.button(root, "", s.close, { name = "Close", size = m.body }, function() ctx.callbacks.freeRide() end)
		Kit.icon(close, "close", rect(s.close.w * 0.3, s.close.h * 0.3, s.close.w * 0.4, s.close.h * 0.4), Kit.white)
		first = page.build(ctx, root, m, s.body)
	end
	-- a pad needs something to stand on; mouse and touch must not see the frame
	if Input.isPad() then
		local target = focus and root:FindFirstChild(focus, true) or first
		GuiService.SelectedObject = target
	end
end

local function dropMenu()
	screen = nil
	if front and GuiService.SelectedObject and menu and GuiService.SelectedObject:IsDescendantOf(menu.front) then GuiService.SelectedObject = nil end
	clearMenu()
end

-- ---------------------------------------------------------------- the ride display
local function dropHint()
	if hint then hint:Destroy(); hint = nil end
end
local function showHint()
	dropHint()
	if not hud then return end
	local mine = hud:hint(Input.hints(), dropHint)
	hint = mine
	mine:SetAttribute("Overlay", true)
	task.delay(14, function() if hint == mine then dropHint() end end)
end
local function drawHud()
	local again = hint ~= nil
	dropHint()
	if hud then hud.root:Destroy(); hud = nil end
	ctx.mountain = mountain()
	hud = Hud.new(front, m, ctx)
	hud.root.Visible = hudOn and screen == nil and not load.on
	if again then showHint() end
end
local function refreshHud()
	if hud then hud.root.Visible = hudOn and screen == nil and not load.on end
	Input.setMenu(screen ~= nil or load.on)
end

-- ---------------------------------------------------------------- everything, for the canvas we have now
local pending = false
local function relayout()
	pending = false
	if not front then return end
	local size = front.AbsoluteSize
	if size.X < 2 or size.Y < 2 then return end
	m = Metrics.new(size.X, size.Y, Input.isTouch())
	drawHud()
	if loader then loader.destroy(); loader = Loading.build(back, front, m, load.id, load.value, load.fact); loader.set(load.value) end
	draw()
	refreshHud()
end
local function later()
	if pending then return end
	pending = true
	task.defer(relayout)
end

-- ---------------------------------------------------------------- context the screens use
function ctx.coins(): number return if ctx.profile then ctx.profile.coins or 0 else 0 end
function ctx.rebuild(fresh: boolean?) draw(fresh) end
function ctx.show(name: string)
	if name == screen then return end
	UI.open(name)
end
function ctx.toggleMenu() if screen then ctx.callbacks.freeRide() else UI.open("Trails") end end
function ctx.travel(id: string) ctx.callbacks.travel(id) end
function ctx.keepScroll(s: any, start: Vector2) s.CanvasPosition = scroll[s.Name] or start end
function ctx.showHint() ctx.callbacks.freeRide(); showHint() end
function ctx.trailName(index: number?): string
	local list = Model.trails(mountain(), nil)
	return if index and list[index] then list[index].name else "Finish"
end
local assets: any = nil
function ctx.makeModel(name: string, tint: Color3?): any
	if assets == nil then
		local ok, r = pcall(function() local module: any = script.Parent:WaitForChild("Assets"); return require(module) end)
		assets = if ok then r else false
	end
	if not assets or not assets.has(name) then return nil end
	return assets.make(name, tint).model
end
function ctx.spin(look: (number) -> ())
	if spinner then spinner:Disconnect() end
	local a = 0.9
	spinner = RunService.Heartbeat:Connect(function(dt: number) a += dt * 0.6; look(a) end)
end

-- ---------------------------------------------------------------- public
function UI.init(callbacks: Types.UICallbacks)
	ctx.callbacks = callbacks
	local audio: any = nil
	Kit.clicked = function()
		if audio == nil then
			local ok, r = pcall(function() local module: any = script.Parent:WaitForChild("Audio"); return require(module) end)
			audio = if ok then r else false
		end
		if audio then audio.play("click") end
	end
	local gui = player():WaitForChild("PlayerGui")
	pcall(function() gui.ScreenOrientation = Enum.ScreenOrientation.LandscapeSensor end)
	local function screenGui(name: string, order: number, insets: Enum.ScreenInsets): any
		return Kit.new("ScreenGui", { Name = name, ResetOnSpawn = false, DisplayOrder = order, ScreenInsets = insets, ZIndexBehavior = Enum.ZIndexBehavior.Sibling, Parent = gui })
	end
	back = screenGui("SummitBack", 8, Enum.ScreenInsets.None)
	front = screenGui("SummitUI", 10, Enum.ScreenInsets.CoreUISafeInsets)
	-- the frame a gamepad moves around: one thin line
	local ring = Kit.new("Frame", { Name = "Focus", BackgroundTransparency = 1, Position = UDim2.fromOffset(-3, -3), Size = UDim2.new(1, 6, 1, 6) })
	Kit.new("UICorner", { CornerRadius = UDim.new(0, 8), Parent = ring }); Kit.new("UIStroke", { Color = Kit.ice, Thickness = 2, Parent = ring })
	gui.SelectionImageObject = ring
	ctx.settings.quality = if Input.isTouch() then 2 else 3
	front:GetPropertyChangedSignal("AbsoluteSize"):Connect(later)
	UserInputService:GetPropertyChangedSignal("PreferredInput"):Connect(later)
	Input.on("Back", function() if screen then ctx.callbacks.freeRide() end end)
	Input.on("Settings", function()
		if load.on then return end
		if screen then ctx.callbacks.freeRide() else UI.open("Settings") end
	end)
	relayout()
end

function UI.setProfile(p: any)
	ctx.profile = p
	if hud then hud:profile(p) end
	if screen and screen ~= "Finish" then draw() end
end

function UI.open(name: string)
	if not SCREENS[name] or not front then return end
	local was = screen
	screen = name
	table.clear(scroll)
	dropHint()
	if name ~= "Finish" then ctx.memory.item = nil end
	if was then clearMenu() end
	draw(true)
	if not was then setBlur(name ~= "Finish") elseif was == "Finish" then setBlur(true) end
	refreshHud()
end
function UI.close()
	if not screen then return end
	dropMenu(); setBlur(false); refreshHud()
end
function UI.isOpen(): boolean return screen ~= nil end

function UI.showHud(on: boolean)
	hudOn = on
	refreshHud()
	if on and not hinted then
		hinted = true
		local p = ctx.profile
		if not p or not p.stats or (p.stats.runs or 0) == 0 then showHint() end
	end
end

function UI.hud(state: Types.RideState, run: Types.RunInfo?, weather: string)
	Input.setAir(state.air)
	combo, free = state.combo, run ~= nil and run.mode == "free"
	if hud and hud.root.Visible then hud:update(state, run, weather, Model.ground(ctx.mountain).emin) end
end

function UI.event(kind: string, data: any)
	if not hud then return end
	if kind == "trick" then
		if (data.points or 0) > 0 then
			local text = "+" .. Kit.comma(data.points)
			if combo > 1 then text ..= string.format("   x%d", combo) end
			if data.clean then text ..= "   clean" end
			hud:pop(data.name or "Trick", text, if data.clean then Kit.ice else Kit.white)
		end
		dropHint()
	elseif kind == "crash" then hud:pop("Wipeout", if free then "Up you get" else "Style lost", Kit.warn)
	elseif kind == "rail" then hud:pop("Rail", "Hold it", Kit.mute)
	elseif kind == "gate" then
		if data and data.passed == false then hud:say("error", "Gate missed") end
	elseif kind == "notice" then hud:say(data.kind, data.text)
		if menu and screen ~= "Finish" then UI.toast(data.kind, data.text) end
	elseif kind == "result" then
		if data.ok == false then hud:say("error", data.reason or "That run did not count."); return end
		ctx.result, ctx.counted = data, false
		if screen == nil then UI.open("Finish") end
	end
end

-- Answers from the server while a menu covers the ride display.
local toasts = 0
function UI.toast(kind: string, text: string)
	toasts += 1
	local id = toasts
	local old = front:FindFirstChild("Toast")
	if old then old:Destroy() end
	local w, h = math.min(m.w - m.pad * 2, math.floor(460 * m.k)), m.tap
	local f = Kit.panel(front, rect((m.w - w) / 2, m.h - h - m.pad, w, h), 0.04); f.Name = "Toast"; f.ZIndex = 20; f:SetAttribute("Overlay", true)
	Kit.label(f, text, rect(14, 0, w - 28, h), { size = m.body, font = Kit.medium, align = "center", color = if kind == "error" then Kit.warn elseif kind == "coins" then Kit.gold else Kit.white })
	task.delay(2.6, function() if toasts == id and f.Parent then f:Destroy() end end)
end

function UI.loading(fraction: number, text: string)
	if not front then return end
	if fraction >= 1 then
		if loader then loader.destroy(); loader = nil end
		load.on = false
		drawHud(); refreshHud()
		if not ready then ready = true; ctx.callbacks.quality(ctx.settings.quality) end
		return
	end
	local id = if Model.known(text) then text else nil
	if not load.on or (id and id ~= load.id) then
		if loader then loader.destroy() end
		load.on, load.id, load.fact = true, id, 1
		loader = Loading.build(back, front, m, id, fraction, 1)
		refreshHud()
		local mine = loader
		task.spawn(function()
			while true do
				task.wait(5)
				if loader ~= mine then break end
				load.fact += 1; mine.fact(load.fact)
			end
		end)
	end
	load.value = fraction
	if loader then loader.set(fraction) end
end

return UI
