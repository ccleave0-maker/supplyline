--!strict
-- Light and colour. A pale winter sun by day; true black at night and in the cave, except for what a lamp touches.
local Lighting, RS = game:GetService("Lighting"), game:GetService("ReplicatedStorage")
local Shared = RS:WaitForChild("Shared")
local Config, Day, State = require(Shared.Config), require(Shared.Day), require(Shared.State)
local View = require(script.Parent.View)
local Mood = { danger = 0, hurt = 0, flash = 0, light = 0, cave = 0, fight = 0 }

local function fx(class: string, props: { [string]: any }): any
	local i = Instance.new(class)
	for k, v in props do (i :: any)[k] = v end
	i.Parent = Lighting
	return i
end
local cc, bloom, blur
-- a shell far outside the fog. Fog paints it, so at night the sky is exactly as black as the distance.
-- by day its top opens to the real sky, and its walls thin out upwards: a bank of haze on the horizon
type Panel = { p: BasePart, at: CFrame, haze: number }
local shell: { Panel } = {}
local BANDS = 9
local function panel(at: CFrame, size: Vector3, haze: number)
	local p = Instance.new("Part")
	p.Name, p.Anchored, p.CanCollide, p.CanQuery, p.CanTouch, p.CastShadow = "Night", true, false, false, false, false
	p.Color, p.Material, p.Size = Color3.new(0, 0, 0), Enum.Material.SmoothPlastic, size
	p.Parent = workspace
	table.insert(shell, { p = p, at = at, haze = haze })
end
local function buildShell()
	panel(CFrame.new(0, 900, 0), Vector3.new(2000, 4, 2000), 1)
	for side = 0, 3 do
		local turn = CFrame.Angles(0, side * math.pi / 2, 0)
		panel(turn * CFrame.new(0, -420, 900), Vector3.new(2000, 960, 4), 0) -- up to 60 above the eye
		for k = 1, BANDS do
			local y0, y1 = 60 + (k - 1) * 34, if k == BANDS then 900 else 60 + k * 34
			panel(turn * CFrame.new(0, (y0 + y1) / 2, 900), Vector3.new(2000, y1 - y0, 4), k / BANDS)
		end
	end
end
local NIGHT, DUSK, DAY = Color3.new(0, 0, 0), Color3.fromRGB(150, 96, 78), Color3.fromRGB(190, 203, 218)

-- everything that follows the sun. k: 0 night .. 1 day
local shown, hour = -1, -1
local function paint(k: number, clock: number)
	if math.abs(k - shown) < 0.004 and math.abs(clock - hour) < 0.01 then return end
	shown, hour = k, clock
	local fog = if k < 0.5 then NIGHT:Lerp(DUSK, k * 2) else DUSK:Lerp(DAY, k * 2 - 1)
	Lighting.ClockTime = clock
	Lighting.Brightness = 2.1 * k
	Lighting.Ambient = Color3.fromRGB(2, 2, 3):Lerp(Color3.fromRGB(74, 80, 92), k)
	Lighting.OutdoorAmbient = Color3.fromRGB(3, 3, 4):Lerp(Color3.fromRGB(122, 132, 150), k)
	Lighting.EnvironmentDiffuseScale, Lighting.EnvironmentSpecularScale = 0.5 * k, 0.02 + 0.3 * k
	Lighting.FogColor, Lighting.FogStart, Lighting.FogEnd = fog, 60 + 40 * k, 430 - 20 * k
	for _, q in shell do q.p.Transparency = math.clamp(q.haze * k * 1.15, 0, 1) end
	bloom.Threshold = 1.15 + 0.9 * k -- snow in the sun must not glow like a lamp
end

function Mood.start()
	for _, c in Lighting:GetChildren() do c:Destroy() end
	Lighting.GeographicLatitude = 24
	Lighting.GlobalShadows = true
	pcall(function() Lighting.LightingStyle, Lighting.PrioritizeLightingQuality = Enum.LightingStyle.Realistic, true end)
	if #shell == 0 then buildShell() end
	fx("Sky", { CelestialBodiesShown = true, SunAngularSize = 15, MoonAngularSize = 0, StarCount = 0 })
	fx("SunRaysEffect", { Intensity = 0.06, Spread = 0.7 })
	cc = fx("ColorCorrectionEffect", { Contrast = 0.12, Saturation = -0.18, TintColor = Color3.fromRGB(235, 240, 255) })
	bloom = fx("BloomEffect", { Intensity = 0.55, Size = 26, Threshold = 1.15 })
	blur = fx("BlurEffect", { Size = 0 })
	shown = -1
	paint(0, 0)
end

function Mood.step(dt: number)
	if not cc then return end
	Mood.hurt = math.max(0, Mood.hurt - dt * 0.7)
	Mood.flash = math.max(0, Mood.flash - dt * 6)
	local eye = workspace.CurrentCamera.CFrame.Position
	for _, q in shell do q.p.CFrame = CFrame.new(eye) * q.at end
	-- the mountain keeps the sun out
	local past = View.pose.s - eye.Z - Config.ROUTE
	Mood.cave = math.clamp((past + 40) / 80, 0, 1) * math.clamp((Config.Cave.exit + 40 - past) / 80, 0, 1) -- exactly half at both mouths
	local now = Day.now()
	Mood.light = now.light * (1 - Mood.cave)
	paint(Mood.light, now.clock)
	-- old work lamps come on when it wakes up: enough stray light in the hall to see what you shoot at
	local want = if Mood.cave > 0.5 and State.get("Sealed") then 1 else 0
	Mood.fight += (want - Mood.fight) * math.min(1, dt * 1.5)
	if Mood.fight > 0.01 then
		Lighting.Ambient = Color3.fromRGB(2, 2, 3):Lerp(Color3.fromRGB(96, 84, 74), Mood.fight)
		shown = -1
	end
	local tint = Color3.fromRGB(235, 240, 255):Lerp(Color3.fromRGB(255, 120, 110), math.clamp(Mood.danger * 0.28 + Mood.hurt, 0, 0.85))
	cc.TintColor = tint
	cc.Saturation = -0.18 + Mood.light * 0.14 - Mood.danger * 0.25
	cc.Contrast = 0.12 + Mood.danger * 0.12
	blur.Size = Mood.hurt * 14
	Lighting.ExposureCompensation = 0.35 - 0.35 * Mood.light + Mood.flash * 0.15
end
return Mood
