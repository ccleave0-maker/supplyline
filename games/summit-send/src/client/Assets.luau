--!strict
-- Turns the Blender models in ReplicatedStorage.AssetPack into MeshParts while the game loads.
-- If the mesh or image API is not available, every model still appears as simple smooth parts.
-- Optional: MeshParts named <Asset>__<Material> in ReplicatedStorage.ImportedAssets (from assets/SummitSend_Props.glb) are used first.
local AssetService = game:GetService("AssetService")
local HttpService = game:GetService("HttpService")
local ReplicatedStorage = game:GetService("ReplicatedStorage")
local UserInputService = game:GetService("UserInputService")

local Codec = require(ReplicatedStorage:WaitForChild("Shared"):WaitForChild("Codec"))
local Simple = require(script.Parent:WaitForChild("Simple"))

export type HandlePart = { part: BasePart, offset: CFrame }
export type Handle = { model: Model, parts: { HandlePart } }
export type Template = { part: BasePart, offset: Vector3, size: Vector3, tint: number, turn: CFrame? } -- tint: 0 own colour, 1 main, 2 accent
type PartInfo = Codec.MeshInfo & { m: string, tex: string?, alpha: number?, two: number?, tint: number?, refl: number?, trans: number?, c: { number }, avg: { number } }

local Assets = {}
Assets.touch = UserInputService.TouchEnabled and not UserInputService.MouseEnabled

local templates: { [string]: { Template } } = {}
local NONE: { Template } = {}
local surfaces: { [string]: SurfaceAppearance } = {}
local species: { string } = {}
local simple: { [string]: boolean } = {} -- assets that are stand-ins

-- Ways to hand a runtime mesh or picture to the engine, best first: finished content, a fixed-size live object, the object as built.
-- The last two use the older calls that build a mesh corner by corner: slower, but every engine version knows them.
type Way = { bake: boolean, fix: boolean, old: boolean? }
local WAYS: { Way } = { { bake = true, fix = true }, { bake = false, fix = true }, { bake = false, fix = false }, { bake = true, fix = false, old = true }, { bake = false, fix = false, old = true } }
local meshWay, imageWay = 1, 1 -- index of the first way known to work; 0 = the engine refuses them all
local reason: string? = nil -- the engine's own words, for the note on screen

local told: { [string]: boolean } = {}
local function report(what: string, err: any)
	if told[what] then return end
	told[what] = true
	warn(`[Summit Send] {what} did not load, using simple shapes instead. ({err})`)
end
function Assets.meshesOff(): boolean return meshWay == 0 end
function Assets.imagesOff(): boolean return imageWay == 0 end
function Assets.problem(): string? return if meshWay == 0 or imageWay == 0 then reason or "no reason given" else nil end
function Assets.simple(name: string): boolean return simple[name] == true end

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

-- Runs a yielding engine call, but never waits for ever.
local function limited(seconds: number, fn: () -> any): (boolean, any)
	local ok: boolean?, result: any = nil, nil
	task.spawn(function() ok, result = pcall(fn) end)
	local t0 = os.clock()
	while ok == nil and os.clock() - t0 < seconds do task.wait() end
	if ok == nil then return false, "no answer after " .. seconds .. " s" end
	return ok, result
end

-- An editable object is expensive to keep: swap it for finished content where that is allowed.
local function settle(object: any, way: Way): Content
	local live = Content.fromObject(object)
	if not way.bake then return live end
	local result, content = AssetService:CreateDataModelContentAsync(live)
	if result ~= Enum.CreateContentResult.Success or not content then error("finished content refused: " .. tostring(result)) end
	return content
end

local function batch(em: any, d: Codec.MeshData)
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
end
local function corners(em: any, d: Codec.MeshData)
	local v, n, u, c = {}, {}, {}, {}
	for i, p in d.positions do
		v[i], n[i] = em:AddVertex(p), em:AddNormal(d.normals[i])
		if d.uvs then u[i] = em:AddUV(d.uvs[i]) end
		if d.colors then c[i] = em:AddColor(d.colors[i], 1) end
	end
	for _, f in d.faces do
		local id = em:AddTriangle(v[f[1]], v[f[2]], v[f[3]])
		em:SetFaceNormals(id, { n[f[1]], n[f[2]], n[f[3]] })
		if d.uvs then em:SetFaceUVs(id, { u[f[1]], u[f[2]], u[f[3]] }) end
		if d.colors then em:SetFaceColors(id, { c[f[1]], c[f[2]], c[f[3]] }) end
	end
end

