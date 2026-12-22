--!strict
-- Snowfall. It never stops completely: light flakes on a fair day, up to gusts, blizzards and short whiteouts.
-- The state depends only on the mountain and the server clock, so everybody on a mountain rides in the same weather.
local Sky = require(script.Parent.Sky)
local Weather = {}

export type State = { snow: number, wind: Vector3, fog: number, storm: number, gust: number, name: string }

-- share of stormy weather, snowfall on fair days, how windy
local CLIMATE: { [string]: { number } } = {
	deervalley = { 0.12, 0.3, 0.6 }, niseko = { 0.42, 0.62, 0.7 }, courchevel = { 0.16, 0.3, 0.7 }, valthorens = { 0.26, 0.32, 1.1 }, kitzbuehel = { 0.18, 0.36, 0.6 },
	whistler = { 0.36, 0.45, 0.9 }, zermatt = { 0.16, 0.26, 1.1 }, verbier = { 0.24, 0.3, 1.1 }, jackson = { 0.32, 0.38, 1.1 }, chamonix = { 0.36, 0.34, 1.35 },
}

local function cell(i: number, seed: number): number
	local h = ((i % 1048573) * 48271 + seed * 7919 + 12345) % 2147483647
	return (h * 48271) % 2147483647 / 2147483647
end
local function noise(t: number, seed: number): number
	local i = math.floor(t)
	local f = t - i
	f = f * f * (3 - 2 * f)
	return cell(i, seed) * (1 - f) + cell(i + 1, seed) * f
end
local function rise(a: number, b: number, x: number): number
	local t = math.clamp((x - a) / (b - a), 0, 1)
	return t * t * (3 - 2 * t)
end

function Weather.state(id: string, serverTime: number): State
	local c, h, t = CLIMATE[id] or { 0.25, 0.35, 0.9 }, Sky.hash(id) % 10007, serverTime
	local front = 0.72 * noise(t / 210, h) + 0.28 * noise(t / 61, h + 1)
	local storm = rise(0.82 - 0.62 * c[1], 0.98 - 0.62 * c[1], front)
	local gust = rise(0.35, 0.95, noise(t / 7.5, h + 2)) * (0.35 + 0.65 * noise(t / 1.9, h + 3))
	local snow = math.clamp(0.16 + 0.55 * c[2] * noise(t / 95, h + 4) + 0.75 * storm + 0.08 * gust, 0.16, 1)
	local white = storm * rise(0.7, 0.9, noise(t / 26, h + 5))
	local a = math.rad(h % 360) + 1.4 * (noise(t / 160, h + 6) - 0.5)
	local power = c[3] * (2.5 + 9 * storm + (5 + 17 * storm) * gust)
	local name = if white > 0.45 then "Whiteout"
		elseif storm > 0.65 then "Blizzard"
		elseif storm > 0.25 then "Heavy snow"
		elseif gust > 0.55 and c[3] > 0.8 then "Blowing snow"
		elseif snow > 0.36 then "Snow showers"
		else "Light snow"
	return { snow = snow, wind = Vector3.new(math.cos(a) * power, 0, math.sin(a) * power), fog = math.clamp(0.25 * storm + 0.75 * white, 0, 1), storm = storm, gust = gust, name = name }
end

-- ------------------------------------------------------------------ snowfall around the camera
local SMOKE = "rbxasset://textures/particles/smoke_main.dds" -- soft round blob: a flake when small, blowing snow when large
local seq, key = NumberSequence.new, NumberSequenceKeypoint.new
type Layer = { part: Part, emitters: { ParticleEmitter }, rate: number, lead: number, drift: boolean }
local layers: { Layer } = {}
local folder: Folder? = nil
local mountain, ground, quality = "", nil :: any, 3
local last: Vector3?, camVel, slow = nil, Vector3.zero, 0
local now: State? = nil

-- box size, emitters, flake size, fall speed, life, opacity, seconds the box runs ahead of the camera, lowest quality level
local LAYERS = {
	{ size = Vector3.new(46, 30, 46), n = 2, flake = 0.11, spread = 0.07, fall = 7, life = 2.2, alpha = 0.92, lead = 0.55, tier = 1 },
	{ size = Vector3.new(130, 60, 130), n = 2, flake = 0.24, spread = 0.12, fall = 9, life = 4.5, alpha = 0.85, lead = 1.1, tier = 1 },
	{ size = Vector3.new(330, 110, 330), n = 1, flake = 0.62, spread = 0.3, fall = 11, life = 8, alpha = 0.6, lead = 1.8, tier = 2 },
}

