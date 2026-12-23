-- The parts-only look for places where Roblox refuses runtime meshes: right size, light, opaque, tintable, and a forest within its budget.
return function(H)
	local V3, CF = H.env.Vector3.new, H.env.CFrame
	local head = H.services.HttpService:JSONDecode(H.folder("src/data/assets"):FindFirstChild("head").Value)
	local Simple = H.require("src/client/Simple")
	local made = {}
	for name, infos in head.assets do made[name] = Simple.make(name, infos) end

	-- corners of a part's real shape, in the asset's space
	local SHAPES = {
		Wedge = { V3(-1, -1, -1), V3(1, -1, -1), V3(-1, -1, 1), V3(1, -1, 1), V3(-1, 1, 1), V3(1, 1, 1) },
		CornerWedge = { V3(-1, -1, -1), V3(1, -1, -1), V3(-1, -1, 1), V3(1, -1, 1), V3(1, 1, -1) },
		Block = {}, Ball = {},
	}
	for x = -1, 1, 2 do for y = -1, 1, 2 do for z = -1, 1, 2 do table.insert(SHAPES.Block, V3(x, y, z)) end end end
	for i = 0, 11 do for j = 0, 11 do
		local a, b = i / 11 * math.pi, j / 6 * math.pi
		table.insert(SHAPES.Ball, V3(math.sin(a) * math.cos(b), math.cos(a), math.sin(a) * math.sin(b)))
	end end
	local function extent(list)
		local lo, hi = V3(1, 1, 1) * math.huge, V3(1, 1, 1) * -math.huge
		for _, t in list do
			local round = t.part:FindFirstChildOfClass("SpecialMesh")
			for _, c in SHAPES[if round then "Ball" else t.part.Shape.Name] or SHAPES.Block do
				local p = (CF.new(t.offset) * t.turn) * (c * t.size / 2)
				lo, hi = lo:Min(p), hi:Max(p)
			end
		end
		return lo, hi
	end
	local function box(infos)
		local lo, hi = V3(1, 1, 1) * math.huge, V3(1, 1, 1) * -math.huge
		for _, i in infos do
			local a = V3(table.unpack(i.lo))
			lo, hi = lo:Min(a), hi:Max(a + V3(table.unpack(i.sz)))
		end
		return lo, hi
	end

	H.test("everything a rider sees up close has a parts version", function()
		for name in head.assets do
			if string.match(name, "_Far$") then continue end
			for _, p in { "^Tree", "^Rider_", "^Helmet_", "^Goggles_", "^Ski_", "^Board_", "^Pole$", "^Rock_", "^Kicker_", "^Rail$", "^LiftTower$", "^Chair$", "^Gondola$", "^Lodge$", "^Cabin$", "^Gate" } do
				if string.match(name, p) then assert(made[name], name) end
			end
		end
		assert(Simple.make("Snow_3", head.assets.Snow_3) == nil and Simple.make("Coin", head.assets.Coin) == nil, "the rest keeps the generic stand-in")
	end)
	H.test("parts are solid, still and out of the way of the physics", function()
		for name, list in made do
			for _, t in list do
				local p = t.part
				assert(p.Transparency == 0, name .. " is see-through")
				assert(p.Anchored and not p.CanCollide and not p.CanTouch and not p.CanQuery, name)
				assert(math.min(t.size.X, t.size.Y, t.size.Z) >= 0.01 and math.max(t.size.X, t.size.Y, t.size.Z) < 200, name .. " size " .. tostring(t.size))
				assert((p.CFrame.Position - t.offset).Magnitude < 1e-3, name)
				assert(t.offset.X == t.offset.X and t.turn.X == 0 and t.turn.Y == 0 and t.turn.Z == 0, name .. " turn moves the part")
			end
		end
	end)
	H.test("size and origin match the real models", function()
		local worst, who = 0, ""
		for name, list in made do
			if string.match(name, "^Kicker") or string.match(name, "^Lodge") or string.match(name, "^Cabin") or string.match(name, "^Rail") then continue end
			local a, b = box(head.assets[name])
			local lo, hi = extent(list)
			local size = b - a
			-- a fifth of the model's own size, or a hand's width on small gear
			local slack = if string.match(name, "^Tree") then 0.2 else 0.16
			for _, k in { "X", "Y", "Z" } do
				local off = math.max(math.abs(lo[k] - a[k]), math.abs(hi[k] - b[k])) / math.max(size[k] * slack, size.Magnitude * 0.09, 0.14)
				if string.match(name, "^TreeFar") and k ~= "Y" then off /= 2.5 end -- three quarters of a pyramid
				if string.match(name, "^Tree_") and k ~= "Y" then off /= 1.6 end
				if off > worst then worst, who = off, `{name} {k}: {lo} .. {hi}, real {a} .. {b}` end
			end
		end
		print(string.format("        largest difference %.2f of what is allowed (%s)", worst, who))
		assert(worst <= 1, who)
	end)
	H.test("few enough parts, and small tree parts cast no shadow", function()
		local rider = 0
		for _, k in H.require("src/shared/Pose").PARTS.ski do rider += #made[if k.model == "Gear" then "Ski_5" else k.model] end
		rider += #made.Helmet_2 + #made.Goggles_2
		local least, most = math.huge, 0
		for _, s in head.species do
			local near, far = made["Tree_" .. s], made["TreeFar_" .. s]
			least, most = math.min(least, #near), math.max(most, #near)
			assert(#far <= 3, s)
			for _, t in far do assert(not t.part.CastShadow, s) end
			local shadows = 0
			for _, t in near do if t.part.CastShadow then shadows += 1 end end
			assert(shadows >= 2 and shadows < 10, s .. " shadows " .. shadows)
		end
		print(`        near tree {least} to {most} parts, far tree 3, a dressed skier {rider}`)
		assert(least >= 25 and most <= 47 and rider < 150, "too many parts")
	end)
	H.test("jacket, pants, helmet and lens take the shop colours", function()
		local function tints(name)
			local r = {}
			for _, t in made[name] do r[t.tint] = true end
			return r
		end
		assert(tints("Rider_Torso")[1] and tints("Rider_Torso")[2] and tints("Rider_UpperArm")[1] and tints("Rider_UpperArm")[2] and tints("Rider_Hand")[2], "no jacket colours")
		for _, n in { "Rider_Pelvis", "Rider_Thigh", "Rider_Shin", "Rider_Forearm", "Helmet_1", "Helmet_4", "Goggles_1", "Goggles_4" } do assert(tints(n)[1], n) end
	end)

	H.test("a forest of parts: budget, trails first, near trees swap and are reused", function()
		local puts, moved, calls = 0, 0, 0
		local stub = {
			species = function() return head.species end,
			templates = function(name) return made[name] end,
			put = function(name, cf, scale, parent)
				local out = {}
				for i, t in made[name] do
					local p = t.part:Clone()
					p.Size = t.size * scale
					p.CFrame = cf * CF.new(t.offset * scale) * t.turn
					p.Parent = parent
					out[i] = p
					puts += 1
				end
				return out
			end,
		}
		local assets, trees, ws = H.cache["src/client/Assets"], H.cache["src/client/Trees"], H.env.workspace.BulkMoveTo
		H.cache["src/client/Assets"], H.cache["src/client/Trees"] = stub, nil
		H.env.workspace.BulkMoveTo = function(_, parts, frames)
			assert(#parts == #frames, "lists differ")
			calls += 1
			moved += #parts
			for i, p in parts do p.CFrame = frames[i] end
		end
		local Trees = H.require("src/client/Trees")
		local list, r = {}, H.env.Random.new(5)
		for i = 1, 6000 do
			list[i] = { x = r:NextNumber(-1200, 1200), y = 0, z = r:NextNumber(-1200, 1200), yaw = r:NextNumber(0, 6), scale = r:NextNumber(0.8, 1.4), rand = 0, species = i % #head.species + 1 }
		end
		local field = { inside = function(_, x) return math.abs(x) < 300 end }
		local w = Trees.new(list, H.env.Instance.new("Folder"), function() end, field)
		assert(w.simple and puts <= 9000 and puts > 8500, "far parts " .. puts)
		local close, closeKept, squares = 0, 0, {}
		for i, t in list do
			local kept = #w.slots[i].far > 0
			if math.abs(t.x) < 300 then
				close += 1
				if kept then closeKept += 1 end
			end
			local k = t.x // 300 * 100 + t.z // 300
			squares[k] = squares[k] or { 0, 0 }
			squares[k][1] += 1
			if kept then squares[k][2] += 1 end
		end
		assert(closeKept == close, "a tree by the trail is missing")
		for k, s in squares do assert(s[2] >= s[1] * 0.15, "bald patch " .. k) end
		local function near()
			local n = 0
			for i in w.near do
				n += 1
				for _, p in w.slots[i].far do assert(p.Transparency == 1, "both versions show") end
			end
			return n
		end
		local eye = V3(0, 4, 0)
		w:step(1, eye)
		assert(near() == 12, "spread over several steps, closest first")
		for _ = 1, 30 do w:step(1, eye) end
		local n = near()
		assert(n > 60 and n <= 150, "near " .. n)
		for i in w.near do
			local s = w.slots[i]
			for k, t in made["Tree_" .. s.kind] do
				local p, want = s.near.parts[k], s.cf * CF.new(t.offset * s.scale) * t.turn
				assert((p.CFrame.Position - want.Position).Magnitude < 1e-2 and (p.Size - t.size * s.scale).Magnitude < 1e-2 and (p.CFrame.LookVector - want.LookVector).Magnitude < 1e-3, "branch out of place")
			end
		end
		local slow = 0
		for i = 1, 120 do
			local t = os.clock()
			w:step(1, V3(0, 4, -i * 8))
			slow = math.max(slow, os.clock() - t)
		end
		local shown, total = 0, #w.folder:GetChildren() - puts
		for i, s in w.slots do
			if not w.near[i] then
				assert(s.near == nil, "left behind")
				for _, p in s.far do assert(p.Transparency == 0, "hidden") end
			else
				shown += #s.near.parts
			end
		end
		print(string.format("        %d far parts for 6000 trees, %d near trees = %d parts, %d with the spare ones, slowest step %.1f ms", puts, near(), shown, total, slow * 1000))
		assert(moved > 0 and calls > 0 and total < 14000, "pool " .. total)
		w:destroy()
		H.cache["src/client/Assets"], H.cache["src/client/Trees"], H.env.workspace.BulkMoveTo = assets, trees, ws
	end)
end
