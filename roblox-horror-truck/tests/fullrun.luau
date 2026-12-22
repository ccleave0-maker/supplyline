-- plays the whole road with simple bots, through the real client code. args: players seed skill(0..1)
local process = require("@lune/process")
local E = require("./engine"); local rbx = E.rbx; local V, CF, look = rbx.Vector3.new, rbx.CFrame.new, rbx.CFrame.lookAt
local N, seed, skill = tonumber(process.args[1] or "2"), tonumber(process.args[2] or "1"), tonumber(process.args[3] or "0.45")
math.randomseed(seed)
E.startServer()
local ps = {}
for i = 1, N do ps[i] = E.addPlayer("P" .. i) end
local RS = E.server.svc("ReplicatedStorage"); local srv = E.server.svc("ServerScriptService").Server
local State, Config, Geo, Net, Spec = E.server.require(RS.Shared.State), E.server.require(RS.Shared.Config), E.server.require(RS.Shared.Geo), E.server.require(RS.Shared.Net), E.server.require(RS.Shared.TruckSpec)
local Swarm = E.server.require(srv.Swarm)
local Skin, World, Mobs = E.server.require(srv.Skin), E.server.require(srv.World), E.server.require(srv.Mobs)
local tick = nil
local log = { grabs = 0, saves = 0, mauls = 0, kills = 0, deaths = 0, wipes = 0, chases = 0, packs = 0, rams = 0, mobs = 0, doors = 0, bossAt = 0, deadAt = 0, wonAt = 0, broke = 0, fleeing = 0 }
E.realm = ps[1]
Net.Fx.OnClientEvent:Connect(function(n) local k = ({ grab = "grabs", saved = "saves", maul = "mauls", execute = "kills", died = "deaths", wiped = "wipes", chase = "chases", swarm = "packs", wreck = "rams", mobdead = "mobs", land = "doors", broke = "broke", scream = "fleeing" })[n]; if k then log[k] += 1 end; if n == "boss" then log.bossAt = E.now elseif n == "bossdead" then log.deadAt = E.now elseif n == "won" then log.wonAt = E.now end end)
E.realm = nil
local bandaged = 0
local pain, killer, last = {}, {}, "?" -- what hurts them, and what finished them
for i = 1, N do E.realm = ps[i]; Net.Fx.OnClientEvent:Connect(function(n, a, why)
	if n == "hurt" then pain[why or "?"] = (pain[why or "?"] or 0) + a; last = why or "?"
	elseif i == 1 and n == "execute" then last = "execute" elseif i == 1 and n == "taken" then last = "taken" elseif i == 1 and n == "died" then local k = last .. "@" .. math.floor(E.server.require(srv.World).pose.s / 25000) * 25 .. "k"; killer[k] = (killer[k] or 0) + 1 end
end) end
E.realm = nil
local function step() E.step(1 / 20); if tick then tick() end end
local function run(s) local t = E.now + s; while E.now < t do step() end end
local function act(p, ...) E.realm = p; Net.Action:FireServer(...); E.realm = nil end
local function root(p) local c = p.Character; return c and c:FindFirstChild("HumanoidRootPart") end
local function hum(p) local c = p.Character; return c and c:FindFirstChildOfClass("Humanoid") end
local function ok(p) return p:GetAttribute("Alive") == true and not p:GetAttribute("Grabbed") and root(p) ~= nil end
run(1); root(ps[1]).CFrame = CF(0, 3, 6004); run(0.6)
E.realm = ps[1]; Net.Party:FireServer("open", if N == 1 then "solo" else "anyone", N); E.realm = nil
run(0.5); for _, p in ps do root(p).CFrame = CF(0, 3, 6004) end
run(32)
assert(State.get("Phase") == "drive", "did not start: " .. tostring(State.get("Phase")))
local start = E.now
local from = tonumber(process.env.START_S or "")
if from then
	World.pose.s = from; World.refresh(); State.set("Ammo", tonumber(process.env.AMMO or "") or 40); if process.env.BROKE then State.set("Scrap", 0) end
	if process.env.GEAR then for _, p in ps do p:SetAttribute("Guns", process.env.GEAR) end end
