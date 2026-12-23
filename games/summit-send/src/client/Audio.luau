--!strict
-- Starts with the few files that ship inside the Roblox client, then swaps in real recordings from Roblox's free sound
-- library as the server finds them (Server.Sounds). Nothing has to be uploaded.
local ContentProvider = game:GetService("ContentProvider")
local SoundService = game:GetService("SoundService")
local Audio = {}

local FILES = {
	wind = { "action_falling.ogg", "action_falling.mp3" }, -- a rush of air: wind as it is, snow hiss when pitched up with the lows cut
	land = { "action_jump_land.mp3", "action_jump_land.ogg" },
	crash = { "action_jump_land.mp3", "action_jump_land.ogg" }, -- a body dropping into snow
	puff = { "action_falling.ogg", "action_falling.mp3" }, -- a short rush of thrown snow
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
local real: { [string]: boolean } = {} -- cues that play a real recording from the sound library by now
Audio.real = real
local level = 0.8
local clock = 0

local function loads(s: Sound): boolean
	local good = false
	local ok = pcall(function()
		ContentProvider:PreloadAsync({ s }, function(_, status) good = status == Enum.AssetFetchStatus.Success end)
	end)
	return ok and good
end
local function sound(name: string, files: { string }, looped: boolean): Sound
	local s = Instance.new("Sound")
	s.Name, s.Looped, s.Volume, s.SoundGroup = name, looped, 0, group
	s.Parent = SoundService
	task.spawn(function()
		for _, f in files do
			if string.find(s.SoundId, "assetid") then return end -- the real recording was faster
			s.SoundId = "rbxasset://sounds/" .. f
			if loads(s) then break end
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

-- Which sounds a library recording replaces. Names as in Shared.SoundLibrary.
local USES: { [string]: { string } } = { carve = { "carve", "skid" }, air = { "air" }, scrape = { "scrape" } }
-- The server found a recording: load it aside, then swap it in.
local function adopt(cue: string, id: any)
	if type(id) ~= "string" or real[cue] then return end
	local uses: { string }? = USES[cue]
	local try = Instance.new("Sound")
	try.SoundId = id
	try.Parent = SoundService
	local ok = loads(try)
	if ok then
		real[cue] = true
		local swap: { string } = uses or {}
		for _, name in swap do
			local s = loops[name]
			if not s then continue end
			real[name] = true
			for _, e in s:GetChildren() do
				if e:IsA("EqualizerSoundEffect") then e:Destroy() end
			end
			if name == "skid" then equalize(s, -12, 0, 4) end
			s:Stop()
			s.SoundId = try.SoundId
			s:Play()
			if name == "skid" then s.TimePosition = try.TimeLength * 0.5 end -- not in step with the carve
		end
		if not uses then
			local s = bank[cue] or sound(cue, {}, false)
			s.SoundId = try.SoundId
			bank[cue] = s
		end
	end
	try:Destroy()
end

function Audio.init()
	if group then return end
	local g = Instance.new("SoundGroup")
	g.Name, g.Volume = "Summit", level
	g.Parent = SoundService
	group = g
	-- keeps wind, snow and hits from piling up into a roar
	local press = Instance.new("CompressorSoundEffect")
	press.Threshold, press.Ratio, press.Attack, press.Release, press.GainMakeup = -16, 5, 0.01, 0.18, 0
	press.Parent = g
	loops.air = sound("Air", FILES.wind, true) -- weather
	loops.rush = sound("Rush", FILES.wind, true) -- speed
	loops.carve = sound("Carve", FILES.wind, true)
	loops.skid = sound("Skid", FILES.wind, true)
	loops.scrape = sound("Scrape", FILES.wind, true) -- ice, rock and rails
	equalize(loops.air, 3, 0, -8)
	equalize(loops.rush, 2, 0, -5)
	equalize(loops.carve, -45, -8, 8)
	equalize(loops.skid, -30, 2, 6)
	equalize(loops.scrape, -40, 3, 5)
	for name, files in FILES :: { [string]: { string } } do bank[name] = sound(name, files, false) end
	task.spawn(function()
		local picks = game:GetService("ReplicatedStorage"):WaitForChild("SoundPicks", 30)
		if not picks then return end
		picks.AttributeChanged:Connect(function(cue) adopt(cue, picks:GetAttribute(cue)) end)
		for cue, id in picks:GetAttributes() do task.spawn(adopt, cue, id) end
	end)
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

local rng = Random.new()
-- A recording plays near its own pitch, never twice exactly the same.
local function take(cue: string, volume: number, pitch: number): boolean
	if real[cue] then hit(cue, volume, pitch * rng:NextNumber(0.94, 1.06)) end
	return real[cue] == true
end

function Audio.play(name: string)
	if not group then return end
	local tune = TUNES[name]
	if name == "land" then
		if not take("land", 0.7, 0.9) then hit("land", 0.6, 0.62) end
	elseif name == "crash" then
		-- a body dropping into snow and the powder it throws up, never a bang
		if not take("crash", 0.8, 0.95) then hit("crash", 0.7, 0.42) end
		take("land", 0.5, 0.75)
		hit("puff", 0.3, 1.7)
		local s = bank.puff
		if s then task.delay(0.4, function() s:Stop() end) end
	elseif name == "click" then
		if not take("click", 0.35, 1) then hit("click", 0.3, 1) end
	elseif name == "unlock" and take("finish", 0.6, 1) then
		return
	elseif tune and not take(name, 0.45, 1) then
		for _, n in tune do task.delay(n[1], hit, "ping", n[3], n[2]) end
	end
end

-- What a rider should sound like: volume and pitch per loop. Pure, for tests.
function Audio.mix(p: any): { [string]: { number } }
	local fast = math.min(1, p.vel.Magnitude / 100)
	local ground = not p.air and not p.rail
	local bite = if ground then math.clamp(p.spray, 0, 1) * math.min(1, fast * 3) else 0
	local hard = p.surface == 3 or p.surface == 2 -- ice and rock scrape, powder whispers
	local glide = if ground then fast * (if p.surface == 0 then 0.1 else 0.18) else 0
	local slide = if ground then math.clamp(math.abs(p.slip) / 26 + p.brake * fast * 0.9, 0, 1) else 0
	return {
		rush = { 0.04 * math.min(1, fast * 8) + 0.5 * fast ^ 1.6 + (if p.air then 0.12 * fast else 0), 0.7 + 0.6 * fast },
		carve = if real.carve
			then { if hard then glide * 0.4 else glide * 1.6 + bite * 0.5, 0.86 + 0.24 * fast + 0.06 * bite }
			else { glide + bite * (if p.surface == 0 then 0.28 else 0.4), (if hard then 2.5 elseif p.surface == 0 then 1.35 else 1.8) + 0.5 * fast },
		skid = { if hard then 0 else slide * 0.42, if real.skid then 1.12 + 0.15 * fast else 2.1 },
		scrape = {
			if p.rail then 0.35 elseif hard then slide * 0.5 + bite * 0.25 else 0,
			if real.scrape then (if p.rail then 1.15 else 0.95) else 2.9,
		},
	}
end
function Audio.rider(p: any, dt: number)
	local k = 1 - math.exp(-9 * dt)
	clock += dt
	-- snow is never even: the edge bites and lets go a few times a second
	local grit = 1 + 0.35 * math.noise(clock * 6.3, 0.5) + 0.2 * math.noise(clock * 17, 7.5)
	for name, m in Audio.mix(p) do
		local s = loops[name]
		if s then
			s.Volume += (m[1] * (if name == "rush" then 1 else grit) - s.Volume) * k
			s.PlaybackSpeed += (m[2] - s.PlaybackSpeed) * k
		end
	end
end
function Audio.step(dt: number, wind: Vector3)
	local s = loops.air
	if not s then return end
	local w, k = math.min(1, wind.Magnitude / 32), 1 - math.exp(-2.5 * dt)
	s.Volume += (0.05 + 0.5 * w - s.Volume) * k
	local pitch = if real.air then 0.9 + 0.2 * w else 0.55 + 0.4 * w
	s.PlaybackSpeed += (pitch - s.PlaybackSpeed) * k
end

return Audio
