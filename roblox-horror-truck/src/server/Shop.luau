--!strict
-- Money: passes, Robux products, the coin shop, and spending what you own. The client only ever asks; prices, ids and grants live here.
local Players, RS, MarketplaceService, RunService = game:GetService("Players"), game:GetService("ReplicatedStorage"), game:GetService("MarketplaceService"), game:GetService("RunService")
local Shared = RS:WaitForChild("Shared")
local Config, Net, List = require(Shared.Config), require(Shared.Net), require(Shared.ShopList)
local Save = require(script.Parent.Save)
local Shop = {}

-- the run in progress plugs itself in here, nil in the lobby
type Run = { member: (Player) -> boolean, down: (Player) -> boolean, anyDown: () -> boolean, revive: (Player) -> (), rescue: (Player) -> (), scrap: (Player, number) -> (), perks: (Player) -> () }
Shop.run = nil :: Run?
Shop.lobby = nil :: ((Player) -> ())? -- told when a pass or a style changes in the lobby

local byKey, byId = {} :: { [string]: any }, {} :: { [number]: any }
for _, it in List.products do byKey[it.key] = it; if it.id > 0 then byId[it.id] = it end end
local passKey, passId = {} :: { [string]: any }, {} :: { [number]: any }
for _, it in List.passes do passKey[it.key] = it; if it.id > 0 then passId[it.id] = it end end
local supply = {} :: { [string]: any }
for _, it in Config.Supplies do supply[it.id] = it end

local function tell(p: Player, text: string) Net.Fx:FireClient(p, "note", text) end

-- an open purchase window holds the end of a run back for a moment, so nobody pays for a revive that comes too late
local open: { [Player]: number } = {}
local using: { [Player]: boolean } = {}
function Shop.holding(): boolean
	local run = Shop.run
	for p, by in open do if os.clock() > by then open[p] = nil elseif run and run.member(p) then return true end end
	for p in using do if run and run.member(p) then return true end end
	return false
end

-- passes -----------------------------------------------------------------------------
local function applied(p: Player)
	if Shop.run and Shop.run.member(p) then Shop.run.perks(p) elseif Shop.lobby then Shop.lobby(p) end
end
local function readPasses(p: Player)
	local left = {}
	for _, it in List.passes do if it.id > 0 then table.insert(left, it) end end
	for try = 1, 6 do
		for i = #left, 1, -1 do
			local ok, owns = pcall(function() return MarketplaceService:UserOwnsGamePassAsync(p.UserId, left[i].id) end)
			if ok then -- a failed call means unknown, so it is asked again
				if owns then p:SetAttribute("Pass_" .. left[i].key, true) end
				table.remove(left, i)
			end
		end
		if #left == 0 or not p.Parent then break end
		task.wait(3 * try)
	end
	if p.Parent then applied(p) end
end
function Shop.has(p: Player, key: string): boolean return p:GetAttribute("Pass_" .. key) == true end

-- spending what is banked ----------------------------------------------------------------
-- counters: scrap bought in the lobby or outside the game waits here for the next run
function Shop.deliver(p: Player)
	local run, doc = Shop.run, Save.get(p)
	if not run or not doc or not run.member(p) or doc.Scrap < 1 then return end
	local n = doc.Scrap
	if Save.apply(p, { id = Save.id(), take = { Scrap = n } }) and Shop.run == run and run.member(p) then run.scrap(p, n) end
end

local function use(p: Player, what: "Revives" | "Rescues"): boolean
	local run = Shop.run
	if not run or using[p] or not run.member(p) then return false end
	local function needed(): boolean return Shop.run == run and run.member(p) and (if what == "Revives" then run.down(p) else run.anyDown()) end
	local function act() if what == "Revives" then run.revive(p) else run.rescue(p) end end
	if not needed() then return false end
	if what == "Revives" and p:GetAttribute("FreeRevive") then
		p:SetAttribute("FreeRevive", nil)
		act()
		return true
	end
	if (p:GetAttribute(what) or 0) < 1 then return false end
	using[p] = true
	local ok = Save.apply(p, { id = Save.id(), take = { [what] = 1 } })
	if ok then
		if needed() then act() else Save.apply(p, { id = Save.id(), add = { [what] = 1 } }) end -- a milestone was faster: it goes back in the bank
	end
	using[p] = nil
	return ok
end

-- receipts: stored first, acknowledged after ------------------------------------------------
local function receipt(info: any): Enum.ProductPurchaseDecision
	local later, done = Enum.ProductPurchaseDecision.NotProcessedYet, Enum.ProductPurchaseDecision.PurchaseGranted
	local p = Players:GetPlayerByUserId(info.PlayerId)
	local it = byId[info.ProductId]
	if not p or not it then
		if p then warn("no such product", info.ProductId) end
		return later
	end
	-- the purchase id is the operation id: the same receipt on two servers still pays out once
	if not Save.apply(p, { id = tostring(info.PurchaseId), receipt = true, add = it.add }) then return later end
	task.spawn(function()
		Net.Fx:FireClient(p, "bought", it.key)
		if it.add.Scrap then Shop.deliver(p) end
		if it.add.Revives then use(p, "Revives") elseif it.add.Rescues then use(p, "Rescues") end
		open[p] = nil
	end)
	return done
