--!strict
--!native
-- The real mountains without runtime meshes: the same heights on a coarser grid, each triangle made of two wedges and
-- coloured from the satellite photo. Only used when the engine refuses the detailed models.
local Shared = game:GetService("ReplicatedStorage"):WaitForChild("Shared")
local Codec = require(Shared:WaitForChild("Codec"))
local Field = require(Shared:WaitForChild("Field"))

local Peaks = {}
export type Photo = { w: number, h: number, pixels: buffer }
type UV = (number, number, number) -> Vector2

local HALF, RIM = 2560, 7350
local touch = game:GetService("UserInputService").TouchEnabled
local FAR, NEAR = if touch then 30 else 58, 24 -- squares per side: the whole landscape, and the playable middle
Peaks.FAR, Peaks.NEAR = FAR, NEAR

-- Triangle -> the sizes and frames of two wedges that fill it. Pure.
function Peaks.wedges(a: Vector3, b: Vector3, c: Vector3, thick: number): (Vector3, CFrame, Vector3, CFrame)
	local ab, ac, bc = b - a, c - a, c - b
	local lab, lac, lbc = ab:Dot(ab), ac:Dot(ac), bc:Dot(bc)
	if lab > lac and lab > lbc then
		a, c = c, a
	elseif lac > lbc and lac > lab then
		a, b = b, a
	end
	ab, ac, bc = b - a, c - a, c - b
	local right = ac:Cross(ab).Unit
	local up, back = bc:Cross(right).Unit, bc.Unit
	local tall = math.abs(ab:Dot(up))
	return Vector3.new(thick, tall, math.abs(ab:Dot(back))), CFrame.fromMatrix((a + b) / 2, right, up, back),
		Vector3.new(thick, tall, math.abs(ac:Dot(back))), CFrame.fromMatrix((a + c) / 2, -right, up, -back)
end

-- Heights of the wide landscape on a (FAR + 1)^2 grid, read off the scenery triangles.
function Peaks.heights(list: { any }, blob: buffer, pause: () -> ()): { [number]: number }
	local out: { [number]: number } = {}
	local step = 2 * RIM / FAR
	for _, m in list do
		if m.positions or (m.tex or 0) == 0 then continue end
		local mesh = Codec.mesh(blob, m)
		local p, o = mesh.positions, mesh.center
		for _, f in mesh.faces do
			local a, b, c = p[f[1]] + o, p[f[2]] + o, p[f[3]] + o
			local i0, i1 = math.ceil((math.min(a.X, b.X, c.X) + RIM) / step - 0.01), math.floor((math.max(a.X, b.X, c.X) + RIM) / step + 0.01)
			if i1 < i0 then continue end
			local j0, j1 = math.ceil((math.min(a.Z, b.Z, c.Z) + RIM) / step - 0.01), math.floor((math.max(a.Z, b.Z, c.Z) + RIM) / step + 0.01)
			local area = (b.X - a.X) * (c.Z - a.Z) - (c.X - a.X) * (b.Z - a.Z)
			if j1 < j0 or math.abs(area) < 1e-6 then continue end
			for j = j0, j1 do
				for i = i0, i1 do
					local x, z = i * step - RIM, j * step - RIM
					local v = ((x - a.X) * (c.Z - a.Z) - (c.X - a.X) * (z - a.Z)) / area
					local w = ((b.X - a.X) * (z - a.Z) - (x - a.X) * (b.Z - a.Z)) / area
					if v >= -0.03 and w >= -0.03 and v + w <= 1.03 then
						local k, y = j * (FAR + 1) + i, a.Y + (b.Y - a.Y) * v + (c.Y - a.Y) * w
						if not out[k] or y > out[k] then out[k] = y end
					end
				end
			end
		end
		pause()
	end
	return out
end

