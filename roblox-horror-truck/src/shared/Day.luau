--!strict
-- The clock of a run. The server sets one start time; the day, the light and the hour follow from it on every machine.
local Config, State = require(script.Parent.Config), require(script.Parent.State)
local D = Config.Day
local Day = {}

export type Now = { n: number, light: number, clock: number, night: boolean, left: number }

-- t: seconds since the first morning. light 0 (night) .. 1 (day). left: seconds until night falls or the sun is up
function Day.read(t: number): Now
	local n = math.floor((t + D.dawn) / D.length) + 1 -- a new day begins with its sunrise
	local k = t % D.length
	local dark, dawn = D.day + D.dusk, D.day + D.dusk + D.night
	if k < D.day then return { n = n, light = 1, clock = 7.6 + 9.2 * k / D.day, night = false, left = dark - k } end
	if k < dark then
		local x = (k - D.day) / D.dusk
		return { n = n, light = 1 - x * x * (3 - 2 * x), clock = 16.8 + 2 * x, night = false, left = dark - k }
	end
	if k < dawn then return { n = n, light = 0, clock = (18.8 + 10.6 * (k - dark) / D.night) % 24, night = true, left = dawn - k } end
	local x = (k - dawn) / D.dawn
	return { n = n, light = x * x * (3 - 2 * x), clock = 5.4 + 2.2 * x, night = false, left = D.length - k + dark }
end
local LOBBY: Now = { n = 0, light = 0, clock = 0, night = true, left = 0 }
function Day.time(): number return math.max(0, workspace:GetServerTimeNow() - State.num("Dawn")) end
function Day.now(): Now return if State.get("Dawn") then Day.read(Day.time()) else LOBBY end

-- server only
function Day.start(t: number?) State.set("Dawn", workspace:GetServerTimeNow() - (t or 0)) end
-- the sun comes up for whoever drives out of the cave
function Day.morning()
	local t = Day.time()
	if t % D.length > D.day * 0.7 then Day.start((math.floor(t / D.length) + 1) * D.length) end
end
return Day
