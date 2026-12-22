--!strict
-- Golden snowflakes hanging over the trails. Touch one, the server checks and pays.
local ReplicatedStorage = game:GetService("ReplicatedStorage")
local Shared = ReplicatedStorage:WaitForChild("Shared")
local Layout = require(Shared:WaitForChild("Layout"))
local Net = require(Shared:WaitForChild("Net"))
local Progress = require(Shared:WaitForChild("Progress"))
local Assets = require(script.Parent:WaitForChild("Assets"))
local UI = require(script.Parent:WaitForChild("UI"))

local SHOW, REACH, AGAIN = 700, 9.5, 62
local Collectibles = {}
local remotes = Net.wait()
type Flake = { trail: number, index: number, pos: Vector3, back: number, handle: any, phase: number }
local flakes: { Flake } = {}
local pool: { any } = {}
local folder: Folder? = nil
local found: { [string]: number } = {}
local worldId, clock, cursor = "", 0, 0
local last: Vector3? = nil

remotes.Profile.OnClientEvent:Connect(function(p: any)
	local m = p.mountains and p.mountains[worldId]
	found = if m then m.flakes else {}
end)

local function hide(f: Flake)
	if f.handle then
		f.handle.model.Parent = nil
		table.insert(pool, f.handle)
		f.handle = nil
	end
end
function Collectibles.clear()
	for _, f in flakes do hide(f) end
	table.clear(flakes)
	last = nil
end

function Collectibles.load(world: any, layout: Layout.Layout)
	Collectibles.clear()
	if not folder then
		local n = Instance.new("Folder")
		n.Name, n.Parent = "Flakes", workspace
		folder = n
	end
	worldId = world.id
	for t, lay in layout.trails do
		for i, f in lay.flakes do
			local y = world.field:height(f.pos.X, f.pos.Z) + f.lift
			table.insert(flakes, { trail = t, index = i, pos = Vector3.new(f.pos.X, y, f.pos.Z), back = 0, handle = nil, phase = (t * 1.7 + i) % 6.28 })
		end
	end
end

local function near(p: Vector3, a: Vector3, b: Vector3): boolean -- distance to the path since the last frame, so speed never skips one
	local d = b - a
	local l = d:Dot(d)
	local t = if l > 0 then math.clamp((p - a):Dot(d) / l, 0, 1) else 0
	local e = p - (a + d * t)
	return e.X * e.X + e.Z * e.Z < REACH * REACH and math.abs(e.Y) < REACH + 3
end

function Collectibles.step(dt: number, pos: Vector3)
	clock += dt
	local from = last or pos
	if (pos - from).Magnitude > 60 then from = pos end
	last = pos
	local body = pos + Vector3.new(0, 2.5, 0)
	-- a few models a frame appear or disappear, the rest just turn
	for _ = 1, math.min(6, #flakes) do
		cursor = cursor % #flakes + 1
		local f = flakes[cursor]
		local show = clock >= f.back and (f.pos - pos).Magnitude < SHOW
		if show and not f.handle then
			f.handle = table.remove(pool) or Assets.make("Flake")
			f.handle.model.Parent = folder
		elseif not show and f.handle then
			hide(f)
		end
	end
	for _, f in flakes do
		if f.handle then
			local new = not bit32.btest(found[Progress.key(f.trail)] or 0, bit32.lshift(1, f.index - 1))
			local bob = math.sin(clock * 1.8 + f.phase) * 0.5
			Assets.place(f.handle, CFrame.new(f.pos + Vector3.new(0, bob, 0)) * CFrame.Angles(0, clock * (if new then 1.6 else 0.7) + f.phase, 0))
			if near(f.pos, from + Vector3.new(0, 2.5, 0), body) then
				f.back = clock + AGAIN
				hide(f)
				remotes.Flake:FireServer(f.trail, f.index)
				UI.event("flake", { trail = f.trail, index = f.index, new = new })
			end
		end
	end
end
return Collectibles
