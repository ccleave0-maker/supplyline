-- A tiny stand-in for the Roblox engine, for running the real game scripts headlessly in Lune.
-- Every property, method and enum the game touches is checked against Roblox's published API list,
-- so a misspelt name or a wrong value type fails here instead of in the live game.
local fs, serde, rbx, luau, process = require("@lune/fs"), require("@lune/serde"), require("@lune/roblox"), require("@lune/luau"), require("@lune/process")
local ROOT, API = process.env.GAME_ROOT, serde.decode("json", fs.readFile(process.env.API_JSON))
local E = { now = 0, errors = {}, warns = {}, stats = {} }
local STEP = 0

-- enums --------------------------------------------------------------------------
local ENUM = {}
for name, items in API.enums do
	local t = {}
	for n, v in items do t[n] = setmetatable({ Name = n, Value = v, EnumType = name }, { __tostring = function() return "Enum." .. name .. "." .. n end, __type = "EnumItem" }) end
	ENUM[name] = setmetatable(t, { __index = function(_, k) error("Enum." .. name .. " has no item " .. tostring(k), 2) end })
end
setmetatable(ENUM, { __index = function(_, k) error("no Enum." .. tostring(k), 2) end })

-- scheduler ----------------------------------------------------------------------
local queue, seq = {}, 0
local code = {} -- files are read up front: Lune's file calls yield
local function source(path) if not code[path] then code[path] = luau.compile(fs.readFile(path), { debugLevel = 2 }) end end
local function report(e) table.insert(E.errors, tostring(e)); if #E.errors < 12 then print("ERROR", string.format("t=%.2f", E.now), e) end end
local function resume(co, ...)
	if type(co) == "function" then
		local f = co
		co = coroutine.create(function(...) local ok, e = xpcall(f, function(m) return tostring(m) .. "\n" .. debug.traceback() end, ...); if not ok then report(e) end end)
	end
	local ok, e = coroutine.resume(co, ...)
	if not ok then report(tostring(e) .. "\n" .. debug.traceback(co)) end
	return co
