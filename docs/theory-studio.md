# AP Music Theory Studio & Grand-Staff Worksheet OMR

The AP Music Theory Studio adds two interactive theory workspaces alongside **Score to Piano**:

- **02 · Four-Part Writing (SATB)** — Figured Bass (FRQ 5), Roman Numerals (FRQ 6), and a Free SATB Sandbox.
- **03 · Harmonize Melody (FRQ 7)** — Two-phrase melody harmonization with bass composition, Roman numeral analysis, auto-harmonization, and auto-realized inner voices.

Both theory tabs support curated exercises, interactive SVG grand-staff engraving, polyphonic sampled piano playback with A/B error comparisons, and local grand-staff worksheet upload with on-image editing and red-ink grading annotations.

## Backend architecture

| Module | Responsibility |
| --- | --- |
| `staff2audio/theory/pitch.py` | `SpelledPitch`, `Interval`, `Key` (all 15 major and 15 minor key signatures, `-7..+7`), exact diatonic/chromatic transposition, and key-aware MIDI spelling |
| `staff2audio/theory/chords.py` | Roman numeral parser (diatonic triads/sevenths, inversions, `Cad6/4`, Neapolitan `N6`/`bII6`, borrowed chords, applied dominants/leading-tone chords `V7/V`, `vii°6/V`, etc.), figured bass realization, chord identification, and tendency-tone metadata |
| `staff2audio/theory/four_part.py` | SATB four-part grader (`grade_four_part`), transition scorer (`score_transition_voicing`), and local clean-voicing repair search (`find_clean_voicing`) |
| `staff2audio/theory/melody_harmonizer.py` | FRQ 7 melody harmonization grader (`grade_melody_harmonization`), dynamic-programming inner-voice realizer (`realize_satb`), and beam-search functional harmonizer (`suggest_harmonization`) |
| `staff2audio/theory/exercises.py` | Curated catalog (`get_exercise_catalog`) with starter voicings, sample student drafts with intentional errors, and model solutions |
| `staff2audio/grand_staff_omr.py` | Grand-staff worksheet recognizer (`recognize_worksheet`) separating printed notation from colored handwritten pen ink and returning editable image coordinates |

## HTTP API endpoints

All theory endpoints run locally in `app.py` behind the same `TrustedHostMiddleware`, `LocalOnlyMiddleware` (same-origin check, `Cache-Control: no-store`, restrictive CSP), and in-memory processing rules as the score endpoints.

### JSON request bounds

All JSON theory `POST` endpoints (`grade/four-part`, `grade/melody`, `harmonize/suggest`) enforce:

- Request body size up to **256 KiB** (`MAX_THEORY_BYTES`; HTTP `413` if exceeded).
- JSON object root with finite numbers only (`NaN`/`Infinity` rejected with HTTP `422`).
- At most **256 rows** (`MAX_THEORY_ROWS`) in each of `melody`, `harmonization`, `chords`, `progression`, and `phrases`.
- Validation errors return HTTP `422` with a human-readable message.

### `GET /api/theory/exercises`

Returns the curated exercise catalog:

```json
{
  "four_part": [ ... ],
  "melody": [ ... ]
}
```

- `four_part` includes 5 exercises: two Figured Bass (`FRQ 5`), two Roman Numeral (`FRQ 6`), and one Free SATB Sandbox. Each includes `id`, `title`, `subtitle`, `instructions`, key/meter metadata, `exercise_type`, `locked_voices`, `starter`, `sample_attempt` (when applicable), and `model_solution`.
- `melody` includes 3 two-phrase `FRQ 7` exercises (C major 4/4, G major 3/4, E minor 4/4) with `melody`, `phrases`, `starter`, `sample_attempt`, and `model_solution`.

### `POST /api/theory/grade/four-part`

Grades a spelled SATB progression.

**Request fields:**
- `exercise_type`: `"figured_bass"`, `"roman_numeral"`, or `"free"`.
- `key` (e.g. `"C major"` or `{tonic, mode}` / `{signature, mode}`) or top-level `key_tonic` / `key_signature` and `mode`.
- `chords` (or `progression`): list of chord objects containing `voices` (`{S, A, T, B}` or 4-element `[S, A, T, B]` pitch strings such as `"F#4"` or `"Bb3"`), optional `onset` and `duration` (quarter-note beats), `roman_numeral` / `roman` (required for `roman_numeral` mode), `figure` / `figured_bass` and `given_bass` (for `figured_bass` mode; omitted figure defaults to `5/3`), and optional `locked_voices`.

