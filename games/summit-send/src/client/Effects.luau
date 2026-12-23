--!strict
-- Draws thrown snow: big soft picture cards from Powder.luau, fine grain from particle emitters, tracks pressed into the snow,
-- a contact shadow and speed streaks. All pools have a fixed size per quality level.
local Types = require(game:GetService("ReplicatedStorage"):WaitForChild("Shared"):WaitForChild("Types"))
local Assets = require(script.Parent.Assets)
local Powder = require(script.Parent.Powder)
local RiderView = require(script.Parent.RiderView)
local Weather = require(script.Parent.Weather)

local Effects = {}

-- cards: thrown-snow cards alive at once. streaks: speed streaks. track: seconds a track stays. others: share for other riders.
local BUDGET = {
	{ cards = 48, amount = 0.32, streaks = 0, track = 5, others = 0, emit = 0.25 },
	{ cards = 110, amount = 0.65, streaks = 10, track = 12, others = 0.35, emit = 0.6 },
	{ cards = 190, amount = 1, streaks = 20, track = 20, others = 0.5, emit = 1 },
}
Effects.BUDGET = BUDGET
local SMOKE, SPARK = "rbxasset://textures/particles/smoke_main.dds", "rbxasset://textures/particles/sparkles_main.dds"
local SHADOW, GLOW = 15, 14
local WHITE = Color3.new(1, 1, 1)

type Slot = { part: BasePart, offset: CFrame, skin: SurfaceAppearance?, thin: number, w: number, h: number, fade: number, tint: Color3?, cell: number }
type Wake = {
	host: Part, trails: { { a: Attachment, b: Attachment, trail: Trail } }, kind: string, shadow: Slot?, last: Vector3,
	emitters: { grain: ParticleEmitter, mist: ParticleEmitter, spark: ParticleEmitter, at: Attachment }?, seen: number, tint: Color3?,
}
type Streak = { x: number, y: number, z: number, slot: Slot?, size: number }

local level = 3
local folder: Folder? = nil
local field: any = nil
local sim: Powder.Sim = Powder.new(BUDGET[3].cards)
local free: { [number]: { Slot } } = {}
local wakes: { [any]: Wake } = {}
local streaks: { Streak } = {}
local eye, eyeVel, clock = CFrame.identity, Vector3.zero, 0
local lastEye: Vector3? = nil
local mine: { vel: Vector3, tint: Color3?, pos: Vector3? } = { vel = Vector3.zero, tint = nil, pos = nil }
local rng = Random.new(11)

local function home(): Folder
	local f = folder
	if f and f.Parent then return f end
	local n = Instance.new("Folder")
	n.Name = "Effects"
	n.Parent = workspace
	folder = n
	return n
end
local function ground(x: number, z: number): number
	return if field then field:height(math.clamp(x, -2550, 2550), math.clamp(z, -2550, 2550)) else -math.huge
end

-- Without real snow pictures (see Assets) nothing is drawn as a card: thicker particles do the job alone.
local function plain(): boolean return Assets.simple("Snow_0") end

-- How much of a card may show without hiding the player's own rider: 1 beside or behind the rider, little in front.
function Effects.clearView(eyeAt: Vector3, rider: Vector3, at: Vector3, size: number): number
	local to = rider + Vector3.new(0, 2.6, 0) - eyeAt
	local long = to.Magnitude
	if long < 1 then return 1 end
	local dir = to / long
	local along = (at - eyeAt):Dot(dir)
	if along > long + size * 0.25 then return 1 end
	local off = (at - eyeAt - dir * along).Magnitude
	local wide = 2.4 * math.clamp(along / long, 0.15, 1) + size * 0.45 -- the line of sight widens toward the rider
	return 0.12 + 0.88 * math.clamp((off - wide * 0.6) / (wide * 0.6), 0, 1)
end

