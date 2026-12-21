--!strict
-- Light and colour of the night. True black, except for what a lamp touches.
local Lighting, RS = game:GetService("Lighting"), game:GetService("ReplicatedStorage")
local Mood = { danger = 0, hurt = 0, dawn = 0, flash = 0 }

local function fx(class: string, props: { [string]: any }): any
	local i = Instance.new(class)
	for k, v in props do (i :: any)[k] = v end
	i.Parent = Lighting
	return i
end
local cc, bloom, blur
-- a shell far outside the fog. Fog paints it, so the sky is exactly as black as the distance
local shell: { BasePart } = {}
local SIDES = { CFrame.new(0, 900, 0), CFrame.new(0, 0, 900) * CFrame.Angles(math.pi / 2, 0, 0), CFrame.new(0, 0, -900) * CFrame.Angles(math.pi / 2, 0, 0), CFrame.new(900, 0, 0) * CFrame.Angles(0, 0, math.pi / 2), CFrame.new(-900, 0, 0) * CFrame.Angles(0, 0, math.pi / 2) }

function Mood.start()
	for _, c in Lighting:GetChildren() do c:Destroy() end
	Lighting.ClockTime, Lighting.GeographicLatitude = 0, 0
	Lighting.Brightness = 0
	Lighting.Ambient, Lighting.OutdoorAmbient = Color3.fromRGB(2, 2, 3), Color3.fromRGB(3, 3, 4)
	Lighting.EnvironmentDiffuseScale, Lighting.EnvironmentSpecularScale = 0, 0.02
	Lighting.GlobalShadows = true
	Lighting.FogColor, Lighting.FogStart, Lighting.FogEnd = Color3.new(0, 0, 0), 60, 430
	Lighting.ExposureCompensation = 0.35
	pcall(function() Lighting.LightingStyle, Lighting.PrioritizeLightingQuality = Enum.LightingStyle.Realistic, true end)
	if #shell == 0 then
		for i = 1, #SIDES do
			local p = Instance.new("Part")
			p.Name, p.Anchored, p.CanCollide, p.CanQuery, p.CanTouch, p.CastShadow = "Night", true, false, false, false, false
			p.Color, p.Material, p.Size = Color3.new(0, 0, 0), Enum.Material.SmoothPlastic, Vector3.new(2000, 4, 2000)
			p.Parent = workspace
			shell[i] = p
		end
	end
	fx("Sky", { CelestialBodiesShown = false, StarCount = 0, SkyboxBk = "", SkyboxDn = "", SkyboxFt = "", SkyboxLf = "", SkyboxRt = "", SkyboxUp = "" })
	cc = fx("ColorCorrectionEffect", { Contrast = 0.12, Saturation = -0.18, TintColor = Color3.fromRGB(235, 240, 255) })
	bloom = fx("BloomEffect", { Intensity = 0.55, Size = 26, Threshold = 1.15 })
	blur = fx("BlurEffect", { Size = 0 })
end

function Mood.step(dt: number)
	if not cc then return end
	Mood.hurt = math.max(0, Mood.hurt - dt * 0.7)
	Mood.flash = math.max(0, Mood.flash - dt * 6)
	local d = Mood.dawn
	local eye = workspace.CurrentCamera.CFrame.Position
	for i, p in shell do
		p.CFrame = CFrame.new(eye) * SIDES[i]
		p.Transparency = math.clamp(d * 1.6 - 0.6, 0, 1)
	end
	local tint = Color3.fromRGB(235, 240, 255):Lerp(Color3.fromRGB(255, 214, 184), d):Lerp(Color3.fromRGB(255, 120, 110), math.clamp(Mood.danger * 0.28 + Mood.hurt, 0, 0.85))
	cc.TintColor = tint
	cc.Saturation = -0.18 - Mood.danger * 0.25 + d * 0.25
	cc.Contrast = 0.12 + Mood.danger * 0.12
	blur.Size = Mood.hurt * 14
	Lighting.ExposureCompensation = 0.35 + d * 0.3 + Mood.flash * 0.15
	if d > 0 then
		Lighting.ClockTime = 5.6 + d * 0.75
		Lighting.Brightness = d * 1.9
		Lighting.Ambient = Color3.fromRGB(2, 2, 3):Lerp(Color3.fromRGB(96, 74, 72), d)
		Lighting.OutdoorAmbient = Color3.fromRGB(3, 3, 4):Lerp(Color3.fromRGB(138, 104, 96), d)
		Lighting.FogColor = Color3.new(0, 0, 0):Lerp(Color3.fromRGB(214, 142, 104), d)
		Lighting.EnvironmentDiffuseScale = d * 0.6
	end
end
return Mood
