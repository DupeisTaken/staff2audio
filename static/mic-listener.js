// Real-time local Web Audio microphone pitch (YIN) & polyphonic chord detector for Dictation.
// Pure DSP primitives are exported for deterministic Node unit testing with zero browser dependencies.

export function frequencyFromMidi(midi) {
  return 440 * Math.pow(2, (Number(midi) - 69) / 12);
}

export function midiFromFrequency(freq) {
  if (!Number.isFinite(freq) || freq <= 0) return null;
  const exactMidi = 69 + 12 * Math.log2(freq / 440);
  const midi = Math.round(exactMidi);
  const cents = Math.round((exactMidi - midi) * 100);
  return { midi, exactMidi, cents };
}

export function computeRms(buffer) {
  if (!buffer || !buffer.length) return 0;
  let sum = 0;
  for (let i = 0; i < buffer.length; i++) {
    const v = buffer[i];
    sum += v * v;
  }
  return Math.sqrt(sum / buffer.length);
}

/**
 * YIN monophonic fundamental frequency estimator (de Cheveigné & Kawahara).
 * Resistant to octave errors on voice, piano, and acoustic instruments.
 */
export function detectPitchYin(buffer, sampleRate = 44100, {
  minFreq = 65,
  maxFreq = 1400,
  threshold = 0.16,
  rmsGate = 0.014,
} = {}) {
  const rms = computeRms(buffer);
  if (!buffer || buffer.length < 512 || !Number.isFinite(sampleRate) || sampleRate <= 0 || rms < rmsGate) {
    return { frequency: null, midi: null, exactMidi: null, cents: 0, confidence: 0, rms };
  }

  const halfLen = Math.floor(buffer.length / 2);
  const minLag = Math.max(2, Math.floor(sampleRate / maxFreq));
  const maxLag = Math.min(halfLen - 2, Math.ceil(sampleRate / minFreq));
  if (maxLag <= minLag) {
    return { frequency: null, midi: null, exactMidi: null, cents: 0, confidence: 0, rms };
  }

  const diff = new Float32Array(maxLag + 1);
  for (let tau = 1; tau <= maxLag; tau++) {
    let sum = 0;
    for (let i = 0; i < halfLen; i++) {
      const delta = buffer[i] - buffer[i + tau];
      sum += delta * delta;
    }
    diff[tau] = sum;
  }

  const cmndf = new Float32Array(maxLag + 1);
  cmndf[0] = 1;
  let runningSum = 0;
  for (let tau = 1; tau <= maxLag; tau++) {
    runningSum += diff[tau];
    cmndf[tau] = runningSum > 0 ? (diff[tau] * tau) / runningSum : 1;
  }

  // First local minimum below threshold, or global minimum if reasonably periodic.
  let bestTau = -1;
  for (let tau = minLag; tau <= maxLag; tau++) {
    if (cmndf[tau] < threshold) {
      while (tau + 1 <= maxLag && cmndf[tau + 1] < cmndf[tau]) {
        tau++;
      }
      bestTau = tau;
      break;
    }
  }
  if (bestTau === -1) {
    let minVal = 0.28;
    for (let tau = minLag; tau <= maxLag; tau++) {
      if (cmndf[tau] < minVal) {
        minVal = cmndf[tau];
        bestTau = tau;
      }
    }
  }
  if (bestTau === -1) {
    return { frequency: null, midi: null, exactMidi: null, cents: 0, confidence: 0, rms };
  }

  // Parabolic interpolation around bestTau for sub-sample frequency accuracy.
  let refinedTau = bestTau;
  if (bestTau > 1 && bestTau < maxLag) {
    const s0 = cmndf[bestTau - 1];
    const s1 = cmndf[bestTau];
    const s2 = cmndf[bestTau + 1];
    const denom = 2 * (2 * s1 - s2 - s0);
    if (Math.abs(denom) > 1e-9) {
      refinedTau = bestTau + (s2 - s0) / denom;
    }
  }

  const frequency = sampleRate / refinedTau;
  if (!Number.isFinite(frequency) || frequency < minFreq * 0.9 || frequency > maxFreq * 1.1) {
    return { frequency: null, midi: null, exactMidi: null, cents: 0, confidence: 0, rms };
  }
  const pitch = midiFromFrequency(frequency);
  const confidence = Number(Math.max(0, Math.min(1, 1 - cmndf[bestTau])).toFixed(3));
  return {
    frequency,
    midi: pitch.midi,
    exactMidi: pitch.exactMidi,
    cents: pitch.cents,
    confidence,
    rms,
  };
}

