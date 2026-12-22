--!strict
--!native
-- Rider body from a ride state: feet are bolted to the gear, legs and arms are solved with two-bone IK, so limbs
-- never stretch and boots never leave the skis. Pure math, no instances.
--
-- Pose.solve(p) returns world CFrames keyed "Rider_Pelvis", "Rider_Torso", "Rider_Head", "Rider_UpperArm_L" ... and
-- "Ski_L", "Ski_R", "Pole_L", "Pole_R" for skis or "Board" for a snowboard. Pose.PARTS lists key -> model.
-- Boarders ride regular: left foot at the nose, toes toward +X of the board (set BOARD_TOES = -1 for a model whose toes face -X).
local Types = require(script.Parent.Types)
type PoseInput = Types.PoseInput

local Pose = {}

Pose.THIGH, Pose.SHIN, Pose.UPPER, Pose.FORE, Pose.HAND = 1.3, 1.25, 1.0, 0.95, 0.45
Pose.HIP, Pose.SHOULDER, Pose.SHOULDER_Y, Pose.NECK, Pose.WAIST, Pose.ANKLE = 0.34, 0.72, 1.45, 1.75, 0.3, 0.5
Pose.POLE = 3.1
Pose.BOARD_TOES = 1
Pose.BINDING = 1.0 -- binding distance from the middle of the board
local THIGH, SHIN, UPPER, FORE, HAND = Pose.THIGH, Pose.SHIN, Pose.UPPER, Pose.FORE, Pose.HAND
local HIP, SHOULDER, SHOULDER_Y, NECK, WAIST, ANKLE = Pose.HIP, Pose.SHOULDER, Pose.SHOULDER_Y, Pose.NECK, Pose.WAIST, Pose.ANKLE
local REACH = THIGH + SHIN - 0.04

export type Part = { key: string, model: string }
local BODY = { "Rider_Pelvis", "Rider_Torso", "Rider_Head" }
local LIMBS = { "Rider_UpperArm", "Rider_Forearm", "Rider_Hand", "Rider_Thigh", "Rider_Shin" }
local function parts(kind: Types.Kind): { Part }
	local r: { Part } = {}
	for _, n in BODY do table.insert(r, { key = n, model = n }) end
	for _, n in LIMBS do
		table.insert(r, { key = n .. "_L", model = n })
		table.insert(r, { key = n .. "_R", model = n })
	end
	if kind == "ski" then
		-- "Gear" stands for the equipped model, for example Ski_3
		for _, n in { "Ski_L", "Ski_R" } do table.insert(r, { key = n, model = "Gear" }) end
		for _, n in { "Pole_L", "Pole_R" } do table.insert(r, { key = n, model = "Pole" }) end
	else
		table.insert(r, { key = "Board", model = "Gear" })
	end
	return r
end
Pose.PARTS = { ski = parts("ski"), board = parts("board") } :: { [string]: { Part } }

local V3, CF, ANG = Vector3.new, CFrame.new, CFrame.Angles
local UP = V3(0, 1, 0)
local abs, sin, cos, sqrt, clamp, max, pi = math.abs, math.sin, math.cos, math.sqrt, math.clamp, math.max, math.pi

local function lerp(a: number, b: number, t: number): number return a + (b - a) * t end
local function smooth(a: number, b: number, x: number): number
	local t = clamp((x - a) / (b - a), 0, 1)
	return t * t * (3 - 2 * t)
end
local function unit(v: Vector3, fallback: Vector3): Vector3
	local m = v.Magnitude
	return if m > 1e-5 then v / m else fallback
end
-- Limb frame: origin at `from`, -Y runs to `to`, -Z leans toward `front`.
local function limb(from: Vector3, to: Vector3, front: Vector3): CFrame
	local y = unit(from - to, UP)
	local f = front - y * front:Dot(y)
	if f.Magnitude < 1e-3 then
		f = V3(0, 0, -1) - y * V3(0, 0, -1):Dot(y)
		if f.Magnitude < 1e-3 then f = V3(1, 0, 0) - y * y.X end
	end
	local z = -f.Unit
	return CFrame.fromMatrix(from, y:Cross(z), y, z)
