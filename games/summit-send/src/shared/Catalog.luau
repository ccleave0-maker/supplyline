--!strict
-- Everything the player can ride, buy or complete. Data only.
local Types = require(script.Parent.Types)

-- Objective kinds
--   finish  ride a trail top to bottom            trail
--   medal   win this medal or better on a trail   trail, medal
--   style   style points in one run               goal, trail?
--   trick   land tricks whose name contains text  trick (a|b: either), goal (how many)
--   air     one trick worth this many points      goal
--   gates   slalom with at most `misses` missed   trail, misses
--   flakes  different golden flakes found here    goal
export type Objective = { id: string, kind: string, text: string, trail: string?, goal: number?, medal: string?, trick: string?, misses: number? }
export type Mountain = {
	order: number,
	id: string,
	name: string,
	place: string,
	flag: string,
	blurb: string,
	price: number, -- lift pass, coins
	coins: number, -- reward multiplier
	stormy: number, -- 0..1
	treeMix: { [string]: number },
	objectives: { Objective },
}
export type Item = {
	id: string,
	slot: string, -- gear, helmet, goggles, jacket, pants, spray
	kind: Types.Kind?, -- gear only
	name: string,
	blurb: string,
	price: number,
	order: number,
	model: string?, -- asset name
	stats: Types.Stats?,
	colours: { [string]: Color3 }?,
}
export type Upgrade = { id: string, name: string, blurb: string, max: number, prices: { number }, stat: string, step: number }

local rgb = Color3.fromRGB
local Catalog = {}

local function finish(id: string, trail: string): Objective return { id = id, kind = "finish", trail = trail, text = "Ride " .. trail .. " top to bottom" } end
local function medal(id: string, trail: string, m: string): Objective return { id = id, kind = "medal", trail = trail, medal = m, text = string.format("Win %s or better on %s", m, trail) } end
local function style(id: string, goal: number): Objective return { id = id, kind = "style", goal = goal, text = string.format("Score %d style in one run", goal) } end
local function trick(id: string, name: string, goal: number, text: string): Objective return { id = id, kind = "trick", trick = name, goal = goal, text = text } end
local function air(id: string, goal: number): Objective return { id = id, kind = "air", goal = goal, text = string.format("Land one trick worth %d points", goal) } end
local function gates(id: string, trail: string, misses: number): Objective return { id = id, kind = "gates", trail = trail, misses = misses, text = string.format("Slalom %s, miss %d gates at most", trail, misses) } end
local function flakes(id: string, goal: number): Objective return { id = id, kind = "flakes", goal = goal, text = string.format("Find %d golden flakes", goal) } end

