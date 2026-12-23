--!strict
-- Shared types. Pure data, no code.

export type Kind = "ski" | "board"

export type Stats = {
	speed: number, -- 0..1 glide and top speed
	turn: number, -- 0..1 edge hold and turn rate
	pop: number, -- 0..1 jump height
	float: number, -- 0..1 powder float
	spin: number, -- 0..1 air rotation speed
}

export type InputState = {
	turn: number, -- -1 left .. 1 right
	tuck: boolean,
	brake: boolean,
	jump: boolean, -- held: crouch and load, released: ollie
	spin: number, -- -1..1 in the air
	flip: number, -- -1 back .. 1 front
	grab: number, -- 0 none, 1..4
	look: Vector2, -- free camera
}

export type RideEvent = {
	kind: string, -- "takeoff" | "land" | "crash" | "trick" | "rail" | "railEnd" | "recover"
	power: number?, -- landing speed into the snow, crash speed
	name: string?, -- trick name
	points: number?,
	clean: boolean?,
}

-- Everything another player needs to draw a rider. RideState contains all of it.
export type PoseInput = {
	kind: Kind,
	pos: Vector3, -- on the snow, between the feet, bottom of the gear
	vel: Vector3,
	yaw: number, -- where the gear points
	up: Vector3, -- gear up direction, smoothed snow normal on the ground
	pitch: number, -- flip angle, radians, + forward
	roll: number, -- off-axis angle in the air
	edge: number, -- -1..1 lean, + right
	crouch: number, -- 0..1
	tuck: number, -- 0..1
	brake: number, -- 0..1 snowplough / heel skid
	grab: number, -- 0 none, 1..4
	air: boolean,
	rail: boolean,
	switch: boolean, -- riding backwards
	crash: number, -- 0 fine .. 1 tumbling
	slip: number, -- sideways skid speed, studs/s, + right
	spray: number, -- 0..1 snow thrown
	surface: number,
	time: number, -- animation clock
}

export type RideState = PoseInput & {
	stats: Stats,
	speed: number,
	airTime: number,
	spin: number, -- radians turned since takeoff
	load: number, -- 0..1 jump charge
	crashTime: number, -- seconds left on the ground after a crash
	combo: number,
	trail: { any }?,
	events: { RideEvent },
}

export type Look = {
	kind: Kind,
	gear: string, -- "Ski_3"
	helmet: string, -- "Helmet_2"
	goggles: string,
	helmetColor: Color3,
	lens: Color3,
	jacket: Color3,
	accent: Color3,
	pants: Color3,
	spray: Color3?, -- tinted snow trail, nil = natural
}

export type Jump = { x: number, z: number, yaw: number, size: number, rail: boolean }
export type TrailMeta = {
	name: string,
	diff: string, -- novice, easy, intermediate, advanced, expert, freeride, extreme
	width: number,
	realLength: number, -- metres
	realDrop: number,
	points: { Vector3 }, -- every 16 studs, top to bottom, on the snow
	jumps: { Jump },
}
export type MountainMeta = {
	id: string,
	name: string,
	place: string,
	lat: number,
	lon: number,
	emin: number, -- real elevation of y = 100
	treeline: number, -- studs
	top: number,
	sun: { number }, -- azimuth, elevation of the photo's sun
	trails: { TrailMeta },
	lifts: { { name: string, kind: string, a: { number }, b: { number } } },
}

export type RunInfo = {
	active: boolean,
	mode: string, -- "run" | "slalom" | "bigair" | "free" (free skiing: never active, no trail, no clock)
	trail: number, -- 0 in free skiing
	name: string,
	time: number,
	progress: number, -- 0..1
	style: number,
	gates: number,
	gatesTotal: number,
	flakes: number,
	flakesTotal: number,
	offTrail: number, -- seconds left before the run is cancelled, 0 = on trail
	best: number?,
}

export type UICallbacks = {
	travel: (id: string) -> (),
	unlock: (id: string) -> (),
	buy: (item: string) -> (),
	equip: (item: string) -> (),
	upgrade: (id: string) -> (),
	startRun: (trail: number, mode: string) -> (),
	freeRide: () -> (), -- closes the menu, whatever was going on goes on
	freeSki: (from: number?) -> (), -- no trail, no clock; from the top of the mountain or the top of one trail
	retry: () -> (),
	quality: (level: number) -> (),
	volume: (level: number) -> (),
}

return {}
