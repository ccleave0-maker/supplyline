--!strict
-- Driving and the camera. The driver's machine runs the truck physics and reports it; everyone else follows smoothly.
local Players, RS, UIS, RunService = game:GetService("Players"), game:GetService("ReplicatedStorage"), game:GetService("UserInputService"), game:GetService("RunService")
local Shared = RS:WaitForChild("Shared")
local Config, Road, State, Net, Spec = require(Shared.Config), require(Shared.Road), require(Shared.State), require(Shared.Net), require(Shared.TruckSpec)
local View, WorldView, Audio = require(script.Parent.View), require(script.Parent.WorldView), require(script.Parent.Audio)
local Drive = { lookBack = false }
local me = Players.LocalPlayer
local cam = workspace.CurrentCamera
local T = Config.Truck

local controls: any
local function move(): Vector3
	if not controls then
		pcall(function() controls = (require :: any)(me:WaitForChild("PlayerScripts"):WaitForChild("PlayerModule", 5)):GetControls() end)
	end
	return if controls then controls:GetMoveVector() else Vector3.zero
end
function Drive.setControls(on: boolean) if controls or move() then pcall(function() if on then controls:Enable() else controls:Disable() end end) end end

local net = { s = 40, lat = T.lane, h = 0, v = 0, steer = 0, at = 0 }
Net.Pose.OnClientEvent:Connect(function(s, lat, h, v, steer)
	net.s, net.lat, net.h, net.v, net.steer, net.at = s, lat, h, v, steer, os.clock()
end)
function Drive.snap(s: number?)
	if s then net.s, net.lat, net.h, net.v, net.steer = s, T.lane, 0, 0, 0 end
	for _, k in { "s", "lat", "h", "v", "steer" } do (View.pose :: any)[k] = (net :: any)[k] end
end

local send, steerIn, lastV, roll, pitch, clock = 0, 0, 0, 0, 0, 0
local braking = false
function Drive.step(dt: number)
	clock += dt
	local c = me.Character
	local h = c and c:FindFirstChildOfClass("Humanoid")
	local seat = h and h.SeatPart
	local was = View.driving
	View.driving = seat ~= nil and seat.Name == "Driver" and not me:GetAttribute("Grabbed")
	local pose = View.pose
	if h then h:SetStateEnabled(Enum.HumanoidStateType.Jumping, seat == nil) end
	if View.driving then
		if not was then Drive.snap() end
		local m = move()
		local throttle = -m.Z
		if UIS:IsGamepadButtonDown(Enum.UserInputType.Gamepad1, Enum.KeyCode.ButtonR2) then throttle = 1
		elseif UIS:IsGamepadButtonDown(Enum.UserInputType.Gamepad1, Enum.KeyCode.ButtonL2) then throttle = -1 end
		if UIS.TouchEnabled and not UIS.KeyboardEnabled then throttle = if math.abs(throttle) < 0.25 then 0 else math.clamp(throttle * 1.25, -1, 1) end
		local hand = UIS:IsKeyDown(Enum.KeyCode.Space) or UIS:IsGamepadButtonDown(Enum.UserInputType.Gamepad1, Enum.KeyCode.ButtonB)
		-- keyboard steering ramps in and out, so taps nudge and holds turn
		steerIn += math.clamp(m.X - steerIn, -dt * 3.4, dt * 3.4)
		View.throttle = throttle
		local cap = if State.get("Gate") then Config.ROUTE + 700 else Config.ROUTE - 70
		Road.drive(pose, throttle, steerIn, dt, State.num("Fuel") > 0, hand, cap)
		local stopping = (hand or throttle < -0.1) and pose.v > 12
		if braking and not stopping and pose.v < 14 then Audio.play("air_brake") end
		braking = stopping
		for _, w in WorldView.wrecks do
			if not WorldView.gone[w.id] and math.abs(w.s - pose.s - 14) < 18 and math.abs(w.lat - pose.lat) < 7.4 and pose.v > 4 then
				local ram = State.has("rambar")
				View.kick(if ram then 1 else 2.4)
				pose.v *= if ram then 0.93 else 0.4
				WorldView.smash(w.id)
				Audio.play("roof_slam", nil, 0.85)
				Net.Drive:FireServer("wreck", w.id)
			end
		end
		send += dt
		if send > 1 / 20 then
			send = 0
			Net.Pose:FireServer(pose.s, pose.lat, pose.h, pose.v, pose.steer)
		end
		net.s, net.lat, net.h, net.v, net.steer = pose.s, pose.lat, pose.h, pose.v, pose.steer
	else
		View.throttle = if net.v > pose.v + 0.3 then 0.8 else 0.3 * math.sign(net.v)
		-- run the last known motion forward, then ease onto it
		local age = math.min(os.clock() - net.at, 0.35)
		local target = net.s + net.v * age
		local err = target - pose.s
		if math.abs(err) > 70 then pose.s = target else pose.s += net.v * dt + (err - net.v * dt * 0) * math.min(1, dt * 5) end
		if net.v == 0 and math.abs(err) < 0.02 then pose.s = net.s end
		local k = math.min(1, dt * 8)
		pose.lat += (net.lat - pose.lat) * k
		pose.h += (net.h - pose.h) * k
		pose.v += (net.v - pose.v) * k
		pose.steer += (net.steer - pose.steer) * k
		if math.abs(pose.v) < 0.02 and net.v == 0 then pose.v = 0; pose.lat = net.lat; pose.h = net.h end
	end
	-- weight: the world tips a little against the truck in corners, on the brakes and over rough ground
	local a = (pose.v - lastV) / math.max(dt, 1e-3)
	lastV = pose.v
	View.accel += (math.clamp(a, -32, 14) - View.accel) * math.min(1, dt * 4)
	local yawRate = pose.v / T.wheelbase * math.tan(pose.steer)
	local rough = if math.abs(pose.lat) > T.laneHalf then 1 else 0.16
	local sp = math.clamp(math.abs(pose.v) / 60, 0, 1.2)
	local wantRoll = math.clamp(yawRate * pose.v * 0.0011, -0.035, 0.035) + math.noise(pose.s / 23, 1.3) * 0.02 * rough * sp
	local wantPitch = View.accel * 0.00075 + math.noise(pose.s / 17, 7.7) * 0.014 * rough * sp
	local k = math.min(1, dt * 5)
	roll += (wantRoll - roll) * k
	pitch += (wantPitch - pitch) * k
	if math.abs(pose.v) < 0.05 and math.abs(roll) + math.abs(pitch) < 2e-4 then roll, pitch = 0, 0 end
	View.sway = CFrame.Angles(pitch, 0, roll)
