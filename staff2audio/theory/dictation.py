"""AP Music Theory Melodic (FRQ 1-2) and Harmonic (FRQ 3-4) dictation catalog, generator, and grader."""

from __future__ import annotations

from collections.abc import Mapping
from copy import deepcopy
from math import floor
import random

from staff2audio.music import LETTERS, midi_pitch
from staff2audio.theory.chords import (
    RomanNumeralSpec,
    identify_chord,
    parse_roman_numeral,
    with_cadential_context,
)
from staff2audio.theory.four_part import (
    VOICES,
    _key_from_payload,
    _voice_options,
    find_clean_voicing,
    score_transition_voicing,
)
from staff2audio.theory.pitch import Key, SpelledPitch, parse_pitch, spell_midi_in_key

_EPSILON = 1e-4
_VALID_METERS = ("4/4", "3/4", "2/4", "6/8")
_VALID_CLEFS = ("treble", "bass")
_VALID_DIFFICULTIES = ("beginner", "intermediate", "ap")


def _bar_beats(time_signature: str) -> float:
    parts = str(time_signature or "4/4").strip().split("/")
    if len(parts) != 2:
        return 4.0
    try:
        num, den = int(parts[0]), int(parts[1])
    except ValueError:
        return 4.0
    if num <= 0 or den not in (2, 4, 8):
        return 4.0
    return round(num * (4.0 / den), 4)


def _degree_spelled_pitch(key: Key, degree: int, octave: int, *, accidental_delta: int = 0) -> SpelledPitch:
    """Build a SpelledPitch for 1-based scale degree in `key` around `octave` (C-based octave)."""
    idx = (degree - 1) % 7
    letter, alt = key.scale_pitches[idx]
    tonic_letter = key.scale_letters[0]
    tonic_idx = LETTERS.index(tonic_letter)
    letter_idx = LETTERS.index(letter)
    oct_shift = 1 if letter_idx < tonic_idx else 0
    return SpelledPitch(letter, alt + accidental_delta, octave + oct_shift)


def _realize_progression(key: Key, romans: list[str], *, preferred_soprano_midi: int = 72) -> list[dict]:
    """Voice-lead a Roman numeral progression into clean SATB chords using the four-part engine."""
    raw_specs = [parse_roman_numeral(symbol, key) for symbol in romans]
    specs = [
        with_cadential_context(spec, raw_specs[i + 1] if i + 1 < len(raw_specs) else None)
        for i, spec in enumerate(raw_specs)
    ]

    # Pick a clean starting voicing whose soprano sits near preferred_soprano_midi.
    first_spec = specs[0]
    best_first = None
    best_first_score = float("inf")
    for s_opt in _voice_options(0, first_spec.chord_members):
        if abs(s_opt.midi - preferred_soprano_midi) > 7:
            continue
        voicing = find_clean_voicing(first_spec, key, locked_voices={"S": s_opt})
        if voicing is None:
            continue
        s_dist = abs(voicing["S"].midi - preferred_soprano_midi)
        b_dist = abs(voicing["B"].midi - 48)
        score = s_dist * 2 + b_dist
        if score < best_first_score:
            best_first_score = score
            best_first = voicing

    if best_first is None:
        best_first = find_clean_voicing(first_spec, key)
    if best_first is None:
        raise ValueError(f"Could not realize opening chord {romans[0]!r} in {key.tonic} {key.mode}.")

    voicings = [best_first]
    for i in range(1, len(specs)):
        prev_v = voicings[-1]
        prev_spec = specs[i - 1]
        curr_spec = specs[i]
        next_spec = specs[i + 1] if i + 1 < len(specs) else None
        # Encourage smooth soprano step/common-tone motion and authentic final soprano on tonic.
        best_v = None
        best_cost = float("inf")
        s_candidates = list(_voice_options(0, curr_spec.chord_members))
        if i == len(specs) - 1 and curr_spec.degree == 1:
            tonic_pc = key.scale_pitches[0]
            tonic_s = [p for p in s_candidates if p.spelling == tonic_pc]
            if tonic_s:
                s_candidates = tonic_s + [p for p in s_candidates if p not in tonic_s]
        for s_opt in s_candidates:
            if abs(s_opt.midi - prev_v["S"].midi) > 7:
                continue
            cand = find_clean_voicing(
                curr_spec,
                key,
                previous=prev_v,
                previous_harmony=prev_spec,
                locked_voices={"S": s_opt},
            )
            if cand is None:
                continue
            cost = float(score_transition_voicing(
                prev_v, cand, key, previous_harmony=prev_spec, current_harmony=curr_spec,
            ))
            # Keep soprano comfortably above C4 so resolutions never hit the bottom range floor.
            if cand["S"].midi < 64:
                cost += (64 - cand["S"].midi) * 0.6
            # Small melodic bonus for stepwise soprano or tonic landing at final chord.
            step_delta = abs(cand["S"].midi - prev_v["S"].midi)
            if step_delta == 0:
                cost += 0.3
            elif step_delta <= 2:
                cost -= 0.7
            elif step_delta >= 5:
                cost += 2.2
            if i == len(specs) - 1 and curr_spec.degree == 1 and cand["S"].spelling == key.scale_pitches[0]:
                cost -= 3.5
            if next_spec is not None and curr_spec.is_cadential_64:
                deg, _ = key.degree_of(cand["S"])
                if deg in (3, 5):
                    cost -= 1.0
            if cost < best_cost:
                best_cost = cost
                best_v = cand
        if best_v is None:
            best_v = find_clean_voicing(curr_spec, key, previous=prev_v, previous_harmony=prev_spec)
        if best_v is None:
            best_v = find_clean_voicing(curr_spec, key)
        if best_v is None:
            raise ValueError(f"Could not realize chord {romans[i]!r} in {key.tonic} {key.mode}.")
        voicings.append(best_v)

    chords = []
    for index, (roman, voicing) in enumerate(zip(romans, voicings)):
        chords.append({
            "onset": index * 2,
            "duration": 2,
            "roman": roman,
            "voices": {voice: voicing[voice].spell for voice in VOICES},
        })
    return chords


def build_tonic_cadence(key: Key) -> list[dict]:
    """Build a short I-IV-V7-I (or i-iv-V7-i) tonic-establishing cadence in `key`."""
    progression = ["I", "IV", "V7", "I"] if key.mode == "major" else ["i", "iv", "V7", "i"]
    chords = _realize_progression(key, progression, preferred_soprano_midi=69)
    for idx, chord in enumerate(chords):
        chord["onset"] = idx
        chord["duration"] = 1.5 if idx == len(chords) - 1 else 1
    return chords