**Checks and rubric:**
- Evaluates five AP-aligned categories (5 points each, **25 AP points max**, scaled to **100**; each error deducts 1 point in its category down to 0):
  1. **Harmonic accuracy** — chord spelling, inversion/given bass, missing root/third/fifth/seventh, missing raised leading tone in minor, unrealized figured bass.
  2. **Doubling** — doubled leading tone, secondary leading tone, chordal seventh, chromatic pitch, `6/4` bass doubling, diminished first-inversion triad doubling.
  3. **Range and spacing** — standard SATB ranges (S: `C4–G5`, warning up to `A5`; A: `G3–D5`; T: `C3–G4`; B: `E2–C4`), voice crossing, adjacent upper-voice spacing (`<=` octave), and tenor–bass spacing (`<=` two octaves, warning if exceeded).
  4. **Voice leading** — voice overlap, parallel/contrary fifths and octaves, outer-voice direct fifths/octaves with soprano leap, unequal fifths against bass, leaps over an octave, seventh leaps, augmented 2nd/4th/5th leaps, and unresolved diminished leaps.
  5. **Tendency tones** — leading-tone resolution (with standard inner-voice frustrated leading tone and chromatic secondary-dominant exceptions), chordal-seventh resolution (including `V4/3 → I6` passing exception), and cadential `6/4` bass and `6–5`/`4–3` resolution.
- Detects closing cadence (`PAC`, `IAC`, `HC`, `DC`, `PC`) in `cadence` and `cadence_detail`.
- For errors, searches for local single-chord voicing repairs that introduce no new local errors and attaches `audio_demo` clips (`isolated_pair`, `in_context`, and `fixed_comparison` with `fixed_voices` when a clean repair exists).

### `POST /api/theory/grade/melody`

Grades an FRQ 7 melody harmonization (soprano melody + bass line and Roman numerals).

**Request fields:**
- Key (`key` or `key_tonic`/`key_signature` + `mode`), `time_signature` (e.g. `"4/4"`, `"3/4"`, `"6/8"`), optional `pickup_duration`.
- `melody`: non-overlapping list of `{onset, duration, pitch}`.
- `harmonization`: non-overlapping list of `{onset, duration, bass, roman}` (Roman numerals before `grade_from_onset` may be omitted and are inferred for approach context).
- Optional `phrases`: list of `{name, start_onset, end_onset, expected_cadence}` where `expected_cadence` is one of `PAC`, `IAC`, `HC`, `DC`, `PC`, `AC`, or `any`.
- Optional `grade_from_onset` (default `0`): beat where student grading begins so printed opening measures provide approach context without being penalized.

**Checks and rubric:**
- Evaluates three AP FRQ 7 categories (3 points each, **9 AP points max**, scaled to **100**):
  1. **Harmonic Progression & Syntax** — `D → PD` retrogression, cadential `6/4` resolution, secondary dominant resolution, harmonic syncopation across barlines.
  2. **Bass Line & Counterpoint** — bass inversion accuracy, bass range (`E2–C4`, warning `C#4–D4`), soprano/bass crossing, melodic bass leaps, consecutive bass leaps, static bass across two barlines, bass tendency-tone resolution, outer-voice parallel/contrary/direct fifths and octaves, unequal fifths, repeated parallel 3rds/6ths, and limited contrary/oblique motion variety.
  3. **Cadences & Melody Fit** — per-note non-chord tone classification (`CT`, `PT`, `NT`, `SUS`, `APP`, `ET`, `ANT`, `CLASH`, plus double passing tones and sustained-note suspensions/clashes) and phrase cadence verification.
- Realizes smooth inner voices (`satb_preview`) via dynamic programming (`realize_satb`) while keeping the given soprano and student bass intact.
- Attaches `audio_demo` clips (`isolated_pair` for S+B, `in_context` for full SATB, and `fixed_comparison` with `fixed_bass`/`fixed_roman` for repairable parallel fifths/octaves, wrong bass inversion, and melody clashes).

### `POST /api/theory/harmonize/suggest`

Accepts the same melody/key/meter/phrase fields as `POST /api/theory/grade/melody` and runs a bounded beam search over functional harmonies and bass pitches to return:

```json
{
  "harmonization": [ { "onset": 0, "duration": 2, "bass": "C3", "roman": "I" }, ... ],
  "satb_preview": [ ... ],
  "grade": { ... }
}
```

### `POST /api/theory/analyze-worksheet`

Recognizes a grand-staff worksheet page (PNG, JPEG, WebP, TIFF, or PDF) in memory. Shares the bounded multipart policy and `recognition_lock` from `app.py` (25 MiB file limit, 30 MP raster limit, 2,600 px maximum processed edge) with fields:

- `file` (required): uploaded image or PDF.
- `page` (optional, default `1`): one-based PDF page number.
- `mode` (optional, default `"four_part"`): `"four_part"` or `"melody"`.

