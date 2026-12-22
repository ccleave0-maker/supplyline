--!strict
-- The lobby: a dead gas station, a parked truck, five squares, and the panel that sets up a run.
local Players, RS, HttpService = game:GetService("Players"), game:GetService("ReplicatedStorage"), game:GetService("HttpService")
local Shared = RS:WaitForChild("Shared")
local State, Net, Spec, Config = require(Shared.State), require(Shared.Net), require(Shared.LobbySpec), require(Shared.Config)
local MeshLib, Hud, Audio = require(script.Parent.MeshLib), require(script.Parent.Hud), require(script.Parent.Audio)
local LobbyView = { on = false, busy = false }
local me = Players.LocalPlayer
local folder: Folder?
local panel: Frame, title: TextLabel, count: TextLabel, goBtn: TextButton, setup: Frame, info: TextLabel
local modeBtns: { [string]: TextButton } = {}
local sizeBtns: { TextButton } = {}
local mode, size = "friends", Config.MAX_PARTY
local cab: BasePart?, cabPaint = nil, ""
local signs: { { title: TextLabel, sub: TextLabel, light: PointLight } } = {}
local lamps: { PointLight } = {}
local MODES = { friends = "Friends only", anyone = "Anyone", solo = "Ride alone" }

local function light(cf: CFrame, range: number, power: number, color: Color3): PointLight
	local p = Instance.new("Part")
	p.Anchored, p.CanCollide, p.CanQuery, p.Transparency, p.Size, p.CFrame = true, false, false, 1, Vector3.one * 0.2, cf
	p.Parent = folder
	local l = Instance.new("PointLight")
	l.Range, l.Brightness, l.Color = range, power, color
	l.Parent = p
	return l
end

