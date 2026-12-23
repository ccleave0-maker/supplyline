-- Money, unlocks, the run referee, saves, and a simulated average player. Real trails, real ride physics.
local fs = require("@lune/fs")
local luau = require("@lune/luau")
local roblox = require("@lune/roblox")

return function(H)
	local cache: { [string]: any } = {}
	local function req(what: any): any
		local path = if type(what) == "string" then what else rawget(what, "__path")
		if cache[path] ~= nil then return cache[path] end
		local file = if fs.isFile(path .. ".luau") then path .. ".luau" elseif fs.isFile(path .. "/init.server.luau") then path .. "/init.server.luau" else path .. "/init.luau"
		local names, values = { "script", "require" }, { H.node(path), nil } :: { any }
		values[2] = req
		for k, v in H.env do
			if k ~= "require" then
				table.insert(names, k)
				table.insert(values, v)
			end
		end
		cache[path] = luau.load("local " .. table.concat(names, ",") .. " = ... " .. fs.readFile(file), { debugName = file, codegenEnabled = true })(table.unpack(values, 1, #names))
		return cache[path]
	end
	local Vector3, Vector2 = roblox.Vector3 :: any, roblox.Vector2 :: any
	local Catalog, Progress, Trail, Layout = req("src/shared/Catalog"), req("src/shared/Progress"), req("src/shared/Trail"), req("src/shared/Layout")
	local Field, Features, Ride, Packet = req("src/shared/Field"), req("src/shared/Features"), req("src/shared/Ride"), req("src/shared/Packet")
	local function eq(a: any, b: any, what: string) if a ~= b then error(string.format("%s: got %s, want %s", what, tostring(a), tostring(b)), 2) end end

	local metas: { [string]: any } = {}
	for _, m in Catalog.mountains do metas[m.id] = Field.meta(H.services.HttpService:JSONDecode(fs.readFile("src/data/packs/" .. m.id .. "/meta.txt"))) end
	local function find(id: string, name: string): number?
		for i, t in metas[id].trails do if t.name == name then return i end end
		return nil
	end

	---------------------------------------------------------------- catalog
	H.test("catalog: ten mountains in order, unique ids, prices rise, stats in range", function()
		eq(#Catalog.mountains, 10, "mountains")
		local seen, last = {}, -1
		for i, m in Catalog.mountains do
			eq(m.order, i, "order")
			assert(m.price > last, "price " .. m.id)
			last = m.price
			assert(#m.objectives >= 3 and #m.objectives <= 4, "objectives " .. m.id)
		end
		local count, cheap = {}, {}
		for _, item in Catalog.items do
			assert(not seen[item.id], "twice " .. item.id)
			seen[item.id] = true
			local k = item.kind or item.slot
			assert(item.price >= (cheap[k] or 0), "price order " .. item.id)
			count[k], cheap[k] = (count[k] or 0) + 1, item.price
			if item.stats then for _, v in item.stats do assert(v > 0 and v <= 1, "stat " .. item.id) end end
		end
		for k, n in { ski = 7, board = 7, helmet = 5, goggles = 4, jacket = 8, pants = 4, spray = 4 } do assert((count[k] or 0) >= n, "too few " .. k) end
	end)
	H.test("catalog: every objective names a trail, medal, jump or flake that exists", function()
		for _, m in Catalog.mountains do
			local jumps = 0
			for _, t in metas[m.id].trails do jumps += #t.jumps end
			for _, o in m.objectives do
				if o.trail then assert(find(m.id, o.trail), m.id .. " has no " .. o.trail) end
				if o.kind == "flakes" then assert(o.goal <= #metas[m.id].trails * Layout.FLAKES * 0.8, "flakes " .. m.id) end
				if o.kind == "trick" or o.kind == "air" or o.kind == "style" then assert(jumps >= 5, "jumps " .. m.id) end
			end
		end
	end)
	H.test("layout: the same every time, gates inside the trail, start before finish", function()
		for id, meta in metas do
			local a, b = Layout.build(meta), Layout.build(meta)
			for i, t in a.trails do
				local u = b.trails[i]
				eq(#t.gates, #u.gates, "gates")
				eq(#t.flakes, Layout.FLAKES, "flakes on " .. meta.trails[i].name)
				eq(t.start.along, Trail.START, "start")
				assert(math.abs(t.trail.length - t.finish.along - Trail.END) < 1e-3, "finish")
				for k, g in t.gates do
					eq(g.pos, u.gates[k].pos, "gate moved")
					assert(math.abs(g.offset) + Layout.GATE_HALF <= meta.trails[i].width / 2 + 9, id .. " gate outside the trail")
				end
				for k, f in t.flakes do eq(f.pos, u.flakes[k].pos, "flake moved") end
			end
		end
	end)

	---------------------------------------------------------------- shop and unlocks
	H.test("shop: no debt, no double buy, no unknown ids", function()
		local p = Progress.new()
		for _, item in Catalog.items do if item.price > 0 then eq(Progress.buy(p, item.id), false, "bought for free " .. item.id) end end
		eq(p.coins, 0, "coins")
		p.coins = Catalog.item.ski2.price + 40
		eq(Progress.buy(p, "ski2"), true, "buy")
		eq(p.coins, 40, "paid once")
		eq(p.equipped.ski, "ski2", "worn")
		p.coins = 9999
		eq(Progress.buy(p, "ski2"), false, "double buy")
		eq(p.coins, 9999, "charged for a double buy")
		for _, bad in { "nope", 5, {}, true, 0 / 0 } :: { any } do
			eq(Progress.buy(p, bad), false, "bad buy")
			eq(Progress.equip(p, bad), false, "bad equip")
			eq(Progress.upgrade(p, bad), false, "bad upgrade")
			eq(Progress.unlock(p, bad), false, "bad unlock")
		end
		eq(Progress.buy(p, nil), false, "nil")
		eq(Progress.equip(p, "ski7"), false, "wearing what is not owned")
		p.coins = 1e9
		for _ = 1, 9 do Progress.upgrade(p, "wax") end
		eq(p.upgrades.wax, 5, "upgrade cap")
		for _, v in Progress.stats(p) do assert(v >= 0 and v <= 1, "stat range") end
	end)
	H.test("shop: ten thousand random actions never make money negative", function()
		local r, p = H.env.Random.new(7), Progress.new()
		local ids = {}
		for _, i in Catalog.items do table.insert(ids, i.id) end
		for _, u in Catalog.upgrades do table.insert(ids, u.id) end
		for _, m in Catalog.mountains do table.insert(ids, m.id) end
		for _ = 1, 10000 do
			local id, before = ids[r:NextInteger(1, #ids)], p.coins
			local act = r:NextInteger(1, 5)
			local ok = false
			if act == 1 then ok = Progress.buy(p, id) elseif act == 2 then ok = Progress.upgrade(p, id) elseif act == 3 then ok = Progress.unlock(p, id) elseif act == 4 then Progress.equip(p, id) else p.coins += r:NextInteger(0, 400); before = p.coins end
			assert(p.coins >= 0 and p.coins == p.coins, "negative")
			if not ok then eq(p.coins, before, "charged for nothing") end
		end
	end)
	local function completeAll(p: any, id: string) for _, o in Catalog.mountain[id].objectives do Progress.mountain(p, id).done[o.id] = true end end
	H.test("unlock: needs every objective, the coins and the mountain before", function()
		local p = Progress.new()
		p.coins = 1e6
		eq(Progress.unlock(p, "niseko"), false, "no objectives")
		eq(Progress.unlock(p, "courchevel"), false, "skipping")
		local list = Catalog.mountain.deervalley.objectives
		for i = 1, #list - 1 do Progress.mountain(p, "deervalley").done[list[i].id] = true end
		eq(Progress.unlock(p, "niseko"), false, "one objective missing")
		completeAll(p, "deervalley")
		p.coins = Catalog.mountain.niseko.price - 1
		eq(Progress.unlock(p, "niseko"), false, "too poor")
		p.coins = Catalog.mountain.niseko.price
		eq(Progress.unlock(p, "niseko"), true, "unlock")
		eq(p.coins, 0, "price")
		eq(Progress.unlock(p, "niseko"), false, "twice")
		eq(Progress.unlock(p, "deervalley"), false, "already open")
	end)

	---------------------------------------------------------------- saves
	H.test("saves: corrupt data is repaired, good data survives", function()
		local nan = 0 / 0
		for _, raw in { 5, "x", {}, { coins = -50 }, { coins = nan }, { coins = "9" }, { owned = 4, equipped = { ski = {} }, unlocked = "all", mountains = { deervalley = 3 } } } :: { any } do
			local p = Progress.sanitize(raw)
			eq(p.coins, 0, "coins")
			eq(p.equipped.ski, "ski1", "starter")
			Progress.stats(p)
			Progress.look(p)
			Progress.objectives(p, "deervalley")
		end
		local p = Progress.sanitize({ coins = math.huge, unlocked = { chamonix = true, niseko = true, verbier = true }, last = "chamonix", owned = { hack = true, ski3 = true }, equipped = { ski = "ski7", board = "ski3", helmet = "jacket1" }, upgrades = { wax = 99, edges = -4 },
			mountains = { deervalley = { best = { t1 = nan, t2 = 20, evil = 1, t99 = 4 }, flakes = { t1 = 1e12 }, done = { success = true, fake = true }, count = { style = nan } }, chamonix = { done = { vue = true } } } })
		eq(p.coins, 1e9, "cap")
		eq(p.unlocked.niseko, true, "chain")
		eq(p.unlocked.chamonix, nil, "broken chain")
		eq(p.last, "deervalley", "last")
		eq(p.owned.hack, nil, "unknown item")
		eq(p.equipped.ski, "ski1", "not owned")
		eq(p.equipped.board, "board1", "wrong slot")
		eq(p.equipped.helmet, "helmet1", "wrong slot")
		eq(p.upgrades.wax, 5, "level cap")
		eq(p.upgrades.edges, 0, "level floor")
		local m = p.mountains.deervalley
		eq(m.best.t1, nil, "nan")
		eq(m.best.t2, 20, "kept")
		eq(m.best.evil or m.best.t99, nil, "bad keys")
		eq(m.done.fake, nil, "unknown objective")
		eq(p.mountains.chamonix, nil, "locked mountain")
		local again = Progress.sanitize(H.services.HttpService:JSONDecode(H.services.HttpService:JSONEncode(p)))
		eq(H.services.HttpService:JSONEncode(again.mountains.deervalley.best), H.services.HttpService:JSONEncode(m.best), "round trip")
		eq(again.coins, p.coins, "round trip coins")
	end)
	local Store = req("src/server/Store")
	local function fakeSource()
		local s = { data = {} :: any, fail = 0, writes = 0 }
		function s.UpdateAsync(self: any, key: string, fn: (any) -> any): any
			if self.fail > 0 then
				self.fail -= 1
				error("502: fake outage")
			end
			local old = self.data[key]
			fn(old) -- Roblox may run the function more than once
			local new = fn(old)
			if new == nil then return nil end
			self.writes += 1
			self.data[key] = H.services.HttpService:JSONDecode(H.services.HttpService:JSONEncode(new))
			return self.data[key]
		end
		return s
	end
	H.test("saves: one server holds the lock, an old server cannot overwrite a newer one", function()
		local source, now = fakeSource(), 1000
		local function server(name: string) return Store.new(source, { session = name, clock = function() return now end, wait = function(s: number) now += s end }) end
		local a, b = server("A"), server("B")
		eq(a:load("k").status, "ok", "first load")
		eq(a:save("k", { coins = 10 }, false), "ok", "autosave")
		local t0 = now
		eq(b:load("k").status, "locked", "second server while the first plays")
		assert(now - t0 >= 40, "should wait for the lock first")
		eq(b:save("k", { coins = 0 }, false), "lost", "save without the lock")
		eq(source.data.k.data.coins, 10, "data untouched")
		eq(a:save("k", { coins = 25 }, true), "ok", "leave")
		local r = b:load("k")
		eq(r.status, "ok", "free after leaving")
		eq(r.data.coins, 25, "newest data")
		eq(a:save("k", { coins = 999 }, false), "lost", "stale server")
		eq(source.data.k.data.coins, 25, "not rolled back")
		-- server B dies without releasing
		now += Store.LOCK_SECONDS + 1
		eq(a:load("k").status, "ok", "expired lock is taken over")
	end)
	H.test("saves: outages are retried, and never turn into an empty save", function()
		local source, now = fakeSource(), 0
		local quiet = H.env.warn
		H.env.warn = function() end
		cache["src/server/Store"] = nil
		local Quiet = req("src/server/Store")
		H.env.warn = quiet
		local s = Quiet.new(source, { session = "A", clock = function() return now end, wait = function(t: number) now += t end })
		source.data.k = { data = { coins = 77 } }
		source.fail = 3
		local r = s:load("k")
		eq(r.status, "ok", "retry")
		eq(r.data.coins, 77, "data")
		source.fail = 99
		eq(s:save("k", { coins = 80 }, false), "error", "reported")
		eq(s:load("k").status, "error", "a failed load is not an empty profile")
		source.fail = 0
		eq(s:save("k", { coins = 80 }, true), "ok", "recovers")
		eq(source.data.k.data.coins, 80, "saved")
	end)

	---------------------------------------------------------------- the server, driven by a real ride
	local fakeRemotes: any = {}
	local toServer: (string, ...any) -> () = function() end
	for _, n in { "RunStart", "RunFinish", "RunCancel", "Flake", "Trick" } do fakeRemotes[n] = { FireServer = function(_, ...) toServer(n, ...) end } end
	local toClient: any = nil
	fakeRemotes.Profile = { OnClientEvent = { Connect = function(_, fn) toClient = fn end } }
	cache["src/shared/Net"] = { wait = function() return fakeRemotes end }
	local uiEvents = {} :: { [string]: number }
	cache["src/client/UI"] = { event = function(k: string) uiEvents[k] = (uiEvents[k] or 0) + 1 end }
	cache["src/client/Audio"] = { play = function() end }
	local Runs, Relay, Rate, Actions = req("src/server/Runs"), req("src/server/Relay"), req("src/server/Rate"), req("src/server/Actions")
	local now = 100
	local RunTracker = req("src/client/RunTracker")
	RunTracker.clock = function() return now end

	local worlds: { [string]: any } = {}
	local function world(id: string): any
		if not worlds[id] then
			local pack = H.folder("src/data/packs/" .. id)
			local field = Field.fromPack(pack)
			worlds[id] = { id = id, meta = metas[id], field = field, features = Features.new(metas[id], {}, {}, field), layout = Layout.build(metas[id]) }
		end
		return worlds[id]
	end
	local function newServer(id: string): any
		local srv: any = { sent = {}, relay = Relay.new(), who = {}, live = {} }
		srv.s = { who = srv.who, slot = 1, profile = Progress.new(), mountain = id, dirty = false }
		srv.actions = Actions.new({
			mountain = function(m) return if metas[m] then { meta = metas[m], layout = world(m).layout } else nil end,
			send = function(_, remote, ...)
				srv.sent[remote] = { ... }
				if remote == "Profile" and toClient then toClient(...) end
			end,
			enter = function(_, m) srv.live[m] = true return true end,
			looks = function() end,
			now = function() return now end,
		})
		srv.relay:join(srv.who, 1)
		srv.relay:move(srv.who, id)
		srv.calls = {}
		function srv.call(name: string, ...)
			srv.calls[name] = (srv.calls[name] or 0) + 1
			srv.actions[name](srv.actions, srv.s, ...)
		end
		function srv.state(raw: any): boolean
			local r = srv.relay:receive(srv.who, raw, now)
			if r then Runs.sample(srv.who, r.pos, r.air, r.crash, now) end
			return r ~= nil
		end
		return srv
	end
	local function wrap(a: number): number return (a + math.pi) % (2 * math.pi) - math.pi end
	-- One bot run. `slalom` steers for the gates. Every state goes through the packet format at 20 Hz.
	local function ride(id: string, index: number, mode: string, srv: any, stats: any, opts: any?): any
		local w, o = world(id), opts or {}
		local lay = w.layout.trails[index]
		local state = Ride.new("ski", stats, { pos = lay.spawn.pos, yaw = lay.spawn.yaw })
		toServer = function(n, ...) if srv then srv.call(n, ...) end end
		if mode == "free" then RunTracker.free() else RunTracker.start(w, index, mode) end -- free: same line, nobody timing it
		local t, hint, frame, out = 0, nil, 0, { done = false, time = 0, tricks = {}, style = 0, top = 0 }
		while t < (o.limit or 200) do
			local along, _, h = lay.trail:project(state.pos, hint)
			hint = h
			local target = lay.trail:at(along + 14 + state.speed * 0.75)
			if mode == "slalom" then
				for k, g in lay.gates do
					if g.along > along + 2 then
						local nextGate = lay.gates[k + 1]
						local near = g.along - along < 12 and nextGate
						if g.along - along < 90 then target = if near then nextGate.pos else g.pos end
						break
					end
				end
			end
			local dx, dz = target.X - state.pos.X, target.Z - state.pos.Z
			local err = wrap(math.atan2(dx, dz) - (if state.speed > 3 then math.atan2(state.vel.X, state.vel.Z) else state.yaw))
			local input = { turn = if state.air then 0 else math.clamp(-err * 2.2, -1, 1), tuck = o.tuck == true and math.abs(err) < 0.2, brake = state.speed > (o.top or 62) or (math.abs(err) > 0.75 and state.speed > 40), jump = false,
				spin = if state.air and state.airTime < 0.75 then 1 else 0, flip = 0, grab = if state.air and state.airTime < 0.75 then 1 else 0, look = Vector2.new() }
			Ride.step(state, input, 1 / 60, w.field, w.features)
			t += 1 / 60
			now += 1 / 60
			frame += 1
			if srv and frame % 3 == 0 then srv.state(Packet.encode(state)) end
			for _, e in state.events do
				if e.kind == "trick" and (e.points or 0) > 0 then
					if srv then srv.call("Trick", e.name, e.points) end
					table.insert(out.tricks, e)
				end
				RunTracker.event(e)
			end
			table.clear(state.events)
			out.top = math.max(out.top, state.speed)
			RunTracker.step(1 / 60, state)
			local info = RunTracker.info()
			out.time, out.style, out.gates, out.gatesTotal = info.time, info.style, info.gates, info.gatesTotal
			if mode == "free" then
				if along > lay.finish.along + 12 then out.done = true; break end
			elseif not info.active then
				out.done = info.progress >= 1
				break
			end
		end
		RunTracker.stop()
		return out
	end
	local starter = Catalog.item.ski1.stats
	local success = find("deervalley", "Success") :: number

	H.test("an honest run is paid: client clock, packets, referee and rewards agree", function()
		local srv = newServer("deervalley")
		local r = ride("deervalley", success, "run", srv, starter)
		assert(r.done, "bot did not finish")
		local result = srv.sent.RunResult and srv.sent.RunResult[1]
		assert(result and result.ok, "refused: " .. tostring(result and result.reason))
		assert(math.abs(result.time - r.time) < 0.01, "time")
		assert(math.abs(result.style - r.style) <= 1, string.format("style: server %d, client %d", result.style, r.style))
		assert(srv.s.profile.coins >= result.total and result.total > 0, "coins")
		eq(Progress.mountain(srv.s.profile, "deervalley").done.success, true, "objective")
		eq(srv.s.profile.mountains.deervalley.best[Progress.key(success)] ~= nil, true, "best")
	end)
	H.test("free ski: past a start and a finish without a run, tricks pay the outside rate, nothing counts as ridden", function()
		local srv = newServer("deervalley")
		-- a run in progress ends when free skiing begins
		toServer = function(n, ...) srv.call(n, ...) end
		local w = world("deervalley")
		RunTracker.start(w, success, "run")
		local start = w.layout.trails[success].start
		srv.state(Packet.encode(Ride.new("ski", starter, { pos = start.pos, yaw = start.yaw })))
		RunTracker.step(1 / 60, Ride.new("ski", starter, { pos = start.pos + Vector3.new(math.sin(start.yaw), 0, math.cos(start.yaw)) * 3, yaw = start.yaw }))
		assert(srv.calls.RunStart == 1 and Runs.active(srv.who), "no run to leave")
		RunTracker.free()
		assert(srv.calls.RunCancel == 1 and not Runs.active(srv.who), "the run goes on")
		srv.calls = {}
		local events = uiEvents.notice or 0
		local r = ride("deervalley", success, "free", srv, starter)
		assert(r.done, "bot did not get down")
		for _, n in { "RunStart", "RunFinish", "RunCancel" } do assert(not srv.calls[n], n .. " was sent") end
		assert(not srv.sent.RunResult and not Runs.active(srv.who), "the server saw a run"); eq(r.time, 0, "a clock ran"); eq(uiEvents.notice or 0, events, "warnings")
		local p = srv.s.profile
		eq(p.stats.runs or 0, 0, "runs"); assert(next(Progress.mountain(p, "deervalley").best) == nil, "a record")
		-- asking for the prize anyway
		local coins = p.coins
		srv.call("RunFinish", 60); eq(srv.sent.RunResult[1].ok, false, "paid without a run"); eq(p.coins, coins, "coins without a run")
		-- tricks pay what the server pays any rider without a run
		eq(select(2, Runs.trick(srv.who, "Ollie", 10, now)), false, "counted into a run")
		-- back to the top is a teleport: no flake until the rider has really been there for a while
		local top = w.layout.trails[RunTracker.summit(w.meta)]
		local flake = top.flakes[#top.flakes]
		now += 0.05; srv.state(Packet.encode(Ride.new("ski", starter, { pos = flake.pos, yaw = 0 })))
		coins = p.coins; srv.call("Flake", RunTracker.summit(w.meta), #top.flakes); eq(p.coins, coins, "flake after a jump")
		RunTracker.stop(); eq(RunTracker.info(), nil, "free skiing outlives its mountain")
	end)
	H.test("free ski: starts at the top of every mountain", function()
		for id, meta in metas do
			local best = RunTracker.summit(meta)
			for _, t in meta.trails do assert(t.points[2].Y <= meta.trails[best].points[2].Y, id .. " has a higher start") end
		end
	end)
	H.test("slalom: client and server count the same gates", function()
		local srv = newServer("courchevel")
		uiEvents = {}
		local v = find("courchevel", "Verdons") :: number
		local r = ride("courchevel", v, "slalom", srv, starter, { top = 40 })
		assert(r.done, "bot did not finish")
		local result = srv.sent.RunResult[1]
		assert(result.ok, "refused: " .. tostring(result.reason))
		assert(math.abs(result.gates - r.gates) <= 1, string.format("gates: server %d, client %d", result.gates, r.gates))
		assert(result.gatesTotal - result.gates <= 4, string.format("a plain bot should make the objective, got %d/%d", result.gates, result.gatesTotal))
		eq(srv.s.profile.mountains.courchevel.done.slalom, true, "slalom objective")
	end)
	H.test("forged runs are refused", function()
		local lay = world("deervalley").layout.trails[success]
		local function place(srv: any, pos: any): boolean
			local s = Ride.new("ski", starter, { pos = pos, yaw = 0 })
			return srv.state(Packet.encode(s))
		end
		local function tryRun(name: string, why: string, fn: (any) -> ())
			local srv = newServer("deervalley")
			fn(srv)
			local result = srv.sent.RunResult and srv.sent.RunResult[1]
			assert(result and result.ok == false, name .. " was paid")
			assert(string.find(result.reason, why, 1, true), name .. " refused for another reason: " .. result.reason)
			eq(srv.s.profile.coins, 0, name)
			eq(next(srv.s.profile.mountains) == nil or next(srv.s.profile.mountains.deervalley.done) == nil, true, name .. " objective")
		end
		local function walk(srv: any, from: number, to: number, speed: number)
			local a = from
			while a < to do
				now += 0.05
				a += speed * 0.05
				place(srv, (lay.trail:at(a)))
			end
		end
		tryRun("finish without a start", "No run", function(s) s.call("RunFinish", 20) end)
		tryRun("start then finish at once", "not reached", function(s) place(s, lay.start.pos); s.call("RunStart", success, "run"); now += 1; s.call("RunFinish", 20) end)
		tryRun("no positions at all", "start gate", function(s) s.call("RunStart", success, "run"); now += 40; s.call("RunFinish", 40) end)
		tryRun("teleport to the finish", "", function(s)
			place(s, lay.start.pos); s.call("RunStart", success, "run")
			for _ = 1, 400 do now += 0.05; place(s, lay.start.pos) end
			now += 0.05; place(s, lay.finish.pos); s.call("RunFinish", 20)
		end)
		tryRun("start halfway down", "start gate", function(s) place(s, (lay.trail:at(900))); s.call("RunStart", success, "run"); walk(s, 900, lay.trail.length, 60); s.call("RunFinish", 13) end)
		tryRun("three times too fast", "faster", function(s) place(s, lay.start.pos); s.call("RunStart", success, "run"); walk(s, 34, lay.trail.length, 330); s.call("RunFinish", 5) end)
		tryRun("just above the fastest average", "faster", function(s) place(s, lay.start.pos); s.call("RunStart", success, "run"); walk(s, 34, lay.trail.length, 125); s.call("RunFinish", 13) end)
		tryRun("a rocket after a long wait", "faster", function(s) place(s, lay.start.pos); s.call("RunStart", success, "run"); walk(s, 34, 60, 1); walk(s, 60, lay.trail.length, 400); s.call("RunFinish", 27) end)
		tryRun("NaN time", "Bad time", function(s) place(s, lay.start.pos); s.call("RunStart", success, "run"); walk(s, 34, lay.trail.length, 60); s.call("RunFinish", 0 / 0) end)
		tryRun("another trail", "start gate", function(s) place(s, lay.start.pos); s.call("RunStart", 1, "run"); walk(s, 34, lay.trail.length, 60); s.call("RunFinish", 28) end)
		tryRun("unknown trail or mode", "No run", function(s) place(s, lay.start.pos); for _, bad in { 99, 1.5, "1", {}, 0 / 0 } :: { any } do s.call("RunStart", bad, "run") end; s.call("RunStart", success, "fly"); walk(s, 34, lay.trail.length, 60); s.call("RunFinish", 28) end)
		tryRun("lift ride beside the trail", "Too long away", function(s)
			place(s, lay.start.pos); s.call("RunStart", success, "run")
			local a = 34
			while a < lay.trail.length do now += 0.05; a += 1.5; place(s, Layout.side((lay.trail:at(a)), (select(2, lay.trail:at(a))), lay.trail.width / 2 + 100)) end
			s.call("RunFinish", 56)
		end)
		-- lying about the time is not refused, the server's clock simply wins
		local srv = newServer("deervalley")
		place(srv, lay.start.pos); srv.call("RunStart", success, "run"); walk(srv, 34, lay.trail.length, 60); srv.call("RunFinish", 1)
		local r = srv.sent.RunResult[1]
		assert(r.ok and r.time > 25, "claimed time was believed")
		-- and the same run cannot be cashed in twice
		local coins = srv.s.profile.coins
		srv.call("RunFinish", 28)
		eq(srv.sent.RunResult[1].ok, false, "second finish")
		eq(srv.s.profile.coins, coins, "paid twice")
	end)
	H.test("forged tricks and flakes earn next to nothing", function()
		local srv = newServer("deervalley")
		local lay = world("deervalley").layout
		local function place(pos: any) return srv.state(Packet.encode(Ride.new("ski", starter, { pos = pos, yaw = 0 }))) end
		srv.call("Trick", "Quad Cork 1440", 1e6) -- never moved
		eq(srv.s.profile.coins, 0, "trick without a position")
		place(lay.trails[1].start.pos)
		local rate = Rate.new()
		for _ = 1, 600 do -- one minute of spam at 10 a second while standing still
			now += 0.1
			place(lay.trails[1].start.pos)
			if rate:allow(srv.who, "Trick", now) then srv.call("Trick", "Quad Cork 1440", 1e5) end
		end
		assert(srv.s.profile.coins <= Runs.MINUTE / 20 * 2, "spam earned " .. srv.s.profile.coins)
		eq(Progress.mountain(srv.s.profile, "deervalley").air <= Runs.GROUND, true, "forged air")
		for _, bad in { 0 / 0, -5, math.huge, "9", {} } :: { any } do srv.call("Trick", "x", bad) end
		srv.call("Trick", {}, 100)
		srv.call("Trick", string.rep("a", 500), 100)
		local coins = srv.s.profile.coins
		srv.call("Flake", 5, 1)
		srv.call("Flake", 1, 99)
		srv.call("Flake", 0 / 0, 1)
		srv.call("Flake", "1", 1)
		eq(srv.s.profile.coins, coins, "flake from far away")
		local f = lay.trails[1].flakes[#lay.trails[1].flakes] -- the farthest one: no honest rider covers that in one packet
		now += 0.05
		place(f.pos)
		srv.call("Flake", 1, #lay.trails[1].flakes)
		eq(srv.s.profile.coins, coins, "flake right after a teleport")
		for _ = 1, 40 do now += 0.05; place(f.pos) end
		srv.call("Flake", 1, #lay.trails[1].flakes)
		assert(srv.s.profile.coins > coins, "honest flake refused")
		coins = srv.s.profile.coins
		srv.call("Flake", 1, 1)
		eq(srv.s.profile.coins, coins, "same flake twice")
	end)
	H.test("travel: only unlocked mountains are copied to the client", function()
		local srv = newServer("deervalley")
		for _, bad in { "zermatt", "nope", 4, {} } :: { any } do srv.call("Travel", bad) end
		eq(next(srv.live), nil, "a locked pack was sent")
		srv.s.profile.unlocked.niseko = true
		srv.call("Travel", "niseko")
		eq(srv.live.niseko, true, "travel")
		eq(srv.s.profile.last, "niseko", "remembered")
	end)
	H.test("relay: bad packets dropped, batches stay under 900 bytes, 40 riders all delivered", function()
		local relay = Relay.new()
		local good = Packet.encode(Ride.new("ski", starter, { pos = Vector3.new(10, 500, 20), yaw = 1 }))
		for i = 1, 41 do
			relay:join(i, i)
			relay:move(i, if i == 41 then "zermatt" else "niseko")
		end
		local nan = buffer.create(Packet.SIZE)
		buffer.copy(nan, 0, good)
		buffer.writef32(nan, 4, 0 / 0)
		local far = buffer.create(Packet.SIZE)
		buffer.copy(far, 0, good)
		buffer.writef32(far, 0, 1e9)
		for _, bad in { nan, far, buffer.create(3), buffer.create(4000), "text", 5, {} } :: { any } do eq(relay:receive(1, bad, 1), nil, "bad packet accepted") end
		eq(relay:receive(99, good, 1), nil, "stranger")
		for i = 1, 41 do assert(relay:receive(i, good, 1), "good packet refused") end
		local out, seen = relay:batches(1), {}
		eq(out.zermatt, nil, "alone on a mountain, nothing to send")
		for _, b in out.niseko do
			assert(buffer.len(b) <= 900, "too big: " .. buffer.len(b))
			local o = 0
			while o < buffer.len(b) do
				seen[buffer.readu8(b, o)] = true
				local pose = Packet.decode(b, o + 2)
				assert(math.abs(pose.pos.X - 10) < 0.1, "position")
				o += 2 + buffer.readu8(b, o + 1)
			end
		end
		for i = 1, 40 do assert(seen[i], "rider lost " .. i) end
		eq(next(relay:batches(1.05)), nil, "the same state twice")
	end)
	H.test("rate limits: floods are cut, normal use is not", function()
		local rate, ok = Rate.new(), 0
		for i = 1, 1000 do if rate:allow("a", "Buy", i / 1000) then ok += 1 end end
		assert(ok <= 10, "flood")
		ok = 0
		for i = 1, 200 do if rate:allow("a", "State", 10 + i / 20) then ok += 1 end end
		eq(ok, 200, "20 states a second")
	end)

	-- The whole server script with fake services. Waiting is instant; loops that wait a minute never wake up.
	local function boot(studio: boolean, source: any): any
		local b: any = { sent = {}, kicked = {}, close = nil, beat = nil, players = {} }
		local up: { [string]: any }, net = {}, { up = { "Travel", "Buy", "Equip", "Upgrade", "Unlock", "RunStart", "RunFinish", "RunCancel", "Trick", "Flake", "Ready" } } :: any
		local remotes = setmetatable({}, { __index = function(t: any, name: string)
			local r = {
				FireClient = function(_, p, ...) table.insert(b.sent, { p, name, ... }) end,
				FireAllClients = function(_, ...) table.insert(b.sent, { "all", name, ... }) end,
				OnServerEvent = { Connect = function(_, fn) up[name] = fn end },
			}
			rawset(t, name, r)
			return r
		end })
		net.create = function() return remotes end
		local function folder(kids: any): any
			return { FindFirstChild = function(_, n) return kids[n] end, kids = kids }
		end
		local source_packs = {}
		for id in metas do
			local pack
			pack = folder({ meta = { Value = fs.readFile("src/data/packs/" .. id .. "/meta.txt") } })
			pack.Clone = function() return setmetatable({}, { __newindex = function(t, k, v) rawset(t, k, v); if k == "Parent" then v.kids[id] = t end end }) end
			source_packs[id] = pack
		end
		local live = folder({})
		local keepEnv, keepServices, keepNet = table.clone(H.env), table.clone(H.services), cache["src/shared/Net"]
		H.services.ServerStorage = { WaitForChild = function() return folder(source_packs) end }
		H.services.ReplicatedStorage = { WaitForChild = function(_, n) return (keepServices.ReplicatedStorage :: any)[n] end, FindFirstChild = function() return live end }
		H.services.RunService = { IsStudio = function() return studio end, Heartbeat = { Connect = function(_, fn) b.beat = fn end } }
		H.services.HttpService = table.clone(keepServices.HttpService)
		H.services.HttpService.GenerateGUID = function() return "guid" end
		H.services.DataStoreService = { GetDataStore = function(_, name) b.store = name return source end }
		H.services.Players = { PlayerAdded = { Connect = function(_, fn) b.join = fn end }, PlayerRemoving = { Connect = function(_, fn) b.leave = fn end }, GetPlayers = function() return {} end }
		local services = table.clone(H.services)
		H.env.game = { JobId = "job", GetService = function(_, n) return services[n] or error("no service " .. n) end, BindToClose = function(_, fn) b.close = fn end }
		local task = H.env.task
		H.env.task = { spawn = task.spawn, wait = function(t) if (t or 0) >= 60 then coroutine.yield() end return task.wait(0) end }
		H.env.warn = function() end
		H.env.Instance = { new = function(class) return { ClassName = class } end }
		cache["src/shared/Net"] = net
		local mods = { "", "/Store", "/Mountains", "/Actions", "/Rate", "/Relay", "/Runs" }
		local old = {}
		for _, m in mods do old[m] = cache["src/server" .. m]; cache["src/server" .. m] = nil end
		local ok, err = pcall(req, "src/server")
		for _, m in mods do cache["src/server" .. m] = old[m] end
		cache["src/shared/Net"] = keepNet
		for k in H.env do H.env[k] = keepEnv[k] end
		for k in H.services do H.services[k] = keepServices[k] end
		if not ok then error(err) end
		b.up, b.live = up, live.kids
		function b.player(id: number): any
			local p: any = { UserId = id, DisplayName = "P" .. id, Parent = "Players", attributes = {} }
			function p.SetAttribute(_, k, v) p.attributes[k] = v end
			function p.Kick(_, why) p.kicked = why end
			return p
		end
		function b.last(p: any, name: string): any
			for i = #b.sent, 1, -1 do if b.sent[i][1] == p and b.sent[i][2] == name then return b.sent[i][3], b.sent[i][4] end end
			return nil
		end
		return b
	end
	H.test("server: join, buy, travel, leave and shutdown all reach the save", function()
		local source = fakeSource()
		source.data.player_5 = { data = { coins = 5000, unlocked = { niseko = true, courchevel = true }, last = "courchevel" } }
		local b = boot(false, source)
		eq(b.store, "SummitSend_v1", "store")
		local p, q = b.player(5), b.player(6)
		b.join(p)
		b.join(q)
		eq(p.attributes.Mountain, "courchevel", "last mountain")
		eq(q.attributes.Mountain, "deervalley", "new player")
		assert(p.attributes.Slot ~= q.attributes.Slot, "slots")
		eq(b.live.zermatt, nil, "locked pack sent")
		assert(b.live.courchevel and b.live.deervalley, "packs")
		eq((b.last(p, "Profile")).coins, 5000, "profile")
		eq(p.kicked or q.kicked, nil, "kick")
		b.up.Ready(p)
		local rows, full = b.last(p, "Looks")
		assert(#rows == 2 and full, "full list of riders")
		b.up.Buy(p, "ski2")
		eq((b.last(p, "Profile")).coins, 5000 - Catalog.item.ski2.price, "bought")
		b.up.Travel(p, "zermatt")
		eq(p.attributes.Mountain, "courchevel", "locked")
		b.up.Travel(p, "niseko")
		eq(p.attributes.Mountain, "niseko", "travel")
		eq(source.data.player_5.lock ~= nil, true, "locked while playing")
		b.leave(p)
		eq(source.data.player_5.data.coins, 5000 - Catalog.item.ski2.price, "saved on leaving")
		eq(source.data.player_5.data.last, "niseko", "saved place")
		eq(source.data.player_5.lock, nil, "lock released")
		b.up.Buy(p, "ski3") -- a remote that arrives after leaving
		b.close()
		assert(source.data.player_6 and source.data.player_6.lock == nil, "saved at shutdown")
		-- both on one mountain: the relay hands out packets
		local r1, r2 = b.player(7), b.player(8)
		b.join(r1)
		b.join(r2)
		local raw = Packet.encode(Ride.new("ski", starter, { pos = Vector3.new(0, 900, 0), yaw = 0 }))
		b.up.State(r1, raw)
		b.up.State(r2, raw)
		b.up.State(r2, "junk")
		b.beat(0.1)
		assert(buffer.len((b.last(r1, "Riders"))) == 2 * (Packet.SIZE + 2), "riders")
	end)
	H.test("server: a dead data store kicks in a live game and plays unsaved in Studio", function()
		local source = fakeSource()
		source.fail = 1e9
		local b = boot(false, source)
		local p = b.player(5)
		b.join(p)
		assert(p.kicked and string.find(p.kicked, "could not be loaded"), "should not play on a blank save")
		eq(b.last(p, "Profile"), nil, "profile")
		b.leave(p)
		local s = boot(true, source)
		eq(s.store, "SummitSend_v1_studio", "separate store")
		local d = s.player(9)
		s.join(d)
		eq(d.kicked, nil, "studio kick")
		eq(d.attributes.Mountain, "deervalley", "playing")
		eq((s.last(d, "Notice")), "save", "told")
		s.leave(d)
		s.close()
		eq(source.writes, 0, "writes")
	end)

	---------------------------------------------------------------- par times against the physics, then the balance
	local cruise, expert = { speed = 0.5, turn = 0.5, pop = 0.5, float = 0.5, spin = 0.5 }, { speed = 0.95, turn = 0.95, pop = 0.9, float = 0.9, spin = 0.9 }
	H.test("medals: every medal objective can be won by a plain bot on good gear", function()
		for _, m in Catalog.mountains do
			for _, o in m.objectives do
				if o.kind == "medal" then
					local i = find(m.id, o.trail) :: number
					local best = "none"
					for _, top in { 78, 92, 105 } do
						if Catalog.medalRank[best] < Catalog.medalRank[o.medal] then
							local r = ride(m.id, i, "run", nil, if top > 80 then expert else cruise, { top = top, tuck = top > 100 })
							local got = if r.done then Trail.medal(worlds[m.id].layout.trails[i].trail, r.time) else "none"
							if Catalog.medalRank[got] > Catalog.medalRank[best] then best = got end
						end
					end
					assert(Catalog.medalRank[best] >= Catalog.medalRank[o.medal], string.format("%s %s: best %s, wants %s", m.id, o.trail, best, o.medal))
				end
			end
		end
	end)

	-- An average player. Times and style come from what bots with middling gear do; every coin goes through Progress.
	local OVERHEAD = 27 -- seconds between runs: result, menu, lift
	local PLAYERS = 40
	local function play(seed: number): any
		local r, p = H.env.Random.new(seed * 7919), Progress.new()
		local log: any = { runs = 0, seconds = 0, gear = nil, skis = nil, ready = {}, unlock = {}, all = nil, earned = {} }
		local function shop()
			local at = 0
			for _, m in Catalog.mountains do if p.unlocked[m.id] then at = m.order end end
			local pass = Catalog.mountains[at + 1]
			local bought = true
			while bought do
				bought = false
				local best: any = nil
				for _, i in Catalog.items do
					-- skis first, then something nice to wear; never spends the lift pass money on it when the goals are done
					local want = if i.kind == "ski" then i.price <= (if pass then pass.price * 0.75 else 1e9) elseif i.kind == "board" then false else i.price <= (if pass then pass.price * 0.12 else 1e9)
					local better = i.kind ~= "ski" or i.order > Catalog.item[p.equipped.ski].order
					if want and better and not p.owned[i.id] and i.price <= p.coins and not (pass and Progress.complete(p, Catalog.mountains[at].id) and p.coins < pass.price * 2 and i.kind ~= "ski") then best = i end
				end
				if best and Progress.buy(p, best.id) then
					bought = true
					log.seconds += 12
					log.gear = log.gear or { log.runs, log.seconds }
					if best.kind then log.skis = log.skis or { log.runs, log.seconds } end
				end
			end
			for _, u in Catalog.upgrades do
				local price = u.prices[(p.upgrades[u.id] or 0) + 1]
				if price and pass and price <= pass.price * 0.2 and p.coins > price * 2 then Progress.upgrade(p, u.id) end
			end
		end
		for at, m in Catalog.mountains do
			local meta = metas[m.id]
			local lays = Layout.build(meta)
			local pass = Catalog.mountains[at + 1]
			log.seconds += 45 -- looking round a new mountain
			for guard = 1, 2000 do
				local nextTrail, mode = nil :: number?, "run"
				local late = guard > 1
				for _, o in m.objectives do
					if not Progress.mountain(p, m.id).done[o.id] and not nextTrail then
						if o.trail and (o.kind ~= "medal" or r:NextNumber() < 0.7) then nextTrail = find(m.id, o.trail); mode = if o.kind == "gates" then "slalom" else "run" end
					end
				end
				if not nextTrail or (late and r:NextNumber() < 0.45) then nextTrail = r:NextInteger(1, #meta.trails); mode = "run" end
				local i = nextTrail :: number
				local t = meta.trails[i]
				local par = Trail.par(lays.trails[i].trail)
				local skill = math.min(1, log.seconds / 14400) -- four hours to get good
				local speed = Progress.stats(p).speed
				local time = par.gold * (1.42 - 0.22 * skill - 0.2 * speed + 0.26 * (r:NextNumber() + r:NextNumber() - 1))
				if r:NextNumber() < 0.16 - 0.08 * skill then time += 6 end -- a fall
				local style, air = 0, 0
				for _ = 1, #t.jumps + 1 do
					if r:NextNumber() < 0.5 + 0.25 * skill then
						local pts = 60 + (330 + 420 * skill) * r:NextNumber() ^ 1.4
						style += pts
						air = math.max(air, pts)
						-- names: flips and big spins come with practice
						local roll = r:NextNumber()
						local name = if roll < 0.08 + 0.2 * skill then "Cork 540 Mute" elseif roll < 0.2 + 0.2 * skill then "Backflip" else "360 Mute"
						Progress.trick(p, m.id, name, pts, false)
					end
				end
				local gates = #lays.trails[i].gates
				local passed = math.max(0, gates - r:NextInteger(0, 9))
				Progress.finishRun(p, m.id, t, { trail = i, mode = mode, time = time, style = style, air = air, gates = if mode == "slalom" then passed else 0, gatesTotal = if mode == "slalom" then gates else 0, medal = if mode == "run" then Trail.medal(lays.trails[i].trail, time) else "none" })
				for k = 1, Layout.FLAKES do
					if r:NextNumber() < 0.42 and #lays.trails[i].flakes >= k then Progress.flake(p, m.id, i, k) end
				end
				log.runs += 1
				log.seconds += time + OVERHEAD
				assert(p.coins >= 0, "negative")
				if Progress.complete(p, m.id) and not log.ready[at] then log.ready[at] = log.runs end
				if pass and Progress.unlock(p, pass.id) then break end
				shop()
				if not pass and Progress.complete(p, m.id) then break end
				assert(guard < 2000, "stuck on " .. m.id)
			end
			log.unlock[at] = { log.runs, log.seconds }
			log.earned[at] = p.earned
		end
		assert(p.crown, "no crown")
		return log
	end
	H.test("balance: an average player's road from the first run to the last summit", function()
		local gear, skis, ready, runs, secs, earned = { 0, 0 }, { 0, 0 }, table.create(10, 0), table.create(10, 0), table.create(10, 0), table.create(10, 0)
		for k = 1, PLAYERS do
			local l = play(k)
			gear[1] += l.gear[1] / PLAYERS
			gear[2] += l.gear[2] / PLAYERS
			skis[1] += l.skis[1] / PLAYERS
			skis[2] += l.skis[2] / PLAYERS
			for i = 1, 10 do
				runs[i] += l.unlock[i][1] / PLAYERS
				ready[i] += l.ready[i] / PLAYERS
				secs[i] += l.unlock[i][2] / PLAYERS
				earned[i] += l.earned[i] / PLAYERS
			end
		end
		print(string.format("        first thing bought after %.1f runs, %.1f minutes; first new skis after %.1f runs, %.1f minutes", gear[1], gear[2] / 60, skis[1], skis[2] / 60))
		print("        mountain        runs  goals by run  minutes   total h   earned there")
		for i, m in Catalog.mountains do
			print(string.format("        %-14s %5.1f  %12.1f  %7.1f   %7.2f   %8.0f   -> %s", m.name, runs[i] - (runs[i - 1] or 0), ready[i] - (runs[i - 1] or 0), (secs[i] - (secs[i - 1] or 0)) / 60, secs[i] / 3600, earned[i] - (earned[i - 1] or 0),
				if i < 10 then Catalog.mountains[i + 1].name .. " (" .. Catalog.mountains[i + 1].price .. ")" else "every summit done"))
		end
		assert(skis[2] / 60 > 3 and skis[2] / 60 < 7, "first gear")
		assert(secs[1] / 60 > 7 and secs[1] / 60 < 14, "second mountain")
		assert(secs[9] / 3600 > 5 and secs[10] / 3600 < 10, "whole game")
		for i = 2, 9 do assert((secs[i] - secs[i - 1]) / 60 < 90, "too long on " .. Catalog.mountains[i].name) end
	end)
end
