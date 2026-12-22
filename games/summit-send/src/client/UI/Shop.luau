--!strict
-- The gear shop: sections, a wall of items, and the chosen one with its numbers against what you wear now.
local Metrics = require(script.Parent.Metrics)
local Kit = require(script.Parent.Kit)
local Model = require(script.Parent.Model)
local rect = Metrics.rect

local Shop = { title = "Gear" }

local function swatches(colours: any): { Color3 }
	local out = {}
	for _, k in { "helmet", "lens", "jacket", "accent", "pants", "spray" } do
		if colours and colours[k] then table.insert(out, colours[k]) end
	end
	return out
end

-- The real model turning slowly, or its colours when there is no model.
local function picture(ctx: any, parent: any, r: Metrics.Rect, item: any, live: boolean)
	local colours = swatches(item.colours)
	local shown = false
	if item.model and (live or ctx.settings.quality > 1) then
		local tint = colours[1]
		local ok, model = pcall(ctx.makeModel, item.model, tint)
		if ok and model then
			local v = Kit.new("ViewportFrame", { Name = "Preview", BackgroundTransparency = 1, Position = UDim2.fromOffset(r.x, r.y), Size = UDim2.fromOffset(r.w, r.h), Ambient = Color3.fromRGB(150, 164, 184), LightColor = Color3.fromRGB(255, 246, 232), LightDirection = Vector3.new(-0.5, -1, -0.6), Parent = parent })
			local fine = pcall(function()
				local cam = Kit.new("Camera", { FieldOfView = 30, Parent = v })
				v.CurrentCamera = cam
				model.Parent = v
				local cf, size = model:GetBoundingBox()
				local reach = math.max(size.X, size.Y, size.Z) * 0.5 / math.tan(math.rad(15)) * (if size.Z > size.Y * 3 then 0.86 else 1.25)
				local function look(a: number) cam.CFrame = CFrame.lookAt(cf.Position + Vector3.new(math.cos(a), 0.55, math.sin(a)).Unit * reach, cf.Position) end
				look(0.9)
				if live then ctx.spin(look) end
			end)
			shown = fine
			if not fine then v:Destroy() end
		end
	end
	if shown then return end
	local n = math.max(1, #colours)
	local d = math.min(r.h * 0.62, r.w / (n + 0.5))
	if item.slot == "gear" then -- drawn skis or a board, for devices that cannot build the model
		local two = string.sub(item.id, 1, 3) == "ski"
		local h = r.h * 0.86
		for i = 1, if two then 2 else 1 do
			local w = h * (if two then 0.085 else 0.21)
			local b = Kit.frame(parent, rect(r.x + r.w / 2 - w / 2 + (if two then (i - 1.5) * w * 1.7 else 0), r.y + (r.h - h) / 2, w, h), Kit.ice, 0, math.floor(w / 2))
			b.Name = "Swatch"
			Kit.new("UIGradient", { Rotation = 90, Color = ColorSequence.new(Color3.fromRGB(255, 255, 255), Color3.fromRGB(60, 84, 110)), Parent = b })
		end
		return
	end
	if #colours == 0 then
		Kit.icon(parent, "flake", rect(r.x + (r.w - d) / 2, r.y + (r.h - d) / 2, d, d), Kit.white)
		return
	end
	for i, c in colours do
		local dot = Kit.frame(parent, rect(r.x + r.w / 2 - d * n * 0.36 + (i - 1) * d * 0.72 - d * 0.14, r.y + (r.h - d) / 2, d, d), c, 0, math.floor(d / 2))
		dot.Name = "Swatch"; dot.ZIndex = n - i + 1; dot:SetAttribute("Overlay", true)
		Kit.new("UIStroke", { Color = Kit.white, Transparency = 0.7, Parent = dot })
	end
end

local function status(i: any): (string, Color3)
	if i.equipped then return "Wearing", Kit.ice elseif i.owned then return "Owned", Kit.mute end
	return Kit.comma(i.price), if i.afford then Kit.gold else Kit.mute
end

local function detail(ctx: any, parent: any, m: Metrics.Metrics, r: Metrics.Rect, item: any, worn: any): any
	local f = Kit.panel(parent, r, 0.2); f.Name = "Detail"
	local p = if m.phone then 10 else math.floor(20 * m.k)
	local w = r.w - p * 2
	local nameH, lineH = math.floor(m.title * 1.5), math.floor(m.small * 1.35)
	local rowH = math.floor(m.small * 1.7)
	local statsH = if item.stats then rowH * #Model.statNames else 0
	local by = r.h - p - m.tap
	local wide = r.w > r.h * 1.5 -- phone upright: picture beside the text
	local textX, textW = p, w
	local picH: number
	if wide then
		local pw = math.floor(w * 0.36)
		picture(ctx, f, rect(p, p, pw, by - p - 6), item, true)
		textX, textW = p + pw + 10, w - pw - 10
		picH = 0
	else
		picH = math.max(0, by - p - 6 - nameH - lineH * 2 - statsH - 8)
		if picH >= 40 then picture(ctx, f, rect(p, p, w, picH), item, true) else picH = 0 end
	end
	local y = p + picH + (if picH > 0 then 4 else 0)
	Kit.label(f, item.name, rect(textX, y, textW, nameH), { size = m.title * 1.15, font = Kit.light })
	y += nameH
	local roomy = by - 6 - y - statsH >= lineH * 2
	if roomy then Kit.label(f, item.blurb, rect(textX, y, textW, lineH * 2), { size = m.small, wrap = true, valign = "top", color = Kit.mute }); y += lineH * 2 + 2 end
	if item.stats then
		local nw, vw = math.floor(textW * 0.32), math.floor(m.small * 3.2)
		rowH = math.min(rowH, math.floor((by - 6 - y) / #Model.statNames))
		for i, s in Model.statNames do
			local ry, v = y + (i - 1) * rowH, item.stats[s[1]]
			local base = if worn and worn.stats then worn.stats[s[1]] else v
			Kit.label(f, s[2], rect(textX, ry, nw, rowH), { size = m.small, color = Kit.mute })
			local br = rect(textX + nw + 6, ry + rowH / 2 - 2, textW - nw - vw - 12, 4)
			local fill = Kit.bar(f, br, v, if v >= base then Kit.ice else Kit.warn)
			if math.abs(v - base) > 0.005 then -- a hairline where your current gear stands
				local tick = Kit.frame(fill.Parent, rect(br.w * base - 1, -3, 2, 10), Kit.white); tick.Name = "Now"; tick:SetAttribute("Overlay", true)
			end
			local d = math.floor((v - base) * 100 + (if v >= base then 0.5 else -0.5))
			Kit.label(f, if d > 0 then "+" .. d elseif d < 0 then tostring(d) else tostring(math.floor(v * 100 + 0.5)), rect(textX + textW - vw, ry, vw, rowH), { size = m.small, align = "right", font = Kit.medium, color = if d > 0 then Kit.good elseif d < 0 then Kit.warn else Kit.mute })
		end
	end
	local at = rect(p, by, w, m.tap)
	if item.equipped then return Kit.button(f, "Wearing it", at, { name = "Action", size = m.body, disabled = true }, function() end)
	elseif item.owned then return Kit.button(f, "Use this", at, { name = "Action", size = m.body, style = "primary" }, function() ctx.callbacks.equip(item.id) end)
	elseif item.afford then return Kit.button(f, "Buy for " .. Kit.comma(item.price), at, { name = "Action", size = m.body, style = "gold" }, function() ctx.callbacks.buy(item.id) end) end
	return Kit.button(f, Kit.comma(item.price - ctx.coins()) .. " more coins", at, { name = "Action", size = m.body, disabled = true }, function() end)
end

local function upgrades(ctx: any, parent: any, m: Metrics.Metrics, r: Metrics.Rect): any
	local list, focus = Model.upgrades(ctx.profile), nil :: any
	local n, w = Metrics.columns(r.w - 10, (if m.phone then 250 else 360) * m.k, m.gap)
	local p = if m.phone then 10 else math.floor(18 * m.k)
	local nameH, lineH = math.floor(m.title * 1.5), math.floor(m.small * 1.35)
	local h = p * 2 + nameH + lineH * 2 + 6 + 6 + m.gap + m.tap
	local s = Kit.scroll(parent, r, 0, math.ceil(#list / n) * (h + m.gap) - m.gap + 4, "Upgrades")
	for i, u in list do
		local f = Kit.panel(s, rect(2 + ((i - 1) % n) * (w + m.gap), 2 + (i - 1) // n * (h + m.gap), w, h), 0.2); f.Name = "Upgrade_" .. u.id
		local iw = w - p * 2
		Kit.label(f, u.name, rect(p, p, iw, nameH), { size = m.title, font = Kit.light })
		Kit.label(f, u.blurb, rect(p, p + nameH, iw, lineH * 2), { size = m.small, wrap = true, valign = "top", color = Kit.mute })
		local sw = (iw - (u.max - 1) * 5) / u.max
		for l = 1, u.max do Kit.frame(f, rect(p + (l - 1) * (sw + 5), p + nameH + lineH * 2 + 6, sw, 4), if l <= u.level then Kit.ice else Kit.white, if l <= u.level then 0 else 0.84, 2).Name = "Level" end
		local at = rect(p, h - p - m.tap, iw, m.tap)
		local b = if not u.price then Kit.button(f, "Fully upgraded", at, { name = "Up_" .. u.id, size = m.body, disabled = true }, function() end)
			else Kit.button(f, string.format("Level %d for %s", u.level + 1, Kit.comma(u.price)), at, { name = "Up_" .. u.id, size = m.body, style = "gold", disabled = not u.afford }, function() ctx.callbacks.upgrade(u.id) end)
		focus = focus or b
	end
	return focus
end

function Shop.build(ctx: any, parent: any, m: Metrics.Metrics, body: Metrics.Rect): any
	local memory = ctx.memory
	local section = memory.section or (if ctx.profile then ctx.profile.kind else "ski")
	local tall = body.h > body.w
	local content: Metrics.Rect
	-- sections: a strip on top of a phone, a column beside everything else
	if tall or m.phone then
		local tw = math.max(m.tap * 1.7, math.min((body.w - 7 * 4) / 8, 150 * m.k))
		local s = Kit.scroll(parent, rect(body.x, body.y, body.w, m.tap), #Model.sections * (tw + 4), 0, "Sections")
		s.ScrollBarThickness = 0
		for i, q in Model.sections do
			Kit.button(s, q.name, rect(2 + (i - 1) * (tw + 4), 0, tw, m.tap), { name = "Section_" .. q.id, style = "tab", size = m.small, selected = q.id == section }, function() memory.section = q.id; memory.item = nil; ctx.rebuild(true) end)
			if q.id == section then ctx.keepScroll(s, Vector2.new(math.clamp((i - 1) * (tw + 4) - body.w / 2 + tw / 2, 0, math.max(0, #Model.sections * (tw + 4) - 4 - body.w)), 0)) end
		end
		content = rect(body.x, body.y + m.tap + m.gap, body.w, body.h - m.tap - m.gap)
	else
		local tw = math.floor(170 * m.k)
		for i, q in Model.sections do
			Kit.button(parent, q.name, rect(body.x, body.y + (i - 1) * (m.tap + 4), tw, m.tap), { name = "Section_" .. q.id, style = "tab", size = m.body, align = "left", selected = q.id == section }, function() memory.section = q.id; memory.item = nil; ctx.rebuild(true) end)
		end
		content = rect(body.x + tw + m.gap * 1.5, body.y, body.w - tw - m.gap * 1.5, body.h)
	end
	if section == "upgrades" then return upgrades(ctx, parent, m, content) end

	local list, worn = Model.items(section, ctx.profile), Model.worn(section, ctx.profile)
	local chosen = 1
	for i, it in list do if it.equipped or (not memory.item and worn and worn.id == it.id) then chosen = i end end
	for i, it in list do if it.id == memory.item then chosen = i end end
	local grid: Metrics.Rect, info: Metrics.Rect
	if tall then
		local ih = math.floor(math.min(content.h * 0.5, (if list[chosen].stats then 250 else 170) * m.k + (if m.phone then 0 else 80)))
		grid, info = rect(content.x, content.y, content.w, content.h - ih - m.gap), rect(content.x, content.y + content.h - ih, content.w, ih)
	else
		local iw = math.floor(content.w * (if m.phone then 0.42 else 0.36))
		grid, info = rect(content.x, content.y, content.w - iw - m.gap, content.h), rect(content.x + content.w - iw, content.y, iw, content.h)
	end
	local n, cw = Metrics.columns(grid.w - 10, (if m.phone then 104 else 190) * m.k, m.gap)
	local ch = math.floor((if m.phone then 92 else 168) * m.k)
	local s = Kit.scroll(parent, grid, 0, math.ceil(#list / n) * (ch + m.gap) - m.gap + 4, "Items")
	local focus: any = nil
	for i, it in list do
		local x, y = 2 + ((i - 1) % n) * (cw + m.gap), 2 + (i - 1) // n * (ch + m.gap)
		local b = Kit.button(s, "", rect(x, y, cw, ch), { name = "Item_" .. it.id, style = "card", size = m.small, selected = i == chosen }, function() memory.item = it.id; ctx.rebuild() end)
		local lh = math.floor(m.small * 1.5)
		picture(ctx, b, rect(6, 6, cw - 12, ch - lh * 2 - 14), it, false)
		Kit.label(b, it.name, rect(8, ch - lh * 2 - 4, cw - 16, lh), { size = m.small, font = Kit.medium })
		local text, color = status(it)
		if not it.owned then Kit.icon(b, "coin", rect(8, ch - lh - 4 + lh * 0.14, lh * 0.72, lh * 0.72), color) end
		Kit.label(b, text, rect(8 + (if it.owned then 0 else lh), ch - lh - 4, cw - 16 - (if it.owned then 0 else lh), lh), { size = m.small, color = color })
		if i == chosen then focus = b end
	end
	ctx.keepScroll(s, Vector2.new(0, math.clamp((chosen - 1) // n * (ch + m.gap) - grid.h / 2 + ch / 2, 0, math.max(0, math.ceil(#list / n) * (ch + m.gap) - m.gap - grid.h))))
	detail(ctx, parent, m, info, list[chosen], worn)
	return focus
end

return Shop
