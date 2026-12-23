-- Snow spray, weather, sun and camera. The engine half runs against real Roblox classes from Lune with a few fake methods,
-- so a misspelt property fails here.
return function(H)
	local roblox = require("@lune/roblox") :: any
	local V, CF = H.env.Vector3.new, H.env.CFrame
	local slope = function(_: number, z: number): number return 500 - 0.35 * z end -- falls away to the south
	-- stand-in for the engine: the daily circle tipped by latitude and an unknown axial tilt
	local function engine(tilt: number)
		return function(clock: number, lat: number)
			local a, t = clock / 12 * math.pi, math.rad(tilt - lat)
			return V(math.sin(a), -math.cos(a) * math.cos(t), -math.cos(a) * math.sin(t))
		end
	end
	-- Fakes first: a module keeps the workspace and services it was loaded with.
	local saved = { workspace = H.env.workspace, cache = {} :: any, services = {} :: any }
	local function stub(path: string, value: any) saved.cache[path] = H.cache[path] or false; H.cache[path] = value end
	local dm = roblox.Instance.new("DataModel")
	local ws = dm:GetService("Workspace")
	local moved, emitted, played = 0, 0, {}
	roblox.implementMethod("WorldRoot", "Raycast", function(_, from) return { Position = V(from.X, slope(from.X, from.Z) + 0.3, from.Z) } end)
	roblox.implementMethod("WorldRoot", "BulkMoveTo", function(_, parts, frames)
		assert(#parts == #frames and #parts > 0)
		for i, p in parts do p.CFrame = frames[i] end
		moved += #parts
	end)
	-- newer than the class list inside Lune, documented in the Atmosphere API reference
	local start = {}
	roblox.implementProperty("Atmosphere", "StartDistance", function(self) return start[self] or 0 end, function(self, v) start[self] = v end)
	roblox.implementMethod("Trail", "Clear", function() end)
	roblox.implementMethod("ParticleEmitter", "Emit", function(_, n) emitted += n end)
	roblox.implementMethod("Lighting", "GetSunDirection", function(self) return engine(12)(self.ClockTime, self.GeographicLatitude) end)
	roblox.implementMethod("Sound", "Play", function(self) table.insert(played, self.Name) end)
	roblox.implementMethod("SoundService", "PlayLocalSound", function(_, s) table.insert(played, s.Name) end)
	roblox.implementMethod("ContentProvider", "PreloadAsync", function(_, _, cb) cb("", H.env.Enum.AssetFetchStatus.Success) end)
	local terrain = ws:FindFirstChildOfClass("Terrain") or roblox.Instance.new("Terrain")
	terrain.Parent = ws
	roblox.implementProperty("Workspace", "Terrain", function() return terrain end)
	local camera = roblox.Instance.new("Camera")
	camera.Parent = ws
	roblox.implementProperty("Workspace", "CurrentCamera", function() return camera end)
	H.env.workspace = ws
	for _, n in { "Powder", "Sky", "Weather", "CameraRig", "Effects", "RiderView", "Audio" } do stub("src/client/" .. n, nil) end
	H.env.RaycastParams = { new = function() return {} end }
	for _, n in { "Lighting", "SoundService", "ContentProvider" } do saved.services[n] = H.services[n] or false; H.services[n] = dm:GetService(n) end
	local names, cardsMade = {}, 0
	stub("src/client/Assets", {
		simple = function() return false end,
		make = function(name: string, tint: any)
			names[name] = true
			if string.match(name, "^Snow_") then cardsMade += 1 end
			local m, p = roblox.Instance.new("Model"), roblox.Instance.new("MeshPart")
			p.Size, p.Color, p.Parent = V(1, 1, 0.02), tint or H.env.Color3.new(1, 1, 1), m
			roblox.Instance.new("SurfaceAppearance").Parent = p
			return { model = m, parts = { { part = p, offset = CF.new() } } }
		end,
		collect = function(h: any, cf: any, parts: any, frames: any)
			for _, q in h.parts do table.insert(parts, q.part); table.insert(frames, cf * q.offset) end
		end,
	})
	local field = { height = function(_, x, z) return slope(x, z) end }
	local C = H.env.Color3.new
	local look = { kind = "ski", gear = "Ski_3", helmet = "Helmet_1", goggles = "Goggles_1", helmetColor = C(1, 0, 0), lens = C(0, 1, 1), jacket = C(0, 0, 1), accent = C(1, 1, 0), pants = C(0, 0, 0), spray = nil :: any }

	local Powder, Sky = H.require("src/client/Powder"), H.require("src/client/Sky")
	local Weather, Rig = H.require("src/client/Weather"), H.require("src/client/CameraRig")
	local IDS = { "deervalley", "niseko", "courchevel", "valthorens", "kitzbuehel", "whistler", "zermatt", "verbier", "jackson", "chamonix" }
	local UP = V(0, 1, 0.35).Unit

	local function rider(over: any): any
		local p = { kind = "ski", pos = V(0, 500, 0), vel = V(0, -11, 32), yaw = 0, up = UP, pitch = 0, roll = 0, edge = 0.9, crouch = 0.4, tuck = 0, brake = 0, grab = 0, air = false, rail = false, switch = false, crash = 0, slip = -9, spray = 1, surface = 0, time = 0 }
		for k, v in over do p[k] = v end
		return p
	end
	-- rides straight down for `time` seconds and reports what the snow did
	local function ride(p: any, time: number, cap: number, dt: number, amount: number?)
		local sim, high, most, side = Powder.new(cap, 5), 0, 0, 0
		for _ = 1, math.floor(time / dt) do
			p.pos += p.vel * dt
			p.pos = V(p.pos.X, slope(p.pos.X, p.pos.Z), p.pos.Z)
			Powder.ride(sim, "a", p, nil, amount or 1, dt)
			Powder.step(sim, dt, slope)
			most = math.max(most, sim.n)
			for _, c in sim.cards do
				high = math.max(high, c.y - slope(c.x, c.z))
				side += c.x
				assert(c.y == c.y and c.x == c.x, "NaN card")
				assert(c.y >= slope(c.x, c.z) - 1.6, "card fell through the snow")
			end
			table.clear(sim.dead)
		end
		return sim, high, most, side
	end

	H.test("a hard powder carve throws a fan taller than the rider, to the outside, inside the budget", function()
		local _, high, most, side = ride(rider({}), 2, 190, 1 / 60)
		assert(high > 9 and high < 34, "fan height " .. high)
		assert(most > 90 and most <= 190, "cards " .. most)
		-- right turn, sliding left. Heading +Z, so left is +X.
		assert(side > 0, "snow must fly to the outside of the turn")
	end)
	H.test("gentle gliding on groomed snow throws much less than a powder slash", function()
		local calm = ride(rider({ spray = 0.05, edge = 0.1, slip = 0, surface = 1, vel = V(0, -5, 14) }), 2, 190, 1 / 60)
		local wild = ride(rider({}), 2, 190, 1 / 60)
		assert(calm.n * 4 < wild.n, calm.n .. " vs " .. wild.n)
	end)
	H.test("rock gives almost no snow, braking builds a wall, budgets hold at 15 and 144 fps", function()
		local rock = ride(rider({ surface = 2 }), 1.5, 190, 1 / 60)
		assert(rock.n < 40, "rock " .. rock.n)
		local wall = ride(rider({ spray = 0, slip = 0, brake = 1, surface = 1 }), 1, 190, 1 / 60)
		assert(wall.n > 20, "wall " .. wall.n)
		for _, dt in { 1 / 15, 1 / 144 } do
			local _, high, most = ride(rider({}), 2, 48, dt)
			assert(most <= 48 and high > 6 and high < 38, `dt {dt} cards {most} height {high}`)
		end
	end)
	H.test("landing burst always shows, even with a full budget", function()
		local sim = ride(rider({}), 1.5, 48, 1 / 60)
		local before = 0
		for _, c in sim.cards do if c.age == 0 then before += 1 end end
		Powder.burst(sim, V(0, 500, 0), 1, V(0, 0, 20))
		local fresh = 0
		for _, c in sim.cards do if c.age == 0 then fresh += 1 end end
		assert(sim.n == 48 and fresh - before > 15, "fresh " .. fresh)
	end)
	H.test("card frames face the camera and never come out broken", function()
		local sim = ride(rider({}), 1, 190, 1 / 60)
		local cam = CF.lookAt(V(0, 470, 0), V(0, 480, 60))
		for _, c in sim.cards do
			local cf, w, h = Powder.frame(c, cam)
			assert(math.abs(cf.LookVector.Magnitude - 1) < 1e-3 and w > 0 and h > 0 and w < 40)
			local to = (cam.Position - cf.Position).Unit
			assert((-cf.LookVector):Dot(to) > 0.05, "card shows its back")
			local o = Powder.opacity(c, (cf.Position - cam.Position).Magnitude)
			assert(o >= 0 and o <= 1)
		end
		assert(Powder.opacity(sim.cards[1], 1) == 0, "nothing right on the lens")
	end)
	H.test("a second of full spray simulates fast", function()
		local t = os.clock()
		ride(rider({}), 10, 190, 1 / 60)
		assert(os.clock() - t < 3, "too slow " .. os.clock() - t)
	end)

	H.test("weather always snows, repeats exactly, and every mountain gets both calm and storm", function()
		for _, id in IDS do
			local storms, calm, names = 0, 0, {}
			for i = 0, 6000 do
				local t = 1766400000 + i * 7
				local s = Weather.state(id, t)
				assert(s.snow >= 0.16 and s.snow <= 1 and s.fog >= 0 and s.fog <= 1, id)
				assert(s.wind.Magnitude < 60 and s.wind.Magnitude == s.wind.Magnitude, id)
				if s.storm > 0.65 then storms += 1 elseif s.storm < 0.05 then calm += 1 end
				names[s.name] = true
			end
			assert(storms > 60 and storms < 3600, id .. " storm samples " .. storms)
			assert(calm > 600, id .. " calm samples " .. calm)
			assert(names["Light snow"] and names["Blizzard"], id)
			local a, b = Weather.state(id, 1766400123.4), Weather.state(id, 1766400123.4)
			assert(a.snow == b.snow and a.wind == b.wind)
		end
	end)
	H.test("weather changes smoothly from frame to frame", function()
		for _, id in IDS do
			local last = Weather.state(id, 1766400000)
			for i = 1, 6000 do
				local s = Weather.state(id, 1766400000 + i / 30)
				assert(math.abs(s.snow - last.snow) < 0.03 and math.abs(s.fog - last.fog) < 0.03 and (s.wind - last.wind).Magnitude < 2.2, id .. " jumps at " .. i)
				last = s
			end
		end
	end)

	H.test("the sun lands within a degree of the photo's sun on every mountain, whatever the tilt", function()
		for _, tilt in { -23.5, 0, 23.5 } do
			for i, id in IDS do
				local want = Sky.sunVector(152 + i, Sky.elevation(id))
				local e = Sky.elevation(id)
				assert(e >= 34 and e <= 44)
				local clock, lat, miss = Sky.solveSun(want, engine(tilt))
				assert(clock > 6 and clock < 18 and math.abs(lat) <= 90 and miss < 1, `{id} tilt {tilt} misses by {miss}`)
			end
		end
	end)
	H.test("moods fade without steps", function()
		for _, id in IDS do
			local last = Sky.blend(id, 0, 0)
			for t = 1, 2000 do
				local m = Sky.blend(id, t, 0)
				assert(math.abs(m.brightness - last.brightness) < 0.02 and math.abs(m.density - last.density) < 0.01, id)
				last = m
			end
		end
	end)

	H.test("camera stays above the snow, behind the rider, at any frame rate", function()
		local bumpy = function(x: number, z: number): number return 500 - 0.45 * z + 7 * math.sin(z / 23) + 5 * math.sin(x / 17) end
		for _, dt in { 1 / 20, 1 / 60, 1 / 144 } do
			local s = { pos = V(0, 0, 0), vel = V(0, -20, 45), yaw = 0, edge = 0, air = false, crash = 0, surface = 1 }
			local rig = Rig.new(s, bumpy)
			local lastPos: any = nil
			for i = 1, math.floor(12 / dt) do
				local t = i * dt
				s.edge = math.sin(t * 1.4)
				s.vel = V(26 * math.sin(t * 1.4), -20, 45)
				s.pos += s.vel * dt
				s.air = t % 4 > 3
				s.pos = V(s.pos.X, bumpy(s.pos.X, s.pos.Z) + (if s.air then 8 * math.sin((t % 1) * math.pi) else 0), s.pos.Z)
				if t % 4 < dt then Rig.punch(rig, 1) end
				local cf, fov = Rig.advance(rig, dt, s, bumpy)
				local c = cf.Position
				assert(c.Y > bumpy(c.X, c.Z) + 1, `under the snow at {t}`)
				assert(fov > 60 and fov < 106 and cf.LookVector.Magnitude > 0.99)
				local d = (c - s.pos).Magnitude
				assert(d > 6 and d < 48, "distance " .. d)
				if t > 1 then
					assert(cf.LookVector:Dot((s.pos + V(0, 2.5, 0) - c).Unit) > 0.7, "rider left the frame")
					assert((c - lastPos).Magnitude < 150 * dt + 2.5, "camera jumped")
				end
				lastPos = c
			end
		end
	end)
	H.test("camera leans with the carve and opens up with speed", function()
		local function settle(speed: number, edge: number)
			local s = { pos = V(0, 500, 0), vel = V(0, -0.35 * speed, speed), yaw = 0, edge = edge, air = false, crash = 0, surface = 1 }
			local rig, cf, fov = Rig.new(s, slope), nil :: any, 0
			for _ = 1, 240 do
				s.pos += s.vel / 60
				s.pos = V(s.pos.X, slope(s.pos.X, s.pos.Z), s.pos.Z)
				cf, fov = Rig.advance(rig, 1 / 60, s, slope)
			end
			return cf, fov, rig
		end
		local _, slow = settle(12, 0)
		local _, fast = settle(80, 0)
		assert(fast > slow + 15)
		local _, _, r = settle(60, 1)
		assert(r.roll < -0.05, "leans into a right turn")
	end)

	-- ---------------------------------------------------------------- engine half
	H.test("sky applies every property and puts the sun in place", function()
		Sky.apply({ id = "zermatt", sun = { 159, 42 } })
		Weather.start("zermatt", field)
		for i = 1, 40 do Weather.step(1 / 30, CF.new(0, 520, i), 1766400000 + i); Sky.step(1 / 30, 1766400000 + i) end
		local L = dm:GetService("Lighting")
		assert(engine(12)(L.ClockTime, L.GeographicLatitude):Dot(Sky.sunVector(159, Sky.elevation("zermatt"))) > 0.9998)
		assert(L:FindFirstChildOfClass("Atmosphere").Density > 0.2 and L:FindFirstChildOfClass("BloomEffect") and terrain:FindFirstChildOfClass("Clouds"))
		local snowing = 0
		for _, d in ws.Weather:GetDescendants() do
			if d.ClassName == "ParticleEmitter" then assert(d.Rate <= 400); snowing += d.Rate end
		end
		assert(snowing > 300, "flakes per second " .. snowing)
	end)
	H.test("effects draw a run with landings, other riders and quality changes inside their pools", function()
		local E, R = H.require("src/client/Effects"), H.require("src/client/RiderView")
		E.init()
		E.setField(field)
		local me, other = R.new(look), R.new(look)
		other:setName("Tester")
		for q = 3, 1, -1 do
			E.setQuality(q)
			local p = rider({})
			for i = 1, 200 do
				p.pos += p.vel / 60
				p.pos = V(p.pos.X, slope(p.pos.X, p.pos.Z) + (if i > 120 and i < 150 then 6 else 0), p.pos.Z)
				p.air = i > 120 and i < 150
				p.kind = if i > 180 then "board" else "ski"
				look.spray = if i > 60 then C(1, 0.4, 0.8) else nil
				if i == 150 then E.burst(p.pos, 0.9) end
				local far = table.clone(p)
				far.pos += V(30, 0, 60)
				far.pos = V(far.pos.X, slope(far.pos.X, far.pos.Z), far.pos.Z)
				if p.kind == "ski" then me:update(p, 1 / 60, 1); other:update(far, 1 / 60, 0.5) end
				E.rider(0, p, look, true, 1 / 60)
				E.rider(4, far, look, false, 1 / 60)
				local cam = CF.lookAt(p.pos + V(0, 9, -16), p.pos + V(0, 2, 10))
				Weather.step(1 / 60, cam, 1766400000 + i / 60)
				E.step(1 / 60, cam)
			end
			local shown, trails = 0, 0
			for _, d in ws.Effects:GetDescendants() do
				if d.ClassName == "MeshPart" and d.Transparency < 1 then shown += 1 end
				if d.ClassName == "Trail" then trails += 1 end
				if d.ClassName == "ParticleEmitter" then assert(d.Rate <= 400) end
			end
			assert(shown <= E.BUDGET[q].cards + E.BUDGET[q].streaks + 2, `quality {q} shows {shown}`)
			assert(trails == 2, "tracks " .. trails)
		end
		assert(moved > 10000 and emitted > 0, "nothing moved")
		assert(names["Ski_3"] and names["Helmet_1"] and names["Pole"] and names["Snow_15"] and names["Rider_Torso"])
		assert(cardsMade < 420, "cards built " .. cardsMade)
		look.kind, look.gear = "board", "Board_2"
		me:setLook(look)
		assert(names["Board_2"])
		me:update(rider({ kind = "board" }), 1 / 60, 1)
		me:update(rider({ kind = "board" }), 1 / 60, 0)
		me:destroy()
		other:destroy()
		E.forget(4)
		E.setField(field)
	end)
	H.test("live camera and sound run", function()
		local A = H.require("src/client/Audio")
		A.init()
		H.env.task.wait()
		for _, n in { "finish", "coin", "unlock", "land", "crash", "click", "gate" } do A.play(n) end
		local p = rider({})
		Rig.reset(p)
		for _ = 1, 60 do
			A.rider(p, 1 / 60)
			A.step(1 / 60, V(20, 0, 0))
			Rig.step(1 / 60, p, field, { look = H.env.Vector2.new(0.4, 0) })
		end
		Rig.kick(0.8)
		Rig.orbit(1 / 60, p.pos, field)
		assert(camera.CameraType == H.env.Enum.CameraType.Scriptable and camera.CFrame.Position.Y > slope(0, camera.CFrame.Position.Z))
		assert(#played >= 7)
		local fast, slow = A.mix(p), A.mix(rider({ vel = V(0, 0, 4), spray = 0 }))
		assert(fast.rush[1] > slow.rush[1] and fast.carve[1] > slow.carve[1])
		A.setVolume(0)
	end)

	H.test("thrown snow never hides your own rider", function()
		local F = H.require("src/client/Effects")
		local eyeAt, me = V(0, 6, -14), V(0, 0, 0)
		assert(F.clearView(eyeAt, me, V(0, 3.8, -5), 3) < 0.2, "a cloud right in front of the rider stays thick")
		assert(F.clearView(eyeAt, me, V(9, 3, -2), 3) == 1, "snow beside the rider fades")
		assert(F.clearView(eyeAt, me, V(0, 3, 6), 3) == 1, "snow behind the rider fades")
	end)
	H.test("sounds: the right recording is picked, a wrong one never", function()
		local L = H.require("src/shared/SoundLibrary")
		local cue = {}
		for _, c in L.CUES do cue[c.name] = c end
		local function best(name, titles)
			local list = {}
			for i, t in titles do table.insert(list, { Id = tostring(i), Title = t, Duration = math.max(cue[name].min, 1) }) end
			local r = L.rank(cue[name], list)
			return r[1] and titles[r[1].id]
		end
		assert(best("carve", { "Jet Ski Pass By (SFX)", "Ski Lift Motor Hum", "Skiing Downhill Slide 2 (SFX)", "Snow Footsteps Walking" }) == "Skiing Downhill Slide 2 (SFX)")
		assert(best("air", { "Wind Chimes Gentle", "Window Slam", "Blizzard Wind Howling Mountain (SFX)" }) == "Blizzard Wind Howling Mountain (SFX)")
		assert(best("crash", { "Explosion Body Fall", "Man Scream Fall", "Body Fall On Dirt 3 (SFX)" }) == "Body Fall On Dirt 3 (SFX)")
		assert(best("coin", { "Church Bell Toll", "Slot Machine Coins" }) == nil)
		assert(L.publisher({ CreatorType = "User", CreatorTargetId = 1, Name = "Roblox" }) and L.publisher({ CreatorType = "User", CreatorTargetId = 77, Name = "ProSoundEffects" }))
		assert(not L.publisher({ CreatorType = "Group", CreatorTargetId = 1, Name = "Roblox" }) and not L.publisher(nil))
		for _, files in H.require("src/client/Audio").FILES do
			for _, f in files do assert(not string.find(f, "explosion"), f) end
		end
	end)

	for k, v in saved.cache do H.cache[k] = v or nil end
	for k, v in saved.services do H.services[k] = v or nil end
	H.env.workspace, H.env.RaycastParams = saved.workspace, nil
end
