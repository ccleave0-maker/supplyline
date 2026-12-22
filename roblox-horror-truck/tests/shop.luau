-- coins, chests, passes, Robux receipts and revives, including the ways they go wrong
local E = require("./engine")
local rbx = E.rbx
local V, CF = rbx.Vector3.new, rbx.CFrame.new
local n = 100
E.patch("shared/ShopList.luau", function(s) return (string.gsub(s, "id = 0", function() n += 1; return "id = " .. n end)) end)
for id = 101, n do E.sale[id] = id end
local REVIVE, RESCUE, SCRAP20, COINS250, STARTER, SECOND, VIP = 101, 102, 103, 106, 108, 109, 112
E.startServer()
local a, A = E.addPlayer("Ana")
local b, B = E.addPlayer("Ben")
local pass, fail = 0, 0
local function check(name, ok, extra) if ok then pass += 1 else fail += 1; print("FAIL", name, extra) end end
local function run(sec) local t = E.now + sec; while E.now < t do E.step(1 / 20) end end
local RS = E.server.svc("ReplicatedStorage")
local get = function(m) return E.server.require(RS.Shared[m]) end
local State, Config, WorldGen, Geo, Net, Lobby = get("State"), get("Config"), get("WorldGen"), get("Geo"), get("Net"), get("LobbySpec")
local srv = E.server.svc("ServerScriptService").Server
local World, Skin, Match, Shop, Swarm = E.server.require(srv.World), E.server.require(srv.Skin), E.server.require(srv.Match), E.server.require(srv.Shop), E.server.require(srv.Swarm)
local function shop(p, ...) E.realm = p; Net.Shop:FireServer(...); E.realm = nil; run(0.6) end
local function act(p, ...) E.realm = p; Net.Action:FireServer(...); E.realm = nil end
local function hrp(p) return p.Character:FindFirstChild("HumanoidRootPart") end
local function kill(p) p.Character:FindFirstChildOfClass("Humanoid").Health = 0 end
run(1.5)
check("new save", a:GetAttribute("Saved") == true and a:GetAttribute("Coins") == 0, a:GetAttribute("Coins"))

-- world: a chest in every second or third house, hidden where a person can still reach it
do
	local kinds, golds, chests, gaps, houses = {}, 0, 0, {}, 0
	for seed = 1, 400 do
		local since = 0
		for _, st in WorldGen.stops(seed, 2) do
			if st.kind == "station" or st.town or st.kind == "cave" then check("no chest in a station, a town or the cave", st.chest == nil); continue end
			since += 1; houses += 1
			if st.chest then
				chests += 1; gaps[since] = (gaps[since] or 0) + 1; since = 0
				if st.chest.gold then golds += 1 end
				kinds[st.kind .. tostring(st.chest.cf.Position)] = true
			end
		end
	end
	local ok = true; for g in gaps do if g < 2 or g > 3 then ok = false end end
	check("every 2 or 3 houses", ok and (gaps[2] or 0) > 500 and (gaps[3] or 0) > 500)
	check("golden ones are rarer", golds / chests > 0.12 and golds / chests < 0.21, golds / chests)
	local spots = 0; for _ in kinds do spots += 1 end
	check("all hiding places are used", spots == 9, spots)
	for kind, list in WorldGen.HIDING do for i, cf in list do
		local bad
		for x = -1.15, 1.15, 0.23 do for z = -0.75, 0.75, 0.25 do for _, y in { 0.35, 1, 1.5 } do
			local p = cf * V(x, y, z)
			for _, c in Geo.houses[kind].col do
				local l = rbx.CFrame.new(c[1], c[2], c[3], c[7], c[8], c[9], c[10]):PointToObjectSpace(p)
				if math.abs(l.X) < c[4] / 2 and math.abs(l.Y) < c[5] / 2 and math.abs(l.Z) < c[6] / 2 then bad = string.format("collider %.1f %.1f %.1f", c[1], c[2], c[3]) end
			end
		end end end
		check("chest fits: " .. kind .. i, not bad, bad)
		-- somewhere within reach of it you can stand
		local free = false
		for d = 2, 7, 0.5 do for t = 0, 6.2, 0.3 do
			local p = cf.Position + V(math.cos(t) * d, 2.2, math.sin(t) * d)
			local hit = false
			for _, c in Geo.houses[kind].col do
				local l = rbx.CFrame.new(c[1], c[2], c[3], c[7], c[8], c[9], c[10]):PointToObjectSpace(p)
				if math.abs(l.X) < c[4] / 2 + 1 and math.abs(l.Y) < c[5] / 2 + 1.4 and math.abs(l.Z) < c[6] / 2 + 1 then hit = true end
			end
			if not hit then free = true end
		end end
		check("chest can be reached: " .. kind .. i, free)
	end end
end

