--!strict
-- The real pistes of this mountain drawn over its satellite photo. Pick one, pick how to ride it, or skip them all and free ski.
local Metrics = require(script.Parent.Metrics)
local Kit = require(script.Parent.Kit)
local Photo = require(script.Parent.Photo)
local Model = require(script.Parent.Model)
local rect = Metrics.rect

local Trails = { title = "Trails" }
local HALF = 2560
local MEDAL: { [string]: Color3 } = { gold = Color3.fromRGB(236, 196, 96), silver = Color3.fromRGB(206, 216, 226), bronze = Color3.fromRGB(206, 142, 96) }

-- Square view around all trails: centre and half span in studs.
local function view(list: { any }): (number, number, number)
	local x0, x1, z0, z1 = math.huge, -math.huge, math.huge, -math.huge
	for _, t in list do
		for i = 1, #t.path, 2 do
			x0, x1, z0, z1 = math.min(x0, t.path[i]), math.max(x1, t.path[i]), math.min(z0, t.path[i + 1]), math.max(z1, t.path[i + 1])
		end
	end
	if x0 > x1 then return 0, 0, HALF end
	local s = math.min(HALF, math.max(x1 - x0, z1 - z0) / 2 * 1.14 + 40)
	return math.clamp((x0 + x1) / 2, -HALF + s, HALF - s), math.clamp((z0 + z1) / 2, -HALF + s, HALF - s), s
end
Trails.view = view

-- Index of the trail closest to a point on the map, or nil if nothing is near.
function Trails.nearest(list: { any }, x: number, z: number, reach: number): number?
	local best, bi = reach * reach, nil :: number?
	for i, t in list do
		local p = t.path
		for k = 1, #p - 3, 2 do
			local ax, az, dx, dz = p[k], p[k + 1], p[k + 2] - p[k], p[k + 3] - p[k + 1]
			local l = dx * dx + dz * dz
			local q = if l > 0 then math.clamp(((x - ax) * dx + (z - az) * dz) / l, 0, 1) else 0
			local d = (x - ax - dx * q) ^ 2 + (z - az - dz * q) ^ 2
			if d < best then best, bi = d, i end
		end
	end
	return bi
end

local function path(parent: any, pts: { Vector2 }, color: Color3, thickness: number, z: number): any
	local cp = {}
	-- selene: allow(undefined_variable)
	for i, p in pts do cp[i] = Path2DControlPoint.new(UDim2.fromOffset(p.X, p.Y)) end
	local o = Kit.new("Path2D", { Name = "Line", Color3 = color, Thickness = thickness, ZIndex = z, Parent = parent })
	o:SetControlPoints(cp)
	return o
end