**How `staff2audio/grand_staff_omr.py` works:**
1. **Ink separation**: isolates dark edge borders, classifies colored digital/handwritten pen strokes via HSV saturation and chroma, and separates neutral printed engraving with Otsu thresholding.
2. **Grand-staff pairing**: detects five-line staves using the local OpenCV + Bravura templates from `staff2audio/omr.py`, normalizes each staff crop, and pairs vertically aligned treble/bass staves into grand-staff systems.
3. **Printed & handwritten note detection**: recovers polyphonic printed noteheads (including seconds that monophonic suppression would drop), stems, beams, dots, rests, barlines, and accidentals; recovers colored handwritten notes via sheared stem-run detection, beam matching, off-stem notehead mass, hollow-head contour checks, and handwritten sharp detection.
4. **Mode assembly**:
   - In `four_part` mode, aligns treble (`S`/`A`) and bass (`T`/`B`) columns into SATB chords with per-voice image coordinates (`voice_coords`), infers `figured_bass` vs `free` mode when printed bass + handwritten upper voices are present, and locks printed given bass notes.
   - In `melody` mode, aligns soprano melody and bass notes measure-by-measure, infers `grade_from_onset` when printed opening bass notes precede handwritten student bass notes, and builds a final-phrase cadence target.
5. **Response**: returns `mode`, `width`, `height`, `key_tonic`, `key_mode`, `key_signature`, `time_signature`, `systems` (exact treble/bass staff line Y coordinates, boxes, barlines, notes), mode-specific `chords` or `melody`/`harmonization`/`phrases`/`grade_from_onset`, `warnings`, `engine`, `preview` (inline PNG data URL), `filename`, `page`, `pages`, and `elapsed_ms`.

## Frontend workspace modules

- **`static/grand-staff.js`** — Pure engraving layout (`computeGrandStaffLayout`) and interactive SVG renderer (`renderGrandStaff`, `highlightActiveNotes`, `highlightIssue`). Supports click-to-select, click-to-place notes snapped to diatonic staff steps, second-interval notehead offsets, measure-scoped accidentals without collisions, Roman numeral and stacked figured bass labels, phrase/cadence brackets, NCT badges, auto-realized Alto/Tenor ghost notes, and curved red-ink issue arcs/halos.
- **`static/worksheet-canvas.js`** — Pure coordinate geometry (`staffStepFromY`, `yFromStaffStep`, `pitchFromWorksheetY`, `yFromPitchOnStaff`, `findSystemAndStaffAtPoint`, `computeWorksheetOverlayLayout`) and interactive on-image SVG annotation canvas (`renderWorksheetCanvas`, `highlightWorksheetActiveNotes`, `highlightWorksheetIssue`). Renders voice markers directly on the uploaded worksheet image, highlights low-confidence/missing detections for review, supports click/drag vertical pitch correction snapped to detected staff lines, renders editable Roman numeral / figured bass pills below the bass staff, draws the FRQ 7 `Grade starts here` divider for `grade_from_onset`, overlays red-ink grading arcs/halos, and animates a multi-system playhead.
- **`static/theory-audio.js`** — `TheoryAudioController`, `buildSatbEvents`, `buildMelodyHarmonizationEvents`, and `buildComparisonEvents`. Reuses `PianoPlayer` and its 88 bundled local grand piano recordings with voice-count gain balancing, per-voice solo/mute, SATB presets (All, Outer S+B, Inner A+T), optional bottom-to-top chord rolling, Melody / Soprano+Bass / Full 4-Part SATB playback modes, single-transport A/B before/after comparisons, and multi-channel SATB MIDI (`channels 0–3`) plus stereo WAV exports.
- **`static/theory-ui.js`** — Wires the `02` and `03` tabs, exercise catalog loading, worksheet upload & PDF page switching, **Worksheet Image** / **Engraved Staff** toggle, **Harmonize in AP Theory** bridge from Tab `01` (`staffToMelodyPayload`), grading report rendering, issue focus synchronization, one-click **Apply Fix**, and playback/export controls.

## Scope and limits

- **Worksheet OMR**: Designed for level, high-contrast grand-staff worksheets (printed engraving with optional colored digital/pen handwriting). Colored pen recognition relies on HSV saturation/chroma and stroke geometry; black/gray handwriting mixes with printed ink and is not reliably separated. **Roman numerals and figured bass symbols are not OCR'd**—enter or verify them manually in the on-image pills or chord/slot grid before grading. Placeholder markers highlight voices that could not be detected.
- **AP Theory grading**: Models standard common-practice AP Music Theory conventions as deterministic rule checks and local repair heuristics. It is a study and practice aid, not an official College Board scoring engine; unusual voice-leading exceptions, chromatic modulations, or non-standard figured bass shorthand may require instructor review.
- **Session state**: All worksheet uploads, edits, and grading reports stay in browser memory and are discarded on reload or when returning to exercises.

## Verification

```powershell
# Python theory & grand-staff OMR unit/API tests
.venv\Scripts\python.exe -m pytest tests/test_theory_four_part.py tests/test_theory_melody_and_api.py tests/test_grand_staff_omr.py -q

# Node pure layout, geometry, and polyphonic audio tests
node --test tests/grand-staff.test.mjs tests/worksheet-canvas.test.mjs tests/theory-audio.test.mjs

# Real-browser Playwright end-to-end suite (Four-Part, FRQ 7, OMR bridge, worksheet upload & grading, responsive widths)
node --test tests/theory.browser.mjs
```
