--!strict
local Players, RS, RunService, UIS, StarterGui = game:GetService("Players"), game:GetService("ReplicatedStorage"), game:GetService("RunService"), game:GetService("UserInputService"), game:GetService("StarterGui")
local me = Players.LocalPlayer
local Client = script.Parent
local Hud = require(Client:WaitForChild("Hud"))
Hud.build()
local MeshLib = require(Client.MeshLib)
Hud.line("", nil)
do
	local label = Hud.label(Hud.root(), "", 18, { AnchorPoint = Vector2.new(0.5, 1), Position = UDim2.new(0.5, 0, 1, -40), TextXAlignment = Enum.TextXAlignment.Center, ZIndex = 7, TextColor3 = Hud.DIM })
	MeshLib.load(function(k) label.Text = "Building the night  " .. math.floor(k * 100) .. "%" end)
	label:Destroy()
end

local Shared = RS:WaitForChild("Shared")
local Config, State, Net, Spec, List = require(Shared.Config), require(Shared.State), require(Shared.Net), require(Shared.TruckSpec), require(Shared.ShopList)
local View, WorldView, TruckView, Drive, Creatures, Guns, Interact, LobbyView, Cine, Audio, Mood, Snow, Crash, Store =
	require(Client.View), require(Client.WorldView), require(Client.TruckView), require(Client.Drive), require(Client.Creatures), require(Client.Guns), require(Client.Interact), require(Client.LobbyView), require(Client.Cine), require(Client.Audio), require(Client.Mood), require(Client.Snow), require(Client.Crash), require(Client.Store)

for _, t in { Enum.CoreGuiType.Backpack, Enum.CoreGuiType.Health, Enum.CoreGuiType.EmotesMenu } do pcall(function() StarterGui:SetCoreGuiEnabled(t, false) end) end
Mood.start()
Store.build()
Hud.onScrap = function() Store.show(true, "Scrap") end
Hud.sellsScrap = function() return Store.sells("scrap20") or Store.sells("scrap60") or Store.sells("scrap150") end

local inMatch = false
local stamina = 1
local introDone = false
local hinted = 0

-- phases ---------------------------------------------------------------------------
local function enterLobby()
	inMatch = false
	Cine.stop()
	Audio.silence()
	Crash.clear(); WorldView.stop(); TruckView.stop(); Creatures.stop(); Guns.stop()
	Mood.danger = 0
	Mood.start()
	Hud.show(false)
	Hud.bench(false)
	LobbyView.set(true)
	Drive.setControls(true)
	View.chase, View.cinematic, View.started = false, false, false
	me.CameraMode = Enum.CameraMode.Classic
	workspace.CurrentCamera.CameraType = Enum.CameraType.Custom
	Hud.line("")
	Hud.fade(0, 1.5)
end
local function enterMatch()
	if inMatch then return end
	inMatch = true
	Store.show(false)
	LobbyView.set(false)
	Mood.start()
	Drive.snap(40)
	WorldView.start(State.num("Seed"), math.max(1, State.num("Party")))
	TruckView.start()
	Creatures.start()
	Guns.start()
	me.CameraMode = Enum.CameraMode.LockFirstPerson
	for _ = 1, Config.VIEW_AHEAD + 2 do WorldView.update(0.016) end
	if State.num("Seed") ~= 0 and not introDone then
		introDone = true
		task.spawn(Cine.intro)
	else
		View.started = true
		Hud.show(true)
		Hud.fade(0, 1)
	end
end
local function phase(p: any)
	if p == "lobby" then introDone, hinted = false, 0; enterLobby() elseif p ~= nil then enterMatch() end
end
State.changed("Phase", phase)
State.changed("Paint", function() if inMatch then TruckView.repaint() end end)