end

local function prompt(p: Player, key: string)
	local it, pass = byKey[key], passKey[key]
	if pass and pass.id > 0 then
		if Shop.has(p, key) then return tell(p, "You already own this") end
		MarketplaceService:PromptGamePassPurchase(p, pass.id)
	elseif it and it.id > 0 then
		open[p] = os.clock() + 30
		MarketplaceService:PromptProductPurchase(p, it.id)
	elseif it or pass then
		tell(p, "This is not for sale yet")
	end
end

-- coins --------------------------------------------------------------------------------------
local function buy(p: Player, id: string)
	if Shop.run then return end -- the shop is in the lobby
	local s, style = supply[id], Config.StyleById[id]
	local ok, why
	if s then
		ok, why = Save.apply(p, { id = Save.id(), cost = s.cost, pack = if s.keep then nil else s.id, add = if s.keep then { Revives = 1 } else nil })
	elseif style and style.cost > 0 then
		ok, why = Save.apply(p, { id = Save.id(), cost = style.cost, own = style.id, wear = { [style.slot] = style.id } })
		if ok and Shop.lobby then Shop.lobby(p) end
	else
		return
	end
	if ok then Net.Fx:FireClient(p, "coins", id) else tell(p, why or "That did not work") end
end
-- the style a player may really wear right now
function Shop.style(p: Player, slot: string): string
	local s = Config.StyleById[p:GetAttribute(slot) or ""]
	local plain = if slot == "Paint" then "red" else "white"
	if not s or s.slot ~= slot then return plain end
	if s.pass then return if Shop.has(p, s.pass) then s.id else plain end
	if s.cost > 0 then return if table.find(string.split(p:GetAttribute("Owned") or "", ","), s.id) then s.id else plain end
	return s.id
end
local function wear(p: Player, id: string)
	local s = Config.StyleById[id]
	if not s or Shop.run or p:GetAttribute(s.slot) == id then return end
	if s.pass and not Shop.has(p, s.pass) then return end
	if s.cost > 0 and not table.find(string.split(p:GetAttribute("Owned") or "", ","), id) then return end
	local ok, why = Save.apply(p, { id = Save.id(), wear = { [s.slot] = id } })
	if ok then Net.Fx:FireClient(p, "wear", id) else tell(p, why or "That did not work") end
end

local asks: { [string]: (Player, string) -> () } = {
	robux = prompt, buy = buy, wear = wear,
	seen = function(p) if not table.find(string.split(p:GetAttribute("Owned") or "", ","), "tutorial") then Save.apply(p, { id = Save.id(), own = "tutorial" }) end end, -- the lobby guide opens by itself only once
	revive = function(p) if not use(p, "Revives") and Shop.run and Shop.run.member(p) and Shop.run.down(p) and not using[p] then prompt(p, "revive") end end,
	rescue = function(p) if not use(p, "Rescues") and Shop.run and Shop.run.member(p) and Shop.run.anyDown() and not using[p] then prompt(p, "rescue") end end,
}

function Shop.start()
	Save.start()
	MarketplaceService.ProcessReceipt = receipt
	local last: { [Player]: number } = {}
	local working: { [Player]: boolean } = {}
	Net.Shop.OnServerEvent:Connect(function(p, what, id)
		if type(what) ~= "string" or (id ~= nil and type(id) ~= "string") then return end
		local f = asks[what]
		if not f or working[p] or os.clock() - (last[p] or -1) < 0.3 then return end
		last[p], working[p] = os.clock(), true
		local ok, err = pcall(f, p, id or "")
		working[p] = nil
		if not ok then warn("shop", err) end
	end)
	MarketplaceService.PromptGamePassPurchaseFinished:Connect(function(who, id, bought)
		local p, it = who :: Player, passId[id]
		if not bought or not it or not p.Parent or Shop.has(p, it.key) then return end
		p:SetAttribute("Pass_" .. it.key, true) -- a trial counts too, for as long as this session: nothing here is saved
		Net.Fx:FireClient(p, "bought", it.key)
		applied(p)
	end)
	MarketplaceService.PromptProductPurchaseFinished:Connect(function(userId, _, bought)
		local p = Players:GetPlayerByUserId(userId)
		if p and open[p] then open[p] = if bought then os.clock() + 12 else nil end -- paid: the receipt is on its way
	end)
	Players.PlayerAdded:Connect(readPasses)
	for _, p in Players:GetPlayers() do task.spawn(readPasses, p) end
	Players.PlayerRemoving:Connect(function(p) last[p], working[p], open[p], using[p] = nil, nil, nil, nil end)
	if RunService:IsStudio() then
		local n = 0
		for _, l in { List.products :: any, List.passes :: any } do for _, it in l do if it.id == 0 then n += 1 end end end
		if n > 0 then print(n .. " shop items have no id yet, so their buttons say 'Soon'. See tools/make_shop.py") end
	end
end
return Shop
