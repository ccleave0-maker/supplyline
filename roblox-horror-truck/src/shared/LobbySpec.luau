--!strict
-- The lobby is a dead gas station, far behind the highway. +Z of Z0 is where you spawn; the squares are in front of the pumps.
local Z0 = 6000
local V = Vector3.new
local pads = {}
for i = 1, 5 do pads[i] = V((i - 3) * 17, 0, Z0 + 4 - math.abs(i - 3) * 2) end
return {
	Z0 = Z0, pads = pads, spawn = V(0, 4, Z0 + 40), face = 0,
	shop = V(0, 0, Z0 - 28), -- the lit counter in front of the station door
	station = CFrame.new(0, 0, Z0 - 42),
	truck = CFrame.new(-46, 0, Z0 - 30) * CFrame.Angles(0, math.rad(-155), 0),
	solids = {
		{ CFrame.new(0, -1, Z0), V(420, 2, 420) },
		{ CFrame.new(0, 10, Z0 + 74), V(200, 24, 2) }, { CFrame.new(0, 10, Z0 - 64), V(200, 24, 2) },
		{ CFrame.new(-84, 10, Z0), V(2, 24, 160) }, { CFrame.new(84, 10, Z0), V(2, 24, 160) },
		{ CFrame.new(0, 6, Z0 - 42), V(27, 12, 17) },
		{ CFrame.new(-46, 6, Z0 - 30) * CFrame.Angles(0, math.rad(-155), 0) * CFrame.new(0, 0, 8), V(10, 12, 66) },
	},
}
