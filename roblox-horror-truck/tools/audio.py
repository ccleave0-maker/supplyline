"""Clean raw takes: mono effects, trim leading silence, crossfade loops, level, encode ogg. usage: audio.py raw_dir out_dir"""
import subprocess, sys, numpy as np, os
raw, out = sys.argv[1:3]; SR = 44100
LOOP = {"minigun", "engine_idle", "engine_drive", "road_rumble", "sw_steps", "sw_breath", "heartbeat", "night_amb", "wind", "snow_steps", "flare", "house_amb", "radio", "music_chase", "music_boss", "music_lobby", "music_panic", "music_pack", "claw"}
KEEP = {"minigun": (.05, 3.1), "engine_idle": (2.0, 5.2), "road_rumble": (1.7, 8), "engine_drive": (.6, 7.8), "flare": (.3, 5.9), "snow_steps": (0, 5), "claw": (.2, 3.7), "music_pack": (0, 36.8)}  # steady part of the raw take, seconds
CUT = {"shotgun": (1.12, .45), "rifle": (1.6, .3), "heavy_gun": (.45, .25), "refuel": (3.6, .5), "jump_on": (2.7, 1.2), "jumpscare": (2.6, .9), "leap": (1.9, .4)}  # length, fade: one shot per clip
FROM = {"jump_on": .27, "jumpscare": .3, "grab": 1.33, "bite": .57}  # the quiet run-up before the hit, seconds: a scare has to land on the frame it belongs to
def even(x):  # ride the gain so a loop does not pulse
    w = int(.5 * SR); p = np.pad((x ** 2).mean(1), w, mode="reflect"); c = np.concatenate([[0], np.cumsum(p, dtype=np.float64)]); k = np.arange(len(x)) + w; e = np.sqrt((c[k + w // 2] - c[k - w // 2]) / (w // 2 * 2)) + 1e-4
    return x * (np.median(e) / e)[:, None]
for f in sorted(os.listdir(raw)):
    n = f[:-4]; mus = n.startswith("music"); ch = 2 if mus else 1
    p = subprocess.run(["ffmpeg", "-v", "error", "-i", f"{raw}/{f}", "-f", "f32le", "-ac", str(ch), "-ar", str(SR), "-"], capture_output=True).stdout
    x = np.frombuffer(p, np.float32).reshape(-1, ch).copy(); d0 = len(x) / SR; m = np.abs(x).max(axis=1); pk = m.max()
    if n in KEEP: a, b = KEEP[n]; x = x[int(a * SR):int(b * SR)]; x = x if mus else even(x)
    if n in FROM: x = x[int(FROM[n] * SR):]; m = m[int(FROM[n] * SR):]; pk = m.max()
    if n in LOOP:
        k = int(SR * (1.5 if mus else .8)); a = np.linspace(0, 1, k)[:, None] ** .5; body = x[:-k].copy(); body[:k] = x[:k] * a + x[-k:] * a[::-1]; x = body
        rms = np.sqrt((x ** 2).mean()); x = x * min(10 ** (-20 / 20) / rms, .8 / np.abs(x).max())
    else:
        on = np.argmax(m > pk * .06); end = len(m) - np.argmax(m[::-1] > pk * .01); x = x[max(0, on - int(.012 * SR)):end]
        d, fd = CUT.get(n, (99, .06)); x = x[:int(d * SR)].copy(); fo = min(int(fd * SR), len(x)); x[-fo:] *= np.linspace(1, 0, fo)[:, None]; x = x * (.75 / np.abs(x).max())
    rms = 20 * np.log10(np.sqrt((x ** 2).mean()) + 1e-9)
    subprocess.run(["ffmpeg", "-y", "-v", "error", "-f", "f32le", "-ac", str(ch), "-ar", str(SR), "-i", "-", "-c:a", "libvorbis", "-q:a", "5", f"{out}/{n}.ogg"], input=x.astype(np.float32).tobytes(), check=True)
    print(f"{n:16s} raw {d0:5.2f}s peak {pk:.2f} -> {len(x)/SR:5.2f}s rms {rms:6.1f}dB")
