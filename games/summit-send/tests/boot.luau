-- Boots the built place file: runs the real server and client scripts against Roblox's own class list (Lune) with small stand-ins
-- for what only the engine can do, then plays: load, travel, start a run, ride it, finish, buy something.
local fs = require("@lune/fs")
local process = require("@lune/process")
local roblox = require("@lune/roblox")
local luau = require("@lune/luau")
local task = require("@lune/task")
local serde = require("@lune/serde")
local PLACE = "SummitSend.rbxl"

return function(H: any)
	if not fs.isFile(PLACE) then print("  skip  no " .. PLACE .. ", run rojo build first") return end
	local I = roblox.Instance :: any
	local dm = roblox.deserializePlace(fs.readFile(PLACE)) :: any
	local errors: { string } = {}
	local warned: { string } = {}
	local function report(e) table.insert(errors, tostring(e) .. "\n" .. debug.traceback()) end

	-- signals
	local ids, signals = 0, {} :: { [string]: any }
	local function key(inst: any): string
		local k = inst:GetAttribute("__id")
		if not k then ids += 1; k = ids; inst:SetAttribute("__id", k) end
		return tostring(k)
	end
	local function newSignal()
		local s = { list = {} :: { any }, waiting = {} :: { thread } }
		function s.Connect(_, f)
			local c = { f = f, Connected = true }
			function c.Disconnect() c.Connected = false; local i = table.find(s.list, c); if i then table.remove(s.list, i) end end
			table.insert(s.list, c)
			return c
		end
		function s.Once(_, f) local c; c = s:Connect(function(...) c:Disconnect(); f(...) end); return c end
		function s.Wait(_) table.insert(s.waiting, coroutine.running()); return coroutine.yield() end
		function s.Fire(_, ...)
			local w = s.waiting; s.waiting = {}
			for _, t in w do task.spawn(t, ...) end
			for _, c in table.clone(s.list) do
				if c.Connected then
					local a = table.pack(...)
					task.spawn(function() xpcall(function() c.f(table.unpack(a, 1, a.n)) end, report) end)
				end
			end
		end
		return s
	end
	local function signal(inst: any, name: string): any
		local k = key(inst) .. "." .. name
		if not signals[k] then signals[k] = newSignal() end
		return signals[k]
	end
	local function events(class: string, names: { string })
		for _, n in names do (roblox :: any).implementProperty(class, n, function(i) return signal(i, n) end) end
	end
	local function method(class: string, name: string, f) (roblox :: any).implementMethod(class, name, f) end
	local function getter(class: string, name: string, f, set) (roblox :: any).implementProperty(class, name, f, set) end
	events("Instance", { "ChildAdded", "ChildRemoved", "DescendantAdded", "Destroying", "AncestryChanged", "Changed", "AttributeChanged" })
	events("Players", { "PlayerAdded", "PlayerRemoving" })
	events("RunService", { "PreRender", "PreAnimation", "PreSimulation", "PostSimulation", "Heartbeat", "RenderStepped", "Stepped" })
	events("RemoteEvent", { "OnServerEvent", "OnClientEvent" })
	events("UnreliableRemoteEvent", { "OnServerEvent", "OnClientEvent" })
	events("GuiObject", { "MouseEnter", "MouseLeave", "InputBegan", "InputEnded", "InputChanged", "SelectionGained", "SelectionLost" })
	events("GuiButton", { "Activated", "MouseButton1Click", "MouseButton1Down", "MouseButton1Up" })
	events("UserInputService", { "InputBegan", "InputChanged", "InputEnded", "LastInputTypeChanged", "TouchEnabledChanged", "WindowFocusReleased", "WindowFocused" })
	events("GuiService", { "MenuOpened", "MenuClosed" })
	events("InputAction", { "Pressed", "Released", "StateChanged" })
	events("Sound", { "Ended", "Loaded" })
	events("Tween", { "Completed" })
	local clock = 0
	method("Instance", "GetPropertyChangedSignal", function(i, n) return signal(i, "p:" .. n) end)
	method("Instance", "GetAttributeChangedSignal", function(i, n) return signal(i, "a:" .. n) end)
	method("Instance", "WaitForChild", function(i, n, timeout)
		local t0 = os.clock()
		while true do
			local c = i:FindFirstChild(n)
			if c then return c end
			if timeout and os.clock() - t0 > timeout then return nil end
			if os.clock() - t0 > 20 then error("WaitForChild gave up on " .. n .. " in " .. i:GetFullName()) end
			task.wait()
		end
	end)
	method("RunService", "BindToRenderStep", function(i, n, p, f) signals["bind." .. n] = f; table.insert(signals.binds, { p = p, f = f }) end)
	method("RunService", "UnbindFromRenderStep", function() end)
	method("RunService", "IsStudio", function() return true end)
	method("RunService", "IsClient", function() return true end)
	method("RunService", "IsServer", function() return true end)
	signals.binds = {} :: any
	method("Workspace", "GetServerTimeNow", function() return 1.7e9 + clock end)
	method("Workspace", "Raycast", function() return nil end)
	method("Workspace", "BulkMoveTo", function(_, parts, cfs)
		assert(#parts == #cfs, "BulkMoveTo needs one CFrame per part")
		for i = 1, #parts, 7 do parts[i].CFrame = cfs[i] end
	end)
	method("Terrain", "WriteVoxels", function(_, region, res, mats, occ)
		assert(res == 4, "voxel resolution")
		local s = region.CFrame and region.Size / 4
		assert(#mats == s.X and #mats[1] == s.Y and #mats[1][1] == s.Z, `voxel table {#mats}x{#mats[1]}x{#mats[1][1]} against region {s}`)
		H.voxels = (H.voxels or 0) + 1
	end)
	for _, n in { "Clear", "SetMaterialColor", "FillBlock", "FillRegion", "FillBall" } do method("Terrain", n, function() end) end

	-- editable meshes and images: plain tables that check their input
	local made = { meshes = 0, tris = 0, images = 0, parts = 0 }
	local function editableMesh()
		local m = { ClassName = "EditableMesh", v = 0, n = 0, faces = {} :: { any } }
		function m.BatchAdd(_, attr, data)
			local r = table.create(#data)
			if attr.Name == "Face" then
				for i, f in data do
					assert(#f == 3 or #f == 4)
					for _, x in f do assert(x >= 1 and x <= m.v, "face uses a vertex that does not exist") end
					m.faces[#m.faces + 1], r[i] = f, 1e6 + i
				end
				assert(#m.faces <= 20000, "too many triangles in one mesh")
			else
				for i in data do m.v += 1; r[i] = m.v end
				assert(m.v <= 60000, "too many vertices in one mesh")
			end
			return r
		end
		function m.BatchGetVertexAttributes(_, attr, vs) local r = {}; for i, v in vs do r[i] = { attr.Value * 1e7 + v } end; return r end
		function m.BatchSetValues(_, idsIn, values) assert(#idsIn == #values, "one value per id") end
		function m.AddVertex() m.v += 1; return m.v end
		function m.AddTriangle(_, a, b, c) m.faces[#m.faces + 1] = { a, b, c }; return #m.faces end
		function m.GetVertexUVs(_, v) return { v } end
		for _, n in { "SetUV", "SetNormal", "SetColor", "SetFaceUVs", "SetFaceNormals", "SetFaceColors", "RemoveUnused", "Destroy", "SetColorAlpha" } do m[n] = function() end end
		return m
	end
	local objects = {} :: { any }
	local Content = setmetatable({ fromObject = function(o) table.insert(objects, o); return (roblox :: any).Content.fromUri("rbxasset://" .. #objects) end }, { __index = (roblox :: any).Content })
	local function object(c: any): any return assert(objects[tonumber(string.match(c.Uri, "%d+$")) :: number], "content without an object") end
	-- BOOT_BLOCKED=1 behaves like a place saved to Roblox without "Allow Mesh / Image APIs"
	local function allowed() if process.env.BOOT_BLOCKED then error("EditableMesh and EditableImage are not enabled for this experience") end end
	method("AssetService", "CreateEditableMesh", function() allowed(); return editableMesh() end)
	-- the sound library: a snowmobile and a stranger's upload among the right answers
	method("AssetService", "SearchAudioAsync", function(_, q)
		assert(q.ClassName == "AudioSearchParams" and q.SearchKeyword ~= "" and q.MaxDuration >= q.MinDuration)
		H.searches = (H.searches or 0) + 1
		return { GetCurrentPage = function() return {
			{ Id = 11, Title = "Snowmobile Skiing Engine", Duration = 9 },
			{ Id = 12, Title = "Skiing Downhill Slide", Duration = 9 },
			{ Id = 9112000001, Title = "Skiing Snow Slope 2 (SFX)", Duration = 9 },
			{ Id = "9112000002", Title = "Blizzard Wind Howling (SFX)", Duration = 60, IsEndorsed = true },
		} end }
	end)
	method("MarketplaceService", "GetProductInfoAsync", function(_, id) return { Creator = if id > 9e9 then { CreatorType = "User", CreatorTargetId = 1, Name = "Roblox" } else { CreatorType = "User", CreatorTargetId = 5, Name = "someone" } } end)
	method("AssetService", "CreateEditableMeshAsync", function(_, c) return object(c) end)
	method("AssetService", "CreateEditableImage", function(_, o)
		allowed()
		local s = o.Size
		assert(s.X <= 1024 and s.Y <= 1024, "image too large")
		made.images += 1
		return { ClassName = "EditableImage", Size = s, Destroy = function() end, WritePixelsBuffer = function(_, p, size, b) assert(buffer.len(b) == size.X * size.Y * 4, "pixel buffer size") end }
	end)
	method("AssetService", "CreateDataModelContentAsync", function(_, c) return { Name = "Success", Value = 0 }, c end)
	method("AssetService", "CreateMeshPartAsync", function(_, c)
		made.meshes += 1; made.tris += #object(c).faces
		local p = I.new("MeshPart")
		return p
	end)
	method("AssetService", "CreateSurfaceAppearanceAsync", function() return I.new("SurfaceAppearance") end)
	method("EncodingService", "Base64Decode", H.services.EncodingService.Base64Decode)
	method("EncodingService", "DecompressBuffer", H.services.EncodingService.DecompressBuffer)
	method("EncodingService", "GetDecompressedBufferSize", function(_, b) return buffer.len(H.services.EncodingService.DecompressBuffer(nil, b)) end)
	method("HttpService", "JSONDecode", H.services.HttpService.JSONDecode)
	method("HttpService", "JSONEncode", H.services.HttpService.JSONEncode)
	method("HttpService", "GenerateGUID", function() return "test-guid" end)
	method("TweenService", "Create", function(_, inst, _, goal)
		for k, v in goal do inst[k] = v end
		local done = newSignal()
		return { Play = function() task.defer(function() done:Fire() end) end, Cancel = function() end, Pause = function() end, Destroy = function() end, Completed = done }
	end)
	method("TweenService", "GetValue", function(_, a) return a end)
	method("SoundService", "PlayLocalSound", function(_, x) assert(x:IsA("Sound")) end)
	for _, n in { "Play", "Stop", "Pause", "Resume" } do method("Sound", n, function() end) end
	for _, n in { "Emit", "Clear" } do method("ParticleEmitter", n, function() end) end
	method("Trail", "Clear", function() end)
	getter("Sound", "IsLoaded", function() return true end)
	method("UserInputService", "GetLastInputType", function() return (roblox :: any).Enum.UserInputType.Keyboard end)
	method("UserInputService", "IsKeyDown", function() return false end)
	method("UserInputService", "GetGamepadConnected", function() return false end)
	method("InputAction", "GetState", function(i) return if i.Type.Name == "Bool" then false elseif i.Type.Name == "Direction2D" then (roblox :: any).Vector2.zero else 0 end)
	for _, n in { "Select", "AddSelectionParent", "SetCore", "SetCoreGuiEnabled" } do pcall(method, "GuiService", n, function() end); pcall(method, "StarterGui", n, function() end) end
	method("GuiService", "GetGuiInset", function() return (roblox :: any).Vector2.new(0, 58), (roblox :: any).Vector2.zero end)
	method("ContextActionService", "BindAction", function() end)
	method("ContextActionService", "UnbindAction", function() end)

	method("Lighting", "GetSunDirection", function(l)
		local h, lat = (l.ClockTime - 12) * math.pi / 12, math.rad(l.GeographicLatitude)
		return (roblox :: any).Vector3.new(-math.sin(h), math.cos(h) * math.cos(lat), math.cos(h) * math.sin(lat)).Unit
	end)

	do -- newer than Lune's class list; the name is checked against the official API reference
		local start = 0
		getter("Atmosphere", "StartDistance", function() return start end, function(_, v) assert(type(v) == "number"); start = v end)
	end

	-- saves
	local saved: { [string]: any } = {}
	method("DataStoreService", "GetDataStore", function()
		return {
			GetAsync = function(_, k) return saved[k] end,
			SetAsync = function(_, k, v) saved[k] = v end,
			UpdateAsync = function(_, k, f) local v = f(if saved[k] then serde.decode("json", saved[k]) else nil); if v ~= nil then saved[k] = serde.encode("json", v) end; return v end,
		}
	end)
	method("DataStoreService", "GetRequestBudgetForRequestType", function() return 100 end)
	method("DataModel", "BindToClose", function(_, f) H.close = f end)
	getter("DataModel", "PlaceId", function() return 0 end); getter("DataModel", "JobId", function() return "job" end)

	-- one player
	local Players, RunService = dm:GetService("Players"), dm:GetService("RunService")
	local player = I.new("Player")
	player.Name, player.UserId, player.DisplayName = "Rider", 1234, "Rider"
	method("Player", "Kick", function(_, why) error("kicked: " .. tostring(why)) end)
	method("Player", "GetNetworkPing", function() return 0.05 end)
	local gui = I.new("PlayerGui"); gui.Parent = player
	Players.LocalPlayer = player
	method("Players", "GetPlayers", function() return if player.Parent then { player } else {} end)
	method("Players", "GetPlayerFromCharacter", function() return nil end)
	local cam = I.new("Camera"); cam.Parent = dm:GetService("Workspace")
	dm:GetService("Workspace").CurrentCamera, cam.ViewportSize = cam, (roblox :: any).Vector2.new(1366, 768)
	method("Camera", "WorldToViewportPoint", function() return (roblox :: any).Vector3.new(600, 300, 50), true end)
	method("Camera", "WorldToScreenPoint", function() return (roblox :: any).Vector3.new(600, 300, 50), true end)
	do -- a mouse-and-keyboard computer
		local UIS, GS = dm:GetService("UserInputService"), dm:GetService("GuiService")
		for k, v in { TouchEnabled = false, MouseEnabled = true, KeyboardEnabled = true, GamepadEnabled = false } do pcall(function() UIS[k] = v end) end
		pcall(function() GS.MenuIsOpen = false end)
		method("UserInputService", "GetFocusedTextBox", function() return nil end)
	end
	local V2 = (roblox :: any).Vector2.new
	local newInstance = { new = function(class: string, parent: any?)
		local x = I.new(class)
		if x:IsA("GuiObject") then x.AbsoluteSize, x.AbsolutePosition = V2(400, 300), V2(0, 0) end
		if x:IsA("LayerCollector") then x.AbsoluteSize = V2(1366, 768) end
		if x:IsA("TextLabel") or x:IsA("TextButton") then x.TextBounds = V2(100, 20) end
		if x:IsA("UIGridStyleLayout") then x.AbsoluteContentSize = V2(400, 300) end
		if parent then x.Parent = parent end
		return x
	end }
	local sent: { [string]: number } = {}
	for _, class in { "RemoteEvent", "UnreliableRemoteEvent" } do
		method(class, "FireServer", function(r, ...) sent[r.Name] = (sent[r.Name] or 0) + 1; signal(r, "OnServerEvent"):Fire(player, ...) end)
		method(class, "FireClient", function(r, _, ...)
			if class == "UnreliableRemoteEvent" then local b = ...; assert(type(b) ~= "buffer" or buffer.len(b) <= 900, "unreliable packet too large") end
			sent[">" .. r.Name] = (sent[">" .. r.Name] or 0) + 1; signal(r, "OnClientEvent"):Fire(...)
		end)
		method(class, "FireAllClients", function(r, ...) signal(r, "OnClientEvent"):Fire(...) end)
	end
	-- module loader, one cache per side
	local env = table.clone(H.env) :: any
	-- Lune cannot read PreferredInput, so this one service sits behind a small stand-in
	local realUis = dm:GetService("UserInputService")
	local uis = setmetatable({}, { __index = function(_, k)
		if k == "PreferredInput" then return (roblox :: any).Enum.PreferredInput.KeyboardAndMouse end
		local v = realUis[k]
		return if type(v) == "function" then function(_, ...) return v(realUis, ...) end else v
	end, __newindex = function(_, k, v) realUis[k] = v end })
	-- `game` itself: Lune has no values for the running-server properties
	local game_ = { JobId = "job", PlaceId = 0, GameId = 0, PlaceVersion = 1, PrivateServerId = "", ClassName = "DataModel", GetService = function(_, n) return if n == "UserInputService" then uis else dm:GetService(n) end, BindToClose = function(_, f) H.close = f end, IsLoaded = function() return true end }
	env.game, env.workspace, env.Content, env.Instance = game_, dm:GetService("Workspace"), Content, newInstance
	env.warn = function(...) local s = ""; for _, v in { ... } do s ..= tostring(v) .. " " end; table.insert(warned, s) end
	-- errors inside spawned threads count too
	local function guard(f) return if type(f) == "function" then function(...) local a = table.pack(...); xpcall(function() f(table.unpack(a, 1, a.n)) end, report) end else f end
	env.task = table.clone(task) :: any
	env.task.spawn = function(f, ...) return task.spawn(guard(f), ...) end
	env.task.defer = function(f, ...) return task.defer(guard(f), ...) end
	env.task.delay = function(t, f, ...) return task.delay(t, guard(f), ...) end
	env.os = table.clone(os) :: any
	env.os.clock = function() return 1000 + clock end     -- game time, so the referee sees honest speeds however fast the test runs
	env.Path2DControlPoint = { new = function(p) return { Position = p } end }
	method("Path2D", "SetControlPoints", function(_, list) assert(#list <= 250, "a Path2D holds 250 points at most") end)
	env.settings = function() return {} end
	env.TweenInfo = { new = function(...) return { ... } end }
	env.RaycastParams = { new = function() return {} end }
	env.OverlapParams = { new = function() return {} end }
	env.DateTime = { now = function() return { UnixTimestamp = 1.7e9 + clock, UnixTimestampMillis = (1.7e9 + clock) * 1000 } end }
	env.Random = H.env.Random
	local server, lastPos, lastWorld = nil :: any, nil :: any, ""
	local cache: { [string]: any } = {}
	local function run(side: string, s: any): any
		local e = table.clone(env) :: any
		e.script = s
		e.require = function(m)
			local k = side .. m:GetFullName()
			if cache[k] == nil then
				local r = run(side, m)
				cache[k] = if r == nil then true else r
				if side == "S" and m.Name == "Progress" then
					local sanitize = r.sanitize
					r.sanitize = function(...) server = sanitize(...); return server end
				end
				if side == "C" and m.Name == "Sky" then
					local apply = r.apply
					r.apply = function(meta) lastWorld = meta.id; return apply(meta) end
				end
				if side == "C" and m.Name == "UI" then
					local init = r.init
					r.init = function(cb) H.callbacks = cb; return init(cb) end
				end
			end
			return cache[k]
		end
		return luau.load(s.Source, { debugName = s:GetFullName(), environment = e, codegenEnabled = true })()
	end
	local function frames(n: number, done: (() -> boolean)?): boolean
		for _ = 1, n do
			clock += 1 / 30
			for _, k in { "Mountain", "Slot" } do
				local v = player:GetAttribute(k)
				if v ~= H["last" .. k] then H["last" .. k] = v; signal(player, "a:" .. k):Fire() end     -- attribute listeners
			end
			for _, b in signals.binds :: any do xpcall(b.f, report, 1 / 30) end
			for _, e in { "PreRender", "RenderStepped", "PreAnimation", "PreSimulation", "Stepped", "PostSimulation", "Heartbeat" } do signal(RunService, e):Fire(1 / 30, 1 / 30) end
			task.wait()
			if #errors > 0 or (done and done()) then break end
		end
		return not done or done()
	end
	local function clean() assert(#errors == 0, errors[1]) end

	H.test("server and client start, first mountain loads", function()
		task.spawn(function() xpcall(run, report, "S", dm:GetService("ServerScriptService").Server) end)
		task.spawn(function() xpcall(run, report, "S", dm:GetService("ServerScriptService").Server.Sounds) end)
		task.wait(); clean()
		player.Parent = Players
		signal(Players, "PlayerAdded"):Fire(player)
		task.spawn(function() xpcall(run, report, "C", dm:GetService("StarterPlayer").StarterPlayerScripts.Client) end)
		local ui = nil
		frames(4000, function()
			for k, v in cache do if string.find(k, "^C") and string.find(k, "UI$") then ui = v end end
			return ui ~= nil and ui.isOpen()
		end)
		clean()
		assert(ui and ui.isOpen(), "the menu never opened")
		H.ui = ui
		print(string.format("        %d meshes, %d triangles, %d images, %d terrain writes", made.meshes, made.tris, made.images, H.voxels or 0))
		local note = player.PlayerGui:FindFirstChild("ModelNote")
		assert((note ~= nil) == (process.env.BOOT_BLOCKED ~= nil), "the note about blocked models")
		assert(H.searches and H.searches > 0, "the sound search never ran")
		local picks = dm:GetService("ReplicatedStorage").SoundPicks
		assert(picks:GetAttribute("carve") == "rbxassetid://9112000001", "carve sound " .. tostring(picks:GetAttribute("carve")))
	end)
	local function mod(side: string, name: string): any
		for k, v in cache do if string.sub(k, 1, 1) == side and string.match(k, "([%w]+)$") == name then return v end end
		error("module not loaded: " .. name)
	end
	local results, notices, profile = {} :: { any }, {} :: { string }, nil :: any
	H.test("a run can be ridden, refereed and rewarded", function()
		assert(H.ui, "no ui")
		local remotes = dm:GetService("ReplicatedStorage"):FindFirstChild("Remotes")
		signal(remotes.RunResult, "OnClientEvent"):Connect(function(x) table.insert(results, x) end)
		signal(remotes.Notice, "OnClientEvent"):Connect(function(kind, text) table.insert(notices, kind .. ": " .. text) end)
		signal(remotes.Profile, "OnClientEvent"):Connect(function(p) profile = p end)
		-- the autopilot sits between the controls and the real ride code
		local Ride, tracker = mod("C", "Ride"), mod("C", "RunTracker")
		local real, trail, hint = Ride.step, nil :: any, 1
		Ride.step = function(st, inp, dt, field, features)
			lastPos = st.pos
			if trail then
				local p = trail.points
				local best, bd = hint, 1e9
				for i = hint, math.min(#p, hint + 8) do local d = (p[i].X - st.pos.X) ^ 2 + (p[i].Z - st.pos.Z) ^ 2; if d < bd then best, bd = i, d end end
				hint = best
				local d = p[math.min(#p, hint + 1 + st.speed // 26)] - st.pos
				local err = (st.yaw + (if st.switch then math.pi else 0) - math.atan2(d.X, d.Z) + math.pi) % (2 * math.pi) - math.pi
				inp = table.clone(inp)
				inp.turn, inp.brake, inp.tuck = if st.air then 0 else math.clamp(err * 2.4, -1, 1), st.speed > (if bd > 500 then 40 else 60), false
			end
			return real(st, inp, dt, field, features)
		end
		local meta = mod("C", "Field").meta(serde.decode("json", dm:GetService("ReplicatedStorage").Packs.deervalley.meta.Value))
		trail = meta.trails[1]
		H.callbacks.startRun(1, "run")
		local rode = frames(6000, function() return #results > 0 end); clean()
		assert((sent.State or 0) > 100, "rider states are not sent")
		assert((sent.RunStart or 0) >= 1, "the run never started")
		assert(rode, "the run never finished: " .. serde.encode("json", tracker.info() or {}))
		assert(results[1].ok, "refused: " .. serde.encode("json", results[1]))
		trail = nil
		frames(5); clean()
		assert(profile and profile.coins > 0, "no coins after a run")
		print(string.format("        finished in %.1f s, %d coins, %d state packets", results[1].time or 0, profile.coins, sent.State))
	end)
	H.test("shop: too expensive is refused, affordable is bought and saved", function()
		local Progress, Catalog = mod("S", "Progress"), mod("S", "Catalog")
		local cheap, dear = nil :: any, nil :: any
		for _, g in Catalog.items do
			if g.price > 0 and (not cheap or g.price < cheap.price) then cheap = g end
			if not dear or g.price > dear.price then dear = g end
		end
		local before = profile.coins
		H.callbacks.buy(dear.id); frames(8); clean()
		assert(profile.coins == before and not profile.owned[dear.id], "bought the dearest item with pocket money")
		server.coins = 5000
		H.callbacks.buy(cheap.id); frames(12); clean()
		assert(profile.owned[cheap.id] and profile.coins == 5000 - cheap.price, "the purchase did not go through")
		assert(Progress ~= nil)
	end)
	H.test("another rider shows up, moves and leaves", function()
		local remotes = dm:GetService("ReplicatedStorage"):FindFirstChild("Remotes")
		local Packet, RiderView = mod("C", "Packet"), mod("C", "RiderView")
		local made_, real = 0, RiderView.new
		RiderView.new = function(l) made_ += 1; return real(l) end
		local mine = mod("C", "Progress").look(profile)
		signal(remotes.Looks, "OnClientEvent"):Fire({ { slot = 77, userId = 2, name = "Other", mountain = player:GetAttribute("Mountain"), look = mine } }, false)
		local st = mod("C", "Ride").new("board", mod("C", "Progress").stats(profile), { pos = lastPos + (roblox :: any).Vector3.new(6, 0, 6), yaw = 0 })
		for _ = 1, 30 do
			st.pos += (roblox :: any).Vector3.new(0, 0, 0.8)
			local b = Packet.encode(st); local w = buffer.create(2 + buffer.len(b))
			buffer.writeu8(w, 0, 77); buffer.writeu8(w, 1, buffer.len(b)); buffer.copy(w, 2, b)
			signal(remotes.Riders, "OnClientEvent"):Fire(w); frames(2)
		end
		clean(); assert(made_ == 1, "the other rider was never drawn")
		signal(remotes.Looks, "OnClientEvent"):Fire({ { slot = 77 } }, false); frames(5); clean()
		RiderView.new = real
	end)
	local WANT = process.env.BOOT_MOUNTAINS or "niseko"
	for id in string.gmatch(if WANT == "all" then "niseko,courchevel,valthorens,kitzbuehel,whistler,zermatt,verbier,jackson,chamonix" else WANT, "%a+") do
		H.test("travel to " .. id .. ": locked first, then it loads and rides", function()
			H.callbacks.travel(id); frames(20); clean()
			assert(player:GetAttribute("Mountain") ~= id, "went to a locked mountain")
			server.unlocked[id] = true
			local at, m, tr = os.clock(), made.meshes, made.tris
			frames(20)
			H.callbacks.travel(id)
			frames(4000, function() return lastWorld == id and H.ui.isOpen() end); clean()
			assert(lastWorld == id, "never arrived")
			H.callbacks.startRun(2, "slalom"); frames(150); clean()
			print(string.format("        %s: %d meshes, %d triangles, %.1f s", id, made.meshes - m, made.tris - tr, os.clock() - at))
		end)
	end
	if #warned > 0 then print("        warnings: " .. table.concat(warned, " | ", 1, math.min(#warned, 6))) end
end
