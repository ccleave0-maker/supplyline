--!strict
-- The survivors you free from the hotels. They walk to the truck, ride along and shoot at whatever comes close.
-- Clients draw them from one attribute per name: "w:<stop id>:<server time they were freed>" or "aboard".
local RS = game:GetService("ReplicatedStorage")
local Shared = RS:WaitForChild("Shared")
local Config, State, Spec = require(Shared.Config), require(Shared.State), require(Shared.TruckSpec)
local World = require(script.Parent.World)
local K = Config.Friend
local Friends = {}

type Friend = { name: string, slot: number, stop: number, at: number, aboard: boolean, cool: number }
Friends.list = {} :: { Friend }
Friends.WALK = 13 -- seconds from the room to the truck

function Friends.reset()
	Friends.list = {}
	for _, t in Config.Towns do for _, n in t.people do State.set("F_" .. n, nil) end end
end
function Friends.free(stop: number, names: { string })
	local now = workspace:GetServerTimeNow()
	for _, n in names do
		table.insert(Friends.list, { name = n, slot = #Friends.list + 1, stop = stop, at = now, aboard = false, cool = 0 })
		State.set("F_" .. n, "w:" .. stop .. ":" .. now)
	end
end
local function has(name: string): boolean
	for _, f in Friends.list do if f.aboard and f.name == name then return true end end
	return false
end
function Friends.mends(): boolean return has("Theo") end
function Friends.heals(): boolean return has("Nadia") end

-- pick(from, range) -> what to shoot at; strike(id, damage) does the rest
function Friends.update(dt: number, pick: (Vector3, number) -> (number?, Vector3?), strike: (number, number) -> (), fx: (string, ...any) -> ())
	for _, f in Friends.list do
		if not f.aboard then
			local st = World.stops[f.stop]
			local gone = math.abs(st.s - World.pose.s) > 60 and World.pose.v > 10 -- they run and jump on
			if workspace:GetServerTimeNow() - f.at > Friends.WALK or gone then
				f.aboard = true
				State.set("F_" .. f.name, "aboard")
				fx("joined", f.name)
			end
			continue
		end
		f.cool -= dt
		if f.cool > 0 then continue end
		local posts = if State.has("trailer") then Spec.deckPosts else Spec.roofPosts
		local id, at = pick(posts[(f.slot - 1) % #posts + 1].Position + Vector3.new(0, 4, 0), K.range)
		if id and at then
			f.cool = K.rate * (0.9 + math.random() * 0.25)
			fx("friendshot", f.name, id, at)
			strike(id, if id == 0 then K.skin else K.damage)
		else
			f.cool = 0.3
		end
	end
end
return Friends
