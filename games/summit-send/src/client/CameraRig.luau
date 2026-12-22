--!strict
-- Chase camera of a ski film: hangs back and low, looks down the slope, leans into carves, opens up with speed, drops on landings.
-- `new` and `advance` are pure; `step`, `orbit`, `kick` and `reset` drive the real camera.
local CameraRig = {}

export type Rig = {
	yaw: number, grade: number, off: Vector3, aim: Vector3, raise: number, roll: number, fov: number, air: number,
	lookX: number, lookY: number, kick: number, kickV: number, shake: number, clock: number, orbit: number,
}
type Subject = { pos: Vector3, vel: Vector3, yaw: number, edge: number, air: boolean, crash: number, surface: number }
type Height = (number, number) -> number

local function ease(rate: number, dt: number): number return 1 - math.exp(-rate * dt) end
local function turn(a: number, b: number, k: number): number return a + ((b - a + math.pi) % (2 * math.pi) - math.pi) * k end

local function heading(s: Subject): number
	local flat = Vector3.new(s.vel.X, 0, s.vel.Z)
	return if flat.Magnitude > 5 then math.atan2(flat.X, flat.Z) else s.yaw
end
local function slope(s: Subject, yaw: number, height: Height): number
	local x, z = math.sin(yaw), math.cos(yaw)
	return math.clamp((height(s.pos.X + x * 34, s.pos.Z + z * 34) - height(s.pos.X, s.pos.Z)) / 34, -1.3, 0.6)
end

function CameraRig.new(s: Subject, height: Height?): Rig
	local yaw = heading(s)
	local f = Vector3.new(math.sin(yaw), 0, math.cos(yaw))
	return {
		yaw = yaw, grade = if height then slope(s, yaw, height) else -0.25, off = f * -13 + Vector3.new(0, 8, 0), aim = f * 10 + Vector3.new(0, 1, 0), raise = 0, roll = 0, fov = 68, air = 0,
		lookX = 0, lookY = 0, kick = 0, kickV = 0, shake = 0, clock = 0, orbit = yaw + math.pi,
	}
end

-- Lifts the camera until neither it nor the line to the rider dips into the snow.
local function clear(rig: Rig, dt: number, focus: Vector3, off: Vector3, height: Height): Vector3
	local need = 0
	for _, t in { 0.4, 0.7, 1 } do
		local at = focus + off * t
		need = math.max(need, (height(at.X, at.Z) + 0.9 + 1.5 * t - at.Y) / t)
	end
	rig.raise = if need > rig.raise then need else rig.raise + (need - rig.raise) * ease(2.5, dt)
	return focus + off + Vector3.new(0, rig.raise, 0)
end

local function finish(rig: Rig, dt: number, pos: Vector3, target: Vector3, height: Height): CFrame
	-- landing drop: a stiff damped spring, in small steps so it holds at low frame rates
	local left = dt
	while left > 1e-6 do
		local h = math.min(left, 1 / 240)
		rig.kickV += (-190 * rig.kick - 17 * rig.kickV) * h
		rig.kick += rig.kickV * h
		left -= h
	end
	rig.shake *= math.exp(-3.4 * dt)
	rig.clock += dt
	local c, a = rig.clock, rig.shake
	pos += Vector3.new(0, rig.kick, 0)
	pos = Vector3.new(pos.X, math.max(pos.Y, height(pos.X, pos.Z) + 1.2), pos.Z)
	return CFrame.lookAt(pos, target)
		* CFrame.Angles((math.sin(c * 31) + math.sin(c * 47 + 1)) * 0.011 * a, (math.sin(c * 37 + 2) + math.sin(c * 53)) * 0.009 * a, rig.roll + math.sin(c * 41 + 4) * 0.012 * a)
end

