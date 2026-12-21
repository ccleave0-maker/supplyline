# Last Haul

A Roblox horror game for 1 to 5 players. One truck, 210 km of black, snowed-in highway, and something that runs faster than you drive.

Every model was built from scratch in Blender (`blender/`), and every line of code is new. No toolbox items, free models or kits.

## Open it

1. In Roblox Studio choose File > Open from File and pick `LastHaul.rbxlx`.
2. Open File > Experience Settings > Security and turn on **Allow Mesh / Image APIs**. The models are built when the game loads, and without this you only see grey boxes. For the published game Roblox also asks the owner to be ID verified and 13 or older.
3. Press Play. Step on a square, pick Ride alone, and drive. In Studio the run starts in the same server. In the published game each party gets its own private server.

Set the server size to about 30 in Experience Settings > Places. Each run takes at most 5.

## The road

Six lanes under packed snow, with a buried median, bridges, overhead signs and traffic nobody drove out of. In a jam one lane is always open. Two red flares burning on the shoulder mark a house: pull over, get out, loot it, get back in. Most are on your side, some are across the median.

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

## Change the numbers

`src/shared/Config.luau` holds the length of the road, prices, damage, health and timings. `GORE = false` cuts to black before the head comes off.

## Sounds

`src/shared/Sounds.luau` lists every sound with an id. An id of 0 is silent and never causes an error. `tools/upload_audio.py` uploads `audio/*.ogg` and fills in the ids.

## Rebuild and test

- Place file: `rojo build -o LastHaul.rbxlx`
- Models: run the scripts in `blender/`, then `tools/pack.py`
- Tests: `tests/` runs the real server and client code in [Lune](https://lune-org.github.io/docs) against a small stand-in for the engine that checks every property and method against Roblox's API list. Set `GAME_ROOT` to `src` and `API_JSON` to the compact API list made by `tools/api_list.py`, then run `lune run tests/smoke.luau` and `lune run tests/fullrun.luau <players> <seed> <skill>`.
