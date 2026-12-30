"""Run from the project root with Python 3.11, numpy 2.4.6, scipy 1.17.1
and soundfile 0.14.0. Arguments are the extracted Prepared SFX Library
directory and fs725403.mp3 from reload-foley.provenance.json.
"""
from functools import cache
import hashlib
import json
from pathlib import Path
import sys

import numpy as np
from scipy.signal import butter, resample_poly, sosfilt
import soundfile as sf

LIBRARY, HANDLING = map(Path, sys.argv[1:])
SOURCE = Path(__file__).parent
DEST = Path("apps/client/public/assets/audio/weapons/kits.wav")
RATE = 32000
MS = RATE // 1000
SLOT = 120 * MS
def sha(file):
    return hashlib.sha256(file.read_bytes()).hexdigest()

sources = {}
handling = json.loads((SOURCE / "reload-foley.provenance.json").read_text())
magazine = next(s for s in handling["sources"] if s["id"] == "fs725403")
assert sha(HANDLING) == magazine["downloadSha256"]


@cache
def load(name):
    path = HANDLING if name == "mag" else next(LIBRARY.glob(f"*/{name}P.wav"))
    file = magazine["downloadUrl"] if name == "mag" else str(path.relative_to(LIBRARY))
    sources[name] = {"file": file, "sha256": sha(path)}
    x, hz = sf.read(path, always_2d=True)
    return resample_poly(x.mean(axis=1), RATE, hz)


def band(x, low, high):
    return sosfilt(butter(2, (low, high), btype="bandpass", fs=RATE, output="sos"), x)


def norm(x):
    return x / np.max(np.abs(x))


def fade(x, attack, release):
    x[:attack] *= np.linspace(0, 1, attack)**2
    x[-release:] *= np.linspace(1, 0, release)**2
    return x


def layer(x, y, ms, level):
    start = round(ms * MS)
    n = min(len(x) - start, len(y))
    x[start:start+n] += level * y[:n]


