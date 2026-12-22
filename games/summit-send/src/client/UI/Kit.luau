--!strict
-- Look and feel: thin type, dark glass, one ice blue, one gold for coins. Small constructors, positions in pixels.
local TweenService = game:GetService("TweenService")
local Metrics = require(script.Parent.Metrics)
type Rect = Metrics.Rect

local Kit = {}
local rgb = Color3.fromRGB

Kit.ink = rgb(7, 11, 17)
Kit.glass = rgb(16, 24, 34)
Kit.white = rgb(240, 245, 250)
Kit.mute = rgb(160, 176, 192)
Kit.ice = rgb(142, 214, 255)
Kit.gold = rgb(236, 196, 120)
Kit.warn = rgb(255, 128, 104)
Kit.good = rgb(140, 226, 176)
Kit.shade = 0.38 -- transparency of the outline behind text that sits on the snow
Kit.clicked = nil :: (() -> ())? -- plays the click sound

local FAMILY = "rbxasset://fonts/families/Montserrat.json"
Kit.light = Font.new(FAMILY, Enum.FontWeight.Light)
Kit.regular = Font.new(FAMILY, Enum.FontWeight.Regular)
Kit.medium = Font.new(FAMILY, Enum.FontWeight.Medium)
Kit.bold = Font.new(FAMILY, Enum.FontWeight.SemiBold)

-- Any instance from a property table; Parent goes last so nothing is laid out twice.
function Kit.new(class: string, props: { [string]: any }): any
	local o = Instance.new(class :: any) :: any
	for k, v in props do
		if k ~= "Parent" then o[k] = v end
	end
	if props.Parent then o.Parent = props.Parent end
	return o
end
local new = Kit.new

local function place(p: { [string]: any }, r: Rect): { [string]: any }
	p.Position = UDim2.fromOffset(r.x, r.y); p.Size = UDim2.fromOffset(r.w, r.h); return p
end

function Kit.frame(parent: any, r: Rect, color: Color3?, transparency: number?, radius: number?): any
	local f = new("Frame", place({ BackgroundColor3 = color or Kit.glass, BackgroundTransparency = if color then transparency or 0 else transparency or 1, BorderSizePixel = 0, Parent = parent }, r))
	if radius then new("UICorner", { CornerRadius = UDim.new(0, radius), Parent = f }) end
	return f
end

-- Dark frosted panel: deep tint, hairline edge, faint light from above. The world behind is blurred while a menu is open.
function Kit.panel(parent: any, r: Rect, transparency: number?, radius: number?): any
	local f = Kit.frame(parent, r, Kit.glass, transparency or 0.28, radius or 6)
	f.Active = true
	new("UIStroke", { Color = Kit.white, Transparency = 0.88, Thickness = 1, Parent = f })
	new("UIGradient", { Rotation = 90, Color = ColorSequence.new(rgb(255, 255, 255), rgb(176, 190, 206)), Parent = f })
	return f
end

export type LabelOptions = { size: number, font: Font?, color: Color3?, align: string?, valign: string?, wrap: boolean?, fade: number?, name: string?, z: number?, shadow: boolean? }
-- One line shrinks to fit its box; `wrap` flows over several lines at a fixed size and trims the end.
function Kit.label(parent: any, text: string, r: Rect, o: LabelOptions): any
	local l = new("TextLabel", place({
		Name = o.name or "Label", BackgroundTransparency = 1, Text = text, FontFace = o.font or Kit.regular, TextColor3 = o.color or Kit.white, TextTransparency = o.fade or 0,
		TextSize = o.size, TextWrapped = o.wrap == true, TextScaled = not o.wrap, TextTruncate = if o.wrap then Enum.TextTruncate.AtEnd else Enum.TextTruncate.None,
		TextXAlignment = if o.align == "center" then Enum.TextXAlignment.Center elseif o.align == "right" then Enum.TextXAlignment.Right else Enum.TextXAlignment.Left,
		TextYAlignment = if o.valign == "top" then Enum.TextYAlignment.Top elseif o.valign == "bottom" then Enum.TextYAlignment.Bottom else Enum.TextYAlignment.Center,
		ZIndex = o.z or 1, Parent = parent,
	}, r))
	if o.shadow then new("UIStroke", { Color = Kit.ink, Transparency = if o.fade == 1 then 1 else Kit.shade, Thickness = 1.5, Parent = l }) end -- keeps thin type readable on bright snow
	if not o.wrap then new("UITextSizeConstraint", { MaxTextSize = math.min(100, o.size), MinTextSize = 7, Parent = l }) end
	return l
end

