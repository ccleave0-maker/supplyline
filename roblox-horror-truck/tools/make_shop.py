"""Creates the game passes and Robux products from src/shared/ShopList.luau on Roblox and writes their ids back in.
usage: make_shop.py <universe id> [--dry]
The key comes from the environment's network secret or ROBLOX_API_KEY. Scopes for this experience:
game-pass read + write, developer-product read + write.
Products can never be deleted, so entries that already have an id are skipped, and anything on Roblox with the same name is
reused instead of made twice. If the answer to a create call gets lost, just run it again."""
import json, os, pathlib, re, subprocess, sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
TABLE = ROOT / "src/shared/ShopList.luau"
KEY = "x-api-key: " + os.environ.get("ROBLOX_API_KEY", "set-by-proxy")
ids = [a for a in sys.argv[1:] if a.isdigit()]
if len(ids) != 1:
    sys.exit(__doc__)
dry = "--dry" in sys.argv
KINDS = {
    "products": (f"https://apis.roblox.com/developer-products/v2/universes/{ids[0]}/developer-products", "developerProducts", "productId"),
    "passes": (f"https://apis.roblox.com/game-passes/v1/universes/{ids[0]}/game-passes", "gamePasses", "gamePassId"),
}
LINE = re.compile(r'^\s*\{ key = "(\w+)", id = (\d+), price = (\d+), name = "([^"]+)", desc = "([^"]+)"', re.M)


def call(*args):
    r = subprocess.run(["curl", "-sS", "-m", "60", "-w", "\n%{http_code}", "-H", KEY, *args], capture_output=True, text=True)
    body, _, code = r.stdout.rpartition("\n")
    if not code.startswith("2"):
        sys.exit(f"Roblox answered {code}: {(body or r.stderr)[:300]}")
    return json.loads(body)


def existing(base, field, ident):
    out, token = {}, ""
    while True:
        page = call("-G", base + "/creator", "-d", "pageSize=50", *(["--data-urlencode", "pageToken=" + token] if token else []))
        for it in page.get(field) or []:
            if it["name"] in out:
                sys.exit(f"Two items on Roblox are called {it['name']!r}. Rename one there first.")
            out[it["name"]] = it[ident]
        token = page.get("nextPageToken") or ""
        if not token:
            return out


def section(kind):
    text = TABLE.read_text()
    a = text.index(f"\t{kind} = {{\n")
    return text, a, text.index("\n\t},", a)


for kind, (base, field, ident) in KINDS.items():
    text, a, b = section(kind)
    todo = [m.groups() for m in LINE.finditer(text[a:b]) if m[2] == "0"]
    if not todo:
        print(kind, "all done")
        continue
    have = existing(base, field, ident)
    for key, _, price, name, desc in todo:
        got = have.get(name)
        if not got and dry:
            print("would create", kind, name, price, "Robux")
            continue
        if not got:
            form = {"name": name, "description": desc, "price": price, "isForSale": "true", "isManagedPricingEnabled": "false"}
            if kind == "passes":
                form["isTrialEnabled"] = "false"
            args = [x for k, v in form.items() for x in ("--form-string", f"{k}={v}")]
            got = call("-X", "POST", base, *args, "-F", f"imageFile=@{ROOT / 'art/shop' / (key + '.png')};type=image/png")[ident]
        if not dry:  # written at once, so stopping halfway loses nothing
            t, a2, b2 = section(kind)
            new, n = re.subn(rf'(\{{ key = "{key}", id = )0,', rf"\g<1>{got},", t[a2:b2])
            assert n == 1, key
            TABLE.write_text(t[:a2] + new + t[b2:])
        print(kind, name, got)