def _melodic_entry(
    identifier: str,
    key: Key,
    meter: str,
    clef: str,
    difficulty: str,
    title: str,
    instructions: str,
    notes: str,
    *,
    tempo: int = 78,
    allowed_playings: int = 3,
    given_count: int = 1,
) -> dict:
    melody = []
    onset = 0.0
    for token in notes.split():
        pitch_text, _, length = token.partition(":")
        duration = float(length) if length else 1.0
        parsed = parse_pitch(pitch_text)
        melody.append({
            "onset": round(onset, 4),
            "duration": round(duration, 4),
            "pitch": parsed.spell,
        })
        onset += duration
    total_beats = round(onset, 4)
    return {
        "id": identifier,
        "kind": "melodic",
        "title": title,
        "subtitle": "FRQ 1–2 · Melodic Dictation",
        "difficulty": difficulty,
        "instructions": instructions,
        "key_tonic": key.tonic,
        "mode": key.mode,
        "key_signature": key.signature,
        "time_signature": meter,
        "clef": clef,
        "tempo": tempo,
        "allowed_playings": allowed_playings,
        "given_count": given_count,
        "total_beats": total_beats,
        "tonic_cadence": build_tonic_cadence(key),
        "melody": melody,
    }


def _harmonic_entry(
    identifier: str,
    key: Key,
    meter: str,
    difficulty: str,
    title: str,
    instructions: str,
    solution: list[tuple[str, str]],
    *,
    tempo: int = 72,
    allowed_playings: int = 4,
    given_indices: tuple[int, ...] = (0,),
) -> dict:
    chords = []
    for index, (roman, voice_text) in enumerate(solution):
        pitches = dict(zip(VOICES, [parse_pitch(tok).spell for tok in voice_text.split()]))
        chords.append({
            "onset": index * 2,
            "duration": 2,
            "roman": roman,
            "voices": pitches,
        })
    return {
        "id": identifier,
        "kind": "harmonic",
        "title": title,
        "subtitle": "FRQ 3–4 · Harmonic Dictation",
        "difficulty": difficulty,
        "instructions": instructions,
        "key_tonic": key.tonic,
        "mode": key.mode,
        "key_signature": key.signature,
        "time_signature": meter,
        "tempo": tempo,
        "allowed_playings": allowed_playings,
        "given_indices": list(given_indices),
        "total_beats": len(chords) * 2,
        "tonic_cadence": build_tonic_cadence(key),
        "chords": chords,
    }


def _build_catalog() -> dict:
    melodic = [
        _melodic_entry(
            "dict-mel-c-major-stepwise",
            Key("C", "major"),
            "4/4",
            "treble",
            "beginner",
            "C Major · Conjunct Arch (4/4)",
            "Listen for the tonic cadence, then notate the 4-measure melody starting on C5. Focus on stepwise motion and tonic triad skips.",
            "C5:1 D5:1 E5:1 C5:1 F5:1 E5:1 D5:2 E5:1 F5:1 G5:1 E5:1 D5:1 B4:1 C5:2",
            tempo=78,
        ),
        _melodic_entry(
            "dict-mel-g-major-triple",
            Key("G", "major"),
            "3/4",
            "treble",
            "intermediate",
            "G Major · Triple Meter Dance (3/4)",
            "Notate this 4-measure melody in 3/4. Watch for the dotted quarter-eighth rhythm and the dominant leap in measure 2.",
            "G4:1 B4:1 D5:1 C5:1.5 B4:0.5 A4:1 B4:1 D5:1 C5:1 A4:1 F#4:1 G4:1",
            tempo=82,
        ),
        _melodic_entry(
            "dict-mel-f-major-compound",
            Key("F", "major"),
            "6/8",
            "treble",
            "intermediate",
            "F Major · Compound Duple (6/8)",
            "Each measure contains two dotted-quarter beats (6 eighth-note subdivisions). Listen for the lilting quarter-eighth figure.",
            "F4:1 A4:0.5 C5:1.5 Bb4:0.5 A4:0.5 G4:0.5 A4:1.5 G4:1 F4:0.5 E4:0.5 F4:0.5 G4:0.5 F4:1.5",
            tempo=72,
        ),
        _melodic_entry(
            "dict-mel-d-minor-bass",
            Key("D", "minor"),
            "4/4",
            "bass",
            "intermediate",
            "D Minor · Bass Clef Lament (4/4)",
            "Bass clef minor dictation. Listen carefully for the raised leading tone (C♯3) resolving into the final tonic.",
            "D3:1 F3:1 A3:1 G3:1 F3:0.5 E3:0.5 D3:1 E3:2 F3:1 G3:1 A3:1 F3:1 E3:1 C#3:1 D3:2",
            tempo=74,
        ),
        _melodic_entry(
            "dict-mel-bb-major-ap",
            Key("Bb", "major"),
            "4/4",
            "treble",
            "ap",
            "B♭ Major · AP Exam Melody (4/4)",
            "AP-level melodic dictation with eighth-note passing tones, dotted rhythms, and a high climax on scale degree 6.",
            "Bb4:1 D5:0.5 C5:0.5 Bb4:1 F4:1 G4:1.5 A4:0.5 Bb4:2 C5:0.5 D5:0.5 Eb5:1 D5:1 C5:1 Bb4:1 A4:1 Bb4:2",
            tempo=80,
            allowed_playings=4,
        ),
        _melodic_entry(
            "dict-mel-e-minor-ap",
            Key("E", "minor"),
            "3/4",
            "bass",
            "ap",
            "E Minor · AP Bass Clef (3/4)",
            "Minor triple-meter dictation with an opening tonic arpeggio, eighth-note passing motion, and a raised leading tone at the cadence.",
            "E3:1 G3:1 B3:1 C4:0.5 B3:0.5 A3:1 G3:1 F#3:1 G3:0.5 A3:0.5 B3:1 A3:0.5 G3:0.5 F#3:1 D#3:1 E3:1",
            tempo=76,
            allowed_playings=4,
        ),
    ]

    harmonic = [
        _harmonic_entry(
            "dict-harm-c-major-basic",
            Key("C", "major"),
            "4/4",
            "beginner",
            "C Major · Primary Triads (5 Chords)",
            "Notate the soprano and bass lines and write the Roman numeral below each chord. The opening tonic chord is given.",
            [
                ("I", "E5 G4 C4 C3"),
                ("vi", "E5 A4 C4 A2"),
                ("IV", "F5 A4 C4 F2"),
                ("V", "D5 G4 B3 G2"),
                ("I", "C5 E4 C4 C3"),
            ],
            tempo=70,
        ),
        _harmonic_entry(
            "dict-harm-g-major-inversions",
            Key("G", "major"),
            "4/4",
            "intermediate",
            "G Major · First-Inversion Bass Line (6 Chords)",
            "Listen for stepwise bass motion created by first-inversion chords (I6 and ii6) leading to V7–I.",
            [
                ("I", "B4 G4 D4 G2"),
                ("I6", "D5 G4 D4 B2"),
                ("IV", "E5 G4 C4 C3"),
                ("ii6", "E5 A4 C4 C3"),
                ("V7", "C5 F#4 A3 D3"),
                ("I", "B4 G4 G3 G2"),
            ],
            tempo=72,
        ),
        _harmonic_entry(
            "dict-harm-f-major-cad64",
            Key("F", "major"),
            "4/4",
            "intermediate",
            "F Major · Cadential Six-Four (8 Chords)",
            "Track the outer voices through the predominant into the Cad6/4 – V7 – I cadence.",
            [
                ("I", "F4 C4 A3 F2"),
                ("vi", "F4 D4 A3 D3"),
                ("ii6", "G4 D4 G3 Bb2"),
                ("V", "G4 E4 C4 C3"),
                ("I6", "F4 F4 C4 A2"),
                ("Cad6/4", "A4 F4 C4 C3"),
                ("V7", "G4 E4 Bb3 C3"),
                ("I", "F4 F4 A3 F2"),
            ],
            tempo=72,
        ),
        _harmonic_entry(
            "dict-harm-a-minor-harmonic",
            Key("A", "minor"),
            "4/4",
            "ap",
            "A Minor · Harmonic Minor & V6/5 (7 Chords)",
            "Minor-key AP harmonic dictation. Listen for the leading tone in the bass on V6/5 and the predominant ii°6 before the cadence.",
            [
                ("i", "A4 E4 C4 A2"),
                ("iv", "A4 F4 D4 D3"),
                ("V6/5", "B4 E4 D4 G#2"),
                ("i", "C5 E4 C4 A2"),
                ("ii°6", "B4 F4 D4 D3"),
                ("V7", "G#4 D4 B3 E3"),
                ("i", "A4 C4 C4 A2"),
            ],
            tempo=70,
            allowed_playings=4,
        ),
        _harmonic_entry(
            "dict-harm-d-major-applied",
            Key("D", "major"),
            "4/4",
            "ap",
            "D Major · Secondary Dominant & Deceptive Motion (8 Chords)",
            "AP FRQ 4 style progression featuring V6/5/V tonicizing the dominant, followed by a deceptive move to vi and a full authentic cadence.",
            [
                ("I", "D5 F#4 A3 D3"),
                ("IV6", "D5 G4 B3 B2"),
                ("V6/5/V", "D5 E4 B3 G#2"),
                ("V", "C#5 E4 A3 A2"),
                ("vi", "D5 D4 F#3 B2"),
                ("ii6", "B4 E4 G3 G2"),
                ("V7", "C#5 E4 G3 A2"),
                ("I", "D5 D4 F#3 D3"),
            ],
            tempo=70,
            allowed_playings=4,
        ),
    ]

    return {"melodic": melodic, "harmonic": harmonic}