Catalog.start = "deervalley"
Catalog.mountains = {
	{ order = 1, id = "deervalley", name = "Deer Valley", place = "Utah, USA", flag = "🇺🇸", price = 0, coins = 1, stormy = 0.15, blurb = "Wide, silky groomers between aspens. The place to find your edges.",
		treeMix = { SpruceA = 3, SpruceB = 2, SpruceDark = 1, SpruceBaby = 1, Aspen = 4 },
		objectives = { finish("success", "Success"), finish("birdseye", "Birdseye"), flakes("flakes", 8), style("style", 500) } },
	{ order = 2, id = "niseko", name = "Niseko United", place = "Hokkaido, Japan", flag = "🇯🇵", price = 700, coins = 1.5, stormy = 0.85, blurb = "Deep powder, birch woods and Mount Yotei on the skyline.",
		treeMix = { Birch = 6, SpruceA = 1, Ghost = 2, SpruceBaby = 1 },
		objectives = { finish("holiday", "Holiday"), medal("super", "Super", "bronze"), trick("flip", "flip|cork", 1, "Land a flip"), flakes("flakes", 14) } },
	{ order = 3, id = "courchevel", name = "Courchevel", place = "Savoie, France", flag = "🇫🇷", price = 2000, coins = 2.1, stormy = 0.3, blurb = "From the famous Grand Couloir down to the long greens through the forest.",
		treeMix = { SpruceA = 3, SpruceC = 2, SpruceDark = 3, Larch = 1 },
		objectives = { finish("couloir", "Grand Couloir"), gates("slalom", "Verdons", 4), medal("suisses", "Suisses", "silver"), style("style", 1200) } },
	{ order = 4, id = "valthorens", name = "Val Thorens", place = "Savoie, France", flag = "🇫🇷", price = 4800, coins = 2.8, stormy = 0.55, blurb = "High above the trees: glaciers, wind and the Cime Caron.",
		treeMix = { SpruceBaby = 1 },
		objectives = { finish("caron", "Combe de Caron"), medal("cristaux", "Cristaux", "silver"), trick("spin", "540|720|900|1080", 2, "Land two spins of 540 or more"), flakes("flakes", 20) } },
	{ order = 5, id = "kitzbuehel", name = "Kitzbühel", place = "Tyrol, Austria", flag = "🇦🇹", price = 9500, coins = 3.6, stormy = 0.4, blurb = "Home of the Streif, the most feared downhill race in the world.",
		treeMix = { SpruceA = 3, SpruceB = 3, SpruceDark = 3, SpruceC = 1, Larch = 1 },
		objectives = { finish("streif", "Streif"), medal("streifsilver", "Streif", "silver"), gates("slalom", "Kampen", 4), air("air", 600) } },
	{ order = 6, id = "whistler", name = "Whistler", place = "British Columbia, Canada", flag = "🇨🇦", price = 17000, coins = 4.6, stormy = 0.65, blurb = "Peak to Creek: more than five real kilometres and 1,500 metres down.",
		treeMix = { SpruceDark = 4, SpruceC = 3, SpruceB = 2, Ghost = 2 },
		objectives = { finish("creek", "Peak to Creek"), medal("murray", "Dave Murray Downhill", "silver"), style("style", 3500), flakes("flakes", 28) } },
	{ order = 7, id = "zermatt", name = "Zermatt", place = "Valais, Switzerland", flag = "🇨🇭", price = 24000, coins = 5.8, stormy = 0.35, blurb = "High glaciers under the Matterhorn.",
		treeMix = { Larch = 5, SpruceA = 2, SpruceBaby = 1 },
		objectives = { finish("stockhorn", "Stockhorn"), medal("chamois", "Chamois", "silver"), gates("slalom", "Kelle", 3), trick("spin", "cork|720|900|1080", 3, "Land three corks or 720s") } },
	{ order = 8, id = "verbier", name = "Verbier", place = "Valais, Switzerland", flag = "🇨🇭", price = 32000, coins = 7.2, stormy = 0.5, blurb = "Mont Fort and the legendary Tortin face.",
		treeMix = { Larch = 3, SpruceA = 3, SpruceDark = 1, SpruceBaby = 1 },
		objectives = { finish("montfort", "Mont-Fort"), medal("tortin", "Gentianes - Tortin", "silver"), air("air", 750), flakes("flakes", 28) } },
	{ order = 9, id = "jackson", name = "Jackson Hole", place = "Wyoming, USA", flag = "🇺🇸", price = 45000, coins = 9, stormy = 0.6, blurb = "Drop into Corbet's Couloir. Nobody does it quietly.",
		treeMix = { SpruceDark = 3, SpruceC = 3, SpruceB = 2, Aspen = 2, SpruceBaby = 1 },
		objectives = { finish("corbets", "Corbet's Couloir"), medal("hoback", "South Hoback", "silver"), medal("rock", "Rock Springs Bowl", "silver"), style("style", 2000) } },
	{ order = 10, id = "chamonix", name = "Chamonix", place = "Haute-Savoie, France", flag = "🇫🇷", price = 58000, coins = 11, stormy = 0.7, blurb = "Mont Blanc, glaciers and the steepest lines of all. The last summit.",
		treeMix = { SpruceA = 3, SpruceDark = 3, SpruceC = 2, Larch = 2 },
		objectives = { finish("chevre", "Pas du Chevre"), medal("vue", "Point de vue", "gold"), style("style", 2200), flakes("flakes", 40) } },
} :: { Mountain }
Catalog.crown = 100000 -- coins for finishing every objective on the last mountain

local function st(speed: number, turn: number, pop: number, float: number, spin: number): Types.Stats return { speed = speed, turn = turn, pop = pop, float = float, spin = spin } end
local items: { Item } = {}
local function add(slot: string, list: { any })
	for i, q in list do
		q.slot, q.order = slot, i
		table.insert(items, q)
	end
