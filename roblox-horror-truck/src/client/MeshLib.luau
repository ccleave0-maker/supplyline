--!strict
-- Turns the packed Blender meshes (Shared.MeshData) into MeshParts when the game loads.
local AssetService, EncodingService, RS = game:GetService("AssetService"), game:GetService("EncodingService"), game:GetService("ReplicatedStorage")
local Data = RS:WaitForChild("Shared"):WaitForChild("MeshData")
local MeshLib = { blocked = false, done = 0, total = 0 }

type Mesh = { center: Vector3, template: MeshPart | Part }
local lib: { [string]: Mesh } = {}
local keep: { Instance } = {} -- editable meshes that must outlive their parts
local store = Instance.new("Folder")

local GLOW = { truck_lens = 0, lightbar_lens = 0, flood_lens = 0, sw_eyes = 1, cr_eyes = 1, flare_tip = 1, stove_fire = 1 }
local GLASS = { truck_glass = 0.82 }
local ROUGH = { road = Enum.Material.Snow, road_b = Enum.Material.Snow, lot = Enum.Material.Snow, ground_0 = Enum.Material.Snow, ground_1 = Enum.Material.Snow,
	cave_hall = Enum.Material.Slate, cave_stone = Enum.Material.Slate, cave_tunnel = Enum.Material.Slate, cave_floor = Enum.Material.Slate, cave_mouth = Enum.Material.Slate, cave_rubble = Enum.Material.Slate }

export type Raw = { nv: number, nt: number, pos: { Vector3 }, col: { Color3 }, faces: { { number } } }
-- layout after inflate: x,y,z u16[nv] | r,g,b u8[nv] | i0,i1,i2 u16[nt]
function MeshLib.decode(d: any): Raw
	local raw = EncodingService:DecompressBuffer(EncodingService:Base64Decode(buffer.fromstring(d.data)), Enum.CompressionAlgorithm.Zstd)
	local nv, nt = d.nv, d.nt
	local sx, sy, sz = d.size[1], d.size[2], d.size[3]
	local pos, col, faces = table.create(nv), table.create(nv), table.create(nt)
	local c = nv * 6
	local f = c + nv * 3
	for i = 0, nv - 1 do
		pos[i + 1] = Vector3.new(
			(buffer.readu16(raw, i * 2) / 65535 - 0.5) * sx,
			(buffer.readu16(raw, (nv + i) * 2) / 65535 - 0.5) * sy,
			(buffer.readu16(raw, (nv * 2 + i) * 2) / 65535 - 0.5) * sz)
		col[i + 1] = Color3.fromRGB(buffer.readu8(raw, c + i), buffer.readu8(raw, c + nv + i), buffer.readu8(raw, c + nv * 2 + i))
	end
	for i = 0, nt - 1 do
		faces[i + 1] = { buffer.readu16(raw, f + i * 2) + 1, buffer.readu16(raw, f + (nt + i) * 2) + 1, buffer.readu16(raw, f + (nt * 2 + i) * 2) + 1 }
	end
	return { nv = nv, nt = nt, pos = pos, col = col, faces = faces }
end

local function build(name: string, d: any, recolor: ((Color3) -> Color3)?): MeshPart
	local r = MeshLib.decode(d)
	if recolor then for i, c in r.col do r.col[i] = recolor(c) end end
	local mesh = AssetService:CreateEditableMesh() :: any
	assert(mesh, "no editable memory left")
	local vid = mesh:BatchAdd(Enum.MeshAttribute.Vertex, r.pos)
	local alpha = table.create(r.nv, 1)
	local cid = mesh:BatchAdd(Enum.MeshAttribute.Color, r.col, alpha)
	local fv, fc = table.create(r.nt), table.create(r.nt)
	for i, f in r.faces do
		fv[i] = { vid[f[1]], vid[f[2]], vid[f[3]] }
		fc[i] = { cid[f[1]], cid[f[2]], cid[f[3]] }
	end
	local fid = mesh:BatchAdd(Enum.MeshAttribute.Face, fv)
	mesh:BatchSetFaceAttributes(fid, fc)
	-- sealed copy: no per-device editable budget. Falls back to keeping the editable mesh alive
	local content: any = nil
	pcall(function()
		local ok, c = (AssetService :: any):CreateDataModelContentAsync((Content :: any).fromObject(mesh))
		if ok == (Enum :: any).CreateContentResult.Success then content = c end
	end)
	local held = content == nil
	if held then content = (Content :: any).fromObject(mesh) end
	local part = (AssetService :: any):CreateMeshPartAsync(content, { CollisionFidelity = Enum.CollisionFidelity.Box, RenderFidelity = Enum.RenderFidelity.Precise }) :: MeshPart
	if held then table.insert(keep, mesh) else mesh:Destroy() end
	return part
