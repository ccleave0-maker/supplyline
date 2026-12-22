-- lobby -> squares -> match, every action once, both players
local E = require("./engine")
local rbx = E.rbx
local V, CF = rbx.Vector3.new, rbx.CFrame.new
E.startServer()
local a, A = E.addPlayer("Ana")
local b, B = E.addPlayer("Ben")
local function run(sec, f) local t = E.now + sec; while E.now < t do E.step(1 / 20); if f then f() end end end
local RS = E.server.svc("ReplicatedStorage")
local State, Skin, World, Mobs, Match, Config = E.server.require(RS.Shared.State), nil, nil, nil, nil, E.server.require(RS.Shared.Config)
local srv = E.server.svc("ServerScriptService").Server
local Swarm = E.server.require(srv.Swarm)
Skin, World, Mobs, Match = E.server.require(srv.Skin), E.server.require(srv.World), E.server.require(srv.Mobs), E.server.require(srv.Match)
local Net = E.server.require(RS.Shared.Net)
local function act(p, ...) E.realm = p; Net.Action:FireServer(...); E.realm = nil end
local function hrp(p) return p.Character:FindFirstChild("HumanoidRootPart") end
local pass, fail = 0, 0
local function check(name, ok, extra) if ok then pass += 1 else fail += 1; print("FAIL", name, extra) end end