end

-- camera -----------------------------------------------------------------------
local chaseYaw, chasePitch = 0, 0.16
UIS.InputChanged:Connect(function(i, gp)
	if gp or not (View.chase and View.driving) then return end
	if i.UserInputType == Enum.UserInputType.MouseMovement or i.UserInputType == Enum.UserInputType.Touch then
		chaseYaw -= i.Delta.X * 0.0035
		chasePitch = math.clamp(chasePitch + i.Delta.Y * 0.0025, -0.05, 0.9)
	end
end)

local owned = false
local fov = 70
RunService:BindToRenderStep("TruckCamera", Enum.RenderPriority.Camera.Value + 1, function(dt)
	cam = workspace.CurrentCamera
	if View.cinematic then owned = true; return end
	local chase = View.chase and View.driving
	local v = math.abs(View.pose.v)
	if chase then
		owned = true
		cam.CameraType = Enum.CameraType.Scriptable
		if math.abs(View.pose.v) > 10 then chaseYaw *= 1 - math.min(1, dt * 0.35) end
		local back = Spec.boxEnd / 2 + (if State.has("trailer") then 74 else 48)
		local focus = Vector3.new(0, 11, 4)
		local yaw = chaseYaw + (if Drive.lookBack then math.pi else 0) + View.pose.steer * 0.35
		cam.CFrame = CFrame.new(focus) * CFrame.Angles(0, yaw, 0) * CFrame.Angles(-chasePitch, 0, 0) * CFrame.new(0, 3, back)
	elseif owned then
		owned = false
		cam.CameraType = Enum.CameraType.Custom
		local c = me.Character
		cam.CameraSubject = c and c:FindFirstChildOfClass("Humanoid") or cam.CameraSubject
	end
	local h = me.Character and me.Character:FindFirstChildOfClass("Humanoid")
	local eye = h and h.SeatPart and (Spec.eyes :: any)[h.SeatPart.Name]
	if eye and not chase and not me:GetAttribute("Grabbed") then cam.CFrame = cam.CFrame.Rotation + eye end
	if View.driving and Drive.lookBack and not chase then cam.CFrame *= CFrame.Angles(0, math.pi, 0) end
	-- engine buzz, road and impacts
	View.shake = math.max(0, View.shake - dt * 2.4)
	local rough = if math.abs(View.pose.lat) > T.laneHalf then 0.016 else 0.0035
	local c = me.Character
	local root = c and c:FindFirstChild("HumanoidRootPart") :: BasePart?
	local aboard = root and Spec.aboard(root.Position, State.has("trailer"))
	local amp = (if aboard then rough * math.clamp(v / 50, 0, 1) else 0) + View.shake * View.shake * 0.03
	if amp > 0 then
		local t = os.clock() * 17
		cam.CFrame *= CFrame.Angles(math.noise(t, 0.5) * amp, math.noise(t, 9.1) * amp, math.noise(t, 4.7) * amp * 0.8)
	end
	fov += ((if chase then 64 else 72) + (if View.driving then v * 0.09 else 0) - fov) * math.min(1, dt * 3)
	cam.FieldOfView = fov
end)

return Drive