/**
 * Extract up to `maxNotes` simultaneous MIDI pitches from a linear magnitude spectrum (e.g. from AnalyserNode FFT).
 * Uses harmonic salience scoring + overtone suppression so bass & soprano outer voices resolve accurately.
 */
export function detectChordFromSpectrum(magnitudes, sampleRate = 44100, fftSize = 8192, {
  minMidi = 36,
  maxMidi = 84,
  maxNotes = 4,
  minEnergy = 0.0015,
} = {}) {
  if (!magnitudes || !magnitudes.length || !Number.isFinite(sampleRate) || sampleRate <= 0) {
    return { midis: [], bassMidi: null, sopranoMidi: null, energy: 0 };
  }
  const binHz = sampleRate / fftSize;
  const maxBin = magnitudes.length - 1;

  const peakNearFreq = (freq) => {
    const center = Math.round(freq / binHz);
    if (center < 1 || center > maxBin) return 0;
    const lo = Math.max(1, center - 1);
    const hi = Math.min(maxBin, center + 1);
    let best = 0;
    for (let b = lo; b <= hi; b++) {
      if (magnitudes[b] > best) best = magnitudes[b];
    }
    return best;
  };

  // Compute fundamental energy and harmonic salience for every candidate MIDI pitch.
  const candidates = [];
  let maxScore = 0;
  for (let midi = minMidi; midi <= maxMidi; midi++) {
    const f0 = frequencyFromMidi(midi);
    const e1 = peakNearFreq(f0);
    if (e1 <= 0) continue;
    const e2 = peakNearFreq(f0 * 2);
    const e3 = peakNearFreq(f0 * 3);
    const e4 = peakNearFreq(f0 * 4);
    // Require genuine fundamental presence so missing-fundamental ghosts aren't promoted.
    const score = e1 * (1 + 0.45 * (e2 > e1 * 0.15 ? 1 : 0)) + 0.35 * e2 + 0.2 * e3 + 0.1 * e4;
    if (score > maxScore) maxScore = score;
    candidates.push({ midi, f0, e1, e2, e3, score });
  }

  if (maxScore < minEnergy) {
    return { midis: [], bassMidi: null, sopranoMidi: null, energy: maxScore };
  }

  // Keep local spectral peaks in MIDI space (avoid semitone smearing around a single tone).
  const byMidi = new Map(candidates.map(c => [c.midi, c]));
  const localPeaks = candidates.filter(c => {
    const prev = byMidi.get(c.midi - 1)?.e1 ?? 0;
    const next = byMidi.get(c.midi + 1)?.e1 ?? 0;
    return c.e1 >= prev * 0.95 && c.e1 >= next * 0.95;
  });

  // Sort by salience descending and suppress pure harmonic overtones of stronger lower fundamentals.
  localPeaks.sort((a, b) => b.score - a.score);
  const picked = [];
  const floorScore = maxScore * 0.22;

  for (const cand of localPeaks) {
    if (picked.length >= maxNotes) break;
    if (cand.score < floorScore || cand.e1 < maxScore * 0.12) continue;

    // Check if cand is a 2nd, 3rd, or 4th harmonic overtone (12, 19, 24 semitones above) of an already-picked lower note.
    let suppressed = false;
    for (const lower of picked) {
      const delta = cand.midi - lower.midi;
      if (delta === 12 || delta === 19 || delta === 24) {
        // Keep genuine octave/twelfth doublings if candidate's fundamental is strong relative to lower's fundamental.
        const harmonicRatio = delta === 12 ? 0.52 : delta === 19 ? 0.38 : 0.32;
        if (cand.e1 < lower.e1 * harmonicRatio) {
          suppressed = true;
          break;
        }
      }
    }
    if (!suppressed) picked.push(cand);
  }

  const midis = picked.map(p => p.midi).sort((a, b) => a - b);
  return {
    midis,
    bassMidi: midis.length ? midis[0] : null,
    sopranoMidi: midis.length ? midis[midis.length - 1] : null,
    energy: maxScore,
  };
}

/**
 * Snap a measured duration in seconds to a standard musical beat length at `bpm`.
 */
export function quantizeBeatDuration(durationSec, bpm = 78) {
  const safeBpm = Number.isFinite(Number(bpm)) && Number(bpm) > 0 ? Number(bpm) : 78;
  const rawBeats = Math.max(0.25, (Number(durationSec) * safeBpm) / 60);
  const allowed = [0.5, 1, 1.5, 2, 3, 4];
  let best = allowed[0];
  let bestDist = Infinity;
  for (const val of allowed) {
    const dist = Math.abs(rawBeats - val);
    if (dist < bestDist) {
      bestDist = dist;
      best = val;
    }
  }
  return best;
}

