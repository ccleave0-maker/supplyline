# Summit Send: how the pieces fit

Realistic, cinematic ski and snowboard game. Ten real mountains. One place, no avatars: `Players.CharacterAutoLoads = false`,
the client simulates its own rider, the server relays states and owns money, saves, runs and unlocks.
`Workspace.StreamingEnabled = false`. Every mountain is built locally, at the world origin, on the client that rides it.

## Conventions
- 1 stud = 1 m across, heights x1.35. +X east, +Z south, +Y up. Play square: x and z in [-2560, 2560], height grid 641 x 641, cell 8.
- `yaw`: forward = (sin yaw, 0, cos yaw). Models face -Z, so place with `CFrame.lookAlong(pos, forward)`.
- Surfaces: 0 powder, 1 groomed, 2 rock, 3 ice.
- `--!strict` everywhere, `--!native` on hot modules. Pure modules live in `src/shared` and may not touch services at require time, so Lune can test them.
- Require by `script.Parent` paths (`local Shared = game:GetService("ReplicatedStorage"):WaitForChild("Shared")` from client/server).
- All money shown to players is in-game coins. No Robux products.

## Rojo mapping
`src/shared` -> ReplicatedStorage.Shared, `src/client` -> StarterPlayerScripts.Client (`init.client.luau`), `src/server` -> ServerScriptService.Server (`init.server.luau`),
`src/data/packs/<id>/` -> ServerStorage.Packs.<id> (folder of StringValues from .txt files), `src/data/assets/` -> ReplicatedStorage.AssetPack (StringValues).
The server clones a pack into ReplicatedStorage.Packs when somebody travels there.