-- ------------------------------------------------------------------ cards
local function take(cell: number): Slot
	local list = free[cell]
	local s = list and table.remove(list)
	if s then return s end
	local h: any = Assets.make("Snow_" .. cell)
	local first = h.parts[1]
	local part: BasePart = first.part
	part.Anchored, part.CanCollide, part.CanQuery, part.CanTouch, part.CastShadow = true, false, false, false, false
	part.Transparency = 1
	h.model.Parent = home()
	return { part = part, offset = first.offset, skin = part:FindFirstChildOfClass("SurfaceAppearance"), thin = part.Size.Z, w = 0, h = 0, fade = 1, tint = nil, cell = cell }
end
local function give(s: Slot)
	s.part.Transparency, s.fade = 1, 1
	local list = free[s.cell]
	if not list then list = {}; free[s.cell] = list end
	table.insert(list, s)
end
-- Property writes cost more than moves, so size and fade are written only when the eye could notice.
local function dress(s: Slot, w: number, h: number, opacity: number, tint: Color3?)
	if math.abs(w - s.w) > 0.06 * s.w or math.abs(h - s.h) > 0.06 * s.h then
		s.w, s.h = w, h
		s.part.Size = Vector3.new(w, h, s.thin)
	end
	-- above 0.02 the engine blends soft edges instead of cutting them out
	local fade = math.clamp(1 - opacity, 0.03, 1)
	if math.abs(fade - s.fade) > 0.025 then
		s.fade = fade
		s.part.Transparency = fade
	end
	if tint ~= s.tint then
		s.tint = tint
		if s.skin then s.skin.Color = tint or WHITE else s.part.Color = tint or WHITE end
	end
end

-- ------------------------------------------------------------------ what each rider leaves behind
local function key(t: number, v: number): NumberSequenceKeypoint return NumberSequenceKeypoint.new(t, v) end
local function emitter(at: Attachment, texture: string): ParticleEmitter
	local e = Instance.new("ParticleEmitter")
	e.Texture, e.Rate, e.EmissionDirection = texture, 0, Enum.NormalId.Top
	e.Rotation, e.RotSpeed = NumberRange.new(0, 360), NumberRange.new(-120, 120)
	e.Parent = at
	return e
end

local function newWake(p: Types.PoseInput, close: boolean): Wake
	local host = Instance.new("Part")
	host.Name, host.Size, host.Transparency = "Wake", Vector3.new(0.2, 0.2, 0.2), 1
	host.Anchored, host.CanCollide, host.CanQuery, host.CanTouch, host.CastShadow = true, false, false, false, false
	host.CFrame = CFrame.new(p.pos)
	host.Parent = home()
	local w: Wake = { host = host, trails = {}, kind = p.kind, shadow = nil, last = p.pos, emitters = nil, seen = clock, tint = nil }
	for _ = 1, if p.kind == "ski" then 2 else 1 do
		local a, b, t = Instance.new("Attachment"), Instance.new("Attachment"), Instance.new("Trail")
		a.Parent, b.Parent = host, host
		t.Attachment0, t.Attachment1 = a, b
		-- packed snow is a little bluer and darker than the loose snow beside it
		t.Color = ColorSequence.new(Color3.fromRGB(186, 201, 226), Color3.fromRGB(214, 223, 238))
		t.Transparency = NumberSequence.new({ key(0, 0.3), key(0.6, 0.5), key(1, 1) })
		t.Lifetime, t.MinLength, t.FaceCamera, t.LightInfluence, t.LightEmission = BUDGET[level].track, 0.5, false, 1, 0
		t.Enabled = false
		t.Parent = host
		table.insert(w.trails, { a = a, b = b, trail = t })
	end
	if close then
		local at = Instance.new("Attachment")
		at.Parent = host
		local grain, mist, spark = emitter(at, SMOKE), emitter(at, SMOKE), emitter(at, SPARK)
		grain.Size = NumberSequence.new({ key(0, 0.16), key(1, 0.09) })
		grain.Transparency = NumberSequence.new({ key(0, 0.05), key(0.7, 0.2), key(1, 1) })
		grain.Speed, grain.Lifetime, grain.SpreadAngle, grain.Drag, grain.LightInfluence = NumberRange.new(13, 34), NumberRange.new(0.45, 1.1), Vector2.new(24, 24), 0.7, 0.8
		mist.Size = NumberSequence.new({ key(0, 1.4), key(1, 7) })
		mist.Transparency = NumberSequence.new({ key(0, 0.8), key(0.3, 0.86), key(1, 1) })
		mist.Speed, mist.Lifetime, mist.SpreadAngle, mist.Drag, mist.LightInfluence = NumberRange.new(4, 13), NumberRange.new(0.9, 2.2), Vector2.new(34, 34), 2.6, 0.9
		-- ice crystals that hang in the air and catch the sun
		spark.Size = NumberSequence.new(0.1, 0.05)
		spark.Transparency = NumberSequence.new({ key(0, 1), key(0.15, 0.1), key(0.6, 0.35), key(1, 1) })
		spark.Speed, spark.Lifetime, spark.SpreadAngle, spark.Drag = NumberRange.new(5, 20), NumberRange.new(1.3, 3), Vector2.new(50, 50), 3
		spark.LightEmission, spark.LightInfluence, spark.Brightness = 1, 0, 4
		w.emitters = { grain = grain, mist = mist, spark = spark, at = at }
	end
	return w