_CATALOG_CACHE: dict | None = None


def get_dictation_catalog() -> dict:
    """Return fresh, JSON-ready melodic and harmonic dictation exercises."""
    global _CATALOG_CACHE
    if _CATALOG_CACHE is None:
        _CATALOG_CACHE = _build_catalog()
    return deepcopy(_CATALOG_CACHE)


def _find_exercise(kind: str, exercise_id: str) -> dict | None:
    catalog = get_dictation_catalog()
    for item in catalog.get(kind, ()):
        if item["id"] == exercise_id:
            return item
    return None


# ---------------------------------------------------------------------------
# Procedural Generators (Melodic & Harmonic)
# ---------------------------------------------------------------------------

_RHYTHM_PATTERNS = {
    ("4/4", "beginner"): [
        (1.0, 1.0, 1.0, 1.0),
        (1.0, 1.0, 2.0),
        (2.0, 1.0, 1.0),
        (2.0, 2.0),
    ],
    ("4/4", "intermediate"): [
        (1.0, 1.0, 1.0, 1.0),
        (1.0, 0.5, 0.5, 1.0, 1.0),
        (1.5, 0.5, 1.0, 1.0),
        (1.0, 1.0, 0.5, 0.5, 1.0),
        (1.0, 1.0, 2.0),
    ],
    ("4/4", "ap"): [
        (1.0, 0.5, 0.5, 1.0, 1.0),
        (1.5, 0.5, 0.5, 0.5, 1.0),
        (0.5, 0.5, 1.0, 1.5, 0.5),
        (1.0, 1.5, 0.5, 1.0),
        (0.5, 0.5, 0.5, 0.5, 1.0, 1.0),
    ],
    ("3/4", "beginner"): [
        (1.0, 1.0, 1.0),
        (2.0, 1.0),
        (1.0, 2.0),
    ],
    ("3/4", "intermediate"): [
        (1.0, 1.0, 1.0),
        (1.5, 0.5, 1.0),
        (1.0, 0.5, 0.5, 1.0),
        (2.0, 1.0),
    ],
    ("3/4", "ap"): [
        (1.5, 0.5, 1.0),
        (0.5, 0.5, 1.0, 1.0),
        (1.0, 0.5, 0.5, 0.5, 0.5),
        (1.0, 1.5, 0.5),
    ],
    ("2/4", "beginner"): [
        (1.0, 1.0),
        (2.0,),
    ],
    ("2/4", "intermediate"): [
        (1.0, 1.0),
        (1.0, 0.5, 0.5),
        (0.5, 0.5, 1.0),
        (1.5, 0.5),
    ],
    ("2/4", "ap"): [
        (1.5, 0.5),
        (0.5, 0.5, 0.5, 0.5),
        (1.0, 0.5, 0.5),
        (0.5, 0.5, 1.0),
    ],
    ("6/8", "beginner"): [
        (1.5, 1.5),
        (1.0, 0.5, 1.5),
        (1.5, 1.0, 0.5),
    ],
    ("6/8", "intermediate"): [
        (1.0, 0.5, 1.5),
        (0.5, 0.5, 0.5, 1.5),
        (1.5, 0.5, 0.5, 0.5),
        (1.0, 0.5, 1.0, 0.5),
    ],
    ("6/8", "ap"): [
        (0.5, 0.5, 0.5, 1.0, 0.5),
        (1.0, 0.5, 0.5, 0.5, 0.5),
        (0.5, 0.5, 0.5, 0.5, 0.5, 0.5),
        (1.5, 0.5, 0.5, 0.5),
    ],
}

_FINAL_RHYTHMS = {
    "4/4": [(1.0, 1.0, 2.0), (2.0, 2.0)],
    "3/4": [(1.0, 1.0, 1.0), (1.0, 2.0)],
    "2/4": [(1.0, 1.0)],
    "6/8": [(1.0, 0.5, 1.5), (0.5, 0.5, 0.5, 1.5)],
}


