--!strict
-- Sound by name. Names without an uploaded id stay silent, so the game never depends on them.
local RS, Debris = game:GetService("ReplicatedStorage"), game:GetService("Debris")
local Sounds = require(RS:WaitForChild("Shared").Sounds)
local Audio = {}
local group = Instance.new("SoundGroup")
group.Name, group.Volume = "Game", 1
group.Parent = game:GetService("SoundService")

local function new(name: string): Sound?
	local d = Sounds[name]
	if not d or d.id == 0 then return nil end
	local s = Instance.new("Sound")
	s.Name, s.SoundId, s.Volume, s.Looped, s.SoundGroup = name, "rbxassetid://" .. d.id, d.vol, d.loop == true, group
	s.RollOffMode, s.RollOffMinDistance, s.RollOffMaxDistance = Enum.RollOffMode.InverseTapered, d.min or 14, (d.min or 14) * 16
	return s
end

-- 2D, or attached to a part / a point in space
function Audio.play(name: string, at: any, pitch: number?, vol: number?)
	local s = new(name)
	if not s then return end
	s.PlaybackSpeed = (pitch or 1) * (0.96 + math.random() * 0.08)
	if vol then s.Volume *= vol end
	if typeof(at) == "Vector3" then
		local a = Instance.new("Attachment")
		a.WorldPosition = at
		a.Parent = workspace.Terrain
		s.Parent = a
		Debris:AddItem(a, 14)
	else
		s.Parent = at or group
		Debris:AddItem(s, 14)
	end
	s:Play()
end

type Loop = { s: Sound?, want: number, base: number, rate: number }
local loops: { [string]: Loop } = {}
-- set a loop's level every frame; it fades there by itself
function Audio.loop(name: string, level: number, pitch: number?, at: Instance?, rate: number?)
	local l = loops[name]
	if not l then
		local s = new(name)
		l = { s = s, want = 0, base = if s then s.Volume else 0, rate = rate or 2.5 }
		loops[name] = l
		if s then s.Volume = 0; s.Parent = at or group end
	end
	l.want = level
	if l.s then
		if pitch then l.s.PlaybackSpeed = pitch end
		if at and l.s.Parent ~= at then l.s.Parent = at end
	end
end
function Audio.step(dt: number)
	for _, l in loops do
		local s = l.s
		if s then
			s.Volume += (l.want * l.base - s.Volume) * math.min(1, dt * l.rate)
			if s.Volume > 0.004 and not s.IsPlaying then s:Play() elseif s.Volume <= 0.004 and s.IsPlaying and l.want == 0 then s:Stop() end
		end
	end
end
function Audio.silence() for _, l in loops do l.want = 0 end end
return Audio
