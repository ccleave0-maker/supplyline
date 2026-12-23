--!strict
-- What each sound of the game should be called in Roblox's sound library, and how to choose between the results. Pure.
local Library = {}

-- search: tried in order. any: the title needs one of these. bad: never with one of these. min, max: seconds.
export type Cue = { name: string, search: { string }, any: { string }, good: { string }, bad: { string }, min: number, max: number }
export type Ranked = { id: number, score: number, entry: any }

local VOICES = { "voice", "vocal", "male", "female", "scream", "grunt", "man", "woman", "kid", "crowd", "laugh", "breath", "music", "horror", "monster", "gun", "explosion", "explode", "gore", "bone", "blood", "alarm", "siren" }
Library.CUES = {
	{ name = "carve", search = { "skiing", "snowboard", "snow slide", "sledding" }, any = { "ski", "skis", "skiing", "snowboard", "snowboarding", "snow", "sled", "sledding" },
		good = { "skiing", "downhill", "carve", "carving", "slide", "sliding", "loop", "powder", "slope" }, bad = { "jet", "water", "lift", "boat", "engine", "motor", "snowmobile", "mask", "walk", "walking", "footstep", "footsteps", "plow", "shovel", "globe" }, min = 4, max = 180 },
	{ name = "air", search = { "blizzard wind", "mountain wind", "wind howling" }, any = { "wind", "blizzard" },
		good = { "blizzard", "mountain", "cold", "winter", "snow", "arctic", "howling", "steady", "loop", "strong" }, bad = { "chime", "chimes", "turbine", "window", "windshield", "winding", "windup", "instrument", "instruments", "rain", "thunder", "sail", "car", "leaves", "ocean", "waves" }, min = 15, max = 400 },
	{ name = "land", search = { "body fall snow", "snow impact", "snow footstep" }, any = { "snow" },
		good = { "body", "fall", "land", "landing", "impact", "drop", "thud", "jump", "single" }, bad = { "ball", "slide", "walking", "running", "ski", "globe" }, min = 0, max = 4 },
	{ name = "crash", search = { "body fall", "body fall dirt", "tree branch impact" }, any = { "fall", "bodyfall", "falls", "branch", "branches" },
		good = { "body", "bodyfall", "snow", "dirt", "grass", "ground", "heavy", "tumble" }, bad = { "glass", "metal", "water", "stairs", "rain", "scifi", "wood", "falling" }, min = 0, max = 5 },
	{ name = "scrape", search = { "ice scrape", "ice skating", "metal scrape" }, any = { "ice", "scrape", "scraping", "skate", "skating" },
		good = { "scrape", "slide", "skating", "stop", "long" }, bad = { "cube", "cubes", "cream", "glass", "drink", "machine", "bucket", "truck", "door" }, min = 1, max = 60 },
	{ name = "coin", search = { "coin collect", "coin pickup", "bell chime" }, any = { "coin", "coins", "chime", "bell", "pickup" },
		good = { "collect", "pickup", "single", "bright", "game", "positive", "reward" }, bad = { "church", "school", "door", "drop", "slot", "machine", "jar", "wind", "clock", "bag" }, min = 0, max = 3 },
	{ name = "finish", search = { "success fanfare", "victory", "win jingle" }, any = { "fanfare", "success", "victory", "win", "winner", "achievement", "jingle" },
		good = { "fanfare", "success", "achievement", "short", "game", "bright" }, bad = { "fail", "lose", "loss", "wind", "slot", "casino" }, min = 0, max = 7 },
	{ name = "gate", search = { "interface positive", "soft chime" }, any = { "positive", "chime", "confirm", "notification", "tone" },
		good = { "soft", "short", "ui", "interface", "single", "bright" }, bad = { "negative", "error", "wind", "door", "clock", "phone" }, min = 0, max = 2 },
	{ name = "click", search = { "interface click", "button click" }, any = { "click" }, good = { "soft", "interface", "ui", "menu", "button", "single" }, bad = { "camera", "pen", "lighter", "seat", "clock" }, min = 0, max = 1 },
} :: { Cue }

local function words(title: string): { [string]: boolean }
	local out = {}
	for w in string.gmatch(string.lower(title), "%a+") do out[w] = true end
	return out
end

-- Points for one title, nil when it does not fit.
function Library.score(cue: Cue, title: string): number?
	local w = words(title)
	local fits = false
	for _, x in cue.any do fits = fits or w[x] == true end
	if not fits then return nil end
	for _, list in { cue.bad, VOICES } do
		for _, x in list do
			if w[x] then return nil end
		end
	end
	local s = 0
	for i, x in cue.good do
		if w[x] then s += 4 - math.min(3, (i - 1) * 0.4) end
	end
	return s
end

-- Search results that fit, best first.
function Library.rank(cue: Cue, entries: { any }): { Ranked }
	local out: { Ranked } = {}
	for i, e in entries do
		local id, title, long = tonumber(e.Id), e.Title or e.Name or "", tonumber(e.Duration)
		local s = if id and type(title) == "string" then Library.score(cue, title) else nil
		if id and s and (not long or (long >= cue.min - 1 and long <= cue.max + 1)) then
			table.insert(out, { id = id, score = s + (if e.IsEndorsed then 3 else 0) - i * 0.01, entry = e })
		end
	end
	table.sort(out, function(a, b) return a.score > b.score end)
	return out
end

function Library.publisher(creator: any): boolean
	if type(creator) ~= "table" then return false end
	local id = creator.CreatorTargetId or creator.Id
	return creator.CreatorType == "User" and (id == 1 or creator.Name == "Roblox" or creator.Name == "ProSoundEffects")
end

return Library