export type ButtonOptions = { style: string?, size: number, name: string?, font: Font?, selected: boolean?, disabled: boolean?, align: string? }
local STYLE = {
	primary = { bg = Kit.ice, bt = 0.06, hot = 0, text = Kit.ink, edge = 1 },
	gold = { bg = Kit.gold, bt = 0.06, hot = 0, text = Kit.ink, edge = 1 },
	ghost = { bg = Kit.white, bt = 0.93, hot = 0.8, text = Kit.white, edge = 0.78 },
	tab = { bg = Kit.white, bt = 1, hot = 0.9, text = Kit.mute, edge = 1 },
	card = { bg = Kit.glass, bt = 0.28, hot = 0.1, text = Kit.white, edge = 0.88 },
}
function Kit.button(parent: any, text: string, r: Rect, o: ButtonOptions, click: () -> ()): any
	local s = (STYLE :: any)[o.style or "ghost"]
	local rest = if o.disabled then math.max(s.bt, 0.9) elseif o.selected then s.hot else s.bt
	local b = new("TextButton", place({
		Name = o.name or text, AutoButtonColor = false, BackgroundColor3 = if o.disabled then Kit.white else s.bg, BackgroundTransparency = rest, BorderSizePixel = 0, Text = "",
		Selectable = true, Parent = parent,
	}, r))
	new("UICorner", { CornerRadius = UDim.new(0, 5), Parent = b })
	if s.edge < 1 or o.selected then new("UIStroke", { Color = if o.selected then Kit.ice else Kit.white, Transparency = if o.selected then 0.15 else s.edge, Thickness = 1, ApplyStrokeMode = Enum.ApplyStrokeMode.Border, Parent = b }) end
	if text ~= "" then
		local inset = math.min(12, math.floor(r.w * 0.08))
		Kit.label(b, text, Metrics.rect(inset, 0, r.w - inset * 2, r.h), { size = o.size, font = o.font or Kit.medium, align = o.align or "center", color = if o.disabled then Kit.mute elseif o.selected and o.style == "tab" then Kit.white else s.text, name = "Text" })
	end
	local function hot(on: boolean)
		if not o.disabled then TweenService:Create(b, TweenInfo.new(0.14), { BackgroundTransparency = if on then s.hot else rest }):Play() end
	end
	b.MouseEnter:Connect(function() hot(true) end); b.MouseLeave:Connect(function() hot(false) end)
	b.SelectionGained:Connect(function() hot(true) end); b.SelectionLost:Connect(function() hot(false) end)
	b.Activated:Connect(function()
		if o.disabled then return end
		if Kit.clicked then Kit.clicked() end
		click()
	end)
	b:SetAttribute("Disabled", o.disabled == true)
	return b
end

function Kit.scroll(parent: any, r: Rect, canvasW: number, canvasH: number, name: string?): any
	return new("ScrollingFrame", place({
		Name = name or "Scroll", BackgroundTransparency = 1, BorderSizePixel = 0, CanvasSize = UDim2.fromOffset(if canvasW > r.w then canvasW else 0, if canvasH > r.h then canvasH else 0),
		ScrollingDirection = if canvasW > r.w and canvasH > r.h then Enum.ScrollingDirection.XY elseif canvasW > r.w then Enum.ScrollingDirection.X else Enum.ScrollingDirection.Y,
		ScrollBarThickness = 3, ScrollBarImageColor3 = Kit.white, ScrollBarImageTransparency = 0.7, ElasticBehavior = Enum.ElasticBehavior.WhenScrollable, Selectable = false, Parent = parent,
	}, r))
end

function Kit.scrim(parent: any, r: Rect, from: number, to: number, rotation: number): any
	local f = Kit.frame(parent, r, Kit.ink, 0)
	f.Name = "Scrim"
	new("UIGradient", { Rotation = rotation, Transparency = NumberSequence.new(from, to), Parent = f })
	return f
end

function Kit.bar(parent: any, r: Rect, value: number, color: Color3?): any
	local back = Kit.frame(parent, r, Kit.white, 0.86, math.ceil(r.h / 2))
	back.Name = "Bar"
	local fill = new("Frame", { Name = "Fill", BackgroundColor3 = color or Kit.ice, BorderSizePixel = 0, Size = UDim2.fromScale(math.clamp(value, 0, 1), 1), Parent = back })
	new("UICorner", { CornerRadius = UDim.new(0, math.ceil(r.h / 2)), Parent = fill })
	return fill
end

-- ---------------------------------------------------------------- drawn symbols (no image uploads needed)
local function stick(parent: any, cx: number, cy: number, w: number, h: number, rot: number, color: Color3): any
	return new("Frame", { Name = "Stroke", AnchorPoint = Vector2.new(0.5, 0.5), Position = UDim2.fromOffset(cx, cy), Size = UDim2.fromOffset(w, h), Rotation = rot, BackgroundColor3 = color, BorderSizePixel = 0, Parent = parent })