## Files and owners
| File | Owner | API |
|---|---|---|
| shared/Types.luau | lead | shared types, read it first |
| shared/Codec.luau, shared/Field.luau, client/Assets.luau, client/World.luau, client/Trees.luau, client/Lifts.luau, pipeline/export_luau.py, shared/Generated/MountainIndex.luau (generated) | world | see below |
| shared/Ride.luau, shared/Features.luau, shared/Tricks.luau, shared/Pose.luau, shared/Packet.luau | ride | see below |
| client/RiderView.luau, client/Effects.luau, client/Weather.luau, client/CameraRig.luau, client/Audio.luau, client/Sky.luau | fx | see below |
| shared/Catalog.luau, shared/Progress.luau, shared/Trail.luau, shared/Layout.luau, shared/Net.luau, server/*, client/RunTracker.luau, client/Collectibles.luau | economy | see below |
| client/UI/*, client/Input.luau | ui | see below |
| pipeline/build_assets.py, pipeline/build_snow.py | art | props.npz v2, below |
| client/init.client.luau, default.project.json, tests/harness.luau, README.md | lead | glue |

### world
- `Codec.inflate(chunks: {string}): buffer` (join base64 chunks, EncodingService decode + zstd), `Codec.image(b: buffer, half: boolean?): (width, height, rgba buffer)` mirrors `pipeline/codec.py`.
- `Field.new(heights: buffer(f32 641*641), surface: buffer(u8), corridor: buffer(u8)): Field`; `field:height(x, z)`, `field:normal(x, z): Vector3`, `field:surface(x, z): number`, `field:inside(x, z): boolean`, all smooth (bicubic or smoothed bilinear) and allocation-light. `Field.fromPack(pack: Instance)`.
- `Assets.load(onProgress)`, `Assets.make(name, tint: Color3?): Handle` with `handle.model`, `handle.parts: {{part: MeshPart, offset: CFrame}}`; `Assets.place(handle, cf)`; `Assets.collect(handle, cf, partsOut, cfOut)` for `workspace:BulkMoveTo`; `Assets.has(name)`. A missing mesh API must fall back to simple smooth parts, never an error. If `ReplicatedStorage.ImportedAssets` holds a MeshPart called `<Asset>__<Material>`, prefer it.
- `World.load(id: string, pack: Folder, onProgress: (number, string) -> ()): World`; fields `id, field, meta, trees, rocks`; `world:step(dt, camPos)`; `world:destroy()`.
### ride (all pure)
- `Features.new(meta, trees, rocks, field): Features` (kickers, rails, tree and rock collision grid). Kicker sizes: `KICK = {{14,15,3.0},{21,19,5.6},{30,24,9.4}}` length, width, lip height, profile `h*t^1.75`; rail 40 long, 3 high, starts at the jump point.
- `Ride.new(kind, stats, spawn: {pos, yaw}): RideState`; `Ride.step(state, input, dt, field, features)`; events are appended to `state.events`, the caller clears them.
- `Pose.solve(p: PoseInput): {[string]: CFrame}` world CFrames for every rider segment and the gear.
- `Packet.encode(p: PoseInput): buffer`, `Packet.decode(b: buffer, offset): (PoseInput, nextOffset)`; at most 40 bytes a rider.
### fx
- `RiderView.new(look: Look): RiderView`; `view:update(p: PoseInput, dt, detail: number)`, `view:setLook(look)`, `view:destroy()`.
- `Effects.init()`, `Effects.rider(key, p: PoseInput, look, isLocal, dt)`, `Effects.burst(pos, power)`, `Effects.step(dt, camCF)`.
- `Sky.apply(meta)` lighting; `Weather.start(id, field)`, `Weather.step(dt, camCF, serverTime)`, `Weather.state(id, serverTime): {snow, wind: Vector3, fog, name}` (pure part in it, always at least light snow).
- `CameraRig.step(dt, state: RideState, field, input)`, `CameraRig.kick(power)`, `CameraRig.orbit(dt, focus, field)` for menus. `Audio.init()`, `Audio.rider(p, dt)`, `Audio.play(name)`, `Audio.step(dt, wind)`.
### economy
- `Catalog.mountains` (order, id, price of the lift pass, objectives, treeMix, stormy), `Catalog.items` (id, slot, kind, name, price, stats, colours), `Catalog.upgrades`. `Progress` = pure profile rules (new, sanitize, buy, equip, canUnlock, unlock, reward, objective progress).
- `Trail.new(points, width): Trail`; `trail:project(pos, hint): (distanceAlong, offset, index)`. `Layout.build(meta): {trails = {{start, finish, gates, flakes, markers}}}` deterministic, same on both sides.
- `Net` names every remote. Client -> server: `Travel(id)`, `Buy(itemId)`, `Equip(itemId)`, `Upgrade(id)`, `Unlock(id)`, `RunStart(trail, mode)`, `RunFinish(...)`, `State(buffer)` unreliable. Server -> client: `Profile(profile)`, `Riders(buffer)` unreliable, `Looks(...)`, `RunResult(...)`, `Notice(kind, text)`.
- `RunTracker.start(world, trailIndex, mode)`, `RunTracker.step(dt, state)`, `RunTracker.info(): RunInfo`, `RunTracker.stop()`; `RunTracker.free()` = free skiing (`info.mode == "free"`, never active, start and finish lines do nothing), `RunTracker.summit(meta)` = the trail that begins highest; `Collectibles.load(world, layout)`, `Collectibles.step(dt, pos)`.
### ui
- Free Ski: `callbacks.freeSki(fromTrail: number?)` from the big button on the Trails screen (nil = top of the mountain). It is client only: the server just sees a rider without a run, so tricks and flakes pay the outside-run rate and nothing counts as a trail. `callbacks.retry` (R, D-pad down, "Back to top") returns to where it began; `callbacks.freeRide` still only closes the menu.
- `Input.init()`, `Input.read(): InputState`, `Input.on(action, fn)`; keyboard, gamepad, touch.
- `UI.init(callbacks: UICallbacks)`, `UI.setProfile(profile)`, `UI.hud(state, run: RunInfo?, weatherName)`, `UI.event(kind, data)`, `UI.loading(fraction, text)`, `UI.showHud(on)`, `UI.open(screen)`, `UI.close()`, `UI.isOpen()`.

## props.npz v2 (art -> world)
`head` JSON `{assets: {Name: [part]}}`, part = `{m: Enum.Material name, tex: texture name or null, alpha: 0/1 cut-out, two: 0/1 double sided, tint: 0/1 recoloured in game, refl: 0..1 reflectance, trans: 0..1 transparency, nv, nt, o: byte offset, lo: [3], sz: [3], uv: [u0, v0, du, dv]}`.
`blob` per part, packed one after another: positions u16 x3 (inside lo..lo+sz), normals i8 x3, uv u16 x2, colour u8 x3 (AO already multiplied in; tint parts are grey), triangles u16 x3. At most 60000 vertices and 20000 triangles a part.
Coordinates are Roblox ones (X right, Y up, -Z forward). Triangles wind counter-clockwise seen from outside. `tex_<name>`: uint8 H x W x 3 or 4, sides divisible by 16, at most 1024. v = 0 is the top row.
Trees come from `trees.npz` (see build_trees.py) and are exported as `Tree_<Species>` and `TreeFar_<Species>` (three crossed quads).
Rider segments: origin at the joint nearer the body, limb runs down -Y, front of the body is -Z. Names and lengths in studs:
`Rider_Pelvis` (origin between the hips), `Rider_Torso` (origin at the waist, neck at +1.75 Y), `Rider_Head` (origin at the neck base, balaclava and neck warmer; head centre +0.62 Y), `Rider_UpperArm` 1.0, `Rider_Forearm` 0.95, `Rider_Hand` 0.45, `Rider_Thigh` 1.3, `Rider_Shin` 1.25 (ends in the boot cuff).
Hips are 0.34 either side, shoulders 0.72 either side at torso +1.45 Y, ankle 0.5 above the ski base. `Helmet_1..5` and `Goggles_1..4` share the head origin.
Gear: `Ski_1..7`, `Board_1..7` (origin: middle of the base, boots included; board nose is -Z), `Pole` (origin at the grip, tip 3.1 down).
Snow cards: `Snow_0..15`, unit quads in XY facing +Z, textured from the 4 x 4 `snow` atlas: 0-5 soft powder puffs, 6-9 stretched spray sheets (thrown toward +X, dense at -X), 10-12 flying grains, 13 flake, 14 soft glow, 15 soft round shadow.

## Checks
`tests/run.luau <area>` runs one area in Lune; every area keeps its own `tests/<area>.luau` and must finish in under a minute.

## What the entry script calls (see `src/client/init.client.luau`)
Player attributes set by the server: `Slot` (1..255, id in Riders and Looks), `Mountain` (current mountain id, set after its pack is in ReplicatedStorage.Packs).
- economy: `Progress.look(profile): Look`, `Progress.stats(profile): Stats`, `RunTracker.event(rideEvent)`, `Collectibles.clear()`. `Looks` rows are `{slot, userId, name, mountain, look}`.
- world: `World.setQuality(level)`; levels are 1 low, 2 medium, 3 high.
- fx: `CameraRig.reset(state)`, `Effects.setField(field)`, `Effects.setQuality(level)`, `Effects.forget(key)`, `Sky.setQuality(level)`, `Sky.step(dt, serverTime)`, `view:setName(name)`, `Audio.setVolume(0..1)`, `Audio.play("finish" | "coin" | "unlock" | "land" | "crash" | "click" | "gate")`. The local rider's effect key is 0, others use their slot.
- ui: actions `Map`, `Mountains`, `Shop`, `Retry`, `Back`; screens `"Trails"`, `"Mountains"`, `"Shop"`, `"Settings"`; `UI.event(kind, data)` kinds: every RideEvent kind, `"result"` (RunResult), `"notice"` `{kind, text}`, `"gate"`, `"flake"`.

## When Roblox refuses runtime models
`Assets.probe` builds one tiny mesh and one tiny picture before loading, trying each way in `WAYS` until one works. A model that fails later
tries the remaining ways alone and never switches the others off. If no way works, `Simple` builds trees, riders and props from plain
parts, `Peaks` builds the landscape from wedges coloured by the satellite photo, thrown snow uses particles only, and `Note` tells the
player what to switch on. `BOOT_BLOCKED=1 lune run tests/run.luau boot` starts the game that way.

## Sounds
`Server.Sounds` searches Roblox's sound library with the words in `Shared.SoundLibrary`, accepts only endorsed or official recordings, and
writes the ids as attributes on `ReplicatedStorage.SoundPicks`. `Audio` starts with the client's built-in files and swaps each one once the
recording has loaded.
