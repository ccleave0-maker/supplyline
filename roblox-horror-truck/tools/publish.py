"""Send LastHaul.rbxlx to an experience that already exists.
usage: publish.py <place id> [--live]     without --live it only saves a new version, nobody sees it
The key goes in ROBLOX_API_KEY (scopes: universe-places write to save, universe publish to go live)."""
import json, os, subprocess, sys, time

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
API = "https://apis.roblox.com/assets/v1/"
KEY = ["-H", "x-api-key: " + os.environ.get("ROBLOX_API_KEY", "set-by-proxy")]


def call(*args):
    r = subprocess.run(["curl", "-sS", *KEY, *args], capture_output=True, text=True)
    try:
        return json.loads(r.stdout)
    except ValueError:
        sys.exit("Roblox answered: " + (r.stdout or r.stderr)[:400])


ids = [a for a in sys.argv[1:] if a.isdigit()]
if len(ids) != 1:
    sys.exit(__doc__)
live = "--live" in sys.argv
req = {"assetId": int(ids[0]), "assetType": "Place", "published": live}
op = call("-X", "PATCH", API + "assets/" + ids[0], "--form-string", "request=" + json.dumps(req),
          "-F", "fileContent=@" + os.path.join(ROOT, "LastHaul.rbxlx") + ";type=application/xml")
for _ in range(40):
    if op.get("done") or "operationId" not in op:
        break
    time.sleep(3)
    op = call(API + "operations/" + op["operationId"])
if not op.get("done") or op.get("error"):
    sys.exit("Not sent: " + json.dumps(op)[:400])
print("live" if live else "saved, not live", json.dumps(op.get("response", {}))[:400])