-- events ---------------------------------------------------------------------------
local on: { [string]: (...any) -> () } = {}
function on.note(t) if inMatch then Hud.note(t) else Hud.toast(t) end end
function on.launch() Hud.fade(1, 1.2) end
function on.launchfailed() Hud.fade(0, 0.6) end
function on.begin() end
function on.sync(looted, gone)
	for _, k in looted do WorldView.setLooted(k) end
	for _, id in gone do WorldView.smash(id) end
end
function on.hurt(n, why)
	Mood.hurt = math.min(1, 0.35 + n / 50)
	View.kick(0.5 + n / 30)
	if why ~= "maul" then Audio.play("bite", nil, 1, math.clamp(0.6 + n / 30, 0.6, 1.2)) end
end
function on.hit() Hud.hit() end
function on.shot(p, gun, dir) Guns.remoteShot(p, gun, dir) end
function on.loot(stop, index, p, item, n)
	WorldView.setLooted(stop .. ":" .. index)
	Audio.play("pickup", p.Character and p.Character:FindFirstChild("Head"))
	if p == me then Hud.note(if item == "fuel" then "Fuel can. Carry it to the truck." elseif item == "medkit" then "Patched up" else "+" .. n .. " " .. item) end
end
function on.chest(stop, p, n)
	WorldView.openChest(stop)
	if me:GetAttribute("Pass_double") then n *= 2 end
	Audio.play("door_creak", p.Character and p.Character:FindFirstChild("Head"), 1.3)
	Audio.play("upgrade")
	Hud.toast((if p == me then "Secret chest!  +" else p.DisplayName .. " found a secret chest!  +") .. n .. " coins")
end
function on.coins(id)
	Audio.play("pickup")
	for _, s in Config.Supplies do if s.id == id then Hud.toast(s.name .. (if s.keep then ": yours until you use it" else " packed for your next run")) end end
	local style = Config.StyleById[id]
	if style then Hud.toast(style.name .. " is yours") end
end
function on.wear() Audio.play("click") end
function on.bought(key)
	Audio.play("upgrade")
	for _, l in { List.products :: any, List.passes :: any } do for _, it in l do if it.key == key then Hud.toast("Thank you!  " .. it.name) end end end
end
function on.gift(p, n) Audio.play("pickup"); Hud.note((if p == me then "+" else p.DisplayName .. " bought ") .. n .. " scrap" .. (if p == me then "" else " for the truck")) end
function on.revived(p)
	if p == me then Hud.fade(0, 0.8); Hud.line("Not yet.", 1.6, 30); Mood.hurt = 0 else Hud.note(p.DisplayName .. " is back up") end
	Audio.play("riser")
end
function on.back() Hud.fade(0, 1); Hud.line("", 0.1) end
function on.fuel(p) Audio.play("refuel", Spec.fuelPoint); Hud.note(if p == me then "Tank topped up" else p.DisplayName .. " filled the tank") end
function on.craft(p, id)
	local big = Config.RecipeById[id].once and Config.RecipeById[id].cat ~= "You"
	Audio.play(if big then "upgrade" else "craft", Spec.benchPoint)
	if p ~= me and Config.RecipeById[id].once then Hud.note(p.DisplayName .. " built " .. Config.RecipeById[id].name) end
	if p == me and Config.RecipeById[id].gun then -- straight into your hands
		task.spawn(function()
			for _ = 1, 20 do
				local slot = table.find(Guns.owned(), id)
				if slot then return Guns.select(slot) end
				task.wait(0.05) -- the gun list can arrive a moment after this message
			end
		end)
		Hud.note(Config.RecipeById[id].name .. (if Hud.touch then "" else ": keys 1 to 5 switch guns"))
	end
	if id == "flashlight" and p == me then Hud.note(if Hud.touch then "Flashlight: tap Light" else "Flashlight: F") end
	if id == "turret" then Hud.note("The gun is on the open trailer") end
