--!strict
-- Positions in truck space (= workspace: the truck never moves, the world does). -Z is forward, ground is y 0.
local V = Vector3.new
return {
	FLOOR = 4.5,
	seat = CFrame.new(-2.2, 6.5, -8.4), passenger = CFrame.new(2.4, 6.5, -8.4),
	eyes = { Driver = V(-2.2, 10.1, -8.5), Passenger = V(2.4, 10.1, -8.5) }, -- same view for every avatar
	hub = CFrame.new(-2.2, 8.2, -10.7) * CFrame.Angles(-0.5, 0, 0),
	bench = CFrame.new(4.05, 4.5, 11) * CFrame.Angles(0, math.pi, 0), benchPoint = V(2, 7, 11),
	lamps = { V(0, 13.8, 9), V(0, 13.8, 20), V(0, 13.8, 32) },
	dome = V(0, 12.4, -6), hatch = CFrame.new(-5.05, 4.5, 17), hatchTop = CFrame.new(-3.4, 17.4, 19), hatchFoot = CFrame.new(-2.4, 7.6, 17), stove = CFrame.new(-4.1, 4.5, 5),
	-- where the rescued stand guard: on the open deck, or on the roof while there is no deck
	-- level with the gunner or behind, never between the minigun and the road
	deckPosts = { CFrame.new(-3.7, 4.5, 52) * CFrame.Angles(0, math.pi, 0), CFrame.new(3.7, 4.5, 52) * CFrame.Angles(0, math.pi, 0), CFrame.new(-3.7, 4.5, 47) * CFrame.Angles(0, math.pi, 0), CFrame.new(3.7, 4.5, 47) * CFrame.Angles(0, math.pi, 0) },
	roofPosts = { CFrame.new(-3, 14.3, 37) * CFrame.Angles(0, math.pi, 0), CFrame.new(3, 14.3, 37) * CFrame.Angles(0, math.pi, 0), CFrame.new(-3, 14.3, 29) * CFrame.Angles(0, math.pi, 0), CFrame.new(3, 14.3, 29) * CFrame.Angles(0, math.pi, 0) },
	rearDoor = CFrame.new(0, 8.5, 40), rearDoorOpen = CFrame.new(0, 13.2, 36.2) * CFrame.Angles(math.rad(90), 0, 0),
	sideDoor = CFrame.new(5.35, 8.5, 22), sideDoorOpen = CFrame.new(5.6, 8.5, 26), sideStep = CFrame.new(5.35, 4.5, 22),
	sideRamp = CFrame.new(7.9, 2.2, 22) * CFrame.Angles(0, 0, math.rad(-41)), sideRampSize = V(6.6, 0.3, 3.6),
	fuelPoint = V(5.6, 3.2, -8), stash = V(2.4, 5.4, 16),
	open = CFrame.new(0, 0, 41), openEnd = 75, boxEnd = 40,
	turret = CFrame.new(0, 4.5, 58), turretPivot = CFrame.new(0, 8, 58), turretStand = CFrame.new(0, 7.6, 55.6) * CFrame.Angles(0, math.pi, 0),
	axles = { -20.4, -1.4, 3.0, 31.5, 35.8 }, openAxles = { 68, 72.2 }, wheelX = 3.95, wheelR = 1.95,
	spawns = { CFrame.new(-1.5, 7.6, 6), CFrame.new(1, 7.6, 7), CFrame.new(-1.5, 7.6, 14), CFrame.new(1, 7.6, 15), CFrame.new(-1.5, 7.6, 19) },
	headlights = { V(-3.8, 5.6, -24.2), V(3.8, 5.6, -24.2) }, lightbar = CFrame.new(0, 15.8, -9.4),
	sideFloods = { CFrame.new(-5.5, 13.2, 8) * CFrame.Angles(-0.25, math.pi / 2, 0), CFrame.new(5.5, 13.2, 8) * CFrame.Angles(-0.25, -math.pi / 2, 0), CFrame.new(-5.5, 13.2, 32) * CFrame.Angles(-0.25, math.pi / 2, 0), CFrame.new(5.5, 13.2, 32) * CFrame.Angles(-0.25, -math.pi / 2, 0) },
	rearFloods = { CFrame.new(-4, 14.2, 40.4) * CFrame.Angles(0, math.pi, 0) * CFrame.Angles(-0.22, 0, 0), CFrame.new(4, 14.2, 40.4) * CFrame.Angles(0, math.pi, 0) * CFrame.Angles(-0.22, 0, 0) },
	plow = CFrame.new(0, 2.2, -25.4), cage = CFrame.new(0, 10.4, -11.6) * CFrame.Angles(-0.25, 0, 0), shockdoor = CFrame.new(0, 8.5, 40.5) * CFrame.Angles(0, math.pi, 0),
	deckFloods = { CFrame.new(-4.6, 9.6, 74.4) * CFrame.Angles(0, math.pi, 0) * CFrame.Angles(-0.1, 0, 0), CFrame.new(4.6, 9.6, 74.4) * CFrame.Angles(0, math.pi, 0) * CFrame.Angles(-0.1, 0, 0) },
	nose = -25.5, noseHalf = 4.7, plowReach = 5.4, plowHalf = 6.4, -- what hits the cars
	gunShield = CFrame.new(0, 0, 0), magnet = CFrame.new(3.4, 6.2, 41),
	armor = CFrame.new(0, 8.5, 40.4) * CFrame.Angles(0, 0, 0),
	-- where it holds on: root of the creature on the ground plane of whatever it stands on
	clingHood = CFrame.new(0, 5.2, -22.6) * CFrame.Angles(0, math.pi, 0), clingRear = CFrame.new(0, 1.2, 46.6) * CFrame.Angles(0.35, 0, 0),
	-- is a workspace position aboard?
	aboard = function(p: Vector3, trailer: boolean): boolean
		return p.Y > 3 and p.Y < 26 and math.abs(p.X) < 6.2 and p.Z > -26 and p.Z < (if trailer then 76 else 41.5)
	end,
}