local function buildMesh(d: Codec.MeshData, precise: boolean?, way: Way): MeshPart
	local em: any = AssetService:CreateEditableMesh()
	if not em then error("mesh memory budget used up") end
	if way.old then corners(em, d) else batch(em, d) end
	local last = em
	if way.fix then
		last = AssetService:CreateEditableMeshAsync(Content.fromObject(em), { FixedSize = true })
		if not last then error("mesh memory budget used up") end
		em:Destroy()
	end
	local part = AssetService:CreateMeshPartAsync(settle(last, way), { CollisionFidelity = Enum.CollisionFidelity.Box, RenderFidelity = if precise then Enum.RenderFidelity.Precise else Enum.RenderFidelity.Automatic })
	if way.bake then last:Destroy() end
	return part
end

local function buildImage(w: number, h: number, rgba: buffer, cutout: boolean, way: Way): SurfaceAppearance
	local image: any = AssetService:CreateEditableImage({ Size = Vector2.new(w, h) })
	if not image then error("image memory budget used up") end
	image:WritePixelsBuffer(Vector2.zero, Vector2.new(w, h), rgba)
	local s = AssetService:CreateSurfaceAppearanceAsync({ ColorMap = settle(image, way) })
	s.AlphaMode = if cutout then Enum.AlphaMode.Transparency else Enum.AlphaMode.Overlay
	if way.bake then image:Destroy() end
	return s
end

-- Tries each way on a tiny pyramid and a tiny picture, one after the other, before the real loading starts.
function Assets.probe()
	local V, N = Vector3.new, Vector3.yAxis
	local tiny: Codec.MeshData = { center = Vector3.zero, size = Vector3.one, positions = { V(-0.5, -0.5, -0.5), V(0.5, -0.5, -0.5), V(0, -0.5, 0.5), V(0, 0.5, 0) }, normals = { N, N, N, N }, uvs = nil, colors = nil, faces = { { 1, 4, 2 }, { 2, 4, 3 }, { 3, 4, 1 }, { 1, 2, 3 } } }
	local dots = buffer.create(8 * 8 * 4)
	buffer.fill(dots, 0, 255)
	meshWay, imageWay, reason = 0, 0, nil
	for i, way in WAYS do
		local ok, part = limited(8, function() return buildMesh(tiny, false, way) end)
		if ok and part then
			meshWay = i
			part:Destroy()
			break
		end
		reason = reason or tostring(part)
	end
	for i, way in WAYS do
		local ok, skin = limited(8, function() return buildImage(8, 8, dots, false, way) end)
		if ok and skin then
			imageWay = i
			skin:Destroy()
			break
		end
		reason = reason or tostring(skin)
	end
	if Assets.problem() then report("The detailed models and photos", reason) end
end

-- The way that worked in the probe, then the simpler ones for a single model the engine is picky about.
local function attempt(first: number, what: string, make: (Way) -> any): any
	if first == 0 then return nil end
	local err: any = nil
	for i = first, #WAYS do
		local ok, r = pcall(make :: any, WAYS[i])
		if ok and r then return r end
		err = err or r
	end
	report(what, err)
	return nil
end

-- Mesh data -> MeshPart around its box centre, or nil when the engine refuses it.
function Assets.meshPart(d: Codec.MeshData, precise: boolean?): MeshPart?
	return attempt(meshWay, "Some 3D models", function(way) return buildMesh(d, precise, way) end)
end

-- Pixels -> SurfaceAppearance to clone onto parts, or nil when the engine refuses it.
function Assets.surface(w: number, h: number, rgba: buffer, cutout: boolean): SurfaceAppearance?
	return attempt(imageWay, "Some photo textures", function(way) return buildImage(w, h, rgba, cutout, way) end)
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

local function build(name: string, info: PartInfo, blob: buffer): (Template, boolean)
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
	return { part = part, offset = center, size = part.Size, tint = info.tint or 0 }, real
end

function Assets.load(onProgress: ((number, string) -> ())?)
	local pack = ReplicatedStorage:WaitForChild("AssetPack")
	local head = HttpService:JSONDecode((pack:WaitForChild("head") :: StringValue).Value)
	while #pack:GetChildren() < head.files do task.wait() end
	species = head.species
	Assets.probe()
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
		local list: { Template }, whole = {}, true
		for i, info in head.assets[name] do
			local t, real = build(name, info, blob)
			list[i], whole = t, whole and real
		end
		if not whole then
			simple[name] = true
			-- a hand-built version from plain parts looks far better than one box or ball per material
			local better = Simple.make(name, head.assets[name]) :: { Template }?
			if better then
				for _, t in list do t.part:Destroy() end
				for _, t in better do Assets.dress(t.part) end
				list = better
			end
		end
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
		parts[i] = { part = p, offset = if t.turn then CFrame.new(t.offset) * t.turn else CFrame.new(t.offset) }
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
		local at = cf * CFrame.new(t.offset * scale)
		p.CFrame = if t.turn then at * t.turn else at
		p.Parent = parent
		out[i] = p
	end
	return out
end

return Assets
