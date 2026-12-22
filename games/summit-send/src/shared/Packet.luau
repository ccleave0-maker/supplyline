--!strict
--!native
-- One rider in 36 bytes: position, velocity, gear angles, body lean and flags.
local Types = require(script.Parent.Types)
type PoseInput = Types.PoseInput

local Packet = { SIZE = 36 }
local TAU = 2 * math.pi
local clamp, floor = math.clamp, math.floor
local function s8(b: buffer, o: number, v: number) buffer.writei8(b, o, floor(clamp(v, -1, 1) * 127 + 0.5)) end
local function u8(b: buffer, o: number, v: number) buffer.writeu8(b, o, floor(clamp(v, 0, 1) * 255 + 0.5)) end
local function ang(b: buffer, o: number, v: number) buffer.writeu16(b, o, floor((v % TAU) / TAU * 65536 + 0.5) % 65536) end
local function fin(v: number): number return if v == v and v < 1e5 and v > -1e5 then v else 0 end

function Packet.write(b: buffer, o: number, p: PoseInput)
	buffer.writef32(b, o, fin(p.pos.X)); buffer.writef32(b, o + 4, fin(p.pos.Y)); buffer.writef32(b, o + 8, fin(p.pos.Z))
	buffer.writei16(b, o + 12, clamp(floor(fin(p.vel.X) * 100), -32767, 32767))
	buffer.writei16(b, o + 14, clamp(floor(fin(p.vel.Y) * 100), -32767, 32767))
	buffer.writei16(b, o + 16, clamp(floor(fin(p.vel.Z) * 100), -32767, 32767))
	ang(b, o + 18, fin(p.yaw)); ang(b, o + 20, fin(p.pitch))
	s8(b, o + 22, p.up.X); s8(b, o + 23, p.up.Z)
	s8(b, o + 24, fin(p.roll) / math.pi); s8(b, o + 25, p.edge)
	u8(b, o + 26, p.crouch); u8(b, o + 27, p.tuck); u8(b, o + 28, p.brake); u8(b, o + 29, p.crash); u8(b, o + 30, p.spray)
	buffer.writei8(b, o + 31, clamp(floor(fin(p.slip) * 1.5), -127, 127))
	buffer.writeu16(b, o + 32, floor(fin(p.time) * 256) % 65536)
	buffer.writeu8(b, o + 34, (if p.kind == "board" then 1 else 0) + (if p.air then 2 else 0) + (if p.rail then 4 else 0) + (if p.switch then 8 else 0) + bit32.lshift(clamp(p.surface, 0, 3), 4))
	buffer.writeu8(b, o + 35, clamp(p.grab, 0, 15))
end
function Packet.encode(p: PoseInput): buffer
	local b = buffer.create(Packet.SIZE)
	Packet.write(b, 0, p)
	return b
end
function Packet.decode(b: buffer, offset: number?): (PoseInput, number)
	local o = offset or 0
	local ux, uz = buffer.readi8(b, o + 22) / 127, buffer.readi8(b, o + 23) / 127
	local flags = buffer.readu8(b, o + 34)
	local pitch = buffer.readu16(b, o + 20) / 65536 * TAU
	return {
		kind = (if bit32.btest(flags, 1) then "board" else "ski") :: Types.Kind,
		pos = Vector3.new(fin(buffer.readf32(b, o)), fin(buffer.readf32(b, o + 4)), fin(buffer.readf32(b, o + 8))),
		vel = Vector3.new(buffer.readi16(b, o + 12), buffer.readi16(b, o + 14), buffer.readi16(b, o + 16)) / 100,
		yaw = buffer.readu16(b, o + 18) / 65536 * TAU,
		up = Vector3.new(ux, math.sqrt(math.max(0.01, 1 - ux * ux - uz * uz)), uz).Unit,
		pitch = if pitch > math.pi then pitch - TAU else pitch,
		roll = buffer.readi8(b, o + 24) / 127 * math.pi,
		edge = buffer.readi8(b, o + 25) / 127,
		crouch = buffer.readu8(b, o + 26) / 255,
		tuck = buffer.readu8(b, o + 27) / 255,
		brake = buffer.readu8(b, o + 28) / 255,
		grab = buffer.readu8(b, o + 35),
		air = bit32.btest(flags, 2),
		rail = bit32.btest(flags, 4),
		switch = bit32.btest(flags, 8),
		crash = buffer.readu8(b, o + 29) / 255,
		slip = buffer.readi8(b, o + 31) / 1.5,
		spray = buffer.readu8(b, o + 30) / 255,
		surface = bit32.band(bit32.rshift(flags, 4), 3),
		time = buffer.readu16(b, o + 32) / 256,
	}, o + Packet.SIZE
end

return Packet
