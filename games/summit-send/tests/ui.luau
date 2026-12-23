-- Builds the real interface against small fakes and measures it: sizes, overlaps, text fit, callbacks.
local fs = require("@lune/fs")
local process = require("@lune/process")
local serde = require("@lune/serde")

return function(H)
	local E = H.env
	local roblox = require("@lune/roblox")
	local used = {} -- class -> property -> type, checked against the real API when its definitions are at hand

	---------------------------------------------------------------- fakes
	local function signal()
		local s = { list = {} }
		function s:Connect(fn)
			local c = { fn = fn }
			table.insert(s.list, c)
			function c.Disconnect() local i = table.find(s.list, c); if i then table.remove(s.list, i) end end
			return c
		end
		function s:Fire(...) for _, c in table.clone(s.list) do c.fn(...) end end
		return s
	end
	local EVENTS = { MouseEnter = true, MouseLeave = true, SelectionGained = true, SelectionLost = true, Activated = true, InputBegan = true, Pressed = true, Released = true, StateChanged = true }
	local GUI = { Frame = true, TextLabel = true, TextButton = true, ImageLabel = true, ScrollingFrame = true, ViewportFrame = true }
	local DEFAULT = { Visible = true, Enabled = true, ZIndex = 1, BackgroundTransparency = 0, TextTransparency = 0, Selectable = false, ClipsDescendants = false, Name = "" }
	local screenSize = E.Vector2.new(1366, 768)
	local methods, M = {}, {}
	local function rawNew(class)
		return setmetatable({ __class = class, __p = { Name = class }, __kids = {}, __ev = {}, __attr = {}, __changed = {} }, M)
	end
	M.__index = function(self, k)
		if methods[k] then return methods[k] end
		if EVENTS[k] then
			local e = rawget(self, "__ev")
			e[k] = e[k] or signal()
			return e[k]
		end
		local p = rawget(self, "__p")
		if k == "Parent" then return p.Parent end
		if k == "ClassName" then return rawget(self, "__class") end
		if k == "AbsoluteSize" or k == "AbsolutePosition" then
			local x, y, w, h = self:__rect()
			return if k == "AbsoluteSize" then E.Vector2.new(w, h) else E.Vector2.new(x, y)
		end
		if p[k] ~= nil then return p[k] end
		if DEFAULT[k] ~= nil then return DEFAULT[k] end
		if k == "Position" or k == "Size" then return E.UDim2.new() end
		if k == "CanvasPosition" or k == "AnchorPoint" then return E.Vector2.zero end
		for _, c in rawget(self, "__kids") do if c.Name == k then return c end end
		return nil
	end
	M.__newindex = function(self, k, v)
		local p, class = rawget(self, "__p"), rawget(self, "__class")
		if k == "Parent" then
			if p.Parent then local l = rawget(p.Parent, "__kids"); local i = table.find(l, self); if i then table.remove(l, i) end end
			p.Parent = v
			if v and rawget(v, "__kids") then table.insert(rawget(v, "__kids"), self) end
			return
		end
		used[class] = used[class] or {}
		used[class][k] = v
		p[k] = v
		local s = rawget(self, "__changed")[k]
		if s then s:Fire() end
	end
	function methods:__rect()
		local class, p = rawget(self, "__class"), rawget(self, "__p")
		if class == "ScreenGui" then return 0, 0, screenSize.X, screenSize.Y end
		if not p.Parent or type(p.Parent) ~= "table" then return 0, 0, 0, 0 end
		local X, Y, W, Hh = p.Parent:__rect()
		if p.Parent.ClassName == "ScrollingFrame" then X -= p.Parent.CanvasPosition.X; Y -= p.Parent.CanvasPosition.Y end
		local pos, size, a = self.Position, self.Size, self.AnchorPoint
		local w, h = size.X.Scale * W + size.X.Offset, size.Y.Scale * Hh + size.Y.Offset
		return X + pos.X.Scale * W + pos.X.Offset - a.X * w, Y + pos.Y.Scale * Hh + pos.Y.Offset - a.Y * h, w, h
	end
	function methods:Destroy()
		for _, c in table.clone(rawget(self, "__kids")) do c:Destroy() end
		self.Parent = nil
	end
	function methods:GetChildren() return table.clone(rawget(self, "__kids")) end
	function methods:GetDescendants()
		local out = {}
		local function walk(o) for _, c in rawget(o, "__kids") do table.insert(out, c); walk(c) end end
		walk(self)
		return out
	end
	function methods:FindFirstChild(name, deep)
		for _, c in if deep then self:GetDescendants() else rawget(self, "__kids") do if c.Name == name then return c end end
		return nil
	end
	function methods:FindFirstChildOfClass(class) for _, c in rawget(self, "__kids") do if c.ClassName == class then return c end end; return nil end
	function methods:WaitForChild(name) return self:FindFirstChild(name) or error("no child " .. name) end
	function methods:IsDescendantOf(o)
		local p = self.Parent
		while p do if p == o then return true end; p = p.Parent end
		return false
	end
	function methods:IsA(c) local k = rawget(self, "__class"); return k == c or c == "GuiObject" and GUI[k] == true end
	function methods:SetAttribute(k, v) rawget(self, "__attr")[k] = v end
	function methods:GetAttribute(k) return rawget(self, "__attr")[k] end
	function methods:GetPropertyChangedSignal(k) local c = rawget(self, "__changed"); c[k] = c[k] or signal(); return c[k] end
	function methods:SetControlPoints(l) assert(#l >= 2 and #l <= 100, "path with " .. #l .. " points"); rawget(self, "__p").Points = l end
	function methods:GetState() return rawget(self, "__p").State end

	local loose = {} -- enums newer than Lune's list
	loose.__index = function(self, k) local v = setmetatable({ Name = k }, { __tostring = function() return tostring(rawget(self, "Name")) .. "." .. k end }); rawset(self, k, v); return v end
	local enumCache = {}
	E.Enum = setmetatable({}, { __index = function(_, k)
		if enumCache[k] then return enumCache[k] end
		local ok, real = pcall(function() return (roblox :: any).Enum[k] end)
		local v = setmetatable({}, { __index = function(self, n)
			local good, item = false, nil
			if ok then good, item = pcall(function() return real[n] end) end
			item = if good and item ~= nil then item else setmetatable({ Name = n }, loose)
			rawset(self, n, item)
			return item
		end })
		enumCache[k] = v
		return v
	end })
	E.Instance = { new = function(class) local o = rawNew(class); used[class] = used[class] or {}; return o end }
	E.Path2DControlPoint = { new = function(p) return { Position = p } end }
	E.Content = { fromObject = function(o) return { Object = o } end }

	local playerGui = rawNew("PlayerGui")
	local player = rawNew("Player")
	playerGui.Name = "PlayerGui"; playerGui.Parent = player
	player:SetAttribute("Mountain", "zermatt")
	local S = H.services
	S.Players = { LocalPlayer = player }
	S.Lighting = rawNew("Lighting")
	S.TweenService = { Create = function(_, o, _, goal)
		local t = {}
		function t.Play() for k, v in goal do o[k] = v end end
		return t
	end }
	E.TweenInfo = { new = function() return {} end }
	S.RunService = { Heartbeat = signal() }
	S.GuiService = { MenuIsOpen = false, SelectedObject = nil }
	local uis = rawNew("UserInputService")
	rawset(uis, "InputChanged", signal()); rawset(uis, "InputEnded", signal()); rawset(uis, "WindowFocusReleased", signal())
	rawset(uis, "GetFocusedTextBox", function() return nil end)
	rawget(uis, "__p").PreferredInput = E.Enum.PreferredInput.KeyboardAndMouse
	S.UserInputService = uis
	local painted = {}
	S.AssetService = { CreateEditableImage = function(_, o) return { Size = o.Size, WritePixelsBuffer = function(self, _, size, b) assert(buffer.len(b) == size.X * size.Y * 4); self.pixels = b; table.insert(painted, self) end } end }
	local rs = S.ReplicatedStorage
	local packs = { zermatt = H.folder("src/data/packs/zermatt") }
	rs.Packs = { FindFirstChild = function(_, n) return packs[n] end }
	local models, clicks = false, 0
	H.cache["src/client/Assets"] = { has = function(n) return models and string.match(n, "^%a+_%d$") ~= nil end, make = function(n)
		local o = rawNew("Model"); o.Name = n
		rawset(o, "GetBoundingBox", function() return E.CFrame.new(0, 1, 0), E.Vector3.new(0.4, 0.3, 6) end)
		return { model = o }
	end }
	H.cache["src/client/Audio"] = { play = function(n) assert(n == "click"); clicks += 1 end }

	local Catalog, Progress = H.require("src/shared/Catalog"), H.require("src/shared/Progress")
	local Metrics, Kit = H.require("src/client/UI/Metrics"), H.require("src/client/UI/Kit")
	local Input = H.require("src/client/Input")
	local UI = H.require("src/client/UI")

	---------------------------------------------------------------- helpers
	local calls = {}
	local callbacks = {}
	for _, n in { "travel", "unlock", "buy", "equip", "upgrade", "startRun", "freeRide", "freeSki", "retry", "quality", "volume" } do
		callbacks[n] = function(...) table.insert(calls, { n, ... }) end
	end
	callbacks.freeRide = function() table.insert(calls, { "freeRide" }); UI.close(); UI.showHud(true) end
	callbacks.startRun = function(...) table.insert(calls, { "startRun", ... }); UI.close(); UI.showHud(true) end
	callbacks.freeSki = function(...) table.insert(calls, { "freeSki", ... }); UI.close(); UI.showHud(true) end
	callbacks.retry = function() table.insert(calls, { "retry" }); UI.close(); UI.showHud(true) end
	local function last() return calls[#calls] or {} end
	local function expect(...)
		local got = last()
		for i, v in { ... } do assert(got[i] == v, string.format("callback: got %s, want %s (argument %d)", tostring(got[i]), tostring(v), i)) end
	end
	local front = function() return playerGui:FindFirstChild("SummitUI") end
	local function find(name) return front():FindFirstChild(name, true) or error("nothing on screen called " .. name) end
	local function press(name) find(name).Activated:Fire({ Position = E.Vector3.zero }) end
	local function wait(t) E.task.wait(t or 0.02) end

	local function rich()
		local p = Progress.new()
		p.coins = 1234567
		for _, m in Catalog.mountains do
			p.unlocked[m.id] = m.order <= 8
			local s = Progress.mountain(p, m.id)
			if m.order <= 8 then for i = 1, 5 do s.best[Progress.key(i)] = 58.31 + i * 71.7 end end
			if m.order <= 7 then for _, o in m.objectives do s.done[o.id] = true end end
		end
		p.upgrades.wax = 5; p.upgrades.pop = 2
		return p
	end

	local function shown(o)
		local p = o
		while p do
			if p.Visible == false or p.Enabled == false then return false end
			p = p.Parent
		end
		return true
	end
	local function overlay(o)
		local p = o
		while p and p.GetAttribute do if p:GetAttribute("Overlay") then return true end; p = p.Parent end
		return false
	end
	local function scroller(o)
		local p = o.Parent
		while p do if p.ClassName == "ScrollingFrame" then return p end; p = p.Parent end
		return nil
	end
	local function inside(a, b, tol) return a[1] >= b[1] - tol and a[2] >= b[2] - tol and a[1] + a[3] <= b[1] + b[3] + tol and a[2] + a[4] <= b[2] + b[4] + tol end
	local function hits(a, b, tol) return a[1] + tol < b[1] + b[3] and b[1] + tol < a[1] + a[3] and a[2] + tol < b[2] + b[4] and b[2] + tol < a[2] + a[4] end
	local function box(o) return { o:__rect() } end
	local function name(o) return o.Name .. (if o.Text and o.Text ~= "" then " '" .. o.Text .. "'" else "") end

	-- Montserrat is wide: measured averages per character, as a share of the text size
	local function width(text)
		local w = 0
		for _, c in utf8.codes(text) do
			w += if c == 32 then 0.27 elseif c >= 48 and c <= 57 then 0.62 elseif c >= 65 and c <= 90 then 0.74 elseif c == 105 or c == 108 or c == 46 or c == 44 or c == 39 or c == 58 then 0.27 else 0.59
		end
		return w
	end

	local worst = {}
	local function measure(what, roots)
		local texts, buttons = {}, {}
		local canvas = { 0, 0, screenSize.X, screenSize.Y }
		for _, root in roots do
			for _, o in root:GetDescendants() do
				if GUI[o.ClassName] and shown(o) then
					local b, s = box(o), scroller(o)
					if o.ClassName == "TextLabel" or o.ClassName == "TextButton" then
						assert(b[3] > 0 and b[4] > 0, what .. ": empty box " .. name(o))
						if not s then assert(inside(b, canvas, 1), string.format("%s: off screen: %s at %d,%d %dx%d", what, name(o), b[1], b[2], b[3], b[4]))
						else
							local v = box(s)
							local cs = s.CanvasSize
							local area = { v[1] - s.CanvasPosition.X, v[2] - s.CanvasPosition.Y, math.max(v[3], cs.X.Offset), math.max(v[4], cs.Y.Offset) }
							assert(inside(b, area, 1), string.format("%s: outside the scrolling area: %s", what, name(o)))
							assert(inside(v, canvas, 1), what .. ": scrolling frame off screen " .. s.Name)
						end
					end
					if o.ClassName == "TextButton" then
						if not overlay(o) then table.insert(buttons, { o = o, b = b, s = s }) end
						assert(b[3] >= 43.5 and b[4] >= 43.5, string.format("%s: button too small to tap: %s %dx%d", what, name(o), b[3], b[4]))
					elseif o.ClassName == "TextLabel" and o.Text ~= "" then
						local size, w = o.TextSize, width(o.Text)
						if o.TextWrapped then
							local lines = math.ceil(w * size / b[3] * 1.06)
							assert(o.Name ~= "Credit" or lines * size * 1.25 <= b[4] + size * 0.4, string.format("%s: credit cut off: %s needs %d lines", what, string.sub(o.Text, 1, 30), lines))
							assert(lines * size * 1.2 <= b[4] + size * 0.6, string.format("%s: text cut off: %s", what, name(o)))
						else
							local fit = math.min(size, b[3] / w, b[4] / 1.15)
							local least = if o.TextSize >= 13 then 9 else 8
							if fit < least then error(string.format("%s: text shrinks to %.1f px: %s in %dx%d", what, fit, name(o), b[3], b[4])) end
							worst[what] = math.min(worst[what] or 99, fit)
							local tw = math.min(b[3], w * fit)
							local x = if tostring(o.TextXAlignment):find("Right") then b[1] + b[3] - tw elseif tostring(o.TextXAlignment):find("Center") then b[1] + (b[3] - tw) / 2 else b[1]
							if o.TextTransparency < 1 and not overlay(o) then table.insert(texts, { o = o, b = { x, b[2] + (b[4] - fit) / 2, tw, fit }, s = s }) end
						end
					end
				end
			end
		end
		local function free(a, b) return a.s == b.s and not a.o:IsDescendantOf(b.o) and not b.o:IsDescendantOf(a.o) end
		for i, a in texts do
			for k = i + 1, #texts do assert(not (free(a, texts[k]) and hits(a.b, texts[k].b, 1)), string.format("%s: text over text: %s / %s", what, name(a.o), name(texts[k].o))) end
			for _, b in buttons do assert(not (free(a, b) and hits(a.b, b.b, 1)), string.format("%s: text under a button: %s / %s", what, name(a.o), name(b.o))) end
		end
		for i, a in buttons do
			for k = i + 1, #buttons do assert(not (free(a, buttons[k]) and hits(a.b, buttons[k].b, 0.5)), string.format("%s: buttons overlap: %s / %s", what, name(a.o), name(buttons[k].o))) end
		end
	end

	local dump = process.env.SEND_UI_DUMP
	local function export(what)
		if not dump then return end
		local function plain(o)
			local t = { class = o.ClassName, name = o.Name, rect = if GUI[o.ClassName] or o.ClassName == "ScreenGui" then box(o) else nil, kids = {} }
			for k, v in rawget(o, "__p") do
				local ty = typeof(v)
				if k == "Points" then
					local pts = {}
					for i, q in v do pts[i] = { q.Position.X.Offset, q.Position.Y.Offset } end
					t.points = pts
				elseif ty == "Color3" then t[k] = { v.R, v.G, v.B }
				elseif ty == "UDim" then t[k] = { v.Scale, v.Offset }
				elseif ty == "Font" then t[k] = tostring(v.Weight)
				elseif ty == "NumberSequence" then t[k] = { v.Keypoints[1].Value, v.Keypoints[#v.Keypoints].Value }
				elseif ty == "ColorSequence" then local a, b = v.Keypoints[1].Value, v.Keypoints[#v.Keypoints].Value; t[k] = { { a.R, a.G, a.B }, { b.R, b.G, b.B } }
				elseif ty == "number" or ty == "string" or ty == "boolean" then t[k] = v
				elseif ty == "EnumItem" then t[k] = v.Name end
			end
			for _, c in rawget(o, "__kids") do table.insert(t.kids, plain(c)) end
			return t
		end
		local guis = {}
		for _, g in playerGui:GetChildren() do if g.Enabled ~= false then table.insert(guis, plain(g)) end end
		fs.writeFile(dump .. "/" .. what .. ".json", serde.encode("json", { w = screenSize.X, h = screenSize.Y, guis = guis }))
	end

	local ride = { vel = E.Vector3.new(20, -8, 24), pos = E.Vector3.new(0, 900, 0), air = false, combo = 2 }
	local run = { active = true, mode = "slalom", trail = 1, name = "Gentianes - Tortin", time = 83.456, progress = 0.42, style = 12850, gates = 11, gatesTotal = 24, flakes = 3, flakesTotal = 8, offTrail = 4.2 }
	local loose = { active = false, mode = "free", trail = 0, name = "Free Ski", time = 0, progress = 0, style = 0, gates = 0, gatesTotal = 0, flakes = 0, flakesTotal = 0, offTrail = 0 }
	local result = { ok = true, total = 28450, medal = "silver", best = true, first = true, crown = false, time = 143.27, trail = 1, mode = "run", objectives = { "Win silver or better on Dave Murray Downhill" }, lines = {
		{ label = "Run", coins = 9200 }, { label = "silver medal", coins = 3680 }, { label = "Style", coins = 7600 }, { label = "First time down", coins = 5520 }, { label = "Fresh trail", coins = 2450 },
	} }

	---------------------------------------------------------------- tests
	H.test("ui: metrics keep the display clear of the thumbs on every canvas", function()
		for _, c in { { 375, 667 }, { 375, 580 }, { 812, 375 }, { 718, 317 }, { 1366, 768 }, { 1920, 1080 }, { 1024, 768 }, { 3840, 2160 }, { 568, 270 } } do
			for _, touch in { true, false } do
				local m = Metrics.new(c[1], c[2], touch)
				local h, screen = Metrics.hud(m), { 0, 0, c[1], c[2] }
				local function b(r) return { r.x, r.y, r.w, r.h } end
				local tag = string.format("%dx%d%s ", c[1], c[2], if touch then " touch" else "")
				for k, r in h do assert(inside(b(r), screen, 0), tag .. "hud " .. k .. " off screen") end
				for _, k in { "trick", "points", "warn", "notice" } do
					for _, q in { "trail", "time", "sub", "menu", "retry", "speed", "alt", "weather" } do assert(not hits(b(h[k]), b(h[q]), 0), tag .. k .. " over " .. q) end
				end
				if touch then
					local t = Metrics.touch(m)
					for k, r in t do
						assert(inside(b(r), screen, 0), tag .. "touch " .. k .. " off screen")
						assert(r.w >= 44 and r.h >= 44, tag .. k .. " too small")
						for q, s in h do if q ~= "keys" then assert(not hits(b(r), b(s), 0), tag .. "touch " .. k .. " over hud " .. q) end end
					end
					for _, k in { "jump", "tuck", "brake", "grabA", "grabB" } do
						assert(not hits(b(t.pad), b(t[k]), 0), tag .. "steer pad under " .. k)
						for _, q in { "jump", "tuck", "brake", "grabA", "grabB" } do assert(k == q or not hits(b(t[k]), b(t[q]), 0), tag .. k .. " over " .. q) end
					end
				end
			end
		end
	end)

	H.test("ui: numbers and names", function()
		assert(Kit.comma(1234567) == "1 234 567", Kit.comma(1234567)); assert(Kit.comma(999) == "999"); assert(Kit.comma(0) == "0")
		assert(Kit.clock(83.456) == "1:23.45", Kit.clock(83.456)); assert(Kit.clock(5) == "0:05.00", Kit.clock(5))
		assert(Kit.upper("Pas du Chèvre") == "PAS DU CHÈVRE", Kit.upper("Pas du Chèvre"))
	end)

	H.test("ui: starts up, loads a mountain, opens the trail map", function()
		UI.init(callbacks); Input.init()
		assert(front(), "no gui"); assert(front().ResetOnSpawn == false)
		UI.loading(0, ""); UI.loading(0.3, "")
		assert(find("Name").Text == "Summit Send")
		UI.loading(0, "zermatt"); UI.loading(0.62, "Growing the forest")
		assert(find("Name").Text == "Zermatt", find("Name").Text); assert(find("Percent").Text == "62%")
		assert(find("Fact").Text ~= "")
		UI.loading(1, "")
		assert(not front():FindFirstChild("Loading"), "loading screen stayed")
		assert(calls[#calls][1] == "quality", "quality was not applied")
		UI.setProfile(rich()); UI.open("Trails")
		assert(UI.isOpen()); assert(#find("TrailList"):GetChildren() == 9)
		UI.close(); assert(not UI.isOpen())
	end)

	local devices = { { 375, 667, "Touch" }, { 375, 580, "Touch" }, { 812, 375, "Touch" }, { 718, 317, "Touch" }, { 1024, 768, "Touch" }, { 1366, 768, "KeyboardAndMouse" }, { 1920, 1080, "Gamepad" } }
	local function device(d)
		screenSize = E.Vector2.new(d[1], d[2])
		rawget(uis, "__p").PreferredInput = E.Enum.PreferredInput[d[3]]
		uis:GetPropertyChangedSignal("PreferredInput"):Fire()
		for _, g in playerGui:GetChildren() do g:GetPropertyChangedSignal("AbsoluteSize"):Fire() end
		for _ = 1, 200 do -- a busy machine may take longer than one frame
			wait()
			local h = front():FindFirstChild("Hud")
			if h and h.Size.X.Offset == d[1] and h.Size.Y.Offset == d[2] then break end
		end
	end
	for _, d in devices do
		local tag = string.format("%dx%d", d[1], d[2])
		H.test("ui: every screen fits " .. tag .. " " .. d[3], function()
			UI.close(); device(d)
			for _, who in { "new", "rich" } do
				UI.setProfile(if who == "new" then Progress.new() else rich())
				for _, id in Catalog.mountains do
					player:SetAttribute("Mountain", id.id)
					UI.open("Trails"); measure(tag .. " Trails " .. id.id, { front() }); if id.id == "zermatt" then export(tag .. "_trails_" .. who) end
					UI.close()
				end
				player:SetAttribute("Mountain", "zermatt")
				UI.open("Mountains"); measure(tag .. " Mountains " .. who, { front() }); export(tag .. "_mountains_" .. who)
				UI.open("Settings"); measure(tag .. " Settings", { front() }); export(tag .. "_settings")
				UI.open("Shop")
				for _, s in { "ski", "board", "helmet", "goggles", "jacket", "pants", "spray", "upgrades" } do
					press("Section_" .. s); measure(tag .. " Shop " .. s .. " " .. who, { front() })
					if s == "ski" or s == "jacket" or s == "upgrades" then export(tag .. "_shop_" .. s .. "_" .. who) end
				end
				UI.close()
			end
			UI.showHud(true)
			UI.hud(ride, run, "Light snow"); wait(0.05); UI.hud(ride, run, "Light snow")
			UI.event("trick", { kind = "trick", name = "Switch double backflip 1080 Indy", points = 4200, clean = true })
			UI.event("notice", { kind = "objective", text = "Objective complete: Win silver or better on Dave Murray Downhill" })
			local roots = { front() }
			if d[3] == "Touch" then
				local t = playerGui:FindFirstChild("SummitTouch")
				assert(t.Enabled, "touch controls hidden while riding"); table.insert(roots, t)
			end
			measure(tag .. " Hud", roots); export(tag .. "_hud")
			wait(0.05); UI.hud(ride, loose, "Light snow"); measure(tag .. " Free ski", roots); export(tag .. "_free")
			assert(find("Top").Visible and find("trail").Text == "FREE SKI" and not find("time").Visible, "no free ski display")
			UI.event("result", table.clone(result)); assert(UI.isOpen())
			wait(0.05); measure(tag .. " Finish", { front():FindFirstChild("Menu") }); export(tag .. "_finish")
			if d[3] == "Touch" then assert(playerGui:FindFirstChild("SummitTouch").Enabled == false, "touch controls over a menu") end
			UI.close()
			UI.loading(0, "verbier"); UI.loading(0.4, "x"); measure(tag .. " Loading", { front() }); export(tag .. "_loading")
			UI.loading(1, "")
		end)
	end

	H.test("ui: hint card fits everywhere", function()
		for _, d in devices do
			device(d); UI.open("Settings"); press("Controls")
			local h = find("Hint"); assert(inside(box(h), { 0, 0, d[1], d[2] }, 0), "hint off screen " .. d[1])
			if d[3] == "Touch" then
				for _, b in playerGui:FindFirstChild("SummitTouch"):GetChildren() do assert(not hits(box(h), box(b), 0), string.format("hint over %s at %dx%d", b.Name, d[1], d[2])) end
			end
			export(string.format("%dx%d_hint", d[1], d[2]))
			h.Activated:Fire({}); assert(not front():FindFirstChild("Hint", true), "hint stayed")
		end
	end)

	H.test("ui: every button does its job", function()
		device(devices[6]); player:SetAttribute("Mountain", "zermatt"); UI.setProfile(rich())
		UI.open("Trails")
		press("Trail_3"); press("Start_run"); expect("startRun", 3, "run"); assert(not UI.isOpen())
		UI.open("Trails"); press("Start_slalom"); expect("startRun", 3, "slalom")
		UI.open("Trails"); press("Trail_1"); press("Start_bigair"); expect("startRun", 1, "bigair")
		UI.open("Trails"); press("Tab_Mountains"); press("Go_niseko"); expect("travel", "niseko")
		press("Go_zermatt"); assert(front():FindFirstChild("TrailList", true), "the current mountain should lead to its trails")
		local p = rich()
		for _, o in Catalog.mountain.verbier.objectives do p.mountains.verbier.done[o.id] = true end
		UI.setProfile(p); UI.open("Mountains"); press("Go_jackson"); expect("unlock", "jackson")
		local n = #calls; press("Go_chamonix"); assert(#calls == n, "a locked mountain did something")
		press("Tab_Shop"); press("Section_helmet"); press("Item_helmet3"); press("Action"); expect("buy", "helmet3")
		p.owned.helmet3 = true; UI.setProfile(p); press("Action"); expect("equip", "helmet3")
		p.equipped.helmet = "helmet3"; UI.setProfile(p); n = #calls; press("Action"); assert(#calls == n, "worn gear did something")
		press("Section_upgrades"); press("Up_edges"); expect("upgrade", "edges"); n = #calls; press("Up_wax"); assert(#calls == n, "a full upgrade did something")
		p.coins = 0; UI.setProfile(p); press("Up_edges"); assert(#calls == n, "an upgrade without coins did something")
		press("Tab_Settings"); press("Quality_1"); expect("quality", 1); press("Volume_3"); expect("volume", 0.5)
		press("Close"); expect("freeRide"); assert(not UI.isOpen())
		press("Menu"); assert(UI.isOpen()); press("Close")
		UI.hud(ride, run, "Snow"); press("Retry"); expect("retry")
		UI.event("result", table.clone(result)); press("Again"); expect("retry"); assert(not UI.isOpen())
		UI.event("result", table.clone(result)); press("Free"); expect("freeRide")
		UI.event("result", table.clone(result)); press("Trails"); assert(find("TrailList")); press("Close")
		UI.event("result", { ok = false, reason = "Too fast to be true." }); assert(not UI.isOpen()); assert(find("notice").Text == "Too fast to be true.")
	end)

	H.test("ui: free ski is one press away and shows no trail, clock or retry", function()
		for _, d in devices do
			device(d); player:SetAttribute("Mountain", "zermatt"); UI.setProfile(rich()); UI.open("Trails")
			local big = find("Start_free"); local b, r = box(big), box(find("Start_run"))
			assert(b[3] * b[4] > r[3] * r[4], "free ski is smaller than Run on " .. d[1]); assert(not scroller(big), "free ski can scroll away")
			assert(big:FindFirstChild("Title").Text == "FREE SKI"); press("Start_free"); assert(last()[1] == "freeSki" and last()[2] == nil, "not from the top"); assert(not UI.isOpen())
			if d[1] > d[2] and d[3] == "Touch" and d[2] < 520 then continue end -- a phone on its side has room for the big button only
			UI.open("Trails"); press("Trail_4"); press("Start_free_here"); expect("freeSki", 4)
		end
		device(devices[6]); UI.showHud(true); wait(0.05); UI.hud(ride, run, "Snow")
		assert(not find("Top").Visible and find("Retry").Visible and find("time").Visible, "a run looks like free skiing")
		wait(0.05); UI.hud(ride, loose, "Snow")
		for _, n in { "time", "sub", "Retry", "Warn" } do assert(not find(n).Visible, n .. " shows while free skiing") end
		assert(find("trail").Text == "FREE SKI" and find("Top"):FindFirstChild("Text").Text == "Back to top   R")
		press("Top"); expect("retry")
		UI.event("crash", { kind = "crash" }); assert(find("points").Text == "Up you get")
		wait(0.05); UI.hud(ride, nil, "Snow"); assert(find("trail").Text == "FREE RIDE" and not find("Top").Visible)
		wait(0.05); UI.hud(ride, run, "Snow"); UI.event("crash", { kind = "crash" }); assert(find("points").Text == "Style lost")
	end)

	H.test("ui: the shop shows the real models and turns the chosen one", function()
		models = true
		UI.setProfile(rich()); UI.open("Settings"); press("Quality_1"); press("Tab_Shop"); press("Section_board")
		local few = 0
		for _, o in front():GetDescendants() do if o.ClassName == "ViewportFrame" then few += 1 end end
		assert(few == 1, "low quality draws only the chosen model")
		press("Tab_Settings"); press("Quality_3"); press("Tab_Shop"); press("Section_board")
		local views = 0
		for _, o in front():GetDescendants() do if o.ClassName == "ViewportFrame" then views += 1; assert(o.CurrentCamera and o:FindFirstChildOfClass("Model")) end end
		assert(views == 8, "previews: " .. views); assert(#S.RunService.Heartbeat.list == 1)
		local cam = find("Detail"):FindFirstChild("Preview").CurrentCamera; local before = cam.CFrame
		S.RunService.Heartbeat:Fire(0.5); assert(cam.CFrame ~= before, "the preview does not turn")
		press("Section_pants"); assert(#S.RunService.Heartbeat.list == 0, "the old preview still turns")
		UI.close(); models = false; assert(clicks > 10, "buttons are silent")
	end)

	H.test("ui: tapping the map picks the nearest trail", function()
		local Trails = H.require("src/client/UI/Trails")
		local list = H.require("src/shared/Generated/MountainIndex").byId.zermatt.trails
		for i, t in list do
			local k = math.floor(#t.path / 4) * 2 + 1
			local got = Trails.nearest(list, t.path[k] + 3, t.path[k + 1] - 3, 60)
			assert(got ~= nil, "nothing near trail " .. i)
		end
		assert(Trails.nearest(list, 9000, 9000, 60) == nil)
		UI.open("Trails")
		local map = find("Map"); local x, y, w = map:__rect()
		local cx, cz, s = Trails.view(list); local t = list[5]
		local k = w / (2 * s); local q = math.floor(#t.path / 4) * 2 + 1
		find("MapTap").Activated:Fire({ Position = E.Vector3.new(x + (t.path[q] - cx + s) * k, y + (t.path[q + 1] - cz + s) * k, 0) })
		press("Start_run"); assert(last()[1] == "startRun")
		local near = Trails.nearest(list, t.path[q], t.path[q + 1], 5); expect("startRun", near, "run")
	end)

	H.test("ui: medal times come from the mountain's own pack", function()
		local Model = H.require("src/client/UI/Model")
		local g = Model.ground("zermatt")
		assert(math.abs(g.emin - 1591.4) < 0.01, tostring(g.emin)); assert(#g.par == 9 and g.par[1].gold > 5 and g.par[1].gold < g.par[1].bronze)
		assert(Model.ground("niseko").emin == 288, "no pack: fall back to the index")
		local p = Progress.new(); Progress.mountain(p, "zermatt").best.t1 = g.par[1].silver - 0.1
		local l = Model.trails("zermatt", p); assert(l[1].medal == "silver", tostring(l[1].medal)); assert(string.find(l[1].next, "Gold", 1, true))
	end)

	H.test("ui: gamepad focus starts, stays and leaves", function()
		device(devices[7]); UI.setProfile(rich()); UI.open("Trails")
		assert(S.GuiService.SelectedObject and S.GuiService.SelectedObject.Name == "Start_run")
		press("Tab_Shop"); assert(S.GuiService.SelectedObject:IsDescendantOf(front()))
		S.GuiService.SelectedObject = find("Section_jacket"); press("Section_jacket"); assert(S.GuiService.SelectedObject.Name == "Section_jacket", "focus jumped")
		UI.close(); assert(S.GuiService.SelectedObject == nil, "focus left behind")
	end)

	H.test("input: keys, sticks, triggers and thumbs become one state", function()
		device(devices[6]); UI.close(); UI.loading(1, "")
		local act = Input.actions()
		act.Steer.State = E.Vector2.new(-1, 1); local r = Input.read()
		assert(r.turn == -1 and r.spin == -1 and r.tuck and not r.brake and r.flip == 1)
		act.Steer.State = E.Vector2.new(0, -1); r = Input.read(); assert(r.brake and r.flip == -1)
		act.Grab3.State = true; act.Jump.State = true; r = Input.read(); assert(r.grab == 3 and r.jump)
		device(devices[7]); r = Input.read(); assert(not r.brake, "a stick pulled back must not brake")
		act.Steer.State = nil; act.Grab3.State = nil; act.Jump.State = nil
		local fired = {}
		for _, n in { "Map", "Shop", "Mountains", "Retry" } do Input.on(n, function() table.insert(fired, n) end) end
		act.Map.Pressed:Fire(); act.PadShop.Pressed:Fire(); wait(); assert(table.concat(fired, " ") == "Map Shop", table.concat(fired, " "))
		Input.setAir(true); act.Retry.Pressed:Fire(); wait(); assert(#fired == 2, "R in the air is a grab")
		Input.setAir(false); act.Retry.Pressed:Fire(); wait(); assert(#fired == 2, "R just after landing is still the grab")
		wait(0.4); act.Retry.Pressed:Fire(); wait(); assert(#fired == 3)
		UI.open("Shop"); act.Steer.State = E.Vector2.new(1, 0); r = Input.read(); assert(r.turn == 0, "steering through a menu")
		assert(act.Back.Parent.Enabled and not act.PadMap.Parent.Enabled and not act.Jump.Parent.Enabled)
		act.Back.Pressed:Fire(); wait(); assert(not UI.isOpen(), "back does not close"); act.Steer.State = nil
		-- a thumb on the pad
		device(devices[3])
		local area = playerGui:FindFirstChild("SummitTouch"):FindFirstChild("Steer")
		local touch = { UserInputType = E.Enum.UserInputType.Touch, Position = E.Vector3.new(80, 300, 0) }
		area.InputBegan:Fire(touch); touch.Position = E.Vector3.new(400, 300, 0); uis.InputChanged:Fire(touch)
		r = Input.read(); assert(r.turn == 1, tostring(r.turn)); uis.InputEnded:Fire(touch); assert(Input.read().turn == 0, "the pad sticks")
	end)

	H.test("ui: mountain photos decode once", function()
		wait(0.3)
		assert(#painted >= 1, "no photo was painted"); assert(#painted <= 10, "photos decoded again and again: " .. #painted)
		if dump then
			local ids = {}
			for i, q in painted do fs.writeFile(dump .. "/photo_" .. i .. ".rgba", buffer.tostring(q.pixels)); ids[i] = i end
		end
	end)

	local defs = process.env.SEND_API -- path of globalTypes.d.luau from luau-lsp
	H.test("ui: nothing sets a property that Roblox keeps from game scripts", function()
		for class, names in { Path2D = { "Transparency", "SelectedControlPoint" }, Frame = {}, TextLabel = { "LocalizedText" } } do
			for _, k in names do assert(not (used[class] and used[class][k] ~= nil), `{class}.{k} cannot be written by a game script`) end
		end
	end)
	if defs and fs.isFile(defs) then
		H.test("ui: every property set exists on the real class", function()
			local classes, current = {}, nil
			for _, line in string.split(fs.readFile(defs), "\n") do
				local n, base = string.match(line, "^declare extern type (%w+) extends (%w+)")
				if not n then n = string.match(line, "^declare extern type (%w+)") end
				if n then current = { base = base, has = {} }; classes[n] = current
				elseif current then
					local k = string.match(line, "^%s+(%w+):") or string.match(line, "^%s+read (%w+):")
					if k then current.has[k] = true end
				end
			end
			local count = 0
			for class, props in used do
				assert(classes[class], "no such class " .. class)
				for k in props do
					local c = classes[class]
					while c and not c.has[k] do c = classes[c.base or ""] end
					if class ~= "InputAction" or k ~= "State" then assert(c, class .. " has no property " .. k); count += 1 end
				end
			end
			assert(count > 100, "checked only " .. count)
		end)
	end
end