/**
 * Stateful monophonic note stream tracker that debounces pitch jitter, detects repeated-note
 * re-articulations, and emits quantized melodic notes.
 */
export class MelodicStreamTracker {
  constructor({
    bpm = 78,
    minHoldSec = 0.08,
    silenceBreakSec = 0.11,
    reattackRatio = 1.65,
    minConfidence = 0.65,
    onNoteCommit = () => {},
  } = {}) {
    this.bpm = bpm;
    this.minHoldSec = minHoldSec;
    this.silenceBreakSec = silenceBreakSec;
    this.reattackRatio = reattackRatio;
    this.minConfidence = minConfidence;
    this.onNoteCommit = onNoteCommit;
    this.reset();
  }

  reset() {
    this._recentMidis = [];
    this._active = null; // { midi, startSec, lastSeenSec, minRmsSincePeak, peakRms }
    this._pending = null; // { midi, startSec, count }
    this._silenceStartSec = null;
    this._committedCount = 0;
  }

  get committedCount() {
    return this._committedCount;
  }

  get silenceDurationSec() {
    return this._lastSilenceDuration ?? 0;
  }

  _commitActive(endSec) {
    if (!this._active) return null;
    const durationSec = Math.max(0.05, endSec - this._active.startSec);
    const active = this._active;
    this._active = null;
    if (durationSec < this.minHoldSec) return null;
    const beats = quantizeBeatDuration(durationSec, this.bpm);
    const note = {
      midi: active.midi,
      startSec: active.startSec,
      durationSec: Number(durationSec.toFixed(3)),
      beats,
    };
    this._committedCount += 1;
    this.onNoteCommit(note);
    return note;
  }

  pushFrame(detection, timeSec) {
    const valid = Boolean(
      detection &&
      Number.isInteger(detection.midi) &&
      detection.confidence >= this.minConfidence,
    );

    if (!valid) {
      this._pending = null;
      this._recentMidis = [];
      if (this._silenceStartSec === null) this._silenceStartSec = timeSec;
      this._lastSilenceDuration = timeSec - this._silenceStartSec;
      if (this._active && timeSec - this._active.lastSeenSec >= this.silenceBreakSec) {
        return this._commitActive(this._active.lastSeenSec);
      }
      return null;
    }

    this._silenceStartSec = null;
    this._lastSilenceDuration = 0;

    // 3-frame median filter on MIDI pitch to ignore single-frame octave/transient blips.
    this._recentMidis.push(detection.midi);
    if (this._recentMidis.length > 3) this._recentMidis.shift();
    const sorted = [...this._recentMidis].sort((a, b) => a - b);
    const smoothedMidi = sorted[Math.floor(sorted.length / 2)];
    const rms = Number(detection.rms) || 0;

    if (this._active) {
      if (smoothedMidi === this._active.midi) {
        // Detect re-articulation on the same pitch (dip followed by sharp RMS rise).
        const dipped = this._active.minRmsSincePeak < this._active.peakRms * 0.58;
        const reattacked = dipped && rms > this._active.minRmsSincePeak * this.reattackRatio &&
          (timeSec - this._active.startSec) >= this.minHoldSec * 1.8;
        if (reattacked) {
          const committed = this._commitActive(timeSec);
          this._active = { midi: smoothedMidi, startSec: timeSec, lastSeenSec: timeSec, peakRms: rms, minRmsSincePeak: rms };
          this._pending = null;
          return committed;
        }
        this._active.lastSeenSec = timeSec;
        if (rms > this._active.peakRms) this._active.peakRms = rms;
        if (rms < this._active.minRmsSincePeak) this._active.minRmsSincePeak = rms;
        this._pending = null;
        return null;
      }

      // Pitch changed: require brief stability before switching notes.
      if (!this._pending || this._pending.midi !== smoothedMidi) {
        this._pending = { midi: smoothedMidi, startSec: timeSec };
        return null;
      }
      if (timeSec - this._pending.startSec >= this.minHoldSec * 0.75) {
        const committed = this._commitActive(this._pending.startSec);
        this._active = {
          midi: smoothedMidi,
          startSec: this._pending.startSec,
          lastSeenSec: timeSec,
          peakRms: rms,
          minRmsSincePeak: rms,
        };
        this._pending = null;
        return committed;
      }
      return null;
    }

    // No active note yet: wait for minHoldSec stability.
    if (!this._pending || this._pending.midi !== smoothedMidi) {
      this._pending = { midi: smoothedMidi, startSec: timeSec };
      return null;
    }
    if (timeSec - this._pending.startSec >= this.minHoldSec * 0.75) {
      this._active = {
        midi: smoothedMidi,
        startSec: this._pending.startSec,
        lastSeenSec: timeSec,
        peakRms: rms,
        minRmsSincePeak: rms,
      };
      this._pending = null;
    }
    return null;
  }

