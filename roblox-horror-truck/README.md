# Last Haul

A Roblox horror game for 1 to 5 players. One truck, 180 km of snowed-in highway, a night that keeps coming back, and something waiting in the mountain at the end.

Every model was built from scratch in Blender (`blender/`), except the survivors, who are plain Roblox noobs drawn with blocks. Every line of code is new. No toolbox items, free models or kits.

## Open it

1. In Roblox Studio choose File > Open from File and pick `LastHaul.rbxlx`.
2. Open File > Experience Settings > Security and turn on **Allow Mesh / Image APIs**. The models are built when the game loads, and without this you only see grey boxes. For the published game Roblox also asks the owner to be ID verified and 13 or older.
3. Press Play. Step on a square, pick Ride alone, and drive. In Studio the run starts in the same server. In the published game each party gets its own private server.

Set the server size to about 30 in Experience Settings > Places. Each run takes at most 5.

## The road

Six lanes under packed snow, with a buried median, bridges, overhead signs and traffic nobody drove out of. In a jam one lane is always open. Two red flares burning on the shoulder mark a house: pull over, get out, loot it, get back in. Most are on your side, some are across the median.

It never stops snowing. The road ends in a mountain. Drive in, the way out caves in behind you, and you fight the Skinwalker in its own nest. Kill it and the last wall falls open.

## Day and night

One day is 12 minutes: 6.5 minutes of daylight, a short dusk, 4 minutes of night and a sunrise. The counter at the top shows the day and how long until dark. In daylight only eyeballs and crawlers are out. The Skinwalker hunts on the road at night only and runs at sunrise. The numbers are in `Config.Day`.

## Towns and survivors

Three abandoned towns stand along the road: Pinehollow, Graywick and Saint Orla. In each one somebody is locked in room 6 of the hotel, and the key is in one of the houses. Let them out and they ride with you and shoot: Walter, June and Theo, Nadia.

## Bandages

When somebody dies the body stays where it fell. Hold Use on it for 3 seconds with a bandage and they get up. You start with 2, find more in houses, and make them at the workbench for 4 scrap. Riding alone, you patch yourself up after 5 seconds. If everybody is down with nothing left, the run goes back to the last checkpoint, one every 10% of the road.

## What hunts you

- **The Skinwalker** chases the truck at night, screams and runs when you shoot it, and comes back. The first grab costs half your health, the second kills. In the cave it stops being afraid.
- **Eyeball packs** come up behind the moving truck every 2 to 4.5 minutes. The minigun on the open trailer is made for them. Every one you shoot drops 2 to 4 scrap (more with the magnet), which flies into the truck by itself. Ignore them and they chew through the back door and come in.
- **Houses** have crawlers outside and sometimes three eyeballs inside.

## The workbench

37 things in five tabs: Supplies, You, Guns, Truck and Trailer. The big ones:

- **Ram plow, 25 scrap.** Cars fly, spin, roll and shed parts, you barely slow down, the windshield is safe, and each car pays 1 scrap. Without it a hit costs a third of your speed and cracks the glass.
- **Open gun trailer, 14**, then **minigun, 14**, then belt, heavy rounds, gunner's armor and deck lights for it.
- **Flare gun, 10.** One hit sends the Skinwalker running.
- **Roof hatch, 8**: a ladder and a way up from the inside. **Camp stove, 12**: slowly heals everyone in the trailer.
- **Electric rear door, 16**, **blast horn, 9**, **windshield cage, 10**, **snow chains, 8**, **engine rebuild, 18**.

The inside of the truck is lit from the start. A short guide pops up the first time somebody joins the lobby, and the How to play button opens it again.

## Controls

| | Keyboard | Gamepad | Phone |
|---|---|---|---|
| Drive | WASD, Space for the handbrake | Stick, triggers, B | Thumbstick |
| Outside camera / look behind | V / hold C | Y / hold LB | View / Behind |
| Horn / high beams | H / L | L3 / D-pad down | Horn / High |
| Use | E | X | Tap the prompt |
| Shoot / reload / swap | Click / R / Q or 1 to 5 | RT / B / RB | Fire / Reload / Swap |
| Flashlight | F | D-pad up | Light |
| Run | Shift | LT | Push the stick all the way |
| Fight loose when grabbed | Mash E | Mash X | Tap Fire |

## Secret chests and coins

Every second or third house hides a chest: behind furniture, under the stairs, upstairs behind the bed, or outside behind the wall. Gas stations never have one. A normal chest holds 25 coins, one in six is golden and holds 100, and everyone in the truck gets the full amount. Coins are saved and spent at the lit golden chest in the lobby: supplies for the next run, revives, truck paint and flashlight colours.

## Robux items

`src/shared/ShopList.luau` lists 7 products (revive, revive everyone, scrap, coins) and 5 passes with their prices. An id of 0 means it does not exist on Roblox yet, and the live game hides that button. `tools/make_shop.py <universe id>` creates the missing ones with the icons in `art/shop/` and fills in the ids. Rebuild the place file afterwards. Nothing random is sold.

`src/server/Shop.luau` handles purchases and `src/server/Save.luau` stores coins and everything bought. A purchase is only confirmed to Roblox after it is stored, and the same receipt never pays out twice.

## Change the numbers

`src/shared/Config.luau` holds the length of the road, prices, damage, health and timings. `GORE = false` cuts to black before the head comes off.

## Sounds

`src/shared/Sounds.luau` lists every sound with an id. An id of 0 is silent and never causes an error. `tools/upload_audio.py` uploads `audio/*.ogg` and fills in the ids.

## Icon, thumbnails and publishing

`art/` holds the icon (512 x 512), a second icon to test against it (`icon_b.png`), the first one (`icon_old.png`) and six thumbnails (1920 x 1080). They are made for the store page and are not used in the game.

`tools/publish.py <place id>` saves `LastHaul.rbxlx` as a new version of an experience that already exists, and `--live` publishes it. Upload the sounds and rebuild the place file first, or the game is silent.

## Rebuild and test

- Place file: `rojo build -o LastHaul.rbxlx`
- Models: run the scripts in `blender/`, then `tools/pack.py`
- Tests: `tests/` runs the real server and client code in [Lune](https://lune-org.github.io/docs) against a small stand-in for the engine that checks every property and method against Roblox's API list. Set `GAME_ROOT` to `src` and `API_JSON` to the compact API list made by `tools/api_list.py`, then run `lune run tests/smoke.luau`, `lune run tests/crash.luau` (rams every kind of car), `lune run tests/shop.luau` (coins, chests, purchases, revives) and `lune run tests/fullrun.luau <players> <seed> <skill>`.