# Each window starts just before a recorded contact. Align its first edge
# two milliseconds into the slot so the Web Audio scheduler can use pre-roll.
def contact(name, ms, length, speed=1):
    start = round(ms * MS)
    raw = load(name)[start:start+length * MS]
    raw = resample_poly(raw, 100, round(100 * speed))
    hit = np.argmax(abs(raw) > .20 * max(abs(raw)))
    out = np.zeros(SLOT)
    layer(out, fade(raw.copy(), 10, len(raw) // 4)[max(0, hit-2*MS):], max(0, 2-hit/MS), 1)
    return norm(band(out, 110, 13000))


def foley(main, body, delay, weight, ring):
    x = main.copy()
    layer(x, norm(band(body, 125, 530)), 1, weight)
    layer(x, norm(band(body, 145, 300)), 2, weight*.55)
    layer(x, body, delay, .56)
    layer(x, norm(band(main, ring, ring*1.36)), 4, .18)
    # Short pressed-steel edge on the M4 hardware. Excite the modes with
    # the actual contact for a different response on the catch and bolt.
    if ring >= 1600:
        for hz, strength in [(3740, .043), (4870, .029), (2320, .034)]:
            layer(x, norm(band(main, hz-17, hz+17)), 0, strength)
        x += .55 * band(x, 2600, 12500)
    # Very short first returns are part of the clip. Cancellation silences them.
    wet = band(x, 300, 4000)
    layer(x, wet, 10, .22)
    layer(x, wet, 24, -.14)
    x *= np.exp(-np.maximum(np.arange(SLOT)/MS-10, 0)/54)
    return norm(fade(np.tanh(.85*x), 12, 22*MS)) * .89


def mechanisms():
    def mag(ms, length, speed=1):
        return contact("mag", ms, length, speed)

    # M4: recessed button, free sliding box, guided lip, positive catch,
    # two alternate seats, hand return and a separate empty bolt release.
    button = contact("K_17", 3995, 84)
    catch = contact("K_22", 4270, 88)
    drive = contact("K_22", 4815, 102)
    latch = mag(10090, 110)
    stop = mag(23074, 118, .95)
    m4 = [
        foley(button, mag(6430, 82), 12, .42, 2600),
        foley(mag(9620, 149, 1.21), mag(11764, 96), 41, .25, 1840),
        foley(mag(22299, 129), catch, 32, .35, 2100),
        foley(latch, catch, 17, .9, 1680),
        foley(stop, button, 14, .81, 1680),
        foley(mag(10198, 96), catch, 8, .3, 2400),
        foley(mag(4780, 104, .84), mag(3410, 104), 11, .7, 850),
    ]
    bolt = foley(drive, catch, 24, .95, 3100)
    layer(bolt, mag(13740, 112), 31, .86)
    layer(bolt, norm(band(catch, 290, 950)), 35, .46)
    m4.append(.89 * norm(fade(bolt, 8, 18*MS)))
    # SMG: short travel, dragging sleeve and padded heel under the grip.
    paddle = contact("P_18", 27758, 96, 1.22)
    heel = contact("P_18", 29723, 105, .83)
    tap = mag(18829, 112, 1.09)
    smg = [
        foley(paddle, mag(22775, 84), 6, .56, 1550),
        foley(mag(6550, 117), mag(6650, 105), 32, .67, 940),
        foley(mag(12098, 130, 1.25), tap, 44, .35, 1090),
        foley(tap, heel, 8, 1.23, 840),
        foley(mag(20704, 132, 1.05), heel, 9, 1.25, 840),
        foley(mag(19800, 79), paddle, 7, .38, 1520),
        foley(mag(25420, 110), heel, 10, .77, 510),
    ]
    return m4, smg


# Search windows in milliseconds. No AK attack sprite or player take is
# reused in another bank. Keep only the direct report before the quarry echo.
TAKES = {
    "m4": [("D_24", 530), ("D_32", 5600), ("D_24", 3880), ("T_17", 820), ("T_17", 4200)],
    "smg": [("G_31", 260), ("G_31", 3460), ("G_31", 6680), ("G_33", 250), ("G_33", 4210)],
    "carbine": [("P_30", 910), ("P_30", 4340), ("P_30", 8200), ("P_30", 11370), ("P_30", 15040)],
    "scout": [("C_28", 3220), ("C_28", 5980), ("C_28", 9120), ("C_31", 4360), ("C_29", 1010)],
}

# Relative octave weights. Separate band envelopes keep the mechanical
# contacts legible as the first pressure impulse rolls off.
VOICES = {
    # weights                         hold  decay  return  release  drive
    "m4":      ([1.12, 1, .53, .55, .76, .75, .39], 23, 36, 26, 49, .535),
    "smg":     ([.62, .72, .83, .64, .50, .31, .16], 10, 16, 15, 31, .48),
    "carbine": ([.17, .55, .73, 1, .8, .72, .43], 16, 31, 21, 36, .92),
    "scout":   ([.42, .67, 1, .82, .59, .47, .23], 21, 38, 32, 51, .87),
}


# Separate pressure recordings. A diffuse early return fills the short
# gap between the direct edge and the stereo arcade or street response.
PRESSURE = {
    "m4": [("M_26", 6070), ("U_19", 2570), ("U_19", 7990), ("M_26", 10710), ("U_19", 12760)],
    "smg": [("N_26", 750), ("O_17", 650), ("N_26", 4520), ("O_17", 3660), ("N_26", 7910)],
    "carbine": [("U_14", ms) for ms in (3530, 6710, 10170, 13240, 16710)],
    "scout": [("I_22", 700), ("M_21", 990), ("I_22", 6970), ("M_21", 4990), ("M_21", 9120)],
}


def pressure(name, take):
    file, ms = PRESSURE[name][take]
    src = load(file)[ms*MS:(ms+220)*MS]
    onset = np.argmax(abs(src) > .2 * max(abs(src)))
    assert 16 < onset < 90*MS
    dry = src[onset-16:onset-16+SLOT]
    # Decorrelate the return for each shot. Convolution happens only here,
    # never during gameplay. Darker walls lose their bright edge sooner.
    rng = np.random.default_rng(153 + take + 12*list(PRESSURE).index(name))
    t = np.arange(SLOT) / MS
    depth = {"m4": 36, "smg": 23, "carbine": 29, "scout": 41}[name]
    taps = rng.standard_normal(SLOT) * np.minimum(t / 6, 1) * np.exp(-t / depth)
    wall = np.convolve(dry, taps)[:SLOT]
    low = band(wall, 77, 280)
    edge = band(wall, 320, 5200)
    out = .73*low / np.std(low[:60*MS]) + .82*edge / np.std(edge[:60*MS])
    body = band(dry, 72, 520)
    layer(out, body / np.std(body[:60*MS]), 3, .74)
    return out / np.std(out[:65*MS])


def report(name, take, action):
    file, start = TAKES[name][take]
    window = load(file)[start*MS:(start+220)*MS]
    onset = np.argmax(abs(window) > max(abs(window)) * .15)
    assert 16 < onset < MS*90
    raw = window[onset-16:onset-16+SLOT]
    weights, hold, decay, echo, release, drive = VOICES[name]
    t = np.arange(SLOT) / MS
    x = np.zeros(SLOT)
    edges = [60, 155, 320, 650, 1400, 3100, 6200, 13000]
    for i, weight in enumerate(weights):
        body = band(raw, edges[i], edges[i+1])
        envelope = np.exp(-np.maximum(t-hold, 0) / (decay*(1.25-.08*i)))
        x += body * envelope * weight / np.std(body[:45*MS])
    x += 1.35 * norm(raw) * np.exp(-t/decay)
    x = x / np.std(x[:65*MS])
    # Keep the SMG compact and chesty without a narrow pitched knock.
    layer(x, pressure(name, take), 2, 1.04 if name == "smg" else .91)
    x /= np.std(x[:65*MS])
    layer(x, band(x, 190, 2700), echo + take, -.16)
    if action:
        layer(x, action[0], release + take, .33)
        layer(x, action[5], release - 15 + take, .18)
    return fade(.89*np.tanh(x*drive), 8, 26*MS)


m4, smg = mechanisms()
slots = [report(name, index, {"m4": m4, "smg": smg}.get(name)) for name in TAKES for index in range(5)]
sf.write(DEST, np.concatenate(slots + m4 + smg), RATE, subtype="PCM_16")
record = {
    "file": str(DEST), "bytes": DEST.stat().st_size, "sha256": sha(DEST),
    "format": "Mono PCM16 WAV, 32000 Hz, 35 slots of 120 ms. Reports first in table order, then 8 M4 and 7 SMG contacts.",
    "purpose": "Original game sound designs from CC0 recordings. The donors are timbral layers, not claims of exact weapon models.",
    "source": json.loads((SOURCE / "attacks.provenance.json").read_text())["source"],
    "additionalSource": {key: magazine[key] for key in (
        "id", "title", "author", "page", "downloadUrl", "downloadSha256", "licence", "licenceUrl",
    )},
    "inputs": sources, "reportSearchWindowsMs": TAKES, "pressureSearchWindowsMs": PRESSURE,
    "processing": "Run assets/source/audio/build_kits.py with the two sources above. Downmix, polyphase resample, isolate recorded onsets, layer shaped octave bands, add early returns and action contacts. Reload cuts, speeds, blends and transient alignment are in mechanisms().",
}
(SOURCE / "kits.provenance.json").write_text(json.dumps(record, indent=2, ensure_ascii=False) + "\n")
