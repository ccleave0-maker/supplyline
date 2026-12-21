--!strict
-- Skinwalker skeleton. Pure math: turns a pose description into one CFrame per mesh.
-- Creature space: origin on the ground under the hips, -Z forward, +Y up, "L" is -X.
local SkinRig = {}

export type Pose = {
	hipY: number, hipZ: number, hipPitch: number, hipRoll: number, hipYaw: number,
	chestPitch: number, chestYaw: number, chestRoll: number,
	neckPitch: number, neckYaw: number, headPitch: number, headYaw: number, headRoll: number,
	jaw: number, hair: number,
	handL: Vector3, handR: Vector3, footL: Vector3, footR: Vector3, -- wrist / hock targets
	handPitchL: number, handPitchR: number, handRollL: number, handRollR: number, footPitchL: number, footPitchR: number,
	gripL: boolean, gripR: boolean,
}

local V, CF, A = Vector3.new, CFrame.new, CFrame.Angles
local UPPER, LOWER, THIGH, SHIN = 5.2, 5.4, 5.8, 4.4
local WAIST = V(0, 2.3, -1.5)
local SHOULDER_L, SHOULDER_R = V(-1.75, 0.75, -3.3), V(1.75, 0.75, -3.3)
local NECK, SKULL, JAW = V(0, 0.7, -4.2), V(0, -0.6, -2.3), V(0, -0.1, -0.45)
local HIP_L, HIP_R = V(-1.0, 0.1, 0), V(1.0, 0.1, 0)
SkinRig.HOCK_HEIGHT = 4.1
SkinRig.HAND_LENGTH = 4.2

SkinRig.PARTS = {
	"sw_pelvis", "sw_cloth", "sw_chest", "sw_neck", "sw_skull", "sw_teeth", "sw_eyes", "sw_hair", "sw_jaw", "sw_teeth2",
	"sw_armup_L", "sw_armup_R", "sw_armlo_L", "sw_armlo_R", "sw_hand_L", "sw_hand_R", "sw_grip_L", "sw_grip_R",
	"sw_thigh_L", "sw_thigh_R", "sw_shin_L", "sw_shin_R", "sw_foot_L", "sw_foot_R",
}

-- a segment hangs along -Y from its joint; `front` is roughly where its -Z side should face
local function bone(at: Vector3, dir: Vector3, front: Vector3): CFrame
	local up = -dir.Unit
	local back = -front
	back = back - up * back:Dot(up)
	if back.Magnitude < 1e-3 then back = up:Cross(V(1, 0, 0)) end
	back = back.Unit
	return CFrame.fromMatrix(at, up:Cross(back), up, back)
end

-- returns the middle joint and the (reachable) end
local function ik(root: Vector3, target: Vector3, l1: number, l2: number, pole: Vector3): (Vector3, Vector3)
	local d = target - root
	local len = math.clamp(d.Magnitude, math.abs(l1 - l2) + 0.05, l1 + l2 - 0.02)
	local dir = if d.Magnitude > 1e-3 then d.Unit else V(0, -1, 0)
	local a = (l1 * l1 - l2 * l2 + len * len) / (2 * len)
	local h = math.sqrt(math.max(0, l1 * l1 - a * a))
	local side = pole - dir * pole:Dot(dir)
	side = if side.Magnitude > 1e-3 then side.Unit else V(1, 0, 0)
	return root + dir * a + side * h, root + dir * len
end

function SkinRig.default(): Pose
	return {
		hipY = 11.6, hipZ = 0.8, hipPitch = 0, hipRoll = 0, hipYaw = 0,
		chestPitch = 0, chestYaw = 0, chestRoll = 0,
		neckPitch = -0.1, neckYaw = 0, headPitch = -0.25, headYaw = 0, headRoll = 0,
		jaw = 0.12, hair = 0,
		handL = V(-2.3, 4.2, -5.2), handR = V(2.3, 4.2, -5.2),
		footL = V(-1.5, 4.1, 3.2), footR = V(1.5, 4.1, -0.6),
		handPitchL = 0.1, handPitchR = 0.1, handRollL = 0, handRollR = 0, footPitchL = 0, footPitchR = 0,
		gripL = false, gripR = false,
	}
end