local function sample(photo: Photo, uv: Vector2): Color3
	local r, g, b, n = 0, 0, 0, 0
	local cx, cy = uv.X * photo.w, uv.Y * photo.h
	for dy = -6, 6, 4 do
		for dx = -6, 6, 4 do
			local x, y = math.clamp((cx + dx) // 1, 0, photo.w - 1), math.clamp((cy + dy) // 1, 0, photo.h - 1)
			local o = (y * photo.w + x) * 4
			r += buffer.readu8(photo.pixels, o)
			g += buffer.readu8(photo.pixels, o + 1)
			b += buffer.readu8(photo.pixels, o + 2)
			n += 1
		end
	end
	return Color3.fromRGB(r / n, g / n, b / n)
end

function Peaks.build(field: Field.Field, list: { any }, blob: buffer, photos: { Photo }, uv: UV, snow: Color3, rock: Color3, parent: Instance, pause: () -> ()): number
	local folder = Instance.new("Folder")
	folder.Name = "Peaks"
	local count = 0
	local function wedge(size: Vector3, cf: CFrame, color: Color3, stone: boolean)
		if size.Y < 0.05 or size.Z < 0.05 then return end
		local p = Instance.new("WedgePart")
		p.Anchored, p.CanCollide, p.CanQuery, p.CanTouch, p.CastShadow = true, false, false, false, false
		p.TopSurface, p.BottomSurface = Enum.SurfaceType.Smooth, Enum.SurfaceType.Smooth
		p.Material, p.Color, p.Size, p.CFrame = if stone then Enum.Material.Rock else Enum.Material.Snow, color, size, cf
		p.Parent = folder
		count += 1
	end
	local function face(a: Vector3, b: Vector3, c: Vector3, tex: number)
		local n = (b - a):Cross(c - a).Unit
		local mid = (a + b + c) / 3
		local photo = photos[tex + 1]
		local steep = math.clamp((0.86 - math.abs(n.Y)) * 3.2, 0, 1)
		local color = if photo then sample(photo, uv(tex, mid.X, mid.Z)):Lerp(snow, 0.12) else snow:Lerp(rock, steep)
		local s1, c1, s2, c2 = Peaks.wedges(a, b, c, 1)
		local stone = color.R + color.G + color.B < 1.7
		wedge(s1, c1, color, stone)
		wedge(s2, c2, color, stone)
	end

	-- the ring of real peaks around the playable square
	local wide = Peaks.heights(list, blob, pause)
	local step = 2 * RIM / FAR
	local function tex(x: number, z: number): number -- which photo covers this spot
		for _, m in list do
			if not m.positions and (m.tex or 0) > 0 and x >= m.lo[1] - 1 and x <= m.lo[1] + m.sz[1] + 1 and z >= m.lo[3] - 1 and z <= m.lo[3] + m.sz[3] + 1 then return m.tex end
		end
		return 0
	end
	local function rim(i: number, j: number): Vector3?
		local x, z = i * step - RIM, j * step - RIM
		if math.abs(x) < HALF and math.abs(z) < HALF then return Vector3.new(x, field:height(x, z) - 40, z) end
		local y = wide[j * (FAR + 1) + i]
		return if y then Vector3.new(x, y, z) else nil
	end
	for j = 0, FAR - 1 do
		for i = 0, FAR - 1 do
			local x, z = (i + 0.5) * step - RIM, (j + 0.5) * step - RIM
			if math.abs(x) + step / 2 < HALF - 40 and math.abs(z) + step / 2 < HALF - 40 then continue end
			local a, b, c, d = rim(i, j), rim(i + 1, j), rim(i, j + 1), rim(i + 1, j + 1)
			local t = tex(x, z)
			-- cut along the diagonal that follows a ridge
			if a and b and c and d then
				if math.abs(a.Y - d.Y) < math.abs(b.Y - c.Y) then
					face(a, c, d, t)
					face(a, d, b, t)
				else
					face(a, c, b, t)
					face(b, c, d, t)
				end
			end
		end
		pause()
	end

	-- under the snow terrain, seen where that has not been laid yet: never above the real slope
	local near = 2 * HALF / NEAR
	local floor: { [number]: Vector3 } = {}
	for j = 0, NEAR do
		for i = 0, NEAR do
			local x, z = i * near - HALF, j * near - HALF
			local low = math.huge
			for dz = -2, 2 do
				for dx = -2, 2 do low = math.min(low, field:height(math.clamp(x + dx * near / 4, -2550, 2550), math.clamp(z + dz * near / 4, -2550, 2550))) end
			end
			floor[j * (NEAR + 1) + i] = Vector3.new(x, low - 6, z)
		end
	end
	for j = 0, NEAR - 1 do
		for i = 0, NEAR - 1 do
			local o = j * (NEAR + 1) + i
			face(floor[o], floor[o + NEAR + 1], floor[o + 1], 0)
			face(floor[o + 1], floor[o + NEAR + 1], floor[o + NEAR + 2], 0)
		end
		pause()
	end
	folder.Parent = parent
	return count
end

return Peaks
