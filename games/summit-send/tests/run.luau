-- lune run tests/run.luau [area ...]   Runs from games/summit-send.
local fs = require("@lune/fs")
local process = require("@lune/process")
local H = require("./harness")
local want = process.args
for _, f in fs.readDir("tests") do
	local area = string.match(f, "^(.*)%.luau$")
	if area and area ~= "run" and area ~= "harness" and (#want == 0 or table.find(want, area)) then
		print(area);
		(require("./" .. area) :: any)(H)
	end
end
process.exit(if H.done() > 0 then 1 else 0)