  flush(timeSec) {
    return this._commitActive(this._active ? Math.max(timeSec, this._active.lastSeenSec) : timeSec);
  }
}

/**
 * Stateful polyphonic chord tracker for Harmonic Dictation.
 * Accumulates stable chord frames and commits one chord per distinct attack/change.
 */
export class HarmonicStreamTracker {
  constructor({
    holdSec = 0.18,
    silenceResetSec = 0.16,
    rmsGate = 0.015,
    onChordCommit = () => {},
  } = {}) {
    this.holdSec = holdSec;
    this.silenceResetSec = silenceResetSec;
    this.rmsGate = rmsGate;
    this.onChordCommit = onChordCommit;
    this.reset();
  }

  reset() {
    this._windowStart = null;
    this._votes = new Map();
    this._frameCount = 0;
    this._lastCommittedKey = null;
    this._lastSoundSec = null;
    this._waitingForRelease = false;
    this._committedCount = 0;
  }

  get committedCount() {
    return this._committedCount;
  }

  pushSpectrum(chordDetection, rms, timeSec) {
    const active = Boolean(
      rms >= this.rmsGate &&
      chordDetection &&
      Array.isArray(chordDetection.midis) &&
      chordDetection.midis.length >= 2,
    );

    if (!active) {
      if (this._lastSoundSec !== null && timeSec - this._lastSoundSec >= this.silenceResetSec) {
        this._waitingForRelease = false;
        this._lastCommittedKey = null;
        this._windowStart = null;
        this._votes.clear();
        this._frameCount = 0;
      }
      return null;
    }

    this._lastSoundSec = timeSec;
    const outerKey = `${chordDetection.bassMidi}:${chordDetection.sopranoMidi}`;

    // If holding the exact same chord right after committing, wait for change or release.
    if (this._waitingForRelease && outerKey === this._lastCommittedKey) {
      return null;
    }
    if (this._waitingForRelease && outerKey !== this._lastCommittedKey) {
      this._waitingForRelease = false;
      this._windowStart = null;
      this._votes.clear();
      this._frameCount = 0;
    }

    if (this._windowStart === null) this._windowStart = timeSec;
    this._frameCount += 1;
    for (const midi of chordDetection.midis) {
      this._votes.set(midi, (this._votes.get(midi) || 0) + 1);
    }

    if (timeSec - this._windowStart >= this.holdSec && this._frameCount >= 3) {
      const minVotes = Math.max(2, Math.ceil(this._frameCount * 0.5));
      const stableMidis = [...this._votes.entries()]
        .filter(([, count]) => count >= minVotes)
        .map(([midi]) => midi)
        .sort((a, b) => a - b);

      this._windowStart = null;
      this._votes.clear();
      this._frameCount = 0;

      if (stableMidis.length >= 2) {
        const result = {
          midis: stableMidis,
          bassMidi: stableMidis[0],
          sopranoMidi: stableMidis[stableMidis.length - 1],
        };
        this._lastCommittedKey = `${result.bassMidi}:${result.sopranoMidi}`;
        this._waitingForRelease = true;
        this._committedCount += 1;
        this.onChordCommit(result);
        return result;
      }
    }
    return null;
  }
}

/**
 * Browser microphone controller managing getUserMedia, Web Audio AnalyserNode, and live callbacks.
 */
export class MicDictationListener {
  constructor({
    onLevel = () => {},
    onLiveDetection = () => {},
    onMelodicNote = () => {},
    onHarmonicChord = () => {},
    onSilenceCheck = () => {},
    onStateChange = () => {},
    onError = () => {},
  } = {}) {
    this.onLevel = onLevel;
    this.onLiveDetection = onLiveDetection;
    this.onMelodicNote = onMelodicNote;
    this.onHarmonicChord = onHarmonicChord;
    this.onSilenceCheck = onSilenceCheck;
    this.onStateChange = onStateChange;
    this.onError = onError;

    this.listening = false;
    this.mode = "melodic"; // "melodic" | "harmonic-chord" | "harmonic-voice"
    this._stream = null;
    this._audioCtx = null;
    this._analyser = null;
    this._source = null;
    this._timer = null;
    this._timeBuf = null;
    this._freqDbBuf = null;
    this._freqLinBuf = null;
    this._melTracker = null;
    this._harmTracker = null;
  }