def generate_melodic_dictation(
    *,
    key: Key,
    time_signature: str = "4/4",
    clef: str = "treble",
    difficulty: str = "intermediate",
    bars: int = 4,
    seed: int | None = None,
) -> dict:
    """Procedurally generate an idiomatic tonal melodic dictation exercise."""
    meter = time_signature if time_signature in _VALID_METERS else "4/4"
    clef = clef if clef in _VALID_CLEFS else "treble"
    diff = difficulty if difficulty in _VALID_DIFFICULTIES else "intermediate"
    bars = max(2, min(8, int(bars)))
    rng = random.Random(seed)

    # Choose base octave so tonic sits comfortably inside the selected staff.
    tonic_idx = LETTERS.index(key.tonic[0])
    if clef == "treble":
        base_octave = 4 if tonic_idx <= 4 else 4  # C4..G4 -> C4..B4 range
        if tonic_idx <= 1:  # C or D -> C5/D5 or C4/D4; keep C4/D4 so 1..8 sits C4..C5 / D4..D5
            base_octave = 4
        low_step, high_step = -2, 8  # scale steps relative to tonic (e.g. sol below .. do/re above)
    else:
        base_octave = 2 if tonic_idx >= 4 else 3  # G2..B2 or C3..F3
        low_step, high_step = -2, 7

    def pitch_for_step(step: int, *, raise_lt: bool = False) -> SpelledPitch:
        oct_delta, deg_zero = divmod(step, 7)
        degree = deg_zero + 1
        acc_delta = 1 if (raise_lt and key.mode == "minor" and degree == 7) else 0
        return _degree_spelled_pitch(key, degree, base_octave + oct_delta, accidental_delta=acc_delta)

    # Build rhythmic durations bar by bar.
    patterns = _RHYTHM_PATTERNS[(meter, diff)]
    final_patterns = _FINAL_RHYTHMS[meter]
    durations: list[float] = []
    for bar_idx in range(bars):
        if bar_idx == bars - 1:
            bar_durs = rng.choice(final_patterns)
        else:
            bar_durs = rng.choice(patterns)
        durations.extend(bar_durs)

    # Generate singable scale-step contour.
    start_choices = [0] if diff == "beginner" else [0, 2, 4]
    steps: list[int] = [rng.choice(start_choices)]
    total_notes = len(durations)
    prev_leap = 0

    for i in range(1, total_notes):
        remaining = total_notes - 1 - i
        curr = steps[-1]
        if remaining == 0:
            # Land on tonic (0 or 7, whichever is closer to curr).
            target = 7 if abs(curr - 7) < abs(curr - 0) and 7 <= high_step else 0
            steps.append(target)
            continue
        if remaining == 1:
            # Penultimate cadential note: 2 (step 1) or leading tone 7 (step -1 or 6).
            target_tonic = 7 if abs(curr - 7) < abs(curr - 0) and 7 <= high_step else 0
            penult_choices = [target_tonic + 1, target_tonic - 1]
            penult_choices = [s for s in penult_choices if low_step <= s <= high_step]
            penult = min(penult_choices, key=lambda s: abs(s - curr) + rng.uniform(0, 1.2))
            steps.append(penult)
            continue

        # Recover after a leap of a 4th or larger by stepping in opposite direction.
        if abs(prev_leap) >= 3:
            recovery = curr - (1 if prev_leap > 0 else -1)
            if low_step <= recovery <= high_step:
                steps.append(recovery)
                prev_leap = recovery - curr
                continue

        # Candidate moves: favor stepwise motion, allow tonic/dominant triad skips.
        candidates = []
        for delta in (-1, 1):
            nxt = curr + delta
            if low_step <= nxt <= high_step:
                candidates.append((nxt, 4.0))
        max_leap = 2 if diff == "beginner" else 4 if diff == "intermediate" else 5
        for delta in (-2, 2, -3, 3, -4, 4, -5, 5):
            if abs(delta) > max_leap:
                continue
            nxt = curr + delta
            if not (low_step <= nxt <= high_step):
                continue
            deg = (nxt % 7) + 1
            weight = 1.6 if deg in (1, 3, 5) else 0.65
            if abs(delta) >= 4:
                weight *= 0.45
            candidates.append((nxt, weight))

        # Gently pull toward tonic in the final quarter of the phrase.
        if remaining <= 3:
            candidates = [(s, w * (1.8 if abs(s) <= 2 else 0.7)) for s, w in candidates]

        pool, weights = zip(*candidates)
        nxt = rng.choices(pool, weights=weights, k=1)[0]
        prev_leap = nxt - curr
        steps.append(nxt)

    # Convert scale steps to spelled pitches (raise minor leading tone when resolving up to tonic).
    melody = []
    onset = 0.0
    for i, (step, dur) in enumerate(zip(steps, durations)):
        deg = (step % 7) + 1
        next_step = steps[i + 1] if i + 1 < len(steps) else None
        raise_lt = key.mode == "minor" and deg == 7 and (
            (next_step is not None and (next_step % 7) == 0 and next_step > step)
            or i == len(steps) - 2
        )
        # Also raise 6 when moving 6 -> #7 -> 1 in minor (melodic minor ascent).
        acc_delta = 0
        if key.mode == "minor" and deg == 6 and next_step is not None and (next_step % 7) == 6 and next_step > step:
            acc_delta = 1
        pitch = pitch_for_step(step, raise_lt=raise_lt)
        if acc_delta:
            pitch = SpelledPitch(pitch.letter, pitch.alteration + acc_delta, pitch.octave)
        melody.append({
            "onset": round(onset, 4),
            "duration": round(dur, 4),
            "pitch": pitch.spell,
        })
        onset += dur

    seed_tag = seed if seed is not None else rng.randint(1000, 9999)
    tempo = 74 if diff == "beginner" else 80 if diff == "intermediate" else 84
    return {
        "id": f"gen-mel-{key.tonic.lower()}-{key.mode}-{seed_tag}",
        "kind": "melodic",
        "generated": True,
        "title": f"{key.tonic} {key.mode.title()} · Generated Melody ({meter})",
        "subtitle": f"Generated · {diff.title()} · {clef.title()} Clef",
        "difficulty": diff,
        "instructions": f"Listen to the tonic cadence and notate this {bars}-measure melody in {key.tonic} {key.mode} ({meter}). The first note is given.",
        "key_tonic": key.tonic,
        "mode": key.mode,
        "key_signature": key.signature,
        "time_signature": meter,
        "clef": clef,
        "tempo": tempo,
        "allowed_playings": 3 if diff != "ap" else 4,
        "given_count": 1,
        "total_beats": round(onset, 4),
        "tonic_cadence": build_tonic_cadence(key),
        "melody": melody,
    }


_HARMONIC_TEMPLATES = {
    ("major", "beginner"): [
        ["I", "IV", "V", "I"],
        ["I", "vi", "IV", "V", "I"],
        ["I", "ii", "V", "I"],
        ["I", "IV", "I", "V", "I"],
        ["I", "vi", "ii", "V", "I"],
    ],
    ("major", "intermediate"): [
        ["I", "I6", "IV", "V7", "I"],
        ["I", "vi", "ii6", "V7", "I"],
        ["I", "IV", "ii6", "Cad6/4", "V7", "I"],
        ["I", "V6", "I", "ii6", "V7", "I"],
        ["I", "vi", "IV", "ii6", "Cad6/4", "V7", "I"],
    ],
    ("major", "ap"): [
        ["I", "IV6", "V6/5/V", "V", "vi", "ii6", "V7", "I"],
        ["I", "V6/5", "I", "IV", "Cad6/4", "V7", "I"],
        ["I", "I6", "ii6", "V", "vi", "ii6", "V7", "I"],
        ["I", "vi", "V6/5/V", "V", "I6", "ii6", "V7", "I"],
    ],
    ("minor", "beginner"): [
        ["i", "iv", "V", "i"],
        ["i", "VI", "iv", "V", "i"],
        ["i", "iv", "i", "V", "i"],
    ],
    ("minor", "intermediate"): [
        ["i", "i6", "iv", "V7", "i"],
        ["i", "iv", "V6/5", "i", "ii°6", "V7", "i"],
        ["i", "VI", "ii°6", "Cad6/4", "V7", "i"],
        ["i", "iv", "ii°6", "V7", "i"],
    ],
    ("minor", "ap"): [
        ["i", "iv", "V6/5", "i", "ii°6", "Cad6/4", "V7", "i"],
        ["i", "VI", "iv6", "V", "VI", "ii°6", "V7", "i"],
        ["i", "i6", "ii°6", "V7", "VI", "iv", "V7", "i"],
    ],
}


