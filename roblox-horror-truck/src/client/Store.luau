--!strict
-- The shop window, in the lobby and at the workbench, and the buttons you get when you are dead.
-- It only shows and asks: the server decides what anything costs and what you get.
local Players, RS, MarketplaceService, RunService, UIS, GuiService = game:GetService("Players"), game:GetService("ReplicatedStorage"), game:GetService("MarketplaceService"), game:GetService("RunService"), game:GetService("UserInputService"), game:GetService("GuiService")
local Shared = RS:WaitForChild("Shared")
local Config, State, Net, List, LobbySpec = require(Shared.Config), require(Shared.State), require(Shared.Net), require(Shared.ShopList), require(Shared.LobbySpec)
local Hud, Guns, Audio, View = require(script.Parent.Hud), require(script.Parent.Guns), require(script.Parent.Audio), require(script.Parent.View)
local Store = { open = false }
local me = Players.LocalPlayer
local ROBUX = utf8.char(0xE002)
local STUDIO = RunService:IsStudio()
local COIN, DARK, PICK, LINE = Color3.fromRGB(224, 178, 72), Color3.fromRGB(32, 28, 25), Color3.fromRGB(74, 30, 24), Color3.fromRGB(66, 56, 46)

type Row = { id: string, tab: string, kind: string, item: any, b: TextButton, name: TextLabel, price: TextLabel }
local gui: ScreenGui, panel: Frame, coins: TextLabel, list: ScrollingFrame, title: TextLabel, lobbyBtn: TextButton, foot: TextLabel
local deadBox: Frame, reviveBtn: TextButton, rescueBtn: TextButton
local rows: { Row } = {}
local tabBtns: { [string]: TextButton } = {}
local tab = "Supplies"
local byWalk, inZone, pressed = false, false, -9
local LOBBY, ROAD = { "Supplies", "Style", "Coins", "Scrap", "Passes" }, { "Scrap", "Passes" }

-- what Roblox charges this player, straight from Roblox. nil: not for sale, so no button
local price: { [string]: number } = {}
local function readPrices()
	local left = {}
	for _, it in List.products do if it.id > 0 then table.insert(left, { key = it.key, id = it.id, kind = Enum.InfoType.Product }) end end
	for _, it in List.passes do if it.id > 0 then table.insert(left, { key = it.key, id = it.id, kind = Enum.InfoType.GamePass }) end end
	for try = 1, 6 do
		for i = #left, 1, -1 do
			local ok, info = pcall(function() return (MarketplaceService :: any):GetProductInfoAsync(left[i].id, left[i].kind) end)
			if ok and type(info) == "table" then
				if info.IsForSale and type(info.PriceInRobux) == "number" then price[left[i].key] = info.PriceInRobux end
				table.remove(left, i)
			end
		end
		if #left == 0 then break end
		task.wait(4 * try)
	end
end
function Store.sells(key: string): boolean return price[key] ~= nil end
-- in Studio the rows without an id are shown too, so the shop can be looked at before the items exist
local function shown(key: string): boolean return price[key] ~= nil or STUDIO or me:GetAttribute("Pass_" .. key) == true end

local function has(attribute: string, id: string): boolean return table.find(string.split(me:GetAttribute(attribute) or "", ","), id) ~= nil end
local function num(k: string): number return me:GetAttribute(k) or 0 end
local function inLobby(): boolean return State.get("Phase") == "lobby" end

-- text on the button, usable, highlighted
local function status(r: Row): (string, boolean, boolean)
	local it = r.item
	if r.kind == "robux" then
		if me:GetAttribute("Pass_" .. r.id) then return "Yours", false, true end
		if price[r.id] then return ROBUX .. " " .. price[r.id], true, false end
		return "Soon", false, false
	elseif r.kind == "supply" then
		if not me:GetAttribute("Saved") then return "...", false, false end
		if not it.keep and has("Packed", it.id) then return "Packed", false, true end
		return it.cost .. " coins", num("Coins") >= it.cost, false
	end
	if not me:GetAttribute("Saved") then return "...", false, false end
	if it.pass and not me:GetAttribute("Pass_" .. it.pass) then return "VIP", shown(it.pass), false end
	if me:GetAttribute(it.slot) == it.id then return "In use", false, true end
	if it.cost == 0 or has("Owned", it.id) then return "Use", true, false end
	return it.cost .. " coins", num("Coins") >= it.cost, false
end

