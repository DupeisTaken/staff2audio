// AP Music Theory Melodic (FRQ 1-2) & Harmonic (FRQ 3-4) Dictation controller.
// Shares PianoPlayer via TheoryAudioController and SVG staff engraving via grand-staff.js.
import {
  renderGrandStaff,
  renderSingleStaff,
  highlightActiveNotes,
  highlightIssue,
  parsePitchDisplay,
} from "./grand-staff.js";
import {
  TheoryAudioController,
  buildSatbEvents,
  SATB_VOICES,
} from "./theory-audio.js";
import {
  formatDisplayPitch,
  formatKeyLabel,
  keySignatureFromTonicMode,
  normalizeAsciiPitch,
  nudgePitch,
  setPitchAccidental,
} from "./theory-ui.js";
import { pitchName } from "./note-names.js";
import { MicDictationListener } from "./mic-listener.js";

const AP_NUMERAL_CHIPS_MAJOR = [
  "I", "I6", "ii", "ii6", "iii", "IV", "IV6", "V", "V6", "V6/5", "V7", "vi", "vii°6", "Cad6/4", "V6/5/V",
];
const AP_NUMERAL_CHIPS_MINOR = [
  "i", "i6", "ii°6", "III", "iv", "iv6", "V", "V6", "V6/5", "V7", "VI", "vii°6", "Cad6/4", "V6/5/V",
];

const clamp = (value, low, high) => Math.min(high, Math.max(low, value));

