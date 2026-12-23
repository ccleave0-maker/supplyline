--!strict
-- Light and air: a low winter sun from the same direction as in the satellite photos, haze, bloom, clouds and slow mood changes.
local Sky = {}

export type Air = { snow: number, storm: number, fog: number, gust: number }
type Mood = {
	brightness: number, exposure: number, shift: Color3, outdoor: Color3,
	density: number, haze: number, glare: number, air: Color3, decay: Color3,
	tint: Color3, contrast: number, saturation: number, bloom: number, rays: number, cover: number, cloud: number, cloudColor: Color3,
}
local rgb = Color3.fromRGB
local MOODS: { [string]: Mood } = {
	golden = { brightness = 3, exposure = 0.12, shift = rgb(255, 214, 168), outdoor = rgb(158, 163, 178), density = 0.22, haze = 1.5, glare = 0.45, air = rgb(255, 219, 183), decay = rgb(112, 132, 184),
		tint = rgb(255, 246, 236), contrast = 0.14, saturation = 0.12, bloom = 0.45, rays = 0.16, cover = 0.52, cloud = 0.32, cloudColor = rgb(255, 232, 212) },
	blue = { brightness = 3.1, exposure = 0.08, shift = rgb(255, 244, 228), outdoor = rgb(162, 169, 184), density = 0.19, haze = 0.9, glare = 0.2, air = rgb(203, 220, 242), decay = rgb(92, 128, 190),
		tint = rgb(250, 252, 255), contrast = 0.12, saturation = 0.16, bloom = 0.35, rays = 0.1, cover = 0.4, cloud = 0.25, cloudColor = rgb(250, 252, 255) },
	rose = { brightness = 2.8, exposure = 0.14, shift = rgb(255, 192, 172), outdoor = rgb(158, 156, 178), density = 0.23, haze = 1.8, glare = 0.4, air = rgb(250, 200, 200), decay = rgb(108, 112, 178),
		tint = rgb(255, 242, 244), contrast = 0.13, saturation = 0.14, bloom = 0.5, rays = 0.14, cover = 0.58, cloud = 0.36, cloudColor = rgb(255, 208, 204) },
	storm = { brightness = 2, exposure = 0.2, shift = rgb(222, 229, 240), outdoor = rgb(158, 163, 174), density = 0.42, haze = 2.8, glare = 0, air = rgb(206, 214, 226), decay = rgb(140, 150, 168),
		tint = rgb(244, 248, 255), contrast = 0.06, saturation = -0.12, bloom = 0.25, rays = 0, cover = 0.92, cloud = 0.75, cloudColor = rgb(188, 196, 208) },
}
Sky.MOODS = MOODS
local FAIR = { "golden", "blue", "rose", "blue", "golden" }
local CYCLE = 260 -- seconds a mood lasts, the last quarter of it fading into the next

function Sky.hash(s: string): number
	local h = 5381
	for i = 1, #s do h = (h * 33 + string.byte(s, i)) % 2147483647 end
	return h
end
local hash = Sky.hash

