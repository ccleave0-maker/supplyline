--!strict
-- Keyboard, gamepad and touch through the Input Action System, read once a frame.
--
-- Ground: steer, tuck, brake, hold jump to load. Air: the same steering spins, tuck and brake flip, four grabs.
-- Named actions for menus: Map, Mountains, Shop, Settings, Retry, Back.
local Players = game:GetService("Players")
local ReplicatedStorage = game:GetService("ReplicatedStorage")
local UserInputService = game:GetService("UserInputService")
local GuiService = game:GetService("GuiService")

local Types = require(ReplicatedStorage:WaitForChild("Shared"):WaitForChild("Types"))
local UIFolder = script.Parent:WaitForChild("UI")
local Metrics = require(UIFolder:WaitForChild("Metrics"))
local Kit = require(UIFolder:WaitForChild("Kit"))

local Input = {}
local K = Enum.KeyCode
local actions: { [string]: any } = {}
local handlers: { [string]: { () -> () } } = {}
local ride: any, keys: any, pad: any, back: any -- the four contexts
local touchGui: any = nil
local touchButtons: { any } = {}
local steer = { id = nil :: any, x0 = 0, y0 = 0, x = 0, y = 0, radius = 60, knob = nil :: any }
local menuOpen, airborne, landedAt = false, false, 0
local started = false

local function action(context: any, name: string, kind: Enum.InputActionType, bindings: { { [string]: any } }): any
	local a = Kit.new("InputAction", { Name = name, Type = kind })
	for _, b in bindings do
		b.Parent = a
		Kit.new("InputBinding", b)
	end
	a.Parent = context
	actions[name] = a
	return a
end

local function fire(name: string)
	local list: { () -> () } = handlers[string.lower(name)] or {}
	for _, fn in list do task.spawn(fn) end
end

-- Menu actions by name, in any letter case.
function Input.on(name: string, fn: () -> ())
	local k = string.lower(name)
	handlers[k] = handlers[k] or {}
	table.insert(handlers[k], fn)
end

local function blocked(): boolean
	return menuOpen or GuiService.MenuIsOpen or UserInputService:GetFocusedTextBox() ~= nil
end

local function refresh()
	if not started then return end
	ride.Enabled = not menuOpen
	pad.Enabled = not menuOpen
	back.Enabled = menuOpen
	if touchGui then touchGui.Enabled = not menuOpen and UserInputService.PreferredInput == Enum.PreferredInput.Touch end
	if menuOpen then steer.id = nil; steer.x, steer.y = 0, 0 end
end
function Input.actions(): { [string]: any } return actions end
-- UI tells us when a window covers the game, so nobody steers through a menu.
function Input.setMenu(open: boolean) menuOpen = open; refresh() end
-- R is a grab in the air and "again" on the snow.
function Input.setAir(air: boolean)
	if airborne and not air then landedAt = os.clock() end
	airborne = air
end
function Input.isTouch(): boolean return UserInputService.PreferredInput == Enum.PreferredInput.Touch end
function Input.isPad(): boolean return UserInputService.PreferredInput == Enum.PreferredInput.Gamepad end

local function held(name: string): boolean return actions[name]:GetState() == true end
local function axis(name: string): Vector2
	local v = actions[name]:GetState()
	return if typeof(v) == "Vector2" then v else Vector2.zero
end

local REST: Types.InputState = { turn = 0, tuck = false, brake = false, jump = false, spin = 0, flip = 0, grab = 0, look = Vector2.zero }
function Input.read(): Types.InputState
	if not started or blocked() then return REST end
	local move, look = axis("Steer"), axis("Look")
	local x = math.clamp(move.X + steer.x, -1, 1)
	local flip = math.clamp(move.Y - steer.y, -1, 1)
	if math.abs(flip) < 0.35 then flip = 0 end
	local grab = 0
	for i = 1, 4 do
		if held("Grab" .. i) then grab = i; break end
	end
	-- W and S tuck and brake; a stick only steers, its triggers do the rest
	local typed = not Input.isPad() and steer.id == nil
	return {
		turn = x, spin = x, flip = flip, grab = grab, look = look, jump = held("Jump"),
		tuck = held("Tuck") or (typed and move.Y > 0.7), brake = held("Brake") or (typed and move.Y < -0.7),
	}
end

-- ---------------------------------------------------------------- thumbs
local function dropSteer()
	steer.id = nil; steer.x, steer.y = 0, 0
	if steer.knob then steer.knob.Position = UDim2.fromScale(0.5, 0.5) end
end
local function round(o: any, color: Color3, fade: number)
	Kit.new("UICorner", { CornerRadius = UDim.new(0.5, 0), Parent = o })
	Kit.new("UIStroke", { Color = color, Transparency = fade, ApplyStrokeMode = Enum.ApplyStrokeMode.Border, Parent = o })
