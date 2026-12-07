# staff2audio

Local music practice and AP Music Theory studio in your browser. Turn a screenshot or PDF of printed music into a staff you can inspect, correct, and hear on a sampled grand piano — or switch into the built-in **Four-Part Writing (SATB)** and **Harmonize Melody (FRQ 7)** workspaces to compose on an interactive grand staff, upload AP grand-staff worksheets for on-image annotation, run deterministic AP theory grading with A/B audio demonstrations, and export multi-channel MIDI or stereo WAV. Recognition, grading, and playback all run locally on your computer. The application includes an original two-staff score example plus curated AP Music Theory exercises and requires no cloud account, API key, paid recognition service, Node build, or external runtime assets.

This is a focused local practice and study tool, not a general polyphonic score transcription engine or an official College Board grading service. Score to Piano targets **clean, printed, monophonic notation**; Grand-Staff Worksheet OMR targets **clean, printed grand staves with optional colored pen handwriting** and requires manual review and Roman numeral / figured bass entry. Confidence indicators describe heuristic evidence, not calibrated accuracy guarantees.

## Download and run

[GitHub Releases](https://github.com/DupeisTaken/staff2audio/releases) will contain
portable executables built by GitHub Actions for **Windows x64, Linux x64, macOS
Intel and macOS Apple Silicon** after a `v*` tag passes all four packaged checks.
PR/manual builds also provide downloadable Actions artifacts. Extract the archive
and run `staff2audio.exe` on Windows, or `./staff2audio` on macOS/Linux. staff2audio
opens directly in its own desktop GUI window (no external browser is spawned) and
automatically chooses a free local port.

**No Python, Node, package installation, API keys, external PDF tools or runtime
downloads are needed.** Closing the desktop window stops the local service cleanly.
Windows 10/11 uses built-in Edge WebView2, macOS uses built-in WKWebView, and
Linux uses system WebKitGTK (or pass `--browser` to open in your default browser).
Initial builds are unsigned; macOS/Windows may require approval under your device
policy. macOS requires 15+, Linux requires glibc 2.35+, and the current Windows
release targets x64 Windows 10/11. See the
[portable quickstart](docs/desktop-quickstart.txt) and
[architecture, build and release guide](docs/desktop.md) for details.

## Run from source

Use Python 3.11 or newer. Run these commands from the project directory. On Windows PowerShell, the launcher creates an isolated environment if needed and opens the native desktop window once the local service is ready:

```powershell
.\start.ps1
```

Or set up manually:

```powershell
py -3.11 -m venv .venv
.venv\Scripts\python.exe -m pip install -r requirements.txt
.venv\Scripts\python.exe app.py
```

If Python 3.11 is not your installed version, use `py -3 -m venv .venv`. On macOS/Linux:

```sh
python3 -m venv .venv
.venv/bin/python -m pip install -r requirements.txt
.venv/bin/python app.py
```

Open [staff2audio on your computer](http://127.0.0.1:8765). Stop the server with `Ctrl+C`. The server binds to `127.0.0.1`; keep that default. Initial package installation requires internet access. After installation, the included recognition font, piano recordings, frontend, exercises, and demo work offline. Opening `static/index.html` directly does not start the backend.

The launcher opens the native GUI window by default and chooses another port automatically if 8765 is occupied. Use `python run.py --port 0` to always choose a free port, `--port 8766` to require a specific port, `--headless` (or `--no-browser`) to print the local URL without opening a window or browser, or `--browser` to open in your default browser instead. Closing the desktop window stops the server cleanly. Click a piano key or Play if audio has not been enabled yet.

## Use the workspace

Switch between three local workspaces using the top mode bar: **01 Score to Piano**, **02 Four-Part Writing (SATB)**, and **03 Harmonize Melody (FRQ 7)**.

### 01 · Score to Piano

1. Choose an image/PDF, drop one onto the upload area, paste a screenshot, or open the included example. PDFs automatically scan every page in sequence. The page picker appears before recognition, so blank covers or unreadable pages cannot hide later music. Progress and each page's status are visible; completed pages are usable while scanning continues. Include the clef and key signature when cropping.
2. Select a detected staff. Focus staff isolates its preview; Full page shows the source and selectable staff regions. Each staff plays independently, including staves with different clefs or key signatures.
3. Click a detected note or an on-screen piano key to hear it. **Review notes** opens the pitch/rest and duration editor; you can change clef/key interpretation, add/delete events, and restore the selected staff's original detection. Corrections live only in the current browser session.
4. Click **Harmonize in AP Theory** to send the currently selected melody directly into **03 Harmonize Melody (FRQ 7)** (bass-clef scans are lifted by whole octaves into soprano register automatically).
5. Play/pause, resume, stop, loop, or drag the progress control to seek. Each staff starts at a suggested sight-singing tempo based on meter and its fastest sounding note values. BPM counts the displayed beat unit: quarter notes in 4/4, dotted quarters in 6/8. Adjust it freely or choose a **BPM preset** beside the tempo input; your choice is remembered per page/staff for the current score, and **Use suggested** restores Auto. Transposition shifts the performance by semitones. The volume slider affects playback and WAV export. Space toggles play/pause when focus is outside an editor/control.
6. Download MIDI for an editable sequence or WAV for the actual sampled piano sound. Both export the entire selected staff once with current corrections, tempo, and transposition. MIDI is rendered by the receiving player's instrument; WAV is stereo 44.1 kHz, 16-bit PCM. Retain the piano attribution when distributing rendered audio.

The on-screen keyboard displays a central range (`C3–B5`); the local instrument contains all 88 piano keys, `A0–C8`. Pitches beyond this sample range use correctly pitched resampling of the nearest key. Very long held notes decay naturally rather than repeating an artificial sustain loop.

PDF navigation retains each page's note corrections, selected staff, original detection and manual tempo. Only three full-page PNG previews are cached; returning to an evicted preview renders its image without rerunning recognition or losing edits. **Stop scan** pauses remaining requests, **Scan remaining** resumes queued pages, and **Retry page** retries a failed page explicitly. A local recognition call already in progress may finish after Stop, but its late response cannot change the stopped or replacement document. Long PDFs have a page-number jump control. Closing/reloading the tab discards document state. See [document state](docs/document-state.md) and [PDF API contracts](docs/pdf-api.md).

Ordinary 4/4 passages start at **72 quarter-note BPM**, with a suggested 60–80 range; sixteenth-note passages start at **56**, with a 48–60 range. Ordinary 6/8 starts at **48 dotted-quarter BPM**, with a 40–56 range; sixteenths start at **40**, with a 36–44 range. Faster subdivisions scale the suggestion further. These are adjustable practice choices, not inferred printed markings or an examination standard. One steady tempo applies to the whole staff. See [the tempo policy, beat conversions and limits](docs/tempo.md) and the [BPM preset verification report](docs/bpm-presets-report.html).

Recognized note labels preserve written sharps, flats, naturals and octave spelling. Edited pitches and keyboard labels follow the selected key; transposed playback labels follow the transposed key. For example, A major uses G♯, B♭ major uses E♭, and uncommon signatures retain E♯, B♯, C♭ and F♭ where appropriate. Audio pitches remain MIDI numbers; see [notation naming rules](docs/note-names.md).

### 02 · Four-Part Writing (SATB)

1. Pick one of the 5 curated AP exercises (two **Figured Bass / FRQ 5**, two **Roman Numerals / FRQ 6**, and a **Free SATB Sandbox**), load its starter, sample student draft, or model solution, or configure your own key, mode, meter, prompt mode, and chord count.
2. Or upload a grand-staff worksheet image/PDF (drag/drop, file picker, or `Ctrl+V`; multi-page PDFs include a page switcher). `POST /api/theory/analyze-worksheet` detects paired treble/bass staves and separates printed engraving from colored pen strokes. Drag markers vertically or click staff lines directly on the **Worksheet Image** to correct pitches, enter Roman numerals and figures in the on-image pills, or toggle to the **Engraved Staff** view at any time.
3. Edit Soprano, Alto, Tenor, and Bass notes via the interactive SVG grand staff, voice selector pills, pitch/accidental/step controls, or chord grid (with optional **Unlock given voices**).
4. Click **Grade Four-Part Writing** (`POST /api/theory/grade/four-part`) for an AP-aligned 25-point / 100-point rubric across **Harmonic accuracy**, **Doubling**, **Range and spacing**, **Voice leading**, and **Tendency tones**, plus closing cadence detection (`PAC`, `IAC`, `HC`, `DC`, `PC`) and red-ink error arcs/halos on both the engraved grand staff and worksheet image.
5. Each issue card provides **Hear isolated voices**, **Hear in context**, **Compare before/after** A/B playback (when a clean local repair exists), focus highlighting on the staff, and one-click **Apply Fix**.
6. Play back the full chorale with the **SATB Voice Mixer** (individual S/A/T/B Solo and Mute, All / Outer S+B / Inner A+T presets, optional **Roll Chords** arpeggiation, loop, and BPM) and export multi-channel SATB MIDI (channels 0–3) or stereo WAV.

### 03 · Harmonize Melody (FRQ 7)

1. Choose one of the 3 curated two-phrase FRQ 7 melodies (C major 4/4, G major 3/4, E minor 4/4), send a scanned melody from Tab `01` via **Harmonize in AP Theory**, or upload a multi-system melody harmonization worksheet image/PDF.
2. On uploaded worksheets with printed opening bass measures and handwritten student work, staff2audio automatically sets **Start grading from beat** (`grade_from_onset`) and draws a **Grade starts here** divider on the worksheet image so printed opening measures provide approach context without being penalized. Switch between **Edit Bass** and **Edit Melody** to refine detected notes directly on the image, or toggle to **Engraved Staff**.
3. Compose the bass line on the grand staff and assign harmonies with the AP Roman numeral chips (`I`, `ii6`, `V7`, `Cad6/4`, `V7/V`, etc.) or slot grid — or click **Auto-Harmonize / Suggest** (`POST /api/theory/harmonize/suggest`) to generate a functional baseline harmonization and bass line.
4. Click **Grade Harmonization** (`POST /api/theory/grade/melody`) for an AP FRQ 7 9-point / 100-point rubric across **Harmonic Progression & Syntax**, **Bass Line & Counterpoint**, and **Cadences & Melody Fit**, including per-note non-chord tone tags (`CT`, `PT`, `NT`, `SUS`, `APP`, `ET`, `ANT`, `CLASH`), phrase cadence checks, one-click fixes, and optional **Show auto-realized Alto & Tenor** ghost notes on the grand staff.
5. Listen in **Melody Only**, **Soprano + Bass**, or **Full 4-Part SATB** mode, run **A/B Compare: Yours vs. Suggested** in a single transport, and download MIDI or WAV. See [AP Music Theory Studio & Worksheet OMR](docs/theory-studio.md) for API and grading details.

## Recognition, theory scope, and limits

The local OpenCV engine (`staff2audio/omr.py`) detects five-line staff geometry and uses the included Bravura notation font for clef, accidental, notehead, rest, and meter matching. It models treble/bass clefs, key signatures from seven flats through seven sharps, ledger positions, simple accidentals, common/compound meter, ordinary note values, dots, beams, and basic rests. It exposes warnings and event confidence so uncertain detection can be reviewed. Meter is descriptive; durations and audio scheduling use quarter-note beats.

Use a level, high-contrast image with complete staff lines and enough resolution to distinguish symbols. PNG, JPEG, WebP, TIFF, and unencrypted PDFs are decoded locally; only one raster image frame is used. PDF pages are rasterized individually, image EXIF orientation is respected, and transparency is composited onto white. Input files are limited to 25 MiB, raster images to 30 megapixels, and the processed long edge to 2,600 pixels.

In **Score to Piano**, handwriting, skewed/noisy phone photos, dense engravings, chords/polyphony, multiple voices on one staff, cross-staff notation, complex tuplets, ties, repeats, pedal/dynamics/articulation, and expressive performance are outside the reliable target. Phrase slurs are ignored; ties need manual consolidation in the editor. A detected key signature identifies the conventional major/minor pair; the tool does not infer tonal mode or musical intent. Blank or incomplete staves may be rejected. Detection can miss symbols or assign the wrong pitch/rhythm even when confidence appears high. The original demo and synthetic tests establish specific tested cases, not accuracy on arbitrary published scores.

In **Grand-Staff Worksheet OMR** (`staff2audio/grand_staff_omr.py`), paired treble/bass grand staves are recognized in `four_part` and `melody` modes. Colored handwritten/digital pen strokes are separated from neutral printed engraving via HSV saturation/chroma and parsed with heuristic stem/beam/head geometry (black or gray handwriting mixes with printed ink and is not reliably separated). **Roman numerals and figured bass symbols are not OCR'd** and must be entered or verified manually before grading; low-confidence and missing voices are flagged on the worksheet canvas for review.

In **AP Music Theory grading** (`staff2audio/theory/`), rules implement standard common-practice AP conventions (ranges, spacing, doubling, voice leading, tendency tones, cadential 6/4, applied dominants, non-chord tones, and cadences) with deterministic local repair heuristics. JSON theory requests are bounded to 256 KiB and 256 rows per list. Grading is an instructional practice check rather than an official examination rubric.

Transport accepts up to 20,000 events and 30 minutes per score at the selected tempo. WAV export is limited to 10 minutes to bound local memory use; use MIDI for longer excerpts. Browsers may suspend Web Audio in background/locked mobile sessions. Playback uses a two-second scheduling window and recovers score position after a late timer, but cannot force a browser to keep an audio device active.

## Privacy and local boundaries

Score processing, worksheet recognition, and AP theory grading all run in the local Python process, and the browser requests the piano recordings from the same local server. There are no cloud uploads, telemetry, remote fonts, analytics, or runtime CDN calls. The application does not intentionally save uploaded scores, worksheets, recognized notes, or previews in the project. Closing/reloading the tab discards session corrections and theory drafts; explicitly downloaded WAV/MIDI files remain wherever your browser saves them. Local server access logs can contain request paths and timing.

Responses request no-store caching and include a restrictive Content Security Policy. The server accepts local hostnames and rejects foreign Origin headers. These checks support its loopback deployment; it has no user accounts, authentication, TLS, or public-hosting hardening. Do not expose it through `0.0.0.0`, a reverse proxy, or a public tunnel without a separate deployment/security design. Operating-system/browser memory, swap, crash reporting, and browser-managed downloads remain outside the application's storage controls.

## Architecture

| Component | Responsibility |
| --- | --- |
| `run.py`, `staff2audio/gui.py` | Source/frozen launcher, reserved loopback socket, background Uvicorn server, native `pywebview` GUI window and Save File bridge |
| `staff2audio.spec`, `tools/build_desktop.py`, `.github/workflows/desktop.yml` | Self-contained executables, bundled dependencies/assets/licenses, native CI smoke checks and tagged releases |
| `app.py` | FastAPI local HTTP service, request/file/JSON bounds, raster/PDF decoding, serial recognition, in-memory preview responses, AP theory routes |
| `staff2audio/omr.py` | Deterministic monophonic staff/symbol recognition and confidence/warnings |
| `staff2audio/grand_staff_omr.py` | Grand-staff worksheet OMR separating printed engraving and colored pen ink into editable coordinates for SATB and melody worksheets |
| `staff2audio/music.py` | Clef-relative diatonic pitch, key accidental maps, MIDI/note naming |
| `staff2audio/theory/` | AP Music Theory engine: spelled pitch/intervals/keys (`pitch.py`), Roman numerals & figured bass (`chords.py`), SATB grading & local repairs (`four_part.py`), FRQ 7 melody grading, SATB realization & beam-search harmonization (`melody_harmonizer.py`), curated exercises (`exercises.py`) |
| `static/index.html`, `style.css`, `app.js` | Responsive three-tab browser workspace, Score to Piano flow, staff selection, editable review, transport/download UI |
| `static/theory-ui.js` | Four-Part Writing (`02`) and Harmonize Melody (`03`) UI controller, worksheet uploads, OMR-to-Harmonizer bridge, grading reports, one-click fixes |
| `static/grand-staff.js` | Pure engraving layout engine and interactive SVG grand staff renderer (click-to-place, 2nd-interval offsets, accidentals, ghost inner voices, error arcs) |
| `static/worksheet-canvas.js` | Pure image-staff geometry and on-image SVG worksheet annotation canvas (drag/click pitch edits, Roman/figure pills, `grade_from_onset` divider, red-ink overlays, playhead) |
| `static/piano.js`, `static/theory-audio.js` | Web Audio sampled voices, polyphonic transport scheduling, SATB voice mixer/arpeggiation/A-B comparisons, offline WAV rendering, single- & multi-channel MIDI encoding |
| `static/tempo.js`, `static/note-names.js` | Sight-singing pace suggestions, beat-unit conversion, written/contextual pitch labels |
| `static/document.js`, `static/importer.js` | Per-page edits/statuses, bounded preview cache, sequential recognition and cancellation |
| `static/audio/` | 88 bundled FluidR3 acoustic-grand recordings and notices |
| `tools/generate_fixtures.py` | Original synthetic notation/demo generation |
| `tests/` | Python OMR, grand-staff worksheet OMR, AP theory grading, decoder/API, launcher & archive tests; Node unit tests for audio, engraving, worksheet geometry, tempo, naming & document state; Playwright real-browser suites |

There is no frontend build step. API payloads and ownership boundaries are described in [the integration contract](docs/contract.md); AP Music Theory grading and worksheet OMR contracts are documented in [AP Music Theory Studio & Worksheet OMR](docs/theory-studio.md); piano scheduling and export semantics are described in [audio documentation](docs/audio.md).

Local HTTP routes exposed by `app.py`:
- Score to Piano & utility: `GET /api/health`, `GET /api/demo`, `POST /api/inspect`, `POST /api/preview`, `POST /api/analyze` (multipart `file` and optional one-based `page`).
- AP Music Theory Studio: `GET /api/theory/exercises`, `POST /api/theory/grade/four-part`, `POST /api/theory/grade/melody`, `POST /api/theory/harmonize/suggest`, and `POST /api/theory/analyze-worksheet` (multipart `file`, optional one-based `page`, and `mode`: `four_part` or `melody`).

Recognition and grading run in memory; the server does not persist score identifiers or provide a cloud API.

## Development and checks

Install the development dependencies into the same virtual environment:

```powershell
.venv\Scripts\python.exe -m pip install -r requirements-dev.txt
.venv\Scripts\python.exe -m pytest -q
node --test tests/*.test.mjs
node --check static/app.js
```

Node 22 or newer (24 recommended) is used for JavaScript tests and the optional sample-bundling maintenance tool; `npm test` is an alias for `node --test tests/*.test.mjs`. The application itself does not require Node.

- **Python tests (`pytest`)**: `tests/test_omr.py`, `tests/test_api.py`, `tests/test_grand_staff_omr.py`, `tests/test_theory_four_part.py`, `tests/test_theory_melody_and_api.py`, `tests/test_launcher.py`, and `tests/test_desktop_archive.py`. OMR and grand-staff tests verify real OpenCV/Bravura recognition on original synthetic fixtures; API tests replace the monophonic recognizer with lightweight deterministic output for HTTP/file/privacy boundary cases while exercising the theory and worksheet endpoints directly.
- **Node unit tests (`tests/*.test.mjs`)**: `audio.test.mjs`, `theory-audio.test.mjs`, `document.test.mjs`, `importer.test.mjs`, `note-names.test.mjs`, `score.test.mjs`, `tempo.test.mjs`, `grand-staff.test.mjs`, and `worksheet-canvas.test.mjs`. Audio tests use a fake audio clock and validate MIDI/WAV bytes; additionally verify real MP3 decoding, sound, downloads, and desktop/mobile layouts in a browser after UI/audio changes. A passing synthetic suite does not prove recognition quality on an unseen score or worksheet.
- **Real-browser Playwright regressions (`npm run test:browser`)**: Run `npm ci`, `npx playwright install chromium`, then `npm run test:browser` (which runs both `tests/bpm-presets.browser.mjs` and `tests/theory.browser.mjs`, or run either file directly with `node --test tests/theory.browser.mjs` / `node --test tests/bpm-presets.browser.mjs`).
  - `tests/bpm-presets.browser.mjs` starts and stops its own loopback server, exercises the included synthetic example and a generated two-page PDF, checks actual MIDI/WAV downloads and active playback, and verifies five viewport widths.
  - `tests/theory.browser.mjs` exercises Four-Part SATB grading, audio demo controls, one-click fixes to 100/100, voice mixer & multi-channel SATB MIDI export, FRQ 7 melody grading, ghost Alto/Tenor display, Auto-Harmonize / Suggest, the Tab `01` → Tab `03` OMR bridge, Four-Part and two-system Melody worksheet uploads with on-image annotation & red-ink grading, and desktop/mobile overflow checks.
  - Browser tests use `.venv\Scripts\python.exe` on Windows when present, or `python`; set `STAFF2AUDIO_PYTHON` to select another local interpreter. Set `STAFF2AUDIO_BROWSER_CHANNEL=msedge` to use an installed Edge browser instead of bundled Chromium. The previous `PRIMA_*` test environment variables remain supported as aliases. The `.github/workflows/check.yml` workflow runs the full Python, Node, and Chromium suites in CI.

Create the original demo fixture with `.venv\Scripts\python.exe -m tools.generate_fixtures` (writes `tmp/demo-score.png`). Rebuild the included audio bundle, only when intentionally maintaining assets, with `node tools/audio-bundle.mjs`. That tool downloads the pinned upstream revision, checks SHA-256, and extracts literal MP3 strings without executing downloaded code. Normal playback never runs it or fetches its upstream URL.

## Verification report

The [app rename report](docs/rename-report.html) records the change to **staff2audio**, including desktop/mobile screenshots and verification. Earlier reports retain the Prima branding used when their evidence was captured.

Portable executable packaging has its own [self-contained verification report](docs/desktop-report.html)
and [inspectable evidence](docs/desktop-verification.json), including installation before/after,
actual packaged checks, archive measurements, CI status and platform limits.

The [standalone HTML report](docs/implementation-report.html) embeds desktop/mobile screenshots, a rendered piano example, test results, issue/PR links, independent review scores and remaining limits. The separate reviewer rated all eight documented dimensions above 9.5/10, with a minimum of 9.6; see [the assessment and its evidence limits](docs/final-review.json). The ratings apply to the clean printed monophonic scope and are not a transcription-accuracy percentage. The supplied private PDF and extracted score data are excluded from Git and the report.

The subsequent tempo and key-aware naming refinement has its own [independent assessment](docs/tempo-review.md), also above 9.5 in every dimension. The original recognition review is retained as baseline evidence.

Automatic all-page PDF recognition and retained page corrections have a separate [multipage assessment](docs/multipage-review.md), with all eight dimensions above 9.5 (59 Python and 122 JavaScript checks at that milestone; subsequent AP Music Theory Studio and worksheet OMR tests are listed under [Development and checks](#development-and-checks)).

## Licenses and attribution

The application is distributed under **GNU AGPL version 3**; see [LICENSE](LICENSE). PDF support uses [PyMuPDF](https://pymupdf.readthedocs.io/en/latest/about.html#license-and-copyright), which is offered under AGPL or a commercial license. Its AGPL obligations matter when modifying, distributing, or serving a derivative application; retaining the package name or a notice alone does not replace those obligations. Review the actual licenses for your intended distribution.

The bundled piano recordings are FluidR3 GM Acoustic Grand Piano by Frank Wen, rendered/distributed by Benjamin Gleitzman. The distributor identifies them as CC BY 3.0 US; original Fluid and MIDI.js distribution notices are also retained. See [complete piano attribution and source revision](static/audio/ATTRIBUTION.md). The Bravura music font has its own SIL Open Font License notice in `staff2audio/assets`. Original generated practice melodies/fixtures are included for testing and demonstration. Third-party dependencies remain under their respective licenses.