-- Fair-weather mood at a server time: two mood names and how far between them. The same on every client.
function Sky.mood(id: string, serverTime: number): (string, string, number)
	local h = hash(id)
	local t = serverTime / CYCLE + h % 97
	local i = math.floor(t)
	local function pick(k: number): string return FAIR[1 + (k * 7 + h % 5 + (k // 3)) % #FAIR] end
	local f = math.clamp((t - i - 0.75) * 4, 0, 1)
	return pick(i), pick(i + 1), f * f * (3 - 2 * f)
end

-- Unit vector toward the sun. Azimuth clockwise from north (-Z), degrees.
function Sky.sunVector(azimuth: number, elevation: number): Vector3
	local a, e = math.rad(azimuth), math.rad(elevation)
	return Vector3.new(math.sin(a) * math.cos(e), math.sin(e), -math.cos(a) * math.cos(e))
end

-- Finds the ClockTime and GeographicLatitude that put the sun where we want it, and how many degrees it misses by.
-- `read` sets both and returns the engine's own sun direction, so this works whatever axial tilt the engine adds.
function Sky.solveSun(want: Vector3, read: (clock: number, latitude: number) -> Vector3): (number, number, number)
	local bestClock, best, err = 12, 0, math.huge
	local function try(clock: number, lat: number)
		if lat < -90 or lat > 90 or clock < 0 or clock >= 24 then return end
		local e = 1 - read(clock, lat):Dot(want)
		if e < err then bestClock, best, err = clock, lat, e end
	end
	for clock = 7, 17, 0.5 do
		for lat = -90, 90, 9 do try(clock, lat) end
	end
	local dc, dl = 0.25, 4.5
	while dl > 0.05 do
		local c, l = bestClock, best
		for i = -1, 1 do
			for j = -1, 1 do try(c + i * dc, l + j * dl) end
		end
		if c == bestClock and l == best then dc, dl = dc / 2, dl / 2 end
	end
	read(bestClock, best)
	return bestClock, best, math.deg(math.acos(math.clamp(1 - err, -1, 1)))
end

-- Height of the sun for a mountain: long shadows, but high enough to light the slopes, 34 to 44 degrees.
function Sky.elevation(id: string): number return 34 + hash(id) % 11 end

local function mix(a: any, b: any, t: number): any
	return if typeof(a) == "Color3" then a:Lerp(b, t) else a + (b - a) * t
end
-- Blends every value of two fair moods, then toward the storm.
function Sky.blend(id: string, serverTime: number, storm: number): Mood
	local a, b, t = Sky.mood(id, serverTime)
	local out = {} :: any
	for k, v in MOODS[a] :: any do out[k] = mix(mix(v, (MOODS[b] :: any)[k], t), (MOODS.storm :: any)[k], storm) end
	return out
end

-- ------------------------------------------------------------------ the part that touches the engine
local lit: { [string]: any } = {}
local current, quality, density, clock = "", 3, -1, 0
local air: Air = { snow = 0.2, storm = 0, fog = 0, gust = 0 }

local function make(class: string, name: string, parent: Instance): any
	local old = parent:FindFirstChild(name)
	if old then return old end
	local i = Instance.new(class :: any) :: Instance
	i.Name = name
	i.Parent = parent
	return i
end

function Sky.setQuality(level: number)
	quality = level
	if lit.dof then lit.dof.Enabled = level >= 3 end
	if lit.rays then lit.rays.Enabled = level >= 2 end
	local Lighting = game:GetService("Lighting")
	Lighting.GlobalShadows = true
	Lighting.ShadowSoftness = if level >= 3 then 0.18 else 0.05
end

-- Weather tells the sky what is in the air; Sky.step fades to it.
function Sky.setAir(a: Air) air = a end

function Sky.apply(meta: { id: string, sun: { number } })
	local Lighting = game:GetService("Lighting")
	current, density, clock = meta.id, -1, 0
	Sky.solveSun(Sky.sunVector(meta.sun[1], Sky.elevation(meta.id)), function(c, lat)
		Lighting.ClockTime = c
		Lighting.GeographicLatitude = lat
		return Lighting:GetSunDirection()
	end)
	Lighting.EnvironmentDiffuseScale = 0.45 -- the sky's own light is deep blue; at full strength it dyes every shaded slope
	Lighting.EnvironmentSpecularScale = 1
	Lighting.Ambient = rgb(74, 78, 86)
	Lighting.ColorShift_Bottom = rgb(0, 0, 0)
	local sky = make("Sky", "SummitSky", Lighting)
	sky.SunAngularSize = 13
	sky.StarCount = 0
	lit.air = make("Atmosphere", "SummitAir", Lighting)
	lit.air.Offset = 0.15
	lit.air.StartDistance = 60
	lit.bloom = make("BloomEffect", "SummitBloom", Lighting)
	lit.bloom.Size = 26
	lit.bloom.Threshold = 1.75
	lit.rays = make("SunRaysEffect", "SummitRays", Lighting)
	lit.rays.Spread = 0.75
	lit.grade = make("ColorCorrectionEffect", "SummitGrade", Lighting)
	lit.dof = make("DepthOfFieldEffect", "SummitDepth", Lighting)
	lit.dof.FocusDistance = 40
	lit.dof.InFocusRadius = 260
	lit.dof.NearIntensity = 0.12
	lit.dof.FarIntensity = 0.06
	lit.clouds = make("Clouds", "SummitClouds", (workspace :: any).Terrain)
	Sky.setQuality(quality)
end

-- Every frame. Haze follows gusts and whiteouts at once; the rest is written four times a second, enough for minute-long fades.
function Sky.step(dt: number, serverTime: number)
	if not lit.air then return end
	local m = Sky.blend(current, serverTime, air.storm)
	local d = math.min(0.72, m.density + 0.1 * air.snow + 0.3 * air.fog + 0.03 * air.gust * air.snow)
	if math.abs(density - d) > 0.002 then
		density = d
		lit.air.Density = d
	end
	clock -= dt
	if clock > 0 then return end
	clock = 0.25
	local Lighting = game:GetService("Lighting")
	Lighting.Brightness, Lighting.ExposureCompensation = m.brightness, m.exposure
	Lighting.ColorShift_Top, Lighting.OutdoorAmbient = m.shift, m.outdoor
	lit.air.Haze, lit.air.Glare = m.haze + 1.5 * air.fog, m.glare * (1 - air.fog)
	lit.air.Color, lit.air.Decay = m.air, m.decay
	lit.bloom.Intensity = m.bloom
	lit.rays.Intensity = m.rays * (1 - 0.8 * air.snow)
	lit.grade.TintColor, lit.grade.Contrast, lit.grade.Saturation = m.tint, m.contrast, m.saturation
	lit.clouds.Cover, lit.clouds.Density, lit.clouds.Color = m.cover + 0.15 * air.snow * (1 - m.cover), m.cloud, m.cloudColor
end

return Sky
