"""Small photo codec (8x8 DCT, colour at half size) that the game can decode in Luau. Mirrors src/shared/Codec.luau.

Every coefficient of every block is stored as one signed byte, all blocks of one frequency together, then zstd.
"""
import numpy as np, zstandard
QY = np.array([16,11,10,16,24,40,51,61,12,12,14,19,26,58,60,55,14,13,16,24,40,57,69,56,14,17,22,29,51,87,80,62,18,22,37,56,68,109,103,77,24,35,55,64,81,104,113,92,49,64,78,87,103,121,120,101,72,92,95,98,112,100,103,99], float)
QC = np.array([17,18,24,47,99,99,99,99,18,21,26,66,99,99,99,99,24,26,56,99,99,99,99,99,47,66,99,99,99,99,99,99] + [99] * 32, float)
C = np.array([[np.cos((2 * x + 1) * u * np.pi / 16) * (np.sqrt(1 / 8) if u == 0 else .5) for x in range(8)] for u in range(8)])
ZZ = sorted(range(64), key=lambda i: (i // 8 + i % 8, i // 8 if (i // 8 + i % 8) % 2 else i % 8))
Z = zstandard.ZstdCompressor(level=22)

def table(q, k): return np.clip(np.floor(q * k + .5), 4 if k < 1 else 5, 255)
def plane(a, q):
    h, w = a.shape; b = (a.astype(float) - 128).reshape(h // 8, 8, w // 8, 8).transpose(0, 2, 1, 3).reshape(-1, 8, 8)
    f = np.clip(np.round((C @ b @ C.T).reshape(-1, 64) / q), -32767, 32767).astype(np.int32)
    dc = f[:, 0]; d = np.diff(np.r_[0, dc]); out = [(d & 255).astype(np.uint8).tobytes(), ((d >> 8) & 255).astype(np.uint8).tobytes()]
    ac = np.clip(f[:, ZZ[1:]], -127, 127).astype(np.int8); used = 63
    while used and not ac[:, used - 1].any(): used -= 1
    out.append(ac[:, :used].T.tobytes()); return bytes([used]) + b''.join(out)
def unplane(buf, o, h, w, q):
    n = h * w // 64; used = buf[o]; o += 1; d = np.frombuffer(buf, np.uint8, n, o).astype(np.int32) | np.frombuffer(buf, np.uint8, n, o + n).astype(np.int32) << 8
    dc = np.cumsum(np.where(d > 32767, d - 65536, d)); o += 2 * n; f = np.zeros((n, 64)); f[:, 0] = dc
    f[:, ZZ[1:used + 1]] = np.frombuffer(buf, np.int8, n * used, o).reshape(used, n).T; o += used * n
    b = C.T @ (f * q).reshape(-1, 8, 8) @ C; return np.clip(b.reshape(h // 8, w // 8, 8, 8).transpose(0, 2, 1, 3).reshape(h, w) + 128, 0, 255), o

def encode(rgb, quality=1.0, alpha=None):
    """rgb: H x W x 3 uint8, sides divisible by 16. quality: quantiser scale, larger = smaller file."""
    r, g, b = np.moveaxis(rgb.astype(float), -1, 0); h, w = r.shape
    y = .299 * r + .587 * g + .114 * b; cb = 128 - .168736 * r - .331264 * g + .5 * b; cr = 128 + .5 * r - .418688 * g - .081312 * b
    half = lambda a: a.reshape(h // 2, 2, w // 2, 2).mean((1, 3)); q8 = int(round(quality * 32))
    body = plane(y, table(QY, q8 / 32)) + plane(half(cb), table(QC, q8 / 32)) + plane(half(cr), table(QC, q8 / 32))
    if alpha is not None: body += alpha.astype(np.uint8).tobytes()
    return Z.compress(bytes([w // 16 - 1, h // 16 - 1, q8, int(alpha is not None)]) + body)
def decode(z):
    b = zstandard.ZstdDecompressor().decompress(z, max_output_size=1 << 26); w, h, q8, a = (b[0] + 1) * 16, (b[1] + 1) * 16, b[2], b[3]
    y, o = unplane(b, 4, h, w, table(QY, q8 / 32)); cb, o = unplane(b, o, h // 2, w // 2, table(QC, q8 / 32)); cr, o = unplane(b, o, h // 2, w // 2, table(QC, q8 / 32))
    up = lambda c: c.repeat(2, 0).repeat(2, 1) - 128; cb, cr = up(cb), up(cr)
    rgb = np.clip(np.stack([y + 1.402 * cr, y - .344136 * cb - .714136 * cr, y + 1.772 * cb], -1) + .5, 0, 255).astype(np.uint8)
    return rgb, (np.frombuffer(b, np.uint8, h * w, o).reshape(h, w) if a else None)
