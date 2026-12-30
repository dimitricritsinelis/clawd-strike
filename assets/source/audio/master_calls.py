"""Rebuild the three voice banks from the project's retained dry takes and cut lists.

Run from the repository root with numpy, scipy and soundfile. Inputs live in the
local studio archive. The game never loads this archive or runs the editor.
"""
import hashlib
import json
from pathlib import Path

import numpy as np
import soundfile as sf
from scipy import signal
from scipy.ndimage import uniform_filter1d

ROOT = Path(__file__).resolve().parents[3]
RATE = 24000
STUDIO = ROOT / "artifacts"


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def dry_cut(name, row, sources):
    take = row["take"]
    if name == "squad":
        folder = "callout-install" if take[0] in "tu" else "callout-lab"
        file = STUDIO / folder / "takes" / (take + ".wav")
        expected = row["sourceSha256"]
    else:
        file = STUDIO / "kit-audio" / "raw" / (take + ".wav")
        expected = sources[take]["sha256"]
    if sha(file) != expected:
        raise ValueError(f"Changed source {file}")
    data, sr = sf.read(file)
    # A few scout takes have narrow whistles in the quiet air before
    # the line. Remove those bands on the source clock before retiming.
    if take in ("RA10ra", "RA13ra", "RA15ra"):
        for hz in (5400, 7800):
            data = signal.filtfilt(*signal.iirnotch(hz, 23, sr), data)

    def cut(start, end):
        return data[round(start * sr):round(end * sr)].copy()

    a, b = row["window"]
    if row.get("id") == "b3" or (take == "RG18ra" and row["cue"] == "dry"):
        start, end = (3.26, 3.41) if row.get("id") == "b3" else (2.75, 2.93)
        voice = np.concatenate([taper(cut(a, start), sr), taper(cut(end, b), sr)])
    elif row.get("repair") == "arch":
        # Bring forward the faint final consonant, taming the very high sibilance.
        end = signal.resample_poly(cut(2.655, b), 3, 2)
        voice = np.concatenate([taper(cut(a, 2.65), sr), 4 * taper(end, sr)])
    elif take == "BG17ra" and row["cue"] in ("whichSide", "leftArch"):
        voice = cut(a, b)
        # The final ch and d are much quieter than the shouted vowels.
        # Ramp up the original releases so that neither is gated off.
        end, gain = (.703, 4) if row["cue"] == "leftArch" else (3.055, 10)
        voice *= np.interp(np.arange(len(voice)) / sr + a, [end, end + .033], [1, gain])
    else:
        voice = cut(a, b)
    if take == "BA15ra" and row["line"] == "I’m pinned!":
        # The d release is at the very end of this recording, separated
        # from the nasal closure by 140 ms. Keep and lift that same release.
        voice *= np.interp(np.arange(len(voice)) / sr + a, [3.71, 3.785], [1, 3.3])
    # Leave a short beat in the British warning and the Raider's
    # acknowledgement. Ease the last word of the private exchange.
    if (take == "BA15ra" and row["line"] == "I’m pinned!") or (take == "k3" and row["cue"] == "always"):
        split = .35 if take == "BA15ra" else .55
        before, after = np.split(voice, [round(sr * split)])
        if take == "k3":
            after *= .81
        voice = np.concatenate([taper(before, sr), np.zeros(round(sr * .046)), taper(after, sr)])
    if take == "RG18ra" and row["cue"] == "always":
        # End the short answer on the original sibilant before "my".
        voice *= np.interp(np.arange(len(voice)) / sr + a, [5.474, 5.497], [1, 3.4])
    speed = row.get("rate", 1)
    if take == "BA18ra" and row["cue"] == "takeLeft":
        # Keep the attack, then ease the emphasis as the partner takes over.
        voice *= np.interp(np.arange(len(voice)) / len(voice), [0, .31, .81, 1], [1, 1, .73, .68])
    return signal.resample_poly(voice, 1000, round(sr / RATE * 1000 * speed))