end

local function dress(name: string, p: BasePart)
	p.Name = name
	p.Anchored, p.CanCollide, p.CanTouch, p.CanQuery = true, false, false, false
	p.Material = Enum.Material.SmoothPlastic
	p.Color = Color3.new(1, 1, 1)
	p.CastShadow = not (string.find(name, "ground") or name == "road" or name == "road_b" or name == "lot" or name == "flake" or name == "grass" or string.find(name, "sw_teeth"))
	if string.find(name, "pine") or string.find(name, "rock") or string.find(name, "dead") or name == "bush" or name == "grass" then
		p.Material = Enum.Material.Snow -- matte and a little grainy, never shiny plastic
		if not string.find(name, "rock") and p:IsA("MeshPart") then p.DoubleSided = true end
	end
	if (GLOW :: any)[name] == 1 then p.Material = Enum.Material.Neon end
	if (GLOW :: any)[name] == 0 then p.CastShadow = false end
	if (GLASS :: any)[name] then p.Transparency = (GLASS :: any)[name]; p.CastShadow = false; p.Reflectance = 0.04 end
	if (ROUGH :: any)[name] then p.Material = (ROUGH :: any)[name] end
end

function MeshLib.load(onStep: (number) -> ())
	local mods = Data:GetChildren()
	MeshLib.total = #mods
	-- creatures and truck first: they matter most if a device runs short of memory
	table.sort(mods, function(a, b)
		local function w(n: string): number return if string.find(n, "^truck") or string.find(n, "^trailer") then 0 elseif string.find(n, "^sw_") then 1 else 2 end
		local x, y = w(a.Name), w(b.Name)
		return if x ~= y then x < y else a.Name < b.Name
	end)
	local slice = os.clock()
	for i, m in mods do
		local d = (require :: any)(m)
		local ok, res = pcall(build, m.Name, d)
		local part: any = res
		if not ok then
			if not MeshLib.blocked then warn("Mesh building failed. Turn on Experience Settings > Security > Allow Mesh / Image APIs.", res) end
			MeshLib.blocked = true
			part = Instance.new("Part")
			part.Color = Color3.fromRGB(60, 56, 52)
		end
		part.Size = Vector3.new(d.size[1], d.size[2], d.size[3])
		dress(m.Name, part)
		if not ok then part.Color = Color3.fromRGB(60, 56, 52) end
		part.Parent = store
		lib[m.Name] = { center = Vector3.new(d.center[1], d.center[2], d.center[3]), template = part }
		MeshLib.done = i
		if os.clock() - slice > 0.012 then
			onStep(i / #mods)
			task.wait()
			slice = os.clock()
		end
	end
	onStep(1)
end

function MeshLib.center(name: string): Vector3 return lib[name].center end
-- the same mesh with its rust-red paint swapped for another colour. Rust, dirt, chrome and snow stay as they are
local painted: { [string]: MeshPart | Part } = {}
function MeshLib.paint(name: string, id: string, color: Color3?, at: CFrame, parent: Instance): BasePart
	if not color or MeshLib.blocked then return MeshLib.new(name, at, parent) end
	local key = name .. "#" .. id
	if not painted[key] then
		local ok, res = pcall(build, name, (require :: any)(Data:FindFirstChild(name)), function(c: Color3): Color3
			local red = if c.R > 0.02 then (c.R - (c.G + c.B) / 2) / c.R else 0
			local w = math.clamp((red - 0.52) / 0.16, 0, 1)
			if w == 0 then return c end
			local k = c.R / 0.369 -- how light or worn the old paint was here
			return c:Lerp(Color3.new(math.min(1, color.R * k), math.min(1, color.G * k), math.min(1, color.B * k)), w)
		end)
		if not ok then return MeshLib.new(name, at, parent) end
		local t = lib[name].template
		res.Size = t.Size
		dress(name, res)
		res.Parent = store
		painted[key] = res
	end
	local p = painted[key]:Clone() :: BasePart
	p.CFrame = at * CFrame.new(lib[name].center)
	p.Parent = parent
	return p
end

function MeshLib.has(name: string): boolean return lib[name] ~= nil end

-- one more copy of a mesh. `at` places the mesh's own origin (its pivot in Blender)
function MeshLib.new(name: string, at: CFrame?, parent: Instance?): BasePart
	local m = assert(lib[name], "missing mesh " .. name)
	local p = m.template:Clone() :: BasePart
	if at then p.CFrame = at * CFrame.new(m.center) end
	p.Parent = parent or workspace
	return p
end

return MeshLib