end
add("gear", {
	{ id = "ski1", kind = "ski", model = "Ski_1", name = "First Tracks", price = 0, blurb = "Friendly rental skis.", stats = st(0.22, 0.34, 0.26, 0.22, 0.28) },
	{ id = "ski2", kind = "ski", model = "Ski_2", name = "Groomer 72", price = 380, blurb = "Narrow waist, quick from edge to edge.", stats = st(0.36, 0.52, 0.3, 0.24, 0.32) },
	{ id = "ski3", kind = "ski", model = "Ski_3", name = "Powder Hound", price = 1500, blurb = "Fat and rockered. Floats over anything deep.", stats = st(0.44, 0.42, 0.42, 0.82, 0.4) },
	{ id = "ski4", kind = "ski", model = "Ski_4", name = "Twin Tip Send", price = 5200, blurb = "Lands both ways and spins fast.", stats = st(0.48, 0.52, 0.78, 0.5, 0.8) },
	{ id = "ski5", kind = "ski", model = "Ski_5", name = "Race Flame", price = 14500, blurb = "Stiff World Cup carver.", stats = st(0.76, 0.76, 0.44, 0.34, 0.42) },
	{ id = "ski6", kind = "ski", model = "Ski_6", name = "Ion Downhill", price = 34000, blurb = "The fastest edge on the mountain.", stats = st(0.92, 0.84, 0.54, 0.46, 0.52) },
	{ id = "ski7", kind = "ski", model = "Ski_7", name = "Aurora", price = 88000, blurb = "Glows like the northern lights. Good at everything.", stats = st(0.95, 0.9, 0.88, 0.88, 0.9) },
	{ id = "board1", kind = "board", model = "Board_1", name = "Day One", price = 0, blurb = "Soft rental board that forgives a lot.", stats = st(0.2, 0.32, 0.3, 0.28, 0.32) },
	{ id = "board2", kind = "board", model = "Board_2", name = "Park Twin", price = 380, blurb = "Short, poppy and the same both ways.", stats = st(0.3, 0.42, 0.52, 0.32, 0.5) },
	{ id = "board3", kind = "board", model = "Board_3", name = "Powder Fish", price = 1600, blurb = "Wide nose, short tail, endless float.", stats = st(0.44, 0.44, 0.4, 0.86, 0.36) },
	{ id = "board4", kind = "board", model = "Board_4", name = "Alpine Carver", price = 5400, blurb = "Lays trenches at any speed.", stats = st(0.66, 0.72, 0.36, 0.38, 0.38) },
	{ id = "board5", kind = "board", model = "Board_5", name = "Night Session", price = 14000, blurb = "Big pop for big kickers.", stats = st(0.58, 0.6, 0.84, 0.54, 0.82) },
	{ id = "board6", kind = "board", model = "Board_6", name = "Voltage", price = 33000, blurb = "Fast, loud and stable.", stats = st(0.88, 0.8, 0.66, 0.6, 0.66) },
	{ id = "board7", kind = "board", model = "Board_7", name = "Aurora", price = 88000, blurb = "Glows like the northern lights. Good at everything.", stats = st(0.94, 0.88, 0.92, 0.9, 0.92) },
})
add("helmet", {
	{ id = "helmet1", model = "Helmet_1", name = "Shell White", price = 0, blurb = "Clean and simple.", colours = { helmet = rgb(232, 234, 238) } },
	{ id = "helmet2", model = "Helmet_2", name = "Matte Black", price = 350, blurb = "Vented all-mountain shell.", colours = { helmet = rgb(32, 34, 40) } },
	{ id = "helmet3", model = "Helmet_3", name = "Rescue Orange", price = 1400, blurb = "Easy to spot in a whiteout.", colours = { helmet = rgb(236, 104, 28) } },
	{ id = "helmet4", model = "Helmet_4", name = "Race Red", price = 6500, blurb = "Full speed-suit look.", colours = { helmet = rgb(196, 24, 38) } },
	{ id = "helmet5", model = "Helmet_5", name = "Glacier Chrome", price = 24000, blurb = "Mirror finish.", colours = { helmet = rgb(168, 206, 224) } },
})
add("goggles", {
	{ id = "goggles1", model = "Goggles_1", name = "Amber", price = 0, blurb = "Warm contrast for flat light.", colours = { lens = rgb(214, 132, 40) } },
	{ id = "goggles2", model = "Goggles_2", name = "Ice Mirror", price = 450, blurb = "Blue mirror for blue skies.", colours = { lens = rgb(52, 138, 214) } },
	{ id = "goggles3", model = "Goggles_3", name = "Ruby", price = 2600, blurb = "Red mirror, wide frame.", colours = { lens = rgb(206, 40, 60) } },
	{ id = "goggles4", model = "Goggles_4", name = "Aurora Lens", price = 16000, blurb = "Green to violet.", colours = { lens = rgb(76, 214, 164) } },
})
local function kit(jacket: Color3, accent: Color3): { [string]: Color3 } return { jacket = jacket, accent = accent } end
add("jacket", {
	{ id = "jacket1", name = "Slate", price = 0, blurb = "Goes with everything.", colours = kit(rgb(74, 88, 104), rgb(34, 40, 48)) },
	{ id = "jacket2", name = "Patrol Red", price = 120, blurb = "Ski patrol classic.", colours = kit(rgb(178, 32, 38), rgb(24, 24, 28)) },
	{ id = "jacket3", name = "Pine", price = 300, blurb = "Deep forest green.", colours = kit(rgb(38, 78, 58), rgb(196, 146, 60)) },
	{ id = "jacket4", name = "Alpenglow", price = 800, blurb = "The colour of the last light.", colours = kit(rgb(226, 112, 82), rgb(92, 46, 78)) },
	{ id = "jacket5", name = "Midnight", price = 1800, blurb = "Navy with a bright collar.", colours = kit(rgb(26, 38, 78), rgb(244, 180, 40)) },
	{ id = "jacket6", name = "Glacier", price = 4200, blurb = "Pale ice blue.", colours = kit(rgb(132, 186, 210), rgb(22, 60, 92)) },
	{ id = "jacket7", name = "Safety Yellow", price = 8800, blurb = "Visible from the next valley.", colours = kit(rgb(226, 206, 40), rgb(30, 32, 36)) },
	{ id = "jacket8", name = "Ultraviolet", price = 18000, blurb = "Loud on purpose.", colours = kit(rgb(98, 54, 176), rgb(60, 226, 190)) },
	{ id = "jacket9", name = "Summit Gold", price = 60000, blurb = "For people who finished the list.", colours = kit(rgb(204, 158, 52), rgb(24, 22, 20)) },
})
add("pants", {
	{ id = "pants1", name = "Charcoal", price = 0, blurb = "Hides the coffee.", colours = { pants = rgb(46, 50, 58) } },
	{ id = "pants2", name = "Sand", price = 100, blurb = "Workwear tan.", colours = { pants = rgb(156, 132, 100) } },
	{ id = "pants3", name = "Snow Camo", price = 500, blurb = "Pale grey.", colours = { pants = rgb(192, 198, 206) } },
	{ id = "pants4", name = "Cobalt", price = 1500, blurb = "Bright blue.", colours = { pants = rgb(34, 82, 176) } },
	{ id = "pants5", name = "Ember", price = 5000, blurb = "Burnt orange.", colours = { pants = rgb(190, 78, 30) } },
	{ id = "pants6", name = "Neon Lime", price = 13000, blurb = "No one will lose you.", colours = { pants = rgb(150, 210, 50) } },
})
add("spray", {
	{ id = "spray1", name = "Natural Powder", price = 0, blurb = "Pure white snow.", colours = {} },
	{ id = "spray2", name = "Blue Ice", price = 900, blurb = "A cold blue plume.", colours = { spray = rgb(150, 206, 255) } },
	{ id = "spray3", name = "Alpenglow", price = 3200, blurb = "Pink evening light.", colours = { spray = rgb(255, 176, 186) } },
	{ id = "spray4", name = "Gold Dust", price = 12000, blurb = "Glitters behind you.", colours = { spray = rgb(255, 214, 120) } },
	{ id = "spray5", name = "Aurora", price = 42000, blurb = "Green light in the powder.", colours = { spray = rgb(120, 255, 200) } },
})
Catalog.items = items
Catalog.item = {} :: { [string]: Item }
for _, i in items do Catalog.item[i.id] = i end
Catalog.mountain = {} :: { [string]: Mountain }
for _, m in Catalog.mountains do Catalog.mountain[m.id] = m end
Catalog.slots = { "gear", "helmet", "goggles", "jacket", "pants", "spray" }
Catalog.starter = { ski = "ski1", board = "board1", helmet = "helmet1", goggles = "goggles1", jacket = "jacket1", pants = "pants1", spray = "spray1" } :: { [string]: string }