def generate_harmonic_dictation(
    *,
    key: Key,
    length: int = 6,
    difficulty: str = "intermediate",
    seed: int | None = None,
) -> dict:
    """Procedurally generate a clean 4-part SATB harmonic dictation progression."""
    diff = difficulty if difficulty in _VALID_DIFFICULTIES else "intermediate"
    target_len = max(4, min(8, int(length)))
    rng = random.Random(seed)
    templates = list(_HARMONIC_TEMPLATES[(key.mode, diff)])
    rng.shuffle(templates)
    # Pick template closest to requested length.
    templates.sort(key=lambda seq: abs(len(seq) - target_len))
    romans = list(templates[0])
    # Adjust length subtly if user requested a specific shorter/longer count.
    if len(romans) < target_len:
        prolong = ("I6", "IV") if key.mode == "major" else ("i6", "iv")
        insert_pos = 1
        while len(romans) < target_len:
            romans.insert(insert_pos, prolong[(len(romans)) % 2])
            insert_pos = min(len(romans) - 2, insert_pos + 1)
    elif len(romans) > target_len and len(romans) > 4:
        # Trim interior chords while preserving opening tonic and closing cadence.
        keep_tail = 3 if "Cad6/4" in romans[-3:] else 2
        head = romans[: target_len - keep_tail]
        romans = head + romans[-keep_tail:]

    chords = _realize_progression(key, romans, preferred_soprano_midi=72)
    seed_tag = seed if seed is not None else rng.randint(1000, 9999)
    return {
        "id": f"gen-harm-{key.tonic.lower()}-{key.mode}-{seed_tag}",
        "kind": "harmonic",
        "generated": True,
        "title": f"{key.tonic} {key.mode.title()} · Generated Progression ({len(chords)} Chords)",
        "subtitle": f"Generated · {diff.title()} · SATB Harmonic Dictation",
        "difficulty": diff,
        "instructions": "Listen to the 4-part chorale and dictate the soprano line, bass line, and Roman numeral analysis. The first chord is given.",
        "key_tonic": key.tonic,
        "mode": key.mode,
        "key_signature": key.signature,
        "time_signature": "4/4",
        "tempo": 72,
        "allowed_playings": 4,
        "given_indices": [0],
        "total_beats": len(chords) * 2,
        "tonic_cadence": build_tonic_cadence(key),
        "chords": chords,
    }


def generate_dictation_exercise(payload: Mapping) -> dict:
    """API entry point to generate a melodic or harmonic dictation exercise."""
    if not isinstance(payload, Mapping):
        raise ValueError("Provide a JSON object.")
    kind = str(payload.get("kind", "melodic")).strip().lower()
    if kind not in ("melodic", "harmonic"):
        raise ValueError("Dictation kind must be 'melodic' or 'harmonic'.")
    key = _key_from_payload(payload)
    difficulty = str(payload.get("difficulty", "intermediate")).strip().lower()
    if difficulty not in _VALID_DIFFICULTIES:
        raise ValueError("Difficulty must be beginner, intermediate, or ap.")
    seed = payload.get("seed")
    if seed is not None:
        if isinstance(seed, bool) or not isinstance(seed, int):
            raise ValueError("Seed must be an integer.")
    if kind == "melodic":
        meter = str(payload.get("time_signature", "4/4")).strip()
        if meter not in _VALID_METERS:
            raise ValueError(f"Time signature must be one of {', '.join(_VALID_METERS)}.")
        clef = str(payload.get("clef", "treble")).strip().lower()
        if clef not in _VALID_CLEFS:
            raise ValueError("Clef must be treble or bass.")
        bars = payload.get("bars", 4)
        if isinstance(bars, bool) or not isinstance(bars, int) or not 2 <= bars <= 8:
            raise ValueError("Bars must be an integer between 2 and 8.")
        return generate_melodic_dictation(
            key=key, time_signature=meter, clef=clef, difficulty=difficulty, bars=bars, seed=seed,
        )
    length = payload.get("length", 6)
    if isinstance(length, bool) or not isinstance(length, int) or not 4 <= length <= 8:
        raise ValueError("Harmonic length must be an integer between 4 and 8.")
    return generate_harmonic_dictation(key=key, length=length, difficulty=difficulty, seed=seed)


# ---------------------------------------------------------------------------
# Melodic Dictation Grader
# ---------------------------------------------------------------------------

def _parse_melody_notes(raw_notes: object, field_name: str) -> list[dict]:
    if not isinstance(raw_notes, list):
        raise ValueError(f"{field_name} must be a list of note objects.")
    parsed = []
    cursor = 0.0
    for idx, item in enumerate(raw_notes):
        if not isinstance(item, Mapping):
            raise ValueError(f"Each note in {field_name} must be an object.")
        raw_dur = item.get("duration", 1)
        if isinstance(raw_dur, bool) or not isinstance(raw_dur, (int, float)) or raw_dur <= 0:
            raise ValueError(f"Note {idx + 1} in {field_name} must have a positive duration.")
        raw_onset = item.get("onset", cursor)
        if isinstance(raw_onset, bool) or not isinstance(raw_onset, (int, float)) or raw_onset < 0:
            raise ValueError(f"Note {idx + 1} in {field_name} must have a non-negative onset.")
        pitch = parse_pitch(item.get("pitch"))
        onset = round(float(raw_onset), 4)
        duration = round(float(raw_dur), 4)
        cursor = max(cursor, onset + duration)
        parsed.append({"index": idx, "onset": onset, "duration": duration, "pitch": pitch})
    parsed.sort(key=lambda n: (n["onset"], n["index"]))
    return parsed


def _pitch_match_credit(expected: SpelledPitch, actual: SpelledPitch) -> tuple[float, str]:
    if expected.spell == actual.spell:
        return 1.0, "exact"
    if expected.midi == actual.midi:
        return 0.85, "enharmonic"
    if expected.pitch_class == actual.pitch_class and abs(expected.midi - actual.midi) == 12:
        return 0.4, "octave"
    return 0.0, "wrong"