function escapeHtml(text) {
  return String(text ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function durationLabel(dur) {
  const value = Number(dur);
  if (Math.abs(value - 0.5) < 0.05) return "⅛";
  if (Math.abs(value - 1) < 0.05) return "¼";
  if (Math.abs(value - 1.5) < 0.05) return "¼.";
  if (Math.abs(value - 2) < 0.05) return "½";
  if (Math.abs(value - 3) < 0.05) return "½.";
  if (Math.abs(value - 4) < 0.05) return "1";
  return `${value}b`;
}

function recomputeMelodyOnsets(notes) {
  let cursor = 0;
  return notes.map((note) => {
    const dur = Number.isFinite(Number(note.duration)) && Number(note.duration) > 0 ? Number(note.duration) : 1;
    const next = { ...note, onset: Number(cursor.toFixed(4)), duration: Number(dur.toFixed(4)) };
    cursor += dur;
    return next;
  });
}

function melodyToAudioEvents(notes, prefix = "mel") {
  const out = [];
  let cursor = 0;
  (Array.isArray(notes) ? notes : []).forEach((note, idx) => {
    const dur = Number.isFinite(Number(note?.duration)) && Number(note.duration) > 0 ? Number(note.duration) : 1;
    const onset = Number.isFinite(Number(note?.onset)) && Number(note.onset) >= 0 ? Number(note.onset) : cursor;
    cursor = Math.max(cursor, onset + dur);
    const parsed = parsePitchDisplay(note?.pitch ?? note?.spell);
    if (!parsed) return;
    out.push({
      id: `${prefix}-${idx}`,
      midi: parsed.midi,
      onset,
      duration: dur,
      voice: "S",
      chordIndex: idx,
      gain: 0.78,
    });
  });
  return out;
}

function chordsToAudioInput(chords) {
  return (Array.isArray(chords) ? chords : []).map((chord, idx) => {
    const voices = {};
    const src = chord?.voices && typeof chord.voices === "object" ? chord.voices : {};
    const candidates = {
      S: src.S ?? chord?.soprano ?? null,
      A: src.A ?? null,
      T: src.T ?? null,
      B: src.B ?? chord?.bass ?? null,
    };
    for (const v of SATB_VOICES) {
      const parsed = parsePitchDisplay(candidates[v]);
      if (parsed) {
        voices[v] = { id: `note-${idx}-${v}`, midi: parsed.midi };
      }
    }
    return {
      onset: Number.isFinite(Number(chord?.onset)) ? Number(chord.onset) : idx * 2,
      duration: Number.isFinite(Number(chord?.duration)) && Number(chord.duration) > 0 ? Number(chord.duration) : 2,
      voices,
    };
  });
}

/**
 * Initialize the Dictation workspace inside the AP Music Theory Studio.
 */
export function initDictationStudio({
  player,
  toast = () => {},
  onBeforePlay = () => {},
} = {}) {
  const $ = (id) => document.getElementById(id);

  const state = {
    kind: "melodic", // "melodic" | "harmonic"
    catalog: { melodic: [], harmonic: [] },
    generated: { melodic: [], harmonic: [] },
    exercise: null,
    // Melodic student state
    studentMelody: [],
    selectedMelIndex: 0,
    activeDuration: 1,
    // Harmonic student state
    studentChords: [],
    selectedHarmChord: 1,
    activeHarmVoice: "S",
    // Protocol & review state
    hearings: 0,
    includeCadence: true,
    examMode: false,
    auditionInput: true,
    harmFocus: "satb", // "satb" | "outer" | "S" | "B"
    revealed: false,
    showAnswerOverlay: false,
    grade: null,
    focusedIssueId: null,
    busy: false,
    highlightDraftOnPlay: false,
    // Microphone listening & auto-check state
    micListening: false,
    micAutoCheck: true,
    micHarmMode: "harmonic-chord", // "harmonic-chord" | "harmonic-voice"
    micCapturedCount: 0,
    micPendingIdentifies: 0,
  };

  const controller = new TheoryAudioController({
    player,
    tempo: 78,
    onActiveEvents: (events) => {
      if (!state.highlightDraftOnPlay) return;
      if (state.kind === "melodic") {
        highlightActiveNotes($("dictMelSvg"), events);
      } else {
        highlightActiveNotes($("dictHarmSvg"), events);
      }
    },
    onPhaseChange: (phase) => {
      updatePhaseText(phase);
    },
    onState: (status) => {
      updateTransportUI(status);
      if (status === "stopped") {
        state.highlightDraftOnPlay = false;
        highlightActiveNotes($("dictMelSvg"), []);
        highlightActiveNotes($("dictHarmSvg"), []);
        setPhaseText("Ready");
      }
    },
  });

  function setPhaseText(text) {
    const pill = $("dictPhasePill");
    if (pill) pill.textContent = text;
  }

  function updatePhaseText(phase) {
    const labels = {
      cadence: "Establishing key…",
      dictation: "Listening to prompt…",
      before: "A · Original prompt",
      after: "B · Your dictation",
      draft: "Playing your draft…",
      tonic: "Tonic cadence…",
      answer: "Playing answer…",
    };
    setPhaseText(labels[phase] || "Playing…");
  }

  function setNotice(message, tone = "info") {
    const el = $("dictNotice");
    if (!el) return;
    if (!message) {
      el.hidden = true;
      el.textContent = "";
      return;
    }
    el.hidden = false;
    el.className = `notice${tone === "error" ? " error" : ""}`;
    el.textContent = message;
  }

  function stopPlayback() {
    stopMic({ autoCheck: false });
    state.highlightDraftOnPlay = false;
    if (controller.state !== "stopped") controller.stop();
    highlightActiveNotes($("dictMelSvg"), []);
    highlightActiveNotes($("dictHarmSvg"), []);
    updateTransportUI("stopped");
    setPhaseText("Ready");
  }

  // -------------------------------------------------------------------------
  // Microphone Listener & Auto-Check Engine
  // -------------------------------------------------------------------------
  function setMicReadout(text) {
    const el = $("dictMicLiveReadout");
    if (el) el.textContent = text;
  }

  function updateMicUI() {
    const btn = $("dictMicButton");
    const label = $("dictMicLabel");
    if (btn) {
      btn.classList.toggle("is-listening", state.micListening);
      btn.setAttribute("aria-pressed", String(state.micListening));
      btn.disabled = !state.exercise || (state.busy && !state.micListening);
    }
    if (label) {
      label.textContent = state.micListening ? "Stop Mic" : "Listen with Mic";
    }
    const harmWrap = $("dictMicHarmModeWrap");
    if (harmWrap) harmWrap.hidden = state.kind !== "harmonic";
    $("dictMicHarmMode")?.querySelectorAll("button").forEach((b) => {
      const active = b.dataset.micMode === state.micHarmMode;
      b.classList.toggle("active", active);
      b.setAttribute("aria-pressed", String(active));
    });
    if (!state.micListening) {
      const fill = $("dictMicLevelFill");
      if (fill) fill.style.width = "0%";
    }
  }

  function spellDetectedMidi(midi) {
    return normalizeAsciiPitch(pitchName(midi, currentKeySignature())) || "C4";
  }

  function scheduleAutoCheckAfterMic() {
    if (!state.micAutoCheck || state.micCapturedCount <= 0) return;
    const waitAndGrade = () => {
      if (state.micPendingIdentifies > 0) {
        globalThis.setTimeout(waitAndGrade, 40);
        return;
      }
      gradeDictation();
    };
    waitAndGrade();
  }

  function handleMicMelodicNote(note) {
    const ex = state.exercise;
    if (!ex) return;
    const spell = spellDetectedMidi(note.midi);

    if (ex.kind === "harmonic") {
      // Active-voice harmonic dictation via mic
      const targetIdx = state.studentChords[state.selectedHarmChord]?.given
        ? state.studentChords.findIndex((c) => !c.given)
        : state.selectedHarmChord;
      if (targetIdx < 0 || targetIdx >= state.studentChords.length) return;
      const slot = state.studentChords[targetIdx];
      const field = state.activeHarmVoice === "B" ? "bass" : "soprano";
      slot[field] = spell;
      state.micCapturedCount += 1;
      state.grade = null;
      setMicReadout(`Captured Chord ${targetIdx + 1} ${field}: ${formatDisplayPitch(spell)}`);

      const nextIdx = state.studentChords.findIndex((c, i) => i > targetIdx && !c.given);
      if (nextIdx >= 0) {
        state.selectedHarmChord = nextIdx;
        renderAll();
      } else {
        renderAll();
        if (state.micAutoCheck) {
          stopMic({ autoCheck: true, flush: false });
        }
      }
      return;
    }

    // Melodic dictation via mic
    const givenCount = Math.max(0, Number(ex.given_count ?? 1));
    if (state.micCapturedCount === 0 && state.studentMelody.length === givenCount && givenCount > 0) {
      const firstGivenMidi = parsePitchDisplay(state.studentMelody[0]?.pitch)?.midi;
      if (firstGivenMidi !== undefined && firstGivenMidi === note.midi) {
        state.micCapturedCount += 1;
        setMicReadout(`Anchored on starting note ${formatDisplayPitch(spell)} — keep going!`);
        return;
      }
    }

    const totalTarget = Number(ex.total_beats) || 16;
    const usedBeats = state.studentMelody.reduce((s, n) => s + (Number(n.duration) || 0), 0);
    const remaining = Math.max(0.5, totalTarget - usedBeats);
    const duration = usedBeats < totalTarget - 0.05
      ? Math.min(note.beats || 1, remaining >= 0.5 ? remaining : note.beats || 1)
      : (note.beats || 1);

    state.studentMelody.push({
      onset: usedBeats,
      duration,
      pitch: spell,
      given: false,
    });
    state.studentMelody = recomputeMelodyOnsets(state.studentMelody);
    state.selectedMelIndex = state.studentMelody.length - 1;
    state.micCapturedCount += 1;
    state.grade = null;

    const newTotal = state.studentMelody.reduce((s, n) => s + (Number(n.duration) || 0), 0);
    setMicReadout(`Captured ${formatDisplayPitch(spell)} (${durationLabel(duration)}) · ${Number(newTotal.toFixed(2))}/${totalTarget} beats`);
    renderAll();

    if (newTotal >= totalTarget - 0.05 && state.micAutoCheck) {
      stopMic({ autoCheck: true, flush: false });
    }
  }

  function handleMicHarmonicChord(chord) {
    const ex = state.exercise;
    if (!ex || ex.kind !== "harmonic") return;
    let targetIdx = state.selectedHarmChord;
    if (targetIdx < 0 || targetIdx >= state.studentChords.length || state.studentChords[targetIdx].given) {
      targetIdx = state.studentChords.findIndex((c) => !c.given);
    }
    if (targetIdx < 0) return;

    const slot = state.studentChords[targetIdx];
    const sopranoSpell = spellDetectedMidi(chord.sopranoMidi);
    const bassSpell = spellDetectedMidi(chord.bassMidi);
    slot.soprano = sopranoSpell;
    slot.bass = bassSpell;
    state.micCapturedCount += 1;
    state.grade = null;
    setMicReadout(`Chord ${targetIdx + 1}: S ${formatDisplayPitch(sopranoSpell)}, B ${formatDisplayPitch(bassSpell)} — analyzing…`);

    const nextIdx = state.studentChords.findIndex((c, i) => i > targetIdx && !c.given);
    const isLastChord = nextIdx < 0;
    if (!isLastChord) {
      state.selectedHarmChord = nextIdx;
    }
    renderAll();

    state.micPendingIdentifies += 1;
    fetch("/api/theory/dictation/identify-chord", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        key_tonic: ex.key_tonic,
        mode: ex.mode,
        midis: chord.midis,
      }),
    })
      .then((res) => (res.ok ? res.json() : null))
      .then((identified) => {
        if (!identified || state.exercise !== ex) return;
        if (identified.soprano) slot.soprano = identified.soprano;
        if (identified.bass) slot.bass = identified.bass;
        if (identified.roman) slot.roman = identified.roman;
        setMicReadout(
          `Chord ${targetIdx + 1}: ${identified.roman || "?"} (S ${formatDisplayPitch(slot.soprano)}, B ${formatDisplayPitch(slot.bass)})`,
        );
        renderAll();
      })
      .catch(() => {})
      .finally(() => {
        state.micPendingIdentifies = Math.max(0, state.micPendingIdentifies - 1);
      });

    if (isLastChord && state.micAutoCheck) {
      stopMic({ autoCheck: true, flush: false });
    }
  }

  const micListener = new MicDictationListener({
    onLevel: (level) => {
      const fill = $("dictMicLevelFill");
      if (fill) fill.style.width = `${Math.round(clamp(level, 0, 1) * 100)}%`;
    },
    onLiveDetection: (det) => {
      if (!state.micListening) return;
      if (det.kind === "pitch" && Number.isInteger(det.midi) && det.confidence >= 0.65) {
        const spell = spellDetectedMidi(det.midi);
        const cents = det.cents >= 0 ? `+${det.cents}¢` : `${det.cents}¢`;
        setMicReadout(`Hearing ${formatDisplayPitch(spell)} (${cents})`);
      } else if (det.kind === "chord" && det.midis?.length >= 2) {
        const s = formatDisplayPitch(spellDetectedMidi(det.sopranoMidi));
        const b = formatDisplayPitch(spellDetectedMidi(det.bassMidi));
        setMicReadout(`Hearing chord · S ${s} / B ${b}`);
      }
    },
    onMelodicNote: (note) => handleMicMelodicNote(note),
    onHarmonicChord: (chord) => handleMicHarmonicChord(chord),
    onStateChange: (status) => {
      state.micListening = status === "listening";
      updateMicUI();
      setPhaseText(state.micListening ? "Mic listening…" : "Ready");
    },
    onError: (err) => {
      state.micListening = false;
      updateMicUI();
      setNotice(err.message || "Microphone error.", "error");
    },
  });

  async function startMic() {
    if (!state.exercise) return;
    if (controller.state !== "stopped") {
      controller.stop();
      updateTransportUI("stopped");
    }
    onBeforePlay();
    setNotice("");
    state.micCapturedCount = 0;
    const mode = state.kind === "melodic" ? "melodic" : state.micHarmMode;
    try {
      await micListener.start({ mode, bpm: currentTempo() });
      setMicReadout(
        state.kind === "melodic"
          ? "Listening… sing or play melody notes"
          : mode === "harmonic-chord"
            ? `Listening… play Chord ${state.selectedHarmChord + 1} on piano`
            : `Listening… sing or play ${state.activeHarmVoice === "B" ? "Bass" : "Soprano"} for Chord ${state.selectedHarmChord + 1}`,
      );
    } catch {
      // Error surfaced via onError handler.
    }
  }

  function stopMic({ autoCheck = false, flush = true } = {}) {
    const wasListening = state.micListening || micListener.listening;
    micListener.stop({ flush });
    state.micListening = false;
    updateMicUI();
    if (wasListening && autoCheck && state.micAutoCheck && state.micCapturedCount > 0) {
      setMicReadout("Captured — auto-checking your answers…");
      scheduleAutoCheckAfterMic();
    } else if (wasListening) {
      setMicReadout(
        state.micCapturedCount > 0
          ? `Mic stopped · captured ${state.micCapturedCount} ${state.kind === "melodic" ? "note(s)" : "chord(s)"}`
          : "Sing or play into your mic — notes appear live",
      );
    }
  }

  function allExercises(kind = state.kind) {
    return [...(state.generated[kind] || []), ...(state.catalog[kind] || [])];
  }

  function currentKeySignature() {
    if (!state.exercise) return 0;
    if (Number.isInteger(state.exercise.key_signature)) return state.exercise.key_signature;
    return keySignatureFromTonicMode(state.exercise.key_tonic, state.exercise.mode);
  }

  function givenHarmIndices() {
    const raw = state.exercise?.given_indices;
    return new Set(Array.isArray(raw) ? raw : [0]);
  }

  function populateExerciseSelect() {
    const select = $("dictExerciseSelect");
    if (!select) return;
    const list = allExercises(state.kind);
    select.replaceChildren(
      ...list.map((ex) => {
        const prefix = ex.generated ? "✦ " : "";
        const opt = new Option(`${prefix}${ex.title}`, ex.id);
        return opt;
      }),
    );
    if (state.exercise && list.some((ex) => ex.id === state.exercise.id)) {
      select.value = state.exercise.id;
    }
  }

  function syncKindVisibility() {
    const isMelodic = state.kind === "melodic";
    $("dictMelEditor").hidden = !isMelodic;
    $("dictHarmEditor").hidden = isMelodic;
    $("dictGenMeterWrap").hidden = !isMelodic;
    $("dictGenClefWrap").hidden = !isMelodic;
    $("dictGenLengthWrap").hidden = isMelodic;
    $("dictHarmFocusWrap").hidden = isMelodic || state.examMode;
    updateMicUI();

    $("dictKindSwitch")?.querySelectorAll("button").forEach((btn) => {
      const active = btn.dataset.dictKind === state.kind;
      btn.classList.toggle("active", active);
      btn.setAttribute("aria-pressed", String(active));
    });
  }

  function resetStudentDraft() {
    const ex = state.exercise;
    if (!ex) return;
    state.grade = null;
    state.focusedIssueId = null;
    state.revealed = false;
    state.showAnswerOverlay = false;

    if (ex.kind === "melodic") {
      const givenCount = Math.max(0, Number(ex.given_count ?? 1));
      const givenNotes = (ex.melody || []).slice(0, givenCount).map((n) => ({
        onset: n.onset,
        duration: n.duration,
        pitch: normalizeAsciiPitch(n.pitch) || n.pitch,
        given: true,
      }));
      state.studentMelody = recomputeMelodyOnsets(givenNotes);
      state.selectedMelIndex = Math.max(0, state.studentMelody.length - 1);
    } else {
      const given = givenHarmIndices();
      state.studentChords = (ex.chords || []).map((chord, idx) => ({
        onset: chord.onset ?? idx * 2,
        duration: chord.duration ?? 2,
        given: given.has(idx),
        soprano: given.has(idx) ? (normalizeAsciiPitch(chord.voices?.S) || chord.voices?.S || null) : null,
        bass: given.has(idx) ? (normalizeAsciiPitch(chord.voices?.B) || chord.voices?.B || null) : null,
        roman: given.has(idx) ? (chord.roman || "") : "",
      }));
      const firstEditable = state.studentChords.findIndex((c) => !c.given);
      state.selectedHarmChord = firstEditable >= 0 ? firstEditable : 0;
      state.activeHarmVoice = "S";
    }
  }

  function loadExercise(exercise) {
    if (!exercise) return;
    stopPlayback();
    state.exercise = exercise;
    state.hearings = 0;
    const tempoInput = $("dictTempo");
    if (tempoInput && Number.isFinite(Number(exercise.tempo))) {
      tempoInput.value = String(exercise.tempo);
      controller.setTempo(Number(exercise.tempo));
    }
    resetStudentDraft();
    setNotice("");
    populateExerciseSelect();
    renderAll();
  }

  function selectExerciseById(id) {
    const found = allExercises(state.kind).find((ex) => ex.id === id) || allExercises(state.kind)[0];
    if (found) loadExercise(found);
  }

  function switchKind(nextKind) {
    if (nextKind !== "melodic" && nextKind !== "harmonic") return;
    if (state.kind === nextKind && state.exercise) return;
    stopPlayback();
    state.kind = nextKind;
    syncKindVisibility();
    populateExerciseSelect();
    const first = allExercises(nextKind)[0];
    if (first) loadExercise(first);
    else renderAll();
  }

  function updateHeaderAndMeta() {
    const ex = state.exercise;
    if (!ex) return;
    const isMel = ex.kind === "melodic";
    $("dictEyebrow").textContent = isMel ? "MELODIC DICTATION · FRQ 1–2" : "HARMONIC DICTATION · FRQ 3–4";
    $("dictTitle").textContent = ex.title || (isMel ? "Melodic Dictation" : "Harmonic Dictation");
    $("dictInstructions").textContent = ex.instructions || "";
    $("dictMetaKey").textContent = formatKeyLabel(ex.key_tonic, ex.mode);
    $("dictMetaScope").textContent = isMel
      ? `${ex.time_signature} · ${ex.clef === "bass" ? "Bass Clef" : "Treble Clef"}`
      : `${(ex.chords || []).length} Chords · SATB`;

    // Progress pill
    if (isMel) {
      const enteredBeats = state.studentMelody.reduce((sum, n) => sum + (Number(n.duration) || 0), 0);
      const total = Number(ex.total_beats) || 16;
      $("dictProgressPill").textContent = `${Number(enteredBeats.toFixed(2))} / ${Number(total.toFixed(2))} beats · ${state.studentMelody.length} notes`;
    } else {
      const editable = state.studentChords.filter((c) => !c.given);
      const completed = editable.filter((c) => c.soprano && c.bass && c.roman.trim()).length;
      $("dictProgressPill").textContent = `${completed} / ${editable.length} chords filled`;
    }

    // Hearings badge & Exam Mode limit
    const limit = Number(ex.allowed_playings) || (isMel ? 3 : 4);
    const remaining = Math.max(0, limit - state.hearings);
    $("dictHearingsText").textContent = state.examMode
      ? `Hearings left: ${remaining} / ${limit}`
      : `Hearings: ${state.hearings} (Practice)`;

    const canRevealOverlay = Boolean(state.grade || state.revealed);
    const overlayToggle = $("dictShowAnswerToggle");
    if (overlayToggle) {
      overlayToggle.disabled = !canRevealOverlay;
      overlayToggle.checked = canRevealOverlay && state.showAnswerOverlay;
    }
    const compareBtn = $("dictCompareButton");
    if (compareBtn) {
      compareBtn.disabled = !canRevealOverlay || state.busy;
    }
  }

  function updateTransportUI(status = controller.state) {
    const playing = status === "playing";
    const ex = state.exercise;
    const limit = Number(ex?.allowed_playings) || (state.kind === "melodic" ? 3 : 4);
    const lockedOut = state.examMode && !state.revealed && !state.grade && state.hearings >= limit;

    const listenBtn = $("dictListenButton");
    if (listenBtn) {
      listenBtn.disabled = !ex || state.busy || (lockedOut && !playing);
      $("dictListenIcon").textContent = playing ? "■" : "▶";
      $("dictListenLabel").textContent = playing ? "Stop" : "Listen to Prompt";
    }
    const stopBtn = $("dictStopButton");
    if (stopBtn) stopBtn.disabled = !playing;
    const tonicBtn = $("dictTonicButton");
    if (tonicBtn) tonicBtn.disabled = !ex || state.busy;
    const draftBtn = $("dictPlayDraftButton");
    if (draftBtn) draftBtn.disabled = !ex || state.busy;
  }

  // -------------------------------------------------------------------------
  // Melodic Staff & Controls Rendering
  // -------------------------------------------------------------------------
  function renderMelodicStaff() {
    const svg = $("dictMelSvg");
    const ex = state.exercise;
    if (!svg || !ex || ex.kind !== "melodic") return;

    const statusByStudentIdx = new Map();
    if (state.grade?.comparisons) {
      for (const comp of state.grade.comparisons) {
        if (Number.isInteger(comp.student_index)) {
          statusByStudentIdx.set(comp.student_index, comp.status);
        }
      }
    }

    const notes = state.studentMelody.map((n, idx) => ({
      id: `melody-${idx}`,
      onset: n.onset,
      duration: n.duration,
      pitch: n.pitch,
      given: Boolean(n.given),
      status: statusByStudentIdx.get(idx) || null,
    }));

    const ghostNotes = (state.showAnswerOverlay && (state.revealed || state.grade))
      ? (ex.melody || []).map((n, idx) => ({
        id: `ghost-ans-${idx}`,
        onset: n.onset,
        duration: n.duration,
        pitch: n.pitch,
      }))
      : [];

    const issues = (state.grade?.issues || [])
      .filter((iss) => Number.isInteger(iss.note_index))
      .map((iss, idx) => ({
        id: `dict-issue-${idx}`,
        issueIndex: idx,
        code: iss.rule_id,
        severity: iss.severity || "error",
        message: iss.message,
        explicitNoteIds: [`melody-${iss.note_index}`],
      }));

    renderSingleStaff(svg, {
      title: ex.title,
      clef: ex.clef || "treble",
      keySignature: currentKeySignature(),
      timeSignature: ex.time_signature || "4/4",
      totalBeats: ex.total_beats || 16,
      notes,
      ghostNotes,
      issues,
      selection: Number.isInteger(state.selectedMelIndex) ? { noteIndex: state.selectedMelIndex } : null,
    }, {
      editable: true,
      onSelectNote: ({ noteIndex, midi }) => {
        state.selectedMelIndex = noteIndex;
        const sel = state.studentMelody[noteIndex];
        if (sel && !sel.given) {
          state.activeDuration = sel.duration;
          syncDurationButtons();
        }
        if (state.auditionInput && Number.isFinite(midi)) {
          controller.auditionChord([midi], { duration: 0.55 });
        }
        renderMelodicStaff();
        renderMelodicStrip();
      },
      onStaffClick: ({ isAppend, noteIndex, spell, midi }) => {
        if (!spell) return;
        if (isAppend) {
          const maxBeats = (Number(ex.total_beats) || 16) + 4;
          const usedBeats = state.studentMelody.reduce((s, n) => s + (Number(n.duration) || 0), 0);
          if (usedBeats >= maxBeats) {
            toast("You have already exceeded the exercise length. Delete or shorten a note first.");
            return;
          }
          state.studentMelody.push({
            onset: usedBeats,
            duration: state.activeDuration,
            pitch: spell,
            given: false,
          });
          state.studentMelody = recomputeMelodyOnsets(state.studentMelody);
          state.selectedMelIndex = state.studentMelody.length - 1;
        } else if (Number.isInteger(noteIndex) && state.studentMelody[noteIndex]) {
          if (state.studentMelody[noteIndex].given) {
            toast("The starting note is given as your pitch anchor.");
            return;
          }
          state.studentMelody[noteIndex] = { ...state.studentMelody[noteIndex], pitch: spell };
          state.selectedMelIndex = noteIndex;
        }
        state.grade = null;
        if (state.auditionInput && Number.isFinite(midi)) {
          controller.auditionChord([midi], { duration: 0.55 });
        }
        renderAll();
      },
    });

    if (state.focusedIssueId) {
      highlightIssue(svg, state.focusedIssueId);
    }
  }

  function renderMelodicStrip() {
    const strip = $("dictMelStrip");
    if (!strip) return;
    if (!state.studentMelody.length) {
      strip.innerHTML = `<span class="muted">Click on the staff above to place your first note.</span>`;
      return;
    }
    strip.innerHTML = state.studentMelody.map((note, idx) => {
      const selected = idx === state.selectedMelIndex;
      const givenCls = note.given ? " is-given" : "";
      const selCls = selected ? " is-selected" : "";
      return `<button type="button" class="dict-note-chip${givenCls}${selCls}" data-mel-idx="${idx}">
        <span class="dict-chip-num">${idx + 1}</span>
        <strong>${escapeHtml(formatDisplayPitch(note.pitch))}</strong>
        <small>${escapeHtml(durationLabel(note.duration))}</small>
      </button>`;
    }).join("");

    strip.querySelectorAll("[data-mel-idx]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const idx = Number(btn.dataset.melIdx);
        state.selectedMelIndex = idx;
        const note = state.studentMelody[idx];
        if (note && !note.given) {
          state.activeDuration = note.duration;
          syncDurationButtons();
        }
        const parsed = parsePitchDisplay(note?.pitch);
        if (state.auditionInput && parsed) {
          controller.auditionChord([parsed.midi], { duration: 0.55 });
        }
        renderMelodicStaff();
        renderMelodicStrip();
      });
    });
  }

  function syncDurationButtons() {
    $("dictDurPalette")?.querySelectorAll("button").forEach((btn) => {
      const active = Math.abs(Number(btn.dataset.dur) - state.activeDuration) < 0.01;
      btn.classList.toggle("active", active);
      btn.setAttribute("aria-pressed", String(active));
    });
  }

  // -------------------------------------------------------------------------
  // Harmonic Staff & Controls Rendering
  // -------------------------------------------------------------------------
  function renderHarmonicStaff() {
    const svg = $("dictHarmSvg");
    const ex = state.exercise;
    if (!svg || !ex || ex.kind !== "harmonic") return;

    const chords = state.studentChords.map((slot) => ({
      onset: slot.onset,
      duration: slot.duration,
      roman: slot.roman || "",
      voices: {
        S: slot.soprano ? { spell: slot.soprano, given: slot.given } : null,
        A: null,
        T: null,
        B: slot.bass ? { spell: slot.bass, given: slot.given } : null,
      },
    }));

    const ghostChords = (state.showAnswerOverlay && (state.revealed || state.grade))
      ? (ex.chords || []).map((c) => ({ voices: c.voices }))
      : null;

    const issues = (state.grade?.issues || []).map((iss, idx) => ({
      id: `dict-issue-${idx}`,
      issueIndex: idx,
      code: iss.rule_id,
      severity: iss.severity || "error",
      message: iss.message,
      chordIndices: Number.isInteger(iss.chord_index) ? [iss.chord_index] : [],
      voices: Array.isArray(iss.voices) ? iss.voices : [],
    }));

    renderGrandStaff(svg, {
      mode: "four-part",
      title: ex.title,
      keySignature: currentKeySignature(),
      timeSignature: ex.time_signature || "4/4",
      chords,
      ghostChords,
      issues,
      selection: { chordIndex: state.selectedHarmChord, voice: state.activeHarmVoice },
    }, {
      editable: true,
      onSelectNote: ({ chordIndex, voice, midi }) => {
        if (voice === "S" || voice === "B") {
          state.selectedHarmChord = chordIndex;
          state.activeHarmVoice = voice;
          syncHarmVoiceButtons();
          if (state.auditionInput && Number.isFinite(midi)) {
            controller.auditionChord([midi], { duration: 0.6 });
          }
          renderHarmonicStaff();
          renderHarmonicSlotGrid();
        }
      },
      onStaffClick: ({ chordIndex, staff, spell, midi }) => {
        const slot = state.studentChords[chordIndex];
        if (!slot || !spell) return;
        if (slot.given) {
          toast("Chord 1 is given as the opening anchor.");
          return;
        }
        const voice = staff === "bass" ? "B" : "S";
        if (voice === "S") slot.soprano = spell;
        else slot.bass = spell;
        state.selectedHarmChord = chordIndex;
        state.activeHarmVoice = voice;
        state.grade = null;
        syncHarmVoiceButtons();
        if (state.auditionInput && Number.isFinite(midi)) {
          controller.auditionChord([midi], { duration: 0.6 });
        }
        renderAll();
      },
    });

    if (state.focusedIssueId) {
      highlightIssue(svg, state.focusedIssueId);
    }
  }

  function syncHarmVoiceButtons() {
    $("dictHarmVoiceSwitch")?.querySelectorAll("button").forEach((btn) => {
      const active = btn.dataset.voice === state.activeHarmVoice;
      btn.classList.toggle("active", active);
      btn.setAttribute("aria-pressed", String(active));
    });
  }

  function renderHarmonicChips() {
    const wrap = $("dictHarmNumeralChips");
    if (!wrap || !state.exercise || state.exercise.kind !== "harmonic") return;
    const chips = state.exercise.mode === "minor" ? AP_NUMERAL_CHIPS_MINOR : AP_NUMERAL_CHIPS_MAJOR;
    wrap.innerHTML = `<span class="chips-label">Quick Roman Numerals (Chord ${state.selectedHarmChord + 1}):</span>` +
      chips.map((sym) => `<button type="button" class="numeral-chip" data-rn="${escapeHtml(sym)}">${escapeHtml(sym)}</button>`).join("");
    wrap.querySelectorAll("[data-rn]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const slot = state.studentChords[state.selectedHarmChord];
        if (!slot) return;
        if (slot.given) {
          toast("Chord 1 is given.");
          return;
        }
        slot.roman = btn.dataset.rn;
        state.grade = null;
        renderAll();
      });
    });
  }

  function renderHarmonicSlotGrid() {
    const grid = $("dictHarmSlotGrid");
    if (!grid || !state.exercise || state.exercise.kind !== "harmonic") return;
    const resultsByIdx = new Map((state.grade?.chord_results || []).map((r) => [r.chord_index, r]));

    grid.innerHTML = state.studentChords.map((slot, idx) => {
      const isSelected = idx === state.selectedHarmChord;
      const res = resultsByIdx.get(idx);
      const badgeClass = (status) => {
        if (!status || status === "given") return "";
        if (status === "exact") return " status-ok";
        if (status === "enharmonic" || status === "wrong_inversion" || status === "octave") return " status-warn";
        return " status-err";
      };
      return `<div class="harm-slot dict-harm-slot${isSelected ? " selected" : ""}${slot.given ? " is-given" : ""}" data-harm-slot="${idx}">
        <div class="slot-head">
          <strong>Chord ${idx + 1}</strong>
          ${slot.given ? `<span class="dict-given-tag">Given</span>` : ""}
        </div>
        <div class="dict-slot-pitches">
          <span class="dict-voice-pill${badgeClass(res?.soprano_status)}">S: ${escapeHtml(slot.soprano ? formatDisplayPitch(slot.soprano) : "—")}</span>
          <span class="dict-voice-pill${badgeClass(res?.bass_status)}">B: ${escapeHtml(slot.bass ? formatDisplayPitch(slot.bass) : "—")}</span>
        </div>
        <label class="slot-rn-label">
          <input
            type="text"
            class="slot-rn-input${badgeClass(res?.roman_status)}"
            data-harm-rn="${idx}"
            value="${escapeHtml(slot.roman)}"
            placeholder="e.g. ii6"
            aria-label="Roman numeral for chord ${idx + 1}"
            ${slot.given ? "readonly" : ""}
          />
        </label>
      </div>`;
    }).join("");

    grid.querySelectorAll("[data-harm-slot]").forEach((card) => {
      card.addEventListener("click", () => {
        const idx = Number(card.dataset.harmSlot);
        if (idx !== state.selectedHarmChord) {
          state.selectedHarmChord = idx;
          renderHarmonicStaff();
          renderHarmonicChips();
          renderHarmonicSlotGrid();
        }
      });
    });

    grid.querySelectorAll("[data-harm-rn]").forEach((input) => {
      input.addEventListener("focus", () => {
        const idx = Number(input.dataset.harmRn);
        if (idx !== state.selectedHarmChord) {
          state.selectedHarmChord = idx;
          renderHarmonicChips();
        }
      });
      input.addEventListener("input", () => {
        const idx = Number(input.dataset.harmRn);
        const slot = state.studentChords[idx];
        if (!slot || slot.given) return;
        slot.roman = input.value;
        state.grade = null;
        renderHarmonicStaff();
        updateHeaderAndMeta();
      });
    });
  }

  // -------------------------------------------------------------------------
  // Results & Answer Panel
  // -------------------------------------------------------------------------
  function renderResults() {
    const panel = $("dictResults");
    const ex = state.exercise;
    if (!panel || !ex) return;

    if (!state.grade && !state.revealed) {
      panel.innerHTML = `
        <div class="dict-empty-results">
          <p class="eyebrow">READY TO CHECK</p>
          <h3>Listen to the prompt, notate on the staff, then click <em>Check Dictation</em>.</h3>
          <p class="muted">
            ${ex.kind === "melodic"
              ? "Melodic dictation is scored on both pitch spelling (60%) and rhythmic placement (40%) with a measure-by-measure breakdown."
              : "Harmonic dictation is scored equally across Soprano, Bass, and Roman numeral analysis, just like AP Music Theory FRQ 3–4."}
          </p>
        </div>`;
      return;
    }

    if (state.revealed && !state.grade) {
      const answerSummary = ex.kind === "melodic"
        ? (ex.melody || []).map((n) => `${formatDisplayPitch(n.pitch)} (${durationLabel(n.duration)})`).join(" · ")
        : (ex.chords || []).map((c, i) => `<strong>${i + 1}. ${escapeHtml(c.roman)}</strong> (S:${escapeHtml(formatDisplayPitch(c.voices.S))}, B:${escapeHtml(formatDisplayPitch(c.voices.B))})`).join(" &nbsp;·&nbsp; ");

      panel.innerHTML = `
        <div class="grade-header">
          <div>
            <p class="eyebrow">ANSWER REVEALED</p>
            <h3>${escapeHtml(ex.title)}</h3>
          </div>
          <div class="dict-result-actions">
            <button id="dictPlayAnswerBtn" class="secondary-button small" type="button">▶ Play Answer</button>
          </div>
        </div>
        <p class="dict-answer-line">${answerSummary}</p>`;
      $("dictPlayAnswerBtn")?.addEventListener("click", () => playAnswerAudio());
      return;
    }

    const g = state.grade;
    const scoreTone = g.score >= 85 ? "good" : g.score >= 60 ? "warn" : "bad";

    let subScoreHtml = "";
    let breakdownHtml = "";

    if (g.kind === "melodic") {
      subScoreHtml = `
        <div class="dict-subscores">
          <div class="dict-subscore"><span>Pitch Accuracy</span><strong>${g.pitch_score}%</strong><small>${g.exact_pitch_hits}/${g.graded_notes} notes</small></div>
          <div class="dict-subscore"><span>Rhythm Accuracy</span><strong>${g.rhythm_score}%</strong><small>${g.exact_rhythm_hits}/${g.graded_notes} aligned</small></div>
          <div class="dict-subscore"><span>AP Estimate</span><strong>${g.ap_points} / ${g.ap_max}</strong><small>FRQ 1–2 scale</small></div>
        </div>`;

      breakdownHtml = `
        <div class="dict-measure-row">
          ${(g.measures || []).map((m) => `
            <div class="dict-measure-card status-${m.status}">
              <small>Measure ${m.measure}</small>
              <strong>${m.perfect}/${m.total}</strong>
              <span>Pitch ${m.pitch_hits}/${m.total} · Rhythm ${m.rhythm_hits}/${m.total}</span>
            </div>
          `).join("")}
        </div>`;
    } else {
      subScoreHtml = `
        <div class="dict-subscores">
          <div class="dict-subscore"><span>Soprano</span><strong>${g.soprano_score}%</strong></div>
          <div class="dict-subscore"><span>Bass</span><strong>${g.bass_score}%</strong></div>
          <div class="dict-subscore"><span>Roman Numerals</span><strong>${g.roman_score}%</strong></div>
          <div class="dict-subscore"><span>AP Estimate</span><strong>${g.ap_points} / ${g.ap_max}</strong><small>FRQ 3–4 scale</small></div>
        </div>`;

      breakdownHtml = `
        <div class="dict-chord-table-wrap">
          <table class="dict-chord-table">
            <thead>
              <tr><th>Chord</th><th>Soprano (Yours → Answer)</th><th>Bass (Yours → Answer)</th><th>Roman (Yours → Answer)</th></tr>
            </thead>
            <tbody>
              ${(g.chord_results || []).map((row) => {
                const cell = (yours, exp, status) => {
                  if (status === "given") return `<td class="cell-given">${escapeHtml(exp)} <small>(given)</small></td>`;
                  if (status === "exact") return `<td class="cell-ok">${escapeHtml(yours)} ✓</td>`;
                  return `<td class="${status === "enharmonic" || status === "wrong_inversion" || status === "octave" ? "cell-warn" : "cell-err"}">${escapeHtml(yours)} → <strong>${escapeHtml(exp)}</strong></td>`;
                };
                return `<tr>
                  <td>#${row.chord_index + 1}</td>
                  ${cell(row.student.soprano_display, row.expected.soprano_display, row.soprano_status)}
                  ${cell(row.student.bass_display, row.expected.bass_display, row.bass_status)}
                  ${cell(row.student.roman, row.expected.roman, row.roman_status)}
                </tr>`;
              }).join("")}
            </tbody>
          </table>
        </div>`;
    }

    const issuesHtml = g.issues?.length
      ? `<div class="issues-list">
          ${g.issues.map((iss, idx) => `
            <article class="issue-card severity-${iss.severity || "error"}">
              <div class="issue-card-head">
                <span class="issue-severity">${escapeHtml((iss.severity || "error").toUpperCase())}</span>
                <button type="button" class="quiet small issue-focus-btn" data-dict-focus="dict-issue-${idx}">Locate on Staff</button>
              </div>
              <p class="issue-msg">${escapeHtml(iss.message)}</p>
              ${iss.suggestion ? `<p class="issue-suggestion">${escapeHtml(iss.suggestion)}</p>` : ""}
            </article>
          `).join("")}
        </div>`
      : `<div class="issues-clean"><strong>Perfect dictation!</strong> Every graded pitch${g.kind === "melodic" ? " and rhythm" : ", bass note, and Roman numeral"} matches the answer.</div>`;

    panel.innerHTML = `
      <div class="grade-header">
        <div class="grade-score-wrap tone-${scoreTone}">
          <span class="grade-score-num">${g.score}</span>
          <span class="grade-score-max">/ 100</span>
        </div>
        <div class="grade-summary-col">
          <p class="eyebrow">DICTATION REPORT</p>
          <p class="grade-summary-text">${escapeHtml(g.summary)}</p>
        </div>
        <div class="dict-result-actions">
          <button id="dictPlayAnswerBtn" class="secondary-button small" type="button">▶ Play Answer</button>
        </div>
      </div>
      ${subScoreHtml}
      ${breakdownHtml}
      ${issuesHtml}`;

    $("dictPlayAnswerBtn")?.addEventListener("click", () => playAnswerAudio());
    panel.querySelectorAll("[data-dict-focus]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.focusedIssueId = btn.dataset.dictFocus;
        const svg = state.kind === "melodic" ? $("dictMelSvg") : $("dictHarmSvg");
        highlightIssue(svg, state.focusedIssueId);
      });
    });
  }

  function renderAll() {
    syncKindVisibility();
    syncDurationButtons();
    syncHarmVoiceButtons();
    updateHeaderAndMeta();
    updateTransportUI();
    if (state.kind === "melodic") {
      renderMelodicStaff();
      renderMelodicStrip();
    } else {
      renderHarmonicStaff();
      renderHarmonicChips();
      renderHarmonicSlotGrid();
    }
    renderResults();
  }

  // -------------------------------------------------------------------------
  // Audio Actions
  // -------------------------------------------------------------------------
  function getPromptAudioEvents() {
    const ex = state.exercise;
    if (!ex) return [];
    if (ex.kind === "melodic") {
      return melodyToAudioEvents(ex.melody, "prompt-mel");
    }
    const satbInput = chordsToAudioInput(ex.chords);
    const focus = state.examMode ? "satb" : state.harmFocus;
    if (focus === "outer") {
      return buildSatbEvents(satbInput, { mutedVoices: ["A", "T"] });
    }
    if (focus === "S" || focus === "B") {
      return buildSatbEvents(satbInput, { soloVoice: focus });
    }
    return buildSatbEvents(satbInput);
  }

  function getDraftAudioEvents() {
    const ex = state.exercise;
    if (!ex) return [];
    if (ex.kind === "melodic") {
      return melodyToAudioEvents(state.studentMelody, "melody");
    }
    return buildSatbEvents(chordsToAudioInput(state.studentChords));
  }

  function currentTempo() {
    return clamp(Number($("dictTempo")?.value) || state.exercise?.tempo || 78, 48, 144);
  }

  async function listenToPrompt() {
    if (!state.exercise) return;
    stopMic({ autoCheck: false });
    if (controller.state === "playing") {
      stopPlayback();
      return;
    }
    const limit = Number(state.exercise.allowed_playings) || (state.kind === "melodic" ? 3 : 4);
    if (state.examMode && !state.revealed && !state.grade && state.hearings >= limit) {
      toast("Hearing limit reached in AP Exam Mode. Check your dictation or turn off Exam Mode for unlimited hearings.");
      return;
    }
    onBeforePlay();
    state.hearings += 1;
    state.highlightDraftOnPlay = false;
    updateHeaderAndMeta();
    const promptEvents = getPromptAudioEvents();
    const cadence = state.includeCadence ? chordsToAudioInput(state.exercise.tonic_cadence) : null;
    try {
      await controller.playDictationPrompt(promptEvents, {
        tonicCadence: cadence,
        includeCadence: state.includeCadence,
        gapBeats: 1.5,
        tempo: currentTempo(),
      });
    } catch (error) {
      toast(error.message || "Could not start piano playback.");
    }
  }

  async function playTonicReference() {
    if (!state.exercise) return;
    stopMic({ autoCheck: false });
    onBeforePlay();
    state.highlightDraftOnPlay = false;
    const cadence = chordsToAudioInput(state.exercise.tonic_cadence);
    if (!cadence.length) return;
    try {
      await controller.playEvents(buildSatbEvents(cadence), {
        tempo: currentTempo(),
        mode: "tonic",
        phase: "tonic",
      });
    } catch (error) {
      toast(error.message || "Could not play tonic cadence.");
    }
  }

  async function playStudentDraft() {
    stopMic({ autoCheck: false });
    const events = getDraftAudioEvents();
    if (!events.length) {
      toast("Enter at least one note before playing your draft.");
      return;
    }
    onBeforePlay();
    state.highlightDraftOnPlay = true;
    try {
      await controller.playEvents(events, {
        tempo: currentTempo(),
        mode: "draft",
        phase: "draft",
      });
    } catch (error) {
      toast(error.message || "Could not play your draft.");
    }
  }

  async function playAnswerAudio() {
    const ex = state.exercise;
    if (!ex) return;
    stopMic({ autoCheck: false });
    onBeforePlay();
    state.highlightDraftOnPlay = false;
    const events = ex.kind === "melodic"
      ? melodyToAudioEvents(ex.melody, "ans-mel")
      : buildSatbEvents(chordsToAudioInput(ex.chords));
    try {
      await controller.playEvents(events, {
        tempo: currentTempo(),
        mode: "answer",
        phase: "answer",
      });
    } catch (error) {
      toast(error.message || "Could not play answer.");
    }
  }

  async function playComparePromptVsDraft() {
    if (!state.exercise) return;
    stopMic({ autoCheck: false });
    const promptEvents = getPromptAudioEvents();
    const draftEvents = getDraftAudioEvents();
    if (!draftEvents.length) {
      toast("Enter notes in your dictation to compare against the prompt.");
      return;
    }
    onBeforePlay();
    state.highlightDraftOnPlay = false;
    try {
      await controller.playBeforeAfterComparison(
        { beforeEvents: promptEvents, afterEvents: draftEvents, gapBeats: 2 },
        currentTempo(),
      );
    } catch (error) {
      toast(error.message || "Could not play A/B comparison.");
    }
  }

  // -------------------------------------------------------------------------
  // Backend API Actions (Generate & Grade)
  // -------------------------------------------------------------------------
  async function generateNewExercise() {
    if (state.busy) return;
    state.busy = true;
    updateTransportUI();
    setNotice("Generating new dictation exercise…");
    try {
      const payload = state.kind === "melodic"
        ? {
          kind: "melodic",
          key_tonic: $("dictGenTonic").value,
          mode: $("dictGenMode").value,
          difficulty: $("dictGenDifficulty").value,
          time_signature: $("dictGenMeter").value,
          clef: $("dictGenClef").value,
          bars: 4,
        }
        : {
          kind: "harmonic",
          key_tonic: $("dictGenTonic").value,
          mode: $("dictGenMode").value,
          difficulty: $("dictGenDifficulty").value,
          length: Number($("dictGenLength").value) || 6,
        };
      const res = await fetch("/api/theory/dictation/generate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || "Could not generate dictation exercise.");
      state.generated[state.kind].unshift(data);
      state.busy = false;
      loadExercise(data);
      setNotice(`Generated "${data.title}". Click Listen to Prompt when ready.`);
    } catch (error) {
      setNotice(error.message || "Could not generate exercise.", "error");
    } finally {
      state.busy = false;
      updateHeaderAndMeta();
      updateTransportUI();
    }
  }

  async function gradeDictation() {
    const ex = state.exercise;
    if (!ex || state.busy) return;
    stopMic({ autoCheck: false, flush: false });
    state.busy = true;
    updateTransportUI();
    setNotice("Checking your dictation…");
    try {
      const endpoint = ex.kind === "melodic"
        ? "/api/theory/dictation/grade/melodic"
        : "/api/theory/dictation/grade/harmonic";
      const body = ex.kind === "melodic"
        ? {
          exercise_id: ex.generated ? undefined : ex.id,
          key_tonic: ex.key_tonic,
          mode: ex.mode,
          time_signature: ex.time_signature,
          given_count: ex.given_count ?? 1,
          target_melody: ex.melody,
          student_melody: state.studentMelody.map(({ onset, duration, pitch }) => ({ onset, duration, pitch })),
        }
        : {
          exercise_id: ex.generated ? undefined : ex.id,
          key_tonic: ex.key_tonic,
          mode: ex.mode,
          given_indices: ex.given_indices ?? [0],
          target_chords: ex.chords,
          student_chords: state.studentChords.map(({ soprano, bass, roman }) => ({ soprano, bass, roman })),
        };

      const res = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || "Could not grade dictation.");
      state.grade = data;
      state.focusedIssueId = null;
      state.showAnswerOverlay = true;
      state.busy = false;
      setNotice("");
      renderAll();
    } catch (error) {
      setNotice(error.message || "Could not grade dictation.", "error");
    } finally {
      state.busy = false;
      updateHeaderAndMeta();
      updateTransportUI();
    }
  }

  // -------------------------------------------------------------------------
  // Event Wiring
  // -------------------------------------------------------------------------
  $("dictKindMelodic")?.addEventListener("click", () => switchKind("melodic"));
  $("dictKindHarmonic")?.addEventListener("click", () => switchKind("harmonic"));
  $("dictExerciseSelect")?.addEventListener("change", (e) => selectExerciseById(e.target.value));
  $("dictGenerateButton")?.addEventListener("click", () => generateNewExercise());

  $("dictCadenceToggle")?.addEventListener("change", (e) => {
    state.includeCadence = e.target.checked;
  });
  $("dictExamModeToggle")?.addEventListener("change", (e) => {
    state.examMode = e.target.checked;
    syncKindVisibility();
    updateHeaderAndMeta();
    updateTransportUI();
  });
  $("dictAuditionToggle")?.addEventListener("change", (e) => {
    state.auditionInput = e.target.checked;
  });
  $("dictHarmFocus")?.querySelectorAll("button").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.harmFocus = btn.dataset.focus || "satb";
      $("dictHarmFocus").querySelectorAll("button").forEach((b) => {
        const active = b.dataset.focus === state.harmFocus;
        b.classList.toggle("active", active);
        b.setAttribute("aria-pressed", String(active));
      });
    });
  });

  $("dictListenButton")?.addEventListener("click", () => listenToPrompt());
  $("dictStopButton")?.addEventListener("click", () => stopPlayback());
  $("dictTonicButton")?.addEventListener("click", () => playTonicReference());
  $("dictPlayDraftButton")?.addEventListener("click", () => playStudentDraft());
  $("dictCompareButton")?.addEventListener("click", () => playComparePromptVsDraft());
  $("dictTempo")?.addEventListener("change", (e) => {
    const bpm = clamp(Number(e.target.value) || 78, 48, 144);
    e.target.value = String(bpm);
    controller.setTempo(bpm);
  });

  $("dictGradeButton")?.addEventListener("click", () => gradeDictation());
  $("dictRevealButton")?.addEventListener("click", () => {
    state.revealed = true;
    state.showAnswerOverlay = true;
    renderAll();
  });
  $("dictShowAnswerToggle")?.addEventListener("change", (e) => {
    state.showAnswerOverlay = e.target.checked;
    renderAll();
  });

  // Melodic editing buttons
  $("dictDurPalette")?.querySelectorAll("button").forEach((btn) => {
    btn.addEventListener("click", () => {
      const dur = Number(btn.dataset.dur);
      if (!Number.isFinite(dur) || dur <= 0) return;
      state.activeDuration = dur;
      syncDurationButtons();
      const sel = state.studentMelody[state.selectedMelIndex];
      if (sel && !sel.given) {
        sel.duration = dur;
        state.studentMelody = recomputeMelodyOnsets(state.studentMelody);
        state.grade = null;
        renderAll();
      }
    });
  });

  $("dictMelAccButtons")?.querySelectorAll("button").forEach((btn) => {
    btn.addEventListener("click", () => {
      const sel = state.studentMelody[state.selectedMelIndex];
      if (!sel || sel.given) {
        toast("Select one of your entered notes to change its accidental.");
        return;
      }
      const next = setPitchAccidental(sel.pitch, Number(btn.dataset.acc));
      if (!next) return;
      sel.pitch = next;
      state.grade = null;
      const parsed = parsePitchDisplay(next);
      if (state.auditionInput && parsed) controller.auditionChord([parsed.midi], { duration: 0.5 });
      renderAll();
    });
  });

  const nudgeMelodicSelected = (diatonic) => {
    const sel = state.studentMelody[state.selectedMelIndex];
    if (!sel || sel.given) {
      toast("Select one of your entered notes to adjust its pitch.");
      return;
    }
    const next = nudgePitch(sel.pitch, { diatonic, keySignature: currentKeySignature() });
    if (!next) return;
    sel.pitch = next;
    state.grade = null;
    const parsed = parsePitchDisplay(next);
    if (state.auditionInput && parsed) controller.auditionChord([parsed.midi], { duration: 0.5 });
    renderAll();
  };
  $("dictMelUp")?.addEventListener("click", () => nudgeMelodicSelected(1));
  $("dictMelDown")?.addEventListener("click", () => nudgeMelodicSelected(-1));
  $("dictMelDelete")?.addEventListener("click", () => {
    const sel = state.studentMelody[state.selectedMelIndex];
    if (!sel || sel.given) {
      toast("The given starting note cannot be deleted.");
      return;
    }
    state.studentMelody.splice(state.selectedMelIndex, 1);
    state.studentMelody = recomputeMelodyOnsets(state.studentMelody);
    state.selectedMelIndex = Math.max(0, Math.min(state.selectedMelIndex, state.studentMelody.length - 1));
    state.grade = null;
    renderAll();
  });
  $("dictMelReset")?.addEventListener("click", () => {
    resetStudentDraft();
    renderAll();
  });

  // Harmonic editing buttons
  $("dictHarmVoiceSwitch")?.querySelectorAll("button").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.activeHarmVoice = btn.dataset.voice === "B" ? "B" : "S";
      syncHarmVoiceButtons();
      renderHarmonicStaff();
    });
  });

  $("dictHarmAccButtons")?.querySelectorAll("button").forEach((btn) => {
    btn.addEventListener("click", () => {
      const slot = state.studentChords[state.selectedHarmChord];
      if (!slot || slot.given) {
        toast("Select a non-given chord to adjust accidentals.");
        return;
      }
      const field = state.activeHarmVoice === "B" ? "bass" : "soprano";
      if (!slot[field]) {
        toast(`Place a ${field} note on Chord ${state.selectedHarmChord + 1} first.`);
        return;
      }
      const next = setPitchAccidental(slot[field], Number(btn.dataset.acc));
      if (!next) return;
      slot[field] = next;
      state.grade = null;
      const parsed = parsePitchDisplay(next);
      if (state.auditionInput && parsed) controller.auditionChord([parsed.midi], { duration: 0.55 });
      renderAll();
    });
  });

  const nudgeHarmonicSelected = (diatonic) => {
    const slot = state.studentChords[state.selectedHarmChord];
    if (!slot || slot.given) {
      toast("Select a non-given chord to nudge pitches.");
      return;
    }
    const field = state.activeHarmVoice === "B" ? "bass" : "soprano";
    if (!slot[field]) {
      toast(`Click the staff to place a ${field} note on Chord ${state.selectedHarmChord + 1} first.`);
      return;
    }
    const next = nudgePitch(slot[field], { diatonic, keySignature: currentKeySignature() });
    if (!next) return;
    slot[field] = next;
    state.grade = null;
    const parsed = parsePitchDisplay(next);
    if (state.auditionInput && parsed) controller.auditionChord([parsed.midi], { duration: 0.55 });
    renderAll();
  };
  $("dictHarmUp")?.addEventListener("click", () => nudgeHarmonicSelected(1));
  $("dictHarmDown")?.addEventListener("click", () => nudgeHarmonicSelected(-1));
  $("dictHarmReset")?.addEventListener("click", () => {
    resetStudentDraft();
    renderAll();
  });

  // Microphone input & auto-check controls
  $("dictMicButton")?.addEventListener("click", () => {
    if (state.micListening) {
      stopMic({ autoCheck: true, flush: true });
    } else {
      startMic();
    }
  });
  $("dictMicAutoCheckToggle")?.addEventListener("change", (e) => {
    state.micAutoCheck = e.target.checked;
  });
  $("dictMicHarmMode")?.querySelectorAll("button").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.micHarmMode = btn.dataset.micMode === "harmonic-voice" ? "harmonic-voice" : "harmonic-chord";
      updateMicUI();
      if (state.micListening) {
        stopMic({ autoCheck: false, flush: false });
        startMic();
      }
    });
  });

  function setCatalog(dictationCatalog) {
    if (!dictationCatalog || typeof dictationCatalog !== "object") return;
    state.catalog = {
      melodic: Array.isArray(dictationCatalog.melodic) ? dictationCatalog.melodic : [],
      harmonic: Array.isArray(dictationCatalog.harmonic) ? dictationCatalog.harmonic : [],
    };
    populateExerciseSelect();
    if (!state.exercise) {
      const first = allExercises(state.kind)[0];
      if (first) loadExercise(first);
    }
  }

  return {
    setCatalog,
    stopPlayback,
    switchKind,
    renderAll,
    getState: () => state,
  };
}
