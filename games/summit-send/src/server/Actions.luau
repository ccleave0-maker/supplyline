--!strict
-- What each remote does. Nothing here trusts an argument: every id is looked up in the server's own tables.
local ReplicatedStorage = game:GetService("ReplicatedStorage")
local Shared = ReplicatedStorage:WaitForChild("Shared")
local Catalog = require(Shared:WaitForChild("Catalog"))
local Layout = require(Shared:WaitForChild("Layout"))
local Progress = require(Shared:WaitForChild("Progress"))
local Types = require(Shared:WaitForChild("Types"))
local Runs = require(script.Parent.Runs)

export type Session = { who: any, slot: number, profile: Progress.Profile, mountain: string?, dirty: boolean }
export type Host = {
	mountain: (id: string) -> { meta: Types.MountainMeta, layout: Layout.Layout }?,
	send: (who: any, remote: string, ...any) -> (),
	enter: (s: Session, id: string) -> boolean, -- puts the pack where the client can load it
	looks: (s: Session) -> (), -- tell everybody what this rider wears and where they are
	now: () -> number,
}

local Actions = {}
Actions.__index = Actions
function Actions.new(host: Host): any return setmetatable({ host = host }, Actions) end

local function push(self: any, s: Session)
	s.dirty = true
	self.host.send(s.who, "Profile", s.profile)
end
local function notice(self: any, s: Session, kind: string, text: string) self.host.send(s.who, "Notice", kind, text) end
local function objectives(self: any, s: Session, done: { string }, crowned: boolean?)
	for _, text in done do notice(self, s, "objective", text) end
	if #done > 0 and s.mountain and Progress.complete(s.profile, s.mountain) then
		local nextUp = Catalog.mountains[Catalog.mountain[s.mountain].order + 1]
		if nextUp and not s.profile.unlocked[nextUp.id] then
			notice(self, s, "unlock", string.format("%s conquered. The lift pass for %s costs %d coins.", Catalog.mountain[s.mountain].name, nextUp.name, nextUp.price))
		end
	end
	if crowned then notice(self, s, "unlock", string.format("All ten mountains conquered! +%d coins", Catalog.crown)) end
end

function Actions.Travel(self: any, s: Session, id: any): boolean
	local m = if type(id) == "string" then Catalog.mountain[id] else nil
	if not m then return false end
	if not s.profile.unlocked[m.id] then
		notice(self, s, "error", "You need the lift pass for " .. m.name .. " first.")
		return false
	end
	if s.mountain == m.id then return true end
	if not self.host.enter(s, m.id) then
		notice(self, s, "error", m.name .. " is not available right now.")
		return false
	end
	Runs.leaveMountain(s.who)
	s.mountain, s.profile.last, s.dirty = m.id, m.id, true
	self.host.looks(s)
	return true
end

function Actions.Buy(self: any, s: Session, id: any)
	local ok, text = Progress.buy(s.profile, id)
	notice(self, s, if ok then "unlock" else "error", text)
	if ok then push(self, s); self.host.looks(s) end
end
function Actions.Equip(self: any, s: Session, id: any)
	local ok, text = Progress.equip(s.profile, id)
	if ok then push(self, s); self.host.looks(s) else notice(self, s, "error", text) end
end
function Actions.Upgrade(self: any, s: Session, id: any)
	local ok, text = Progress.upgrade(s.profile, id)
	notice(self, s, if ok then "unlock" else "error", text)
	if ok then push(self, s) end
end
function Actions.Unlock(self: any, s: Session, id: any)
	local ok, text = Progress.unlock(s.profile, id)
	notice(self, s, if ok then "unlock" else "error", text)
	if ok then push(self, s) end
end

function Actions.RunStart(self: any, s: Session, trail: any, mode: any)
	local m = s.mountain and self.host.mountain(s.mountain)
	if m then Runs.start(s.who, m.layout, trail, mode, Progress.keep(s.profile), self.host.now()) end
end
function Actions.RunCancel(_self: any, s: Session) Runs.cancel(s.who) end
function Actions.RunFinish(self: any, s: Session, claimed: any)
	local m = s.mountain and self.host.mountain(s.mountain)
	if not m then return end
	local report, why = Runs.finish(s.who, claimed, self.host.now())
	if not report then
		self.host.send(s.who, "RunResult", { ok = false, reason = why })
		return
	end
	local meta = m.meta.trails[report.trail]
	local reward: any = Progress.finishRun(s.profile, s.mountain :: string, meta, report)
	reward.time, reward.trail, reward.mode, reward.name = report.time, report.trail, report.mode, meta.name
	reward.style, reward.gates, reward.gatesTotal, reward.air = report.style, report.gates, report.gatesTotal, report.air
	push(self, s)
	self.host.send(s.who, "RunResult", reward)
	objectives(self, s, reward.objectives, reward.crown)
end

function Actions.Trick(self: any, s: Session, name: any, points: any)
	if not s.mountain then return end
	local allowed, inRun = Runs.trick(s.who, name, points, self.host.now())
	if allowed <= 0 then return end
	local had = s.profile.crown
	local coins, done = Progress.trick(s.profile, s.mountain, name, allowed, not inRun)
	if coins > 0 or #done > 0 then push(self, s) end
	if coins > 0 then notice(self, s, "trick", string.format("%s  +%d coins", name, coins)) end
	objectives(self, s, done, s.profile.crown and not had)
end

function Actions.Flake(self: any, s: Session, trail: any, index: any)
	local m = s.mountain and self.host.mountain(s.mountain)
	if not m or not Runs.flake(s.who, m.layout, trail, index, self.host.now()) then return end
	local had = s.profile.crown
	local coins, new, done = Progress.flake(s.profile, s.mountain :: string, trail, index)
	push(self, s)
	notice(self, s, "flake", string.format(if new then "New golden flake  +%d coins" else "+%d coins", coins))
	objectives(self, s, done, s.profile.crown and not had)
end
return Actions