local function click(r: Row)
	local _, ok = status(r)
	Audio.play("click")
	if not ok then
		if r.kind ~= "robux" and me:GetAttribute("Saved") and r.item.cost > num("Coins") and not has("Packed", r.id) and not has("Owned", r.id) then Hud.toast("Find secret chests in the houses for more coins") end
		return
	end
	if r.kind == "robux" then Net.Shop:FireServer("robux", r.id)
	elseif r.item.pass and not me:GetAttribute("Pass_" .. r.item.pass) then Store.show(true, "Passes")
	elseif r.kind == "style" and (r.item.cost == 0 or has("Owned", r.id)) then Net.Shop:FireServer("wear", r.id)
	else Net.Shop:FireServer("buy", r.id) end
end

local function add(t: string, kind: string, id: string, it: any, swatch: Color3?)
	local b = Hud.make("TextButton", list, { Size = UDim2.new(1, -8, 0, 58), BackgroundColor3 = DARK, Text = "", AutoButtonColor = true, LayoutOrder = #rows + 1, Visible = false })
	local x = 12
	if swatch then
		x = 50
		local s = Hud.make("Frame", b, { AnchorPoint = Vector2.new(0, 0.5), Position = UDim2.new(0, 14, 0.5, 0), Size = UDim2.fromOffset(24, 24), BackgroundColor3 = swatch })
		Hud.make("UICorner", s, { CornerRadius = UDim.new(1, 0) })
		Hud.make("UIStroke", s, { Color = Hud.BONE, Transparency = 0.6, Thickness = 1 })
	end
	local name = Hud.label(b, it.name, 18, { Position = UDim2.fromOffset(x, 8) })
	Hud.make("TextLabel", b, { Position = UDim2.fromOffset(x, 29), Size = UDim2.new(1, -x - 108, 0, 26), BackgroundTransparency = 1, Text = it.desc, TextSize = 14, TextWrapped = true, TextColor3 = Hud.DIM, FontFace = Hud.BODY, TextXAlignment = Enum.TextXAlignment.Left, TextYAlignment = Enum.TextYAlignment.Top })
	local p = Hud.label(b, "", 17, { AnchorPoint = Vector2.new(1, 0.5), Position = UDim2.new(1, -14, 0.5, 0), TextXAlignment = Enum.TextXAlignment.Right })
	local r: Row = { id = id, tab = t, kind = kind, item = it, b = b, name = name, price = p }
	b.Activated:Connect(function() click(r) end)
	table.insert(rows, r)
end

local FOOT = {
	Supplies = "Packed supplies are loaded when your next run starts",
	Style = "The truck wears the paint of the player who opened it",
	Coins = "Or find them: some houses hide a secret chest",
	Scrap = "Scrap goes to the whole truck",
	Passes = "Passes are yours for good",
}
local function refresh()
	local tabs = if inLobby() then LOBBY else ROAD
	if not table.find(tabs, tab) then tab = tabs[1] end
	local w = 1 / #tabs
	for t, b in tabBtns do
		local i = table.find(tabs, t)
		b.Visible = i ~= nil
		if i then
			b.Position, b.Size = UDim2.new((i - 1) * w, if i == 1 then 12 else 3, 0, 54), UDim2.new(w, if i == 1 or i == #tabs then -14 else -6, 0, 44)
			b.BackgroundColor3 = if t == tab then PICK else DARK
			b.TextColor3 = if t == tab then Hud.BONE else Hud.DIM
		end
	end
	title.Text = if inLobby() then "Station shop" else "Supplies by radio"
	coins.Text = if inLobby() then (if me:GetAttribute("Saved") then num("Coins") .. " coins" else "Reading your save") else State.num("Scrap") .. " scrap"
	foot.Text = if not inLobby() and tab == "Scrap" then "Goes straight to the workbench of this truck" elseif tab == "Scrap" then "Waits for you and goes to the workbench on your next run" else (FOOT :: any)[tab]
	for _, r in rows do
		r.b.Visible = r.tab == tab and (r.kind ~= "robux" or shown(r.id))
		if r.b.Visible then
			local text, ok, lit = status(r)
			r.price.Text = text
			r.price.TextColor3 = if lit then Hud.BONE elseif ok then COIN else Hud.DIM
			r.name.TextColor3 = if ok or lit then Hud.BONE else Hud.DIM
		end
	end
end

function Store.show(on: boolean, want: string?)
	if want then tab = want; list.CanvasPosition = Vector2.zero end
	if on and Hud.benchOpen then Hud.bench(false) end
	Store.open = on
	panel.Visible = on
	if not inLobby() then Guns.busy = on end
	if on then
		refresh()
		if UIS:GetLastInputType() == Enum.UserInputType.Gamepad1 then GuiService.SelectedObject = tabBtns[tab] end
	else
		byWalk = false
		if GuiService.SelectedObject and GuiService.SelectedObject:IsDescendantOf(gui) then GuiService.SelectedObject = nil end
	end
end

function Store.build()
	if gui then return end
	gui = Hud.make("ScreenGui", me:WaitForChild("PlayerGui"), { Name = "Store", ResetOnSpawn = false, DisplayOrder = 25, ScreenInsets = Enum.ScreenInsets.CoreUISafeInsets })
	lobbyBtn = Hud.make("TextButton", gui, { AnchorPoint = Vector2.new(0, 0.5), Position = UDim2.new(0, 14, 0.42, 0), Size = UDim2.fromOffset(150, 58), BackgroundColor3 = Color3.fromRGB(17, 15, 14), BackgroundTransparency = 0.1, Text = "", Visible = false })
	Hud.make("UIStroke", lobbyBtn, { Color = COIN, Transparency = 0.35, Thickness = 1, ApplyStrokeMode = Enum.ApplyStrokeMode.Border })
	Hud.label(lobbyBtn, "Shop", 22, { Position = UDim2.fromOffset(14, 6), FontFace = Hud.HEAD })
	Hud.label(lobbyBtn, "", 15, { Name = "Coins", Position = UDim2.fromOffset(14, 33), TextColor3 = COIN })
	lobbyBtn.Activated:Connect(function() Audio.play("click"); Store.show(not Store.open) end)

	panel = Hud.make("Frame", gui, { AnchorPoint = Vector2.new(0.5, 0.5), Position = UDim2.fromScale(0.5, 0.5), Size = UDim2.new(0.94, 0, 0.9, 0), BackgroundColor3 = Color3.fromRGB(17, 15, 14), BackgroundTransparency = 0.04, Visible = false, Active = true })
	Hud.make("UISizeConstraint", panel, { MaxSize = Vector2.new(580, 600) })
	Hud.make("UIStroke", panel, { Color = LINE, Thickness = 1 })
	title = Hud.label(panel, "", 24, { Position = UDim2.fromOffset(18, 13), FontFace = Hud.HEAD })
	coins = Hud.label(panel, "", 18, { AnchorPoint = Vector2.new(1, 0), Position = UDim2.new(1, -66, 0, 16), TextXAlignment = Enum.TextXAlignment.Right, TextColor3 = COIN })
	local close = Hud.make("TextButton", panel, { AnchorPoint = Vector2.new(1, 0), Position = UDim2.new(1, -6, 0, 4), Size = UDim2.fromOffset(48, 48), BackgroundTransparency = 1, Text = "×", TextSize = 34, TextColor3 = Hud.BONE, FontFace = Hud.BODY, Modal = true })
	close.Activated:Connect(function() Store.show(false) end)
	for _, t in LOBBY do
		local b = Hud.make("TextButton", panel, { Text = t, TextSize = 16, FontFace = Hud.BODY, AutoButtonColor = true, Visible = false })
		b.Activated:Connect(function() tab = t; list.CanvasPosition = Vector2.zero; Audio.play("click"); refresh() end)
		tabBtns[t] = b
	end
	list = Hud.make("ScrollingFrame", panel, { Position = UDim2.fromOffset(12, 106), Size = UDim2.new(1, -24, 1, -142), BackgroundTransparency = 1, ScrollBarThickness = 4, CanvasSize = UDim2.new(), AutomaticCanvasSize = Enum.AutomaticSize.Y })
	Hud.make("UIListLayout", list, { Padding = UDim.new(0, 6), SortOrder = Enum.SortOrder.LayoutOrder })
	foot = Hud.label(panel, "", 14, { AnchorPoint = Vector2.new(0.5, 1), Position = UDim2.new(0.5, 0, 1, -10), TextXAlignment = Enum.TextXAlignment.Center, TextColor3 = Hud.DIM })
	for _, it in Config.Supplies do add("Supplies", "supply", it.id, it) end
	for _, it in Config.Styles do add("Style", "style", it.id, it, it.color or Color3.fromRGB(94, 21, 18)) end
	for _, it in List.products do
		if it.add.Coins then add("Coins", "robux", it.key, it) elseif it.add.Scrap then add("Scrap", "robux", it.key, it) end
	end
	for _, it in List.passes do add("Passes", "robux", it.key, it) end

	-- dead: get back up now, or wait for the milestone
	deadBox = Hud.make("Frame", gui, { AnchorPoint = Vector2.new(0.5, 0), Position = UDim2.fromScale(0.5, 0.64), Size = UDim2.new(0.92, 0, 0, 116), BackgroundTransparency = 1, Visible = false })
	Hud.make("UISizeConstraint", deadBox, { MaxSize = Vector2.new(360, 116) })
	local function big(y: number, color: Color3, what: string): TextButton
		local b = Hud.make("TextButton", deadBox, { Position = UDim2.fromOffset(0, y), Size = UDim2.new(1, 0, 0, 52), BackgroundColor3 = color, Text = "", TextSize = 19, TextColor3 = Hud.BONE, FontFace = Hud.BODY, Visible = false })
		Hud.make("UIStroke", b, { Color = Hud.BONE, Transparency = 0.7, Thickness = 1, ApplyStrokeMode = Enum.ApplyStrokeMode.Border })
		b.Activated:Connect(function()
			if os.clock() - pressed < 1.5 then return end
			pressed = os.clock()
			Audio.play("click")
			Net.Shop:FireServer(what)
		end)
		return b
	end
	reviveBtn = big(0, Color3.fromRGB(112, 34, 28), "revive")
	rescueBtn = big(60, Color3.fromRGB(38, 33, 29), "rescue")
	task.spawn(readPrices)
end

local lastDead = false
local function deadButtons(inMatch: boolean)
	local down = inMatch and me:GetAttribute("Alive") == false and not View.cinematic and State.get("Phase") ~= "won"
	local mine, all, others = nil :: string?, nil :: string?, 0
	if down then
		if me:GetAttribute("FreeRevive") then mine = "Get back up   (free this run)"
		elseif num("Revives") > 0 then mine = "Get back up   (" .. num("Revives") .. " revive" .. (if num("Revives") > 1 then "s" else "") .. " left)"
		elseif price.revive then mine = "Get back up now   " .. ROBUX .. " " .. price.revive end
		for _, p in Players:GetPlayers() do if p ~= me and p:GetAttribute("Alive") == false then others += 1 end end
		if others > 0 then
			if num("Rescues") > 0 then all = "Revive everyone   (" .. num("Rescues") .. " left)"
			elseif price.rescue then all = "Revive everyone   " .. ROBUX .. " " .. price.rescue end
		end
	end
	reviveBtn.Visible, rescueBtn.Visible = mine ~= nil, all ~= nil
	local wait = os.clock() - pressed < 1.5
	reviveBtn.Text, rescueBtn.Text = if wait then "..." else mine or "", if wait then "..." else all or ""
	deadBox.Visible = mine ~= nil or all ~= nil
	if deadBox.Visible and not lastDead and UIS:GetLastInputType() == Enum.UserInputType.Gamepad1 then GuiService.SelectedObject = if mine then reviveBtn else rescueBtn end
	if lastDead and not deadBox.Visible and GuiService.SelectedObject and GuiService.SelectedObject:IsDescendantOf(deadBox) then GuiService.SelectedObject = nil end
	lastDead = deadBox.Visible
end

function Store.step(inMatch: boolean)
	if not gui then return end
	deadButtons(inMatch)
	lobbyBtn.Visible = not inMatch and not Store.open
	if not inMatch then
		local l = lobbyBtn:FindFirstChild("Coins") :: TextLabel
		l.Text = if me:GetAttribute("Saved") then num("Coins") .. " coins" else ""
		-- walk up to the lit counter and it opens by itself
		local c = me.Character
		local r = c and c:FindFirstChild("HumanoidRootPart") :: BasePart?
		local d = if r then r.Position - LobbySpec.shop else Vector3.new(99, 0, 0)
		local now = Vector3.new(d.X, 0, d.Z).Magnitude < 5.5 and math.abs(d.Y) < 12
		if now and not inZone and not Store.open then Store.show(true); byWalk = true elseif inZone and not now and byWalk then Store.show(false) end
		inZone = now
	elseif Store.open and (me:GetAttribute("Alive") ~= true or me:GetAttribute("Grabbed") or View.cinematic) then
		Store.show(false)
	end
	if Store.open then refresh() end
end
return Store