end
-- Middle joint of a two-bone chain of exact lengths a and b, bent toward `hint`; second result is the reachable end point.
local function joint(from: Vector3, to: Vector3, a: number, b: number, hint: Vector3): (Vector3, Vector3)
	local d = to - from
	local l = d.Magnitude
	local dir = if l > 1e-4 then d / l else V3(0, -1, 0)
	local r = clamp(l, abs(a - b) + 0.02, a + b - 0.002)
	local x = (a * a - b * b + r * r) / (2 * r)
	local h = sqrt(max(0, a * a - x * x))
	local side = hint - dir * hint:Dot(dir)
	if side.Magnitude < 1e-3 then side = UP - dir * dir.Y; if side.Magnitude < 1e-3 then side = V3(1, 0, 0) end end
	return from + dir * x + side.Unit * h, from + dir * r
end

-- Arm from a shoulder to a wrist target. The glove points along `aim` (or along the forearm).
local function arm(out: { [string]: CFrame }, s: string, torso: CFrame, side: number, wrist: Vector3, elbow: Vector3, aim: Vector3?)
	local sh = torso * V3(side * SHOULDER, SHOULDER_Y, 0)
	local e, w = joint(sh, wrist, UPPER, FORE, elbow)
	local front = torso.LookVector
	out["Rider_UpperArm" .. s] = limb(sh, e, front)
	out["Rider_Forearm" .. s] = limb(e, w, front)
	local dir = if aim then unit(aim, (w - e).Unit) else (w - e).Unit
	out["Rider_Hand" .. s] = limb(w, w + dir * HAND, front)
	return w, dir
end
local function leg(out: { [string]: CFrame }, s: string, hip: Vector3, ankle: Vector3, hint: Vector3)
	local k = joint(hip, ankle, THIGH, SHIN, hint)
	out["Rider_Thigh" .. s] = limb(hip, k, hint)
	-- the shin always ends exactly in the boot, the hip has already been pulled within reach
	out["Rider_Shin" .. s] = limb(k, ankle, hint)
end
-- Move the pelvis until both hips can reach their boots.
local function settle(pel: CFrame, aL: Vector3, aR: Vector3): CFrame
	for _ = 1, 10 do
		local moved = false
		for i = 1, 2 do
			local hip = pel * V3(if i == 1 then -HIP else HIP, 0, 0)
			local d = (if i == 1 then aL else aR) - hip
			local l = d.Magnitude
			if l > REACH then
				pel += d * ((l - REACH) / l)
				moved = true
			elseif l < 0.75 then
				pel += UP * (0.75 - l)
				moved = true
			end
		end
		if not moved then break end
	end
	return pel
end

local GRAB_SKI = { -- hand side, ski side, point on the ski (fore = -Z), ski cross
	{ hand = 1, ski = -1, at = V3(-0.28, 0.12, -1.15), cross = 0.34, tail = 0 }, -- Mute
	{ hand = 1, ski = 1, at = V3(0.28, 0.12, -0.15), cross = 0, tail = 0 }, -- Safety
	{ hand = 1, ski = 1, at = V3(0, 0.2, 1.9), cross = 0.12, tail = 0.95 }, -- Tail
	{ hand = 1, ski = -1, at = V3(0.26, 0.12, 0.1), cross = 0.34, tail = 0.5 }, -- Japan
}
local GRAB_BOARD = { -- front = 1 for the front hand, point on the board edge (x + is the toe edge), bone = how far the board is pushed away
	{ front = 0, at = V3(0.6, 0.1, 0.3), bone = 0, lean = 0.85, arch = 0 }, -- Indy
	{ front = 1, at = V3(-0.6, 0.1, -0.35), bone = 0.75, lean = 0.1, arch = 0.75 }, -- Method
	{ front = 1, at = V3(-0.6, 0.1, -0.1), bone = 0.1, lean = 0.45, arch = 0 }, -- Melon
	{ front = 0, at = V3(-0.6, 0.1, 0.35), bone = 0.2, lean = 0.55, arch = 0 }, -- Stalefish
}