def grade_melodic_dictation(payload: Mapping) -> dict:
    """Grade a student's melodic dictation against a target melody (curated or generated)."""
    if not isinstance(payload, Mapping):
        raise ValueError("Provide a JSON object.")

    exercise = None
    exercise_id = payload.get("exercise_id")
    if isinstance(exercise_id, str) and exercise_id:
        exercise = _find_exercise("melodic", exercise_id)

    if payload.get("target_melody") is not None:
        raw_target = payload["target_melody"]
    elif exercise is not None:
        raw_target = exercise["melody"]
    else:
        raise ValueError("Provide target_melody or a valid melodic exercise_id.")

    key_source = dict(payload)
    if exercise and "key_tonic" not in key_source and "key" not in key_source:
        key_source["key_tonic"] = exercise["key_tonic"]
        key_source["mode"] = exercise["mode"]
    key = _key_from_payload(key_source)
    time_signature = str(payload.get("time_signature") or (exercise["time_signature"] if exercise else "4/4"))
    bar_beats = _bar_beats(time_signature)
    given_count = int(payload.get("given_count", exercise["given_count"] if exercise else 1))
    given_count = max(0, given_count)

    target = _parse_melody_notes(raw_target, "target_melody")
    if not target:
        raise ValueError("target_melody must contain at least one note.")
    student = _parse_melody_notes(payload.get("student_melody", []), "student_melody")

    # Match each target note to the closest student note by onset (preferring exact onset alignment).
    used_student: set[int] = set()
    comparisons: list[dict] = []
    issues: list[dict] = []

    graded_count = 0
    pitch_credit_sum = 0.0
    rhythm_credit_sum = 0.0
    exact_pitch_hits = 0
    exact_rhythm_hits = 0

    for t_idx, t_note in enumerate(target):
        is_given = t_idx < given_count
        # 1. Exact onset match
        matched_idx = None
        for s_idx, s_note in enumerate(student):
            if s_idx in used_student:
                continue
            if abs(s_note["onset"] - t_note["onset"]) <= 0.06:
                matched_idx = s_idx
                break
        # 2. Nearby onset fallback (within half a beat) for rhythm shift diagnostics
        if matched_idx is None:
            best_dist = 0.51
            for s_idx, s_note in enumerate(student):
                if s_idx in used_student:
                    continue
                dist = abs(s_note["onset"] - t_note["onset"])
                if dist < best_dist:
                    best_dist = dist
                    matched_idx = s_idx

        measure_num = floor((t_note["onset"] + _EPSILON) / bar_beats) + 1
        beat_in_bar = round((t_note["onset"] - (measure_num - 1) * bar_beats) + 1.0, 2)

        if matched_idx is None:
            status = "missing"
            p_credit = 0.0
            r_credit = 0.0
            actual_spell = None
            actual_display = None
            actual_dur = None
            actual_onset = None
            if not is_given:
                issues.append({
                    "rule_id": "dictation_missing_note",
                    "severity": "error",
                    "note_index": t_idx,
                    "onset": t_note["onset"],
                    "measure": measure_num,
                    "message": f"Measure {measure_num}, beat {beat_in_bar:g}: missing note ({t_note['pitch'].display}, {t_note['duration']:g} beats).",
                    "suggestion": f"Listen again to measure {measure_num} and add {t_note['pitch'].display}.",
                })
        else:
            used_student.add(matched_idx)
            s_note = student[matched_idx]
            actual_spell = s_note["pitch"].spell
            actual_display = s_note["pitch"].display
            actual_dur = s_note["duration"]
            actual_onset = s_note["onset"]

            p_credit, p_kind = _pitch_match_credit(t_note["pitch"], s_note["pitch"])
            onset_ok = abs(s_note["onset"] - t_note["onset"]) <= 0.06
            dur_ok = abs(s_note["duration"] - t_note["duration"]) <= 0.06
            if onset_ok and dur_ok:
                r_credit = 1.0
            elif onset_ok or dur_ok:
                r_credit = 0.5
            else:
                r_credit = 0.0

            if p_kind == "exact" and r_credit == 1.0:
                status = "correct"
            elif p_kind == "enharmonic" and r_credit == 1.0:
                status = "enharmonic"
            elif p_credit >= 0.85 and r_credit < 1.0:
                status = "wrong_rhythm"
            elif p_credit < 0.85 and r_credit == 1.0:
                status = "wrong_pitch"
            else:
                status = "wrong_both"

            if not is_given:
                if p_kind == "enharmonic":
                    issues.append({
                        "rule_id": "dictation_enharmonic",
                        "severity": "warning",
                        "note_index": matched_idx,
                        "onset": s_note["onset"],
                        "measure": measure_num,
                        "message": f"Measure {measure_num}, beat {beat_in_bar:g}: {actual_display} sounds right, but in {key.tonic} {key.mode} spell it as {t_note['pitch'].display}.",
                        "suggestion": f"Respell {actual_display} as {t_note['pitch'].display}.",
                    })
                elif p_credit < 0.85:
                    hint = " (off by an octave)" if p_kind == "octave" else ""
                    issues.append({
                        "rule_id": "dictation_wrong_pitch",
                        "severity": "error",
                        "note_index": matched_idx,
                        "onset": s_note["onset"],
                        "measure": measure_num,
                        "message": f"Measure {measure_num}, beat {beat_in_bar:g}: wrote {actual_display} instead of {t_note['pitch'].display}{hint}.",
                        "suggestion": f"Adjust the pitch at beat {beat_in_bar:g} of measure {measure_num} to {t_note['pitch'].display}.",
                    })
                if r_credit < 1.0:
                    issues.append({
                        "rule_id": "dictation_wrong_rhythm",
                        "severity": "warning" if p_credit >= 0.85 else "error",
                        "note_index": matched_idx,
                        "onset": s_note["onset"],
                        "measure": measure_num,
                        "message": f"Measure {measure_num}, beat {beat_in_bar:g}: rhythm mismatch (wrote {actual_dur:g} beats at onset {actual_onset:g}; expected {t_note['duration']:g} beats at onset {t_note['onset']:g}).",
                        "suggestion": f"Change note length to {t_note['duration']:g} beats.",
                    })

        if not is_given:
            graded_count += 1
            pitch_credit_sum += p_credit
            rhythm_credit_sum += r_credit
            if p_credit >= 0.85:
                exact_pitch_hits += 1
            if r_credit == 1.0:
                exact_rhythm_hits += 1

        comparisons.append({
            "index": t_idx,
            "measure": measure_num,
            "beat": beat_in_bar,
            "given": is_given,
            "expected_pitch": t_note["pitch"].spell,
            "expected_display": t_note["pitch"].display,
            "expected_onset": t_note["onset"],
            "expected_duration": t_note["duration"],
            "student_index": matched_idx,
            "student_pitch": actual_spell,
            "student_display": actual_display,
            "student_onset": actual_onset,
            "student_duration": actual_dur,
            "status": "given" if is_given else status,
            "pitch_credit": 1.0 if is_given else p_credit,
            "rhythm_credit": 1.0 if is_given else r_credit,
        })

    # Track extra student notes not aligned with any target note.
    extra_notes = []
    for s_idx, s_note in enumerate(student):
        if s_idx in used_student:
            continue
        m_num = floor((s_note["onset"] + _EPSILON) / bar_beats) + 1
        extra_notes.append({
            "student_index": s_idx,
            "measure": m_num,
            "onset": s_note["onset"],
            "duration": s_note["duration"],
            "pitch": s_note["pitch"].spell,
            "display": s_note["pitch"].display,
        })
        issues.append({
            "rule_id": "dictation_extra_note",
            "severity": "warning",
            "note_index": s_idx,
            "onset": s_note["onset"],
            "measure": m_num,
            "message": f"Measure {m_num}: extra note {s_note['pitch'].display} at beat {s_note['onset'] - (m_num - 1) * bar_beats + 1:g}.",
            "suggestion": "Remove the extra note or check the rhythm in this measure.",
        })

    denom = max(1, graded_count)
    extra_penalty = min(0.25, len(extra_notes) * 0.05)
    pitch_score = round(max(0.0, (pitch_credit_sum / denom) - extra_penalty * 0.5) * 100)
    rhythm_score = round(max(0.0, (rhythm_credit_sum / denom) - extra_penalty) * 100)
    score = round(pitch_score * 0.6 + rhythm_score * 0.4)
    ap_points = round((score / 100.0) * 9.0, 1)

    # Measure-by-measure summary.
    measures_map: dict[int, dict] = {}
    for comp in comparisons:
        m = comp["measure"]
        entry = measures_map.setdefault(m, {"measure": m, "total": 0, "pitch_hits": 0, "rhythm_hits": 0, "perfect": 0})
        if comp["given"]:
            continue
        entry["total"] += 1
        if comp["pitch_credit"] >= 0.85:
            entry["pitch_hits"] += 1
        if comp["rhythm_credit"] == 1.0:
            entry["rhythm_hits"] += 1
        if comp["status"] in ("correct", "enharmonic"):
            entry["perfect"] += 1
    measures = []
    for m in sorted(measures_map):
        row = measures_map[m]
        if row["total"] == 0 or row["perfect"] == row["total"]:
            row["status"] = "perfect"
        elif row["pitch_hits"] > 0 or row["rhythm_hits"] > 0:
            row["status"] = "partial"
        else:
            row["status"] = "missed"
        measures.append(row)

    if score >= 95:
        summary = "Excellent melodic dictation — accurate pitches and rhythmic placement throughout."
    elif score >= 80:
        summary = "Strong dictation with only a few pitch or rhythmic slips to refine."
    elif score >= 60:
        summary = "Good melodic outline. Compare measures marked in amber/red with the prompt audio."
    else:
        summary = "Keep listening for scale degrees against the tonic cadence and check note lengths beat by beat."

    return {
        "kind": "melodic",
        "key_tonic": key.tonic,
        "mode": key.mode,
        "time_signature": time_signature,
        "score": score,
        "pitch_score": pitch_score,
        "rhythm_score": rhythm_score,
        "ap_points": ap_points,
        "ap_max": 9,
        "graded_notes": graded_count,
        "exact_pitch_hits": exact_pitch_hits,
        "exact_rhythm_hits": exact_rhythm_hits,
        "extra_notes": extra_notes,
        "measures": measures,
        "comparisons": comparisons,
        "issues": issues,
        "summary": summary,
    }


