return function(H)
	H.test("harness loads a module and Roblox types", function()
		assert(type(H.require("src/shared/Types")) == "table")
		assert(H.env.Vector3.new(1, 2, 3).Magnitude > 3.7)
		assert(H.b64("aGVsbG8=") == "hello")
	end)
end
