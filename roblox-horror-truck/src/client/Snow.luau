--!strict
-- Falling snow. Real little meshes, so only a lamp makes them visible, and they stay out of the truck and the houses.
local RS, UIS = game:GetService("ReplicatedStorage"), game:GetService("UserInputService")
local Shared = RS:WaitForChild("Shared")
local State, Spec, WorldGen, LobbySpec, Config, Road = require(Shared.State), require(Shared.TruckSpec), require(Shared.WorldGen), require(Shared.LobbySpec), require(Shared.Config), require(Shared.Road)
local MeshLib, View, WorldView = require(script.Parent.MeshLib), require(script.Parent.View), require(script.Parent.WorldView)
local Snow = { amount = 1 }
local SIZE = Vector3.new(84, 44, 84)
local AWAY = CFrame.new(0, -9000, 0)
local clumps: { BasePart } = {}
local at: { Vector3 }, turn: { CFrame }, drift: { number }, frames: { CFrame } = {}, {}, {}, {}
local clock = 0

type Dry = { inv: CFrame, half: Vector3 } -- a box no flake may enter
local dry: { Dry } = {}
local function keepDry(cf: CFrame, size: Vector3) table.insert(dry, { inv = cf:Inverse(), half = size / 2 + Vector3.new(2.4, 1.6, 2.4) }) end
local function house(kind: string, cf: CFrame)
	local h = (WorldGen.HALF :: any)[kind] :: Vector3
	keepDry(cf * CFrame.new(0, 9, 0), Vector3.new(h.X * 2, if kind == "house_b" then 26 else 18, h.Z * 2))
	if kind == "station" then keepDry(cf * CFrame.new(0, 6, 21), Vector3.new(24, 14, 13)) end -- under the canopy
end

local function start()
	local folder = Instance.new("Folder")
	folder.Name = "Snow"
	folder.Parent = workspace
	local rng = Random.new()
	for i = 1, if UIS.TouchEnabled and not UIS.KeyboardEnabled then 130 else 340 do
		local p = MeshLib.new("flake", AWAY, folder)
		p.CastShadow = false
		clumps[i], at[i] = p, Vector3.new(rng:NextNumber(-0.5, 0.5), rng:NextNumber(-0.5, 0.5), rng:NextNumber(-0.5, 0.5)) * SIZE
		turn[i], drift[i], frames[i] = CFrame.Angles(rng:NextNumber(0, 6), rng:NextNumber(0, 6), 0), rng:NextNumber(0.7, 1.3), AWAY
	end
end

function Snow.step(dt: number, driving: boolean)
	if #clumps == 0 then start() end
	clock += dt
	local cam = workspace.CurrentCamera.CFrame
	local eye = cam.Position + cam.LookVector * 22 -- most of them where you look
	table.clear(dry)
	if driving then
		keepDry(CFrame.new(0, 8.5, 13.5), Vector3.new(9.4, 11, 53))
		keepDry(CFrame.new(0, 6, -19.5), Vector3.new(7, 5, 11))
		for _, st in WorldView.nearAll(260) do if st.kind ~= "cave" then house(st.kind, WorldView.stopCF(st)) end end
		local past = View.pose.s - Config.ROUTE
		if past > -400 and past < Config.Cave.exit + 400 then -- nor under the mountain
			keepDry(Road.place(View.frame, Config.ROUTE + Config.Cave.exit / 2, 0), Vector3.new(260, 200, Config.Cave.exit))
		end
	else
		house("station", LobbySpec.station)
	end
	-- gusts, plus the road rushing past
	local gust = math.noise(clock * 0.21, 3.7)
	local wind = Vector3.new(5 + gust * 13, -8.5 - math.abs(gust) * 4, 3 + math.noise(clock * 0.17, 9.1) * 8)
	local pose = View.pose
	if driving then wind += Vector3.new(math.sin(pose.h) * pose.v, 0, math.cos(pose.h) * pose.v) end
	for i, p in at do
		local q = p + wind * (dt * drift[i])
		-- wrap round the camera, so a few hundred clumps fill the whole night
		local d = q - eye
		q = eye + Vector3.new((d.X + SIZE.X / 2) % SIZE.X - SIZE.X / 2, (d.Y + SIZE.Y / 2) % SIZE.Y - SIZE.Y / 2, (d.Z + SIZE.Z / 2) % SIZE.Z - SIZE.Z / 2)
		at[i] = q
		local show = q.Y > -1 and (q - cam.Position).Magnitude > 4 -- never a plate-sized flake on the lens
		if show then
			for _, b in dry do
				local l = b.inv * q
				if math.abs(l.X) < b.half.X and math.abs(l.Y) < b.half.Y and math.abs(l.Z) < b.half.Z then show = false; break end
			end
		end
		frames[i] = if show then turn[i] + q else AWAY
	end
	workspace:BulkMoveTo(clumps, frames, Enum.BulkMoveMode.FireCFrameChanged)
end

return Snow