# ---------------------------------------------------------------------------
# Harmonic Dictation Grader
# ---------------------------------------------------------------------------

def _roman_credit(expected_symbol: str, actual_symbol: str, key: Key,
                  next_expected: RomanNumeralSpec | None = None) -> tuple[float, str, str | None]:
    """Compare two Roman numerals using exact chord-theory normalization."""
    clean_actual = str(actual_symbol or "").strip()
    if not clean_actual:
        return 0.0, "missing", None
    exp_spec = with_cadential_context(parse_roman_numeral(expected_symbol, key), next_expected)
    try:
        act_spec = with_cadential_context(parse_roman_numeral(clean_actual, key), next_expected)
    except ValueError:
        return 0.0, "invalid", None

    same_harmony = (
        exp_spec.degree == act_spec.degree
        and exp_spec.root == act_spec.root
        and exp_spec.quality == act_spec.quality
        and exp_spec.secondary_target == act_spec.secondary_target
        and exp_spec.is_cadential_64 == act_spec.is_cadential_64
    )
    if same_harmony and exp_spec.inversion == act_spec.inversion:
        return 1.0, "exact", act_spec.symbol
    # Allow I6/4 in place of Cad6/4 (or vice versa) when chord members and bass match.
    if (
        exp_spec.root == act_spec.root
        and exp_spec.quality == act_spec.quality
        and exp_spec.inversion == act_spec.inversion
        and exp_spec.secondary_target == act_spec.secondary_target
    ):
        return 1.0, "exact", act_spec.symbol
    if exp_spec.root == act_spec.root and exp_spec.secondary_target == act_spec.secondary_target:
        if exp_spec.quality == act_spec.quality:
            return 0.5, "wrong_inversion", act_spec.symbol
        return 0.35, "wrong_quality", act_spec.symbol
    if exp_spec.degree == act_spec.degree and exp_spec.secondary_target == act_spec.secondary_target:
        return 0.25, "wrong_quality", act_spec.symbol
    return 0.0, "wrong", act_spec.symbol