function Pose.solve(p: PoseInput): { [string]: CFrame }
	local out: { [string]: CFrame } = {}
	local t = p.time
	local edge = clamp(p.edge, -1, 1)
	local crash = clamp(p.crash, 0, 1)
	local tuck = clamp(p.tuck, 0, 1) * (1 - crash)
	local brake = clamp(p.brake, 0, 1) * (1 - crash)
	local air = if p.air then 1 else 0
	local grab = if p.air and p.grab >= 1 and p.grab <= 4 then math.floor(p.grab) else 0

	-- body frame on the gear
	local up = unit(p.up, UP)
	local f = V3(sin(p.yaw), 0, cos(p.yaw))
	f = unit(f - up * f:Dot(up), V3(0, 0, -1))
	local base = CFrame.fromMatrix(p.pos, f:Cross(up), up, -f)
	local speed = p.vel.Magnitude
	-- travel direction seen from the gear, 0 = straight ahead, + = to the right
	local lv = base:VectorToObjectSpace(p.vel)
	local rel = if speed > 3 then math.atan2(lv.X, -lv.Z) else 0
	if p.switch then rel = if rel > 0 then rel - pi else rel + pi end

	-- turned about the middle of the body in the air and while tumbling
	local pitch, roll, twist, lift = p.pitch, p.roll, 0, 0
	local wild = smooth(0.3, 0.75, crash)
	if crash > 0 then
		local k = smooth(1, 0.3, crash)
		pitch += 2 * pi * 2 * k
		twist = 2 * pi * k
		roll += sin(k * pi) * 0.9
		lift = 0.9 * sin(k * pi)
	end
	if pitch ~= 0 or roll ~= 0 or twist ~= 0 then
		local h = lerp(2.3, 1.5, wild)
		base = base * CF(0, h + lift, 0) * ANG(0, twist, 0) * ANG(-pitch, 0, 0) * ANG(0, 0, -roll) * CF(0, -h, 0)
	end
	local breathe = sin(t * 1.9) * 0.025 * (1 - smooth(4, 20, speed))
	local buzz = (1 - air) * smooth(25, 80, speed) * (sin(t * 23) + sin(t * 37)) * 0.018

	local crouch = clamp(p.crouch, 0, 1)
	crouch = max(crouch, wild * 0.75, if crash > 0 then smooth(0, 0.3, crash) else 0, if grab > 0 then 1 else 0, air * 0.35)

	if p.kind == "ski" then
		local lean = edge * 0.92 * (1 - air * 0.6)
		local a = abs(edge)
		local plough = brake * (1 - smooth(6, 16, abs(p.slip))) * (1 - air)
		local spread = lerp(0.36, 0.44, a) + plough * 0.5 + air * 0.08 + wild * 0.35
		local rail = if p.rail then 1 else 0
		local g = GRAB_SKI[max(grab, 1)]
		local cross = if grab > 0 then g.cross else 0
		local tail = if grab > 0 then g.tail else air * 0.12
		local ankles: { Vector3 }, skis: { CFrame } = {}, {}
		for i = 1, 2 do
			local s = if i == 1 then -1 else 1
			local inner = s * edge -- + for the inside ski of the turn
			local tilt = lean * (1 + 0.12 * inner) - s * plough * -0.32
			local half = 0.25
			local e = if tilt >= 0 then half else -half
			local cf = base * CF(s * spread, if air > 0 then inner * 0.12 else 0, -0.32 * inner - air * s * 0.1)
			cf = cf * ANG(0, s * plough * 0.36 + s * cross + wild * s * -0.4 * sin(t * 6 + s), 0)
			if air > 0 or wild > 0 then
				cf = cf * CF(0, ANKLE, 0) * ANG(tail * -1 * 0.55 + wild * 0.5 * sin(t * 7 + s * 2), 0, 0) * CF(0, -ANKLE, 0)
			end
			cf = cf * CF(e, 0, 0) * ANG(0, 0, -tilt) * CF(-e, 0, 0)
			skis[i] = cf
			ankles[i] = cf * V3(0, ANKLE, 0.05)
		end
		out.Ski_L, out.Ski_R = skis[1], skis[2]

		-- pelvis: inside the turn, over the boots; the upper body stays quieter and faces the way we travel
		local h = lerp(2.5, 1.55, crouch) - tuck * 0.62 - a * 0.42 - plough * 0.22 + breathe + buzz - rail * 0.35
		if grab > 0 then h = 1.42 end
		local face = clamp(rel * 0.7, -0.85, 0.85) + edge * -0.22
		local back = lerp(0.12, 0.42, crouch) + tuck * 0.3 - air * 0.1
		local pel = base * CF(sin(lean) * h * 0.86, h * lerp(1, cos(lean), 0.85) + 0.12, back) * ANG(0, -face * 0.45, 0) * ANG(-0.18 - 0.2 * crouch, 0, -lean * 0.62)
		pel = settle(pel, ankles[1], ankles[2])
		out.Rider_Pelvis = pel
		local fwd = lerp(0.42, 0.86, crouch) + tuck * 0.62 + brake * 0.05 - air * 0.12 + breathe
		if grab > 0 then fwd = if grab == 3 then 0.75 elseif grab == 4 then 1.05 else 1.18 end
		fwd += wild * 0.4 * sin(t * 5)
		local torso = pel * CF(0, WAIST, 0) * ANG(0, -face * 0.6, 0) * ANG(0, 0, lean * 0.42) * ANG(-(fwd - 0.18 - 0.2 * crouch), 0, 0)
		if grab > 0 then torso = torso * ANG(0, 0.35 * (if g.ski < 0 then 1 else 0) , 0) * ANG(0, 0, if g.ski > 0 then -0.35 else 0.05) end
		out.Rider_Torso = torso
		out.Rider_Head = torso * CF(0, NECK, 0) * ANG(0, -clamp(rel - face, -0.9, 0.9), 0) * ANG(clamp(fwd * 0.82 + tuck * 0.12, -0.4, 1.3) * (1 - wild), 0, 0) * ANG(0, 0, lean * 0.2)

		for i = 1, 2 do
			local s = if i == 1 then -1 else 1
			local n = if i == 1 then "_L" else "_R"
			local ski = skis[i]
			leg(out, n, pel * V3(s * HIP, 0, 0), ankles[i], ski.LookVector + ski.UpVector * 0.15 + ski.RightVector * (s * 0.12 - plough * s * 0.35))
			-- hands: wide and in front; inside hand low in a carve; poles trail
			local swing = sin(t * 2.4 + s * 1.2) * 0.07 * smooth(3, 12, speed)
			local plant = smooth(0.1, 0.3, s * edge) * (1 - smooth(0.3, 0.62, s * edge)) * (1 - tuck) * (1 - air) * smooth(12, 24, speed) * (1 - brake)
			local target = V3(s * lerp(1.02, 0.98, crouch), 0.72 + swing - s * edge * 0.3, -1.12 + swing) + V3(0, 0.12, -0.42) * plant
			target = target:Lerp(V3(s * 0.2, 0.92, -1.62), tuck):Lerp(V3(s * 1.05, 0.62, -0.95), brake * (1 - tuck))
			if p.air then target = target:Lerp(V3(s * 1.5, 1.05 + 0.12 * sin(t * 3 + s), -0.7), 0.75) end
			if p.rail then target = V3(s * 1.55, 1.15 + 0.15 * sin(t * 4 + s), -0.35) end
			target = target:Lerp(V3(s * 1.4 + 0.5 * sin(t * 6 + s), 1.4 + 0.6 * sin(t * 7 + 2 * s), -0.4 + 0.6 * cos(t * 5 + s)), wild)
			local frame = pel * ANG(0.18 + 0.2 * crouch, 0, lean * 0.4) * ANG(0, -face * 0.6, 0)
			local wrist, aim = frame * target, nil :: Vector3?
			if grab > 0 and g.hand == s then
				local pt = skis[if g.ski < 0 then 1 else 2] * g.at
				local sh = torso * V3(s * SHOULDER, SHOULDER_Y, 0)
				local dir = unit(pt - sh, -UP)
				wrist, aim = pt - dir * HAND, dir
			end
			local elbow = frame:VectorToWorldSpace(V3(s * 0.9, -0.75, 0.5)):Lerp(frame:VectorToWorldSpace(V3(s * 0.45, -1, 0.1)), tuck)
			local w, dir = arm(out, n, torso, s, wrist, elbow, aim)
			-- pole: grip in the palm
			local grip = w + dir * (HAND * 0.55)
			local trail = V3(s * 0.22, -1, 0.95 + 0.25 * smooth(20, 60, speed)):Lerp(V3(s * 0.12, -0.16, 1), tuck):Lerp(V3(s * 0.35, -1, 0.3), max(brake * 0.5, 1 - smooth(1, 8, speed)))
			trail = trail:Lerp(V3(s * 0.1, -1, -0.12), plant)
			if p.air then trail = V3(s * 0.7, -0.75, 0.75) end
			trail = trail:Lerp(V3(s, sin(t * 8 + s), cos(t * 7 + s)), wild)
			local d = frame:VectorToWorldSpace(trail)
			if grab > 0 and g.hand == s then d = base:VectorToWorldSpace(V3(s * 0.75, 0.15, 0.8)) end -- clear of the skis
			out["Pole" .. n] = limb(grip, grip + d, frame.LookVector)
		end
	else
		local toes = Pose.BOARD_TOES -- +1: the toe edge is +X
		local toe = edge * toes -- + = leaning over the toes
		local lean = edge * 0.98 * (1 - air * 0.55)
		local g = GRAB_BOARD[max(grab, 1)]
		local half = 0.58
		local e = if lean >= 0 then half else -half
		local bone = if grab > 0 then g.bone else 0
		local board = base * CF(0, if grab > 0 then 0.25 else 0, 0)
		if p.air or wild > 0 then
			-- push the back foot out for style; a method pulls the base up behind the rider
			board = board * CF(0, ANKLE, 0) * ANG(0.12 * air + wild * 0.3 * sin(t * 6), wild * 0.3 * sin(t * 5), bone * 0.95 * toes) * CF(0, -ANKLE, 0)
			if bone > 0 then board = board * CF(-0.45 * bone * toes, 0.35 * bone, 0) end
		end
		if p.rail then board = board * ANG(0, 0, 0) end
		board = board * CF(e, 0, 0) * ANG(0, 0, -lean) * CF(-e, 0, 0)
		out.Board = board
		local nose, tail = board * V3(0, ANKLE, -Pose.BINDING), board * V3(0, ANKLE, Pose.BINDING)
		-- which body side is at the nose: left when the toes face +X
		local front = if toes > 0 then -1 else 1
		local aL, aR = if front < 0 then nose else tail, if front < 0 then tail else nose

		local heel, onToe = max(0, -toe), max(0, toe)
		local h = lerp(2.62, 1.6, crouch) - tuck * 0.45 - heel * 0.5 - onToe * 0.3 - brake * 0.12 + breathe + buzz - (if p.rail then 0.3 else 0)
		if grab > 0 then h = 1.42 end
		local open = 0.38 + 0.25 * tuck + clamp(rel * 0.35, -0.5, 0.5) * (if p.switch then -1 else 1) -- shoulders open to the nose
		if p.switch then open = -open end
		-- side frame: -Z looks over the toes, +X toward the tail for a regular rider
		local side = base * ANG(0, -toes * pi / 2, 0)
		local off = sin(abs(lean)) * h * (if toe >= 0 then 0.72 else 0.95) * (if toe >= 0 then 1 else -1)
		off += lerp(-0.05, -0.38, crouch) * (1 - onToe) - heel * 0.12
		local pel = side * CF(-front * tuck * -0.12, h * lerp(1, cos(lean), 0.8) + 0.1, -off) * ANG(0, -front * open * 0.5, 0)
		local fwd = lerp(0.3, 0.72, crouch) + tuck * 0.35 + heel * 0.38 - onToe * 0.22 - air * 0.05 + breathe
		if grab > 0 then fwd = g.lean end
		fwd += wild * 0.4 * sin(t * 5)
		pel = pel * ANG(-fwd * 0.45 - toe * 0.45 * (1 - air), 0, 0)
		if grab > 0 and g.arch > 0 then pel = pel * ANG(g.arch * 0.5, 0, 0) end
		pel = settle(pel, aL, aR)
		out.Rider_Pelvis = pel
		local torso = pel * CF(0, WAIST, 0) * ANG(0, -front * open * 0.75, 0) * ANG(-fwd * 0.55 + toe * 0.3 * (1 - air), 0, 0)
		if grab > 0 then
			-- drop the grabbing shoulder toward the board
			local hs = if g.front == 1 then front else -front
			torso = torso * ANG(0, 0, -hs * (if g.arch > 0 then 0.55 else 0.42)) * ANG(g.arch * 0.35, 0, 0)
		end
		out.Rider_Torso = torso
		-- look down the hill, over the leading shoulder
		local ahead = unit(if speed > 3 then p.vel else base.LookVector * (if p.switch then -1 else 1), base.LookVector)
		local look = torso:VectorToObjectSpace(ahead)
		local yaw = clamp(math.atan2(-look.X, -look.Z), -1.35, 1.35) * (1 - wild)
		out.Rider_Head = torso * CF(0, NECK, 0) * ANG(0, yaw, 0) * ANG(clamp(fwd * 0.35 * cos(yaw), -0.4, 0.8), 0, 0)

		for i = 1, 2 do
			local s = if i == 1 then -1 else 1
			local n = if i == 1 then "_L" else "_R"
			local lead = s == front
			local along = if lead then -1 else 1 -- nose is -Z on the board
			leg(out, n, pel * V3(s * HIP, 0, 0), if i == 1 then aL else aR, board.RightVector * toes + board.UpVector * 0.2 + board.LookVector * (-along * 0.38 + tuck * 0.2))
			-- arms ride out over nose and tail
			local wave = sin(t * 2.1 + s * 1.4) * 0.06
			local reach = V3(s * lerp(1.62, 1.5, crouch), 1.18 + wave - heel * 0.1 + (if lead then -0.12 else 0.16) + buzz, -0.45 - heel * 0.55 + onToe * 0.1)
			reach = reach:Lerp(if lead then V3(s * 1.2, 0.55, -0.35) else V3(s * 0.95, 0.35, 0.25), tuck)
			if p.air then reach = reach:Lerp(V3(s * 1.75, 1.75 + wave, -0.2), 0.7) end
			if p.rail then reach = V3(s * 1.8, 1.55 + wave * 2, -0.25) end
			reach = reach:Lerp(V3(s * 1.4 + 0.5 * sin(t * 6 + s), 1.4 + 0.6 * sin(t * 7 + 2 * s), -0.4 + 0.6 * cos(t * 5 + s)), wild)
			local frame = pel * ANG(fwd * 0.3, 0, 0) * ANG(0, front * open * 0.5, 0)
			local wrist, aim = frame * reach, nil :: Vector3?
			if grab > 0 then
				if lead == (g.front == 1) then
					local pt = board * V3(g.at.X * toes, g.at.Y, g.at.Z)
					local sh = torso * V3(s * SHOULDER, SHOULDER_Y, 0)
					local dir = unit(pt - sh, -UP)
					wrist, aim = pt - dir * HAND, dir
				else
					wrist = frame * V3(s * 1.55, 2.35, 0.25) -- free hand high
				end
			end
			arm(out, n, torso, s, wrist, frame:VectorToWorldSpace(V3(s * 0.25, -1, 0.45)), aim)
		end
	end
	return out
end

return Pose
