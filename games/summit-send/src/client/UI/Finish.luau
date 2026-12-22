--!strict
-- The moment after the finish line: time, medal, and the coins counting up.
local Metrics = require(script.Parent.Metrics)
local Kit = require(script.Parent.Kit)
local rect = Metrics.rect

local Finish = { title = "Finish" }
local MEDAL: { [string]: { any } } = { gold = { "Gold", Color3.fromRGB(236, 196, 96) }, silver = { "Silver", Color3.fromRGB(206, 216, 226) }, bronze = { "Bronze", Color3.fromRGB(206, 142, 96) } }
local MODE: { [string]: string } = { run = "Run", slalom = "Slalom", bigair = "Big air" }

function Finish.build(ctx: any, parent: any, m: Metrics.Metrics): any
	local q = ctx.result
	local lines, goals = q.lines or {}, q.objectives or {}
	local p = if m.phone then 12 else math.floor(30 * m.k)
	local w = math.min(m.w - 16, math.floor((if m.phone and not m.portrait then 620 elseif m.phone then 360 else 560) * m.k))
	local two = m.phone and not m.portrait -- a phone on its side: time left, coins right
	local small, timeH = math.floor(m.small * 1.6), math.floor(m.hero * 1.15)
	local rowH = math.floor(m.body * (if m.phone then 1.45 else 1.75))
	local extra = #goals + (if q.crown then 1 else 0)
	local leftH = small + timeH + small + (if two then 0 else m.gap)
	local rightH = rowH * #lines + 1 + m.gap + math.floor(m.title * 1.7) + (if extra > 0 then m.gap / 2 + rowH * extra else 0)
	local h = p * 2 + (if two then math.max(leftH, rightH) else leftH + rightH) + m.gap + m.tap
	-- never taller than the screen: rows give way first
	local over = h - (m.h - 12)
	if over > 0 and #lines + extra > 0 then
		local cut = math.min(rowH - math.ceil(m.small * 1.15), math.ceil(over / (#lines + extra)))
		rowH -= cut; rightH -= cut * (#lines + extra); h = p * 2 + (if two then math.max(leftH, rightH) else leftH + rightH) + m.gap + m.tap
	end
	local f = Kit.panel(parent, rect((m.w - w) / 2, math.max(4, (m.h - h) / 2), w, h), 0.12, 8); f.Name = "FinishCard"
	local colW = if two then math.floor((w - p * 3) * 0.4) else w - p * 2
	local x, y = p, p
	local place = ctx.trailName(q.trail)
	Kit.label(f, Kit.upper(place), rect(x, y, colW * (if two then 1 else 0.7), small), { size = m.small, font = Kit.medium, color = Kit.mute })
	if not two then Kit.label(f, MODE[q.mode or "run"] or "Run", rect(x + colW * 0.7, y, colW * 0.3, small), { size = m.small, color = Kit.mute, align = "right" }) end
	Kit.label(f, Kit.clock(q.time or 0), rect(x, y + small, colW * (if two then 1 else 0.62), timeH), { size = m.hero, font = Kit.light, name = "Time" })
	local medal = MEDAL[q.medal or ""]
	local note = if q.best then "New best time" elseif q.first then "First time down" else ""
	if medal and q.mode ~= "slalom" then
		if two then
			Kit.icon(f, "coin", rect(x, y + small + timeH + small * 0.1, small * 0.8, small * 0.8), medal[2])
			Kit.label(f, medal[1] .. (if note ~= "" then ", " .. string.lower(note) else ""), rect(x + small, y + small + timeH, colW - small, small), { size = m.small, color = medal[2] })
		else
			local d = math.floor(timeH * 0.62)
			Kit.icon(f, "coin", rect(x + colW - d, y + small + (timeH - d) / 2, d, d), medal[2])
			Kit.label(f, medal[1], rect(x + colW * 0.62, y + small, colW * 0.38 - d - 8, timeH), { size = m.title, font = Kit.light, color = medal[2], align = "right" })
			Kit.label(f, note, rect(x, y + small + timeH, colW, small), { size = m.small, color = Kit.ice })
		end
	else
		Kit.label(f, note, rect(x, y + small + timeH, colW, small), { size = m.small, color = Kit.ice })
	end
	if two then x = p * 2 + colW; colW = w - p - x else y += leftH end
	for _, l in lines do
		Kit.label(f, Kit.upper(string.sub(l.label, 1, 1)) .. string.sub(l.label, 2), rect(x, y, colW * 0.68, rowH), { size = m.body, color = Kit.mute })
		Kit.label(f, Kit.comma(l.coins), rect(x + colW * 0.68, y, colW * 0.32, rowH), { size = m.body, align = "right" })
		y += rowH
	end
	Kit.frame(f, rect(x, y + m.gap / 4, colW, 1), Kit.white, 0.84)
	y += 1 + m.gap / 2
	local th = math.floor(m.title * 1.7)
	Kit.label(f, "Coins", rect(x, y, colW * 0.4, th), { size = m.title, font = Kit.light })
	Kit.icon(f, "coin", rect(x + colW - th * 0.62, y + th * 0.19, th * 0.62, th * 0.62), Kit.gold)
	local sum = Kit.label(f, Kit.comma(if ctx.counted then q.total or 0 else 0), rect(x + colW * 0.4, y, colW * 0.6 - th * 0.8, th), { size = m.title * 1.25, font = Kit.medium, color = Kit.gold, align = "right", name = "Total" })
	y += th + (if extra > 0 then m.gap / 2 else 0)
	for _, g in goals do
		Kit.icon(f, "tick", rect(x, y + rowH * 0.2, rowH * 0.6, rowH * 0.6), Kit.good)
		Kit.label(f, g, rect(x + rowH, y, colW - rowH, rowH), { size = m.body, color = Kit.good })
		y += rowH
	end
	if q.crown then Kit.label(f, "Every summit is yours. Season prize paid.", rect(x, y, colW, rowH), { size = m.body, color = Kit.gold }) end
	local bw = math.floor((w - p * 2 - m.gap * 2) / 3)
	local by = h - p - m.tap
	local again = Kit.button(f, "Ride again", rect(p, by, bw, m.tap), { name = "Again", style = "primary", size = m.body }, function() ctx.callbacks.retry() end)
	Kit.button(f, "Trails", rect(p + bw + m.gap, by, bw, m.tap), { name = "Trails", size = m.body }, function() ctx.show("Trails") end)
	Kit.button(f, "Keep riding", rect(p + (bw + m.gap) * 2, by, bw, m.tap), { name = "Free", size = m.body }, function() ctx.callbacks.freeRide() end)
	if not ctx.counted then
		ctx.counted = true
		task.spawn(function()
			local t0, total = os.clock(), q.total or 0
			while sum.Parent and f.Parent do
				local t = math.clamp((os.clock() - t0) / 1.1, 0, 1)
				sum.Text = Kit.comma(total * (1 - (1 - t) ^ 3))
				if t >= 1 then break end
				task.wait()
			end
		end)
	end
	return again
end

return Finish
