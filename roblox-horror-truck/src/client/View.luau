--!strict
-- What this player's machine believes about the truck right now, shared by every client module.
local RS = game:GetService("ReplicatedStorage")
local Shared = RS:WaitForChild("Shared")
local Road, Config = require(Shared.Road), require(Shared.Config)
local View = {
	pose = { s = 40, lat = Config.Truck.lane, h = 0, v = 0, steer = 0 } :: Road.Pose,
	sway = CFrame.identity,
	driving = false, -- this player holds the wheel
	accel = 0, -- smoothed, for sway and sound
	throttle = 0,
	chase = false, -- outside camera
	started = false,
	cinematic = false,
	shake = 0,
}
View.frame = Road.frame(View.pose)
function View.kick(n: number) View.shake = math.min(3, math.max(View.shake, n)) end
return View
