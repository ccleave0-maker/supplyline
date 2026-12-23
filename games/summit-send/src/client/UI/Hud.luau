--!strict
-- What you see while riding: a few thin numbers at the edges and the trick name in the middle.
local Metrics = require(script.Parent.Metrics)
local Kit = require(script.Parent.Kit)
local rect = Metrics.rect

local Hud = {}
Hud.__index = Hud

function Hud.new(parent: any, m: Metrics.Metrics, ctx: any): any
	local r = Metrics.hud(m)
	local root = Kit.frame(parent, rect(0, 0, m.w, m.h)); root.Name = "Hud"
	local self: any = setmetatable({ root = root, m = m, r = r, ctx = ctx, shown = {} :: { [any]: any }, clock = 0, popped = 0 }, Hud)
	local function label(name: string, size: number, o: { [string]: any }?): any
		local q: any = o or {}
		q.size, q.name, q.shadow = size, name, true
		return Kit.label(root, "", (r :: any)[name], q)
	end
	Kit.scrim(root, rect(0, 0, m.w, m.h * 0.26), 0.42, 1, 90)
	local low = math.min(m.h * 0.72, r.speed.y - m.hero * 0.6)
	Kit.scrim(root, rect(0, low, m.w, m.h - low), 1, 0.35, 90)
	self.trail = label("trail", m.small, { font = Kit.medium })
	self.time = label("time", m.display, { font = Kit.light })
	self.fill = Kit.bar(root, r.bar, 0)
	self.barBack = self.fill.Parent
	self.sub = label("sub", m.small, { font = Kit.medium })
	self.speed = label("speed", m.hero, { font = Kit.light, align = "center" })
	Kit.label(root, "KM/H", r.unit, { size = m.micro, font = Kit.medium, align = "center", fade = 0.15, shadow = true })
	self.alt = label("alt", m.title, { font = Kit.regular, align = "center" })
	Kit.label(root, "METRES UP", r.altUnit, { size = m.micro, font = Kit.medium, align = "center", fade = 0.15, shadow = true })
	self.weather = label("weather", m.title, { font = Kit.regular, align = "center" })
	Kit.label(root, "WEATHER", r.weatherUnit, { size = m.micro, font = Kit.medium, align = "center", fade = 0.15, shadow = true })

	local c = r.coins
	local d = math.floor(m.title * 1.05)
	Kit.icon(root, "coin", rect(c.x + c.w - d, c.y + (c.h - d) / 2, d, d), Kit.gold)
	self.coins = Kit.label(root, "", rect(c.x, c.y, c.w - d - 6, c.h), { size = m.title, font = Kit.medium, color = Kit.gold, align = "right", name = "coins", shadow = true })
	local menu = Kit.button(root, "", r.menu, { name = "Menu", style = "card", size = m.small }, function() ctx.toggleMenu() end)
	Kit.icon(menu, "menu", rect(r.menu.w * 0.28, r.menu.h * 0.28, r.menu.w * 0.44, r.menu.h * 0.44), Kit.white)
	self.retry = Kit.button(root, "", r.retry, { name = "Retry", style = "card", size = m.small }, function() ctx.callbacks.retry() end)
	Kit.icon(self.retry, "retry", rect(r.retry.w * 0.28, r.retry.h * 0.28, r.retry.w * 0.44, r.retry.h * 0.44), Kit.white)
	self.top = Kit.button(root, "Back to top", r.top, { name = "Top", style = "card", size = m.small }, function() ctx.callbacks.retry() end)
	self.top.Visible = false
	self.topText = self.top:FindFirstChild("Text")
	menu.Selectable, self.retry.Selectable, self.top.Selectable = false, false, false -- a stick must never leave the ride for these

	self.trick = Kit.label(root, "", r.trick, { size = m.display, font = Kit.light, align = "center", name = "trick", fade = 1, shadow = true })
	self.points = Kit.label(root, "", r.points, { size = m.title, font = Kit.bold, color = Kit.ice, align = "center", name = "points", fade = 1, shadow = true })
	self.warn = Kit.panel(root, rect(r.warn.x + r.warn.w * 0.1, r.warn.y, r.warn.w * 0.8, r.warn.h), 0.2); self.warn.Name = "Warn"; self.warn.Visible = false
	self.warnText = Kit.label(self.warn, "", rect(10, 0, r.warn.w * 0.8 - 20, r.warn.h), { size = m.body, font = Kit.medium, color = Kit.warn, align = "center" })
	self.pill = Kit.frame(root, r.notice, Kit.ink, 1, 6); self.pill.Name = "Pill"
	self.notice = Kit.label(root, "", r.notice, { size = if m.phone then m.small else m.body, font = Kit.medium, align = "center", wrap = m.phone, name = "notice", fade = 1 })
	if not m.touch and not m.phone then self.keys = Kit.label(root, "", r.keys, { size = m.small, align = "right", name = "keys", fade = 0.15, shadow = true }) end
	self:profile(ctx.profile)
	self:caption()
	return self