end
function on.reload(p) if p ~= me and p.Character then Audio.play("reload", p.Character:FindFirstChild("Head")) end end
function on.door(which) Audio.play("door_creak", if which == "rear" then Spec.rearDoor.Position else Spec.sideDoor.Position) end
function on.horn() Audio.play("horn", Vector3.new(0, 14, -8), if State.has("airhorn") then 0.72 else 1) end
function on.blast() View.kick(1.6); Hud.note("The horn throws them back") end
function on.swarm(n)
	Audio.play("eye_swarm", Vector3.new(0, 10, 105))
	Audio.play("stinger", nil, 1.15, 0.6)
	Hud.note(if n > 1 then n .. " eyes are chasing the truck" else "Something is chasing the truck")
	if State.has("turret") then Hud.note("Get on the minigun") end
end
function on.zap() TruckView.zap(); Audio.play("zap", Vector3.new(0, 8.5, 42)); View.kick(0.8) end
function on.wreck(id, plow) Crash.launch(id); if plow and View.driving then Hud.note("+1 scrap") end end
function on.distant() Audio.play("sw_distant", workspace.CurrentCamera.CFrame.Position + Vector3.new(math.random(-90, 90), 6, 110)) end
function on.stinger() Audio.play("stinger") end
function on.chase() Audio.play("sw_roar", Vector3.new(0, 10, 190)); Audio.play("stinger", nil, 0.9, 0.7) end
function on.hunt() Audio.play("sw_scream", Vector3.new(math.random(-60, 60), 8, 90), 0.85); Hud.note("Something is running through the trees") end
function on.scream() Audio.play("sw_scream", Creatures.voice()); View.kick(1.1) end
function on.leap() Audio.play("sw_roar", Creatures.voice(), 1.1, 0.7); Audio.play("leap", Creatures.voice()) end
function on.land(spot)
	View.kick(3)
	Mood.hurt = math.max(Mood.hurt, 0.3)
	Audio.play("jump_on", Creatures.voice())
	Audio.play("roof_slam", Creatures.voice(), 0.85)
	Audio.play("stinger", nil, 1.2, 0.8)
	Hud.note(if spot == "hood" then "It is on the hood" elseif spot == "roof" then "It is on the roof" elseif spot == "deck" then "It is on the trailer" else "It is at the back door")
end
function on.broke(what) View.kick(2); Audio.play(if what == "Door" then "metal_tear" else "glass", if what == "Door" then Spec.rearDoor.Position else Creatures.voice()); Hud.note(if what == "Door" then (if Creatures.mode == "away" then "They chewed through the back door" else "It tore the back door open") else "It broke the windshield") end
function on.grab(p)
	Hud.grabbed = p
	Creatures.victim = p
	Audio.play("grab", Creatures.voice())
	Audio.play("sw_scream", Creatures.voice(), 1.15, 0.8)
	if p == me then Audio.play("jumpscare"); View.kick(2.5); Mood.hurt = 0.8; Hud.bench(false) end
end
function on.saved(by, victim)
	Creatures.victim, Hud.grabbed = nil, nil
	Hud.note(if by == victim then (victim and victim.DisplayName or "Someone") .. " broke free" else by.DisplayName .. " shot it off " .. (victim and victim.DisplayName or "them"))
end
function on.maul(p)
	Creatures.victim, Hud.grabbed = nil, nil
	Audio.play("metal_tear", Creatures.voice(), 1.3)
	Hud.note(if p == me then "Half your blood is gone. Next time it finishes this." else p.DisplayName .. " is badly wounded")
end
function on.execute(p) Creatures.victim, Hud.grabbed = nil, nil; Cine.execute(p) end
function on.stagger() Audio.play("sw_scream", Creatures.voice(), 0.8); Hud.note("It fell. Move.") end
function on.boss()
	Audio.play("sw_roar", Vector3.new(0, 10, 90), 0.8)
	View.kick(2.5)
	Hud.line("It has stopped being afraid.", 4, 30)
