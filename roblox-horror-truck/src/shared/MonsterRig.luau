--!strict
-- Procedural rigs for the eyeball horrors and the small crawlers. Pure math, no engine calls.
local MonsterRig = {}
local V, CF, A = Vector3.new, CFrame.new, CFrame.Angles

local function along(at: Vector3, dir: Vector3): CFrame -- +Y of the result follows dir
	local up = dir.Unit
	local back = V(0, 0, 1) - up * up.Z
	if back.Magnitude < 0.05 then back = V(1, 0, 0) - up * up.X end
	back = back.Unit
	return CFrame.fromMatrix(at, up:Cross(back), up, back)
end

export type Placed = { { mesh: string, cf: CFrame } }

-- list of meshes for one eyeball; order is stable so parts can be pooled by index
function MonsterRig.eyeballParts(kind: string, stalks: { { number } }): { string }
	local l = { "eye_body_" .. kind, "eye_teeth_" .. kind, "eye_big_" .. kind }
	for _ in stalks do
		for _ = 1, 4 do table.insert(l, "eye_stalk_" .. kind) end
		table.insert(l, "eye_tip_" .. kind)
	end
	return l
end

-- look: direction to the prey in body space. bite 0..1 lunges and shudders
function MonsterRig.eyeball(root: CFrame, stalks: { { number } }, t: number, look: Vector3, bite: number): { CFrame }
	local pulse = math.sin(t * 2.2) * 0.12
	local body = root * CF(0, pulse, 0) * A(0.05 * math.sin(t * 1.3) + bite * 0.5, 0, 0.07 * math.sin(t * 0.9) + bite * math.sin(t * 40) * 0.08)
	local out = { body, body }
	local d = if look.Magnitude > 0.01 then look.Unit else V(0, 0, -1)
	local yaw = math.clamp(math.atan2(-d.X, -d.Z), -0.55, 0.55)
	local pit = math.clamp(math.asin(math.clamp(d.Y, -1, 1)), -0.45, 0.45)
	-- darting pupil: small fast saccades on top of the tracking
	local sx = math.noise(math.floor(t * 3) * 7.13, 1.7) * 0.25
	local sy = math.noise(math.floor(t * 3) * 3.31, 9.2) * 0.2
	out[3] = body * CF(0, 0.42, -0.52) * A(0, yaw + sx, 0) * A(pit + sy, 0, 0)
	for i, s in stalks do
		local at = V(s[1], s[3], -s[2]) -- exported in Blender axes
		local dir = V(s[4], s[6], -s[5])
		local cf = body * along(at, dir)
		for k = 1, 4 do
			local a = math.sin(t * 1.6 + i * 1.9 - k * 0.7) * 0.3
			local b = math.cos(t * 1.25 + i * 2.7 - k * 0.6) * 0.3
			cf = cf * A(a - 0.1, 0, b)
			table.insert(out, cf)
			cf = cf * CF(0, 0.68, 0)
		end
		local eye = cf.Position + cf.UpVector * 0.12
		local face = (body:VectorToWorldSpace(d) + cf.UpVector * 0.35).Unit
		local back = -face
		local right = V(0, 1, 0):Cross(back)
		right = if right.Magnitude > 0.05 then right.Unit else V(1, 0, 0)
		table.insert(out, CFrame.fromMatrix(eye, right, back:Cross(right), back))
	end
	return out
end

local LEGS = { -- x side, z along the body, reach
	{ -1, -0.65, -0.55 }, { 1, -0.65, -0.55 }, { -1, 0.1, 0.05 }, { 1, 0.1, 0.05 }, { -1, 0.95, 0.6 }, { 1, 0.95, 0.6 },
}
MonsterRig.CRAWLER = { "cr_body", "cr_head", "cr_teeth", "cr_eyes" }
for _ = 1, 6 do table.insert(MonsterRig.CRAWLER, "cr_legup"); table.insert(MonsterRig.CRAWLER, "cr_leglo") end

-- root sits on the ground. phase grows with distance; bite 0..1
function MonsterRig.crawler(root: CFrame, phase: number, t: number, bite: number): { CFrame }
	local w = phase * math.pi * 2
	local body = root * CF(0, 1.05 + math.sin(w * 2) * 0.07 + bite * 0.35, 0) * A(bite * 0.45, math.sin(w) * 0.09, math.sin(w) * 0.06)
	local head = body * CF(0, 0.12, -1.05) * A(bite * 0.3 - 0.05 + math.sin(t * 3.1) * 0.06, math.sin(t * 2.3) * 0.2 * (1 - bite), math.sin(t * 7) * 0.12)
	local out = { body, head, head, head }
	for i, L in LEGS do
		local p = (phase + (if i % 4 < 2 then 0 else 0.5)) % 1
		local swing = if p < 0.5 then 0.5 - p * 2 else (p - 0.5) * 2 - 0.5
		local lift = if p < 0.5 then 0 else math.sin((p - 0.5) * 2 * math.pi) * 0.45
		local hip = body * V(L[1] * 0.42, 0.22, L[2])
		local foot = root * V(L[1] * 1.5, 1.05 * 0 + lift + 0.02, L[2] + L[3] - swing * 0.9)
		local d = foot - hip
		local l1, l2 = 0.85, 1.15
		local len = math.clamp(d.Magnitude, 0.4, l1 + l2 - 0.02)
		local dir = d.Unit
		local a = (l1 * l1 - l2 * l2 + len * len) / (2 * len)
		local h = math.sqrt(math.max(0, l1 * l1 - a * a))
		local pole = root.UpVector * 1.6 + root.RightVector * L[1] * 0.4
		pole = (pole - dir * pole:Dot(dir)).Unit
		local knee = hip + dir * a + pole * h
		local outward = root.RightVector * L[1]
		local function bone(at: Vector3, v: Vector3): CFrame
			local up = -v.Unit
			local back = -outward + up * outward:Dot(up)
			back = if back.Magnitude > 0.02 then back.Unit else root.LookVector
			return CFrame.fromMatrix(at, up:Cross(back), up, back)
		end
		table.insert(out, bone(hip, knee - hip))
		table.insert(out, bone(knee, hip + dir * len - knee))
	end
	return out
end

return MonsterRig