function LobbyView.build()
	if folder then return end
	local f = Instance.new("Folder")
	f.Name = "LobbyMeshes"
	f.Parent = workspace
	folder = f
	for k = -3, 3 do
		MeshLib.new("ground_" .. k % 2, CFrame.new(0, 0, Spec.Z0 + k * 64), f)
		MeshLib.new("lot", CFrame.new(0, 0.05, Spec.Z0 + k * 64), f)
	end
	MeshLib.new("station_ext", Spec.station, f)
	MeshLib.new("station_int", Spec.station, f)
	cab, cabPaint = nil, ""
	for _, n in { "truck_glass", "truck_lens", "trailer_box" } do MeshLib.new(n, Spec.truck, f) end
	MeshLib.new("door_rear", Spec.truck * CFrame.new(0, 8.5, 40), f)
	for _, z in { -20.4, -1.4, 3.0, 31.5, 35.8 } do
		for side = -1, 1, 2 do MeshLib.new("truck_wheel", Spec.truck * CFrame.new(side * 3.95, 1.95, z) * CFrame.Angles(0, if side < 0 then math.pi else 0, 0), f) end
	end
	local rng = Random.new(9)
	for i = 1, 70 do
		local a = rng:NextNumber(0, 6.283)
		local d = rng:NextNumber(92, 165)
		MeshLib.new("pine_" .. i % 3 .. "_far", CFrame.new(math.cos(a) * d, -0.4, Spec.Z0 + math.sin(a) * d) * CFrame.Angles(0, a * 7, 0), f)
	end
	for _, x in { -25.5, 25.5 } do
		MeshLib.new("streetlamp", CFrame.new(x, 0, Spec.Z0 + 18) * CFrame.Angles(0, 0, 0), f)
		table.insert(lamps, light(CFrame.new(x, 20, Spec.Z0 + 12), 60, 1.8, Color3.fromRGB(255, 176, 96)))
	end
	-- the shop: a golden chest on the step, a lamp over it, a sign
	MeshLib.new("chest_gold_open", CFrame.new(Spec.shop + Vector3.new(0, 0.1, -3)), f)
	light(CFrame.new(Spec.shop + Vector3.new(0, 8, 0)), 22, 1.6, Color3.fromRGB(255, 196, 100))
	do
		local post = Instance.new("Part")
		post.Anchored, post.CanCollide, post.CanQuery, post.Transparency, post.Size, post.CFrame = true, false, false, 1, Vector3.one, CFrame.new(Spec.shop + Vector3.new(0, 6.4, -2))
		post.Parent = f
		local bb = Hud.make("BillboardGui", post, { Size = UDim2.new(9, 0, 3.2, 0), LightInfluence = 0, MaxDistance = 130 })
		Hud.make("TextLabel", bb, { Size = UDim2.fromScale(1, 0.62), BackgroundTransparency = 1, TextScaled = true, TextColor3 = Color3.fromRGB(232, 184, 72), FontFace = Hud.HEAD, Text = "SHOP" })
		Hud.make("TextLabel", bb, { Position = UDim2.fromScale(0, 0.64), Size = UDim2.fromScale(1, 0.34), BackgroundTransparency = 1, TextScaled = true, TextColor3 = Hud.DIM, FontFace = Hud.BODY, Text = "Spend your coins" })
	end
	light(Spec.station * CFrame.new(0, 7, 2), 30, 0.8, Color3.fromRGB(150, 190, 170))
	for i, at in Spec.pads do
		MeshLib.new("pad", CFrame.new(at), f)
		local post = Instance.new("Part")
		post.Anchored, post.CanCollide, post.CanQuery, post.Transparency, post.Size, post.CFrame = true, false, false, 1, Vector3.one, CFrame.new(at + Vector3.new(0, 8.6, 0))
		post.Parent = f
		local bb = Hud.make("BillboardGui", post, { Size = UDim2.new(11, 0, 3.6, 0), LightInfluence = 0, MaxDistance = 130 })
		local t = Hud.make("TextLabel", bb, { Size = UDim2.fromScale(1, 0.58), BackgroundTransparency = 1, TextScaled = true, TextColor3 = Hud.BONE, FontFace = Hud.HEAD, Text = "Empty truck" })
		local s = Hud.make("TextLabel", bb, { Position = UDim2.fromScale(0, 0.6), Size = UDim2.fromScale(1, 0.36), BackgroundTransparency = 1, TextScaled = true, TextColor3 = Hud.DIM, FontFace = Hud.BODY, Text = "Step on to host" })
		signs[i] = { title = t, sub = s, light = light(CFrame.new(at + Vector3.new(0, 3, 0)), 15, 0.9, Color3.fromRGB(190, 40, 30)) }
	end

	panel = Hud.make("Frame", Hud.root(), { AnchorPoint = Vector2.new(0.5, 1), Position = UDim2.new(0.5, 0, 1, -24), Size = UDim2.new(0.94, 0, 0, 232), BackgroundColor3 = Color3.fromRGB(15, 13, 12), BackgroundTransparency = 0.1, Visible = false, ZIndex = 4 })
	Hud.make("UISizeConstraint", panel, { MaxSize = Vector2.new(470, 232) })
	Hud.make("UIStroke", panel, { Color = Color3.fromRGB(70, 58, 46), Thickness = 1 })
	title = Hud.label(panel, "", 22, { Position = UDim2.fromOffset(18, 12), FontFace = Hud.HEAD, ZIndex = 5 })
	count = Hud.label(panel, "", 22, { AnchorPoint = Vector2.new(1, 0), Position = UDim2.new(1, -18, 0, 12), TextXAlignment = Enum.TextXAlignment.Right, FontFace = Hud.HEAD, ZIndex = 5 })
	info = Hud.label(panel, "", 17, { Position = UDim2.fromOffset(18, 50), Size = UDim2.new(1, -36, 0, 100), AutomaticSize = Enum.AutomaticSize.None, TextWrapped = true, TextYAlignment = Enum.TextYAlignment.Top, ZIndex = 5 })
	setup = Hud.make("Frame", panel, { Position = UDim2.fromOffset(18, 48), Size = UDim2.new(1, -36, 0, 118), BackgroundTransparency = 1, ZIndex = 5 })
	local function button(parent: Instance, text: string, pos: UDim2, sz: UDim2, f: () -> ()): TextButton
		local b = Hud.make("TextButton", parent, { Position = pos, Size = sz, BackgroundColor3 = Color3.fromRGB(38, 33, 29), Text = text, TextColor3 = Hud.BONE, TextSize = 17, FontFace = Hud.BODY, ZIndex = 6 })
		b.Activated:Connect(function() Audio.play("click"); f() end)
		return b
	end
	for i, m in { "friends", "anyone", "solo" } do
		modeBtns[m] = button(setup, (MODES :: any)[m], UDim2.new((i - 1) / 3, if i > 1 then 4 else 0, 0, 0), UDim2.new(1 / 3, -5, 0, 46), function() mode = m end)
	end
	Hud.label(setup, "Players", 16, { Position = UDim2.fromOffset(0, 72), TextColor3 = Hud.DIM, ZIndex = 5 })
	for i = 1, Config.MAX_PARTY do
		sizeBtns[i] = button(setup, tostring(i), UDim2.new(0, 72 + (i - 1) * 52, 0, 60), UDim2.fromOffset(46, 46), function() size = i end)
	end
	goBtn = button(panel, "", UDim2.new(0, 18, 1, -60), UDim2.new(1, -36, 0, 46), function()
		if setup.Visible then Net.Party:FireServer("open", mode, size) else Net.Party:FireServer("go") end
	end)
	goBtn.BackgroundColor3 = Hud.BLOOD
