-- rams every kind of parked car at several speeds and prints where it flew. The same solver the game runs
local E = require("./engine")
local rbx = E.rbx
E.startServer()
local a, A = E.addPlayer("Ana")
local RS, srv = E.server.svc("ReplicatedStorage"), E.server.svc("ServerScriptService").Server
local State, Config, Net = E.server.require(RS.Shared.State), E.server.require(RS.Shared.Config), E.server.require(RS.Shared.Net)
local World, Skin, Swarm = E.server.require(srv.World), E.server.require(srv.Skin), E.server.require(srv.Swarm)
local function run(sec, f) local t = E.now + sec; while E.now < t do E.step(1 / 30); if f then f() end end end
run(1); a.Character:FindFirstChild("HumanoidRootPart").CFrame = rbx.CFrame.new(0, 3, 6004); run(0.6)
E.realm = a; Net.Party:FireServer("open", "solo", 1); E.realm = nil
run(46)
local Client = a.PlayerScripts.Client
local View, WV, Crash = A.require(Client.View), A.require(Client.WorldView), A.require(Client.Crash)
a.Character:FindFirstChild("HumanoidRootPart").CFrame = rbx.CFrame.new(-1, 7.6, -5); run(0.3)
E.realm = a; Net.Action:FireServer("sit", "drive"); E.realm = nil; run(0.4)
assert(View.driving, "not driving")
local bad, used = 0, 1
local base = nil
local function ram(mesh, plow, speed, off, yaw)
	State.set("Up_plow", plow or nil); Skin.away(); Skin.timer = 900; Swarm.timer = 900; State.set("Fuel", 100); State.set("Glass", 100)
	-- borrow the next car on the road and put it exactly where we want it, on both sides
	local w = nil
	for _, q in WV.wrecks do if q.s > 60000 and not WV.gone[q.id] then w = q; break end end
	local s = 6000 + (used % 7) * 1200; used += 1
	for _, list in { WV.wrecks, World.wrecks } do for _, q in list do if q.id == w.id then q.s, q.lat, q.yaw, q.mesh = s, 20 + off, yaw, mesh end end end
	for _, q in WV.wrecks do if q.id ~= w.id and q.s > s - 200 and q.s < s + 1800 then WV.gone[q.id], World.gone[q.id] = true, true end end -- nothing else to hit
	World.pose.s, World.pose.lat, World.pose.h, World.pose.v = s - 62, 20, 0, speed
	local p = View.pose; p.s, p.lat, p.h, p.v, p.steer = s - 62, 20, 0, speed, 0
	A.move = rbx.Vector3.new(0, 0, if speed > 5 then -0.4 else -0.2)
	local scrap = State.num("Scrap")
	local top, body, after, rest, t0, spin, low = 0, nil, nil, nil, E.now, 0, 1e9
	run(12, function()
		if not body then for _, b in Crash.bodies do if b.id == w.id then body = b end end end
		if body then
			top = math.max(top, body.p.Y - body.half.Y); spin = math.max(spin, body.w.Magnitude)
			for _, c in body.pts do low = math.min(low, (body.p + body.r:VectorToWorldSpace(c)).Y) end
			if body.hit and not after then after = p.v end
			if body.p.Y ~= body.p.Y or body.v.Magnitude > 400 then bad += 1; print("BLEW UP") end
			if body.hit and body.asleep and not rest then rest = E.now - t0 end
		end
	end)
	local ok = body and body.hit and top > (if speed > 40 then (if plow then 3 else 0.6) else 0) and low > -2.2 and State.num("Scrap") == scrap + (if plow then 1 else 0)
	if speed < 6 then ok = body and low > -2.2 end
	if not ok then bad += 1 end
	print(string.format("%-4s %-9s %-5s v=%3d off=%4.1f  flew %5.1f up, %6.1f down the road, %6.1f sideways, spin %4.1f, lowest %5.2f, truck keeps %3d, at rest %s, roll %4.0f, bits %d", if ok then "ok" else "FAIL", mesh, if plow then "plow" else "bare", speed, off, top, body and -(body.p.Z) or 0, body and body.p.X - 20 - off or 0, spin, low, after or -1, rest and string.format("%.1fs", rest) or "no", body and math.deg(math.acos(math.clamp(body.r.UpVector.Y, -1, 1))) or 0, #Crash.bodies))
	Crash.clear(); run(0.2)
end
for _, plow in { true, false } do
	for _, mesh in { "wreck", "wreck_b", "wreck_van" } do ram(mesh, plow, 90, 1.2, 0.2) end
	ram("wreck", plow, 60, -3, 1.4); ram("wreck", plow, 120, 0, 0); ram("wreck", plow, 30, 4, -0.3); ram("wreck_b", plow, 90, 7, 0); ram("wreck", plow, 4, 0, 0.3)
end
print("crash test:", bad, "bad, script errors", #E.errors, "warnings", #E.warns)
for i = 1, math.min(4, #E.errors) do print("ERR", E.errors[i]) end
