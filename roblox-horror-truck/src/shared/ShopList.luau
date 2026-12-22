--!strict
-- What Robux can buy. Everything is direct: you always see exactly what you get, nothing is random.
-- tools/make_shop.py creates these on Roblox and writes the ids in here. While an id is 0 the game hides that button.
-- One entry per line, with key and id first: the tool edits these lines.
return {
	products = {
		{ key = "revive", id = 0, price = 25, name = "Instant Revive", desc = "Get back up right away with full health.", add = { Revives = 1 } },
		{ key = "rescue", id = 0, price = 79, name = "Revive Everyone", desc = "Brings your whole truck back right away with full health.", add = { Rescues = 1 } },
		{ key = "scrap20", id = 0, price = 25, name = "Bag of Scrap", desc = "20 scrap for the workbench.", add = { Scrap = 20 } },
		{ key = "scrap60", id = 0, price = 65, name = "Crate of Scrap", desc = "60 scrap for the workbench.", add = { Scrap = 60 } },
		{ key = "scrap150", id = 0, price = 139, name = "Truckload of Scrap", desc = "150 scrap for the workbench.", add = { Scrap = 150 } },
		{ key = "coins250", id = 0, price = 49, name = "Pouch of Coins", desc = "250 coins for the lobby shop.", add = { Coins = 250 } },
		{ key = "coins1000", id = 0, price = 159, name = "Chest of Coins", desc = "1,000 coins for the lobby shop.", add = { Coins = 1000 } },
	},
	passes = {
		{ key = "starter", id = 0, price = 149, name = "Starter Kit", desc = "Begin every run with a flashlight and 6 extra scrap." },
		{ key = "second", id = 0, price = 249, name = "Second Chance", desc = "One free instant revive in every run." },
		{ key = "scavenger", id = 0, price = 199, name = "Scavenger", desc = "+1 scrap from every pile you pick up." },
		{ key = "double", id = 0, price = 149, name = "Double Coins", desc = "Secret chests give you twice as many coins." },
		{ key = "vip", id = 0, price = 299, name = "VIP", desc = "Gold truck paint, gold flashlight beam and a VIP lobby tag." },
	},
} :: {
	products: { { key: string, id: number, price: number, name: string, desc: string, add: { [string]: number } } },
	passes: { { key: string, id: number, price: number, name: string, desc: string } },
}