end
function Kit.icon(parent: any, kind: string, r: Rect, color: Color3): any
	local f = Kit.frame(parent, r); f.Name = "Icon_" .. kind
	local s = math.min(r.w, r.h); local cx, cy = r.w / 2, r.h / 2; local t = math.max(1.5, s * 0.09)
	if kind == "close" then
		stick(f, cx, cy, s * 0.8, t, 45, color); stick(f, cx, cy, s * 0.8, t, -45, color)
	elseif kind == "menu" then
		for i = -1, 1 do stick(f, cx, cy + i * s * 0.28, s * 0.8, t, 0, color) end
	elseif kind == "tick" then
		stick(f, cx - s * 0.2, cy + s * 0.12, s * 0.36, t, 45, color); stick(f, cx + s * 0.12, cy, s * 0.66, t, -50, color)
	elseif kind == "ring" or kind == "coin" then
		local c = new("Frame", { AnchorPoint = Vector2.new(0.5, 0.5), Position = UDim2.fromOffset(cx, cy), Size = UDim2.fromOffset(s * 0.82, s * 0.82), BackgroundColor3 = color, BackgroundTransparency = if kind == "coin" then 0.1 else 1, BorderSizePixel = 0, Parent = f })
		new("UICorner", { CornerRadius = UDim.new(0.5, 0), Parent = c }); new("UIStroke", { Color = color, Thickness = t * 0.7, Transparency = if kind == "coin" then 0 else 0.4, Parent = c })
		if kind == "coin" then new("UICorner", { CornerRadius = UDim.new(0.5, 0), Parent = new("Frame", { AnchorPoint = Vector2.new(0.5, 0.5), Position = UDim2.fromScale(0.5, 0.5), Size = UDim2.fromScale(0.5, 0.5), BackgroundColor3 = Kit.ink, BackgroundTransparency = 0.72, BorderSizePixel = 0, Parent = c }) }) end
	elseif kind == "flake" then
		for i = 0, 2 do stick(f, cx, cy, s * 0.92, t, i * 60, color) end
	elseif kind == "lock" then
		local ring = new("Frame", { AnchorPoint = Vector2.new(0.5, 0.5), Position = UDim2.fromOffset(cx, cy - s * 0.14), Size = UDim2.fromOffset(s * 0.42, s * 0.5), BackgroundTransparency = 1, Parent = f })
		new("UICorner", { CornerRadius = UDim.new(0.5, 0), Parent = ring }); new("UIStroke", { Color = color, Thickness = t, Parent = ring })
		new("UICorner", { CornerRadius = UDim.new(0, 2), Parent = stick(f, cx, cy + s * 0.2, s * 0.68, s * 0.5, 0, color) })
	elseif kind == "retry" then
		local ring = new("Frame", { AnchorPoint = Vector2.new(0.5, 0.5), Position = UDim2.fromOffset(cx, cy), Size = UDim2.fromOffset(s * 0.7, s * 0.7), BackgroundTransparency = 1, Parent = f })
		new("UICorner", { CornerRadius = UDim.new(0.5, 0), Parent = ring }); new("UIStroke", { Color = color, Thickness = t, Parent = ring })
		stick(f, cx + s * 0.42, cy - s * 0.18, s * 0.34, t, 40, color); stick(f, cx + s * 0.22, cy - s * 0.24, s * 0.34, t, -55, color)
	end
	return f
end

-- Piste signs as each region paints them.
local GREEN, BLUE, RED, BLACK, ORANGE = rgb(66, 190, 110), rgb(58, 132, 246), rgb(232, 62, 66), rgb(18, 20, 24), rgb(255, 158, 58)
local SIGN: { [string]: { [string]: { any } } } = {
	na = { novice = { "circle", GREEN }, easy = { "circle", GREEN }, intermediate = { "square", BLUE }, advanced = { "diamond", BLACK }, expert = { "double", BLACK }, freeride = { "double", BLACK }, extreme = { "double", ORANGE } },
	eu = { novice = { "circle", GREEN }, easy = { "circle", BLUE }, intermediate = { "circle", RED }, advanced = { "circle", BLACK }, expert = { "diamond", BLACK }, freeride = { "diamond", ORANGE }, extreme = { "double", ORANGE } },
	jp = { novice = { "circle", GREEN }, easy = { "circle", GREEN }, intermediate = { "square", RED }, advanced = { "diamond", BLACK }, expert = { "double", BLACK }, freeride = { "diamond", ORANGE }, extreme = { "double", ORANGE } },
}
Kit.difficultyName = { novice = "Beginner", easy = "Easy", intermediate = "Intermediate", advanced = "Advanced", expert = "Expert", freeride = "Freeride", extreme = "Extreme" } :: { [string]: string }
function Kit.trailColor(region: string, diff: string): Color3
	local s = (SIGN[region] or SIGN.eu)[diff] or SIGN.eu.intermediate
	return if s[2] == BLACK then rgb(40, 44, 52) else s[2]
