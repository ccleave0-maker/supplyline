--!strict
-- Every size on screen, worked out from the canvas alone. Pure, so the layout can be tested without Roblox.

export type Rect = { x: number, y: number, w: number, h: number }
export type Metrics = {
	w: number,
	h: number,
	touch: boolean,
	phone: boolean,
	portrait: boolean,
	k: number, -- size factor, 1 on a laptop
	pad: number,
	gap: number,
	tap: number, -- smallest button side
	hero: number,
	display: number,
	title: number,
	body: number,
	small: number,
	micro: number,
}

local Metrics = {}
local floor, min, max, clamp = math.floor, math.min, math.max, math.clamp

function Metrics.rect(x: number, y: number, w: number, h: number): Rect
	return { x = floor(x + 0.5), y = floor(y + 0.5), w = max(1, floor(w + 0.5)), h = max(1, floor(h + 0.5)) }
end
local rect = Metrics.rect

function Metrics.new(w: number, h: number, touch: boolean): Metrics
	local short, phone = min(w, h), min(w, h) < 520
	local k = if phone then clamp(short / 375, 0.85, 1.15) else clamp(min(w / 1366, h / 768), 0.85, 1.9)
	local function s(phoneSize: number, size: number): number return floor((if phone then phoneSize else size) * k + 0.5) end
	return {
		w = w, h = h, touch = touch, phone = phone, portrait = h > w, k = k,
		pad = s(12, 40), gap = s(8, 16), tap = max(44, s(44, 46)),
		hero = s(40, 68), display = s(24, 40), title = s(17, 22), body = s(13, 16), small = max(11, s(12, 13)), micro = max(10, s(11, 11)),
	}
end

-- Heads-up display. Bottom corners belong to the thumbs when `touch` is on.
export type Hud = { [string]: Rect }
function Metrics.hud(m: Metrics): Hud
	local p = if m.phone then 10 else floor(m.pad * 0.7)
	local r = {} :: Hud
	local timerW = min(floor((if m.phone then 170 else 320) * m.k), floor(m.w * 0.46))
	r.trail = rect(p, p, timerW, m.small * 1.5)
	r.time = rect(p, p + m.small * 1.5, timerW, m.display * 1.15)
	r.bar = rect(p, r.time.y + r.time.h + 4, timerW, 3)
	r.sub = rect(p, r.bar.y + 7, timerW, m.small * 1.5)
	r.top = rect(p, r.time.y + 2, min(timerW, floor((if m.phone then 128 else 210) * m.k)), m.tap) -- free skiing: a button where the clock would be
	r.menu = rect(m.w - p - m.tap, p, m.tap, m.tap)
	r.retry = rect(m.w - p - m.tap * 2 - m.gap, p, m.tap, m.tap)
	local coinsW = floor((if m.phone then 86 else 150) * m.k)
	r.coins = if m.portrait and m.phone then rect(m.w - p - coinsW, r.menu.y + m.tap + 6, coinsW, m.title * 1.5) else rect(r.retry.x - m.gap - coinsW, p + (m.tap - m.title * 1.5) / 2, coinsW, m.title * 1.5)
	-- speed, altitude and weather in one quiet line at the bottom centre
	local controls = if m.touch and m.portrait then max(Metrics.touch(m).pad.h, Metrics.touch(m).zone.h) + p * 2 else 0
	local free = if m.touch and not m.portrait then m.w - Metrics.touch(m).pad.w - Metrics.touch(m).zone.w - p * 4 else m.w - p * 2
	local cw = min(free, floor((if m.phone then 300 else 560) * m.k)); local ch = floor(m.hero * 1.12)
	local cx = if m.touch and not m.portrait then Metrics.touch(m).pad.w + p * 2 + free / 2 else m.w / 2
	local cy = m.h - p - ch - m.small * 1.5 - controls
	local mid = floor(cw * 0.36); local side = floor((cw - mid) / 2)
	r.speed = rect(cx - mid / 2, cy, mid, ch)
	r.unit = rect(cx - mid / 2, cy + ch, mid, m.small * 1.5)
	r.alt = rect(cx - mid / 2 - side, cy + ch - m.title * 1.4, side, m.title * 1.4)
	r.altUnit = rect(r.alt.x, cy + ch, side, m.small * 1.5)
	r.weather = rect(cx + mid / 2, cy + ch - m.title * 1.4, side, m.title * 1.4)
	r.weatherUnit = rect(r.weather.x, cy + ch, side, m.small * 1.5)
	-- centre stage: trick, combo, warnings
	local tight = m.phone and not m.portrait -- a low screen: stay between the thumbs
	local mx = if tight then cx else m.w / 2
	local tw = min(if tight then free else m.w - p * 2, floor((if m.phone then 300 else 640) * m.k))
	local ty = max(r.sub.y + r.sub.h + 6, floor(m.h * 0.2)); if m.phone and m.portrait then ty = max(ty, r.coins.y + r.coins.h + 8) end
	if tight and mx - tw / 2 > r.time.x + timerW then ty = r.menu.y + m.tap + 4 end
	r.trick = rect(mx - tw / 2, ty, tw, m.display * 1.25)
	r.points = rect(mx - tw / 2, ty + m.display * 1.25, tw, m.title * 1.4)
	r.warn = rect(mx - tw / 2, r.points.y + r.points.h + min(m.gap, 8), tw, if tight then 32 else m.tap)
	r.notice = rect(mx - tw / 2, r.warn.y + r.warn.h + 4, tw, if m.phone then m.small * 2.7 else m.body * 2)
	r.keys = rect(m.w - p - floor(360 * m.k), m.h - p - m.small * 1.6, floor(360 * m.k), m.small * 1.6)
	return r
