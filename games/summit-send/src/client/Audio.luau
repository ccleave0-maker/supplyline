--!strict
-- Sound from the files that ship inside the Roblox client, so nothing has to be uploaded. If a file is missing the next one in its list is tried.
local ContentProvider = game:GetService("ContentProvider")
local SoundService = game:GetService("SoundService")
local Audio = {}

local FILES = {
	wind = { "action_falling.ogg", "action_falling.mp3" }, -- a rush of air: wind as it is, snow hiss when pitched up with the lows cut
	land = { "action_jump_land.mp3", "action_jump_land.ogg" },
	crash = { "impact_explosion_03.mp3", "splat.wav", "action_jump_land.mp3" },
	ping = { "electronicpingshort.wav", "button.wav" },
	click = { "clickfast.wav", "button.wav" },
}
Audio.FILES = FILES
-- short tunes played on one ping: { delay, pitch, volume }
local TUNES: { [string]: { { number } } } = {
	coin = { { 0, 1.5, 0.35 }, { 0.07, 2, 0.3 } },
	gate = { { 0, 1.2, 0.3 } },
	finish = { { 0, 1, 0.45 }, { 0.12, 1.26, 0.45 }, { 0.24, 1.5, 0.45 }, { 0.4, 2, 0.5 } },
	unlock = { { 0, 0.75, 0.45 }, { 0.13, 1, 0.45 }, { 0.26, 1.26, 0.45 }, { 0.39, 1.5, 0.45 }, { 0.6, 2, 0.5 } },
}

local group: SoundGroup? = nil
local loops: { [string]: Sound } = {}
local bank: { [string]: Sound } = {}
local level = 0.8

local function sound(name: string, files: { string }, looped: boolean): Sound
	local s = Instance.new("Sound")
	s.Name, s.Looped, s.Volume, s.SoundGroup = name, looped, 0, group
	s.Parent = SoundService
	task.spawn(function()
		for _, f in files do
			local id, good = "rbxasset://sounds/" .. f, false
			s.SoundId = id
			local ok = pcall(function()
				ContentProvider:PreloadAsync({ s }, function(_, status) good = status == Enum.AssetFetchStatus.Success end)
			end)
			if ok and good then break end
		end
		if looped then s:Play() end
	end)
	return s
end
local function equalize(s: Sound, low: number, mid: number, high: number)
	local e = Instance.new("EqualizerSoundEffect")
	e.LowGain, e.MidGain, e.HighGain = low, mid, high
	e.Parent = s
end

function Audio.init()
	if group then return end
	local g = Instance.new("SoundGroup")
	g.Name, g.Volume = "Summit", level
	g.Parent = SoundService
	group = g
	loops.air = sound("Air", FILES.wind, true) -- weather
	loops.rush = sound("Rush", FILES.wind, true) -- speed
	loops.carve = sound("Carve", FILES.wind, true)
	loops.skid = sound("Skid", FILES.wind, true)
	equalize(loops.air, 3, 0, -8)
	equalize(loops.carve, -45, -8, 8)
	equalize(loops.skid, -30, 2, 6)
	for name, files in FILES :: { [string]: { string } } do bank[name] = sound(name, files, false) end
end

function Audio.setVolume(v: number)
	level = math.clamp(v, 0, 1)
	if group then group.Volume = level end
end

local function hit(name: string, volume: number, pitch: number)
	local s = bank[name]
	if not s then return end
	s.Volume, s.PlaybackSpeed = volume, pitch
	SoundService:PlayLocalSound(s)
end

function Audio.play(name: string)
	if not group then return end
	local tune = TUNES[name]
	if tune then
		for _, n in tune do task.delay(n[1], hit, "ping", n[3], n[2]) end
	elseif name == "land" then
		hit("land", 0.7, 0.72)
	elseif name == "crash" then
		hit("crash", 0.6, 0.8)
		hit("land", 0.8, 0.5)
	elseif name == "click" then
		hit("click", 0.4, 1)
	end
end

-- What a rider should sound like: volume and pitch per loop. Pure, for tests.
function Audio.mix(p: any): { [string]: { number } }
	local fast = math.min(1, p.vel.Magnitude / 100)
	local ground = not p.air and not p.rail
	local bite = if ground then math.clamp(p.spray, 0, 1) * math.min(1, fast * 3) else 0
	local hard = p.surface == 3 or p.surface == 2 -- ice and rock scrape, powder whispers
	local glide = if ground then fast * (if p.surface == 0 then 0.1 else 0.18) else 0
	return {
		rush = { 0.05 * math.min(1, fast * 8) + 0.6 * fast ^ 1.6 + (if p.air then 0.12 * fast else 0), 0.75 + 0.75 * fast },
		carve = { glide + bite * (if p.surface == 0 then 0.28 else 0.4), (if hard then 2.5 elseif p.surface == 0 then 1.35 else 1.8) + 0.5 * fast },
		skid = {
			if p.rail then 0.32 elseif ground then math.clamp(math.abs(p.slip) / 26 + p.brake * fast * 0.9, 0, 1) * (if hard then 0.6 else 0.38) else 0,
			if hard or p.rail then 2.9 else 2.1,
		},
	}
end
function Audio.rider(p: any, dt: number)
	local k = 1 - math.exp(-9 * dt)
	for name, m in Audio.mix(p) do
		local s = loops[name]
		if s then
			s.Volume += (m[1] - s.Volume) * k
			s.PlaybackSpeed += (m[2] - s.PlaybackSpeed) * k
		end
	end
end
function Audio.step(dt: number, wind: Vector3)
	local s = loops.air
	if not s then return end
	local w, k = math.min(1, wind.Magnitude / 32), 1 - math.exp(-2.5 * dt)
	s.Volume += (0.05 + 0.5 * w - s.Volume) * k
	s.PlaybackSpeed += (0.55 + 0.4 * w - s.PlaybackSpeed) * k
end

return Audio