def taper(x, sr):
    x[:sr // 400] *= np.linspace(0, 1, sr // 400)
    x[-(sr // 100):] *= np.linspace(1, 0, sr // 100)
    return x


def master(voice, cue):
    intimate = cue in ("stillWithMe", "always", "whichSide", "rightMine")
    measured = cue in ("search", "reload", "stalls", "takeLeft", "sayWhen", "lost", "covering")
    # Keep the short inhalation before a call. Trim empty pre-roll and
    # quiet the whistling noise between words without gating consonants.
    band = signal.butter(2, (105, 8200), fs=RATE, btype="bandpass", output="sos")
    x = signal.sosfilt(band, voice)
    body = np.sqrt(np.maximum(0, uniform_filter1d(x*x, 288)))
    spoken = np.flatnonzero(body > .031 * body.max())
    # Keep the quiet air in the take. Reduce only the background bed.
    x *= .64 + .36 * np.minimum(1, body / (.033 * body.max()))
    x = taper(x[max(0, spoken[0]-2016):spoken[-1]+(5304 if cue == "stillWithMe" else 2112)], RATE)
    # A call to the man alongside should not project like a warning across
    # the square. Relax the upper midrange and let the last syllable drop.
    if intimate or measured:
        low = signal.sosfiltfilt(signal.butter(2, 1700, fs=RATE, output="sos"), x)
        x = low + (x - low) * (.43 if intimate else .79)
        x *= np.interp(np.arange(len(x)) / len(x), [0, .54, .92], [1, 1, .73 if intimate else .87])
    high = signal.sosfiltfilt(signal.butter(2, 4600, fs=RATE, btype="highpass", output="sos"), x)
    x -= .26 * high
    active = np.abs(x) > np.max(np.abs(x)) * .04
    x /= np.sqrt(np.mean(x[active]**2))
    y = np.tanh(x * (.15 if intimate else .21 if measured else .29))
    y *= (.108 if intimate else .158 if measured else .194) / np.sqrt(np.mean(y[active]**2))
    y *= min(1, .80 / np.max(np.abs(y)))
    # Return timing and tone now follow the speaker in the world. Keep
    # guards here so MP3 padding does not bleed into the following line.
    return np.pad(y, (40 * 24, 55 * 24 + (-len(y)) % 24))


def pack(name, manifest):
    table = {"A": {}, "G": {}}
    chunks = []
    offset = 0
    for row in manifest["clips"]:
        samples = master(dry_cut(name, row, manifest["takes"]), row["cue"])
        duration = len(samples) // 24
        if not 300 < duration < 2200:
            raise ValueError(row)
        row.update(offsetMs=offset, durationMs=duration)
        table[row["actor"]].setdefault(row["cue"], []).append(([offset, duration], row["line"]))
        chunks.append(samples)
        offset += duration
    out = ROOT / manifest["file"]
    sf.write(out, np.concatenate(chunks), RATE, format="MP3", compression_level=.34)
    if abs(sf.info(out).duration - offset/1000) > .02:
        raise ValueError("Check MP3 padding")
    source = ROOT / "assets/source/audio" / (name + "-calls.provenance.json")
    manifest["processing"] = (
        "Original dry takes checked against source hashes. Timing in source seconds, speed ratios in rate "
        "where adjusted. See master_calls.py for pauses, endings, consonant edits, breath retention, "
        "cue-specific tone and dynamics, and mono MP3 guard padding at 24 kHz. Live room returns, "
        "positioning and occlusion in WeaponAudio."
    )
    manifest.update(sha256=sha(out), bytes=out.stat().st_size)
    source.write_text(json.dumps(manifest, ensure_ascii=False, indent=2)+"\n", encoding="utf8")
    ts = ["// Millisecond cuts from master_calls.py. Rebuild with the matching MP3 and provenance.",
          f"export const {name}Clips = {{"]
    for actor, cues in table.items():
        ts.append(f"  {actor}: {{")
        for cue, entries in cues.items():
            windows = json.dumps([p for p, _ in entries])
            lines = " / ".join(text for _, text in entries)
            ts.append(f"    {cue}: {windows}, // {lines}")
        ts.append("  },")
    ts.append("} as const;")
    (ROOT / "apps/client/src/runtime/audio" / (name + "Clips.ts")).write_text("\n".join(ts)+"\n", encoding="utf8")
    print(name, offset, "ms", len(chunks), "lines", manifest["bytes"], "bytes")


if __name__ == "__main__":
    for name in ("squad", "british", "brazilian"):
        pack(name, json.loads(Path(__file__).with_name(name+"-calls.provenance.json").read_text()))
