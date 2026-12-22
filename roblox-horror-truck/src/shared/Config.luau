--!strict
-- Every number that shapes the game lives here.
local C = {}

C.MAX_PARTY = 5
C.GORE = true -- false: the second-grab scene cuts to black before the kill (needed for a lower maturity rating)
C.LOBBY_COUNTDOWN = 25 -- seconds after a host opens a square

-- route: about 80 minutes of road, houses and towns, then the cave at the end
C.SEG = 64
C.ROUTE = 3904 * 64 -- studs to the mouth of the cave
C.KM = 180 -- what the signs call that
C.MILESTONES = 10 -- anyone still on the ground gets back up at each one
-- the cave, in studs past its mouth: tunnel, hall with the nest, tunnel, daylight
C.Cave = { tunnel = 256, hall = 320, seal = 232, wake = 330, nearest = 325, farthest = 545, block = 592, exit = 832, win = 960, nest = Vector3.new(46, 0, -110) }
-- one day, in seconds: 6.5 minutes of sun, dusk, 4 minutes of night, dawn. 12 minutes in all
C.Day = { length = 720, day = 390, dusk = 45, night = 240, dawn = 45 }
C.Towns = {
	{ at = 0.2, name = "Pinehollow", people = { "Walter" } },
	{ at = 0.48, name = "Graywick", people = { "June", "Theo" } },
	{ at = 0.76, name = "Saint Orla", people = { "Nadia" } },
}
C.Friend = { damage = 16, rate = 1.1, range = 150, skin = 7, boss = 20, mend = 0.7, heal = 0.8 } -- rescued survivors on the truck. Theo mends the door, Nadia heals
C.Bandage = { start = 2, hold = 3, health = 60, solo = 5, leash = 500 } -- solo: seconds until you patch yourself up
C.Stove = 1.6 -- health per second for everyone in the trailer
C.CHECKPOINT = 6_000 -- when everyone dies the truck restarts at the last multiple of this
C.FIRST_STOP = 1_100
C.STOP_SPACING = 8_000
C.STATION_EVERY = 5
C.VIEW_AHEAD, C.VIEW_BEHIND = 6, 3 -- segments
C.LANES = { 8.75, 18.25, 27.75 } -- each way. Their side of the median is negative

C.Truck = {
	maxSpeed = 86, reverse = -16, accel = 10.5, brake = 30, drag = 1.6, engineBrake = 5,
	wheelbase = 22, maxSteer = 0.62, steerRate = 1.5, returnRate = 2.2,
	offroadDrag = 13, laneHalf = 35, wall = 40, lane = 18.25, -- lane: centre of the middle lane on our side
	tank = 100, burnPerStud = 100 / 21_000, startFuel = 62, fumes = 13, bigTank = 60, canFuel = 50,
	door = 100, glass = 60,
}

C.Player = { walk = 15, sprint = 22, health = 100, stamina = 6, reach = 9 }
C.StartScrapPerPlayer = 2

export type Gun = { mesh: string, name: string, damage: number, rate: number, mag: number, reload: number, spread: number, pellets: number, range: number, auto: boolean, kick: number, ammo: number, sound: string }
C.Guns = {
	pistol = { mesh = "gun_pistol", name = "Old Pistol", damage = 18, rate = 0.24, mag = 12, reload = 1.5, spread = 0.9, pellets = 1, range = 260, auto = false, kick = 2.2, ammo = 0, sound = "pistol" },
	shotgun = { mesh = "gun_shotgun", name = "Pump Shotgun", damage = 13, rate = 0.85, mag = 6, reload = 2.6, spread = 4.2, pellets = 8, range = 130, auto = false, kick = 7, ammo = 1, sound = "shotgun" },
	rifle = { mesh = "gun_rifle", name = "Hunting Rifle", damage = 95, rate = 1.15, mag = 5, reload = 2.4, spread = 0.12, pellets = 1, range = 600, auto = false, kick = 6, ammo = 1, sound = "rifle" },
	smg = { mesh = "gun_smg", name = "Scrap SMG", damage = 15, rate = 0.085, mag = 32, reload = 2.0, spread = 2.0, pellets = 1, range = 220, auto = true, kick = 1.3, ammo = 0.25, sound = "pistol" },
	turret = { mesh = "turret_gun", name = "Minigun", damage = 17, rate = 0.07, mag = 120, reload = 3.5, spread = 1.2, pellets = 1, range = 500, auto = true, kick = 0.9, ammo = 0.15, sound = "heavy_gun" },
	flaregun = { mesh = "gun_flare", name = "Flare Gun", damage = 60, rate = 0.6, mag = 1, reload = 2.2, spread = 0.4, pellets = 1, range = 240, auto = false, kick = 5, ammo = 3, sound = "flare_shot" },
} :: { [string]: Gun }

