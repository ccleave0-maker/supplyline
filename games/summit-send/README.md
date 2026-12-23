# Summit Send

A realistic ski and snowboard game for Roblox on ten real mountains. The ground is the real elevation, the slopes wear real winter
satellite photos, and you ride the real, named trails. Earn coins, buy better skis and boards, finish each mountain's goals and buy the
next lift pass.

## Open it
1. Download `SummitSend.rbxl` and open it in Roblox Studio (File > Open from File).
2. Press Play. The first load of a mountain builds it on your machine, so give it a few seconds. Before Play the workspace is empty.
   If a note on screen says the detailed models are off, the place was saved to Roblox and needs the switch from step 3. Until then
   the game shows simpler trees, riders and peaks made of plain parts.
3. Before you publish: in Studio open Experience Settings > Security and turn on **Allow Mesh / Image APIs** (the detailed trees, riders
   and mountain photos need it in a published game; the account must be ID-verified and 13+). Also turn on
   **Enable Studio Access to API Services** if you want saves to work in Studio.

## Controls
| | Keyboard | Gamepad | Touch |
|---|---|---|---|
| Steer, spin in the air | A / D | left stick | left pad |
| Tuck, front flip in the air | W or Shift | right trigger | Tuck |
| Brake, back flip in the air | S or Ctrl | left trigger | Brake |
| Load and jump | Space | A | Jump |
| Grabs in the air | Q E R F | X Y B, right bumper | Grab |
| Trail map, mountains, gear shop, settings | M, N, B, O | D-pad up, left, right | buttons on screen |
| Retry the run (on the snow) | R | D-pad down | button on screen |
| Look around | hold the right mouse button | right stick | |

## How you progress
Every run pays coins for the trail, your medal, style points, clean riding and the golden flakes you find; steeper mountains pay more.
Coins buy skis, boards, helmets, goggles, clothes, spray colours, upgrades and lift passes. A lift pass goes on sale once all four goals
of the mountain before it are done. Coins are game money only: nothing here costs Robux.

## The ten mountains, in unlock order
Deer Valley, Niseko, Courchevel, Val Thorens, Kitzbühel, Whistler, Zermatt, Verbier, Jackson Hole, Chamonix.

## Rebuild from source
Code: `rojo build -o SummitSend.rbxl`. Tests: `lune run tests/run.luau [area]`; the `boot` area starts the built place file with a stand-in
player and rides it (`BOOT_MOUNTAINS=all` loads all ten).
Pictures: `python pipeline/render_preview.py` and `render_hero.py` shoot Blender stills of the same data the game loads.
Mountains and models (Python 3.13 with `bpy numpy scipy pillow rasterio mgrs zstandard duckdb requests`; set `SEND_CACHE` to an empty folder):

    python pipeline/fetch_osm.py && python pipeline/select_trails.py && python pipeline/fetch_cover.py && python pipeline/fetch_satellite.py
    python pipeline/build_trees.py && python pipeline/build_assets.py && python pipeline/build_snow.py
    PYTHON=python pipeline/build_all.sh && python pipeline/export_luau.py

`build_assets.py` also writes `assets/props.blend` (every model, to open in Blender) and `assets/SummitSend_Props.glb`. The GLB is not in git. If
the mesh API is not an option, import it in Studio and put its MeshParts in `ReplicatedStorage.ImportedAssets`; the game uses them first.

## Sounds
The game starts with the few sounds built into Roblox. The server then looks for real ski, wind and snow recordings in Roblox's free
sound library and uses only ones that Roblox endorses or that Roblox or its library partner published. Each one it finds is listed in
the Output window. To use your own, change the search words in `src/shared/SoundLibrary.luau`.

## Not yet checked in Roblox Studio
This was built and tested outside Studio. Look at these first: how the ground meets the scenery, snow brightness, frame rate on a phone,
touch and gamepad input, and which recordings the sound search picks.

How the code fits together: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Credits for the real-world data
- Trails, lifts, forests, rock: © OpenStreetMap contributors, ODbL, through Overture Maps.
- Winter photos: contains modified Copernicus Sentinel data (2022 to 2026).
- Elevation: Terrain Tiles on AWS (USGS 3DEP, SRTM, EU-DEM produced using Copernicus data, and other sources listed at
  github.com/tilezen/joerd/blob/master/docs/attribution.md).
- Land cover: ESA WorldCover through Overture Maps.

Mountain and trail names are used to describe the real places. The game is not connected to or endorsed by any resort.
