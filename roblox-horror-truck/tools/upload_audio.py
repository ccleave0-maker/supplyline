"""Uploads audio/*.ogg to Roblox and writes the new ids into src/shared/Sounds.luau.
usage: upload_audio.py <creator user id>   (the key comes from the environment's network secret or ROBLOX_API_KEY; needs asset:read + asset:write)
Uploading is permanent, so already-numbered sounds are skipped."""
import json, os, re, sys, time, urllib.request, uuid, pathlib
ROOT = pathlib.Path(__file__).resolve().parent.parent; TABLE = ROOT / "src/shared/Sounds.luau"; API = "https://apis.roblox.com/assets/v1"
KEY = os.environ.get("ROBLOX_API_KEY", "set-by-proxy"); user = sys.argv[1]
def call(url, data=None, kind=None):
    r = urllib.request.Request(url, data=data, headers={"x-api-key": KEY, **({"Content-Type": kind} if kind else {})})
    return json.load(urllib.request.urlopen(r, timeout=90))
def upload(path):
    b = uuid.uuid4().hex
    req = {"assetType": "Audio", "displayName": "Last Haul " + path.stem.replace("_", " "), "description": "Sound effect", "creationContext": {"creator": {"userId": user}}}
    body = (f'--{b}\r\nContent-Disposition: form-data; name="request"\r\n\r\n{json.dumps(req)}\r\n--{b}\r\nContent-Disposition: form-data; name="fileContent"; filename="{path.name}"\r\nContent-Type: audio/ogg\r\n\r\n').encode() + path.read_bytes() + f"\r\n--{b}--\r\n".encode()
    op = call(API + "/assets", body, f"multipart/form-data; boundary={b}")
    for _ in range(40):
        if op.get("done"): return int(op["response"]["assetId"])
        time.sleep(3); op = call(API + "/" + op["path"])
    raise SystemExit("timed out waiting for " + path.stem)
for p in sorted((ROOT / "audio").glob("*.ogg")):
    t = TABLE.read_text(); m = re.search(rf"\b{p.stem} = \{{ id = (\d+)", t)
    if not m or m.group(1) != "0": continue
    i = upload(p); TABLE.write_text(t[:m.start(1)] + str(i) + t[m.end(1):]); print(p.stem, i)