end
function on.bleeding() Hud.line("It is bleeding out. Hold on.", 4, 30) end
function on.bossdead() Audio.play("sw_scream", Creatures.voice(), 0.6); Audio.play("music_dawn"); View.kick(3); Hud.line("The gate is open. Drive.", 5, 30) end
function on.mobdead(id, kind, n)
	Audio.play(if kind == 4 then "crawler_die" else "eye_die")
	Creatures.kill(id, n)
	if n > 0 then Hud.note("+" .. n .. " scrap"); Audio.play("pickup", nil, 1.1, 0.7) end
end
function on.died(p) if p ~= me then Hud.note(p.DisplayName .. " is dead") end end
function on.taken(p) if p == me then Mood.hurt = 1; Hud.line("The dark took you.", 3) end end
function on.milestone(m, n) Hud.note(math.floor(m / Config.MILESTONES * 100) .. "% of the road" .. (if n > 0 then ". The dead are back." else "")) end
function on.wiped() Hud.fade(1, 3); Hud.line("The road keeps what it takes.", 6, 30) end
function on.restart(s)
	Drive.snap(s)
	Crash.clear()
	Hud.fade(0, 2)
	Hud.line("Again.", 2.5, 30)
end
function on.won() task.spawn(Cine.won) end
Net.Fx.OnClientEvent:Connect(function(name, ...)
	local f = on[name]
	if f and (inMatch or name == "note" or name == "coins" or name == "wear" or name == "bought" or string.find(name, "launch")) then f(...) end
end)

-- input ----------------------------------------------------------------------------
local K = Enum.KeyCode
local highOn = false
local function trigger(down: boolean)
	Guns.firing = down
	if down and me:GetAttribute("Grabbed") then Net.Action:FireServer("struggle") end
end
local function toggleHigh() highOn = not highOn; Net.Action:FireServer("high", highOn); Audio.play("click") end
UIS.InputBegan:Connect(function(i, gp)
	if not inMatch then return end
	local k, t = i.KeyCode, i.UserInputType
	if t == Enum.UserInputType.MouseButton1 and not gp then trigger(true) end
	if gp and t == Enum.UserInputType.Keyboard and UIS:GetFocusedTextBox() then return end
	if k == K.E or k == K.ButtonX then
		if me:GetAttribute("Grabbed") then Net.Action:FireServer("struggle") elseif Store.open then Store.show(false) elseif Hud.benchOpen then Hud.bench(false) else Interact.press(true) end
	elseif k == K.ButtonR2 and not View.driving then trigger(true)
	elseif k == K.R or k == K.ButtonB then if not View.driving then Guns.reload() end
	elseif k == K.F or k == K.DPadUp then Guns.torch()
	elseif k == K.Q or k == K.ButtonR1 then Guns.cycle(1)
	elseif k == K.V or k == K.ButtonY then View.chase = not View.chase
	elseif k == K.H or k == K.ButtonL3 then if View.driving then Net.Action:FireServer("horn") end
	elseif k == K.L or k == K.DPadDown then if View.driving then toggleHigh() end
	elseif k == K.C or k == K.ButtonL1 then Drive.lookBack = true
	elseif k == K.G then Net.Action:FireServer("drop")
	elseif k.Value >= K.One.Value and k.Value <= K.Five.Value then Guns.select(k.Value - K.One.Value + 1) end
end)
UIS.InputEnded:Connect(function(i)
	local k = i.KeyCode
	if i.UserInputType == Enum.UserInputType.MouseButton1 or k == K.ButtonR2 then trigger(false) end
	if k == K.E or k == K.ButtonX then Interact.press(false) end
	if k == K.C or k == K.ButtonL1 then Drive.lookBack = false end
end)
for id, f in {
	fire = trigger, reload = function(d) if d then Guns.reload() end end, swap = function(d) if d then Guns.cycle(1) end end, torch = function(d) if d then Guns.torch() end end,
	view = function(d) if d then View.chase = not View.chase end end, horn = function(d) if d then Net.Action:FireServer("horn") end end,
	high = function(d) if d then toggleHigh() end end, back = function(d) Drive.lookBack = d end,
} :: { [string]: (boolean) -> () } do
	local b = Hud.buttons[id]
	b.InputBegan:Connect(function(i) if i.UserInputType == Enum.UserInputType.Touch then f(true) end end)
	b.InputEnded:Connect(function(i) if i.UserInputType == Enum.UserInputType.Touch then f(false) end end)
