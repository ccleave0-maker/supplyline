--!strict
-- Paste an uploaded asset id next to each name (tools/upload_audio.py fills this in). 0 = silent, never an error.
return {
	engine_idle = { id = 0, vol = 0.45, loop = true }, engine_drive = { id = 0, vol = 0.5, loop = true }, road_rumble = { id = 0, vol = 0.4, loop = true },
	air_brake = { id = 0, vol = 0.5 }, horn = { id = 0, vol = 0.9, min = 60 },
	pistol = { id = 0, vol = 0.55, min = 30 }, shotgun = { id = 0, vol = 0.7, min = 40 }, rifle = { id = 0, vol = 0.7, min = 50 }, heavy_gun = { id = 0, vol = 0.6, min = 40 }, reload = { id = 0, vol = 0.5 },
	sw_scream = { id = 0, vol = 0.95, min = 60 }, sw_roar = { id = 0, vol = 1, min = 60 }, sw_breath = { id = 0, vol = 0.7, loop = true, min = 10 }, sw_distant = { id = 0, vol = 0.5, min = 120 }, sw_steps = { id = 0, vol = 0.8, loop = true, min = 25 },
	roof_slam = { id = 0, vol = 0.95, min = 30 }, metal_tear = { id = 0, vol = 0.85, min = 25 }, spine_rip = { id = 0, vol = 1, min = 25 },
	eye_chatter = { id = 0, vol = 0.6 }, eye_die = { id = 0, vol = 0.7 }, crawler_screech = { id = 0, vol = 0.6 }, crawler_die = { id = 0, vol = 0.6 },
	heartbeat = { id = 0, vol = 0.7, loop = true }, night_amb = { id = 0, vol = 0.3, loop = true }, house_amb = { id = 0, vol = 0.4, loop = true },
	wind = { id = 0, vol = 0.5, loop = true }, snow_steps = { id = 0, vol = 0.8, loop = true }, flare = { id = 0, vol = 0.35, loop = true, min = 6 },
	car_crash = { id = 0, vol = 0.9, min = 45 }, minigun = { id = 0, vol = 0.75, loop = true, min = 45 }, flare_shot = { id = 0, vol = 0.8, min = 40 }, eye_swarm = { id = 0, vol = 0.9, min = 70 }, zap = { id = 0, vol = 0.8, min = 30 },
	craft = { id = 0, vol = 0.6 }, pickup = { id = 0, vol = 0.5 }, refuel = { id = 0, vol = 0.6 }, door_creak = { id = 0, vol = 0.5 }, click = { id = 0, vol = 0.4 }, stinger = { id = 0, vol = 0.8 }, radio = { id = 0, vol = 0.35, loop = true, min = 5 },
	jump_on = { id = 0, vol = 1, min = 60 }, jumpscare = { id = 0, vol = 0.9 }, leap = { id = 0, vol = 0.9, min = 60 }, grab = { id = 0, vol = 1, min = 40 }, claw = { id = 0, vol = 0.8, loop = true, min = 25 }, riser = { id = 0, vol = 0.65 },
	glass = { id = 0, vol = 0.9, min = 30 }, bite = { id = 0, vol = 0.8 }, upgrade = { id = 0, vol = 0.8, min = 25 },
	music_panic = { id = 0, vol = 0.7, loop = true }, music_pack = { id = 0, vol = 0.5, loop = true },
	music_chase = { id = 0, vol = 0.5, loop = true }, music_boss = { id = 0, vol = 0.6, loop = true }, music_lobby = { id = 0, vol = 0.35, loop = true }, music_dawn = { id = 0, vol = 0.5 },
} :: { [string]: { id: number, vol: number, loop: boolean?, min: number? } }
