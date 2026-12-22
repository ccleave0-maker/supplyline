--!strict
-- Token buckets, one per player and remote.
export type Rate = { allow: (self: Rate, who: any, name: string, now: number) -> boolean, forget: (self: Rate, who: any) -> () }
local Rate = {}
Rate.__index = Rate
-- { per second, burst }
Rate.limits = {
	State = { 26, 40 }, Travel = { 0.34, 3 }, Buy = { 3, 6 }, Equip = { 5, 10 }, Upgrade = { 3, 6 }, Unlock = { 1, 3 },
	RunStart = { 1, 4 }, RunFinish = { 0.5, 3 }, RunCancel = { 1, 4 }, Trick = { 3, 8 }, Flake = { 4, 8 }, Ready = { 0.2, 2 },
} :: { [string]: { number } }

function Rate.new(): Rate
	return (setmetatable({ rows = {} }, Rate) :: any) :: Rate
end
function Rate.allow(self: any, who: any, name: string, now: number): boolean
	local limit = Rate.limits[name] or { 1, 2 }
	local row = self.rows[who]
	if not row then
		row = {}
		self.rows[who] = row
	end
	local b = row[name]
	if not b then
		b = { left = limit[2], at = now }
		row[name] = b
	end
	b.left = math.min(limit[2], b.left + (now - b.at) * limit[1])
	b.at = now
	if b.left < 1 then return false end
	b.left -= 1
	return true
end
function Rate.forget(self: any, who: any) self.rows[who] = nil end
return Rate
