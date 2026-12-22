--!strict
--!native
--!optimize 2
-- Unpacks what pipeline/export_luau.py wrote: base64 + zstd streams, 8x8 DCT photos (see pipeline/codec.py) and meshes. Pure.
local EncodingService = game:GetService("EncodingService")

export type MeshInfo = { nv: number, nt: number, o: number, lo: { number }, sz: { number }, uv: { number }?, col: number? }
export type MeshData = {
	center: Vector3, -- where the box centre sits in the model
	size: Vector3,
	positions: { Vector3 }, -- around the box centre
	normals: { Vector3 },
	uvs: { Vector2 }?,
	colors: { Color3 }?,
	faces: { { number } }, -- indices into positions, counter-clockwise from outside
}

local Codec = {}
local readu8, writeu8 = buffer.readu8, buffer.writeu8

function Codec.inflate(chunks: { string }): buffer
	local text = buffer.fromstring(table.concat(chunks))
	return EncodingService:DecompressBuffer(EncodingService:Base64Decode(text), Enum.CompressionAlgorithm.Zstd)
end

-- name_1, name_2 ... of a folder of StringValues, in order. Empty when the stream is not there.
function Codec.chunks(folder: Instance, name: string): { string }
	local out: { string } = {}
	while true do
		local v = folder:FindFirstChild(name .. "_" .. (#out + 1))
		if not v then return out end
		table.insert(out, (v :: StringValue).Value)
	end
end

------------------------------------------------------------------ photos
-- stylua: ignore
local QY = { 16,11,10,16,24,40,51,61,12,12,14,19,26,58,60,55,14,13,16,24,40,57,69,56,14,17,22,29,51,87,80,62,18,22,37,56,68,109,103,77,24,35,55,64,81,104,113,92,49,64,78,87,103,121,120,101,72,92,95,98,112,100,103,99 }
-- stylua: ignore
local QC = { 17,18,24,47,99,99,99,99,18,21,26,66,99,99,99,99,24,26,56,99,99,99,99,99,47,66,99,99,99,99,99,99 }
local ZZ: { number } = {}
do
	for i = 0, 63 do ZZ[i + 1] = i end
	table.sort(ZZ, function(a, b)
		local sa, sb = a // 8 + a % 8, b // 8 + b % 8
		if sa ~= sb then return sa < sb end
		return if sa % 2 == 1 then a // 8 < b // 8 else a % 8 < b % 8
	end)
end
local C1, C2, C3, C4, C5, C6, C7 = 0.4903926402, 0.4619397663, 0.4157348062, 0.3535533906, 0.2777851165, 0.1913417162, 0.0975451610
local H1, H3 = 0.6532814824, 0.2705980501 -- 4-point transform for half-size pictures

local function quant(base: { number }, scale: number): { number }
	local q = table.create(64, 0)
	local low = if scale < 1 then 4 else 5
	for i = 1, 64 do q[i] = math.clamp(math.floor((base[i] or 99) * scale + 0.5), low, 255) end
	return q
end

-- One colour plane. Returns 8-bit pixels and the offset behind it. `half` rebuilds each block at 4 x 4.
local function plane(src: buffer, at: number, w: number, h: number, q: { number }, half: boolean, pause: (() -> ())?): (buffer, number)
	local bw = w // 8
	local n = bw * (h // 8)
	local used = readu8(src, at)
	local dcLo, dcHi, ac = at + 1, at + 1 + n, at + 1 + 2 * n
	local size = if half then 4 else 8
	local stride = bw * size
	local out = buffer.create(stride * (h // 8) * size)
	-- which stored planes matter, where they go and their step size
	local slot, mul, from = {} :: { number }, {} :: { number }, {} :: { number }
	for k = 1, used do
		local i = ZZ[k + 1]
		if not half or (i // 8 < 4 and i % 8 < 4) then
			table.insert(slot, i + 1)
			table.insert(mul, q[i + 1] * (if half then 0.5 else 1))
			table.insert(from, ac + (k - 1) * n)
		end
	end
	local count, q0 = #slot, q[1] * (if half then 0.5 else 1)
	local f = table.create(64, 0)
	local dc = 0
	for b = 0, n - 1 do
		local d = readu8(src, dcLo + b) + readu8(src, dcHi + b) * 256
		dc += if d > 32767 then d - 65536 else d
		local o = (b // bw) * size * stride + (b % bw) * size
		local any = false
		for k = 1, count do
			local v = buffer.readi8(src, from[k] + b)
			if v ~= 0 then
				f[slot[k]] = v * mul[k]
				any = true
			end
		end
		if not any then
			local v = math.clamp(math.floor(dc * q0 * (if half then 0.25 else 0.125) + 128.5), 0, 255)
			for y = 0, size - 1 do buffer.fill(out, o + y * stride, v, size) end
		elseif half then
			f[1] = dc * q0
			for c = 1, 4 do -- columns
				local a, b1, c1, d1 = f[c], f[c + 8], f[c + 16], f[c + 24]
				local e0, e1 = (a + c1) * 0.5, (a - c1) * 0.5
				local o0, o1 = b1 * H1 + d1 * H3, b1 * H3 - d1 * H1
				f[c], f[c + 8], f[c + 16], f[c + 24] = e0 + o0, e1 + o1, e1 - o1, e0 - o0
			end
			for y = 0, 3 do
				local r = y * 8
				local a, b1, c1, d1 = f[r + 1], f[r + 2], f[r + 3], f[r + 4]
				local e0, e1 = (a + c1) * 0.5 + 128.5, (a - c1) * 0.5 + 128.5
				local o0, o1 = b1 * H1 + d1 * H3, b1 * H3 - d1 * H1
				local p = o + y * stride
				writeu8(out, p, math.clamp(e0 + o0, 0, 255) // 1)
				writeu8(out, p + 1, math.clamp(e1 + o1, 0, 255) // 1)
				writeu8(out, p + 2, math.clamp(e1 - o1, 0, 255) // 1)
				writeu8(out, p + 3, math.clamp(e0 - o0, 0, 255) // 1)
				f[r + 1], f[r + 2], f[r + 3], f[r + 4] = 0, 0, 0, 0
			end
		else
			f[1] = dc * q0
			for c = 1, 8 do -- columns
				local x1, x2, x3, x4, x5, x6, x7 = f[c + 8], f[c + 16], f[c + 24], f[c + 32], f[c + 40], f[c + 48], f[c + 56]
				local x0 = f[c]
				local a0, a1 = (x0 + x4) * C4, (x0 - x4) * C4
				local a2, a3 = x2 * C2 + x6 * C6, x2 * C6 - x6 * C2
				local e0, e1, e2, e3 = a0 + a2, a1 + a3, a1 - a3, a0 - a2
				local o0, o1 = x1 * C1 + x3 * C3 + x5 * C5 + x7 * C7, x1 * C3 - x3 * C7 - x5 * C1 - x7 * C5
				local o2, o3 = x1 * C5 - x3 * C1 + x5 * C7 + x7 * C3, x1 * C7 - x3 * C5 + x5 * C3 - x7 * C1
				f[c], f[c + 8], f[c + 16], f[c + 24] = e0 + o0, e1 + o1, e2 + o2, e3 + o3
				f[c + 32], f[c + 40], f[c + 48], f[c + 56] = e3 - o3, e2 - o2, e1 - o1, e0 - o0
			end
			for y = 0, 7 do
				local r = y * 8
				local x0, x1, x2, x3, x4, x5, x6, x7 = f[r + 1], f[r + 2], f[r + 3], f[r + 4], f[r + 5], f[r + 6], f[r + 7], f[r + 8]
				local a0, a1 = (x0 + x4) * C4 + 128.5, (x0 - x4) * C4 + 128.5
				local a2, a3 = x2 * C2 + x6 * C6, x2 * C6 - x6 * C2
				local e0, e1, e2, e3 = a0 + a2, a1 + a3, a1 - a3, a0 - a2
				local o0, o1 = x1 * C1 + x3 * C3 + x5 * C5 + x7 * C7, x1 * C3 - x3 * C7 - x5 * C1 - x7 * C5
				local o2, o3 = x1 * C5 - x3 * C1 + x5 * C7 + x7 * C3, x1 * C7 - x3 * C5 + x5 * C3 - x7 * C1
				local p = o + y * stride
				writeu8(out, p, math.clamp(e0 + o0, 0, 255) // 1)
				writeu8(out, p + 1, math.clamp(e1 + o1, 0, 255) // 1)
				writeu8(out, p + 2, math.clamp(e2 + o2, 0, 255) // 1)
				writeu8(out, p + 3, math.clamp(e3 + o3, 0, 255) // 1)
				writeu8(out, p + 4, math.clamp(e3 - o3, 0, 255) // 1)
				writeu8(out, p + 5, math.clamp(e2 - o2, 0, 255) // 1)
				writeu8(out, p + 6, math.clamp(e1 - o1, 0, 255) // 1)
				writeu8(out, p + 7, math.clamp(e0 - o0, 0, 255) // 1)
				f[r + 1], f[r + 2], f[r + 3], f[r + 4], f[r + 5], f[r + 6], f[r + 7], f[r + 8] = 0, 0, 0, 0, 0, 0, 0, 0
			end
		end
		if pause and b % 2048 == 2047 then pause() end
	end
	return out, ac + used * n
end

-- Photo stream -> width, height, RGBA pixels. half = true rebuilds it at half size for a quarter of the memory.
-- `pause` is called every few milliseconds so a loading screen can keep moving.
function Codec.image(b: buffer, half: boolean?, pause: (() -> ())?): (number, number, buffer)
	local small = half == true
	local w, h, scale, hasAlpha = (readu8(b, 0) + 1) * 16, (readu8(b, 1) + 1) * 16, readu8(b, 2) / 32, readu8(b, 3) == 1
	local qc = quant(QC, scale)
	local luma, at = plane(b, 4, w, h, quant(QY, scale), small, pause)
	local cb: buffer, cr: buffer
	cb, at = plane(b, at, w // 2, h // 2, qc, small, pause)
	cr, at = plane(b, at, w // 2, h // 2, qc, small, pause)
	local W, Hh = if small then w // 2 else w, if small then h // 2 else h
	local out, cw = buffer.create(W * Hh * 4), W // 2
	for y = 0, Hh - 1 do
		local row, crow = y * W, (y // 2) * cw
		for x = 0, cw - 1 do
			local u, v = readu8(cb, crow + x) - 128, readu8(cr, crow + x) - 128
			local r, g, bl = 1.402 * v + 0.5, -0.344136 * u - 0.714136 * v + 0.5, 1.772 * u + 0.5
			for i = row + x * 2, row + x * 2 + 1 do
				local l, o = readu8(luma, i), i * 4
				buffer.writeu32(out, o, math.clamp(l + r, 0, 255) // 1 + math.clamp(l + g, 0, 255) // 1 * 256 + math.clamp(l + bl, 0, 255) // 1 * 65536 + 4278190080)
			end
		end
		if pause and y % 128 == 127 then pause() end
	end
	if hasAlpha then
		if small then
			for y = 0, Hh - 1 do
				for x = 0, W - 1 do
					local a = at + y * 2 * w + x * 2
					writeu8(out, (y * W + x) * 4 + 3, (readu8(b, a) + readu8(b, a + 1) + readu8(b, a + w) + readu8(b, a + w + 1)) // 4)
				end
			end
		else
			for i = 0, W * Hh - 1 do writeu8(out, i * 4 + 3, readu8(b, at + i)) end
		end
	end
	return W, Hh, out
end

------------------------------------------------------------------ meshes
local function read16(b: buffer, at: number, n: number): ({ number }, number) -- running sum of zigzag steps
	local out, v = table.create(n, 0), 0
	for i = 0, n - 1 do
		local z = readu8(b, at + i) + readu8(b, at + n + i) * 256
		v = (v + (if z % 2 == 0 then z // 2 else -(z + 1) // 2)) % 65536
		out[i + 1] = v
	end
	return out, at + 2 * n
end
local function read8(b: buffer, at: number, n: number): ({ number }, number)
	local out, v = table.create(n, 0), 0
	for i = 0, n - 1 do
		v = (v + readu8(b, at + i)) % 256
		out[i + 1] = v
	end
	return out, at + n
end

function Codec.mesh(b: buffer, info: MeshInfo): MeshData
	local n, at = info.nv, info.o
	local px, py, pz, nx, ny, nz
	px, at = read16(b, at, n)
	py, at = read16(b, at, n)
	pz, at = read16(b, at, n)
	nx, at = read8(b, at, n)
	ny, at = read8(b, at, n)
	nz, at = read8(b, at, n)
	local size = Vector3.new(info.sz[1], info.sz[2], info.sz[3])
	local sx, sy, sz = size.X / 65535, size.Y / 65535, size.Z / 65535
	local hx, hy, hz = size.X / 2, size.Y / 2, size.Z / 2
	local positions, normals = table.create(n, Vector3.zero), table.create(n, Vector3.zero)
	local function s8(v: number): number return (if v > 127 then v - 256 else v) / 127 end
	for i = 1, n do
		positions[i] = Vector3.new(px[i] * sx - hx, py[i] * sy - hy, pz[i] * sz - hz)
		normals[i] = Vector3.new(s8(nx[i]), s8(ny[i]), s8(nz[i]))
	end
	local uvs: { Vector2 }?, colors: { Color3 }? = nil, nil
	if info.uv then
		local box = info.uv
		local u, v
		u, at = read16(b, at, n)
		v, at = read16(b, at, n)
		local list = table.create(n, Vector2.zero)
		for i = 1, n do list[i] = Vector2.new(box[1] + u[i] / 65535 * box[3], box[2] + v[i] / 65535 * box[4]) end
		uvs = list
	end
	if info.col then
		local r, g, bl
		r, at = read8(b, at, n)
		g, at = read8(b, at, n)
		bl, at = read8(b, at, n)
		local list = table.create(n, Color3.new())
		for i = 1, n do list[i] = Color3.fromRGB(r[i], g[i], bl[i]) end
		colors = list
	end
	local t = info.nt
	local first
	first, at = read16(b, at, t)
	local second, third = at, at + 2 * t
	local faces = table.create(t, nil :: any) :: { { number } }
	for i = 0, t - 1 do
		local a = first[i + 1]
		local d, e = readu8(b, second + i) + readu8(b, second + t + i) * 256, readu8(b, third + i) + readu8(b, third + t + i) * 256
		faces[i + 1] = { a + 1, a + (if d % 2 == 0 then d // 2 else -(d + 1) // 2) + 1, a + (if e % 2 == 0 then e // 2 else -(e + 1) // 2) + 1 }
	end
	return { center = Vector3.new(info.lo[1], info.lo[2], info.lo[3]) + size / 2, size = size, positions = positions, normals = normals, uvs = uvs, colors = colors, faces = faces }
end

return Codec
