-- Loads the game's own modules in Lune with Roblox datatypes and small fake services.
local fs = require("@lune/fs")
local luau = require("@lune/luau")
local roblox = require("@lune/roblox")
local task = require("@lune/task")
local serde = require("@lune/serde")
local H = { root = "src", cache = {} :: { [string]: any }, services = {} :: { [string]: any } }

local node: (string) -> any
local meta = {
	__index = function(self, k)
		local path = rawget(self, "__path")
		if k == "Name" then return (string.match(path, "[^/]+$")) end
		if k == "Parent" then return node((string.match(path, "^(.*)/[^/]+$"))) end
		if k == "WaitForChild" or k == "FindFirstChild" then return function(_, n) return node(path .. "/" .. n) end end
		return node(path .. "/" .. k)
	end,
}
node = function(path) return setmetatable({ __path = path }, meta) end
H.node = node

local function file(path)
	for _, p in { path .. ".luau", path .. "/init.luau", path .. "/init.client.luau", path .. "/init.server.luau" } do
		if fs.isFile(p) then return p end
	end
	error("no module at " .. path)
end

H.env = {} :: { [string]: any }
for _, k in { "Vector3", "Vector2", "CFrame", "Color3", "UDim", "UDim2", "Enum", "Instance", "NumberRange", "NumberSequence", "NumberSequenceKeypoint", "ColorSequence", "ColorSequenceKeypoint", "Ray", "Region3", "Rect", "BrickColor", "PhysicalProperties", "Font" } do
	H.env[k] = (roblox :: any)[k]
end
H.env.task = task
H.env.warn = warn
H.env.typeof = typeof
H.env.workspace = {}
H.services.ReplicatedStorage = { Shared = node("src/shared"), WaitForChild = function(self, n) return (self :: any)[n] end, FindFirstChild = function(self, n) return rawget(self, n) end }
H.services.EncodingService = {
	Base64Decode = function(_, b) return serde.decompress and buffer.fromstring(H.b64(if type(b) == "buffer" then buffer.tostring(b) else b)) end,
	DecompressBuffer = function(_, b) return buffer.fromstring(serde.decompress("zstd", buffer.tostring(b))) end,
}
H.services.HttpService = { JSONDecode = function(_, s) return serde.decode("json", s) end, JSONEncode = function(_, t) return serde.encode("json", t) end }
H.env.game = { GetService = function(_, n) return H.services[n] or error("harness has no service " .. n) end }
H.env.Random = {
	new = function(seed: number?)
		local s = (seed or 1) % 2147483647
		if s <= 0 then s += 2147483646 end
		local r = {}
		local function n() s = (s * 48271) % 2147483647; return s / 2147483647 end
		function r.NextNumber(_, a: number?, b: number?) local v = n(); return if a then a + v * ((b :: number) - a) else v end
		function r.NextInteger(_, a: number, b: number) return a + math.floor(n() * (b - a + 1)) end
		return r
	end,
}

local map = {}
for i = 1, 64 do map[string.byte("ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/", i)] = i - 1 end
function H.b64(s: string): string
	local n = #s // 4 * 3 - (if string.sub(s, -2) == "==" then 2 elseif string.sub(s, -1) == "=" then 1 else 0)
	local b, o = buffer.create(n + 3), 0
	for i = 1, #s, 4 do
		local a, c, d, e = string.byte(s, i, i + 3)
		local v = (map[a] or 0) * 262144 + (map[c] or 0) * 4096 + (map[d] or 0) * 64 + (map[e] or 0)
		buffer.writeu8(b, o, v // 65536); buffer.writeu8(b, o + 1, v // 256 % 256); buffer.writeu8(b, o + 2, v % 256); o += 3
	end
	return buffer.readstring(b, 0, n)
end

function H.require(what: any): any
	local path = if type(what) == "string" then what else rawget(what, "__path")
	if H.cache[path] ~= nil then return H.cache[path] end
	local f = file(path)
	local env = table.clone(H.env) -- Lune ignores metatables on environments
	env.script, env.require = node(path), H.require
	local fn = luau.load(fs.readFile(f), { debugName = f, environment = env :: any, codegenEnabled = true })
	local r = fn()
	H.cache[path] = if r == nil then true else r
	return r
end
H.env.require = H.require

-- A pack or asset folder on disk, read the way the game reads its StringValues.
function H.folder(dir: string): any
	local kids = {}
	for _, n in fs.readDir(dir) do
		local name = string.match(n, "^(.*)%.txt$")
		if name then kids[name] = { Name = name, ClassName = "StringValue", Value = fs.readFile(dir .. "/" .. n), IsA = function(_, c) return c == "StringValue" end } end
	end
	return {
		Name = string.match(dir, "[^/]+$"),
		FindFirstChild = function(_, n) return kids[n] end,
		WaitForChild = function(_, n) return kids[n] or error("no " .. n) end,
		GetChildren = function() local r = {}; for _, v in kids do table.insert(r, v) end; return r end,
	}
end

local passed, failed = 0, 0
function H.test(name: string, fn: () -> ())
	local ok, err = xpcall(fn, function(e) return tostring(e) .. "\n" .. debug.traceback() end)
	if ok then passed += 1; print("  ok    " .. name) else failed += 1; print("  FAIL  " .. name .. "\n" .. tostring(err)) end
end
function H.done(): number print(string.format("%d passed, %d failed", passed, failed)); return failed end
return H