-- pose -> creature-space CFrames; multiply by the creature's root CFrame to place it
function SkinRig.solve(p: Pose): { [string]: CFrame }
	local o: { [string]: CFrame } = {}
	local pelvis = CF(0, p.hipY, p.hipZ) * A(0, p.hipYaw, 0) * A(p.hipPitch, 0, p.hipRoll)
	local chest = pelvis * CF(WAIST) * A(0, p.chestYaw, 0) * A(p.chestPitch, 0, p.chestRoll)
	local neck = chest * CF(NECK) * A(0, p.neckYaw, 0) * A(p.neckPitch, 0, 0)
	local skull = neck * CF(SKULL) * A(0, p.headYaw, 0) * A(p.headPitch, 0, p.headRoll)
	local jaw = skull * CF(JAW) * A(-p.jaw, 0, 0)
	o.sw_pelvis = pelvis
	o.sw_cloth = pelvis
	o.sw_chest = chest
	o.sw_neck = neck
	o.sw_skull, o.sw_teeth, o.sw_eyes = skull, skull, skull
	o.sw_jaw, o.sw_teeth2 = jaw, jaw
	-- hair pivots on the skull but keeps hanging: undo part of the head pitch
	o.sw_hair = skull * A(p.hair, 0, 0)

	for _, s in { "L", "R" } do
		local left = s == "L"
		local sx = if left then -1 else 1
		local shoulder = chest * (if left then SHOULDER_L else SHOULDER_R)
		local wrist = if left then p.handL else p.handR
		local elbow, w = ik(shoulder, wrist, UPPER, LOWER, V(sx * 0.55, 0.1, 1))
		o["sw_armup_" .. s] = bone(shoulder, elbow - shoulder, V(0, 0, -1))
		o["sw_armlo_" .. s] = bone(elbow, w - elbow, V(0, 0, -1))
		local hand = CF(w) * A(if left then p.handPitchL else p.handPitchR, 0, sx * 0.08) * A(0, if left then p.handRollL else p.handRollR, 0)
		local grip = if left then p.gripL else p.gripR
		o[(if grip then "sw_grip_" else "sw_hand_") .. s] = hand
		local hip = pelvis * (if left then HIP_L else HIP_R)
		local knee, h = ik(hip, if left then p.footL else p.footR, THIGH, SHIN, V(sx * 0.18, 0.15, -1))
		o["sw_thigh_" .. s] = bone(hip, knee - hip, V(0, 0, -1))
		o["sw_shin_" .. s] = bone(knee, h - knee, V(0, 0.3, -1))
		o["sw_foot_" .. s] = CF(h) * A(if left then p.footPitchL else p.footPitchR, 0, 0)
	end
	return o
end

-- one limb's place in the gait. returns forward offset, lift, pitch
local function step(phase: number, stride: number, lift: number, duty: number): (number, number, number)
	local t = phase % 1
	if t < duty then
		local k = t / duty
		return stride * (0.5 - k), 0, 0
	end
	local k = (t - duty) / (1 - duty)
	local e = k * k * (3 - 2 * k)
	return stride * (e - 0.5), math.sin(k * math.pi) * lift, math.sin(k * math.pi) * 0.9
end

