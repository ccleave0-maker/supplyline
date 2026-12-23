-- Ride physics, tricks, body pose and packets. Rides every trail of every mountain with a simple autopilot.
local fs = require("@lune/fs")
local IDS = { "deervalley", "niseko", "courchevel", "valthorens", "kitzbuehel", "whistler", "zermatt", "verbier", "jackson", "chamonix" }

return function(H)
	local V3 = H.env.Vector3.new
	local Ride, Features, Tricks, Pose, Packet = H.require("src/shared/Ride"), H.require("src/shared/Features"), H.require("src/shared/Tricks"), H.require("src/shared/Pose"), H.require("src/shared/Packet")
	local pi, sin, cos, abs, atan2, max, min = math.pi, math.sin, math.cos, math.abs, math.atan2, math.max, math.min
	local function wrap(a) return (a + pi) % (2 * pi) - pi end
	local STATS = { speed = 0.3, turn = 0.4, pop = 0.4, float = 0.4, spin = 0.4 }
	local BEST = { speed = 1, turn = 1, pop = 1, float = 1, spin = 1 }
	local function input(t)
		local r = { turn = 0, tuck = false, brake = false, jump = false, spin = 0, flip = 0, grab = 0, look = nil }
		for k, v in t or {} do r[k] = v end
		return r
	end
	-- a plane that drops toward +X
	local function plane(slope, surface)
		local n = V3(slope, 1, 0).Unit
		return {
			height = function(_, x) return 1500 - slope * x end,
			normal = function() return n end,
			surface = function() return surface or 1 end,
			inside = function(_, x, z) return abs(x) < 2500 and abs(z) < 2500 end,
		}
	end
	local function empty(jumps) return { trails = { { jumps = jumps or {}, points = {} } } } end
	local function down(slope, surface, jumps, trees)
		local f = plane(slope, surface)
		return f, Features.new(empty(jumps), trees or {}, {}, f)
	end
	local function spawn(x, slope, yaw) return { pos = V3(x, 1500 - slope * x, 0), yaw = yaw or pi / 2 } end
	local function run(s, inp, seconds, f, ft, dt, each)
		dt = dt or 1 / 60
		for i = 1, math.floor(seconds / dt + 0.5) do
			Ride.step(s, if type(inp) == "function" then inp(s, i * dt) else inp, dt, f, ft)
			assert(s.pos.X == s.pos.X and s.pos.Y == s.pos.Y and s.yaw == s.yaw and s.speed < 200, "bad state")
			if each then each(s) end
		end
		return s
	end
	local function take(s, kind) for _, e in s.events do if e.kind == kind then return e end end return nil end

	local report = {}
	H.test("glide speeds: cruise, tuck, top gear, powder, rock", function()
		local function top(kind, stats, slope, surface, inp)
			local f, ft = down(slope, surface)
			return run(Ride.new(kind, stats, spawn(-2200, slope)), input(inp), 24, f, ft, 1 / 30).speed
		end
		local cruise, tuck, steep = top("ski", STATS, 0.35, 1), top("ski", STATS, 0.35, 1, { tuck = true }), top("ski", BEST, 0.7, 1, { tuck = true })
		local board, powder, rock = top("board", STATS, 0.35, 1), top("ski", STATS, 0.35, 0), top("ski", STATS, 0.35, 2)
		print(string.format("        cruise %.0f, tuck %.0f, best gear on a steep %.0f, board %.0f, powder %.0f, rock %.0f", cruise, tuck, steep, board, powder, rock))
		assert(cruise > 45 and cruise < 75 and tuck > cruise * 1.12 and steep > 92 and steep <= 112)
		assert(board < cruise and powder < cruise - 4 and rock < powder)
	end)
	H.test("same ride at 30, 60, 144 and 240 fps", function()
		local f, ft = down(0.35)
		local ref
		for _, fps in { 240, 144, 60, 30 } do
			local s = run(Ride.new("ski", STATS, spawn(-2200, 0.35)), function(_, t) return input({ turn = if t < 4 then 0 else sin(t * 1.3) }) end, 12, f, ft, 1 / fps)
			ref = ref or s.pos
			assert((s.pos - ref).Magnitude < 0.04 * (ref - V3(-2200, 1500 + 770, 0)).Magnitude, `{fps} fps drifts {(s.pos - ref).Magnitude}`)
		end
	end)
	H.test("carving: right input turns right, skis turn quicker than boards, brakes stop", function()
		local f, ft = down(0.3)
		local first = {}
		for _, kind in { "ski", "board" } do
			local s = run(Ride.new(kind, STATS, spawn(-2000, 0.3)), input(), 8, f, ft)
			local y = s.yaw
			run(s, input({ turn = 1 }), 0.6, f, ft)
			first[kind] = wrap(y - s.yaw)
			assert(first[kind] > 0.3 and s.edge > 0.5 and s.spray > 0.2, kind .. " did not carve right")
			assert(s.pos.Z > 0, "right of +X travel is +Z")
			run(s, input(), 3, f, ft)
			local v = s.speed
			run(s, input({ brake = true }), 0.8, f, ft)
			if kind == "board" then assert(abs(s.slip) > 10, "a braking board skids") end
			run(s, input({ brake = true }), 3, f, ft)
			assert(s.speed < 12 and v > 35, `{kind} still at {s.speed} after braking from {v}`)
		end
		assert(first.ski > first.board * 1.1)
	end)
	H.test("ice slides wider than groomed", function()
		local function width(surface)
			local f, ft = down(0.3, surface)
			local s = Ride.new("ski", STATS, spawn(-2000, 0.3))
			run(s, input(), 6, f, ft)
			local a = atan2(s.vel.X, s.vel.Z)
			run(s, input({ turn = 1 }), 0.8, f, ft)
			return wrap(a - atan2(s.vel.X, s.vel.Z))
		end
		assert(width(3) < width(1) * 0.92)
	end)
	H.test("standing start from any direction gets moving downhill", function()
		for _, kind in { "ski", "board" } do
			for i = 0, 7 do
				for _, slope in { 0.06, 0.4 } do
					local f, ft = down(slope)
					local s = run(Ride.new(kind, STATS, spawn(-1000, slope, i * pi / 4)), input(), 9, f, ft)
					assert(s.speed > 7 and s.pos.X > -1000, `{kind} stuck facing {i * 45} on {slope}: {s.speed}`)
				end
			end
		end
	end)
	H.test("ollie, spins, flips, grabs and crashes", function()
		local f, ft = down(0.45, 1, { { x = -400, z = 0, yaw = pi / 2, size = 2, rail = false } })
		local function jump(kind, air)
			local s = Ride.new(kind, BEST, spawn(-800, 0.45))
			local out = {}
			run(s, function(s2) return if s2.air then air(s2) else input({ jump = s2.pos.X > -400 and s2.pos.X < -371 }) end, 15, f, ft, 1 / 60, function(q)
				for _, e in q.events do table.insert(out, e) end
				table.clear(q.events)
			end)
			return out, s
		end
		local function find(list, kind) for _, e in list do if e.kind == kind then return e end end return nil end
		local plain = jump("ski", function() return input() end)
		assert(find(plain, "takeoff") and find(plain, "land").clean and not find(plain, "crash"), "a straight air lands clean")
		local spun = find(jump("ski", function(s) return input({ spin = if s.spin < 2 * pi - 0.9 then 1 else 0, grab = 1 }) end), "trick")
		local flip = find(jump("board", function(s) return input({ flip = if abs(s.flips) < 2 * pi - 0.9 then -1 else 0, grab = 2 }) end), "trick")
		print("        " .. spun.name .. " " .. spun.points .. ", " .. flip.name .. " " .. flip.points)
		assert(string.find(spun.name, "360 Mute") and spun.clean, "360 mute: " .. spun.name)
		assert(string.find(flip.name, "Backflip Method") and flip.points > spun.points)
		assert(find(jump("ski", function(s) return input({ flip = if abs(s.flips) < pi then 1 else 0.02 }) end), "crash"), "half a flip must crash")
		local s = Ride.new("board", STATS, spawn(-900, 0.45))
		run(s, function(_, t) return input({ jump = t > 3 and t < 3.5 }) end, 3.7, f, ft)
		assert(s.air and take(s, "takeoff"), "ollie leaves the snow")
	end)
	H.test("kicker surface matches its size", function()
		for size = 0, 2 do
			local f, ft = down(0.3, 1, { { x = 0, z = 0, yaw = pi / 2, size = size, rail = false } })
			local k, r = Features.KICK[size + 1], ft.kickers[1]
			local lip = r.cf * V3(0, k[3], -k[1])
			local foot = r.cf * V3(0, 0, 0)
			local h, slope, along = ft:kick(1, lip.X - 0.02, lip.Z)
			assert(abs(h - lip.Y) < 0.1 and abs(along - k[1]) < 0.1 and slope > -0.3, `lip {h} {lip.Y} {along}`)
			assert(abs((ft:kick(1, foot.X, foot.Z)) - foot.Y) < 0.05)
			assert(ft:kickerAt(lip.X - 1, k[2] / 2 - 0.5) == 1 and ft:kickerAt(lip.X - 1, k[2] / 2 + 0.5) == 0)
		end
	end)
	H.test("rails: ride up, slide, spin out", function()
		for _, kind in { "ski", "board" } do
			local f, ft = down(0.3, 1, { { x = 0, z = 2, yaw = pi / 2, size = 1, rail = true } })
			local s = Ride.new(kind, STATS, spawn(-300, 0.3))
			local on, name = 0, nil
			run(s, function(q) return input({ turn = if q.rail then 1 else 0 }) end, 11, f, ft, 1 / 60, function(q)
				if q.rail and q.railTime > 0 then on += 1; assert(abs(q.pos.Y - ft:railHeight(1, q.railAlong)) < 0.01) end
				for _, e in q.events do if e.kind == "railEnd" then name = e.name end end
				table.clear(q.events)
			end)
			assert(on > 20 and name and name ~= "50-50", `{kind} rail: {on} frames, {name}`)
		end
	end)
	H.test("trees stop you, near misses pay, the edge of the map holds", function()
		local f, ft = down(0.35, 1, nil, { { x = 0, y = 1500, z = 0, scale = 1.2 } })
		local s = run(Ride.new("ski", STATS, spawn(-600, 0.35)), input(), 20, f, ft)
		assert(take(s, "crash") and take(s, "recover") and s.crashTime == 0 and s.speed > 10, "crash, tumble, get up, go on")
		local sp = spawn(-600, 0.35)
		sp.pos += V3(0, 0, 2.6)
		s = run(Ride.new("ski", STATS, sp), input(), 14, f, ft)
		assert(not take(s, "crash") and take(s, "trick").name == "Near Miss")
		s = Ride.new("ski", BEST, { pos = V3(2100, 1500 - 735, 0), yaw = pi / 2 })
		run(s, input({ tuck = true }), 30, f, ft, 1 / 30, function(q) assert(q.pos.X < 2480, "left the map") end)
	end)
	H.test("trick names and prices climb", function()
		local function t(over) local a = { kind = "ski", spin = 0, flips = 0, grabs = { 0, 0, 0, 0 }, airTime = 1, fromSwitch = false, toSwitch = false, drop = 0 }; for k, v in over do a[k] = v end; return Tricks.name(a) end
		local last = 0
		for i = 1, 8 do
			local n, p = t({ spin = i * pi * 0.97 })
			assert(n == tostring(i * 180) and p > last, n)
			last = p
		end
		assert(t({ spin = 4 * pi, flips = -2 * pi }) == "Cork 720" and t({ spin = 6 * pi, flips = 4 * pi }) == "Double Cork 1080")
		assert(t({ flips = 2 * pi }) == "Frontflip" and t({ kind = "board", spin = -2 * pi, grabs = { 0, 1, 0, 0 } }) == "Frontside 360 Method")
		assert(t({}) == "" and t({ airTime = 2 }) == "Big Air" and t({ airTime = 2, drop = 90 }) == "Cliff Drop")
	end)

	-- ---------------------------------------------------------------- body
	local R = H.env.Random.new(5)
	local function pose(over)
		local up = V3(R:NextNumber(-0.5, 0.5), 1, R:NextNumber(-0.5, 0.5)).Unit
		local yaw, v = R:NextNumber(-3.14, 3.14), R:NextNumber(0, 100)
		local p = {
			kind = "ski", pos = V3(R:NextNumber(-2000, 2000), R:NextNumber(100, 3000), R:NextNumber(-2000, 2000)), vel = V3(sin(yaw + R:NextNumber(-0.6, 0.6)), -0.3, cos(yaw)) * v, yaw = yaw, up = up,
			pitch = 0, roll = 0, edge = R:NextNumber(-1, 1), crouch = R:NextNumber(0, 1), tuck = 0, brake = 0, grab = 0, air = false, rail = false, switch = false, crash = 0,
			slip = R:NextNumber(-30, 30), spray = R:NextNumber(0, 1), surface = R:NextInteger(0, 3), time = R:NextNumber(0, 200),
		}
		for k, val in over or {} do p[k] = val end
		return p
	end
	local function wild(kind)
		local air = R:NextNumber() < 0.4
		return pose({ kind = kind, air = air, rail = not air and R:NextNumber() < 0.1, grab = if air then R:NextInteger(0, 4) else 0, pitch = if air then R:NextNumber(-3, 3) else 0, roll = if air then R:NextNumber(-1, 1) else 0,
			tuck = if R:NextNumber() < 0.3 then R:NextNumber() else 0, brake = if R:NextNumber() < 0.3 then R:NextNumber() else 0, switch = R:NextNumber() < 0.2, crash = if R:NextNumber() < 0.15 then R:NextNumber() else 0 })
	end
	H.test("limbs keep their length and boots stay on the gear (900 random poses)", function()
		local worst = 0
		for n = 1, 900 do
			local kind = if n % 2 == 0 then "ski" else "board"
			local p = wild(kind)
			local b = Pose.solve(p)
			for _, part in Pose.PARTS[kind] do
				local cf = b[part.key]
				assert(cf, "no " .. part.key)
				assert(abs(cf.UpVector:Dot(cf.LookVector)) < 1e-3 and abs(cf.RightVector.Magnitude - 1) < 1e-3 and (cf.Position - p.pos).Magnitude < 9, part.key .. " is off")
			end
			for i, s in { "_L", "_R" } do
				local side = if i == 1 then -1 else 1
				local hip, knee = b["Rider_Thigh" .. s].Position, b["Rider_Shin" .. s].Position
				local ankle = b["Rider_Shin" .. s] * V3(0, -Pose.SHIN, 0)
				local boot = if kind == "ski" then b["Ski" .. s] * V3(0, Pose.ANKLE, 0.05) else b.Board * V3(0, Pose.ANKLE, side * Pose.BOARD_TOES * Pose.BINDING)
				local sh, el, wr = b["Rider_UpperArm" .. s].Position, b["Rider_Forearm" .. s].Position, b["Rider_Hand" .. s].Position
				worst = max(worst, (ankle - boot).Magnitude, abs((hip - knee).Magnitude - Pose.THIGH), abs((sh - el).Magnitude - Pose.UPPER), abs((el - wr).Magnitude - Pose.FORE))
				worst = max(worst, (b.Rider_Pelvis * V3(side * Pose.HIP, 0, 0) - hip).Magnitude, (b.Rider_Torso * V3(side * Pose.SHOULDER, Pose.SHOULDER_Y, 0) - sh).Magnitude)
			end
		end
		print(string.format("        worst gap %.4f studs", worst))
		assert(worst < 0.06, "gap " .. worst)
	end)
	H.test("body posture reads right", function()
		local flat = { up = V3(0, 1, 0), yaw = pi, vel = V3(0, 0, -50), pos = V3(0, 0, 0), slip = 0, time = 0, crouch = 0.2 }
		local function at(kind, over) local o = table.clone(flat); o.kind = kind; for k, v in over do o[k] = v end; return Pose.solve(pose(o)) end
		for _, kind in { "ski", "board" } do
			local stand, right, left = at(kind, { edge = 0 }), at(kind, { edge = 0.9 }), at(kind, { edge = -0.9 })
			assert(stand.Rider_Head.Position.Y > 3.6 and stand.Rider_Head.Position.Y < 5.2, "standing height " .. stand.Rider_Head.Position.Y)
			assert(right.Rider_Pelvis.Position.X > 0.8 and left.Rider_Pelvis.Position.X < -0.8, kind .. " leans into the turn")
			assert(right.Rider_Head.Position.Y < stand.Rider_Head.Position.Y)
		end
		local tuck = at("ski", { edge = 0, tuck = 1 })
		assert(tuck.Rider_Head.Position.Y < 3.6 and tuck.Rider_Head.LookVector.Z < -0.75, "tuck is low and looks ahead")
		local b = at("board", { edge = 0 })
		assert(b.Rider_Head.LookVector.Z < -0.6, "boarder looks at the nose")
		assert(b.Rider_Torso.LookVector.X > 0.3 and b.Rider_Torso.LookVector.Z < -0.2, "chest over the toes, open to the nose")
		assert(b.Rider_Hand_L.Position.Z < -0.8 and b.Rider_Hand_R.Position.Z > 0.6, "arms over nose and tail")
	end)
	H.test("grabbing hand reaches the gear", function()
		for _, kind in { "ski", "board" } do
			for g = 1, 4 do
				local b = Pose.solve(pose({ kind = kind, air = true, grab = g, edge = 0, up = V3(0, 1, 0), crouch = 1, yaw = pi, vel = V3(0, 0, -60) }))
				local best = 9
				for _, s in { "_L", "_R" } do
					local tip = b["Rider_Hand" .. s] * V3(0, -Pose.HAND, 0)
					for _, name in if kind == "ski" then { "Ski_L", "Ski_R" } else { "Board" } do
						local l = b[name]:PointToObjectSpace(tip)
						best = min(best, max(abs(l.X) - (if kind == "ski" then 0.3 else 0.62), abs(l.Y) - 0.35, abs(l.Z) - 2.8))
					end
				end
				assert(best < 0.3, `{kind} grab {g} misses by {best}`)
			end
		end
	end)
	H.test("packet round trip in 36 bytes", function()
		for n = 1, 200 do
			local p = wild(if n % 2 == 0 then "ski" else "board")
			local b = Packet.encode(p)
			assert(buffer.len(b) == Packet.SIZE and Packet.SIZE <= 40)
			local q, o = Packet.decode(b, 0)
			assert(o == Packet.SIZE and q.kind == p.kind and q.air == p.air and q.rail == p.rail and q.switch == p.switch and q.grab == p.grab and q.surface == p.surface)
			assert((q.pos - p.pos).Magnitude < 0.01 and (q.vel - p.vel).Magnitude < 0.05 and (q.up - p.up).Magnitude < 0.03 and abs(wrap(q.yaw - p.yaw)) < 0.001 and abs(wrap(q.pitch - p.pitch)) < 0.001)
			for _, k in { "edge", "crouch", "tuck", "brake", "crash", "spray" } do assert(abs(q[k] - p[k]) < 0.01, k) end
		end
		Packet.decode(buffer.create(Packet.SIZE), 0)
	end)

	-- ---------------------------------------------------------------- the real mountains
	local function autopilot(s, pts, hint, wide)
		-- look down the line, further when faster
		local ahead = min(#pts, hint + 1 + math.floor(s.speed / 26))
		local d = pts[ahead] - s.pos
		local want = atan2(d.X, d.Z)
		local yaw = s.yaw + (if s.switch then pi else 0)
		local err = wrap(yaw - want) -- + = target is to the right
		local far = min(#pts, hint + 6)
		local a, b = pts[far] - pts[max(1, far - 3)], pts[min(#pts, hint + 2)] - pts[hint]
		local bend = abs(wrap(atan2(a.X, a.Z) - atan2(b.X, b.Z)))
		local limit = max(20, 74 - bend * 34 - (if wide > 24 then 25 else 0))
		return input({ turn = if s.air then 0 else math.clamp(err * 2.4, -1, 1), brake = s.speed > limit, tuck = s.speed < 34 and abs(err) < 0.3 })
	end
	local Field = if fs.isFile("src/shared/Field.luau") then H.require("src/shared/Field") else nil
	H.test("free ski: wander off every trail for minutes, never leave the map, always get up again", function()
		for m, id in { "niseko", "verbier", "chamonix" } do
			local pack = H.folder("src/data/packs/" .. id)
			local field, meta = Field.fromPack(pack), Field.meta(H.services.HttpService:JSONDecode(pack:FindFirstChild("meta").Value))
			local Codec = H.require("src/shared/Codec")
			local trees, rocks = Field.things(Codec.inflate(Codec.chunks(pack, "place")), meta.trees, meta.rocks)
			local ft, seed = Features.new(meta, trees, rocks, field), m * 7919
			local function roll() seed = (seed * 48271) % 2147483647; return seed / 2147483647 * 2 - 1 end -- the same ride every time
			local top = 1
			for i, t in meta.trails do if t.points[2].Y > meta.trails[top].points[2].Y then top = i end end
			local a = meta.trails[top].points[2]
			local s = Ride.new("ski", STATS, { pos = a, yaw = roll() * pi })
			local want, crashes, up, far = 0, 0, 0, 0
			for i = 1, 30 * 180 do
				if i % 90 == 1 then want = roll() * 0.7 end
				Ride.step(s, input({ turn = want, brake = s.speed > 60 }), 1 / 30, field, ft)
				assert(s.pos.X == s.pos.X and abs(s.pos.X) < 2560 and abs(s.pos.Z) < 2560, id .. ": left the map")
				assert(s.pos.Y > field:height(s.pos.X, s.pos.Z) - 0.6, id .. ": under the snow")
				far = max(far, (s.pos - a).Magnitude)
				for _, e in s.events do if e.kind == "crash" then crashes += 1 elseif e.kind == "recover" then up += 1 end end
				table.clear(s.events)
			end
			assert(far > 150, id .. ": went nowhere"); assert(crashes - up <= 1, id .. ": stayed down after a crash")
			print(string.format("        %-9s %4.0f studs from the top, %d crashes, %d times back up", id, far, crashes, up))
		end
	end)
	for _, id in IDS do
		if not Field or not fs.isFile(`src/data/packs/{id}/meta.txt`) then print("        (no pack for " .. id .. " yet)"); continue end
		H.test("autopilot rides every trail of " .. id, function()
			local clock = os.clock()
			local pack = H.folder("src/data/packs/" .. id)
			local field = Field.fromPack(pack)
			local meta = Field.meta(H.services.HttpService:JSONDecode(pack:FindFirstChild("meta").Value))
			local Codec = H.require("src/shared/Codec")
			local trees, rocks = Field.things(Codec.inflate(Codec.chunks(pack, "place")), meta.trees, meta.rocks)
			local ready = os.clock()
			local ft = Features.new(meta, trees, rocks, field)
			local built = os.clock() - ready
			local total, airs, crashes, tops, times, bigAir, rails = 0, 0, 0, 0, {}, 0, 0
			for n, t in meta.trails do
				local pts = t.points
				local d = pts[4] - pts[2]
				local s = Ride.new(if n % 2 == 0 then "board" else "ski", STATS, { pos = pts[2], yaw = atan2(d.X, d.Z) })
				local hint, still, clockTime = 2, 0, 0
				local len = 16 * (#pts - 1)
				while hint < #pts - 2 do
					local best, bd = hint, 1e9
					for i = hint, min(#pts, hint + 8) do
						local q = pts[i] - s.pos
						local dd = q.X * q.X + q.Z * q.Z
						if dd < bd then best, bd = i, dd end
					end
					hint = best
					Ride.step(s, autopilot(s, pts, hint, math.sqrt(bd)), 1 / 30, field, ft)
					clockTime += 1 / 30
					tops = max(tops, s.speed)
					bigAir = max(bigAir, s.airTime)
					assert(s.pos.X == s.pos.X and abs(s.pos.X) < 2560 and abs(s.pos.Z) < 2560, t.name .. ": left the mountain")
					assert(s.pos.Y > field:height(s.pos.X, s.pos.Z) - 0.6, t.name .. ": under the snow")
					for _, e in s.events do
						if e.kind == "takeoff" then airs += 1 elseif e.kind == "crash" then crashes += 1 elseif e.kind == "rail" then rails += 1 end
					end
					table.clear(s.events)
					still = if s.speed < 4 and s.crashTime <= 0 then still + 1 / 30 else 0
					assert(still < 5, `{t.name}: stuck at point {hint} of {#pts}`)
					assert(clockTime < 40 + len / 14, `{t.name}: too slow, point {hint} of {#pts} after {clockTime} s`)
				end
				total += len
				table.insert(times, clockTime)
			end
			local sum = 0
			for _, v in times do sum += v end
			table.sort(times)
			print(string.format("        %-11s %d trails, %5.1f km, runs %3.0f-%3.0f s, average %2.0f studs/s, top %3.0f, %3d airs (longest %.1f s), %d rails, %d crashes; features built in %.0f ms, %.1f s test", id, #times, total / 1000, times[1], times[#times], total / sum, tops, airs, bigAir, rails, crashes, built * 1000, os.clock() - clock))
			table.insert(report, id)
		end)
	end
end