end

local function drop(k: any)
	local w = wakes[k]
	if not w then return end
	if w.shadow then give(w.shadow) end
	w.host:Destroy()
	wakes[k] = nil
	sim.acc[tostring(k)] = nil
end
function Effects.forget(k: any) drop(k) end

-- Half width of the mark the gear presses when it slides at an angle to where it points. Pure.
function Effects.trackWidth(kind: string, yaw: number, vel: Vector3): number
	local flat = Vector3.new(vel.X, 0, vel.Z)
	if flat.Magnitude < 1 then return if kind == "ski" then 0.17 else 0.5 end
	local f = Vector3.new(math.sin(yaw), 0, math.cos(yaw))
	local c = math.min(1, math.abs(f:Dot(flat.Unit)))
	local s = math.sqrt(1 - c * c)
	return if kind == "ski" then math.min(1.5, 0.5 * (s * 5 + c * 0.34)) else math.min(2.1, 0.5 * (s * 4.4 + c * 1))
end

local function follow(k: any, p: Types.PoseInput, look: Types.Look, isLocal: boolean, near: number)
	local w = wakes[k]
	if w and w.kind ~= p.kind then drop(k); w = nil :: any end
	if not w then w = newWake(p, isLocal); wakes[k] = w end
	w.seen = clock
	local down = not p.air and not p.rail and p.crash <= 0
	local at = p.pos + Vector3.new(0, if down then RiderView.snowOffset(p.pos) else 0, 0)
	local flat = p.vel - p.up * p.vel:Dot(p.up)
	local f = Vector3.new(math.sin(p.yaw), 0, math.cos(p.yaw))
	f = (f - p.up * f:Dot(p.up)).Unit
	local go = if flat.Magnitude > 1 then flat.Unit else f
	local jump = (at - w.last).Magnitude > 25
	w.last = at
	w.host.CFrame = CFrame.lookAlong(at, go, p.up)

	local press = down and p.surface ~= 2
	local half = Effects.trackWidth(p.kind, p.yaw, p.vel)
	for i, t in w.trails do
		local mid = if p.kind == "ski" then (if i == 1 then -0.5 else 0.5) else 0
		t.a.Position, t.b.Position = Vector3.new(mid - half, 0.05 + 0.01 * i, 0), Vector3.new(mid + half, 0.05 + 0.01 * i, 0)
		if t.trail.Enabled ~= press then t.trail.Enabled = press end
		if jump then t.trail:Clear() end
	end

	-- soft contact shadow; it slides down to the snow and fades while the rider flies
	if near > 0.15 and not plain() then
		local s: Slot = w.shadow or take(SHADOW)
		w.shadow = s
		local floor = if p.air then ground(at.X, at.Z) else at.Y
		local high = math.max(0, at.Y - floor)
		local r = f:Cross(p.up)
		local spot = Vector3.new(at.X, math.max(floor, -4000) + 0.07, at.Z)
		dress(s, 3.6 + high * 0.12, 7 + high * 0.12, 0.62 * math.clamp(1 - high / 26, 0, 1), nil)
		s.part.CFrame = CFrame.fromMatrix(spot, r, p.up:Cross(r), p.up) * s.offset
	elseif w.shadow then
		give(w.shadow)
		w.shadow = nil
	end

	local e = w.emitters
	if e then
		local q, wind = BUDGET[level].emit, sim.wind
		local speed = p.vel.Magnitude
		local loose = if p.surface == 0 then 1 elseif p.surface == 1 then 0.75 elseif p.surface == 3 then 0.5 else 0.1
		local throw = if down then math.max(p.spray, 0.8 * p.brake) * math.min(1, speed / 18) * loose else 0
		local plume = if down then math.min(1, speed / 75) * loose else 0
		local out = f:Cross(p.up) * Powder.side(p)
		local dir = (out * (0.35 + throw) + p.up * 1.05 + go * math.min(1.1, speed / 40)).Unit
		local x = dir:Cross(if math.abs(dir.Y) > 0.98 then Vector3.xAxis else Vector3.yAxis).Unit
		e.at.WorldCFrame = CFrame.fromMatrix(at + out * 0.5 - go * 0.8, x, dir)
		local more = if plain() then 2 else 1
		e.grain.Rate, e.mist.Rate, e.spark.Rate = 400 * throw * q * more, (46 * throw + 20 * plume) * q * more, (70 * throw + 16 * plume) * q
		e.grain.Acceleration, e.mist.Acceleration, e.spark.Acceleration = Vector3.new(0, -34, 0) + wind * 0.5, Vector3.new(0, -3, 0) + wind, Vector3.new(0, -1.6, 0) + wind * 0.8
		if look.spray ~= w.tint then
			w.tint = look.spray
			local c = ColorSequence.new(look.spray or WHITE)
			e.grain.Color, e.mist.Color, e.spark.Color = c, c, c
		end
	end
