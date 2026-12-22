--!strict
-- Saves with a session lock: one server at a time may write a player's data.
-- A stored value is { data = profile, lock = { id, at } }. The lock is refreshed by every autosave and expires by itself.
export type Result = { status: string, data: any } -- "ok" | "locked" | "error"
export type Store = {
	load: (self: Store, key: string) -> Result,
	save: (self: Store, key: string, data: any, release: boolean) -> string, -- "ok" | "lost" | "error"
}
type Options = { session: string, clock: () -> number, wait: (number) -> (), tries: number?, lockSeconds: number?, lockWait: number? }

local Store = {}
Store.__index = Store
Store.LOCK_SECONDS = 210 -- autosave runs every 75 s, so a live lock is never older than that

function Store.new(source: any, options: Options): Store
	return (setmetatable({ source = source, o = options, lock = options.lockSeconds or Store.LOCK_SECONDS }, Store) :: any) :: Store
end

local function attempt(self: any, key: string, transform: (any) -> any): (boolean, any)
	local err: any = nil
	for i = 1, self.o.tries or 5 do
		local ok, result = pcall(self.source.UpdateAsync, self.source, key, transform)
		if ok then return true, result end
		err = result
		self.o.wait(math.min(8, 0.6 * 2 ^ (i - 1)))
	end
	return false, err
end

-- Claims the save. Waits for another server to let go before giving up.
function Store.load(self: any, key: string): Result
	local deadline = self.o.clock() + (self.o.lockWait or 40)
	while true do
		local locked, data = false, nil :: any
		local ok, err = attempt(self, key, function(old: any)
			locked, data = false, nil
			local now = self.o.clock()
			local lock = if type(old) == "table" then old.lock else nil
			if type(lock) == "table" and lock.id ~= self.o.session and type(lock.at) == "number" and now - lock.at < self.lock then
				locked = true
				return nil
			end
			data = if type(old) == "table" then old.data else nil
			return { data = data, lock = { id = self.o.session, at = now } }
		end)
		if not ok then
			warn("[Store] load " .. key .. ": " .. tostring(err))
			return { status = "error", data = nil }
		end
		if not locked then return { status = "ok", data = data } end
		if self.o.clock() >= deadline then return { status = "locked", data = nil } end
		self.o.wait(5)
	end
end

-- Writes only while this server still holds the lock, so an old session can never roll a newer one back.
function Store.save(self: any, key: string, data: any, release: boolean): string
	local lost = false
	local ok, err = attempt(self, key, function(old: any)
		lost = false
		local lock = if type(old) == "table" then old.lock else nil
		if type(lock) ~= "table" or lock.id ~= self.o.session then
			lost = true
			return nil
		end
		return { data = data, lock = if release then nil else { id = self.o.session, at = self.o.clock() } }
	end)
	if not ok then
		warn("[Store] save " .. key .. ": " .. tostring(err))
		return "error"
	end
	return if lost then "lost" else "ok"
end
return Store