end
local function buildTouch()
	local gui = touchGui
	if not gui then return end
	for _, b in touchButtons do b:Destroy() end
	table.clear(touchButtons); steer.knob = nil; dropSteer()
	local size = gui.AbsoluteSize
	if size.X < 2 then return end
	local m = Metrics.new(size.X, size.Y, true)
	local t = Metrics.touch(m)
	local area = Kit.new("TextButton", { Name = "Steer", Text = "", AutoButtonColor = false, Selectable = false, BackgroundTransparency = 1, Position = UDim2.fromOffset(t.pad.x, t.pad.y), Size = UDim2.fromOffset(t.pad.w, t.pad.h), Parent = gui })
	table.insert(touchButtons, area)
	local d = math.floor(math.min(t.pad.w, t.pad.h) * 0.92); steer.radius = d * 0.42
	local ring = Kit.new("Frame", { Name = "Ring", AnchorPoint = Vector2.new(0.5, 0.5), Position = UDim2.fromScale(0.5, 0.5), Size = UDim2.fromOffset(d, d), BackgroundColor3 = Kit.ink, BackgroundTransparency = 0.72, BorderSizePixel = 0, Parent = area })
	round(ring, Kit.white, 0.7)
	local knob = Kit.new("Frame", { Name = "Knob", AnchorPoint = Vector2.new(0.5, 0.5), Position = UDim2.fromScale(0.5, 0.5), Size = UDim2.fromOffset(d * 0.36, d * 0.36), BackgroundColor3 = Kit.white, BackgroundTransparency = 0.35, BorderSizePixel = 0, Parent = ring })
	round(knob, Kit.white, 1)
	steer.knob = knob
	area.InputBegan:Connect(function(i: InputObject)
		if i.UserInputType == Enum.UserInputType.Touch and steer.id == nil then steer.id = i; steer.x0, steer.y0 = i.Position.X, i.Position.Y end
	end)
	for _, b in { { "Jump", "JUMP", t.jump }, { "Tuck", "TUCK", t.tuck }, { "Brake", "BRAKE", t.brake }, { "Grab1", "GRAB", t.grabA }, { "Grab2", "GRAB 2", t.grabB } } :: { { any } } do
		local r = b[3]
		local o = Kit.new("TextButton", { Name = b[1], Text = "", AutoButtonColor = false, Selectable = false, BackgroundColor3 = Kit.ink, BackgroundTransparency = 0.55, BorderSizePixel = 0, Position = UDim2.fromOffset(r.x, r.y), Size = UDim2.fromOffset(r.w, r.h), Parent = gui })
		round(o, if b[1] == "Jump" then Kit.ice else Kit.white, 0.45)
		Kit.label(o, b[2], Metrics.rect(4, 0, r.w - 8, r.h), { size = m.small, font = Kit.medium, align = "center", fade = 0.1 })
		table.insert(touchButtons, o)
		local old = actions[b[1]]:FindFirstChild("TouchBinding")
		if old then old:Destroy() end
		Kit.new("InputBinding", { Name = "TouchBinding", UIButton = o, Parent = actions[b[1]] })
	end
end

