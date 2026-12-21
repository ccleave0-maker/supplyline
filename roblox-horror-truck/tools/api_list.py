"""Shrinks Roblox's API-Dump.json to what tests/engine.luau needs. usage: api_list.py API-Dump.json out.json"""
import json, sys
d = json.load(open(sys.argv[1])); out = {"classes": {}, "enums": {e["Name"]: {i["Name"]: i["Value"] for i in e["Items"]} for e in d["Enums"]}}
for c in d["Classes"]:
    m = {}
    for x in c["Members"]:
        t, tags = x["MemberType"], x.get("Tags") or []; e = {"k": t[0]}
        if t == "Property":
            s = x["Security"]; e.update(t=x["ValueType"]["Name"], c=x["ValueType"]["Category"], ro="ReadOnly" in tags, ws=s["Write"] if isinstance(s, dict) else s, ns="NotScriptable" in tags)
        m[x["Name"]] = e
    out["classes"][c["Name"]] = {"s": c["Superclass"], "m": m, "tags": c.get("Tags") or []}
json.dump(out, open(sys.argv[2], "w"))
