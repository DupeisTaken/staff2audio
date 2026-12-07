"""Unit and HTTP API tests for AP Music Theory Melodic (FRQ 1-2) and Harmonic (FRQ 3-4) dictation."""

from fastapi.testclient import TestClient
import pytest

from app import app
from staff2audio.theory import (
    Key,
    generate_dictation_exercise,
    get_dictation_catalog,
    grade_four_part,
    grade_harmonic_dictation,
    grade_melodic_dictation,
)


def test_curated_dictation_catalog_structure_and_satb_cleanliness():
    catalog = get_dictation_catalog()
    assert len(catalog["melodic"]) >= 6
    assert len(catalog["harmonic"]) >= 5

    for ex in catalog["melodic"]:
        assert ex["kind"] == "melodic"
        assert ex["clef"] in ("treble", "bass")
        assert len(ex["tonic_cadence"]) == 4
        assert len(ex["melody"]) >= 8
        assert ex["total_beats"] == pytest.approx(sum(n["duration"] for n in ex["melody"]))

    for ex in catalog["harmonic"]:
        assert ex["kind"] == "harmonic"
        assert len(ex["chords"]) >= 5
        assert len(ex["tonic_cadence"]) == 4
        satb_check = grade_four_part({
            "key_tonic": ex["key_tonic"],
            "mode": ex["mode"],
            "exercise_type": "roman_numeral",
            "chords": ex["chords"],
        })
        assert satb_check["issues"] == [], f"{ex['id']} had SATB issues: {satb_check['issues']}"


@pytest.mark.parametrize("key_tonic,mode,meter,clef,difficulty", [
    ("C", "major", "4/4", "treble", "beginner"),
    ("G", "major", "3/4", "treble", "intermediate"),
    ("Eb", "major", "6/8", "treble", "ap"),
    ("D", "minor", "4/4", "bass", "intermediate"),
    ("F#", "minor", "2/4", "bass", "ap"),
])
def test_generate_melodic_dictation_deterministic_and_meter_exact(key_tonic, mode, meter, clef, difficulty):
    payload = {
        "kind": "melodic",
        "key_tonic": key_tonic,
        "mode": mode,
        "time_signature": meter,
        "clef": clef,
        "difficulty": difficulty,
        "bars": 4,
        "seed": 123,
    }
    first = generate_dictation_exercise(payload)
    second = generate_dictation_exercise(payload)
    assert first == second
    assert first["generated"] is True
    assert first["clef"] == clef
    assert first["time_signature"] == meter
    expected_beats = {"4/4": 16.0, "3/4": 12.0, "2/4": 8.0, "6/8": 12.0}[meter]
    assert first["total_beats"] == pytest.approx(expected_beats)
    assert sum(n["duration"] for n in first["melody"]) == pytest.approx(expected_beats)


@pytest.mark.parametrize("key_tonic,mode,length,difficulty", [
    ("C", "major", 4, "beginner"),
    ("Bb", "major", 6, "intermediate"),
    ("A", "minor", 7, "ap"),
    ("E", "minor", 5, "intermediate"),
])
def test_generate_harmonic_dictation_produces_valid_satb(key_tonic, mode, length, difficulty):
    ex = generate_dictation_exercise({
        "kind": "harmonic",
        "key_tonic": key_tonic,
        "mode": mode,
        "length": length,
        "difficulty": difficulty,
        "seed": 77,
    })
    assert ex["kind"] == "harmonic"
    assert ex["generated"] is True
    assert len(ex["chords"]) == length
    assert ex["given_indices"] == [0]
    for chord in ex["chords"]:
        assert set(chord["voices"].keys()) == {"S", "A", "T", "B"}
        assert chord["roman"]


def test_grade_melodic_dictation_scoring_and_diagnostics():
    ex = get_dictation_catalog()["melodic"][0]
    perfect = grade_melodic_dictation({"exercise_id": ex["id"], "student_melody": ex["melody"]})
    assert perfect["score"] == 100
    assert perfect["pitch_score"] == 100
    assert perfect["rhythm_score"] == 100
    assert perfect["ap_points"] == 9.0
    assert perfect["issues"] == []
    assert all(m["status"] == "perfect" for m in perfect["measures"])

    # Empty student attempt grades cleanly without crashing.
    empty = grade_melodic_dictation({"exercise_id": ex["id"], "student_melody": []})
    assert empty["score"] == 0
    assert len(empty["issues"]) == len(ex["melody"]) - ex["given_count"]

    # Enharmonic spelling, wrong pitch, and rhythm mismatch produce targeted diagnostics.
    flawed = [dict(n) for n in ex["melody"]]
    flawed[1]["pitch"] = "Ebb5"  # enharmonic to D5
    flawed[2]["pitch"] = "G5"    # wrong pitch (expected E5)
    flawed[3]["duration"] = 0.5  # wrong rhythm (expected 1.0)
    graded = grade_melodic_dictation({"exercise_id": ex["id"], "student_melody": flawed})
    assert 60 < graded["score"] < 95
    rule_ids = {iss["rule_id"] for iss in graded["issues"]}
    assert "dictation_enharmonic" in rule_ids
    assert "dictation_wrong_pitch" in rule_ids
    assert "dictation_wrong_rhythm" in rule_ids


