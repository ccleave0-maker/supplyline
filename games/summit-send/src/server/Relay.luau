--!strict
--!native
-- Takes each rider's state packet, checks it, and hands everybody on a mountain the packets of the others.
local Shared = game:GetService("ReplicatedStorage"):WaitForChild("Shared")
local Packet = require(Shared:WaitForChild("Packet"))

export type Rider = { slot: number, mountain: string?, raw: buffer, pos: Vector3, crash: number, air: boolean, at: number, fresh: boolean }
export type Relay = {
	join: (self: Relay, who: any, slot: number) -> (),
	leave: (self: Relay, who: any) -> (),
	move: (self: Relay, who: any, mountain: string) -> (),
	receive: (self: Relay, who: any, data: any, now: number) -> Rider?,
	batches: (self: Relay, now: number) -> { [string]: { buffer } },
}
local Relay = {}
Relay.__index = Relay
Relay.MAX_PACKET = 900

function Relay.new(): Relay
	return (setmetatable({ riders = {} }, Relay) :: any) :: Relay
end
function Relay.join(self: any, who: any, slot: number)
	self.riders[who] = { slot = slot, mountain = nil, raw = buffer.create(0), pos = Vector3.zero, crash = 0, air = false, at = -math.huge, fresh = false }
end
function Relay.leave(self: any, who: any) self.riders[who] = nil end
function Relay.move(self: any, who: any, mountain: string)
	local r = self.riders[who]
	if r then r.mountain, r.fresh, r.at = mountain, false, -math.huge end
end

function Relay.receive(self: any, who: any, data: any, now: number): Rider?
	local r = self.riders[who]
	if not r or not r.mountain or type(data) ~= "buffer" or buffer.len(data) ~= Packet.SIZE then return nil end
	for o = 0, 8, 4 do
		local v = buffer.readf32(data, o)
		if v ~= v then return nil end
	end
	local x, y, z = buffer.readf32(data, 0), buffer.readf32(data, 4), buffer.readf32(data, 8)
	if math.abs(x) > 2700 or math.abs(z) > 2700 or y < -300 or y > 5200 then return nil end
	local p = Packet.decode(data, 0)
	r.raw, r.pos, r.crash, r.air, r.at, r.fresh = data, p.pos, p.crash, p.air or p.rail, now, true
	return r
end

-- mountain -> packets of repeated [slot u8][length u8][state], each small enough for the unreliable remote
function Relay.batches(self: any, now: number): { [string]: { buffer } }
	local groups: { [string]: { Rider } }, crowd = {}, {} :: { [string]: number }
	for _, r: Rider in self.riders do
		if r.mountain then crowd[r.mountain] = (crowd[r.mountain] or 0) + 1 end
		if r.mountain and r.fresh and now - r.at < 3 then
			local g = groups[r.mountain]
			if g then table.insert(g, r) else groups[r.mountain] = { r } end
		end
		r.fresh = false
	end
	local row, out = Packet.SIZE + 2, {}
	local per = Relay.MAX_PACKET // row
	for id, list in groups do
		if crowd[id] > 1 then -- nobody else there, nothing to send
			out[id] = {}
			for from = 1, #list, per do
				local n = math.min(per, #list - from + 1)
				local b = buffer.create(n * row)
				for i = 0, n - 1 do
					local r = list[from + i]
					buffer.writeu8(b, i * row, r.slot)
					buffer.writeu8(b, i * row + 1, Packet.SIZE)
					buffer.copy(b, i * row + 2, r.raw)
				end
				table.insert(out[id], b)
			end
		end
	end
	return out
end
return Relay