  async start({ mode = "melodic", bpm = 78 } = {}) {
    if (this.listening) this.stop({ flush: false });
    const media = globalThis.navigator?.mediaDevices;
    if (!media || typeof media.getUserMedia !== "function") {
      const err = new Error("Microphone access is not available in this browser.");
      this.onError(err);
      throw err;
    }
    const AudioCtx = globalThis.AudioContext || globalThis.webkitAudioContext;
    if (!AudioCtx) {
      const err = new Error("Web Audio is not available in this browser.");
      this.onError(err);
      throw err;
    }

    this.mode = mode;
    this._melTracker = new MelodicStreamTracker({
      bpm,
      onNoteCommit: (note) => this.onMelodicNote(note),
    });
    this._harmTracker = new HarmonicStreamTracker({
      onChordCommit: (chord) => this.onHarmonicChord(chord),
    });

    try {
      this._stream = await media.getUserMedia({
        audio: {
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
        },
      });
      this._audioCtx = new AudioCtx();
      if (this._audioCtx.state === "suspended") {
        await this._audioCtx.resume();
      }
      this._source = this._audioCtx.createMediaStreamSource(this._stream);
      this._analyser = this._audioCtx.createAnalyser();
      this._analyser.fftSize = 8192;
      this._analyser.smoothingTimeConstant = 0.25;
      this._source.connect(this._analyser);

      this._timeBuf = new Float32Array(2048);
      this._freqDbBuf = new Float32Array(this._analyser.frequencyBinCount);
      this._freqLinBuf = new Float32Array(this._analyser.frequencyBinCount);

      this.listening = true;
      this.onStateChange("listening");
      this._timer = globalThis.setInterval(() => this._poll(), 30);
    } catch (error) {
      this._cleanup();
      const friendly = error?.name === "NotAllowedError"
        ? new Error("Microphone permission was denied. Allow microphone access in your browser to dictate by voice or instrument.")
        : error?.name === "NotFoundError"
          ? new Error("No microphone was found on this device.")
          : error;
      this.onError(friendly);
      throw friendly;
    }
  }

  _poll() {
    if (!this.listening || !this._analyser || !this._audioCtx) return;
    const nowSec = this._audioCtx.currentTime;
    const sampleRate = this._audioCtx.sampleRate || 44100;

    this._analyser.getFloatTimeDomainData(this._timeBuf);
    const rms = computeRms(this._timeBuf);
    const level = Math.min(1, rms * 8);
    this.onLevel(level, rms);

    if (this.mode === "harmonic-chord") {
      this._analyser.getFloatFrequencyData(this._freqDbBuf);
      for (let i = 0; i < this._freqDbBuf.length; i++) {
        const db = this._freqDbBuf[i];
        this._freqLinBuf[i] = Number.isFinite(db) && db > -95 ? Math.pow(10, db / 20) : 0;
      }
      const chord = detectChordFromSpectrum(this._freqLinBuf, sampleRate, this._analyser.fftSize);
      this.onLiveDetection({ kind: "chord", ...chord, rms });
      this._harmTracker.pushSpectrum(chord, rms, nowSec);
    } else {
      const pitch = detectPitchYin(this._timeBuf, sampleRate);
      this.onLiveDetection({ kind: "pitch", ...pitch });
      this._melTracker.pushFrame(pitch, nowSec);
      this.onSilenceCheck(this._melTracker.silenceDurationSec, this._melTracker.committedCount);
    }
  }

  stop({ flush = true } = {}) {
    if (!this.listening && !this._stream) return;
    if (flush && this._audioCtx && this._melTracker && this.mode !== "harmonic-chord") {
      this._melTracker.flush(this._audioCtx.currentTime);
    }
    this._cleanup();
    this.onLevel(0, 0);
    this.onStateChange("stopped");
  }

  _cleanup() {
    this.listening = false;
    if (this._timer !== null) {
      globalThis.clearInterval(this._timer);
      this._timer = null;
    }
    try {
      this._source?.disconnect();
    } catch { /* ignore */ }
    if (this._stream) {
      for (const track of this._stream.getTracks()) {
        try { track.stop(); } catch { /* ignore */ }
      }
    }
    if (this._audioCtx && this._audioCtx.state !== "closed") {
      this._audioCtx.close().catch(() => {});
    }
    this._source = null;
    this._analyser = null;
    this._stream = null;
    this._audioCtx = null;
  }
}
