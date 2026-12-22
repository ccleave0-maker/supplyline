--!strict
-- The ten mountains in the order you unlock them, one tall photo card each.
local Metrics = require(script.Parent.Metrics)
local Kit = require(script.Parent.Kit)
local Photo = require(script.Parent.Photo)
local Model = require(script.Parent.Model)
local rect = Metrics.rect

local Mountains = { title = "Mountains" }

local function card(ctx: any, parent: any, m: Metrics.Metrics, r: Metrics.Rect, v: any): any
	local c = if m.phone then 10 else math.floor(18 * m.k)
	local f = Kit.panel(parent, r, 0.1, 6); f.Name = "Card_" .. v.id; f.ClipsDescendants = true
	local img = Kit.new("ImageLabel", { Name = "Photo", BackgroundTransparency = 1, Size = UDim2.fromScale(1, 1), ScaleType = Enum.ScaleType.Crop, ImageTransparency = if v.unlocked then 0 else 0.45, Parent = f })
	Kit.new("UICorner", { CornerRadius = UDim.new(0, 6), Parent = img })
	Photo.apply(img, v.id)
	Kit.scrim(f, rect(0, 0, r.w, r.h), if m.phone then 0.42 else 0.72, 0.04, 90)
	local w = r.w - c * 2
	local rowH, statH, placeH, nameH = math.floor(m.small * 1.55), math.floor(m.title * 1.25) + math.floor(m.micro * 1.4), math.floor(m.small * 1.6), math.floor(m.display * 1.18)
	local g = if m.phone then 5 else math.floor(12 * m.k)

	-- from the bottom up, so the button is always reachable
	local y = r.h - c - m.tap
	local button: any
	local at = rect(c, y, w, m.tap)
	if v.current then
		button = Kit.button(f, "Choose a trail", at, { name = "Go_" .. v.id, size = m.body, style = "primary" }, function() ctx.show("Trails") end)
	elseif v.unlocked then
		button = Kit.button(f, "Travel here", at, { name = "Go_" .. v.id, size = m.body, style = "primary" }, function() ctx.travel(v.id) end)
	elseif v.canUnlock then
		button = Kit.button(f, "Buy lift pass   " .. Kit.comma(v.price), at, { name = "Go_" .. v.id, size = m.body, style = "gold" }, function() ctx.callbacks.unlock(v.id) end)
	else
		button = Kit.button(f, v.reason, at, { name = "Go_" .. v.id, size = m.small, disabled = true }, function() end)
	end
	y -= g + rowH * #v.objectives
	for i, o in v.objectives do
		local oy = y + (i - 1) * rowH
		Kit.icon(f, if o.done then "tick" else "ring", rect(c, oy + rowH * 0.18, rowH * 0.64, rowH * 0.64), if o.done then Kit.good else Kit.mute)
		local count = if not o.done and o.goal and o.goal > 1 then string.format("%s / %s", Kit.comma(o.have or 0), Kit.comma(o.goal)) else ""
		local cw = if count ~= "" then math.floor(#count * m.micro * 0.62) + 6 else 0
		Kit.label(f, o.text, rect(c + rowH, oy, w - rowH - cw, rowH), { size = m.small, color = if o.done then Kit.mute else Kit.white })
		if cw > 0 then Kit.label(f, count, rect(c + w - cw, oy, cw, rowH), { size = m.micro, color = Kit.ice, align = "right" }) end
	end
	y -= g + statH
	local sx = c
	for i, s in { { Kit.comma(v.top) .. " m", "SUMMIT" }, { Kit.comma(v.longest) .. " m", "LONGEST" }, { tostring(v.trails), "TRAILS" } } do
		local sw = math.floor(w * (if i == 3 then 0.24 else 0.38))
		Kit.label(f, s[1], rect(sx, y, sw - 8, m.title * 1.25), { size = m.title, font = Kit.light })
		Kit.label(f, s[2], rect(sx, y + m.title * 1.25, sw - 8, m.micro * 1.4), { size = m.micro, color = Kit.mute, font = Kit.medium })
		sx += sw
	end
	local blurbH = math.floor(m.small * 1.25 * 3)
	if y - g - blurbH - placeH - nameH > c + (if m.phone then 0 else 24 * m.k) then
		y -= g + blurbH
		Kit.label(f, v.blurb, rect(c, y, w, blurbH), { size = m.small, wrap = true, valign = "bottom", color = Kit.mute })
	end
	y -= placeH + math.floor(g / 2)
	local fh = math.floor(placeH * 0.62)
	Kit.flag(f, v.flag, rect(c, y + (placeH - fh) / 2, fh * 1.5, fh))
	Kit.label(f, v.place, rect(c + fh * 1.5 + 7, y, w - fh * 1.5 - 7, placeH), { size = m.small, color = Kit.white })
	y -= nameH
	Kit.label(f, v.name, rect(c, y, w - nameH * 0.7, nameH), { size = m.display, font = Kit.light })
	local mark = math.floor(nameH * 0.5)
	if not v.unlocked then Kit.icon(f, "lock", rect(c + w - mark, y + (nameH - mark) / 2, mark, mark), Kit.white)
	elseif v.complete then Kit.icon(f, "tick", rect(c + w - mark, y + (nameH - mark) / 2, mark, mark), Kit.good)
	else Kit.label(f, string.format("%02d", v.order), rect(c + w - nameH * 0.68, y, nameH * 0.68, nameH), { size = m.small, color = Kit.mute, align = "right" }) end
	return button
end

function Mountains.build(ctx: any, parent: any, m: Metrics.Metrics, body: Metrics.Rect): any
	local list = Model.mountains(ctx.profile, ctx.mountain)
	local w = math.min(math.floor((if m.phone then 290 else 316) * m.k), math.floor(body.w * 0.84))
	local h = math.min(body.h - 8, math.floor((if m.phone then 430 else 580) * m.k))
	local total = #list * (w + m.gap) - m.gap + 4 -- two pixels all round for the outlines
	local s = Kit.scroll(parent, rect(body.x, body.y + math.max(0, math.floor((body.h - 8 - h) * 0.35)), body.w, h + 8), total, 0, "Mountains")
	local focus: any = nil
	local here = 1
	for i, v in list do
		local b = card(ctx, s, m, rect(2 + (i - 1) * (w + m.gap), 2, w, h - 2), v)
		if v.current then focus = b; here = i end
		focus = focus or b
	end
	ctx.keepScroll(s, Vector2.new(math.clamp((here - 1) * (w + m.gap) - m.gap, 0, math.max(0, total - body.w)), 0))
	return focus
end

return Mountains