function CameraRig.advance(rig: Rig, dt: number, s: Subject, height: Height, look: Vector2?): (CFrame, number)
	dt = math.clamp(dt, 0, 0.1)
	local speed = s.vel.Magnitude
	local fast = math.min(1, speed / 95)
	rig.air += ((if s.air then 1 else 0) - rig.air) * ease(if s.air then 1.8 else 5, dt)
	rig.yaw = turn(rig.yaw, heading(s), ease(if s.crash > 0 then 0.8 else 2.7 + 2.4 * fast, dt))
	local flat = math.max(4, math.sqrt(s.vel.X ^ 2 + s.vel.Z ^ 2))
	local grade = slope(s, rig.yaw, height)
	if s.air then grade = (grade + math.clamp(s.vel.Y / flat, -1.2, 0.5)) / 2 end
	rig.grade += (grade - rig.grade) * ease(2.4, dt)

	local l = look or Vector2.zero
	rig.lookX += (l.X * 1.9 - rig.lookX) * ease(7, dt)
	rig.lookY += (l.Y * 0.5 - rig.lookY) * ease(7, dt)
	local yaw = rig.yaw - rig.lookX
	local ahead = Vector3.new(math.sin(yaw), 0, math.cos(yaw))
	local right = Vector3.new(-ahead.Z, 0, ahead.X)
	local down = Vector3.new(ahead.X, rig.grade * 0.85, ahead.Z).Unit

	local back = 11.5 + 6.5 * fast + 4.5 * rig.air
	local up = 3.4 + 1.8 * fast + 1.2 * rig.air - rig.lookY * 7
	local off = Vector3.new(0, 2.6 + up, 0) - down * back - right * (s.edge * 1.8 * fast)
	rig.off = rig.off:Lerp(off, ease(5.5 + 3 * fast, dt))
	local aim = Vector3.new(0, 2.7, 0) + down * ((8 + 9 * fast) * (1 - 0.55 * rig.air)) + right * (s.edge * 1.2)
	rig.aim = rig.aim:Lerp(aim, ease(8, dt))
	rig.roll += (-s.edge * (0.035 + 0.085 * fast) * (1 - rig.air) - rig.roll) * ease(4.5, dt)
	rig.shake = math.max(rig.shake, 0.55 * fast ^ 3 * (if s.surface == 0 or s.air then 0.5 else 1), 1.3 * s.crash)
	rig.fov += (67 + 27 * fast ^ 1.25 + 3 * rig.air - rig.fov) * ease(3, dt)

	local pos = clear(rig, dt, s.pos, rig.off, height)
	return finish(rig, dt, pos, s.pos + rig.aim, height), math.clamp(rig.fov - rig.kick * 2.2, 40, 105)
end

-- Slow drone circle for menus.
function CameraRig.circle(rig: Rig, dt: number, focus: Vector3, height: Height): (CFrame, number)
	dt = math.clamp(dt, 0, 0.1)
	rig.orbit += 0.11 * dt
	rig.clock += dt
	local r = 21 + 5 * math.sin(rig.clock * 0.17)
	rig.off = rig.off:Lerp(Vector3.new(math.sin(rig.orbit) * r, 7.5 + 3 * math.sin(rig.clock * 0.23), math.cos(rig.orbit) * r), ease(1.6, dt))
	rig.aim = rig.aim:Lerp(Vector3.new(0, 3.4, 0), ease(2.2, dt))
	rig.roll *= math.exp(-3 * dt)
	rig.fov += (52 - rig.fov) * ease(1.8, dt)
	rig.yaw = rig.orbit + math.pi
	return finish(rig, dt, clear(rig, dt, focus, rig.off, height), focus + rig.aim, height), rig.fov
end

function CameraRig.punch(rig: Rig, power: number)
	rig.kickV -= 16 * math.clamp(power, 0, 1)
	rig.shake = math.max(rig.shake, 1.5 * power)
end

-- ------------------------------------------------------------------ the live camera
local live: Rig? = nil
local function heightOf(field: any): Height
	return function(x: number, z: number): number return field:height(math.clamp(x, -2550, 2550), math.clamp(z, -2550, 2550)) end
end
local function show(cf: CFrame, fov: number)
	local cam = workspace.CurrentCamera
	if not cam then return end
	if cam.CameraType ~= Enum.CameraType.Scriptable then cam.CameraType = Enum.CameraType.Scriptable end
	cam.CFrame, cam.FieldOfView = cf, fov
	cam.Focus = cf + cf.LookVector * 20
end

function CameraRig.reset(state: Subject) live = CameraRig.new(state) end
function CameraRig.kick(power: number) if live then CameraRig.punch(live, power) end end
function CameraRig.step(dt: number, state: Subject, field: any, input: { look: Vector2 }?)
	local height = heightOf(field)
	local rig = live or CameraRig.new(state, height)
	live = rig
	show(CameraRig.advance(rig, dt, state, height, if input then input.look else nil))
end
function CameraRig.orbit(dt: number, focus: Vector3, field: any)
	local rig = live or CameraRig.new({ pos = focus, vel = Vector3.zero, yaw = 0, edge = 0, air = false, crash = 0, surface = 1 })
	live = rig
	show(CameraRig.circle(rig, dt, focus, heightOf(field)))
end

return CameraRig
