// Real-browser end-to-end regressions for the AP Music Theory Studio (Four-Part SATB,
// Melody Harmonization FRQ 7, OMR-to-Harmonizer bridge, audio effect comparisons, and responsive layouts).
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright';

test('AP Music Theory Studio end-to-end in the real local application', { timeout: 90000 }, async (t) => {
  const python = process.env.STAFF2AUDIO_PYTHON || process.env.PRIMA_PYTHON ||
    (existsSync('.venv/Scripts/python.exe') ? '.venv/Scripts/python.exe' : 'python');
  const server = spawn(python, ['run.py', '--port', '0', '--no-browser'], { windowsHide: true });
  let browser;
  t.after(async () => {
    await browser?.close();
    server.kill();
  });

  const url = await new Promise((resolve, reject) => {
    let output = '';
    const timer = setTimeout(() => reject(new Error(`Server readiness timeout: ${output}`)), 20000);
    server.on('error', error => { clearTimeout(timer); reject(error); });
    server.on('exit', code => { clearTimeout(timer); reject(new Error(`Server exited ${code}: ${output}`)); });
    server.stderr.on('data', data => { output += data; });
    server.stdout.on('data', data => {
      output += data;
      const match = /staff2audio is ready: (http:\/\/127\.0\.0\.1:\d+)/.exec(output);
      if (match) { clearTimeout(timer); resolve(match[1]); }
    });
  });

  const browserChannel = process.env.STAFF2AUDIO_BROWSER_CHANNEL || process.env.PRIMA_BROWSER_CHANNEL;
  browser = await chromium.launch({
    headless: true,
    ...(browserChannel ? { channel: browserChannel } : {}),
  });
  const page = await browser.newPage({ viewport: { width: 1440, height: 1100 } });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));

  await t.test('Four-Part Writing: loads exercises, grades sample draft, shows all audio demo buttons, applies fix to 100/100', async () => {
    await page.goto(url);
    await page.locator('#tabFourPart').click();
    await page.waitForFunction(() => document.querySelectorAll('#fpExerciseSelect option').length >= 5);

    // Load sample student draft and grade it
    await page.locator('#fpLoadAttempt').click();
    await page.locator('#fpGradeButton').click();
    await page.waitForSelector('#fpResults .issue-card');

    // Verify cadence badge and all audio demo action buttons render
    const badgeText = await page.locator('#fpResults .cadence-badge').textContent();
    assert.match(badgeText, /Perfect Authentic Cadence|PAC/i);
    assert.ok(await page.locator('#fpResults .audio-demo-btn', { hasText: 'Hear isolated voices' }).count() >= 1);
    assert.ok(await page.locator('#fpResults .audio-demo-btn', { hasText: 'Hear in context' }).count() >= 1);
    assert.ok(await page.locator('#fpResults .compare-btn').count() >= 1);
    assert.ok(await page.locator('#fpResults .apply-fix-btn').count() >= 1);

    // Focus issue via native focus button and verify Grand Staff highlights the overlay
    await page.locator('#fpResults .issue-focus-btn').first().click();
    assert.ok(await page.locator('#fpGrandStaffSvg.gs-has-focused-issue').count() === 1);

    // Apply suggested fix and verify automatic re-grade reaches 100/100 with zero issues
    await page.locator('#fpResults .apply-fix-btn').first().click();
    await page.waitForSelector('#fpResults .issues-clean');
    assert.equal(await page.locator('#fpResults .grade-score-num').textContent(), '100');

    // Verify Voice Mixer & SATB MIDI export (and confirm Score-to-Piano transpose does NOT leak)
    await page.locator('#tabScore').click();
    await page.locator('#transpose').selectOption('12');
    await page.locator('#tabFourPart').click();
    await page.locator('#fpPresetOuter').click();
    assert.equal(await page.locator('#fpPresetOuter').evaluate(el => el.classList.contains('active')), true);
    await page.locator('#fpPresetAll').click();

    const dlPromise = page.waitForEvent('download');
    await page.locator('#fpMidiButton').click();
    const dl = await dlPromise;
    assert.match(dl.suggestedFilename(), /^staff2audio-satb-.*\.mid$/);
    const midiBytes = await readFile(await dl.path());
    assert.equal(midiBytes.subarray(0, 4).toString('ascii'), 'MThd');
    // Multi-channel SATB MIDI should contain program changes on channels 0..3 (0xc0, 0xc1, 0xc2, 0xc3)
    assert.ok(midiBytes.includes(0xc1), 'SATB MIDI uses separate channel for Alto');
    assert.ok(midiBytes.includes(0xc3), 'SATB MIDI uses separate channel for Bass');
  });

  await t.test('Harmonize Melody (FRQ 7): grades draft, displays NCT/cadences, applies fix, shows ghost SATB, suggests harmonization', async () => {
    await page.locator('#tabMelody').click();
    await page.waitForFunction(() => document.querySelectorAll('#melExerciseSelect option').length >= 3);

    await page.locator('#melLoadAttempt').click();
    await page.locator('#melGradeButton').click();
    await page.waitForSelector('#melResults .issue-card');

    // Verify phrase cadence cards, Soprano+Bass demo buttons, and Apply Fix button render
    assert.equal(await page.locator('#melResults .cadence-card').count(), 2);
    assert.ok(await page.locator('#melResults .audio-demo-btn', { hasText: 'Hear Soprano + Bass' }).count() >= 1);
    assert.ok(await page.locator('#melResults .audio-demo-btn', { hasText: 'Hear in 4-Part Context' }).count() >= 1);
    assert.ok(await page.locator('#melResults .apply-fix-btn').count() >= 1);

    // Toggle auto-realized Alto & Tenor ghost notes on the Grand Staff
    await page.locator('#melShowSatbToggle').check();
    await page.waitForSelector('#melGrandStaffSvg .gs-note-ghost');
    assert.ok(await page.locator('#melGrandStaffSvg .gs-note-ghost').count() >= 8);

    // Apply a suggested melody fix and verify issue count drops
    const beforeIssues = await page.locator('#melResults .issue-card').count();
    await page.locator('#melResults .apply-fix-btn').first().click();
    await page.waitForFunction((prev) => {
      const cards = document.querySelectorAll('#melResults .issue-card').length;
      const clean = document.querySelectorAll('#melResults .issues-clean').length;
      return clean > 0 || cards < prev;
    }, beforeIssues);

    // Click Auto-Harmonize / Suggest and verify clean high score
    await page.locator('#melSuggestButton').click();
    await page.waitForFunction(() => {
      const score = Number(document.querySelector('#melResults .grade-score-num')?.textContent);
      return Number.isFinite(score) && score >= 85;
    });
  });

  await t.test('OMR to AP Theory bridge: sends scanned demo melody to Harmonize Melody and suggests harmony', async () => {
    await page.locator('#tabScore').click();
    await page.locator('#demoButton').click();
    await page.waitForFunction(() => !document.getElementById('sendToHarmonizerButton').disabled);
    await page.locator('#sendToHarmonizerButton').click();
    await page.waitForFunction(() => document.getElementById('tabMelody').getAttribute('aria-selected') === 'true');
    assert.equal(await page.locator('#melExerciseSelect').inputValue(), '__imported_omr__');
    await page.locator('#melSuggestButton').click();
    await page.waitForSelector('#melResults .grade-score-num');
    assert.ok(await page.locator('#melGrandStaffSvg .gs-note').count() >= 4);
  });

  await t.test('Worksheet upload, on-image annotation & red-ink grading in Four-Part and Melody tabs', async () => {
    // Generate synthetic AP-style worksheet PNGs (printed grand staff + colored handwritten ink) via Python test helper
    const genCode = `
import json, tempfile, os
from tests.test_grand_staff_omr import Worksheet
d = tempfile.mkdtemp(prefix='s2a-ws-')
p1 = os.path.join(d, 'fp-worksheet.png')
p2 = os.path.join(d, 'mel-worksheet.png')
fp_sheet = Worksheet()
for x in (248, 342, 536):
    fp_sheet.printed('bass', x, 4, 'down', duration=2 if x == 536 else 1)
    fp_sheet.pen('bass', x, 8, sharp=x == 342)
    fp_sheet.pen('treble', x, 6, half=x == 536)
    fp_sheet.pen('treble', x, 3, 'down')
fp_sheet.image.save(p1)
mel_sheet = Worksheet(systems=2, key=0, border=True)
for system in (0, 1):
    for x, step in zip((245, 355, 510, 580, 645), (2, 4, 5, 4, 2)):
        mel_sheet.printed('treble', x, step, system=system, duration=2 if x in (245, 355, 645) else 1)
    for attack in ((245, 355) if not system else ()):
        mel_sheet.printed('bass', attack, 3, duration=2)
    for attack, step in zip((510, 580, 645), (4, 5, 3)):
        mel_sheet.pen('bass', attack, step, system=system, half=attack == 645, color=mel_sheet.bright_blue)
mel_sheet.image.save(p2)
print(json.dumps({'dir': d, 'fp': p1, 'mel': p2}))
`;
    const { spawnSync } = await import('node:child_process');
    const { rm } = await import('node:fs/promises');
    const gen = spawnSync(python, ['-c', genCode], { encoding: 'utf-8' });
    assert.equal(gen.status, 0, `Fixture generation failed: ${gen.stderr}`);
    const paths = JSON.parse(gen.stdout.trim());
    t.after(async () => { await rm(paths.dir, { recursive: true, force: true }); });

    // 1. Upload Four-Part worksheet into Tab 2
    await page.locator('#tabFourPart').click();
    await page.locator('#fpFileInput').setInputFiles(paths.fp);
    await page.waitForSelector('#fpWorksheetWrap:not([hidden])');
    await page.waitForSelector('#fpWorksheetSvg image');
    assert.ok(await page.locator('#fpWorksheetSvg .ws-marker').count() >= 4, 'Four-part worksheet renders voice markers on image');
    assert.equal(await page.locator('#fpViewToggle').isVisible(), true);

    // Click Grade and verify red-ink annotations / results render cleanly
    await page.locator('#fpGradeButton').click();
    await page.waitForSelector('#fpResults .grade-score-num');

    // Toggle to Engraved Staff and back to Worksheet Image
    await page.locator('#fpViewEngraved').click();
    await page.waitForSelector('#fpGrandStaffWrap:not([hidden])');
    await page.locator('#fpViewWorksheet').click();
    await page.waitForSelector('#fpWorksheetWrap:not([hidden])');

    // Clear worksheet cleanly
    await page.locator('#fpClearWorksheet').click();
    await page.waitForSelector('#fpGrandStaffWrap:not([hidden])');

    // 2. Upload 2-System Melody Harmonization worksheet into Tab 3
    await page.locator('#tabMelody').click();
    await page.locator('#melFileInput').setInputFiles(paths.mel);
    await page.waitForSelector('#melWorksheetWrap:not([hidden])');
    await page.waitForSelector('#melWorksheetSvg image');
    assert.ok(await page.locator('#melWorksheetSvg .ws-marker').count() >= 6, 'Melody worksheet renders melody & bass markers on image');
    assert.ok(Number(await page.locator('#melGradeFromInput').inputValue()) > 0, 'Detects grade_from_onset for handwritten section');
    assert.ok(await page.locator('#melWorksheetSvg .ws-grade-divider').count() === 1, 'Renders Grade starts here divider on image');

    // Switch edit target between Bass and Melody, then run Auto-Harmonize / Suggest and grade
    await page.locator('#melEditMelody').click();
    await page.locator('#melEditBass').click();
    await page.locator('#melSuggestButton').click();
    await page.waitForSelector('#melResults .grade-score-num');

    // Clear worksheet cleanly
    await page.locator('#melClearWorksheet').click();
    await page.waitForSelector('#melGrandStaffWrap:not([hidden])');
  });

  await t.test('Dictation (FRQ 1-4): melodic & harmonic entry, grading, answer overlay, and exercise generation', async () => {
    await page.locator('#tabDictation').click();
    await page.waitForFunction(() => document.querySelectorAll('#dictExerciseSelect option').length >= 6);

    // 1. Melodic Dictation: starting note is given, append two notes on the single staff, grade & reveal overlay
    assert.equal(await page.locator('#dictMelSvg .gs-note').count(), 1);
    const appendBox = await page.locator('#dictMelSvg .gs-append-area').boundingBox();
    assert.ok(appendBox && appendBox.width > 10);
    await page.mouse.click(appendBox.x + 24, appendBox.y + appendBox.height * 0.45);
    await page.waitForFunction(() => document.querySelectorAll('#dictMelSvg .gs-note').length === 2);

    // Change duration to Half note and append another note
    await page.locator('#dictDurPalette button[data-dur="2"]').click();
    const appendBox2 = await page.locator('#dictMelSvg .gs-append-area').boundingBox();
    await page.mouse.click(appendBox2.x + 24, appendBox2.y + appendBox2.height * 0.55);
    await page.waitForFunction(() => document.querySelectorAll('#dictMelSvg .gs-note').length === 3);

    // Grade melodic dictation and verify score + measure cards + ghost answer overlay
    await page.locator('#dictGradeButton').click();
    await page.waitForSelector('#dictResults .grade-score-num');
    assert.ok(await page.locator('#dictResults .dict-measure-card').count() >= 4);
    assert.ok(await page.locator('#dictMelSvg .gs-note-ghost').count() >= 8);
    assert.equal(await page.locator('#dictCompareButton').isDisabled(), false);

    // Generate a new melodic exercise
    const prevMelVal = await page.locator('#dictExerciseSelect').inputValue();
    await page.locator('#dictGenerateButton').click();
    await page.waitForFunction((prev) => document.getElementById('dictExerciseSelect').value !== prev, prevMelVal);

    // 2. Harmonic Dictation: switch mode, enter soprano/bass/Roman numeral, grade & check table
    await page.locator('#dictKindHarmonic').click();
    await page.waitForFunction(() => !document.getElementById('dictHarmEditor').hidden);
    assert.ok(await page.locator('#dictHarmSlotGrid .dict-harm-slot').count() >= 5);

    // Place Soprano and Bass on Chord 2 (index 1) and choose Roman numeral via chip
    const trebleCol1 = await page.locator('#dictHarmSvg .gs-hit-area[data-chord-index="1"][data-staff="treble"]').boundingBox();
    const bassCol1 = await page.locator('#dictHarmSvg .gs-hit-area[data-chord-index="1"][data-staff="bass"]').boundingBox();
    await page.mouse.click(trebleCol1.x + trebleCol1.width / 2, trebleCol1.y + trebleCol1.height * 0.5);
    await page.mouse.click(bassCol1.x + bassCol1.width / 2, bassCol1.y + bassCol1.height * 0.5);
    await page.locator('#dictHarmNumeralChips button[data-rn="vi"]').click();

    await page.locator('#dictGradeButton').click();
    await page.waitForSelector('#dictResults .dict-chord-table');
    assert.ok(await page.locator('#dictResults .dict-chord-table tbody tr').count() >= 5);
    assert.ok(await page.locator('#dictHarmSvg .gs-note-ghost').count() >= 4);

    // Generate a new harmonic progression
    const prevHarmVal = await page.locator('#dictExerciseSelect').inputValue();
    await page.locator('#dictGenerateButton').click();
    await page.waitForFunction((prev) => document.getElementById('dictExerciseSelect').value !== prev, prevHarmVal);
  });

  await t.test('Dictation Microphone Listen & Auto-Check: captures live audio into staff and auto-grades melodic & harmonic', async () => {
    const micPage = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    const micErrors = [];
    micPage.on('pageerror', err => micErrors.push(err.message));

    // Inject a synthetic Web Audio MediaStream source controllable from the test so getUserMedia feeds real PCM into AnalyserNode.
    await micPage.addInitScript(() => {
      let synthCtx = null;
      let dest = null;
      let oscs = [];
      const stopOscs = () => {
        for (const o of oscs) {
          try { o.stop(); o.disconnect(); } catch {}
        }
        oscs = [];
      };
      const ensureDest = async () => {
        if (!synthCtx) synthCtx = new AudioContext();
        if (synthCtx.state === 'suspended') await synthCtx.resume();
        if (!dest || dest.stream.getTracks().every(t => t.readyState === 'ended')) {
          dest = synthCtx.createMediaStreamDestination();
        }
        return dest;
      };
      window.__setMockMicFreqs = async (freqs = []) => {
        const activeDest = await ensureDest();
        stopOscs();
        const gain = synthCtx.createGain();
        gain.gain.value = freqs.length ? 0.35 / freqs.length : 0;
        gain.connect(activeDest);
        for (const f of freqs) {
          const osc = synthCtx.createOscillator();
          osc.type = 'triangle';
          osc.frequency.value = f;
          osc.connect(gain);
          osc.start();
          oscs.push(osc);
        }
      };
      if (!navigator.mediaDevices) {
        Object.defineProperty(navigator, 'mediaDevices', { value: {}, configurable: true });
      }
      navigator.mediaDevices.getUserMedia = async () => {
        const activeDest = await ensureDest();
        return activeDest.stream;
      };
    });

    try {
      await micPage.goto(url);
      await micPage.locator('#tabDictation').click();
      await micPage.waitForFunction(() => document.querySelectorAll('#dictExerciseSelect option').length >= 6);

      // 1. Melodic mic capture: sing/play D5 (587.33 Hz) then E5 (659.25 Hz), stop mic -> auto-checks answers!
      await micPage.locator('#dictMicButton').click();
      await micPage.waitForFunction(() => document.getElementById('dictMicButton').classList.contains('is-listening'));
      await micPage.evaluate(() => window.__setMockMicFreqs([587.33])); // D5
      await micPage.waitForTimeout(320);
      await micPage.evaluate(() => window.__setMockMicFreqs([659.25])); // E5 (commits D5)
      await micPage.waitForFunction(() => document.querySelectorAll('#dictMelSvg .gs-note:not(.gs-note-ghost)').length >= 2, null, { timeout: 4000 });
      await micPage.waitForTimeout(320);
      await micPage.locator('#dictMicButton').click(); // Stop Mic flushes E5 and triggers Auto-check!
      await micPage.evaluate(() => window.__setMockMicFreqs([]));

      await micPage.waitForSelector('#dictResults .grade-score-num');
      assert.ok(await micPage.locator('#dictMelSvg .gs-note:not(.gs-note-ghost)').count() >= 3, 'Captured melodic notes appear on staff');

      // 2. Harmonic mic capture: switch to Harmonic, play A minor triad (vi in C major: A2=110, C4=261.63, A4=440, E5=659.25)
      await micPage.locator('#dictKindHarmonic').click();
      await micPage.waitForFunction(() => !document.getElementById('dictHarmEditor').hidden);
      await micPage.locator('#dictMicButton').click();
      await micPage.waitForFunction(() => document.getElementById('dictMicButton').classList.contains('is-listening'));
      await micPage.evaluate(() => window.__setMockMicFreqs([110, 261.63, 440, 659.25]));
      await micPage.waitForFunction(() => {
        const input = document.querySelector('#dictHarmSlotGrid input[data-harm-rn="1"]');
        return input && input.value.trim().length > 0;
      }, null, { timeout: 6000 });
      await micPage.evaluate(() => window.__setMockMicFreqs([]));
      await micPage.locator('#dictMicButton').click(); // Stop Mic triggers Auto-check!

      await micPage.waitForSelector('#dictResults .dict-chord-table');
      const rn1 = await micPage.locator('#dictHarmSlotGrid input[data-harm-rn="1"]').inputValue();
      assert.equal(rn1, 'vi');
      assert.deepEqual(micErrors, []);
    } finally {
      await micPage.close();
    }
  });

  await t.test('Responsive layouts have no page-level horizontal overflow on desktop and mobile', async () => {
    for (const width of [1440, 375]) {
      await page.setViewportSize({ width, height: 900 });
      for (const tabId of ['#tabFourPart', '#tabMelody', '#tabDictation']) {
        await page.locator(tabId).click();
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        assert.ok(overflow <= 2, `Expected no horizontal overflow at ${width}px on ${tabId}, got ${overflow}px`);
      }
    }
  });

  assert.deepEqual(errors, [], `Unexpected browser page errors: ${errors.join('; ')}`);
});
