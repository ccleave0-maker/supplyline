--!strict
-- Turns the Blender models in ReplicatedStorage.AssetPack into MeshParts while the game loads.
-- If the mesh or image API is not available, every model still appears as simple smooth parts.
-- Optional: MeshParts named <Asset>__<Material> in ReplicatedStorage.ImportedAssets (from assets/SummitSend_Props.glb) are used first.
local AssetService = game:GetService("AssetService")
local HttpService = game:GetService("HttpService")
local ReplicatedStorage = game:GetService("ReplicatedStorage")
local UserInputService = game:GetService("UserInputService")

local Codec = require(ReplicatedStorage:WaitForChild("Shared"):WaitForChild("Codec"))

export type HandlePart = { part: BasePart, offset: CFrame }
export type Handle = { model: Model, parts: { HandlePart } }
export type Template = { part: BasePart, offset: Vector3, size: Vector3, tint: number } -- tint: 0 own colour, 1 main, 2 accent
type PartInfo = Codec.MeshInfo & { m: string, tex: string?, alpha: number?, two: number?, tint: number?, refl: number?, trans: number?, c: { number }, avg: { number } }

local Assets = {}
Assets.touch = UserInputService.TouchEnabled and not UserInputService.MouseEnabled

local templates: { [string]: { Template } } = {}
local NONE: { Template } = {}
local surfaces: { [string]: SurfaceAppearance } = {}
local species: { string } = {}
local meshWins, meshFails, imageWins, imageFails = 0, 0, 0, 0
local opaque = true -- finished content instead of live editable objects

local told: { [string]: boolean } = {}
local function report(what: string, err: any)
	if told[what] then return end
	told[what] = true
	warn(`[Summit Send] {what} did not load, using simple shapes instead. Most likely fix: Experience Settings > Security > Allow Mesh / Image APIs. ({err})`)
end
function Assets.meshesOff(): boolean return meshWins == 0 and meshFails >= 2 end
function Assets.imagesOff(): boolean return imageWins == 0 and imageFails >= 2 end

-- Yields whenever a slice of work has used its share of the frame.
local slice = os.clock()
function Assets.breathe()
	if os.clock() - slice > 0.012 then
		task.wait()
		slice = os.clock()
	end
end

-- Runs fn over the list on a few threads, because most of the time goes to waiting for the engine.
function Assets.each<T>(list: { T }, threads: number, fn: (T, number) -> ())
	local nextIndex, busy = 0, threads
	local failure: any = nil
	for _ = 1, threads do
		task.spawn(function()
			while nextIndex < #list and failure == nil do
				nextIndex += 1
				local i = nextIndex
				local ok, err = pcall(fn :: any, list[i], i)
				if not ok then failure = err end
			end
			busy -= 1
		end)
	end
	while busy > 0 do task.wait() end
	if failure ~= nil then error(failure, 0) end
end

-- An editable object is expensive to keep. Swap it for finished content where the engine allows it.
local function settle(object: any): Content
	local live = Content.fromObject(object)
	if not opaque then return live end
	local ok, result, content = pcall(function() return AssetService:CreateDataModelContentAsync(live) end)
	if ok and result == Enum.CreateContentResult.Success and content then
		object:Destroy()
		return content
	end
	return live
end
-- If the engine will not take finished content for this purpose, try once more with the live object.
local function twice(make: () -> any): (boolean, any)
	local ok, r = pcall(make :: any)
	if not ok and opaque then
		opaque = false
		ok, r = pcall(make :: any)
		if not ok then opaque = true end
	end
	return ok, r
end