-- order = order on the bench, cat = its tab. `needs` another upgrade, `once` = truck upgrade, `gun`/`personal` = goes to the crafter
C.Tabs = { "Supplies", "You", "Guns", "Truck", "Trailer" }
C.Recipes = {
	{ id = "ammo", cat = "Supplies", name = "Ammo box", cost = 3, desc = "+30 shared ammo" },
	{ id = "ammocase", cat = "Supplies", name = "Ammo case", cost = 8, desc = "+100 shared ammo" },
	{ id = "medkit", cat = "Supplies", name = "Med kit", cost = 5, desc = "Full health, closes the first wound" },
	{ id = "door", cat = "Supplies", name = "Weld the rear door", cost = 3, desc = "Repairs what they tore open" },
	{ id = "glass", cat = "Supplies", name = "New windshield", cost = 3, desc = "Repairs the windshield" },
	{ id = "distill", cat = "Supplies", name = "Distill fuel", cost = 5, desc = "+25 fuel, straight into the tank" },
	{ id = "bandage", cat = "Supplies", name = "Bandage", cost = 4, desc = "Gets one fallen friend back up, right where they lie" },

	{ id = "flashlight", cat = "You", name = "Flashlight", cost = 2, personal = true, desc = "The nights are pitch black. Get this first" },
	{ id = "Boots", cat = "You", name = "Ice cleats", cost = 6, personal = true, desc = "Sprint faster and much longer in the snow" },
	{ id = "Beam", cat = "You", name = "Search beam", cost = 8, personal = true, desc = "Your flashlight reaches much further" },
	{ id = "Vest", cat = "You", name = "Scrap vest", cost = 12, personal = true, desc = "Bites hurt 40% less" },

	{ id = "shotgun", cat = "Guns", name = "Pump Shotgun", cost = 8, gun = true, desc = "8 pellets. Brutal up close" },
	{ id = "flaregun", cat = "Guns", name = "Flare Gun", cost = 10, gun = true, desc = "It hates fire. One shot sends it running" },
	{ id = "rifle", cat = "Guns", name = "Hunting Rifle", cost = 12, gun = true, desc = "One heavy, exact shot" },
	{ id = "smg", cat = "Guns", name = "Scrap SMG", cost = 20, gun = true, desc = "Fully automatic" },

	{ id = "lamps", cat = "Truck", name = "Work lights", cost = 4, once = true, desc = "Twice the light in the trailer" },
	{ id = "hatch", cat = "Truck", name = "Roof hatch", cost = 8, once = true, desc = "A ladder to the roof. Shoot from up there" },
	{ id = "stove", cat = "Truck", name = "Camp stove", cost = 12, once = true, desc = "Slowly heals everyone in the trailer" },
	{ id = "rearlight", cat = "Truck", name = "Rear flood lights", cost = 6, once = true, desc = "See what is behind you" },
	{ id = "chains", cat = "Truck", name = "Snow chains", cost = 8, once = true, desc = "Shorter braking, no bogging down off the road" },
	{ id = "sidelight", cat = "Truck", name = "Side flood lights", cost = 8, once = true, desc = "Lights the tree line" },
	{ id = "airhorn", cat = "Truck", name = "Blast horn", cost = 9, once = true, desc = "The horn throws eyeballs off the truck, every 15 s" },
	{ id = "halogen", cat = "Truck", name = "Halogen headlights", cost = 9, once = true, desc = "Brighter, whiter, further" },
	{ id = "lightbar", cat = "Truck", name = "Roof light bar", cost = 10, once = true, desc = "Doubles your view of the road" },
	{ id = "armor", cat = "Truck", name = "Rear door armor", cost = 10, once = true, desc = "Spiked plate, door lasts 2.5x longer" },
	{ id = "cage", cat = "Truck", name = "Windshield cage", cost = 10, once = true, desc = "Steel bars, windshield lasts 2.5x longer" },
	{ id = "bigtank", cat = "Truck", name = "Second fuel tank", cost = 14, once = true, desc = "+60% fuel capacity" },
	{ id = "shock", cat = "Truck", name = "Electric rear door", cost = 16, once = true, desc = "Shocks whatever claws at it" },
	{ id = "engine", cat = "Truck", name = "Engine rebuild", cost = 18, once = true, desc = "More pull and a higher top speed" },
	{ id = "plow", cat = "Truck", name = "Ram plow", cost = 25, once = true, desc = "Steel plow over the nose. Cars go flying, +1 scrap each" },

	{ id = "trailer", cat = "Trailer", name = "Open gun trailer", cost = 14, once = true, desc = "An open deck you can shoot from" },
	{ id = "turret", cat = "Trailer", name = "Minigun", cost = 14, once = true, needs = "trailer", desc = "Six barrels, bolted to the open trailer" },
	{ id = "decklight", cat = "Trailer", name = "Deck flood lights", cost = 7, once = true, needs = "trailer", desc = "Lights the road behind the minigun" },
	{ id = "shield", cat = "Trailer", name = "Gunner's armor", cost = 10, once = true, needs = "turret", desc = "Half damage while you man the minigun" },
	{ id = "magnet", cat = "Trailer", name = "Scrap magnet", cost = 10, once = true, desc = "+2 scrap from every eyeball shot on the road" },
	{ id = "belt", cat = "Trailer", name = "Long ammo belt", cost = 12, once = true, needs = "turret", desc = "Minigun holds 300 rounds" },
	{ id = "rounds", cat = "Trailer", name = "Heavy rounds", cost = 16, once = true, needs = "turret", desc = "Minigun hits 50% harder" },
}
C.RecipeById = {} :: { [string]: any }
for _, r in C.Recipes do C.RecipeById[r.id] = r end

