--!strict
-- The mountain's real lifts: towers on the real line, cables, and chairs or cabins that keep moving.
local Shared = game:GetService("ReplicatedStorage"):WaitForChild("Shared")
local Field = require(Shared:WaitForChild("Field"))
local Assets = require(script.Parent.Assets)
local Detail = require(script.Parent.Detail)

local TOWER, STATION, WIDE = 33.2, 14, 7.5 -- cable heights, half the gap between the two cables
type Line = {
	points: { Vector3 }, dist: { number }, length: number, span: number, right: Vector3, dir: Vector3, center: Vector3,
	gap: number, speed: number, cars: { Assets.Handle }, lights: { Assets.Handle }, asset: string,
}
local Lifts = {}
Lifts.__index = Lifts
export type Lifts = typeof(setmetatable({} :: { lines: { Line }, feet: { Vector3 }, folder: Folder, clock: number, parts: { BasePart }, frames: { CFrame }, range: number, cars: number, close: number }, Lifts))

local function cable(a: Vector3, b: Vector3, parent: Instance)
	local p = Instance.new("Part")
	p.Shape = Enum.PartType.Cylinder
	p.Size = Vector3.new((b - a).Magnitude, 0.28, 0.28)
	p.CFrame = CFrame.lookAt((a + b) / 2, b) * CFrame.Angles(0, math.pi / 2, 0)
	p.Color, p.Material, p.CastShadow = Color3.fromRGB(38, 40, 46), Enum.Material.Metal, false
	Assets.dress(p)
	p.Parent = parent
end

function Lifts.new(list: { { name: string, kind: string, a: { number }, b: { number } } }, field: Field.Field, parent: Instance, detail: Detail.Detail, low: boolean, blocked: ((number, number) -> boolean)?): Lifts
	local folder = Instance.new("Folder")
	folder.Name = "Lifts"
	local lines: { Line } = {}
	local feet: { Vector3 } = {} -- where a tower or station stands, so riders can hit it
	for _, l in list do
		local a, b = Vector3.new(l.a[1], 0, l.a[2]), Vector3.new(l.b[1], 0, l.b[2])
		local span, dir = (b - a).Magnitude, (b - a).Unit
		local gondola = l.kind == "gondola"
		local n = math.max(2, math.round(span / (if gondola then 210 else 150)))
		local right = Vector3.new(-dir.Z, 0, dir.X)
		local ground, extra = {}, table.create(n + 1, 0)
		for i = 0, n do
			local p = a:Lerp(b, i / n)
			if blocked and i > 0 and i < n then -- never in the middle of a piste: slide the tower along the line
				for k = 0, 10 do
					local q = a:Lerp(b, (i + (if k % 2 == 0 then 1 else -1) * (k + 1) // 2 * 0.08) / n)
					if not blocked(q.X, q.Z) then
						p = q
						break
					end
				end
			end
			ground[i + 1] = Vector3.new(p.X, field:height(p.X, p.Z), p.Z)
		end
		local function top(i: number): Vector3 return ground[i] + Vector3.new(0, (if i == 1 or i == n + 1 then STATION else TOWER) + extra[i], 0) end
		for i = 1, n do -- raise the towers either side of a ridge that would touch a chair
			for k = 1, 7 do
				local p = top(i):Lerp(top(i + 1), k / 8)
				local need = field:height(p.X, p.Z) + 15 - p.Y
				if need > 0 and k > 1 and k < 7 then
					for _, q in { i, i + 1 } do if q > 1 and q <= n then extra[q] = math.min(12, extra[q] + need) end end
				end
			end
		end
		local points, dist, d = {}, { 0 }, 0
		for i = 1, n + 1 do
			points[i] = top(i)
			local station = i == 1 or i == n + 1
			detail:put(if station then "LiftStation" else "LiftTower", CFrame.lookAlong(ground[i] + Vector3.new(0, extra[i], 0), dir), 1)
			table.insert(feet, ground[i])
			if i > 1 then
				for sd = -1, 1, 2 do cable(points[i - 1] + right * WIDE * sd, points[i] + right * WIDE * sd, folder) end
				d += (points[i] - points[i - 1]).Magnitude
				dist[i] = d
			end
		end
		table.insert(lines, {
			points = points, dist = dist, length = d, span = span, right = right, dir = dir, center = points[1]:Lerp(points[n + 1], 0.5),
			gap = if gondola then 130 else 62, speed = if gondola then 17 else 13, cars = {}, lights = {}, asset = if gondola then "Gondola" else "Chair",
		})
	end
	folder.Parent = parent
	return setmetatable({ lines = lines, feet = feet, folder = folder, clock = 0, parts = {}, frames = {}, range = if low then 420 else 900, cars = if low then 8 else 26, close = if low then 90 else 170 }, Lifts)
end

local function at(l: Line, s: number, hint: number): (Vector3, number)
	local i = hint
	while i < #l.points - 1 and l.dist[i + 1] < s do i += 1 end
	return l.points[i]:Lerp(l.points[i + 1], (s - l.dist[i]) / (l.dist[i + 1] - l.dist[i])), i
end

local AWAY = CFrame.new(0, -4000, 0)
function Lifts.step(self: Lifts, dt: number, eye: Vector3)
	self.clock += dt
	table.clear(self.parts)
	table.clear(self.frames)
	for _, l in self.lines do
		local used, near, light = 0, 0, Assets.has(l.asset .. "_Far") -- full chairs nearby, light ones further off
		if (l.center - eye).Magnitude < l.length / 2 + self.range then
			-- the stretch of cable near the camera: up on the right, down on the left
			local middle = math.clamp((eye - l.points[1]):Dot(l.dir) / l.span, 0, 1) * l.length
			for side = 1, -1, -2 do
				local s = math.max(0, (middle - self.range) // l.gap * l.gap) + (self.clock * l.speed * side) % l.gap
				local stop, most, hint = math.min(l.length, middle + self.range), self.cars * (if side == 1 then 1 else 2), 1
				while s < stop and used < most do
					local p
					p, hint = at(l, s, hint)
					used += 1
					local list, name, k = l.cars, l.asset, used
					if light and (p - eye).Magnitude < self.close then
						near += 1
						k = near
					elseif light then
						list, name, k = l.lights, l.asset .. "_Far", used - near
					end
					if not list[k] then
						list[k] = Assets.make(name)
						list[k].model.Parent = self.folder
					end
					local car = list[k]
					local swing = math.sin(self.clock * 1.1 + used) * 0.03
					Assets.collect(car, CFrame.lookAlong(p + l.right * WIDE * side, l.dir * side) * CFrame.Angles(0, 0, swing), self.parts, self.frames)
					s += l.gap
				end
			end
		end
		for i = (if light then near else used) + 1, #l.cars do Assets.collect(l.cars[i], AWAY, self.parts, self.frames) end
		for i = used - near + 1, #l.lights do Assets.collect(l.lights[i], AWAY, self.parts, self.frames) end
	end
	if #self.parts > 0 then workspace:BulkMoveTo(self.parts, self.frames, Enum.BulkMoveMode.FireCFrameChanged) end
end

function Lifts.destroy(self: Lifts)
	self.folder:Destroy()
	self.lines = {}
end

return Lifts