function Input.init()
	if started then return end
	local player = Players.LocalPlayer
	pcall(function() -- no characters here, so the stock joystick and jump button would only be in the way
		player.DevTouchMovementMode = Enum.DevTouchMovementMode.Scriptable
		player.DevComputerMovementMode = Enum.DevComputerMovementMode.Scriptable
	end)
	pcall(function() GuiService.TouchControlsEnabled = false end)
	local folder = Kit.new("Folder", { Name = "Inputs" })
	ride = Kit.new("InputContext", { Name = "Ride", Priority = 1500, Parent = folder })
	keys = Kit.new("InputContext", { Name = "MenuKeys", Priority = 1400, Parent = folder })
	pad = Kit.new("InputContext", { Name = "MenuPad", Priority = 1400, Parent = folder })
	back = Kit.new("InputContext", { Name = "Back", Priority = 1600, Enabled = false, Parent = folder })
	local Bool, Two = Enum.InputActionType.Bool, Enum.InputActionType.Direction2D
	action(ride, "Steer", Two, { { Left = K.A, Right = K.D, Up = K.W, Down = K.S, ClampMagnitudeToOne = false }, { Left = K.Left, Right = K.Right, Up = K.Up, Down = K.Down, ClampMagnitudeToOne = false }, { KeyCode = K.Thumbstick1 } })
	action(ride, "Look", Two, { { KeyCode = K.Thumbstick2 }, { KeyCode = K.MouseDelta, PrimaryModifier = K.MouseRightButton, Scale = 0.02 } })
	action(ride, "Tuck", Bool, { { KeyCode = K.LeftShift }, { KeyCode = K.ButtonR2, PressedThreshold = 0.35, ReleasedThreshold = 0.2 } })
	action(ride, "Brake", Bool, { { KeyCode = K.LeftControl }, { KeyCode = K.ButtonL2, PressedThreshold = 0.35, ReleasedThreshold = 0.2 } })
	action(ride, "Jump", Bool, { { KeyCode = K.Space }, { KeyCode = K.ButtonA } })
	action(ride, "Grab1", Bool, { { KeyCode = K.Q }, { KeyCode = K.ButtonX } })
	action(ride, "Grab2", Bool, { { KeyCode = K.E }, { KeyCode = K.ButtonY } })
	action(ride, "Grab3", Bool, { { KeyCode = K.R }, { KeyCode = K.ButtonB } })
	action(ride, "Grab4", Bool, { { KeyCode = K.F }, { KeyCode = K.ButtonR1 } })
	action(keys, "Map", Bool, { { KeyCode = K.M } })
	action(keys, "Shop", Bool, { { KeyCode = K.B } })
	action(keys, "Mountains", Bool, { { KeyCode = K.N } })
	action(keys, "Settings", Bool, { { KeyCode = K.O } })
	action(keys, "Retry", Bool, { { KeyCode = K.R } })
	action(pad, "PadMap", Bool, { { KeyCode = K.DPadUp } })
	action(pad, "PadShop", Bool, { { KeyCode = K.DPadRight } })
	action(pad, "PadMountains", Bool, { { KeyCode = K.DPadLeft } })
	action(pad, "PadRetry", Bool, { { KeyCode = K.DPadDown } })
	action(back, "Back", Bool, { { KeyCode = K.ButtonB }, { KeyCode = K.Backspace } })
	folder.Parent = ReplicatedStorage
	local function open(n: string) if not GuiService.MenuIsOpen and UserInputService:GetFocusedTextBox() == nil then fire(n) end end
	for _, n in { "Map", "Shop", "Mountains", "Settings", "Back" } do actions[n].Pressed:Connect(function() open(n) end) end
	for _, n in { "Map", "Shop", "Mountains", "Retry" } do actions["Pad" .. n].Pressed:Connect(function() open(n) end) end
	actions.Retry.Pressed:Connect(function()
		if not blocked() and not airborne and os.clock() - landedAt > 0.35 then fire("Retry") end
	end)

	local playerGui = player:WaitForChild("PlayerGui")
	touchGui = Kit.new("ScreenGui", { Name = "SummitTouch", ResetOnSpawn = false, DisplayOrder = 12, ScreenInsets = Enum.ScreenInsets.CoreUISafeInsets, ZIndexBehavior = Enum.ZIndexBehavior.Sibling, Enabled = false, Parent = playerGui })
	touchGui:GetPropertyChangedSignal("AbsoluteSize"):Connect(buildTouch)
	buildTouch()
	UserInputService.InputChanged:Connect(function(i: InputObject)
		if steer.id == nil or i ~= steer.id then return end
		steer.x = math.clamp((i.Position.X - steer.x0) / steer.radius, -1, 1)
		steer.y = math.clamp((i.Position.Y - steer.y0) / steer.radius, -1, 1)
		if steer.knob then steer.knob.Position = UDim2.new(0.5, steer.x * steer.radius, 0.5, steer.y * steer.radius) end
	end)
	UserInputService.InputEnded:Connect(function(i: InputObject) if i == steer.id then dropSteer() end end)
	UserInputService.WindowFocusReleased:Connect(dropSteer)
	started = true
	UserInputService:GetPropertyChangedSignal("PreferredInput"):Connect(function() dropSteer(); refresh() end)
	refresh()
end

-- What to press, for the hint card on the current device.
function Input.hints(): { { string } }
	if Input.isTouch() then
		return { { "Left pad", "Steer. In the air: spin and flip" }, { "Jump", "Hold to load, let go to jump" }, { "Tuck, Brake", "Go faster, or skid to a stop" }, { "Grab", "Hold in the air for points" } }
	elseif Input.isPad() then
		return { { "Left stick", "Steer. In the air: spin and flip" }, { "A", "Hold to load, let go to jump" }, { "RT  LT", "Tuck, brake" }, { "X Y B RB", "Grabs in the air" }, { "D-pad", "Up trails, right gear, down try again" } }
	end
	return { { "A  D", "Steer. In the air: spin" }, { "W  S", "Tuck, brake. In the air: flip" }, { "Space", "Hold to load, let go to jump" }, { "Q E R F", "Grabs in the air" }, { "M  N  B", "Trails, mountains, gear" }, { "R", "Try the run again" } }
end

return Input