end
local View = E.clients[ps[1]].require(ps[1].PlayerScripts.Client.View)
local WV = E.clients[ps[1]].require(ps[1].PlayerScripts.Client.WorldView)
local driver = ps[1]
for _, p in ps do E.clients[p].require(p.PlayerScripts.Client.Snow).step = function() end end -- only looks; smoke.luau covers it
-- everyone not driving shoots at it when it is close
tick = function()
	for i, p in ps do
		local C = E.clients[p]
		if ok(p) and not (p == driver and C.require(p.PlayerScripts.Client.View).driving) then
			local target
			if Skin.active() and Skin.mode ~= "scream" and Skin.mode ~= "flee" and Skin.mode ~= "stagger" or Skin.mode == "stagger" then
				local at = Skin.position(); if (at - root(p).Position).Magnitude < 45 then target = at end -- it has to come out of the dark first
			end
			-- somebody on the floor: patch them up
			for _, q in ps do
				local b = q:GetAttribute("Body")
				if b and q ~= p and State.num("Bandages") > 0 and not Skin.active() and math.random() < 0.02 then
					local k = string.split(b, ","); local was = root(p).CFrame
					root(p).CFrame = if k[1] == "t" then CF(tonumber(k[2]), 7.6, tonumber(k[4])) else World.ground(tonumber(k[2]), tonumber(k[3])) * CF(0, 3.5, 0)
					act(p, "bandage", q.UserId); bandaged += 1; root(p).CFrame = was
				end
			end
			if not target then for _, m in Mobs.list do local at = Mobs.position(m.id); if m.awake and at and (at - root(p).Position).Magnitude < 40 then target = at; break end end end
			-- packs behind the truck: man the minigun if there is one
			if not target and #Swarm.list > 0 then
				if State.has("turret") and not State.get("SideOpen") and i > 1 and not p:GetAttribute("Turret") and not Skin.active() then root(p).CFrame = CF(0, 7.6, 55); act(p, "turret", true) end
				local bd = 70
				for _, e in Swarm.list do local d = (e.p - root(p).Position).Magnitude; if d < bd and (root(p).Position.Z > 41 or State.num("Door") <= 0 or State.get("RearOpen")) then target, bd = e.p, d end end
			elseif #Swarm.list == 0 and p:GetAttribute("Turret") then act(p, "turret", false); root(p).CFrame = CF(0, 7.6, 14) end
			if target then
				local G = C.require(p.PlayerScripts.Client.Guns)
				for _, id in { "shotgun", "smg", "rifle", "pistol" } do
					local slot = table.find(G.owned(), id)
					if slot and (id == "pistol" or State.num("Ammo") >= 1 or (p:GetAttribute("Mag_" .. id) or 0) > 0) then if G.gun ~= id then G.select(slot) end; break end
				end
				local miss = (1 - skill) * 0.12
				C.cam.CFrame = look(root(p).Position + V(0, 1.5, 0), target) * rbx.CFrame.Angles((math.random() - .5) * miss, (math.random() - .5) * miss, 0)
				if math.random() < 0.5 then E.mouse(p, false); E.mouse(p, true) end
			else E.mouse(p, false) end
		elseif p:GetAttribute("Grabbed") and math.random() < 0.2 then act(p, "struggle") end
	end
end
local wish = { "flashlight", "shotgun", "rearlight", "armor", "trailer", "turret", "plow", "flaregun", "rifle", "lightbar", "magnet", "cage", "belt", "decklight", "stove", "Vest", "shield", "smg", "rounds", "bigtank", "shock", "engine", "airhorn", "chains", "halogen", "Boots", "Beam", "sidelight" }
local bought = {}
local function shop()
	for _, p in ps do if ok(p) and Spec.aboard(root(p).Position, true) then
		root(p).CFrame = CF(2, 7.6, 11)
		local h = hum(p)
		if State.num("Door") < 50 then act(p, "craft", "door"); run(0.4) end
		if State.num("Glass") < 30 then act(p, "craft", "glass"); run(0.4) end
		if (p:GetAttribute("Wound") == 1 or h.Health < 45) and State.num("Scrap") >= 5 then act(p, "craft", "medkit"); run(0.4) end
		if State.num("Fuel") < 30 and State.num("Scrap") >= 5 then act(p, "craft", "distill"); run(0.4) end
		if State.num("Ammo") < 20 then act(p, "craft", "ammo"); run(0.4) end
		if State.num("Bandages") < 2 and State.num("Scrap") >= 4 then act(p, "craft", "bandage"); run(0.4) end
		if p == ps[1] or p == ps[2] then for _, id in wish do
			local r = Config.RecipeById[id]
			local have = r.once and State.has(id) or r.gun and table.find(string.split(p:GetAttribute("Guns"), ","), id) or r.personal and p:GetAttribute(id) or id == "flashlight" and p:GetAttribute("Light") ~= nil
			if not have then if State.num("Scrap") >= r.cost + 4 then act(p, "craft", id); bought[id] = bought[id] or (E.now - start) / 60; run(1) end; break end
		end end
	end end
