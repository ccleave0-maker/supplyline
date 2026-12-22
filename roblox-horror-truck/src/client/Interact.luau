--!strict
-- One prompt at a time: the closest useful thing you are looking at. E, X or a tap.
local Players, RS = game:GetService("Players"), game:GetService("ReplicatedStorage")
local Shared = RS:WaitForChild("Shared")
local Config, State, Net, Spec, Geo = require(Shared.Config), require(Shared.State), require(Shared.Net), require(Shared.TruckSpec), require(Shared.Geo)
local View, WorldView, Audio, People = require(script.Parent.View), require(script.Parent.WorldView), require(script.Parent.Audio), require(script.Parent.People)
local Interact = { text = nil :: string?, hold = 0, progress = 0, down = false, onBench = nil :: (() -> ())?, quiet = false }
local me = Players.LocalPlayer
type Option = { text: string, hold: number, act: () -> () }
local current: Option? = nil
local used = false
local seated = 0
local NAMES = { fuel = "Take the fuel can", scrap = "Take scrap", ammo = "Take ammo", medkit = "Use the med kit", bandage = "Take bandages", key = "Take the hotel key" }

local function act(...: any) Net.Action:FireServer(...) end

local function find(): Option?
	local c = me.Character
	local h = c and c:FindFirstChildOfClass("Humanoid")
	local r = c and c:FindFirstChild("HumanoidRootPart") :: BasePart?
	if not c or not h or not r or h.Health <= 0 or View.cinematic or me:GetAttribute("Grabbed") then return nil end
	if me:GetAttribute("Turret") then return { text = "Leave the minigun", hold = 0, act = function() act("turret", false) end } end
	if h.SeatPart then
		if math.abs(View.pose.v) > 25 and View.driving then return nil end
		return { text = "Leave the seat", hold = if View.driving then 0.35 else 0, act = function()
			h.Sit = false
			task.wait(0.06)
			c:PivotTo(CFrame.new(0, 7.6, -3.6) * CFrame.Angles(0, math.pi, 0))
		end }
	end
	local cam = workspace.CurrentCamera.CFrame
	local best, score = nil, 0.45
	local function add(at: Vector3, reach: number, text: string, hold: number, f: () -> ())
		local d = (at - r.Position).Magnitude
		if d > reach then return end
		local look = (at - cam.Position).Unit:Dot(cam.LookVector)
		local s = look + (1 - d / reach) * 0.6
		if s > score then best, score = { text = text, hold = hold, act = f }, s end
	end
	local parked = math.abs(View.pose.v) < 1.5
	local aboard = Spec.aboard(r.Position, State.has("trailer"))
	for p, at in People.fallen() do -- a friend on the floor
		if p ~= me then add(at + Vector3.new(0, 1, 0), 9, if State.num("Bandages") > 0 then "Bandage " .. p.DisplayName else "No bandages. Make one at the bench", Config.Bandage.hold, function() act("bandage", p.UserId) end) end
	end
	local onRoof = r.Position.Y > 13 and aboard
	if State.has("hatch") and aboard then
		if onRoof then add(Spec.hatchTop.Position - Vector3.new(0, 2, 0), 11, "Climb down", 0, function() c:PivotTo(Spec.hatchFoot) end)
		else add(Spec.hatch.Position + Vector3.new(0.5, 4, 0), 7, "Climb to the roof", 0, function() c:PivotTo(Spec.hatchTop) end) end
	end
	if aboard and not onRoof then
		if r.Position.Z < 9 then
			local taken = false
			local truck = workspace:FindFirstChild("Truck")
			local seat = truck and truck:FindFirstChild("Driver") :: Seat?
			taken = seat ~= nil and seat.Occupant ~= nil
			if not taken then add(Spec.seat.Position + Vector3.new(0, 1, 0), 13, "Drive", 0, function() act("sit", "drive") end) end
			add(Spec.passenger.Position + Vector3.new(0, 1, 0), 12, "Ride shotgun", 0, function() act("sit", "ride") end)
		end
		add(Spec.benchPoint + Vector3.new(1, 0.5, 0), 9, "Craft", 0, function() if Interact.onBench then Interact.onBench() end end)
		if State.num("Door") > 0 then add(Spec.rearDoor.Position, 9, if State.get("RearOpen") then "Close the rear door" else "Open the rear door", 0, function() act("rear") end) end
		if State.has("turret") then add(Spec.turretPivot.Position, 8, "Man the minigun", 0, function() act("turret", true) end) end
	end
	if parked then
		local open = State.get("SideOpen")
		add(Vector3.new(5.6, 8, 22), if aboard then 8 else 12, if open then "Close the side door" else "Open the side door", 0, function() act("side") end)
	end
	if me:GetAttribute("Can") and aboard then add(Spec.stash + Vector3.new(0, 2, 0), 10, "Stow the fuel can", 0, function() act("stow") end) end
	if me:GetAttribute("Can") or State.num("Cans") > 0 then
		add(Spec.fuelPoint + Vector3.new(1, 1, 0), 11, "Pour the fuel in", 1.6, function() act("pour") end)
	end
	if aboard then return best end
	for _, st in WorldView.nearAll(230) do
		local cf = WorldView.stopCF(st)
		local house = (Geo.houses :: any)[st.kind]
		for k, item in st.loot do
			if not WorldView.looted[st.id .. ":" .. k] then
				local at = house.loot[item.at]
				add(cf * Vector3.new(at[1], at[2] + 0.6, at[3]), Config.Player.reach, (NAMES :: any)[item.item] .. (if item.item == "scrap" and item.n > 1 then " x" .. item.n else ""), 0, function() act("loot", st.id, k) end)
			end
		end
		if st.chest and not WorldView.looted["chest" .. st.id] then
			add(cf * (st.chest.cf.Position + Vector3.new(0, 1, 0)), Config.Player.reach, if st.chest.gold then "Open the golden chest" else "Open the old chest", 1.4, function() act("chest", st.id) end)
		end
		if house.lock and State.get("F_" .. (st.people :: { string })[1]) == nil then
			local at = house.lock
			add(cf * Vector3.new(at[1], at[2], at[3]), 9, if State.get("Key" .. (st.town or 0)) then "Unlock room 6" else "Room 6 is locked. Find the key", if State.get("Key" .. (st.town or 0)) then 1.2 else 0, function() act("unlock", st.id) end)
		end
		if house.pumps and not WorldView.looted["pump" .. st.id] then
			for _, at in house.pumps do add(cf * Vector3.new(at[1], at[2] + 1, at[3]), 10, "Fill the tank", 3, function() act("pump", st.id) end) end
		end
	end
	return best
end

function Interact.press(on: boolean)
	Interact.down = on
	if not on then used = false end
end

function Interact.step(dt: number)
	local o = find()
	-- riding along: the hint goes away after a moment and leaves you the view. The key still works
	seated = if o and (o.text == "Leave the seat" and math.abs(View.pose.v) > 25 or o.text == "Leave the minigun") then seated + dt else 0
	Interact.quiet = seated > 4
	if (o and o.text) ~= (current and current.text) then Interact.progress = 0 end
	current = o
	Interact.text = o and o.text
	Interact.hold = if o then o.hold else 0
	if o and Interact.down and not used then
		Interact.progress += dt
		if Interact.progress >= o.hold then
			used = true
			Interact.progress = 0
			Audio.play("click")
			task.spawn(o.act)
		end
	elseif not Interact.down then
		Interact.progress = 0
	end
end
return Interact