-- effort 0 = creeping, 1 = full sprint. phase advances by distance travelled.
function SkinRig.gait(phase: number, effort: number, t: number): Pose
	local p = SkinRig.default()
	local stride = 3.2 + effort * 6.5
	local lift = 1.1 + effort * 2.6
	local duty = 0.66 - effort * 0.26
	-- creeping is a four-beat walk, sprinting a rotary gallop
	local function off(walk: number, run: number) return walk + (run - walk) * effort end
	local base = -5.0 - effort * 0.6
	local z, y, r = step(phase + off(0, 0), stride, lift, duty)
	p.handL = V(-2.4, 4.0 + y, base - z); p.handPitchL = 0.1 - r * 0.7
	z, y, r = step(phase + off(0.5, 0.14), stride, lift, duty)
	p.handR = V(2.4, 4.0 + y, base - z); p.handPitchR = 0.1 - r * 0.7
	z, y, r = step(phase + off(0.75, 0.55), stride, lift * 0.9, duty)
	p.footL = V(-1.5, 4.1 + y, 1.6 - z); p.footPitchL = -r * 0.8
	z, y, r = step(phase + off(0.25, 0.68), stride, lift * 0.9, duty)
	p.footR = V(1.5, 4.1 + y, 1.6 - z); p.footPitchR = -r * 0.8
	local w = phase * math.pi * 2
	p.hipY = 11.3 - effort * 1.5 + math.sin(w * (2 - effort)) * (0.18 + effort * 0.75)
	p.hipPitch = math.sin(w + 0.6) * 0.16 * effort - 0.05 * effort
	p.hipRoll = math.sin(w) * 0.05 * (1 - effort * 0.6)
	p.chestPitch = -math.sin(w + 1.4) * 0.22 * effort - 0.12 * effort
	p.chestYaw = math.sin(w) * 0.07
	p.neckPitch = 0.1 + math.sin(w + 2.4) * 0.12 * effort + math.sin(t * 1.1) * 0.05
	p.headPitch = -0.15 + 0.25 * effort - math.sin(w + 2.4) * 0.1 * effort
	p.headYaw = math.sin(t * 0.7) * 0.22 * (1 - effort)
	p.headRoll = math.sin(t * 0.43) * 0.25 * (1 - effort) -- slow, wrong-looking head tilt
	p.jaw = 0.1 + effort * 0.35 + math.max(0, math.sin(t * 2.3)) * 0.1
	p.hair = -p.headPitch * 0.7 + math.sin(w * 2) * 0.08 * effort
	return p
end

-- rears up on its hind legs, arms spread, jaw unhinged. k 0..1
function SkinRig.roar(k: number, t: number): Pose
	local p = SkinRig.default()
	local s = math.sin(t * 31) * 0.03 * k
	p.hipY = 11.6 - 0.9 * k; p.hipZ = 0.8 + 1.5 * k
	p.hipPitch = 0.62 * k; p.chestPitch = 0.42 * k + s; p.neckPitch = -0.35 * k; p.headPitch = -0.55 * k + s
	p.headRoll = math.sin(t * 23) * 0.1 * k
	p.jaw = 0.1 + 1.05 * k
	p.handL = V(-2.3 - 5.4 * k, 4.2 + 9.5 * k, -5.2 + 0.3 * k + s * 8); p.handR = V(2.3 + 5.4 * k, 4.2 + 9.5 * k, -5.2 + 0.3 * k - s * 8)
	p.handPitchL = 0.1 + 1.0 * k; p.handPitchR = p.handPitchL
	p.footL = V(-2, 4.1, 2.6); p.footR = V(2, 4.1, 0.9)
	p.hair = 0.4 * k
	return p
end

-- crouched and clinging, for the truck roof / rear. reach 0..1 stretches the right arm to `target`
function SkinRig.cling(t: number, reach: number, target: Vector3?): Pose
	local p = SkinRig.default()
	local b = math.sin(t * 2.1)
	p.hipY = 7.2 + b * 0.15; p.hipZ = 1.6; p.hipPitch = -0.12
	p.chestPitch = -0.3 + b * 0.03; p.neckPitch = 0.25; p.headPitch = 0.05
	p.headYaw = math.sin(t * 0.9) * 0.5 * (1 - reach); p.headRoll = math.sin(t * 0.6) * 0.45
	p.jaw = 0.25 + math.max(0, b) * 0.2 + reach * 0.5
	p.handL = V(-3.4, 3.8, -5.6); p.handR = V(3.4, 3.8, -5.6)
	p.footL = V(-2.6, 4.1, 2.8); p.footR = V(2.6, 4.1, 2.8)
	if target then
		p.handR = p.handR:Lerp(target, reach)
		p.handPitchR = 0.1 + 1.2 * reach
	end
	return p
end

function SkinRig.blend(a: Pose, b: Pose, k: number): Pose
	if k <= 0 then return a elseif k >= 1 then return b end
	local o: any = {}
	for key, x in a :: any do
		local y = (b :: any)[key]
		if type(x) == "number" then o[key] = x + (y - x) * k
		elseif type(x) == "boolean" then o[key] = if k > 0.5 then y else x
		else o[key] = x:Lerp(y, k) end
	end
	return o
end

return SkinRig