end
local function at(t, co, ...) seq += 1; table.insert(queue, { t = t, n = seq, co = co, a = table.pack(...) }) end
local task_ = {
	wait = function(n) local s = E.now; at(E.now + (n or 0) + 1e-9, coroutine.running()); coroutine.yield(); return E.now - s end,
	spawn = function(f, ...) return resume(f, ...) end,
	defer = function(f, ...) at(E.now, f, ...); return f end,
	delay = function(n, f, ...) at(E.now + (n or 0), f, ...); return f end,
	cancel = function() end,
}
function E.flush()
	while true do
		local best
		for i, q in queue do if q.t <= E.now and (not best or q.n < queue[best].n) then best = i end end
		if not best then break end
		local q = queue[best]
		queue[best] = queue[#queue]; queue[#queue] = nil
		resume(q.co, table.unpack(q.a, 1, q.a.n))
	end
end

-- signals ------------------------------------------------------------------------
local Signal = {}; Signal.__index = Signal; Signal.__type = "RBXScriptSignal"
local function signal() return setmetatable({ l = {} }, Signal) end
function Signal:Connect(f) local c = { Connected = true, f = f }; function c.Disconnect() c.Connected = false; local i = table.find(self.l, c); if i then table.remove(self.l, i) end end; table.insert(self.l, c); return c end
function Signal:Once(f) local c; c = self:Connect(function(...) c.Disconnect(); f(...) end); return c end
function Signal:Wait() local co = coroutine.running(); self:Once(function(...) resume(co, ...) end); return coroutine.yield() end
local function fire(s, ...) for _, c in table.clone(s.l) do if c.Connected then resume(c.f, ...) end end end
E.fire = fire

-- instances ----------------------------------------------------------------------
local Inst, data = {}, setmetatable({}, { __mode = "k" })
local function typeOf(v)
	local m = type(v) == "table" and getmetatable(v)
	if type(m) == "table" and m.__type then return m.__type end
	return typeof(v)
end
local memberCache = {}
local function member(class, k)
	local mc = memberCache[class]; if not mc then mc = {}; memberCache[class] = mc end
	local hit = mc[k]; if hit ~= nil then return hit or nil end
	local c = class
	while c and API.classes[c] do
		local m = API.classes[c].m[k]
		if m then mc[k] = m; return m end
		c = API.classes[c].s
	end
	mc[k] = false
	return nil
end
local function isA(class, want) while class and API.classes[class] do if class == want then return true end; class = API.classes[class].s end; return false end
E.data = data
local methods, setters, getters, defaults = {}, {}, {}, {}
E.methods, E.setters, E.getters = methods, setters, getters
local PRIM = { bool = "boolean", string = "string", float = "number", double = "number", int = "number", int64 = "number" }
local ALIAS = { CoordinateFrame = "CFrame" }
local fallback = {
	bool = false, string = "", float = 0, double = 0, int = 0, int64 = 0, Vector3 = rbx.Vector3.zero, Vector2 = rbx.Vector2.zero, CFrame = rbx.CFrame.identity, CoordinateFrame = rbx.CFrame.identity,
	Color3 = rbx.Color3.new(1, 1, 1), UDim2 = rbx.UDim2.new(), UDim = rbx.UDim.new(),
}
Inst.__type = "Instance"
Inst.__tostring = function(s) return data[s].Name end
Inst.__index = function(s, k)
	local d = data[s]
	if k == "Name" then return d.Name end
	local g = getters[k]
	if g then local v, ok = g(s, d); if ok then return v end end
	local v = d.p[k]
	if v ~= nil then return v end
	local m = member(d.class, k)
	if m then
		if m.k == "F" then
			local f = methods[k]
			if not f then error("mock: method " .. d.class .. ":" .. k .. " not implemented", 2) end
			return f
		elseif m.k == "E" then local sg = d.sig[k]; if not sg then sg = signal(); d.sig[k] = sg end; return sg
		elseif m.k == "P" then
			if m.ns then error(d.class .. "." .. k .. " is not scriptable", 2) end
			if defaults[k] ~= nil then return defaults[k] end
			if m.c == "Enum" then return nil end
			return fallback[m.t]
		end
	end
	for _, c in d.ch do if data[c].Name == k then return c end end
	if s == E.strictIndex then return nil end
	error(tostring(k) .. " is not a valid member of " .. d.class .. " \"" .. tostring(d.Name) .. "\"", 2)
end
Inst.__newindex = function(s, k, v)
	local d = data[s]
	if d.destroyed and k == "Parent" then error("parent locked: " .. d.Name, 2) end
	if k == "Name" then if type(v) ~= "string" then error("Name must be string", 2) end; d.Name = v; return end
	if k == "ProcessReceipt" then if d.receipt then error("ProcessReceipt set twice", 2) end; d.receipt = v; return end
	if k == "Parent" then
		if v ~= nil and typeOf(v) ~= "Instance" then error("Parent must be Instance", 2) end
		if d.parent then local ch = data[d.parent].ch; local i = table.find(ch, s); if i then ch[i] = ch[#ch]; ch[#ch] = nil end end
		d.parent = v
		if v then table.insert(data[v].ch, s) end
		return
	end
	local m = member(d.class, k)
	if not m or m.k ~= "P" then error(k .. " is not a property of " .. d.class, 2) end
	if m.ro or m.ns or m.ws ~= "None" then error(d.class .. "." .. k .. " cannot be written from a script", 2) end
	local t = typeOf(v)
	if m.c == "Primitive" then if t ~= PRIM[m.t] then error(d.class .. "." .. k .. " expects " .. m.t .. ", got " .. t, 2) end; if v ~= v then error(k .. " is NaN", 2) end
	elseif m.c == "Enum" then if t ~= "EnumItem" or v.EnumType ~= m.t then error(d.class .. "." .. k .. " expects Enum." .. m.t .. ", got " .. tostring(v), 2) end
	elseif m.c == "DataType" and t ~= (ALIAS[m.t] or m.t) and m.t ~= "ContentId" and m.t ~= "Content" then error(d.class .. "." .. k .. " expects " .. m.t .. ", got " .. t, 2)
	elseif m.t == "ContentId" and t ~= "string" then error(k .. " expects string", 2)
	elseif m.c == "Class" and v ~= nil and t ~= "Instance" then error(k .. " expects Instance", 2) end
	if t == "CFrame" or t == "Vector3" then local q = if t == "CFrame" then v.Position else v; if q.X ~= q.X or q.Y ~= q.Y or q.Z ~= q.Z then error(d.class .. "." .. k .. " is NaN", 2) end end
	local f = setters[k]
	if f and f(s, d, v) then return end
	d.p[k] = v
	local cs = d.changed[k]
	if cs then fire(cs) end
end
local function create(class, name)
	if not API.classes[class] then error("unknown class " .. tostring(class), 3) end
	local s = setmetatable({}, Inst)
	data[s] = { class = class, Name = name or class, p = {}, ch = {}, sig = {}, changed = {}, attr = {}, attrSig = {} }
	E.stats.made = (E.stats.made or 0) + 1
	return s
end
E.create = create
defaults.Size = nil; defaults.LocalTransparencyModifier = 0
getters.ClassName = function(_, d) return d.class, true end
getters.Parent = function(_, d) return d.parent, true end
getters.LookVector = nil
getters.WorldPosition = function(s, d) if d.class == "Attachment" then return d.p.WorldPosition or rbx.Vector3.zero, true end; return nil, false end
setters.WorldPosition = function(s, d, v) d.p.WorldPosition = v; return true end
getters.Position = function(_, d) if isA(d.class, "BasePart") then return (d.p.CFrame or rbx.CFrame.identity).Position, true end; return nil, false end
getters.Size = function(_, d) if d.p.Size == nil and isA(d.class, "BasePart") then return rbx.Vector3.new(4, 1.2, 2), true end; return nil, false end
getters.CFrame = function(_, d) if d.p.CFrame == nil then return rbx.CFrame.identity, true end; return nil, false end
getters.Text = function(_, d) return d.p.Text or "", member(d.class, "Text") ~= nil end

function methods.IsA(s, c) if not API.classes[c] then error("IsA unknown class " .. c, 2) end; return isA(data[s].class, c) end
function methods.GetChildren(s) return table.clone(data[s].ch) end
function methods.GetDescendants(s) local o = {}; local function r(x) for _, c in data[x].ch do table.insert(o, c); r(c) end end; r(s); return o end
function methods.FindFirstChild(s, n) for _, c in data[s].ch do if data[c].Name == n then return c end end; return nil end
function methods.WaitForChild(s, n, t) local c = methods.FindFirstChild(s, n); local lim = E.now + (t or 30); while not c do if E.now > lim then if t then return nil end; error("WaitForChild timed out: " .. n, 2) end; task_.wait(0.05); c = methods.FindFirstChild(s, n) end; return c end
function methods.FindFirstChildOfClass(s, n) if not API.classes[n] then error("bad class " .. n, 2) end; for _, c in data[s].ch do if data[c].class == n then return c end end; return nil end
function methods.FindFirstAncestorOfClass(s, n) local p = data[s].parent; while p do if data[p].class == n then return p end; p = data[p].parent end; return nil end
function methods.Destroy(s) for _, c in table.clone(data[s].ch) do methods.Destroy(c) end; if data[s].parent then s.Parent = nil end; data[s].destroyed = true end
function methods.Clone(s) local d = data[s]; local n = create(d.class, d.Name); for k, v in d.p do data[n].p[k] = v end; for k, v in d.attr do data[n].attr[k] = v end; for _, c in d.ch do methods.Clone(c).Parent = n end; return n end
function methods.GetAttribute(s, k) return data[s].attr[k] end
function methods.SetAttribute(s, k, v)
	if not string.match(k, "^[%w_]+$") then error("bad attribute name " .. k, 2) end
	local d = data[s]; if d.attr[k] == v then return end
	if type(v) == "table" then error("attribute cannot be a table: " .. k, 2) end
	d.attr[k] = v; local g = d.attrSig[k]; if g then fire(g) end
end
function methods.GetAttributeChangedSignal(s, k) local d = data[s]; if not d.attrSig[k] then d.attrSig[k] = signal() end; return d.attrSig[k] end
function methods.GetPropertyChangedSignal(s, k) local d = data[s]; if not d.changed[k] then d.changed[k] = signal() end; return d.changed[k] end
function methods.Play(s) end; function methods.Stop() end; function methods.Emit() end
function methods.GetPivot(s) return methods.FindFirstChild(s, "HumanoidRootPart").CFrame end
function methods.PivotTo(s, cf) methods.FindFirstChild(s, "HumanoidRootPart").CFrame = cf end
function methods.Raycast(s, from, dir, params) if params and typeOf(params) ~= "RaycastParams" then error("Raycast params", 2) end; return nil end
function methods.BulkMoveTo(s, list, cfs, mode)
	if #list ~= #cfs then error("BulkMoveTo lengths differ", 2) end
	if mode.EnumType ~= "BulkMoveMode" then error("BulkMoveTo mode", 2) end
	E.stats.moved = math.max(E.stats.moved or 0, #list)
	for i, p in list do if data[p].destroyed then error("BulkMoveTo on destroyed " .. data[p].Name, 2) end; data[p].p.CFrame = cfs[i] end
	local c = cfs[#cfs]; if c and c.X ~= c.X then error("BulkMoveTo NaN", 2) end
end
function methods.GetServerTimeNow() return E.now end
function methods.Create(s, inst, info, goal) for k, v in goal do local m = member(data[inst].class, k); if not m then error("tween: no property " .. k, 2) end; inst[k] = v end; return create("Tween") end
function methods.AddItem(s, inst, t) at(E.now + (t or 10), function() if data[inst].parent then methods.Destroy(inst) end end) end
function methods.JSONEncode(s, v) return serde.encode("json", v) end
function methods.JSONDecode(s, v) return serde.decode("json", v) end
local guids = 0
function methods.GenerateGUID() guids += 1; return "guid" .. guids end
function methods.IsDescendantOf(s, of) local p = data[s].parent; while p do if p == of then return true end; p = data[p].parent end; return false end
-- purchases and saves. E.sale[id] = price, E.owned[userId .. ":" .. id] = pass, E.save = what the data store holds
E.sale, E.owned, E.save, E.prompts, E.fail = {}, {}, {}, {}, { read = 0, write = 0, lost = 0 }
local market
function methods.UserOwnsGamePassAsync(s, user, id) if E.fail.pass then error("HTTP 500", 2) end; return E.owned[user .. ":" .. id] == true end
function methods.GetProductInfoAsync(s, id, kind) if kind.EnumType ~= "InfoType" then error("InfoType", 2) end; return { IsForSale = E.sale[id] ~= nil, PriceInRobux = E.sale[id] } end
function methods.PromptGamePassPurchase(s, p, id) table.insert(E.prompts, { p = p, id = id, pass = true }) end
function methods.PromptProductPurchase(s, p, id) table.insert(E.prompts, { p = p, id = id }) end
function E.receipt(p, id, purchase) local old = E.realm; E.realm = nil; local out; resume(function() out = data[market].receipt({ PlayerId = p.UserId, ProductId = id, PurchaseId = purchase, CurrencySpent = 1 }) end); local by = E.now + 30; while not out and E.now < by do E.step(0.05) end; E.realm = old; return out and out.Name end
function E.closePrompt(p, id, pass, bought) if pass then if bought then E.owned[p.UserId .. ":" .. id] = true end; fire(market.PromptGamePassPurchaseFinished, p, id, bought) else fire(market.PromptProductPurchaseFinished, p.UserId, id, bought) end end
function methods.GetPlayerByUserId(s, id) for _, p in data[s].ch do if data[p].p.UserId == id then return p end end; return nil end
function methods.GetDataStore(s, name) local d = create("DataStore", name); return d end
local function stored(s, k) local v = E.save[data[s].Name .. "/" .. k]; return if v then serde.decode("json", v) else nil end
function methods.GetAsync(s, k) task_.wait(0.05); if E.fail.read > 0 then E.fail.read -= 1; error("502: API Services rejected request", 2) end; return stored(s, k) end
function methods.UpdateAsync(s, k, f)
	task_.wait(0.1)
	if E.fail.write > 0 then E.fail.write -= 1; error("502: API Services rejected request", 2) end
	f(stored(s, k)) -- the real one may run the function again when another server was faster
	local v = f(stored(s, k))
	if v ~= nil then E.save[data[s].Name .. "/" .. k] = serde.encode("json", v) end
	if E.fail.lost > 0 then E.fail.lost -= 1; error("504: no answer", 2) end
	return v
end
function methods.SetStateEnabled(s, st, on) if st.EnumType ~= "HumanoidStateType" then error("state", 2) end end
function methods.SetCoreGuiEnabled() end
function methods.IsStudio() return true end
-- humanoid / seats / characters
getters.Occupant = function(_, d) return d.occ, d.class == "Seat" end
getters.SeatPart = function(_, d) return d.seat, d.class == "Humanoid" end
getters.Sit = function(_, d) return d.seat ~= nil, d.class == "Humanoid" end
getters.MoveDirection = function(_, d) return d.p.MoveDirection or rbx.Vector3.zero, d.class == "Humanoid" end
local function unsit(h) local d = data[h]; if d.seat then data[d.seat].occ = nil; d.seat = nil end end
setters.Sit = function(s, d, v) if not v then unsit(s) end; return true end
methods.Sit = function(seat, h) if data[seat].occ then return end; unsit(h); data[seat].occ = h; data[h].seat = seat; methods.FindFirstChild(data[h].parent, "HumanoidRootPart").CFrame = seat.CFrame * rbx.CFrame.new(0, 1.8, 0) end
setters.Health = function(s, d, v)
	d.p.Health = math.clamp(v, 0, d.p.MaxHealth or 100)
	if d.p.Health <= 0 and not d.dead then d.dead = true; unsit(s); fire(s.Died) end
	return true
end
setters.CFrame = function(s, d, v)
	if d.Name == "HumanoidRootPart" and d.parent then
		local old = d.p.CFrame or rbx.CFrame.identity
		local m = v * old:Inverse()
		for _, c in data[d.parent].ch do if c ~= s and isA(data[c].class, "BasePart") then data[c].p.CFrame = m * (data[c].p.CFrame or rbx.CFrame.identity) end end
	end
	return false
end
function methods.LoadCharacterAsync(p)
	if data[p].p.Character then methods.Destroy(data[p].p.Character) end
	local c = create("Model", data[p].Name)
	local function part(n, y, size, x) local q = create("Part", n); data[q].p.CFrame = rbx.CFrame.new(x or 0, y, 0); data[q].p.Size = size; q.Parent = c; return q end
	part("HumanoidRootPart", 0, rbx.Vector3.new(2, 2, 1)); part("Head", 1.6, rbx.Vector3.new(1.2, 1.2, 1.2)); part("UpperTorso", 0.2, rbx.Vector3.new(2, 1.6, 1)); part("RightHand", -0.8, rbx.Vector3.one, 1.3)
	local arm = part("RightUpperArm", 0.4, rbx.Vector3.one, 1.3); local j = create("Motor6D", "RightShoulder"); j.Parent = arm
	local h = create("Humanoid"); data[h].p.MaxHealth, data[h].p.Health, data[h].p.WalkSpeed = 100, 100, 16; h.Parent = c
	c.Parent = E.workspace
	data[p].p.Character = c
	task_.wait(0.05)
end
getters.Character = function(_, d) return d.p.Character, d.class == "Player" end
function methods.GetPlayerFromCharacter(s, c) for _, p in data[s].ch do if data[p].p.Character == c then return p end end; return nil end
function methods.GetPlayers(s) return table.clone(data[s].ch) end
function methods.IsFriendsWithAsync() return E.friends ~= false end
function methods.GetJoinData() return {} end
-- editable meshes
E.meshes = {}
function methods.CreateEditableMesh() local m = create("EditableMesh"); data[m].mesh = { v = 0, c = 0, f = 0 }; return m end
function methods.BatchAdd(s, attr, a, b)
	local m = data[s].mesh; local kind = attr.Name; local out = {}
	local want = { Vertex = "Vector3", Color = "Color3", Face = "table" }
	for i, x in a do if typeOf(x) ~= want[kind] and type(x) ~= string.lower(want[kind]) then error("BatchAdd " .. kind .. " got " .. typeOf(x), 2) end; out[i] = (kind == "Vertex" and 1e6 or kind == "Color" and 2e6 or 3e6) + i end
	if kind == "Vertex" then m.v = #a; if m.v > 60000 then error("too many vertices", 2) end elseif kind == "Color" then m.c = #a; if #b ~= #a then error("alphas", 2) end
	else m.f = #a; if m.f > 20000 then error("too many triangles", 2) end; for _, f in a do for k = 1, 3 do if not (f[k] > 1e6 and f[k] <= 1e6 + m.v) then error("face uses a missing vertex", 2) end end end end
	return out
end
function methods.BatchSetFaceAttributes(s, ids, list) if #ids ~= #list then error("lengths", 2) end; local m = data[s].mesh; for _, f in list do for k = 1, 3 do if not (f[k] > 2e6 and f[k] <= 2e6 + m.c) then error("face colour id", 2) end end end end
function methods.CreateDataModelContentAsync(s, c) return ENUM.CreateContentResult.Success, { t = "Opaque" } end
function methods.CreateMeshPartAsync(s, c, o) assert(c, "content"); assert(o.CollisionFidelity.EnumType == "CollisionFidelity"); E.stats.meshes = (E.stats.meshes or 0) + 1; return create("MeshPart") end
function methods.Base64Decode(s, b) return buffer.fromstring(serde.decode and require("@lune/serde") and E.b64(buffer.tostring(b))) end
do
	local map = {}; for i, c in { string.byte("ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/", 1, -1) } do map[c] = i - 1 end
	function E.b64(str)
		local n = #str; local pad = if string.sub(str, -2) == "==" then 2 elseif string.sub(str, -1) == "=" then 1 else 0
		local out = buffer.create(n // 4 * 3); local src = buffer.fromstring(str); local o = 0
		for i = 0, n - 4, 4 do
			local v = map[buffer.readu8(src, i)] * 262144 + map[buffer.readu8(src, i + 1)] * 4096 + (map[buffer.readu8(src, i + 2)] or 0) * 64 + (map[buffer.readu8(src, i + 3)] or 0)
			buffer.writeu8(out, o, v // 65536); buffer.writeu8(out, o + 1, v // 256 % 256); buffer.writeu8(out, o + 2, v % 256); o += 3
		end
		return string.sub(buffer.tostring(out), 1, o - pad)
	end
end
function methods.DecompressBuffer(s, b, algo) if algo ~= ENUM.CompressionAlgorithm.Zstd then error("algo", 2) end; return buffer.fromstring(serde.decompress("zstd", buffer.tostring(b))) end

-- the shared tree ------------------------------------------------------------------
local shared_ = {}
for _, n in { "Workspace", "ReplicatedStorage", "ServerScriptService", "Players", "HttpService", "TeleportService", "AssetService", "EncodingService", "Debris", "TweenService", "MarketplaceService", "DataStoreService" } do shared_[n] = create(n) end
market = shared_.MarketplaceService
E.workspace, E.players = shared_.Workspace, shared_.Players
local terrain = create("Terrain"); terrain.Parent = E.workspace

local function mount(dir, parent, realm)
	for _, f in fs.readDir(dir) do
		local path = dir .. "/" .. f
		if fs.isDir(path) then
			local init = path .. "/init.luau"
			local s = create(if fs.isFile(init) then "ModuleScript" else "Folder", f); s.Parent = parent
			if fs.isFile(init) then data[s].file = init; source(init) end
			mount(path, s, realm)
		elseif f ~= "init.luau" and string.find(f, "%.luau$") then
			local n = string.gsub(f, "%.luau$", ""); local class = "ModuleScript"
			if string.find(n, "%.server$") then class = "Script"; n = string.gsub(n, "%.server$", "") elseif string.find(n, "%.client$") then class = "LocalScript"; n = string.gsub(n, "%.client$", "") end
			local s = create(class, n); data[s].file = path; source(path); s.Parent = parent
		end
	end
end
E.mount = mount
function E.patch(file, f) code[ROOT .. "/" .. file] = luau.compile(f(fs.readFile(ROOT .. "/" .. file)), { debugLevel = 2 }) end -- before startServer
local sharedFolder = create("Folder", "Shared"); sharedFolder.Parent = shared_.ReplicatedStorage; mount(ROOT .. "/shared", sharedFolder)

-- remotes: calls hop between realms with a small delay, like a network -------------
E.clients = {}
E.latency = 0.04
local function plain(v, depth) local t = typeOf(v); if t == "table" then if depth > 6 then error("deep remote table") end; local o = {}; for k, x in v do o[k] = plain(x, depth + 1) end; return o elseif type(v) == "function" then error("function sent through a remote") end; return v end
local function pack_(...) local a = table.pack(...); for i = 1, a.n do a[i] = plain(a[i], 1) end; return a end
function methods.FireServer(s, ...) local p = E.realm; local a = pack_(...); at(E.now + E.latency, function() E.stats.up = (E.stats.up or 0) + 1; fire(s.OnServerEvent, p, table.unpack(a, 1, a.n)) end) end
local function toClient(s, p, a) at(E.now + E.latency, function() local c = E.clients[p]; if c then E.realm = p; for _, f in table.clone(c.remote[s] or {}) do if f.Connected then resume(f.f, table.unpack(a, 1, a.n)) end end; E.realm = nil end end) end
function methods.FireClient(s, p, ...) if typeOf(p) ~= "Instance" then error("FireClient needs a player", 2) end; toClient(s, p, pack_(...)) end
function methods.FireAllClients(s, ...)
	local a = pack_(...)
	if isA(data[s].class, "UnreliableRemoteEvent") then local n = 0; for i = 1, a.n do n += if type(a[i]) == "buffer" then buffer.len(a[i]) + 4 else 9 end; E.stats.unreliable = math.max(E.stats.unreliable or 0, n); if n > 1000 then error("unreliable payload too large: " .. n, 2) end end
	for p in E.clients do toClient(s, p, a) end
end

-- one realm = one machine (server or a client) with its own modules and services -----
function E.newRealm(player)
	local R = { cache = {}, render = {}, remote = {}, services = {}, player = player, beat = signal(), rs = signal(), pre = signal(), keys = {}, move = rbx.Vector3.zero }
	local function svc(n)
		if shared_[n] then return shared_[n] end
		if not R.services[n] then R.services[n] = create(n) end
		return R.services[n]
	end
	R.svc = svc
	local run = svc("RunService")
	local rd = data[run]
	rd.sig.Heartbeat, rd.sig.RenderStepped, rd.sig.PreSimulation, rd.sig.Stepped = R.beat, R.rs, R.pre, signal()
	local uis = svc("UserInputService"); data[uis].p.KeyboardEnabled, data[uis].p.TouchEnabled = true, false
	R.cam = create("Camera"); data[R.cam].p.CFrame, data[R.cam].p.CameraType = rbx.CFrame.new(0, 9, 0), ENUM.CameraType.Custom
	local mods = {}
	local env
	local G = setmetatable({}, { __type = "Instance", __index = function(_, k)
		if k == "GetService" then return function(_, n) if not API.classes[n] then error("no service " .. tostring(n), 2) end; return svc(n) end end
		if k == "PlaceId" then return 0 elseif k == "PrivateServerId" then return "" elseif k == "PrivateServerOwnerId" then return 0 end
		if k == "BindToClose" then return function() end end
		error("game." .. tostring(k), 2)
	end })
	-- per-realm views of a few shared objects
	local ws = setmetatable({}, { __type = "Instance", __index = function(_, k) if k == "CurrentCamera" then return R.cam elseif k == "Terrain" then return terrain end; local v = E.workspace[k]; if type(v) == "function" then return function(_, ...) return v(E.workspace, ...) end end; return v end, __newindex = function(_, k, v) E.workspace[k] = v end })
	data[ws] = data[E.workspace]
	local I = { new = function(class, parent) if API.classes[class] and table.find(API.classes[class].tags, "NotCreatable") then error("cannot create " .. class, 2) end; local s = create(class); if parent then s.Parent = parent end; return s end }
	local function req(s)
		if typeOf(s) ~= "Instance" then error("require needs a module, got " .. typeOf(s), 2) end
		local d = data[s]
		if d.class == "PlayerModuleMock" then return d.api end
		if d.class ~= "ModuleScript" then error("require on " .. d.class .. " " .. d.Name, 2) end
		if R.cache[s] == nil then
			if d.api then R.cache[s] = d.api else
				if d.loading then error("circular require: " .. d.Name, 2) end
				d.loading = true
				local r = E.load(s, env); d.loading = nil
				if r == nil then error("module returned nothing: " .. d.Name, 2) end
				R.cache[s] = r
			end
		end
		return R.cache[s]
	end
	R.require = req
	local mathx = table.clone(math)
	mathx.noise = function(x, y, z) x, y, z = x or 0, y or 0, z or 0; return (math.sin(x * 1.9 + y * 7.1 + 1.3) + math.sin(x * 3.7 - y * 2.9 + z)) * 0.35 end
	local RP = { new = function() return setmetatable({}, { __type = "RaycastParams" }) end }
	local real = {}
	env = {
		game = G, workspace = ws, Instance = I, Enum = ENUM, task = task_, math = mathx, typeof = typeOf, require = req, RaycastParams = RP,
		CFrame = rbx.CFrame, Vector3 = rbx.Vector3, Vector2 = rbx.Vector2, Color3 = rbx.Color3, UDim2 = rbx.UDim2, UDim = rbx.UDim, NumberRange = rbx.NumberRange,
		ColorSequence = rbx.ColorSequence, NumberSequence = rbx.NumberSequence, NumberSequenceKeypoint = rbx.NumberSequenceKeypoint,
		TweenInfo = { new = function() return {} end }, Font = { fromEnum = function(e) assert(e.EnumType == "Font"); return setmetatable({}, { __type = "Font" }) end },
		Content = { fromObject = function(o) assert(typeOf(o) == "Instance"); return { o = o } end },
		os = setmetatable({ clock = function() return E.now end, time = function() return 1e9 + math.floor(E.now) end }, { __index = os }),
		Random = { new = function(seed) local s = (math.floor(seed or (E.now * 1000 + 7)) % 2147483646) + 1; local r = {}
			local function u() s = s * 48271 % 2147483647; return s / 2147483647 end; u()
			function r:NextNumber(a, b) return if a then a + (b - a) * u() else u() end
			function r:NextInteger(a, b) return a + math.min(b - a, math.floor(u() * (b - a + 1))) end
			function r:Shuffle(t) for i = #t, 2, -1 do local j = self:NextInteger(1, i); t[i], t[j] = t[j], t[i] end end
			return r end },
		warn = function(...) table.insert(E.warns, table.concat({ ... }, " ") ) end, print = print,
	}
	R.env = env
	methods.IsServer = function() return E.realm == nil end
	function R.exec(s) return E.load(s, env) end
	return R
end
function E.load(s, env)
	local d = data[s]
	local e = table.clone(env); e.script = s
	return luau.load(code[d.file], { debugName = d.Name, environment = e, injectGlobals = true })()
end
-- signals of remotes and render steps belong to the machine that connected them
local rawConnect = Signal.Connect
function Signal:Connect(f)
	if E.realm and self.remote then local c = E.clients[E.realm]; local l = c.remote[self.remote]; if not l then l = {}; c.remote[self.remote] = l end; local h = { Connected = true, f = f }; function h.Disconnect() h.Connected = false end; table.insert(l, h); return h end
	return rawConnect(self, f)
end
getters.OnClientEvent = function(s, d) if not d.sig.OnClientEvent then local g = signal(); g.remote = s; d.sig.OnClientEvent = g end; return d.sig.OnClientEvent, true end
function methods.BindToRenderStep(s, name, prio, f) if type(prio) ~= "number" then error("priority", 2) end; local R = E.clients[E.realm]; for i, r in R.render do if r.name == name then table.remove(R.render, i) end end; table.insert(R.render, { name = name, p = prio, f = f }); table.sort(R.render, function(a, b) return a.p < b.p end) end
function methods.IsKeyDown(s, k) assert(k.EnumType == "KeyCode"); return E.clients[E.realm].keys[k.Name] == true end
function methods.IsGamepadButtonDown(s, g, k) assert(g.EnumType == "UserInputType" and k.EnumType == "KeyCode"); return false end
function methods.GetFocusedTextBox() return nil end
function methods.GetLastInputType() return ENUM.UserInputType.Keyboard end
getters.LocalPlayer = function() return E.realm, true end

function E.addPlayer(name)
	local p = create("Player", name); data[p].p.DisplayName, data[p].p.UserId = name, #data[E.players].ch + 1
	local ps = create("PlayerScripts"); ps.Parent = p
	local pg = create("PlayerGui"); pg.Parent = p
	p.Parent = E.players
	local R = E.newRealm(p); E.clients[p] = R
	local pm = create("ModuleScript", "PlayerModule"); pm.Parent = ps
	data[pm].api = { GetControls = function() return { GetMoveVector = function() return R.move end, Enable = function() end, Disable = function() end } end }
	local cf = create("Folder", "Client"); cf.Parent = ps; mount(ROOT .. "/client", cf)
	fire(E.players.PlayerAdded, p)
	E.realm = p
	resume(function() R.exec(cf:FindFirstChild("Main")) end)
	E.realm = nil
	return p, R, cf
end
function E.startServer()
	local R = E.newRealm(nil); E.server = R
	local sf = create("Folder", "Server"); sf.Parent = shared_.ServerScriptService; mount(ROOT .. "/server", sf)
	resume(function() R.exec(sf:FindFirstChild("Main")) end)
	return R, sf
end
-- threads must resume inside the machine they belong to
do
	local rawAt = at
	at = function(t, co, ...) local realm = E.realm; local a = table.pack(...); rawAt(t, function() local old = E.realm; E.realm = realm; resume(co, table.unpack(a, 1, a.n)); E.realm = old end) end
	task_.wait = function(n) local s = E.now; at(E.now + (n or 0) + 1e-9, coroutine.running()); coroutine.yield(); return E.now - s end
	task_.defer = function(f, ...) at(E.now, f, ...); return f end
	task_.delay = function(n, f, ...) at(E.now + (n or 0), f, ...); return f end
end
function E.key(p, name, down)
	local R = E.clients[p]; R.keys[name] = down or nil
	local uis = R.svc("UserInputService"); E.realm = p
	local input = { KeyCode = ENUM.KeyCode[name], UserInputType = ENUM.UserInputType.Keyboard }
	fire(if down then uis.InputBegan else uis.InputEnded, input, false); E.realm = nil
end
function E.mouse(p, down) local R = E.clients[p]; local uis = R.svc("UserInputService"); E.realm = p; fire(if down then uis.InputBegan else uis.InputEnded, { KeyCode = setmetatable({ Name = "Unknown", Value = 0, EnumType = "KeyCode" }, { __type = "EnumItem" }), UserInputType = ENUM.UserInputType.MouseButton1 }, false); E.realm = nil end
function E.step(dt)
	E.now += dt
	E.flush()
	fire(E.server.beat, dt)
	for p, R in E.clients do
		E.realm = p
		for _, r in table.clone(R.render) do resume(r.f, dt) end
		fire(R.rs, dt); fire(R.pre, dt)
		E.realm = nil
	end
end
E.ENUM = ENUM; E.rbx = rbx
return E