run(1)
check("lobby phase", State.get("Phase") == "lobby")
check("lobby spawn", hrp(a).Position.Z > 5900)
-- square 3: Ana hosts, friends only, 2 players
hrp(a).CFrame = CF(0, 3, 6004)
run(1)
E.friends = false
E.realm = a; Net.Party:FireServer("open", "friends", 2); E.realm = nil
run(0.5)
hrp(b).CFrame = CF(1, 3, 6004)
run(1)
check("stranger refused", not string.find(State.get("Pad3"), "Ben"), State.get("Pad3"))
E.friends = true
run(4)
check("friend joined", string.find(State.get("Pad3"), "Ben") ~= nil, State.get("Pad3"))
run(26)
check("match began", State.get("Phase") == "drive", State.get("Phase"))
check("spawned in the trailer", hrp(a).Position.Z < 30 and hrp(a).Position.Z > 0, hrp(a).Position)
run(14)
local View = A.require(a.PlayerScripts.Client.View)
check("intro done", not View.cinematic and View.started)
-- craft the flashlight with 2 of 4 scrap
hrp(a).CFrame = CF(2, 7.6, 11)
act(a, "craft", "flashlight"); run(0.3)
check("flashlight", a:GetAttribute("Light") == true and State.get("Scrap") == 2, State.get("Scrap"))
State.set("Scrap", 900)
for _, r in Config.Recipes do act(a, "craft", r.id); run(0.25); if r.id == "shotgun" then check("crafted gun is in your hands", E.clients[a].require(a.PlayerScripts.Client.Guns).gun == "shotgun") end end
for _, r in Config.Recipes do if r.once then check("built " .. r.id, State.has(r.id)) end end
check("guns", a:GetAttribute("Guns") == "pistol,shotgun,flaregun,rifle,smg", a:GetAttribute("Guns"))
for _, r in Config.Recipes do if r.personal and r.id ~= "flashlight" then check("wearing " .. r.id, a:GetAttribute(r.id) == true and b:GetAttribute(r.id) == nil) end end
do -- every recipe sits on exactly one bench tab, and the tabs switch
	local Hud = A.require(a.PlayerScripts.Client.Hud)
	Hud.bench(true); run(0.2)
	local n = 0
	for _, r in Config.Recipes do if table.find(Config.Tabs, r.cat) then n += 1 end; check("affordable " .. r.id, r.cost <= 25) end
	check("bench tabs", n == #Config.Recipes and Hud.benchOpen, n)
	check("plow costs 25", Config.RecipeById.plow.cost == 25)
	Hud.bench(false)
end
-- take the wheel through the real prompt
hrp(a).CFrame = CF(-1, 7.6, -5); A.cam.CFrame = rbx.CFrame.lookAt(V(-1, 9, -4), V(-2.2, 7.5, -8.4))
run(0.3); E.key(a, "E", true); run(0.2); E.key(a, "E", false); run(0.3)
check("driving", View.driving)
A.move = V(0, 0, -1); run(12)
check("moving", World.pose.v > 40 and World.pose.s > 300, World.pose.v)
local VB = B.require(b.PlayerScripts.Client.View)
check("passenger sees the same truck", math.abs(VB.pose.s - View.pose.s) < 12, VB.pose.s - View.pose.s)
-- a pack hunts the truck: it comes from behind, follows at speed, the minigun kills it, scrap drops in
do
	local lo, hi = 1e9, 0
	for _ = 1, 300 do Swarm.reset(); lo, hi = math.min(lo, Swarm.timer), math.max(hi, Swarm.timer) end
	check("every 2 to 5 minutes", lo >= 120 and hi <= 300 and hi - lo > 100, lo .. " " .. hi)
	Skin.away(); Skin.timer = 900; Swarm.timer = 0; run(0.3)
	check("pack appears behind", #Swarm.list >= 2 and Swarm.list[1].p.Z > 150, #Swarm.list)
	hrp(b).CFrame = CF(0, 7.6, 55); run(0.2); act(b, "turret", true); run(0.4)
	check("on the minigun", b:GetAttribute("Turret") == true)
	run(4)
	local near = 1e9; for _, e in Swarm.list do near = math.min(near, (e.p - hrp(b).Position).Magnitude) end
	check("they keep up with a moving truck", near < 60 and World.pose.v > 25, near)
	local C = B.require(b.PlayerScripts.Client.Creatures)
	local seen = 0; for _, t in C.targets() do if t.id >= 100 then seen += 1 end end
	check("client draws them", seen == #Swarm.list, seen)
	local scrap, n = State.get("Scrap"), #Swarm.list
	local pay = 0; for _, e in Swarm.list do pay += Swarm.drop(e.kind) end
	State.set("Ammo", 300)
	local cars = 0; for _ in World.gone do cars += 1 end
	run(24, function()
		local t; for _, q in C.targets() do if q.id >= 100 then t = q; break end end
		if t then B.cam.CFrame = rbx.CFrame.lookAt(hrp(b).Position + V(0, 1.5, 0), t.at) end
		E.mouse(b, t ~= nil)
	end)
	E.mouse(b, false)
	local more = 0; for _ in World.gone do more += 1 end
	check("minigun clears the pack", #Swarm.list == 0, #Swarm.list)
	check("they drop scrap", State.get("Scrap") == scrap + pay + (more - cars), State.get("Scrap") - scrap .. " for " .. n .. ", owed " .. pay)
	check("the next one is minutes away", Swarm.timer > 90, Swarm.timer)
	Swarm.spawn(2); State.set("Up_turret", true); act(a, "horn"); run(0.2)
	local out = 0; for _, e in Swarm.list do out = math.max(out, e.v.Z) end
	check("blast horn throws them back", out > 5, out)
	Swarm.list = {}
	-- left alone they chew through the door; the vest and the gunner's armor soften bites
	act(b, "turret", false); hrp(b).CFrame = CF(1, 7.6, 14); State.set("Up_shock", nil); State.set("Door", 3); Swarm.spawn(4)
	for i, e in Swarm.list do e.p = V(i, 9, 60) end
	local by = E.now + 14; while State.get("Door") > 0 and E.now < by do E.step(0.05) end; check("a neglected pack breaks the door", State.get("Door") == 0, State.get("Door"))
	local h = b.Character:FindFirstChildOfClass("Humanoid"); local soon = E.now + 6; while h.Health == 100 and E.now < soon do E.step(0.05) end; check("and comes inside", h.Health < 100, h.Health)
	h.Health = 100; Swarm.list = {}; State.set("Door", 100); State.set("Up_shock", true); run(0.3)
	-- the clock: day 1 starts in the sun, then dusk, a black night and the next sunrise
	local Day, D = E.server.require(RS.Shared.Day), Config.Day
	check("starts on day 1", Day.now().n == 1 and Day.now().light == 1 and not Day.now().night)
	local was, order = Day.read(0), ""
	for t = 0, 2 * D.length do
		local q = Day.read(t)
		if q.night ~= was.night or q.n ~= was.n then order ..= (if q.night then "N" else "D") .. q.n .. " " end
		if math.abs(q.light - was.light) > 0.05 then order ..= "jump@" .. t end
		was = q
	end
	check("day, night, day", order == "N1 D1 D2 N2 D2 D3 " or order == "N1 D2 N2 D3 ", order)
	check("twelve minutes", D.length == 720 and D.day + D.dusk + D.night + D.dawn == D.length)
	local L = A.svc("Lighting")
	Day.start(100); run(0.3); check("daylight", L.Brightness > 1.5 and L.ClockTime > 7 and L.ClockTime < 17, L.ClockTime)
	Day.start(D.day + D.dusk + 60); run(0.3); check("the night is black", L.Brightness == 0 and L.FogColor.R == 0, L.Brightness)
	-- the big one owns the night only
	Skin.away(); run(0.2); Skin.timer = 0; run(1); check("hunts at night", Skin.mode ~= "away", Skin.mode)
	Day.start(100); run(9); check("runs from the sun", Skin.mode == "away", Skin.mode)
	Skin.timer = 0; run(4); check("sleeps by day", Skin.mode == "away", Skin.mode)
	local Snowless = 0; for _, q in E.workspace:GetChildren() do if q.Name == "Night" then Snowless += 1 end end
	check("sky shell", Snowless > 5, Snowless)
end
hrp(b).CFrame = CF(1, 7.6, 14)
E.key(a, "V", true); run(1); E.key(a, "V", true); E.key(a, "H", true); E.key(a, "L", true); E.key(a, "C", true); run(0.5); E.key(a, "C", false)
-- park at the first stop
local st = World.stops[1]
World.pose.s = st.s; View.pose.s = st.s; World.pose.v = 0; View.pose.v = 0; View.pose.lat = 30; A.move = V(0, 0, 0); run(2)
-- snow: falls outside, never in the truck or the house; the highway is wide and always has a way through
do
	local gen, road = E.server.require(RS.Shared.WorldGen), E.server.require(RS.Shared.Road)
	local wet, shown = 0, 0
	local hcf, half = World.stopCF(st), gen.HALF[st.kind]
	for _ = 1, 40 do
		run(0.05)
		for _, p in E.workspace.Snow:GetChildren() do
			local q = p.CFrame.Position
			if q.Y > -100 then
				shown += 1
				local l = hcf:PointToObjectSpace(q)
				if math.abs(q.X) < 4.5 and q.Y > 4 and q.Y < 13.5 and q.Z > -12 and q.Z < 40 or math.abs(l.X) < half.X and math.abs(l.Z) < half.Z and l.Y > 0 and l.Y < 10 then wet += 1 end
			end
		end
	end
	check("snow falls", shown > 2000, shown)
	check("no snow indoors", wet == 0, wet)
	local shut, jams = 0, 0
	for seed = 1, 30 do
		local ws = gen.wrecks(seed, gen.stops(seed, 3))
		for _, w in ws do
			local used = {}
			for _, q in ws do if q.lat > 0 and math.abs(q.s - w.s) < 110 then for i, x in Config.LANES do if math.abs(q.lat - x) < 7.4 then used[i] = true end end end end
			if used[1] and used[2] or used[2] and used[3] or used[1] and used[3] then jams += 1 end
			if used[1] and used[2] and used[3] then shut += 1 end
		end
	end
	check("one lane is always open", shut == 0 and jams > 100, shut .. " shut, " .. jams .. " jammed")
	local ok, seen = true, ""
	for _, lat in { -40, -10, 40 } do
		local pose = { s = Config.ROUTE - 900, lat = lat, h = 0, v = 60, steer = 0 }
		for _ = 1, 3000 do road.drive(pose, 1, 0, 1 / 60, true, false, Config.ROUTE + 545) end
		if math.abs(pose.lat) > 24.1 or pose.s < Config.ROUTE + 100 then ok = false end
		seen ..= string.format(" %d->%.1f@%d", lat, pose.lat, pose.s - Config.ROUTE)
	end
	check("barriers lead every lane into the tunnel", ok, seen)
end
E.key(a, "E", true); run(0.6); E.key(a, "E", false); run(0.5)
check("left the seat", not View.driving)
act(a, "side"); run(0.3); check("side door", State.get("SideOpen") == true)
local Geo = E.server.require(RS.Shared.Geo)
check("crawlers spawned", #Mobs.list > 0)
local before = State.get("Scrap")
for k, item in st.loot do
	local at = Geo.houses[st.kind].loot[item.at]
	hrp(b).CFrame = CF(World.stopCF(st) * V(at[1], at[2] + 2, at[3])); run(0.15)
	act(b, "loot", 1, k); run(0.2)
	if item.item == "fuel" then act(b, "drop"); run(0.1) end
end
check("scrap looted", State.get("Scrap") > before)
b:SetAttribute("Can", true); State.set("Fuel", 10); hrp(b).CFrame = CF(7, 3, -8); run(0.2); act(b, "pour"); run(0.3)
check("poured", State.get("Fuel") >= 59, State.get("Fuel"))
-- a can in the hands never blocks the seat: it is stowed, and can be poured later without carrying one
b:SetAttribute("Can", true); hrp(b).CFrame = CF(1, 7.6, -5); run(0.2); act(b, "sit", "ride"); run(0.3)
check("sat with a can", b.Character:FindFirstChildOfClass("Humanoid").SeatPart ~= nil and State.get("Cans") == 1 and b:GetAttribute("Can") == nil, State.get("Cans"))
b.Character:FindFirstChildOfClass("Humanoid").Sit = false; State.set("Fuel", 5); hrp(b).CFrame = CF(7, 3, -8); run(0.2); act(b, "pour"); run(0.3)
check("poured a stowed can", State.get("Fuel") >= 54 and State.get("Cans") == 0, State.get("Fuel"))
-- kill a crawler with the pistol through the real gun code
for _, m in Mobs.list do m.awake = true end
b.Character:FindFirstChildOfClass("Humanoid").Health = 100
local killed = #Mobs.list
hrp(b).CFrame = CF(World.stopCF(st) * V(0, 3, 32))
run(6, function()
	local id = Mobs.list[1] and Mobs.list[1].id
	if id then local at = Mobs.position(id); if at then B.cam.CFrame = rbx.CFrame.lookAt(hrp(b).Position + V(0, 1.5, 0), at); E.mouse(b, false); E.mouse(b, true) end end
end)
E.mouse(b, false)
check("crawler killed", #Mobs.list < killed, #Mobs.list)
-- stop with eyeballs: they wake up and bite
for _, s in World.stops do if s.eyes == 3 then
	World.pose.s = s.s; run(1.5)
	check("three eyeballs", (function() local n = 0; for _, m in Mobs.list do if m.kind < 4 then n += 1 end end; return n end)() == 3)
	local h = b.Character:FindFirstChildOfClass("Humanoid"); h.Health = 100
	hrp(b).CFrame = CF(World.stopCF(s) * (Mobs.list[1].p + V(3, -1, 2)))
	run(3); check("eyeball bites", h.Health < 100 or b:GetAttribute("Alive") == false, h.Health)
	break
end end
print(string.format("smoke: %d passed, %d failed, script errors %d, warnings %d, biggest unreliable packet %d bytes, parts moved per frame %d", pass, fail, #E.errors, #E.warns, E.stats.unreliable or 0, E.stats.moved or 0))
-- the Skinwalker ------------------------------------------------------------------
hrp(a).CFrame = CF(2, 7.6, 11); run(0.2)
for p in { [a] = 1, [b] = 1 } do if not p:GetAttribute("Alive") then local q = if p == a then b else a; State.set("Bandages", 1); run(0.8); local k = string.split(p:GetAttribute("Body"), ","); hrp(q).CFrame = if k[1] == "t" then CF(tonumber(k[2]), 7.6, tonumber(k[4])) else World.ground(tonumber(k[2]), tonumber(k[3])) * CF(0, 3.5, 0); run(0.1); act(q, "bandage", p.UserId); run(0.6); check("bandaged where they fell", p:GetAttribute("Alive") == true) end; p.Character:FindFirstChildOfClass("Humanoid").Health = 100; p:SetAttribute("Wound", 0) end
hrp(a).CFrame = CF(0, 7.6, 34); hrp(b).CFrame = CF(0, 7.6, 12)
State.set("Up_trailer", nil); State.set("Up_armor", nil); State.set("RearOpen", false); State.set("Door", 20)
local function goto_(mode, limit) local t = E.now + limit; while Skin.mode ~= mode and E.now < t do E.step(0.05) end; return Skin.mode == mode end
E.server.require(RS.Shared.Day).start(500); run(0.2); Swarm.list = {}; Swarm.timer = 900; Skin.away(); Skin.timer = 0; World.pose.v = 30
check("chase", goto_("chase", 3) or Skin.mode == "hunt", Skin.mode)
Skin.spot = "rear"; Skin.ground = false; Skin.cf = CF(0, 1, 46); Skin.mode = "rear"; Skin.t = 0
check("door torn, grabs", goto_("grab", 25), Skin.mode)
local v = Skin.victim
local friend = if v == a then b else a
check("wound 0", v:GetAttribute("Wound") == 0)
check("first grab maul", (function() local t = E.now + 9; while v:GetAttribute("Wound") == 0 and E.now < t do E.step(0.05) end; return v:GetAttribute("Wound") == 1 end)())
run(0.2)
check("half health", math.abs(v.Character:FindFirstChildOfClass("Humanoid").Health - 50) < 1, v.Character:FindFirstChildOfClass("Humanoid").Health)
-- friend shoots it off
Skin.ground = false; Skin.cf = CF(0, 3.3, 40); Skin.mode = "inside"; Skin.t = 0
check("grabs again", goto_("grab", 12), Skin.mode)
v = Skin.victim; friend = if v == a then b else a
local F = E.clients[friend]
hrp(friend).CFrame = CF(0, 7.6, math.max(4, hrp(v).Position.Z - 9)); run(0.5)
local Seen = F.require(friend.PlayerScripts.Client.Creatures)
run(3, function() local at; for _, q in Seen.targets() do if q.id == 0 and q.r > 2.5 then at = q.at end end; if at then F.cam.CFrame = rbx.CFrame.lookAt(hrp(friend).Position + V(0, 1.5, 0), at); E.mouse(friend, false); E.mouse(friend, true) end end)
E.mouse(friend, false)
check("shot off", v:GetAttribute("Grabbed") == nil and v:GetAttribute("Alive") == true, Skin.mode)
-- second grab with nobody helping: execution
for p in { [a] = 1, [b] = 1 } do p:SetAttribute("Wound", 1) end
Skin.ground = false; Skin.cf = CF(0, 3.3, 40); Skin.mode = "inside"; Skin.t = 0
check("grabs for the kill", goto_("grab", 14), Skin.mode)
v = Skin.victim
check("execution", goto_("eat", 9), Skin.mode)
run(9)
check("victim dead", v:GetAttribute("Alive") == false)
run(3)
local other = if v == a then b else a
other.Character:FindFirstChildOfClass("Humanoid").Health = 0
run(14)
check("restart at checkpoint", a:GetAttribute("Alive") == true and b:GetAttribute("Alive") == true)
-- a bandage: the friend lies where they fell, and gets up right there -------------
Skin.away(); Skin.timer = 900; E.server.require(RS.Shared.Day).start(60); Swarm.reset(); Swarm.timer = 900
hrp(a).CFrame = CF(1, 7.6, 11); hrp(b).CFrame = CF(-1, 7.6, 30); State.set("Bandages", 0); run(0.5)
act(a, "craft", "bandage"); run(0.3); check("made a bandage", State.get("Bandages") == 1, State.get("Bandages"))
b.Character:FindFirstChildOfClass("Humanoid").Health = 0; run(1.5)
local PA = A.require(a.PlayerScripts.Client.People)
check("body on the trailer floor", PA.fallen()[b] and (PA.fallen()[b] - V(-1, 4.5, 30)).Magnitude < 1.5, PA.fallen()[b])
act(a, "bandage", b.UserId); run(0.4); check("too far away to help", b:GetAttribute("Alive") == false)
hrp(a).CFrame = CF(0, 7.6, 27); A.cam.CFrame = rbx.CFrame.lookAt(V(0, 9, 27), V(-1, 5, 30)); run(0.3)
local IA = A.require(a.PlayerScripts.Client.Interact)
check("bandage prompt", IA.text == "Bandage Ben", IA.text)
E.key(a, "E", true); run(3.4); E.key(a, "E", false); run(0.6)
check("back up where they fell", b:GetAttribute("Alive") == true and (hrp(b).Position - V(-1, 7, 30)).Magnitude < 4 and State.get("Bandages") == 0, hrp(b) and hrp(b).Position)
check("body gone", next(PA.fallen()) == nil)
do -- driving off without a body: it ends up in the trailer
	local was = World.pose.s
	hrp(b).CFrame = CF(40, 4, 5); run(0.2); b.Character:FindFirstChildOfClass("Humanoid").Health = 0; run(0.6)
	check("body by the road", string.sub(b:GetAttribute("Body") or "", 1, 1) == "g", b:GetAttribute("Body"))
	World.pose.s += 520; run(0.4)
	check("left behind, found in the trailer", string.sub(b:GetAttribute("Body") or "", 1, 1) == "t", b:GetAttribute("Body"))
	State.set("Bandages", 1); hrp(a).CFrame = CF(0, 7.6, 14); run(0.2); act(a, "bandage", b.UserId); run(0.6)
	check("and patched up there", b:GetAttribute("Alive") == true)
	State.set("Bandages", 0); World.pose.s = was; run(0.4)
end
-- a town: locked room, key in a house, somebody who shoots back ---------------------
do
	local gen = E.server.require(RS.Shared.WorldGen)
	for seed = 1, 25 do
		local all = gen.stops(seed, 3)
		local hotels, keys, names = 0, {}, 0
		for _, q in all do
			if q.kind == "hotel" then hotels += 1; names += #q.people end
			for _, l in q.loot do if l.item == "key" then keys[q.town] = (keys[q.town] or 0) + 1; if q.kind == "hotel" then keys.bad = 1 end end end
		end
		if hotels ~= 3 or names ~= 4 or keys[1] ~= 1 or keys[2] ~= 1 or keys[3] ~= 1 or keys.bad or all[#all].kind ~= "cave" then check("towns, seed " .. seed, false, hotels) end
	end
	local hotel, home, key
	for _, q in World.stops do if q.town == 2 then if q.kind == "hotel" then hotel = q end; for k, l in q.loot do if l.item == "key" then home, key = q, k end end end end
	World.pose.s = hotel.s; World.pose.v = 0; View.pose.s = hotel.s; View.pose.v = 0; Mobs.list = {}; run(2); for i = #Mobs.list, 1, -1 do Mobs.list[i] = nil end
	if State.get("SideOpen") ~= true then act(a, "side"); run(0.2) end
	local g = Geo.houses.hotel
	hrp(a).CFrame = CF(World.stopCF(hotel) * V(g.lock[1], 3.7, g.lock[3] + 3)); run(0.3)
	act(a, "unlock", hotel.id); run(0.3); check("locked without the key", State.get("F_June") == nil)
	local at = Geo.houses[home.kind].loot[home.loot[key].at]
	hrp(a).CFrame = CF(World.stopCF(home) * V(at[1], at[2] + 2, at[3])); run(0.2); act(a, "loot", home.id, key); run(0.3)
	check("found the key", State.get("Key2") == true)
	hrp(a).CFrame = CF(World.stopCF(hotel) * V(g.lock[1], 3.7, g.lock[3] + 3)); run(0.3)
	act(a, "unlock", hotel.id); run(0.5); check("freed", string.sub(State.get("F_June") or "", 1, 2) == "w:" and State.get("F_Theo") ~= nil, State.get("F_June"))
	run(14); check("on the truck", State.get("F_June") == "aboard" and State.get("F_Theo") == "aboard", State.get("F_June"))
	hrp(a).CFrame = CF(1, 7.6, 11); if State.get("SideOpen") then act(a, "side") end; run(0.3)
	Swarm.list = {}; Swarm.spawn(2); for i, e in Swarm.list do e.p = V(i * 6, 12, 90) end
	local n = #Swarm.list; run(14); check("survivors shoot the eyes", #Swarm.list < n, #Swarm.list); Swarm.list = {}
end
-- the cave ---------------------------------------------------------------------------
do
	local C = Config.Cave
	State.set("Up_trailer", true); State.set("Up_turret", nil); State.set("Ammo", 200); State.set("Door", 100)
	for p in { [a] = 1, [b] = 1 } do p:SetAttribute("Wound", 0); p.Character:FindFirstChildOfClass("Humanoid").Health = 100 end
	hrp(a).CFrame = CF(1, 7.6, 11); hrp(b).CFrame = CF(-1, 7.6, 20)
	local function put(past) World.pose.s = Config.ROUTE + past; World.pose.lat = 0; World.pose.v = 0; for p in { [a] = 1, [b] = 1 } do local v = E.clients[p].require(p.PlayerScripts.Client.View); v.pose.s = World.pose.s; v.pose.lat = 0; v.pose.v = 0 end; run(1) end
	E.server.require(RS.Shared.Day).start(100); put(140); run(2)
	local L = A.svc("Lighting")
	check("dark inside the mountain", L.Brightness == 0, L.Brightness)
	check("not awake yet", Skin.mode == "away" and not State.get("Sealed"))
	put(C.wake + 5); run(1)
	check("sealed in with it", State.get("Sealed") == true and Skin.boss and Skin.mode == "rise", Skin.mode)
	run(4); check("it hunts in the hall, by day", Skin.mode ~= "away" and Skin.mode ~= "rise", Skin.mode)
	local R = E.server.require(RS.Shared.Road); local lo, hi = R.range(true, false)
	check("no way back, no way on", lo == Config.ROUTE + C.nearest and hi == Config.ROUTE + C.farthest)
	Skin.hp = Skin.maxHp * 0.67; local calls = #Mobs.list
	local by = E.now + 90
	while not State.get("Gate") and E.now < by do for p in { [a] = 1, [b] = 1 } do local h = p.Character and p.Character:FindFirstChildOfClass("Humanoid"); if h then h.Health = 100 end; p:SetAttribute("Wound", 0) end; Skin.hit(a, 120); run(0.4); calls = math.max(calls, #Mobs.list) end
	check("it dies in the cave", State.get("Gate") == true and Skin.bossDead, Skin.hp)
	check("it called for crawlers", calls >= 2, calls)
	check("morning outside", E.server.require(RS.Shared.Day).now().light == 1)
	put(C.win + 20); run(2); check("out the other side", State.get("Phase") == "won", State.get("Phase"))
	check("sun on the far side", L.Brightness > 1.5, L.Brightness)
end
-- the guide in the lobby
do
	local G = A.require(a.PlayerScripts.Client.Tutorial)
	check("guide opened by itself", G.page ~= nil and string.find(a:GetAttribute("Owned") or "", "tutorial") == nil and G.open == true, G.open)
	E.realm = a; for _ = 1, #G.PAGES do G.next() end; E.realm = nil; run(0.5)
	check("guide closes at the end and is remembered", G.open == false and string.find(a:GetAttribute("Owned") or "", "tutorial") ~= nil, a:GetAttribute("Owned"))
end
print(string.format("smoke+skin: %d passed, %d failed, script errors %d, warnings %d", pass, fail, #E.errors, #E.warns))
for i = 1, math.min(3, #E.warns) do print("WARN", E.warns[i]) end