end
local function visit(st)
	act(ps[1], "side"); run(2)
	local keys = {}
	for k, item in st.loot do table.insert(keys, k) end
	local walkers = {}; for _, p in ps do if ok(p) then table.insert(walkers, p) end end
	local house = Geo.houses[st.kind]
	run(5) -- walk over, clear the yard
	for n, k in keys do
		local p = walkers[(n - 1) % math.max(1, #walkers) + 1]
		if math.abs(st.s - World.pose.s) > 200 then return end -- wiped and restarted further back
		if p and ok(p) and hum(p).Health > 25 and not WV.looted[st.id .. ":" .. k] then
			local at = house.loot[st.loot[k].at]
			root(p).CFrame = CF(World.stopCF(st) * V(at[1], at[2] + 2, at[3])); run(9 / #walkers + 2)
			act(p, "loot", st.id, k); run(0.4)
			if st.loot[k].item == "fuel" and ok(p) then run(7); if ok(p) then root(p).CFrame = CF(7, 3, -8); run(1.8); act(p, "pour"); run(0.3) end end
		end
	end
	if st.town and st.kind ~= "cave" then
		-- find the key, open room 6
		for _, q in World.stops do if q.town == st.town and q.annex then for k, l in q.loot do
			local p = walkers[1]
			if p and ok(p) and not WV.looted[q.id .. ":" .. k] then
				local at = Geo.houses[q.kind].loot[l.at]
				root(p).CFrame = CF(World.stopCF(q) * V(at[1], at[2] + 2, at[3])); run(5); act(p, "loot", q.id, k); run(0.4)
				if l.item == "fuel" and ok(p) then run(7); if ok(p) then root(p).CFrame = CF(7, 3, -8); run(1.8); act(p, "pour"); run(0.3) end end
			end
		end end end
		local p = walkers[1]
		if p and ok(p) then root(p).CFrame = CF(World.stopCF(st) * V(house.lock[1], 3.7, house.lock[3] + 3)); run(2); act(p, "unlock", st.id); run(14) end
	end
	if st.kind == "station" and walkers[1] and ok(walkers[1]) then local at = house.pumps[1]; root(walkers[1]).CFrame = CF(World.stopCF(st) * V(at[1], 3, at[3] + 3)); run(4); act(walkers[1], "pump", st.id); run(0.5) end
	run(5)
	for i, p in ps do if ok(p) then root(p).CFrame = CF(0, 7.6, 8 + i * 3) end end
	act(ps[1], "side"); run(1)
end
local visited, offroad, lastPrint, wipes = {}, 0, 0, 0
local moving, still = 0, 0
local function stuck()
	print(string.format("STUCK t=%.1f s=%.1f v=%.2f phase=%s skin=%s t=%.1f timer=%.1f fuel=%.1f side=%s driving=%s", (E.now - start) / 60, World.pose.s, World.pose.v, tostring(State.get("Phase")), Skin.mode, Skin.t, Skin.timer, State.num("Fuel"), tostring(State.get("SideOpen")), tostring(View.driving)))
	local seat = E.workspace:FindFirstChild("Truck"):FindFirstChild("Driver")
	for _, p in ps do local h, r = hum(p), root(p); print("  ", p.Name, p == driver, "alive", p:GetAttribute("Alive"), "grab", p:GetAttribute("Grabbed"), "can", p:GetAttribute("Can"), "turret", p:GetAttribute("Turret"), "hp", h and h.Health, "at", r and r.Position, "in seat", seat.Occupant ~= nil and seat.Occupant == h) end
end
while State.get("Phase") ~= "won" and E.now - start < (tonumber(process.args[4] or "180")) * 60 do
	if math.abs(World.pose.v) > 1 then still = E.now elseif E.now - still > 420 and still > 0 then stuck(); break end
	if not ok(driver) then for _, p in ps do if ok(p) then driver = p; View = E.clients[p].require(p.PlayerScripts.Client.View); break end end end
	if not ok(driver) then step(); continue end
	local C = E.clients[driver]
	if not View.driving then
		C.move = V(0, 0, 0)
		if Skin.active() and Skin.mode ~= "stand" and N == 1 and Skin.mode ~= "chase" then step(); continue end -- alone: fight first
		shop()
		if ok(driver) then root(driver).CFrame = CF(0, 7.6, -4); act(driver, "sit", "drive") end; run(0.5)
		if not View.driving then step(); continue end
	end
	local pose = View.pose
	local bad, lane = {}, nil
	for _, w in WV.wrecks do if not WV.gone[w.id] and w.s > pose.s - 30 and w.s < pose.s + 330 then for i, x in Config.LANES do if math.abs(w.lat - x) < 8 then bad[i] = math.min(bad[i] or 1e9, w.s) end end end end
	for i, x in Config.LANES do if not bad[i] and (not lane or math.abs(x - pose.lat) < math.abs(lane - pose.lat)) then lane = x end end
	if not lane then local far = 0; for i, x in Config.LANES do if bad[i] > far then far = bad[i]; lane = x end end end
	if pose.s > Config.ROUTE - 900 then lane = 0 end
	local ahead = math.max(14, math.abs(pose.v) * 0.95)
	local Road = E.server.require(RS.Shared.Road)
	local lim = Config.Truck.maxSteer / (1 + (math.abs(pose.v) / 17) ^ 1.55)
	local steer = math.clamp(((lane - pose.lat) / ahead + pose.h) * 5 - Road.curvature(pose.s + 20) * 22 / lim, -1, 1)
	local throttle = 1
	local stop
	for _, st in World.stops do if not st.annex and not visited[st.id] and st.s > pose.s - 20 then stop = st; break end end
	if stop and stop.kind ~= "cave" then
		local d = stop.s - pose.s
		if d < pose.v * pose.v / 44 + 5 then throttle = if d < 6 or pose.v > 6 then -1 else 0.4 end
		if math.abs(d) < 22 and pose.v < 2 then
			C.move = V(0, 0, 0); pose.v = 0; run(0.3); visited[stop.id] = true
			E.key(driver, "E", true); run(0.6); E.key(driver, "E", false); hum(driver).Sit = false; run(0.3)
			if ok(driver) then root(driver).CFrame = CF(0, 7.6, 6) end
			visit(stop); shop(); continue
		end
	end
	if pose.s > Config.ROUTE + Config.Cave.wake + 60 and not State.get("Gate") then
		throttle = if pose.v > 3 then -1 else 0
		if pose.v < 3 then C.move = V(0, 0, 0); pose.v = 0; hum(driver).Sit = false; run(0.3); if ok(driver) then root(driver).CFrame = CF(0, 7.6, 8); while not State.get("Gate") and ok(driver) do step() end end; continue end
	end
	if State.num("Fuel") < 4 and State.num("Scrap") >= 5 and pose.v < 40 and not Skin.active() and #Swarm.list == 0 then
		C.move = V(0, 0, 0); hum(driver).Sit = false; run(0.3); if ok(driver) then shop() end; continue -- cook some fuel at the bench
	end
	C.move = V(steer, 0, -throttle)
	step()
	if process.env.TRACE and E.now % 5 < 0.05 then
		local o = {}
		for _, p in ps do local r = root(p); table.insert(o, string.format("%s alive=%s w=%s hp=%d z=%.0f guns=%s", p.Name, tostring(p:GetAttribute("Alive")), tostring(p:GetAttribute("Wound")), hum(p) and hum(p).Health or -1, r and r.Position.Z or 0, tostring(p:GetAttribute("Guns")))) end
		print(string.format("%.1f s=%d v=%.0f %s mode=%s t=%.0f boss=%s/%s ammo=%d | %s", E.now - start, World.pose.s, World.pose.v, tostring(State.get("Phase")), Skin.mode, Skin.t, tostring(Skin.hp), tostring(Skin.maxHp), State.num("Ammo"), table.concat(o, " ; ")))
	end
	if pose.v > 1 then moving += 0.05 end
	if math.abs(pose.lat) > Config.Truck.laneHalf then offroad += 0.05 end
	if E.now - lastPrint > 1200 then lastPrint = E.now; print(string.format("  t=%5.1f min  s=%6d  fuel=%3d scrap=%3d ammo=%3d errors=%d", (E.now - start) / 60, pose.s, State.num("Fuel"), State.num("Scrap"), State.num("Ammo"), #E.errors)) end
end
local boss = if log.bossAt > 0 then ((log.wonAt > 0 and log.wonAt or E.now) - log.bossAt) / 60 else 0
print(string.format("players=%d seed=%d skill=%.2f  %s  total %.1f min (rolling %.1f)  boss stretch %.1f min, boss dead after %.1f  offroad %.0fs", N, seed, skill, tostring(State.get("Phase")), (E.now - start) / 60, moving / 60, boss, (log.deadAt - log.bossAt) / 60, offroad))
local function show(t) local o = {}; for k, v in t do table.insert(o, k .. "=" .. math.floor(v)) end; table.sort(o); return table.concat(o, " ") end; print("  hurt by " .. show(pain) .. " | killed by " .. show(killer))
local got = {}; for _, id in wish do if bought[id] then table.insert(got, string.format("%s@%d", id, bought[id])) end end; print("  bought " .. table.concat(got, " ") .. " | left: scrap " .. State.num("Scrap") .. " ammo " .. State.num("Ammo"))
local s = {}; for k, v in log do if not string.find(k, "At") then table.insert(s, k .. "=" .. v) end end; table.sort(s); print("  " .. table.concat(s, " ") .. " bandaged=" .. bandaged .. " errors=" .. #E.errors .. " packet=" .. (E.stats.unreliable or 0))
