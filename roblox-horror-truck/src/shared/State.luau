--!strict
-- Shared run state: attributes on one Configuration object, so every client always has the latest value.
local RS, RunService = game:GetService("ReplicatedStorage"), game:GetService("RunService")
local inst: Instance
if RunService:IsServer() then
	inst = RS:FindFirstChild("State") or Instance.new("Configuration")
	inst.Name = "State"
	inst.Parent = RS
else
	inst = RS:WaitForChild("State")
end
local State = { inst = inst }
function State.get(k: string): any return inst:GetAttribute(k) end
function State.num(k: string): number return (inst:GetAttribute(k) :: number?) or 0 end
function State.has(k: string): boolean return inst:GetAttribute("Up_" .. k) == true end
function State.set(k: string, v: any) inst:SetAttribute(k, v) end
function State.changed(k: string, f: (any) -> ()): RBXScriptConnection
	return inst:GetAttributeChangedSignal(k):Connect(function() f(inst:GetAttribute(k)) end)
end
return State