local function drawMap(ctx: any, parent: any, m: Metrics.Metrics, r: Metrics.Rect, list: { any }, lifts: { any }, picked: number, region: string, pick: (number, boolean?) -> ())
	local f = Kit.panel(parent, r, 0.1, 6); f.Name = "Map"; f.ClipsDescendants = true
	local cx, cz, s = view(list)
	local k = r.w / (2 * s)
	local function to(x: number, z: number): Vector2 return Vector2.new((x - cx + s) * k, (z - cz + s) * k) end
	local o = to(-HALF, -HALF)
	local img = Kit.new("ImageLabel", { Name = "Photo", BackgroundTransparency = 1, Position = UDim2.fromOffset(o.X, o.Y), Size = UDim2.fromOffset(HALF * 2 * k, HALF * 2 * k), ScaleType = Enum.ScaleType.Stretch, ImageColor3 = Color3.fromRGB(178, 192, 210), Parent = f })
	Photo.apply(img, ctx.mountain)
	local layer = Kit.frame(f, rect(0, 0, r.w, r.h)); layer.Name = "Lines"
	for _, l in lifts do path(layer, { to(l.a[1], l.a[2]), to(l.b[1], l.b[2]) }, Kit.ink:Lerp(Color3.new(1, 1, 1), 0.3), 1.5, 2) end
	local thick = if m.phone then 3 else 4 * m.k
	for i, t in list do
		local pts, step = {}, math.max(1, math.ceil(#t.path / 2 / 70))
		for q = 0, #t.path / 2 - 1, step do table.insert(pts, to(t.path[q * 2 + 1], t.path[q * 2 + 2])) end
		table.insert(pts, to(t.path[#t.path - 1], t.path[#t.path]))
		local on = i == picked
		path(layer, pts, if on then Kit.white else Kit.white:Lerp(Color3.fromRGB(120, 138, 165), 0.35), thick + (if on then 5 else 2), if on then 5 else 3)
		path(layer, pts, Kit.trailColor(region, t.diff), thick + (if on then 1 else 0), if on then 6 else 4)
	end
	for i, t in list do -- a numbered dot where each trail starts
		local d = math.floor(m.small * (if i == picked then 1.9 else 1.6)); local p = to(t.path[1], t.path[2])
		local dot = Kit.frame(f, rect(math.clamp(p.X - d / 2, 2, r.w - d - 2), math.clamp(p.Y - d / 2, 2, r.h - d - 2), d, d), if i == picked then Kit.ice else Kit.white, 0, d)
		dot.Name = "Dot"; dot.ZIndex = if i == picked then 8 else 7; dot:SetAttribute("Overlay", true)
		Kit.label(dot, tostring(i), rect(1, 0, d - 2, d), { size = m.micro, font = Kit.bold, color = Kit.ink, align = "center", z = 8 })
	end
	local hit = Kit.new("TextButton", { Name = "MapTap", Text = "", BackgroundTransparency = 1, AutoButtonColor = false, Selectable = false, Size = UDim2.fromScale(1, 1), ZIndex = 9, Parent = f })
	hit:SetAttribute("Overlay", true)
	hit.Activated:Connect(function(i: InputObject)
		local px, py = i.Position.X - f.AbsolutePosition.X, i.Position.Y - f.AbsolutePosition.Y
		local n = Trails.nearest(list, px / k + cx - s, py / k + cz - s, 30 / k)
		if n then pick(n, true) end
	end)
end

-- The way out of all trails: one big button, and beside it the same from the top of the chosen trail.
local function drawFree(ctx: any, parent: any, m: Metrics.Metrics, r: Metrics.Rect, picked: number)
	local hw = if r.w < 300 then 0 else math.floor(math.clamp(r.w * 0.3, 104, 190 * m.k))
	local w = r.w - (if hw > 0 then hw + m.gap else 0)
	local b = Kit.button(parent, "", rect(r.x, r.y, w, r.h), { name = "Start_free", style = "primary", size = m.title }, function() ctx.callbacks.freeSki() end)
	local x, up = math.min(16, math.floor(w * 0.06)), math.floor(r.h * 0.52)
	Kit.label(b, "FREE SKI", rect(x, r.h * 0.06, w - x * 2, up), { size = m.title, font = Kit.bold, color = Kit.ink, name = "Title" })
	Kit.label(b, "Ride anywhere. No timer, no trail.", rect(x, r.h * 0.06 + up, w - x * 2, r.h * 0.94 - up - 4), { size = m.small, font = Kit.medium, color = Kit.ink })
	if hw > 0 then
		Kit.button(parent, string.format("From trail %d", picked), rect(r.x + w + m.gap, r.y, hw, r.h), { name = "Start_free_here", size = m.body }, function() ctx.callbacks.freeSki(picked) end)
	end
end

function Trails.build(ctx: any, parent: any, m: Metrics.Metrics, body: Metrics.Rect): any
	local list, lifts, region = Model.trails(ctx.mountain, ctx.profile)
	if #list == 0 then
		Kit.label(parent, "No trails here yet", rect(body.x, body.y, body.w, m.tap), { size = m.title, font = Kit.light })
		return nil
	end
	local picked = math.clamp(ctx.memory.trail or 1, 1, #list)
	local function pick(i: number, fromMap: boolean?) ctx.memory.trail = i; ctx.rebuild(fromMap) end
	local tall = body.h > body.w
	-- on a phone the map gives up the room for the free ski button; a phone on its side has it under the map
	local freeH = if m.phone then m.tap else math.floor(m.tap * 1.35)
	local under = m.phone and not tall
	local side = if tall then math.min(body.w, math.floor((body.h - (if m.phone then freeH + m.gap else 0)) * 0.44)) else math.min(body.h - (if under then freeH + m.gap else 0), math.floor(body.w * 0.54))
	local map = if tall then rect(body.x + (body.w - side) / 2, body.y, side, side) else rect(body.x, body.y, side, side)
	drawMap(ctx, parent, m, map, list, lifts, picked, region, pick)
	local col = if tall then rect(body.x, body.y + side + m.gap, body.w, body.h - side - m.gap) else rect(body.x + side + m.gap, body.y, body.w - side - m.gap, body.h)
	if under then
		drawFree(ctx, parent, m, rect(body.x, body.y + side + m.gap, side, freeH), picked)
	else
		drawFree(ctx, parent, m, rect(col.x, col.y, col.w, freeH), picked)
		col = rect(col.x, col.y + freeH + m.gap, col.w, col.h - freeH - m.gap)
	end

	-- the chosen trail
	local t = list[picked]
	local p = if m.phone then 0 else math.floor(18 * m.k)
	local nameH, infoH = math.floor(m.display * 1.2), math.floor(m.small * 1.6)
	local detailH = p * 2 + nameH + infoH * 2 + m.gap + m.tap
	local d = rect(col.x, col.y + col.h - detailH, col.w, detailH)
	local box = if m.phone then Kit.frame(parent, d) else Kit.panel(parent, d)
	box.Name = "Detail"
	local w = d.w - p * 2
	Kit.sign(box, region, t.diff, rect(p, p, nameH, nameH))
	Kit.label(box, t.name, rect(p + nameH + 6, p, w - nameH - 6, nameH), { size = m.display, font = Kit.light })
	Kit.label(box, string.format("%s   %s m long   %s m down   %d jumps", Kit.difficultyName[t.diff] or t.diff, Kit.comma(t.length), Kit.comma(t.drop), t.jumps), rect(p, p + nameH, w, infoH), { size = m.small, color = Kit.mute })
	local medal = MEDAL[t.medal or ""]
	if medal then Kit.icon(box, "coin", rect(p, p + nameH + infoH + infoH * 0.1, infoH * 0.8, infoH * 0.8), medal) end
	Kit.label(box, if t.best then "Best  " .. Kit.clock(t.best) .. (if t.next then "   " .. t.next else "") else (t.next or "Not ridden yet"), rect(p + (if medal then infoH else 0), p + nameH + infoH, w - (if medal then infoH else 0), infoH), { size = m.small, color = if t.best then Kit.white else Kit.mute })
	local bw = math.floor((w - m.gap * 2) / 3)
	local by = detailH - p - m.tap
	local run = Kit.button(box, "Run", rect(p, by, bw, m.tap), { name = "Start_run", style = "primary", size = m.body }, function() ctx.callbacks.startRun(picked, "run") end)
	Kit.button(box, "Slalom", rect(p + bw + m.gap, by, bw, m.tap), { name = "Start_slalom", size = m.body }, function() ctx.callbacks.startRun(picked, "slalom") end)
	Kit.button(box, "Big air", rect(p + (bw + m.gap) * 2, by, bw, m.tap), { name = "Start_bigair", size = m.body, disabled = t.jumps == 0 }, function() ctx.callbacks.startRun(picked, "bigair") end)

	local lh = col.h - detailH - m.gap
	local s = Kit.scroll(parent, rect(col.x, col.y, col.w, lh), 0, #list * (m.tap + 3) + 2, "TrailList")
	local rowW = col.w - 8
	for i, q in list do
		local b = Kit.button(s, "", rect(2, 2 + (i - 1) * (m.tap + 3), rowW - 2, m.tap), { name = "Trail_" .. i, style = "tab", size = m.body, selected = i == picked }, function() pick(i) end)
		Kit.label(b, tostring(i), rect(6, 0, m.body * 1.5, m.tap), { size = m.small, color = Kit.mute, align = "center" })
		Kit.sign(b, region, q.diff, rect(8 + m.body * 1.5, m.tap * 0.28, m.tap * 0.44, m.tap * 0.44))
		local x = 16 + m.body * 1.5 + m.tap * 0.44
		local right = math.floor((if m.phone then 92 else 150) * m.k)
		Kit.label(b, q.name, rect(x, 0, rowW - x - right - 14, m.tap), { size = m.body, color = if i == picked then Kit.white else Kit.mute, font = if i == picked then Kit.medium else Kit.regular })
		Kit.label(b, if q.best then Kit.clock(q.best) else Kit.comma(q.length) .. " m", rect(rowW - right - 10, 0, right, m.tap), { size = m.small, align = "right", color = MEDAL[q.medal or ""] or Kit.mute })
	end
	ctx.keepScroll(s, Vector2.new(0, math.clamp((picked - 1) * (m.tap + 3) - lh / 2 + m.tap / 2, 0, math.max(0, #list * (m.tap + 3) + 2 - lh))))
	return run
end

return Trails