-- Mesh data -> MeshPart around its box centre, or nil when the API is off.
function Assets.meshPart(d: Codec.MeshData, precise: boolean?): MeshPart?
	if Assets.meshesOff() then return nil end
	local ok, part = twice(function(): MeshPart
		local em: any = AssetService:CreateEditableMesh()
		if not em then error("mesh memory budget used up") end
		local v = em:BatchAdd(Enum.MeshAttribute.Vertex, d.positions)
		local faces = table.create(#d.faces)
		for i, f in d.faces do faces[i] = { v[f[1]], v[f[2]], v[f[3]] } end
		em:BatchAdd(Enum.MeshAttribute.Face, faces)
		-- adding faces gave every vertex one normal, UV and colour of its own; fill in the values
		local function fill(kind: any, values: { any })
			local ids, out = table.create(#v), table.create(#v)
			for i, list in em:BatchGetVertexAttributes(kind, v) do
				for _, id in list do
					table.insert(ids, id)
					table.insert(out, values[i])
				end
			end
			em:BatchSetValues(ids, out)
		end
		fill(Enum.MeshAttribute.Normal, d.normals)
		if d.uvs then fill(Enum.MeshAttribute.UV, d.uvs) end
		if d.colors then fill(Enum.MeshAttribute.Color, d.colors) end
		local fixed = AssetService:CreateEditableMeshAsync(Content.fromObject(em), { FixedSize = true })
		if fixed then em:Destroy() else fixed = em end
		return AssetService:CreateMeshPartAsync(settle(fixed), { CollisionFidelity = Enum.CollisionFidelity.Box, RenderFidelity = if precise then Enum.RenderFidelity.Precise else Enum.RenderFidelity.Automatic })
	end)
	if ok and part then
		meshWins += 1
		return part
	end
	meshFails += 1
	report("Some 3D models", part)
	return nil
end

-- Pixels -> SurfaceAppearance to clone onto parts, or nil when the API is off.
function Assets.surface(w: number, h: number, rgba: buffer, cutout: boolean): SurfaceAppearance?
	if Assets.imagesOff() then return nil end
	local ok, sa = twice(function(): SurfaceAppearance
		local image: any = AssetService:CreateEditableImage({ Size = Vector2.new(w, h) })
		if not image then error("image memory budget used up") end
		image:WritePixelsBuffer(Vector2.zero, Vector2.new(w, h), rgba)
		local s = AssetService:CreateSurfaceAppearanceAsync({ ColorMap = settle(image) })
		s.AlphaMode = if cutout then Enum.AlphaMode.Transparency else Enum.AlphaMode.Overlay
		return s
	end)
	if ok and sa then
		imageWins += 1
		return sa
	end
	imageFails += 1
	report("Some photo textures", sa)
	return nil
end

function Assets.dress(part: BasePart)
	part.Anchored, part.CanCollide, part.CanTouch, part.CanQuery = true, false, false, false
	part.TopSurface, part.BottomSurface = Enum.SurfaceType.Smooth, Enum.SurfaceType.Smooth
end

-- Stand-in when a mesh cannot be built: same box, same colour, rounded where the real thing is round.
local ROUND = { "^Tree", "^Rider", "^Rock", "^Helmet", "^Snow_" }
local function standIn(name: string, size: Vector3): BasePart
	local p = Instance.new("Part")
	if string.match(name, "^LiftTower") and size.Y > 20 then size = Vector3.new(2.4, size.Y, 2.4) end
	p.Size = size
	if size.X > 40 and size.Y > 10 then p.Transparency = 1 end -- the open frame of a start or finish arch
	for _, pattern in ROUND do
		if string.match(name, pattern) then
			local m = Instance.new("SpecialMesh")
			m.MeshType = Enum.MeshType.Sphere
			m.Parent = p
			break
		end
	end
	if string.match(name, "^Snow_") then p.Transparency = 1 end
	return p
end

local function build(name: string, info: PartInfo, blob: buffer): Template
	local size = Vector3.new(info.sz[1], info.sz[2], info.sz[3])
	local center = Vector3.new(info.lo[1], info.lo[2], info.lo[3]) + size / 2
	local imported = ReplicatedStorage:FindFirstChild("ImportedAssets")
	local ready = imported and imported:FindFirstChild(name .. "__" .. info.m, true)
	local part: BasePart
	local real = true
	if ready and ready:IsA("MeshPart") then
		part = ready:Clone()
		part.Size = size
	else
		local skin = if info.tex then surfaces[info.tex] else nil
		local mesh = if info.alpha and not skin then nil else Assets.meshPart(Codec.mesh(blob, info))
		if mesh then
			part = mesh
			if skin then skin:Clone().Parent = part end
		else
			part, real = standIn(name, size), false
		end
	end
	local ok, material = pcall(function() return (Enum.Material :: any)[info.m] end)
	part.Material = if ok and material then material else Enum.Material.SmoothPlastic
	local c = if real then info.c else info.avg
	part.Color = Color3.fromRGB(c[1], c[2], c[3])
	part.Reflectance = info.refl or 0
	if part.Transparency < 1 then part.Transparency = info.trans or 0 end
	if info.two and part:IsA("MeshPart") then (part :: MeshPart).DoubleSided = true end
	part.Name = info.m
	Assets.dress(part)
	return { part = part, offset = center, size = part.Size, tint = info.tint or 0 }
end

function Assets.load(onProgress: ((number, string) -> ())?)
	local pack = ReplicatedStorage:WaitForChild("AssetPack")
	local head = HttpService:JSONDecode((pack:WaitForChild("head") :: StringValue).Value)
	while #pack:GetChildren() < head.files do task.wait() end
	species = head.species
	local names, textures = {}, {}
	for name in head.assets do table.insert(names, name) end
	for name in head.textures do table.insert(textures, name) end
	table.sort(names)
	table.sort(textures)
	local done, total = 0, #names + 8 * #textures
	local function tick(n: number)
		done += n
		if onProgress then onProgress(math.min(done / total, 1), "Unpacking the gear") end
		Assets.breathe()
	end
	for _, name in textures do
		if Assets.imagesOff() then break end
		local w, h, rgba = Codec.image(Codec.inflate(Codec.chunks(pack, "tex_" .. name)), Assets.touch, Assets.breathe)
		local cutout = false
		for i = 3, w * h * 4 - 1, 4 * 97 do
			if buffer.readu8(rgba, i) < 250 then
				cutout = true
				break
			end
		end
		local s = Assets.surface(w, h, rgba, cutout)
		if s then surfaces[name] = s end
		tick(8)
	end
	local blob = Codec.inflate(Codec.chunks(pack, "mesh"))
	Assets.each(names, 4, function(name: string)
		if string.match(name, "_Far$") and Assets.meshesOff() then return tick(1) end -- stand-ins are light already
		local list = {}
		for i, info in head.assets[name] do list[i] = build(name, info, blob) end
		templates[name] = list
		tick(1)
	end)
end

function Assets.has(name: string): boolean return templates[name] ~= nil end
function Assets.species(): { string } return species end
function Assets.templates(name: string): { Template }? return templates[name] end

function Assets.make(name: string, tint: Color3?, accent: Color3?): Handle
	local model, parts = Instance.new("Model"), {}
	model.Name = name
	for i, t in templates[name] or NONE do
		local p = t.part:Clone()
		local c = if t.tint == 1 then tint elseif t.tint == 2 then accent else nil
		if c then p.Color = c end
		p.Parent = model
		parts[i] = { part = p, offset = CFrame.new(t.offset) }
	end
	return { model = model, parts = parts }
end

function Assets.place(handle: Handle, cf: CFrame)
	for _, p in handle.parts do p.part.CFrame = cf * p.offset end
end

function Assets.collect(handle: Handle, cf: CFrame, partsOut: { BasePart }, cfOut: { CFrame })
	for _, p in handle.parts do
		table.insert(partsOut, p.part)
		table.insert(cfOut, cf * p.offset)
	end
end

-- Static scenery: cloned straight into place at any scale.
function Assets.put(name: string, cf: CFrame, scale: number, parent: Instance, tint: Color3?): { BasePart }
	local out = {}
	for i, t in templates[name] or NONE do
		local p = t.part:Clone()
		if tint and t.tint == 1 then p.Color = tint end
		if scale ~= 1 then p.Size = t.size * scale end
		p.CFrame = cf * CFrame.new(t.offset * scale)
		p.Parent = parent
		out[i] = p
	end
	return out
end

return Assets