end

function Hud:text(label: any, value: string)
	if self.shown[label] ~= value then self.shown[label] = value; label.Text = value end
end
function Hud:caption()
	local input = self.ctx.input
	if self.keys then self:text(self.keys, if input.isPad() then "D-pad  Trails  Mountains  Gear" else "M  Trails     N  Mountains     B  Gear") end
	self:text(self.topText, if input.isTouch() then "Back to top" elseif input.isPad() then "Back to top   D-pad down" else "Back to top   R")
end
function Hud:profile(p: any)
	self:text(self.coins, Kit.comma(if p then p.coins or 0 else 0))
end

function Hud:update(state: any, run: any, weather: string, emin: number)
	local now = os.clock()
	if now - self.clock < 0.04 then return end
	self.clock = now
	local v = state.vel
	self:text(self.speed, tostring(math.floor(math.sqrt(v.X * v.X + v.Y * v.Y + v.Z * v.Z) * 3.6 + 0.5)))
	self:text(self.alt, Kit.comma((state.pos.Y - 100) / 1.35 + emin))
	self:text(self.weather, weather)
	local on = run ~= nil and run.active
	if self.shown.on ~= on then
		self.shown.on = on
		self.barBack.Visible, self.sub.Visible, self.time.Visible, self.retry.Visible = on, on, on, on
	end
	local free = run ~= nil and run.mode == "free"
	if self.shown.free ~= free then self.shown.free = free; self.top.Visible = free end
	if not on then self:text(self.trail, if free then "FREE SKI" else "FREE RIDE") end
	if on then
		self:text(self.trail, Kit.upper(run.name))
		self:text(self.time, Kit.clock(run.time))
		if math.abs((self.shown.progress or -1) - run.progress) > 0.002 then self.shown.progress = run.progress; self.fill.Size = UDim2.fromScale(math.clamp(run.progress, 0, 1), 1) end
		local s = Kit.comma(run.style) .. " style"
		local slalom = (run.gatesTotal or 0) > 0
		if slalom then s = string.format("%d of %d gates   ", run.gates, run.gatesTotal) .. s end
		if (run.flakesTotal or 0) > 0 and not (slalom and self.m.phone) then s ..= string.format("   %d of %d flakes", run.flakes, run.flakesTotal) end
		self:text(self.sub, s)
	end
	local off = if on then run.offTrail or 0 else 0
	if off > 0 then self:text(self.warnText, string.format("Back to the trail  %d", math.ceil(off))) end
	if self.warn.Visible ~= (off > 0) then self.warn.Visible = off > 0 end
end

-- A label and its shadow come and go together.
local function fade(l: any, time: number, to: number, more: { [string]: any }?)
	local goal: { [string]: any } = more or {}
	goal.TextTransparency = to
	Kit.tween(l, time, goal)
	local s = l:FindFirstChildOfClass("UIStroke")
	if s then Kit.tween(s, time, { Transparency = if to >= 1 then 1 else Kit.shade }) end