def test_grade_harmonic_dictation_scoring_and_roman_equivalences():
    ex = get_dictation_catalog()["harmonic"][2]  # F major with Cad6/4 and V7
    student = [
        {"soprano": c["voices"]["S"], "bass": c["voices"]["B"], "roman": c["roman"]}
        for c in ex["chords"]
    ]
    # Use equivalent Roman numeral spellings (I6/4 before V7 for Cad6/4).
    cad_idx = next(i for i, c in enumerate(ex["chords"]) if c["roman"] == "Cad6/4")
    student[cad_idx]["roman"] = "I6/4"
    perfect = grade_harmonic_dictation({"exercise_id": ex["id"], "student_chords": student})
    assert perfect["score"] == 100
    assert perfect["soprano_score"] == 100
    assert perfect["bass_score"] == 100
    assert perfect["roman_score"] == 100
    assert perfect["ap_points"] == 24.0
    assert perfect["issues"] == []

    # Introduce wrong inversion, wrong soprano, and blank chord.
    flawed = [dict(row) for row in student]
    flawed[2]["roman"] = "ii"         # wrong inversion (expected ii6) -> partial credit
    flawed[3]["soprano"] = "A4"       # wrong soprano (expected G4)
    flawed[4] = {"soprano": None, "bass": None, "roman": ""}
    graded = grade_harmonic_dictation({"exercise_id": ex["id"], "student_chords": flawed})
    assert 40 < graded["score"] < 90
    assert graded["chord_results"][2]["roman_status"] == "wrong_inversion"
    assert graded["chord_results"][2]["roman_credit"] == pytest.approx(0.5)
    assert graded["chord_results"][3]["soprano_status"] == "wrong"
    assert graded["chord_results"][4]["bass_status"] == "missing"


def test_dictation_api_endpoints():
    client = TestClient(app)

    cat_res = client.get("/api/theory/dictation/exercises")
    assert cat_res.status_code == 200
    cat = cat_res.json()
    assert len(cat["melodic"]) >= 6
    assert len(cat["harmonic"]) >= 5

    gen_res = client.post("/api/theory/dictation/generate", json={
        "kind": "melodic",
        "key_tonic": "G",
        "mode": "major",
        "time_signature": "3/4",
        "clef": "treble",
        "difficulty": "intermediate",
        "bars": 4,
        "seed": 9,
    })
    assert gen_res.status_code == 200
    generated = gen_res.json()
    assert generated["kind"] == "melodic"

    grade_mel_res = client.post("/api/theory/dictation/grade/melodic", json={
        "key_tonic": generated["key_tonic"],
        "mode": generated["mode"],
        "time_signature": generated["time_signature"],
        "target_melody": generated["melody"],
        "student_melody": generated["melody"],
    })
    assert grade_mel_res.status_code == 200
    assert grade_mel_res.json()["score"] == 100

    gen_harm_res = client.post("/api/theory/dictation/generate", json={
        "kind": "harmonic",
        "key_tonic": "D",
        "mode": "minor",
        "length": 5,
        "difficulty": "beginner",
        "seed": 11,
    })
    assert gen_harm_res.status_code == 200
    harm = gen_harm_res.json()

    grade_harm_res = client.post("/api/theory/dictation/grade/harmonic", json={
        "key_tonic": harm["key_tonic"],
        "mode": harm["mode"],
        "target_chords": harm["chords"],
        "student_chords": [
            {"soprano": c["voices"]["S"], "bass": c["voices"]["B"], "roman": c["roman"]}
            for c in harm["chords"]
        ],
    })
    assert grade_harm_res.status_code == 200
    assert grade_harm_res.json()["score"] == 100

    bad_res = client.post("/api/theory/dictation/generate", json={"kind": "invalid"})
    assert bad_res.status_code == 422

    # Microphone chord identification endpoint (SATB MIDI -> Soprano, Bass, Roman numeral)
    id_res = client.post("/api/theory/dictation/identify-chord", json={
        "key_tonic": "C",
        "mode": "major",
        "midis": [45, 60, 69, 76],  # A2, C4, A4, E5 -> vi
    })
    assert id_res.status_code == 200
    identified = id_res.json()
    assert identified["roman"] == "vi"
    assert identified["bass"] == "A2"
    assert identified["soprano"] == "E5"

    id_inv = client.post("/api/theory/dictation/identify-chord", json={
        "key_tonic": "G",
        "mode": "major",
        "midis": [48, 60, 69, 76],  # C3, C4, A4, E5 -> ii6
    })
    assert id_inv.status_code == 200
    assert id_inv.json()["roman"] == "ii6"

    assert client.post("/api/theory/dictation/identify-chord", json={"key_tonic": "C", "midis": []}).status_code == 422
