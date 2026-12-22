--!strict
-- Opening shot of a mountain: its satellite photo, its name, and true things about it while it builds.
local Metrics = require(script.Parent.Metrics)
local Kit = require(script.Parent.Kit)
local Photo = require(script.Parent.Photo)
local Model = require(script.Parent.Model)
local rect = Metrics.rect

local Loading = {}

-- `back` fills the whole glass, `front` keeps to the safe area.
function Loading.build(back: any, front: any, m: Metrics.Metrics, id: string?, value: number, fact: number): any
	local shade = Kit.frame(back, rect(0, 0, 1, 1), Kit.ink, 0); shade.Name = "LoadingBack"; shade.Size = UDim2.fromScale(1, 1); shade.Active = true
	if id then
		local img = Kit.new("ImageLabel", { Name = "Photo", BackgroundTransparency = 1, Size = UDim2.fromScale(1, 1), ScaleType = Enum.ScaleType.Crop, ImageTransparency = 0.35, Parent = shade })
		Photo.apply(img, id)
	end
	local dark = Kit.scrim(shade, rect(0, 0, 1, 1), 0.75, 0.05, 90); dark.Size = UDim2.fromScale(1, 1)
	local root = Kit.frame(front, rect(0, 0, m.w, m.h)); root.Name = "Loading"; root.Active = true
	local w = math.min(m.w - m.pad * 2, math.floor(860 * m.k))
	local factH = math.floor(m.body * 1.35) * (if m.w < 600 then 3 else 2)
	local y = m.h - m.pad - factH
	local text = Kit.label(root, "", rect(m.pad, y, w, factH), { size = m.body, wrap = true, valign = "top", color = Kit.mute, name = "Fact" })
	y -= m.gap + 3
	local fill = Kit.bar(root, rect(m.pad, y, m.w - m.pad * 2, 3), value)
	local v = nil :: any
	for _, q in Model.mountains(nil, nil) do if q.id == id then v = q end end
	local small, big = math.floor(m.small * 1.7), math.floor(m.hero * 1.2)
	y -= m.gap + big
	local percent = math.floor(m.title * 3.4)
	Kit.label(root, if v then v.name else "Summit Send", rect(m.pad, y, m.w - m.pad * 2 - percent - 8, big), { size = m.hero, font = Kit.light, name = "Name" })
	local number = Kit.label(root, "0%", rect(m.w - m.pad - percent, y + big - m.title * 1.6, percent, m.title * 1.6), { size = m.title, font = Kit.light, align = "right", name = "Percent" })
	if v then
		local fh = math.floor(small * 0.6)
		Kit.flag(root, v.flag, rect(m.pad, y - small + (small - fh) / 2, fh * 1.5, fh))
		Kit.label(root, v.place, rect(m.pad + fh * 1.5 + 8, y - small, w - fh * 1.5 - 8, small), { size = m.small, color = Kit.mute })
	end
	local facts = Model.facts(id or "")
	text.Text = facts[(fact - 1) % #facts + 1]
	return {
		set = function(f: number)
			number.Text = math.floor(f * 100 + 0.5) .. "%"
			Kit.tween(fill, 0.3, { Size = UDim2.fromScale(math.clamp(f, 0, 1), 1) })
		end,
		fact = function(n: number) text.Text = facts[(n - 1) % #facts + 1] end,
		destroy = function() shade:Destroy(); root:Destroy() end,
	}
end

return Loading