end

-- frame ----------------------------------------------------------------------------
RunService:BindToRenderStep("World", Enum.RenderPriority.Input.Value + 5, function(dt)
	dt = math.min(dt, 0.1)
	Store.step(inMatch)
	if not inMatch then Snow.step(dt, false); return LobbyView.step() end
	Drive.step(dt)
	WorldView.update(dt)
	Crash.step(dt)
	TruckView.step(dt)
	Creatures.step(dt)
	Snow.step(dt, true)
	-- legs
	local c = me.Character
	local h = c and c:FindFirstChildOfClass("Humanoid")
	if h then
		local moving = h.MoveDirection.Magnitude
		local want = UIS:IsKeyDown(K.LeftShift) or UIS:IsGamepadButtonDown(Enum.UserInputType.Gamepad1, K.ButtonL2) or (Hud.touch and moving > 0.96)
		local sprint = want and moving > 0.1 and stamina > 0 and h.SeatPart == nil and not me:GetAttribute("Can")
		stamina = math.clamp(stamina + (if sprint then -dt / (Config.Player.stamina * (if me:GetAttribute("Boots") then 2.2 else 1)) else dt / 9), if want and stamina <= 0 then 0 else -0.02, 1)
		h.WalkSpeed = if me:GetAttribute("Can") then 12 elseif sprint then Config.Player.sprint * (if me:GetAttribute("Boots") then 1.18 else 1) else Config.Player.walk
	end
end)

