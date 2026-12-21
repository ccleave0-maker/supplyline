--!strict
-- Every number that shapes the game lives here.
local C = {}

C.MAX_PARTY = 5
C.GORE = true -- false: the second-grab scene cuts to black before the kill (needed for a lower maturity rating)
C.LOBBY_COUNTDOWN = 25 -- seconds after a host opens a square

-- route: about 95 minutes of road and scavenging, then a 10 minute hunt
C.SEG = 64
C.ROUTE = 290_000 -- studs
C.BOSS_LENGTH = 45_000 -- the last stretch, ~10 min at cruising speed
C.MILESTONES = 16 -- dead players come back at each one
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
	tank = 100, burnPerStud = 100 / 21_000, startFuel = 62, fumes = 13, bossBurn = 0.36, bigTank = 60, canFuel = 50,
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
	turret = { mesh = "turret_gun", name = "Mounted Gun", damage = 26, rate = 0.11, mag = 80, reload = 3.5, spread = 1.1, pellets = 1, range = 500, auto = true, kick = 1.6, ammo = 0.25, sound = "heavy_gun" },
} :: { [string]: Gun }

-- order = order on the bench. `needs` another upgrade, `once` = truck upgrade, `gun`/`personal` = goes to the crafter
C.Recipes = {
	{ id = "flashlight", name = "Flashlight", cost = 2, personal = true, desc = "The dark is total. Get this first." },
	{ id = "lamps", name = "Trailer lights", cost = 4, once = true, desc = "Light over the bench and the bunks" },
	{ id = "ammo", name = "Ammo box", cost = 3, desc = "+30 shared ammo" },
	{ id = "medkit", name = "Med kit", cost = 5, desc = "Full health, closes the first wound" },
	{ id = "door", name = "Weld the rear door", cost = 3, desc = "Repairs what it tore open" },
	{ id = "glass", name = "New windshield", cost = 3, desc = "Repairs the windshield" },
	{ id = "shotgun", name = "Pump Shotgun", cost = 8, gun = true, desc = "8 pellets. Brutal up close" },
	{ id = "rifle", name = "Hunting Rifle", cost = 12, gun = true, desc = "One heavy, exact shot" },
	{ id = "smg", name = "Scrap SMG", cost = 20, gun = true, desc = "Fully automatic" },
	{ id = "rearlight", name = "Rear flood lights", cost = 6, once = true, desc = "See what is behind you" },
	{ id = "sidelight", name = "Side flood lights", cost = 8, once = true, desc = "Lights the tree line" },
	{ id = "lightbar", name = "Roof light bar", cost = 10, once = true, desc = "Doubles your view of the road" },
	{ id = "armor", name = "Rear door armor", cost = 10, once = true, desc = "Spiked plate, door lasts 2.5x longer" },
	{ id = "rambar", name = "Ram bar", cost = 8, once = true, desc = "Smash wrecks without losing speed" },
	{ id = "bigtank", name = "Second fuel tank", cost = 14, once = true, desc = "+60% fuel capacity" },
	{ id = "trailer", name = "Open gun trailer", cost = 20, once = true, desc = "An open deck you can shoot from" },
	{ id = "turret", name = "Mounted gun", cost = 18, once = true, needs = "trailer", desc = "Bolts onto the open trailer" },
	{ id = "revive", name = "Radio for help", cost = 10, desc = "Brings back everyone who died" },
}
C.RecipeById = {} :: { [string]: any }
for _, r in C.Recipes do C.RecipeById[r.id] = r end

C.Skin = {
	firstDelay = 75, minAway = 55, maxAway = 125, bossGap = 4,
	chaseGain = 26, footSpeed = 25, fleeSpeed = 95, scareDamage = 45, -- damage that makes it run while hunting
	doorDps = 9, glassDps = 7, grabTime = 7, rescueHits = 4, reach = 15, footReach = 9,
	bossHealth = 16_000, bossPerPlayer = 4_500, bossStagger = 0.12, bossStaggerTime = 5,
	bossGateBleed = 0.0035, -- share of its health it loses per second once you hold out at the gate
	bossWipe = 0.05, -- it also loses this much each time it wipes the whole team, and never heals
}
C.Eye = { health = 90, damage = 16, speed = 11, bite = 1.3, wake = 24 }
C.Crawler = { health = 34, damage = 11, speed = 19, bite = 0.9 }

C.Tags = { "Truck", "World" }
return C