end

-- Thumb controls: steering left; on the right a big jump button with tuck above it, and brake and two grabs in the next column.
export type Touch = { pad: Rect, zone: Rect, jump: Rect, tuck: Rect, brake: Rect, grabA: Rect, grabB: Rect }
function Metrics.touch(m: Metrics): Touch
	local u = floor((if m.phone then 1 else 1.25) * 60 * clamp(m.k, 0.9, 1.3)); u = max(44, min(u, floor((m.w - 30) / 6.2)))
	local p, g = 10, 8; local big = floor(u * 1.4)
	local zw, zh = big + u + g, u * 3 + g * 2
	local x, y = m.w - p - zw, m.h - p - zh
	local jump = rect(m.w - p - big, m.h - p - big, big, big)
	return {
		pad = rect(p, m.h - p - floor(u * 2.3), min(floor(u * 2.9), m.w - zw - p * 3), floor(u * 2.3)),
		zone = rect(x, y, zw, zh),
		jump = jump,
		tuck = rect(jump.x, jump.y - g - u, u, u),
		brake = rect(jump.x - g - u, jump.y + big - u, u, u),
		grabA = rect(jump.x - g - u, jump.y + big - u * 2 - g, u, u),
		grabB = rect(jump.x - g - u, jump.y + big - u * 3 - g * 2, u, u),
	}
end

-- Menu frame: header, tabs, content.
export type Shell = { header: Rect, title: Rect, tabs: Rect, coins: Rect, close: Rect, body: Rect }
function Metrics.shell(m: Metrics): Shell
	local p, tap = m.pad, m.tap
	local top = if m.phone then 6 else floor(m.pad * 0.8)
	local close = rect(m.w - p - tap, top, tap, tap)
	local coinsW = floor((if m.phone then 92 else 150) * m.k)
	local coins = rect(close.x - m.gap - coinsW, top, coinsW, tap)
	if m.portrait and m.w < 700 then
		local tabs = rect(p, top + tap + 4, m.w - p * 2, tap)
		local y = tabs.y + tabs.h + m.gap
		return { header = rect(0, 0, m.w, y), title = rect(p, top, coins.x - p - m.gap, tap), tabs = tabs, coins = coins, close = close, body = rect(p, y, m.w - p * 2, m.h - y - p) }
	end
	local titleW = floor((if m.phone then 150 else 330) * m.k)
	local tabsX = p + titleW + m.gap
	local y = top + tap + (if m.phone then 8 else m.pad * 0.7)
	return { header = rect(0, 0, m.w, y), title = rect(p, top, titleW, tap), tabs = rect(tabsX, top, coins.x - m.gap - tabsX, tap), coins = coins, close = close, body = rect(p, y, m.w - p * 2, m.h - y - p) }
end

-- Columns of equal width that fit `w`, each at least `least` wide.
function Metrics.columns(w: number, least: number, gap: number): (number, number)
	local n = max(1, floor((w + gap) / (least + gap)))
	return n, floor((w - gap * (n - 1)) / n)
end

return Metrics
