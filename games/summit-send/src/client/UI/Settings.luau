--!strict
-- Picture quality, sound, controls and the thanks to everyone whose data the mountains are made of.
local Metrics = require(script.Parent.Metrics)
local Kit = require(script.Parent.Kit)
local rect = Metrics.rect

local Settings = { title = "Settings" }
Settings.credits = {
	"Trails, lifts and place names © OpenStreetMap contributors, by way of Overture Maps, under the Open Database License (openstreetmap.org/copyright).",
	"Mountain photos contain modified Copernicus Sentinel data.",
	"Heights come from AWS Terrain Tiles: SRTM and other USGS and NASA data, EU-DEM made with Copernicus data, and national elevation surveys.",
	"Forests follow ESA WorldCover © ESA WorldCover project, contains modified Copernicus Sentinel data processed by the ESA WorldCover consortium.",
	"Resort and trail names belong to their owners. This game is not made or endorsed by any resort.",
}

function Settings.build(ctx: any, parent: any, m: Metrics.Metrics, body: Metrics.Rect): any
	local w = math.min(body.w - 8, math.floor(760 * m.k))
	local headH, step = math.floor(m.title * 1.6), math.max(8, m.gap)
	local lines = math.ceil(m.small * 1.32)
	-- how tall each credit gets at this width; generous, a trimmed licence text is no licence text
	local heights, total = {}, 0
	for i, c in Settings.credits do
		heights[i] = math.ceil(#c * m.small * 0.62 / w + 0.35) * lines + math.floor(m.small * 0.6)
		total += heights[i]
	end
	local canvas = (headH + m.tap + step * 2) * 3 + headH + total
	local s = Kit.scroll(parent, rect(body.x, body.y, body.w, body.h), 0, canvas, "Settings")
	local y = 0
	local focus: any = nil
	local function head(text: string) Kit.label(s, text, rect(2, y, w, headH), { size = m.title, font = Kit.light }); y += headH end
	local function choice(name: string, names: { string }, current: number, pick: (number) -> ())
		local g = 6
		local bw = math.floor((w - g * (#names - 1)) / #names)
		for i, n in names do
			local b = Kit.button(s, n, rect(2 + (i - 1) * (bw + g), y, bw, m.tap), { name = name .. "_" .. i, size = m.body, selected = i == current }, function() pick(i); ctx.rebuild() end)
			focus = focus or b
		end
		y += m.tap + step * 2
	end
	head("Picture")
	choice("Quality", { "Fast", "Balanced", "Beautiful" }, ctx.settings.quality, function(i) ctx.settings.quality = i; ctx.callbacks.quality(i) end)
	head("Sound")
	choice("Volume", { "Off", "25%", "50%", "75%", "100%" }, math.floor(ctx.settings.volume * 4 + 0.5) + 1, function(i) ctx.settings.volume = (i - 1) / 4; ctx.callbacks.volume((i - 1) / 4) end)
	head("Controls")
	Kit.button(s, "Show me how to ride", rect(2, y, math.min(w, math.floor(300 * m.k)), m.tap), { name = "Controls", size = m.body }, function() ctx.showHint() end)
	y += m.tap + step * 2
	head("Thanks to")
	for i, c in Settings.credits do
		Kit.label(s, c, rect(2, y, w, heights[i]), { size = m.small, wrap = true, valign = "top", color = Kit.mute, name = "Credit" })
		y += heights[i]
	end
	return focus
end

return Settings