end

-- Big thin name that settles into place, points under it, then gone.
function Hud:pop(name: string, points: string, color: Color3?)
	self.popped += 1
	local id = self.popped
	self:text(self.trick, name); self:text(self.points, points)
	self.points.TextColor3 = color or Kit.ice
	local y = self.r.trick.y
	self.trick.Position = UDim2.fromOffset(self.r.trick.x, y + 14)
	fade(self.trick, 0.35, 0, { Position = UDim2.fromOffset(self.r.trick.x, y) }); fade(self.points, 0.5, 0)
	task.delay(1.5, function()
		if id ~= self.popped or not self.root.Parent then return end
		fade(self.trick, 0.5, 1); fade(self.points, 0.5, 1)
	end)
end

local TONE: { [string]: Color3 } = { coins = Kit.gold, flake = Kit.gold, unlock = Kit.good, objective = Kit.good, error = Kit.warn, save = Kit.mute, travel = Kit.ice, trick = Kit.ice }
function Hud:say(kind: string, text: string)
	self.said = (self.said or 0) + 1
	local id = self.said
	self:text(self.notice, text); self.notice.TextColor3 = TONE[kind] or Kit.white
	-- a dark strip just behind the words
	local r, size = self.r.notice, self.notice.TextSize
	local long = (utf8.len(text) or #text) * size * 0.62
	local w = math.min(r.w, math.floor(long) + 28)
	local h = if self.m.phone and long <= r.w then math.floor(size * 1.7) else r.h
	self.pill.Position = UDim2.fromOffset(r.x + (r.w - w) / 2, r.y + (r.h - h) / 2); self.pill.Size = UDim2.fromOffset(w, h)
	Kit.tween(self.pill, 0.25, { BackgroundTransparency = 0.35 })
	fade(self.notice, 0.25, 0)
	task.delay(2.6, function()
		if id == self.said and self.root.Parent then fade(self.notice, 0.5, 1); Kit.tween(self.pill, 0.5, { BackgroundTransparency = 1 }) end
	end)
end

-- First ride only: the controls for this device. Tap it, or just ride.
function Hud:hint(rows: { { string } }, done: () -> ())
	local m, r = self.m, self.r
	local rowH = math.floor(m.small * 1.75)
	local w = math.min(m.w - 24, math.floor((if m.phone then 320 else 460) * m.k))
	local pad = if m.phone then 9 else 18
	local head = math.floor(m.title * 1.45)
	local h = pad * 2 + head + rowH * #rows + math.floor(m.small * 1.5)
	-- a phone has room only in the middle, anything bigger keeps the rider in view
	local y = if m.phone then math.max(r.sub.y + r.sub.h + 4, math.floor((r.trick.y + r.speed.y - h) / 2)) else math.floor((m.h - h) / 2)
	local x = if not m.phone then r.trail.x elseif m.touch and not m.portrait then r.speed.x + (r.speed.w - w) / 2 else (m.w - w) / 2
	local b = Kit.button(self.root, "", rect(x, y, w, h), { name = "Hint", style = "card", size = m.small }, function() done() end)
	b.Selectable = false
	b.BackgroundTransparency = 0.12
	Kit.label(b, "How to ride", rect(pad, pad, w - pad * 2, head), { size = m.title, font = Kit.light })
	local kw = math.floor(w * 0.27)
	for i, row in rows do
		local ry = pad + head + (i - 1) * rowH
		Kit.label(b, row[1], rect(pad, ry, kw, rowH), { size = m.small, font = Kit.bold, color = Kit.ice })
		Kit.label(b, row[2], rect(pad + kw + 8, ry, w - pad * 2 - kw - 8, rowH), { size = m.small })
	end
	Kit.label(b, "Tap to close", rect(pad, h - pad - math.floor(m.small * 1.5), w - pad * 2, math.floor(m.small * 1.5)), { size = m.micro, color = Kit.mute, align = "right" })
	return b
end

return Hud
