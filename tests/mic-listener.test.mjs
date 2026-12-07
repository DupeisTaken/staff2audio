import test from 'node:test';
import assert from 'node:assert/strict';
import {
  frequencyFromMidi,
  midiFromFrequency,
  detectPitchYin,
  detectChordFromSpectrum,
  quantizeBeatDuration,
  MelodicStreamTracker,
  HarmonicStreamTracker,
} from '../static/mic-listener.js';

function makeHarmonicWave(midi, sampleRate = 44100, length = 2048, amplitude = 0.5) {
  const f0 = frequencyFromMidi(midi);
  const buf = new Float32Array(length);
  for (let i = 0; i < length; i++) {
    const t = i / sampleRate;
    buf[i] = amplitude * (
      1.0 * Math.sin(2 * Math.PI * f0 * t) +
      0.45 * Math.sin(2 * Math.PI * 2 * f0 * t) +
      0.22 * Math.sin(2 * Math.PI * 3 * f0 * t)
    );
  }
  return buf;
}

function makeChordSpectrum(midis, sampleRate = 44100, fftSize = 8192) {
  const binHz = sampleRate / fftSize;
  const mags = new Float32Array(fftSize / 2);
  for (const midi of midis) {
    const f0 = frequencyFromMidi(midi);
    const harmonics = [1.0, 0.35, 0.18, 0.1];
    harmonics.forEach((weight, idx) => {
      const bin = Math.round((f0 * (idx + 1)) / binHz);
      if (bin > 0 && bin < mags.length) {
        mags[bin] += weight;
        if (bin - 1 > 0) mags[bin - 1] += weight * 0.25;
        if (bin + 1 < mags.length) mags[bin + 1] += weight * 0.25;
      }
    });
  }
  return mags;
}

test('detectPitchYin accurately detects bass, tenor, alto, and soprano pitches with harmonics and gates silence', () => {
  const silence = new Float32Array(2048);
  const silentRes = detectPitchYin(silence, 44100);
  assert.equal(silentRes.midi, null);
  assert.equal(silentRes.confidence, 0);

  for (const midi of [40, 48, 60, 69, 78, 84]) {
    const wave = makeHarmonicWave(midi, 44100, 2048, 0.45);
    const det = detectPitchYin(wave, 44100);
    assert.equal(det.midi, midi, `Expected MIDI ${midi}, got ${det.midi} (freq=${det.frequency})`);
    assert.ok(Math.abs(det.cents) <= 10, `Expected within 10 cents for MIDI ${midi}, got ${det.cents}`);
    assert.ok(det.confidence >= 0.9);
  }
  assert.equal(midiFromFrequency(440).midi, 69);
});

test('detectChordFromSpectrum resolves outer voices and chord tones while suppressing overtones', () => {
  // C major SATB: C3(48), G3(55), E4(64), C5(72)
  const cMajSpec = makeChordSpectrum([48, 55, 64, 72]);
  const cMaj = detectChordFromSpectrum(cMajSpec, 44100, 8192);
  assert.equal(cMaj.bassMidi, 48);
  assert.equal(cMaj.sopranoMidi, 72);
  assert.ok(cMaj.midis.includes(64));

  // A minor SATB: A2(45), E3(52), C4(60), A4(69)
  const aMinSpec = makeChordSpectrum([45, 52, 60, 69]);
  const aMin = detectChordFromSpectrum(aMinSpec, 44100, 8192);
  assert.equal(aMin.bassMidi, 45);
  assert.equal(aMin.sopranoMidi, 69);
  assert.ok(aMin.midis.includes(60));
});

test('quantizeBeatDuration snaps seconds to standard musical durations at given BPM', () => {
  assert.equal(quantizeBeatDuration(0.5, 60), 0.5);
  assert.equal(quantizeBeatDuration(0.95, 60), 1);
  assert.equal(quantizeBeatDuration(1.48, 60), 1.5);
  assert.equal(quantizeBeatDuration(2.05, 60), 2);
  assert.equal(quantizeBeatDuration(0.75, 80), 1);
});

test('MelodicStreamTracker debounces jitter, detects repeated-note re-attacks, and flushes final note', () => {
  const committed = [];
  const tracker = new MelodicStreamTracker({
    bpm: 60,
    minHoldSec: 0.08,
    silenceBreakSec: 0.1,
    onNoteCommit: note => committed.push(note),
  });

  // Note 1: C5 (72) held 0.00 -> 0.50, then dips and re-attacks C5 at 0.54 -> 1.00
  for (let t = 0; t <= 0.45; t += 0.03) {
    tracker.pushFrame({ midi: 72, confidence: 0.95, rms: 0.3 }, t);
  }
  // Brief amplitude dip on same pitch
  tracker.pushFrame({ midi: 72, confidence: 0.95, rms: 0.08 }, 0.48);
  tracker.pushFrame({ midi: 72, confidence: 0.95, rms: 0.09 }, 0.51);
  // Sharp re-attack on same pitch C5
  for (let t = 0.54; t <= 1.0; t += 0.03) {
    tracker.pushFrame({ midi: 72, confidence: 0.95, rms: 0.32 }, t);
  }
  // Switch to D5 (74) at 1.05 -> 1.55
  for (let t = 1.05; t <= 1.55; t += 0.03) {
    tracker.pushFrame({ midi: 74, confidence: 0.95, rms: 0.3 }, t);
  }
  tracker.flush(1.6);

  assert.deepEqual(committed.map(n => n.midi), [72, 72, 74]);
  assert.equal(tracker.committedCount, 3);
});

test('HarmonicStreamTracker commits one chord per distinct chord hold and resets on change or silence', () => {
  const committed = [];
  const tracker = new HarmonicStreamTracker({
    holdSec: 0.15,
    silenceResetSec: 0.12,
    onChordCommit: chord => committed.push(chord),
  });

  // Chord 1: I (C3, G3, E4, C5) held 0.00 -> 0.30
  for (let t = 0; t <= 0.30; t += 0.04) {
    tracker.pushSpectrum({ midis: [48, 55, 64, 72], bassMidi: 48, sopranoMidi: 72 }, 0.25, t);
  }
  // Chord 2: IV (F2, C4, A4, F5) held 0.34 -> 0.62 (direct change without long silence)
  for (let t = 0.34; t <= 0.62; t += 0.04) {
    tracker.pushSpectrum({ midis: [41, 60, 69, 77], bassMidi: 41, sopranoMidi: 77 }, 0.25, t);
  }

  assert.equal(committed.length, 2);
  assert.equal(committed[0].bassMidi, 48);
  assert.equal(committed[0].sopranoMidi, 72);
  assert.equal(committed[1].bassMidi, 41);
  assert.equal(committed[1].sopranoMidi, 77);
});
