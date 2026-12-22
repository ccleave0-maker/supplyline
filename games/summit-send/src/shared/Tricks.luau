--!strict
-- Names and scores what happened in the air. Pure.
-- spin: radians, + right. flips: radians, + front. grabs: seconds each grab was held.
local Types = require(script.Parent.Types)

local Tricks = {}
Tricks.GRABS = {
	ski = { "Mute", "Safety", "Tail Grab", "Japan" },
	board = { "Indy", "Method", "Melon", "Stalefish" },
} :: { [string]: { string } }
Tricks.MAX_COMBO = 10

local SPIN = { [180] = 60, [360] = 150, [540] = 270, [720] = 420, [900] = 600, [1080] = 820, [1260] = 1080, [1440] = 1400 } :: { [number]: number }
local TIMES = { "", "Double ", "Triple " }

export type Air = {
	kind: Types.Kind,
	spin: number,
	flips: number,
	grabs: { number },
	airTime: number,
	fromSwitch: boolean,
	toSwitch: boolean,
	drop: number, -- studs fallen
}

-- Trick name and points for one air; name is "" when nothing worth calling happened.
function Tricks.name(a: Air): (string, number)
	local turns = math.min(8, math.floor(math.abs(a.spin) / math.pi + 0.35))
	local degrees = turns * 180
	local flips = math.min(3, math.floor(math.abs(a.flips) / (2 * math.pi) + 0.3))
	local points = SPIN[degrees] or 0
	local words: { string } = {}
	if a.fromSwitch and (turns > 0 or flips > 0) then
		table.insert(words, "Switch")
		points *= 1.15
	end
	if flips > 0 and turns >= 2 then
		-- a spin thrown over the shoulder
		table.insert(words, `{TIMES[flips]}Cork {degrees}`)
		points += 260 * flips + 90 * (flips - 1)
	else
		if flips > 0 then
			table.insert(words, TIMES[flips] .. (if a.flips > 0 then "Frontflip" else "Backflip"))
			points += 240 * flips + 160 * (flips - 1)
		end
		if turns > 0 then
			-- a regular boarder turning left opens the chest downhill first: frontside
			if a.kind == "board" and flips == 0 then table.insert(words, if a.spin < 0 then "Frontside" else "Backside") end
			table.insert(words, tostring(degrees))
		end
	end
	local best, held, count = 0, 0, 0
	for i, t in a.grabs do
		if t > 0.18 then
			count += 1
			points += 40 + 110 * math.min(t, 2)
			if t > held then best, held = i, t end
		end
	end
	if best > 0 then
		table.insert(words, Tricks.GRABS[a.kind][best])
		if count > 1 then table.insert(words, "Combo") end
	end
	if a.airTime > 1.1 then
		points += (a.airTime - 1.1) * 110 + math.max(0, a.drop - 25) * 2
		if #words == 0 then table.insert(words, if a.drop > 45 then "Cliff Drop" else "Big Air") end
	end
	if #words == 0 then return "", 0 end
	return table.concat(words, " "), math.floor(points / 5 + 0.5) * 5
end

-- Rail slide: `turned` is how far the gear sat across the rail, `seconds` how long.
function Tricks.rail(kind: Types.Kind, turned: number, seconds: number): (string, number)
	local across = math.abs(math.sin(turned)) > 0.55
	local name = if across then (if kind == "board" then "Boardslide" else "Rail Slide") else "50-50"
	return name, math.floor((50 + 130 * math.min(seconds, 2)) * (if across then 1.5 else 1) / 5 + 0.5) * 5
end

function Tricks.multiplier(combo: number): number
	return 1 + 0.15 * math.min(math.max(combo - 1, 0), Tricks.MAX_COMBO)
end

return Tricks