end

-- ------------------------------------------------------------------ public
function Effects.init() home() end
function Effects.setField(f: any)
	field = f
	for k in wakes do drop(k) end
	for _, list in { sim.cards, sim.dead } do
		for _, c in list do if c.slot then give(c.slot); c.slot = nil end end
	end
	sim = Powder.new(BUDGET[level].cards, 7)
end

function Effects.setQuality(q: number)
	q = math.clamp(math.floor(q), 1, #BUDGET)
	Weather.setQuality(q)
	if q == level then return end
	level = q
	for k in wakes do drop(k) end
	for _, s in streaks do if s.slot then give(s.slot) end end
	streaks = {}
	sim.cap = BUDGET[q].cards
	while sim.n > sim.cap do
		table.insert(sim.dead, sim.cards[sim.n])
		sim.cards[sim.n] = nil :: any
		sim.n -= 1
	end
end

function Effects.rider(k: any, p: Types.PoseInput, look: Types.Look, isLocal: boolean, dt: number)
	local b = BUDGET[level]
	local d = (p.pos - eye.Position).Magnitude
	local near = if isLocal then 1 else b.others * math.clamp(1.15 - d / 260, 0, 1)
	follow(k, p, look, isLocal, near)
	if isLocal then mine.vel, mine.tint, mine.pos = p.vel, look.spray, p.pos end
	if near > 0.02 and not plain() then Powder.ride(sim, tostring(k), p :: any, look.spray, b.amount * near, dt) end
end

function Effects.burst(pos: Vector3, power: number)
	if power < 0.06 then return end
	if not plain() then Powder.burst(sim, pos, power, mine.vel, mine.tint, BUDGET[level].amount) end
	local w = wakes[0]
	if w and w.emitters then
		w.emitters.spark:Emit(math.floor(24 * power))
		if plain() then w.emitters.grain:Emit(math.floor(120 * power)); w.emitters.mist:Emit(math.floor(26 * power)) end
	end
end

local parts: { BasePart }, frames: { CFrame } = {}, {}
local function drawStreaks(dt: number)
	local n, speed = if plain() then 0 else BUDGET[level].streaks, eyeVel.Magnitude
	local show = math.clamp((speed - 48) / 45, 0, 1)
	while #streaks < n do table.insert(streaks, { x = 0, y = -1e5, z = 0, slot = nil, size = rng:NextNumber(0.03, 0.07) }) end
	if show <= 0 and (not streaks[1] or not streaks[1].slot) then return end
	local dir = if speed > 1 then eyeVel / speed else eye.LookVector
	for _, s in streaks do
		if show <= 0 then
			if s.slot then give(s.slot); s.slot = nil end
			continue
		end
		local pos = Vector3.new(s.x, s.y, s.z) + sim.wind * (0.5 * dt)
		local rel = pos - eye.Position
		if rel:Dot(eye.LookVector) < 1 or rel.Magnitude > 75 then
			local a, r = rng:NextNumber(0, 6.28), rng:NextNumber(4, 19) -- keep the middle of the view clean
			pos = eye.Position + eye.LookVector * rng:NextNumber(24, 70) + eye.RightVector * (math.cos(a) * r) + eye.UpVector * (math.sin(a) * r * 0.6)
			rel = pos - eye.Position
		end
		s.x, s.y, s.z = pos.X, pos.Y, pos.Z
		local slot = s.slot or take(GLOW)
		s.slot = slot
		local z = -rel + dir * rel:Dot(dir)
		if z.Magnitude < 0.1 then continue end
		z = z.Unit
		dress(slot, math.min(9, speed * 0.085), s.size * 2.4, 0.42 * show * math.clamp((70 - rel.Magnitude) / 30, 0, 1), nil)
		table.insert(parts, slot.part)
		table.insert(frames, CFrame.fromMatrix(pos, dir, z:Cross(dir), z) * slot.offset)
	end
end

function Effects.step(dt: number, camCF: CFrame)
	clock += dt
	if lastEye and dt > 0 then
		local v = (camCF.Position - lastEye) / dt
		eyeVel = if v.Magnitude > 400 then Vector3.zero else eyeVel:Lerp(v, 1 - math.exp(-8 * dt))
	end
	eye, lastEye = camCF, camCF.Position
	sim.wind = Weather.wind()
	for k, w in wakes do if clock - w.seen > 1 then drop(k) end end

	table.clear(parts)
	table.clear(frames)
	Powder.step(sim, dt, if field then ground else nil)
	for _, c in sim.dead do
		if c.slot then give(c.slot); c.slot = nil end
	end
	table.clear(sim.dead)
	for _, c in sim.cards do
		local cf, w, h = Powder.frame(c, camCF)
		local slot: Slot = c.slot or take(c.cell)
		c.slot = slot
		local see = if mine.pos then Effects.clearView(camCF.Position, mine.pos, cf.Position, math.max(w, h)) else 1
		dress(slot, w, h, Powder.opacity(c, (cf.Position - camCF.Position).Magnitude) * see, c.tint)
		table.insert(parts, slot.part)
		table.insert(frames, cf * slot.offset)
	end
	drawStreaks(dt)
	if #parts > 0 then workspace:BulkMoveTo(parts, frames, Enum.BulkMoveMode.FireCFrameChanged) end
end

return Effects