-- lobby: no coins, no goods. Bought coins arrive once, whatever the network does
shop(a, "buy", "flashlight")
check("no coins, nothing packed", a:GetAttribute("Packed") == "")
check("coins bought", E.receipt(a, COINS250, "p1") == "PurchaseGranted" and a:GetAttribute("Coins") == 250, a:GetAttribute("Coins"))
check("same receipt again", E.receipt(a, COINS250, "p1") == "PurchaseGranted" and a:GetAttribute("Coins") == 250, a:GetAttribute("Coins"))
E.fail.lost = 1
check("answer lost on the way", E.receipt(a, COINS250, "p2") == "PurchaseGranted" and a:GetAttribute("Coins") == 500, a:GetAttribute("Coins"))
E.fail.write = 99
check("save down: not acknowledged", E.receipt(a, COINS250, "p3") == "NotProcessedYet" and a:GetAttribute("Coins") == 500, a:GetAttribute("Coins"))
E.fail.write = 0
check("and paid out later", E.receipt(a, COINS250, "p3") == "PurchaseGranted" and a:GetAttribute("Coins") == 750, a:GetAttribute("Coins"))
check("unknown product", E.receipt(a, 999, "p4") == "NotProcessedYet")
shop(a, "buy", "flashlight"); shop(a, "buy", "flashlight"); shop(a, "buy", "shotgun"); shop(a, "buy", "can")
check("packed once each", a:GetAttribute("Packed") == "flashlight,shotgun,can" and a:GetAttribute("Coins") == 750 - 20 - 90 - 35, a:GetAttribute("Packed") .. " " .. a:GetAttribute("Coins"))
shop(a, "wear", "hazard"); check("cannot wear what is not yours", a:GetAttribute("Paint") == "red")
shop(a, "buy", "hazard"); check("paint", a:GetAttribute("Paint") == "hazard" and a:GetAttribute("Coins") == 355, a:GetAttribute("Coins"))
shop(a, "buy", "gold"); shop(a, "wear", "gold"); check("gold is for VIPs", a:GetAttribute("Paint") == "hazard")
shop(a, "wear", "red"); shop(a, "wear", "hazard"); check("switch back for free", a:GetAttribute("Paint") == "hazard" and a:GetAttribute("Coins") == 355)
shop(a, "buy", "revive"); check("revive for coins", a:GetAttribute("Revives") == 1 and a:GetAttribute("Coins") == 235)
shop(b, "wear", "hazard"); shop(b, "buy", { "x" }); shop(b, "buy", "nonsense"); shop(b, { 1 }, 5)
check("junk does nothing", b:GetAttribute("Paint") == "red" and b:GetAttribute("Coins") == 0)
check("scrap bought in the lobby waits", E.receipt(b, SCRAP20, "q1") == "PurchaseGranted" and b:GetAttribute("Scrap") == 20)
-- the window
local Store = A.require(a.PlayerScripts.Client.Store)
hrp(a).CFrame = CF(Lobby.shop + V(0, 3, 0)); run(0.3); check("walk up to the counter", Store.open)
for _, t in { "Supplies", "Style", "Coins", "Scrap", "Passes" } do E.realm = a; Store.show(true, t); E.realm = nil; run(0.1) end
hrp(a).CFrame = CF(0, 3, 6030); run(0.3); check("walk away", not Store.open)
check("prices from Roblox", Store.sells("revive"))
-- passes
shop(a, "robux", "vip"); local pr = E.prompts[#E.prompts]; check("pass prompt", pr and pr.pass and pr.id == VIP and pr.p == a)
E.closePrompt(a, VIP, true, false); run(0.2); check("closed without buying", a:GetAttribute("Pass_vip") == nil)
E.closePrompt(a, VIP, true, true); run(0.3); check("VIP right away", a:GetAttribute("Pass_vip") == true and a.Character.Head:FindFirstChild("Vip") ~= nil)
shop(a, "wear", "gold"); check("gold paint", a:GetAttribute("Paint") == "gold", a:GetAttribute("Paint"))
E.owned["2:" .. SECOND] = true; E.closePrompt(b, SECOND, true, true); run(0.2)

-- a run
hrp(a).CFrame = CF(0, 3, 6004); hrp(b).CFrame = CF(0, 3, 6030); run(0.5)
E.friends = true; E.realm = a; Net.Party:FireServer("open", "friends", 2); E.realm = nil; run(0.3); hrp(b).CFrame = CF(1, 3, 6004); run(30)
check("on the road", State.get("Phase") == "drive"); run(14)
check("packed supplies loaded", a:GetAttribute("Light") == true and string.find(a:GetAttribute("Guns"), "shotgun") ~= nil and State.get("Cans") == 1 and a:GetAttribute("Packed") == "", a:GetAttribute("Packed"))
check("bought scrap is on the bench", State.get("Scrap") == 24 and b:GetAttribute("Scrap") == 0, State.get("Scrap"))
check("the truck is gold", State.get("Paint") == "gold", State.get("Paint"))
check("friend without the pass has none of it", b:GetAttribute("Light") == nil)
shop(a, "buy", "ammo"); check("the coin shop is closed on the road", a:GetAttribute("Coins") == 235)
E.owned["1:" .. STARTER] = true; E.closePrompt(a, STARTER, true, true); run(0.5); check("starter kit mid run", State.get("Scrap") == 30, State.get("Scrap"))
E.closePrompt(a, STARTER, true, true); run(0.3); check("only once", State.get("Scrap") == 30)
-- the chest
do
	local st; for _, s in World.stops do if s.chest then st = s; break end end
	Skin.away(); Skin.timer = 9999; Swarm.timer = 9999
	World.pose.s, World.pose.v = st.s, 0; for _, R in { A, B } do local v = R.require((if R == A then a else b).PlayerScripts.Client.View); v.pose.s, v.pose.v = st.s, 0 end
	E.server.require(srv.Mobs).stop = nil; run(1)
	act(b, "chest", st.id); run(0.5); check("too far away", b:GetAttribute("Coins") == 0)
	E.server.require(srv.Mobs).list = {}
	for p, h in { [a] = 100, [b] = 100 } do p.Character:FindFirstChildOfClass("Humanoid").Health = h end
	hrp(b).CFrame = World.stopCF(st) * st.chest.cf * CF(0, 2.5, 4); run(0.2)
	act(b, "chest", st.id); act(b, "chest", st.id); run(1)
	check("everyone gets the coins, once", b:GetAttribute("Coins") == st.chest.coins and a:GetAttribute("Coins") == 235 + st.chest.coins, b:GetAttribute("Coins") .. " " .. a:GetAttribute("Coins"))
	local WV = B.require(b.PlayerScripts.Client.WorldView)
	check("it stands open", WV.looted["chest" .. st.id] == true)
	hrp(b).CFrame = CF(0, 7.6, 14); run(0.3)
end
-- dying
Skin.away(); Skin.timer = 9999; E.server.require(srv.Mobs).list = {}
kill(b); run(1); check("dead", b:GetAttribute("Alive") == false)
shop(b, "revive"); run(1); check("free revive from the pass", b:GetAttribute("Alive") == true and b:GetAttribute("FreeRevive") == nil and #E.prompts == 1, #E.prompts)
local hb = b.Character:FindFirstChildOfClass("Humanoid"); check("full health", hb.Health == 100)
run(7); kill(b); run(1); shop(b, "revive"); pr = E.prompts[#E.prompts]
check("the second one is offered for Robux", #E.prompts == 2 and pr.id == REVIVE and b:GetAttribute("Alive") == false)
E.closePrompt(b, REVIVE, false, true); check("paid", E.receipt(b, REVIVE, "q2") == "PurchaseGranted"); run(1.5)
check("back up, nothing left over", b:GetAttribute("Alive") == true and b:GetAttribute("Revives") == 0, b:GetAttribute("Revives"))
check("the same receipt does not pay again", E.receipt(b, REVIVE, "q2") == "PurchaseGranted" and b:GetAttribute("Revives") == 0)
check("bought while alive: kept", E.receipt(b, REVIVE, "q3") == "PurchaseGranted" and b:GetAttribute("Revives") == 1); run(0.5)
run(6); kill(a); kill(b); run(3); shop(a, "robux", "rescue"); run(20)
check("a wipe waits for an open purchase", a:GetAttribute("Alive") == false and b:GetAttribute("Alive") == false)
E.closePrompt(a, RESCUE, false, true); E.receipt(a, RESCUE, "p9"); run(1.5)
check("everyone is back", a:GetAttribute("Alive") == true and b:GetAttribute("Alive") == true and a:GetAttribute("Rescues") == 0)
check("own revives untouched", a:GetAttribute("Revives") == 1 and b:GetAttribute("Revives") == 1)
State.set("Scrap", 10); E.receipt(b, SCRAP20, "q5"); run(1); check("scrap on the road", State.get("Scrap") == 30, State.get("Scrap"))
run(6); kill(a); kill(b); run(14); check("restart keeps bought scrap", a:GetAttribute("Alive") == true and State.get("Scrap") >= 25, State.get("Scrap"))
-- save cannot be reached: a revive is not lost
run(6); kill(a); run(1); E.fail.write = 99; shop(a, "revive"); run(12); check("no save, no charge", a:GetAttribute("Alive") == false and a:GetAttribute("Revives") == 1)
E.fail.write = 0; run(1); shop(a, "revive"); run(1.5); check("then it works", a:GetAttribute("Alive") == true and a:GetAttribute("Revives") == 0, a:GetAttribute("Revives"))
Match.stop()
print(string.format("shop: %d passed, %d failed, script errors %d, warnings %d", pass, fail, #E.errors, #E.warns))
