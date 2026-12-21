"""Clean raw takes: mono effects, trim leading silence, crossfade loops, level, encode ogg. usage: audio.py raw_dir out_dir"""
import subprocess, sys, numpy as np, os
raw, out = sys.argv[1:3]; SR = 44100
LOOP = {"engine_idle", "engine_drive", "road_rumble", "sw_steps", "sw_breath", "heartbeat", "night_amb", "house_amb", "radio", "music_chase", "music_boss", "music_lobby"}
for f in sorted(os.listdir(raw)):
    n = f[:-4]; mus = n.startswith("music"); ch = 2 if mus else 1
    p = subprocess.run(["ffmpeg", "-v", "error", "-i", f"{raw}/{f}", "-f", "f32le", "-ac", str(ch), "-ar", str(SR), "-"], capture_output=True).stdout
    x = np.frombuffer(p, np.float32).reshape(-1, ch).copy(); d0 = len(x) / SR; m = np.abs(x).max(axis=1); pk = m.max()
    if n in LOOP:
        k = int(SR * (1.5 if mus else .8)); a = np.linspace(0, 1, k)[:, None] ** .5; body = x[:-k].copy(); body[:k] = x[:k] * a + x[-k:] * a[::-1]; x = body
        rms = np.sqrt((x ** 2).mean()); x = x * min(10 ** (-20 / 20) / rms, .8 / np.abs(x).max())
    else:
        on = np.argmax(m > pk * .06); end = len(m) - np.argmax(m[::-1] > pk * .01); x = x[max(0, on - int(.012 * SR)):end]
        fo = min(int(.06 * SR), len(x)); x[-fo:] *= np.linspace(1, 0, fo)[:, None]; x = x * (.75 / np.abs(x).max())
    rms = 20 * np.log10(np.sqrt((x ** 2).mean()) + 1e-9)
    subprocess.run(["ffmpeg", "-y", "-v", "error", "-f", "f32le", "-ac", str(ch), "-ar", str(SR), "-i", "-", "-c:a", "libvorbis", "-q:a", "5", f"{out}/{n}.ogg"], input=x.astype(np.float32).tobytes(), check=True)
    print(f"{n:16s} raw {d0:5.2f}s peak {pk:.2f} -> {len(x)/SR:5.2f}s rms {rms:6.1f}dB")