def grade_harmonic_dictation(payload: Mapping) -> dict:
    """Grade AP FRQ 3-4 style harmonic dictation (Soprano, Bass, and Roman numerals)."""
    if not isinstance(payload, Mapping):
        raise ValueError("Provide a JSON object.")

    exercise = None
    exercise_id = payload.get("exercise_id")
    if isinstance(exercise_id, str) and exercise_id:
        exercise = _find_exercise("harmonic", exercise_id)

    if payload.get("target_chords") is not None:
        raw_target = payload["target_chords"]
    elif exercise is not None:
        raw_target = exercise["chords"]
    else:
        raise ValueError("Provide target_chords or a valid harmonic exercise_id.")

    if not isinstance(raw_target, list) or not raw_target:
        raise ValueError("target_chords must be a non-empty list.")

    key_source = dict(payload)
    if exercise and "key_tonic" not in key_source and "key" not in key_source:
        key_source["key_tonic"] = exercise["key_tonic"]
        key_source["mode"] = exercise["mode"]
    key = _key_from_payload(key_source)

    raw_given = payload.get("given_indices", exercise["given_indices"] if exercise else [0])
    given_indices = {int(i) for i in raw_given if isinstance(i, int) and not isinstance(i, bool)}

    raw_student = payload.get("student_chords", [])
    if not isinstance(raw_student, list):
        raise ValueError("student_chords must be a list.")

    target_specs = [parse_roman_numeral(str(c["roman"]), key) for c in raw_target]

    chord_results = []
    issues = []
    graded_count = 0
    s_sum = 0.0
    b_sum = 0.0
    rn_sum = 0.0

    for idx, t_chord in enumerate(raw_target):
        t_voices = t_chord.get("voices") or {}
        t_s = parse_pitch(t_voices.get("S") or t_chord.get("soprano"))
        t_b = parse_pitch(t_voices.get("B") or t_chord.get("bass"))
        t_rn = str(t_chord.get("roman") or "")
        next_spec = target_specs[idx + 1] if idx + 1 < len(target_specs) else None
        is_given = idx in given_indices

        s_chord = raw_student[idx] if idx < len(raw_student) and isinstance(raw_student[idx], Mapping) else {}
        s_voices = s_chord.get("voices") if isinstance(s_chord.get("voices"), Mapping) else {}
        raw_s_s = s_chord.get("soprano") if s_chord.get("soprano") is not None else s_voices.get("S")
        raw_s_b = s_chord.get("bass") if s_chord.get("bass") is not None else s_voices.get("B")
        raw_s_rn = str(s_chord.get("roman") or "").strip()

        s_pitch = parse_pitch(raw_s_s) if raw_s_s else None
        b_pitch = parse_pitch(raw_s_b) if raw_s_b else None

        if is_given:
            chord_results.append({
                "chord_index": idx,
                "given": True,
                "expected": {"soprano": t_s.spell, "soprano_display": t_s.display,
                             "bass": t_b.spell, "bass_display": t_b.display, "roman": t_rn},
                "student": {"soprano": s_pitch.spell if s_pitch else t_s.spell,
                            "soprano_display": s_pitch.display if s_pitch else t_s.display,
                            "bass": b_pitch.spell if b_pitch else t_b.spell,
                            "bass_display": b_pitch.display if b_pitch else t_b.display,
                            "roman": raw_s_rn or t_rn},
                "soprano_status": "given",
                "bass_status": "given",
                "roman_status": "given",
                "soprano_credit": 1.0,
                "bass_credit": 1.0,
                "roman_credit": 1.0,
            })
            continue

        graded_count += 1
        if s_pitch is None:
            s_credit, s_status = 0.0, "missing"
            issues.append({
                "rule_id": "harmonic_dictation_soprano",
                "severity": "error",
                "chord_index": idx,
                "voices": ["S"],
                "message": f"Chord {idx + 1}: missing soprano pitch (expected {t_s.display}).",
                "suggestion": f"Notate {t_s.display} in the soprano.",
            })
        else:
            s_credit, s_status = _pitch_match_credit(t_s, s_pitch)
            if s_status != "exact":
                issues.append({
                    "rule_id": "harmonic_dictation_soprano",
                    "severity": "warning" if s_status == "enharmonic" else "error",
                    "chord_index": idx,
                    "voices": ["S"],
                    "message": (
                        f"Chord {idx + 1} Soprano: {s_pitch.display} is enharmonic to {t_s.display}."
                        if s_status == "enharmonic"
                        else f"Chord {idx + 1} Soprano: wrote {s_pitch.display} instead of {t_s.display}."
                    ),
                    "suggestion": f"Move Soprano to {t_s.display}.",
                })

        if b_pitch is None:
            b_credit, b_status = 0.0, "missing"
            issues.append({
                "rule_id": "harmonic_dictation_bass",
                "severity": "error",
                "chord_index": idx,
                "voices": ["B"],
                "message": f"Chord {idx + 1}: missing bass pitch (expected {t_b.display}).",
                "suggestion": f"Notate {t_b.display} in the bass.",
            })
        else:
            b_credit, b_status = _pitch_match_credit(t_b, b_pitch)
            if b_status != "exact":
                issues.append({
                    "rule_id": "harmonic_dictation_bass",
                    "severity": "warning" if b_status == "enharmonic" else "error",
                    "chord_index": idx,
                    "voices": ["B"],
                    "message": (
                        f"Chord {idx + 1} Bass: {b_pitch.display} is enharmonic to {t_b.display}."
                        if b_status == "enharmonic"
                        else f"Chord {idx + 1} Bass: wrote {b_pitch.display} instead of {t_b.display}."
                    ),
                    "suggestion": f"Move Bass to {t_b.display}.",
                })

        rn_credit, rn_status, _ = _roman_credit(t_rn, raw_s_rn, key, next_spec)
        if rn_status != "exact":
            if rn_status == "missing":
                msg = f"Chord {idx + 1} Roman numeral: blank (expected {t_rn})."
            elif rn_status == "invalid":
                msg = f"Chord {idx + 1} Roman numeral: could not parse {raw_s_rn!r} (expected {t_rn})."
            elif rn_status == "wrong_inversion":
                msg = f"Chord {idx + 1} Roman numeral: right harmony ({raw_s_rn}), check inversion (expected {t_rn})."
            else:
                msg = f"Chord {idx + 1} Roman numeral: wrote {raw_s_rn} instead of {t_rn}."
            issues.append({
                "rule_id": "harmonic_dictation_roman",
                "severity": "warning" if rn_status == "wrong_inversion" else "error",
                "chord_index": idx,
                "voices": ["B"],
                "message": msg,
                "suggestion": f"Analyze chord {idx + 1} as {t_rn}.",
            })

        s_sum += s_credit
        b_sum += b_credit
        rn_sum += rn_credit
        chord_results.append({
            "chord_index": idx,
            "given": False,
            "expected": {"soprano": t_s.spell, "soprano_display": t_s.display,
                         "bass": t_b.spell, "bass_display": t_b.display, "roman": t_rn},
            "student": {"soprano": s_pitch.spell if s_pitch else None,
                        "soprano_display": s_pitch.display if s_pitch else "—",
                        "bass": b_pitch.spell if b_pitch else None,
                        "bass_display": b_pitch.display if b_pitch else "—",
                        "roman": raw_s_rn or "—"},
            "soprano_status": s_status,
            "bass_status": b_status,
            "roman_status": rn_status,
            "soprano_credit": s_credit,
            "bass_credit": b_credit,
            "roman_credit": rn_credit,
        })

    denom = max(1, graded_count)
    soprano_score = round((s_sum / denom) * 100)
    bass_score = round((b_sum / denom) * 100)
    roman_score = round((rn_sum / denom) * 100)
    score = round((soprano_score + bass_score + roman_score) / 3.0)
    ap_points = round((score / 100.0) * 24.0, 1)

    if score >= 95:
        summary = "Outstanding harmonic dictation — soprano, bass, and Roman numerals align cleanly."
    elif score >= 80:
        summary = "Strong harmonic ear. Check the highlighted chords for inversion or outer-voice adjustments."
    elif score >= 60:
        summary = "Good harmonic progress. Focus first on locking in the bass line, then match inversions and soprano."
    else:
        summary = "Try isolating the bass line first in Practice Mode, then fill in the soprano and chord functions."

    return {
        "kind": "harmonic",
        "key_tonic": key.tonic,
        "mode": key.mode,
        "score": score,
        "soprano_score": soprano_score,
        "bass_score": bass_score,
        "roman_score": roman_score,
        "ap_points": ap_points,
        "ap_max": 24,
        "graded_chords": graded_count,
        "chord_results": chord_results,
        "issues": issues,
        "summary": summary,
    }


def identify_dictation_chord(payload: Mapping) -> dict:
    """Identify Soprano, Bass, and Roman numeral from mic-detected MIDI notes or spelled pitches."""
    if not isinstance(payload, Mapping):
        raise ValueError("Provide a JSON object.")
    key = _key_from_payload(payload)

    spelled: list[SpelledPitch] = []
    raw_midis = payload.get("midis")
    raw_pitches = payload.get("pitches")
    if isinstance(raw_midis, list) and raw_midis:
        for item in raw_midis:
            if isinstance(item, bool) or not isinstance(item, (int, float)):
                raise ValueError("MIDI values must be integers between 0 and 127.")
            midi = int(round(item))
            if not 0 <= midi <= 127:
                raise ValueError("MIDI values must be between 0 and 127.")
            spelled.append(spell_midi_in_key(midi, key))
    elif isinstance(raw_pitches, list) and raw_pitches:
        spelled = [parse_pitch(p) for p in raw_pitches]
    else:
        raise ValueError("Provide a non-empty list of midis or pitches.")

    spelled.sort(key=lambda p: p.midi)
    bass = spelled[0]
    soprano = spelled[-1]
    identified = identify_chord(spelled, key, bass=bass)
    roman = identified.get("roman_numeral") or ""
    return {
        "key_tonic": key.tonic,
        "mode": key.mode,
        "soprano": soprano.spell,
        "soprano_display": soprano.display,
        "bass": bass.spell,
        "bass_display": bass.display,
        "roman": roman,
        "quality": identified.get("quality"),
        "inversion": identified.get("inversion"),
        "complete": bool(identified.get("complete")),
        "pitches": [p.spell for p in spelled],
    }