end
function Kit.sign(parent: any, region: string, diff: string, r: Rect): any
	local s = (SIGN[region] or SIGN.eu)[diff] or SIGN.eu.intermediate
	local f = Kit.frame(parent, r); f.Name = "Sign_" .. diff
	local size = math.min(r.w, r.h)
	local function shape(x: number, d: number, rot: number, round: boolean)
		local o = new("Frame", { AnchorPoint = Vector2.new(0.5, 0.5), Position = UDim2.fromOffset(x, r.h / 2), Size = UDim2.fromOffset(d, d), Rotation = rot, BackgroundColor3 = s[2], BorderSizePixel = 0, Parent = f })
		if round then new("UICorner", { CornerRadius = UDim.new(0.5, 0), Parent = o }) end
		new("UIStroke", { Color = Kit.white, Transparency = if s[2] == BLACK then 0.25 else 0.7, Thickness = 1, Parent = o })
	end
	if s[1] == "circle" then shape(r.w / 2, size * 0.8, 0, true)
	elseif s[1] == "square" then shape(r.w / 2, size * 0.74, 0, false)
	elseif s[1] == "diamond" then shape(r.w / 2, size * 0.6, 45, false)
	else shape(r.w / 2 - size * 0.24, size * 0.42, 45, false); shape(r.w / 2 + size * 0.24, size * 0.42, 45, false) end
	return f
end

-- Small painted flags, so they look the same on every device.
function Kit.flag(parent: any, code: string, r: Rect): any
	local f = Kit.frame(parent, r, Kit.white, 0, 2); f.Name = "Flag_" .. code; f.ClipsDescendants = true
	local function box(x: number, y: number, w: number, h: number, c: Color3, round: boolean?, rot: number?)
		local o = new("Frame", { Position = UDim2.fromScale(x, y), Size = UDim2.fromScale(w, h), BackgroundColor3 = c, BorderSizePixel = 0, Rotation = rot or 0, Parent = f })
		if round then new("UICorner", { CornerRadius = UDim.new(0.5, 0), Parent = o }) end
	end
	local red, blue = rgb(206, 32, 46), rgb(30, 58, 138)
	if code == "FR" then box(0, 0, 0.34, 1, blue); box(0.66, 0, 0.34, 1, red)
	elseif code == "AT" then box(0, 0, 1, 0.34, red); box(0, 0.67, 1, 0.33, red)
	elseif code == "JP" then local d = 0.6; box(0.5 - d * r.h / r.w / 2, 0.2, d * r.h / r.w, d, red, true)
	elseif code == "CH" then f.BackgroundColor3 = red; local a = r.h / r.w; box(0.5 - 0.1 * a, 0.2, 0.2 * a, 0.6, Kit.white); box(0.5 - 0.3 * a, 0.4, 0.6 * a, 0.2, Kit.white)
	elseif code == "CA" then box(0, 0, 0.26, 1, red); box(0.74, 0, 0.26, 1, red); box(0.5 - 0.2 * r.h / r.w, 0.3, 0.4 * r.h / r.w, 0.4, red, false, 45)
	elseif code == "US" then for i = 0, 6 do box(0, i * 2 / 13, 1, 1 / 13, red) end; box(0, 0, 0.42, 0.54, blue) end
	return f
end

-- ---------------------------------------------------------------- text
function Kit.comma(n: number): string
	local s = tostring(math.floor(math.abs(n) + 0.5)); local out = string.reverse((string.gsub(string.reverse(s), "(%d%d%d)", "%1 ")))
	return (if n < 0 then "-" else "") .. (string.gsub(out, "^ ", ""))
end
function Kit.clock(t: number): string
	t = math.max(0, t); local m = math.floor(t / 60)
	return string.format("%d:%05.2f", m, math.floor((t - m * 60) * 100) / 100)
end
function Kit.upper(s: string): string
	-- string.upper leaves accented letters alone, so fix the ones that appear in trail names
	return (string.gsub(string.upper(s), utf8.charpattern, { ["é"] = "É", ["è"] = "È", ["ê"] = "Ê", ["ö"] = "Ö", ["ä"] = "Ä", ["ü"] = "Ü", ["à"] = "À", ["â"] = "Â", ["ç"] = "Ç", ["ô"] = "Ô", ["î"] = "Î" }))
end

function Kit.tween(o: any, time: number, goal: { [string]: any }, style: Enum.EasingStyle?): any
	local t = TweenService:Create(o, TweenInfo.new(time, style or Enum.EasingStyle.Quint, Enum.EasingDirection.Out), goal); t:Play(); return t
end

return Kit