Catalog.upgrades = {
	{ id = "wax", name = "Race wax", blurb = "Less friction, more speed.", stat = "speed", step = 0.035, max = 5, prices = { 200, 1200, 5000, 16000, 45000 } },
	{ id = "edges", name = "Sharp edges", blurb = "Hold on ice and turn tighter.", stat = "turn", step = 0.035, max = 5, prices = { 200, 1200, 5000, 16000, 45000 } },
	{ id = "pop", name = "Stiffer flex", blurb = "Jump higher and spin faster.", stat = "pop", step = 0.035, max = 5, prices = { 250, 1400, 5500, 17000, 48000 } },
	{ id = "armour", name = "Back protector", blurb = "Less style lost when you crash.", stat = "armour", step = 0.08, max = 5, prices = { 150, 900, 4000, 13000, 38000 } },
} :: { Upgrade }
Catalog.upgrade = {} :: { [string]: Upgrade }
for _, u in Catalog.upgrades do Catalog.upgrade[u.id] = u end

Catalog.difficulty = { novice = 0.8, easy = 0.9, intermediate = 1, advanced = 1.2, expert = 1.4, freeride = 1.4, extreme = 1.8 } :: { [string]: number }
Catalog.medals = { none = 1, bronze = 1.15, silver = 1.4, gold = 1.8 } :: { [string]: number }
Catalog.medalRank = { none = 0, bronze = 1, silver = 2, gold = 3 } :: { [string]: number }
return Catalog