local spectate, risen = 0, false
local ONTRUCK = { leap = true, rear = true, hood = true, roof = true, deck = true, inside = true, grab = true, eat = true }
RunService:BindToRenderStep("Hands", Enum.RenderPriority.Camera.Value + 2, function(dt)
	Audio.step(dt)
	-- snow underfoot, wind outside, less of it behind steel or walls
	local c0 = me.Character
	local h0, r0 = c0 and c0:FindFirstChildOfClass("Humanoid"), c0 and c0:FindFirstChild("HumanoidRootPart") :: BasePart?
	local out = r0 ~= nil and not (inMatch and Spec.aboard(r0.Position, State.has("trailer")))
	local pace = if h0 and h0.SeatPart == nil then h0.MoveDirection.Magnitude * h0.WalkSpeed else 0
	Audio.loop("snow_steps", if out and pace > 1 and h0 and h0.FloorMaterial ~= Enum.Material.Air then 1 else 0, 0.75 + pace / 60)
	Audio.loop("wind", if out then 1 else 0.35, if out then 1 else 0.8)
	Mood.step(dt)
	if not inMatch then
		Audio.loop("music_lobby", 1)
		return
	end
	Audio.loop("music_lobby", 0)
	local cam = workspace.CurrentCamera
	if me:GetAttribute("Grabbed") and not View.cinematic and Creatures.mode == "grab" then
		-- eye to eye with it: the hand holds you right in front of the skull
		local face, chest = Creatures.skull().Position, Creatures.root.Position
		local out = cam.CFrame.Position - chest
		out = Vector3.new(out.X, 0, out.Z)
		out = if out.Magnitude > 0.5 then out.Unit else Creatures.root.LookVector
		local n = os.clock() * 9
		out = (out + Vector3.new(-out.Z, 0, out.X) * 0.55).Unit -- a little to the side, and close: on the deck there is a wall right behind you
		local at = face + out * 3.7 + Vector3.new(0, -0.5 + math.noise(n, 5) * 0.4, 0)
		cam.CFrame = CFrame.lookAt(at, face + Vector3.new(0, 0.3, 0)) * CFrame.Angles(math.noise(n) * 0.07, math.noise(n, 3) * 0.07, math.noise(n, 7) * 0.12)
		Creatures.face(true, at + Vector3.new(0, 1.6, 0) + out * 0.4)
	else
		Creatures.face(false)
	end
	-- the dead ride along with the living
	local dead = me:GetAttribute("Alive") == false
	me.CameraMode = if dead or View.chase and View.driving or View.cinematic then Enum.CameraMode.Classic else Enum.CameraMode.LockFirstPerson
	if dead and not View.cinematic then
		spectate -= dt
		if spectate <= 0 then
			spectate = 1
			for _, p in Players:GetPlayers() do
				local h = p.Character and p.Character:FindFirstChildOfClass("Humanoid")
				if p ~= me and p:GetAttribute("Alive") and h then cam.CameraSubject = h; break end
			end
		end
	end
	Guns.step(dt)
	Interact.step(dt)
	Hud.step(dt, stamina)
	-- dread
	local m = Creatures.mode
	local active = m ~= "away" and m ~= "stand" and m ~= "cross" and m ~= "dead"
	local close = math.clamp(1 - Creatures.near / 90, 0, 1)
	Mood.danger += ((if active then math.max(0.35, close) else 0) - Mood.danger) * math.min(1, dt * 1.6)
	local boss = State.get("BossHP") ~= nil
	-- three steps up: something is out there, a pack is on you, it is on the truck
	local panic = ONTRUCK[m] == true and (not boss or m == "grab")
	local pack = Creatures.pack() and not active and not boss
	Audio.loop("music_panic", if panic then 1 else 0, nil, nil, 9)
	Audio.loop("music_pack", if pack then 1 else 0, nil, nil, 3)
	Audio.loop("music_chase", if active and not boss and not panic then 1 else 0, nil, nil, 5)
	Audio.loop("music_boss", if boss and not panic then 1 else 0, nil, nil, 5)
	Audio.loop("claw", if m == "rear" or m == "hood" or m == "roof" then 1 else 0, nil, Creatures.voice(), 9)
	if m == "chase" and Creatures.near < 75 and not risen then risen = true; Audio.play("riser") elseif m == "away" or ONTRUCK[m] then risen = false end
	local low = if h0 and h0.Health > 0 then math.clamp(1 - h0.Health / 45, 0, 1) else 0
	Audio.loop("heartbeat", math.max(if active then math.clamp(close * 1.4, 0, 1) else 0, low), 0.9 + math.max(close, low) * 0.35)
	local fl = WorldView.flare
	Audio.loop("flare", if fl then math.clamp(1.1 - (fl - cam.CFrame.Position).Magnitude / 45, 0, 1) else 0)
	Audio.loop("night_amb", 1)
	local ahead = WorldView.near(420)
	if ahead and ahead.id <= 3 and ahead.id > hinted and View.started and View.pose.v > 5 and ahead.s > View.pose.s then
		hinted = ahead.id
		Hud.note(if ahead.side > 0 then "Red flares ahead: pull over, get out and loot the house" else "Red flares on the far side: cross over, get out and loot the house")
	end
	local st = WorldView.near(120)
	Audio.loop("house_amb", if st and math.abs(View.pose.v) < 5 then 1 else 0)
	Audio.loop("radio", if View.started and not active and not pack and math.abs(View.pose.v) > 1 then 0.6 else 0)
end)

if MeshLib.blocked then Hud.line("Models are switched off. Studio: File > Experience Settings > Security > Allow Mesh / Image APIs.", nil, 20) end
phase(State.get("Phase"))