local function emitter(part: Part): ParticleEmitter
	local e = Instance.new("ParticleEmitter")
	e.Texture = SMOKE
	e.Shape = Enum.ParticleEmitterShape.Box
	e.ShapeStyle = Enum.ParticleEmitterShapeStyle.Volume
	e.ShapeInOut = Enum.ParticleEmitterShapeInOut.Outward
	e.EmissionDirection = Enum.NormalId.Bottom
	e.LightInfluence = 0.75
	e.LightEmission = 0.15
	e.Rotation = NumberRange.new(0, 360)
	e.Parent = part
	return e
end
local function box(name: string, size: Vector3, parent: Instance): Part
	local p = Instance.new("Part")
	p.Name, p.Size, p.Transparency = name, size, 1
	p.Anchored, p.CanCollide, p.CanQuery, p.CanTouch, p.CastShadow = true, false, false, false, false
	p.Parent = parent
	return p
end

-- Wind of the last step, for everything else that drifts.
function Weather.wind(): Vector3 return if now then now.wind else Vector3.zero end

function Weather.stop()
	if folder then folder:Destroy() end
	folder, layers, last, camVel, slow = nil, {}, nil, Vector3.zero, 0
end

function Weather.start(id: string, field: any)
	Weather.stop()
	mountain, ground = id, field
	local f = Instance.new("Folder")
	f.Name = "Weather"
	f.Parent = workspace
	folder = f
	for i, l in LAYERS do
		if l.tier > quality then continue end
		local part, list = box("Snow" .. i, l.size, f), {}
		for k = 1, if quality == 1 then 1 else l.n do
			local e = emitter(part)
			e.Size = seq({ key(0, l.flake, l.spread), key(1, l.flake, l.spread) })
			e.Transparency = seq({ key(0, 1), key(0.12, 1 - l.alpha), key(0.8, 1 - l.alpha), key(1, 1) })
			e.Speed = NumberRange.new(l.fall * 0.7, l.fall * 1.3)
			e.Lifetime = NumberRange.new(l.life * 0.7, l.life)
			e.SpreadAngle = Vector2.new(16 + 6 * k, 16 + 6 * k)
			e.RotSpeed = NumberRange.new(-90, 90)
			table.insert(list, e)
		end
		table.insert(layers, { part = part, emitters = list, rate = if quality == 1 then 100 else 400, lead = l.lead, drift = false })
	end
	-- snow smoking along the ground in the wind
	local part = box("Drift", Vector3.new(120, 2, 120), f)
	local e = emitter(part)
	e.Size = seq({ key(0, 5, 2), key(1, 13, 4) })
	e.Transparency = seq({ key(0, 1), key(0.25, 0.86), key(0.7, 0.9), key(1, 1) })
	e.Speed, e.Lifetime, e.EmissionDirection = NumberRange.new(0.5, 2), NumberRange.new(1.6, 3), Enum.NormalId.Top
	table.insert(layers, { part = part, emitters = { e }, rate = if quality == 1 then 14 else 44, lead = 0.7, drift = true })
end

function Weather.setQuality(level: number)
	if level == quality then return end
	quality = level
	if folder then Weather.start(mountain, ground) end
end

function Weather.step(dt: number, camCF: CFrame, serverTime: number): State
	local s = Weather.state(mountain, serverTime)
	Sky.setAir(s)
	now = s
	if not folder then return s end
	local p = camCF.Position
	if last and dt > 0 then
		local v = (p - last) / dt
		camVel = if v.Magnitude > 400 then Vector3.zero else camVel:Lerp(v, 1 - math.exp(-6 * dt)) -- a cut, not a move
	end
	last = p
	slow -= dt
	local write = slow <= 0
	if write then slow = 0.12 end
	for _, l in layers do
		if l.drift then
			local at = p + camCF.LookVector * 34 + camVel * l.lead
			local y = if ground then ground:height(math.clamp(at.X, -2500, 2500), math.clamp(at.Z, -2500, 2500)) else at.Y - 6
			l.part.CFrame = CFrame.new(at.X, y + 1.2, at.Z)
		else
			-- start flakes ahead and upwind, so they drift through the view instead of past it
			l.part.CFrame = CFrame.new(p + camVel * l.lead - s.wind * (l.lead * 0.5) + Vector3.new(0, l.part.Size.Y * 0.22, 0))
		end
		if write then
			for _, e in l.emitters do
				e.Rate = l.rate * (if l.drift then math.clamp(s.wind.Magnitude / 20 - 0.12, 0, 1) else 0.25 + 0.75 * s.snow)
				e.Acceleration = if l.drift then s.wind * 1.1 else s.wind * 0.75 - Vector3.new(0, 1.5 * s.storm, 0)
			end
		end
	end
	return s
end

return Weather