end

function LobbyView.set(on: boolean)
	LobbyView.on = on
	if on then LobbyView.build() elseif folder then
		folder:Destroy()
		folder = nil
		panel:Destroy()
		table.clear(signs)
		table.clear(lamps)
		table.clear(sizeBtns)
		table.clear(modeBtns)
	end
end

function LobbyView.step()
	if not LobbyView.on or not folder then return end
	-- the parked truck shows your own paint
	local want = me:GetAttribute("Paint") or "red"
	if want ~= cabPaint then
		cabPaint = want
		if cab then cab:Destroy() end
		local s = Config.StyleById[want]
		cab = MeshLib.paint("truck_cab", want, s and s.color, Spec.truck, folder)
	end
	local t = os.clock()
	for i, l in lamps do l.Brightness = if math.noise(t * 6, i * 9.7) > 0.32 then 0.15 else 1.8 end
	local mine: any = nil
	for i, sign in signs do
		local raw = State.get("Pad" .. i)
		if raw then
			local d = HttpService:JSONDecode(raw)
			local inside = table.find(d.names, me.DisplayName) ~= nil
			if d.host == me.UserId or (inside and d.open) then mine = d end
			sign.title.Text = if d.host == 0 then "Empty truck" elseif d.busy then "Leaving" elseif d.open then #d.names .. " / " .. d.size .. (if d.left >= 0 then "   " .. d.left .. "s" else "") else "Setting up"
			sign.sub.Text = if d.host == 0 then "Step on to host" else d.hostName .. " · " .. (MODES :: any)[d.mode]
			sign.light.Color = if d.host == 0 then Color3.fromRGB(190, 40, 30) elseif d.open then Color3.fromRGB(230, 170, 80) else Color3.fromRGB(120, 120, 130)
		end
	end
	panel.Visible = mine ~= nil
	LobbyView.busy = mine ~= nil
	if mine then
		local host = mine.host == me.UserId
		setup.Visible = host and not mine.open
		info.Visible = not setup.Visible
		title.Text = if setup.Visible then "Your truck" else mine.hostName .. "'s truck"
		count.Text = if mine.busy then "" elseif mine.open then tostring(mine.left) else ""
		info.Text = if mine.busy then "The road is opening..." else table.concat(mine.names, "\n")
		goBtn.Visible = host and not mine.busy
		goBtn.Text = if setup.Visible then (if mode == "solo" then "Drive alone" else "Open the truck") else "Leave now"
		for m, b in modeBtns do b.BackgroundColor3 = if m == mode then Color3.fromRGB(112, 34, 28) else Color3.fromRGB(38, 33, 29) end
		for i, b in sizeBtns do
			b.Visible = mode ~= "solo"
			b.BackgroundColor3 = if i == size then Color3.fromRGB(112, 34, 28) else Color3.fromRGB(38, 33, 29)
		end
	end
end
return LobbyView