C.Skin = {
	firstNight = { 12, 30 }, minAway = 40, maxAway = 95,
	chaseGain = 26, footSpeed = 25, fleeSpeed = 95, scareDamage = 45, -- damage that makes it run while hunting
	doorDps = 9, glassDps = 7, grabTime = 7, rescueHits = 4, reach = 15, footReach = 9,
	bossHealth = 13_000, bossPerPlayer = 5_000, bossStagger = 0.12, bossStaggerTime = 5,
	bossBleedAfter = 240, bossBleed = 0.0035, -- after this long in the cave its wounds catch up: share of its health per second
	bossWipe = 0.05, -- it also loses this much each time it wipes the whole team, and never heals
}
C.Eye = { health = 90, damage = 16, speed = 11, bite = 1.3, wake = 24 }
C.Swarm = { minGap = 120, maxGap = 270, life = 70, most = 7, health = 80, damage = 9, bite = 1.7, gnaw = 1.1, speed = 30, scrap = 3, alone = 0.55 } -- eyeballs that chase the truck every 2 to 5 minutes
C.TunedSpeed, C.TunedPull = 1.12, 1.3
C.FlareFear = 3 -- a flare scares the Skinwalker this many times more than its damage
function C.magOf(id: string, belt: boolean): number return if id == "turret" and belt then 300 else C.Guns[id].mag end
C.Crawler = { health = 34, damage = 11, speed = 19, bite = 0.9 }

-- secret chests: one in every second or third house, always somewhere you would not look. Everyone in the truck gets the coins
C.Chest = { every = { 2, 3 }, coins = 25, gold = 100, goldOdds = 1 / 6 }
-- the lobby shop. Coins buy exactly what the line says
C.Supplies = { -- packed for your next run, one of each
	{ id = "flashlight", name = "Flashlight", cost = 20, desc = "Start the run with a flashlight" },
	{ id = "scrap", name = "Sack of scrap", cost = 30, desc = "Start the run with 8 more scrap" },
	{ id = "ammo", name = "Ammo crate", cost = 30, desc = "Start the run with 60 more ammo" },
	{ id = "can", name = "Spare fuel can", cost = 35, desc = "One full can on the rack" },
	{ id = "Boots", name = "Ice cleats", cost = 50, desc = "Sprint faster and longer from the start" },
	{ id = "Vest", name = "Scrap vest", cost = 75, desc = "Bites hurt 40% less from the start" },
	{ id = "shotgun", name = "Pump Shotgun", cost = 90, desc = "In your hands from the first metre" },
	{ id = "revive", name = "Instant revive", cost = 120, desc = "Kept until you use it. Buy as many as you like", keep = true },
}
C.Styles = { -- yours forever. The truck wears the paint of the player who opened it
	{ id = "red", slot = "Paint", name = "Rust red", cost = 0, desc = "The truck as you found it" },
	{ id = "midnight", slot = "Paint", name = "Midnight blue", cost = 150, desc = "Truck paint", color = Color3.fromRGB(22, 38, 92) },
	{ id = "forest", slot = "Paint", name = "Forest green", cost = 150, desc = "Truck paint", color = Color3.fromRGB(26, 70, 38) },
	{ id = "bone", slot = "Paint", name = "Bone white", cost = 200, desc = "Truck paint", color = Color3.fromRGB(186, 180, 164) },
	{ id = "hazard", slot = "Paint", name = "Hazard orange", cost = 250, desc = "Truck paint", color = Color3.fromRGB(196, 84, 14) },
	{ id = "gold", slot = "Paint", name = "Gold", cost = 0, pass = "vip", desc = "Truck paint for VIPs", color = Color3.fromRGB(206, 150, 34) },
	{ id = "white", slot = "Torch", name = "Plain bulb", cost = 0, desc = "Flashlight beam", color = Color3.fromRGB(255, 240, 214) },
	{ id = "amber", slot = "Torch", name = "Amber bulb", cost = 60, desc = "Flashlight beam", color = Color3.fromRGB(255, 176, 84) },
	{ id = "green", slot = "Torch", name = "Green bulb", cost = 90, desc = "Flashlight beam", color = Color3.fromRGB(140, 255, 150) },
	{ id = "violet", slot = "Torch", name = "Violet bulb", cost = 120, desc = "Flashlight beam", color = Color3.fromRGB(190, 140, 255) },
	{ id = "sun", slot = "Torch", name = "Gold bulb", cost = 0, pass = "vip", desc = "Flashlight beam for VIPs", color = Color3.fromRGB(255, 208, 70) },
}
C.StyleById = {} :: { [string]: any }
for _, s in C.Styles do C.StyleById[s.id] = s end
C.ReviveSafe = 5 -- seconds nothing can touch you after an instant revive

C.Tags = { "Truck", "World" }
return C
