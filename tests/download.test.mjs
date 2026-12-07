import test from 'node:test';
import assert from 'node:assert/strict';

import { blobToBase64, openLocalNotice, saveBlob } from '../static/download.js';

test('blobToBase64 encodes binary payloads cleanly without FileReader', async () => {
  const bytes = new Uint8Array([0x4d, 0x54, 0x68, 0x64, 0x00, 0xff, 0x10]);
  const blob = new Blob([bytes], { type: 'audio/midi' });
  const encoded = await blobToBase64(blob);
  assert.equal(encoded, Buffer.from(bytes).toString('base64'));
});

test('saveBlob routes through pywebview native Save File API when available', async (t) => {
  const calls = [];
  const prev = globalThis.pywebview;
  t.after(() => {
    if (prev === undefined) delete globalThis.pywebview;
    else globalThis.pywebview = prev;
  });
  globalThis.pywebview = {
    api: {
      async save_file(filename, base64) {
        calls.push({ filename, base64 });
        return { saved: true, cancelled: false, path: 'C:/Downloads/test.mid' };
      },
    },
  };
  const blob = new Blob(['MThd-demo'], { type: 'audio/midi' });
  const result = await saveBlob(blob, 'staff2audio-staff-1.mid');
  assert.deepEqual(result, { saved: true, cancelled: false, path: 'C:/Downloads/test.mid' });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].filename, 'staff2audio-staff-1.mid');
  assert.equal(Buffer.from(calls[0].base64, 'base64').toString('utf8'), 'MThd-demo');
});

test('saveBlob reports cancellation when user cancels native Save dialog', async (t) => {
  const prev = globalThis.pywebview;
  t.after(() => {
    if (prev === undefined) delete globalThis.pywebview;
    else globalThis.pywebview = prev;
  });
  globalThis.pywebview = {
    api: {
      async save_file() {
        return { saved: false, cancelled: true, path: null };
      },
    },
  };
  const result = await saveBlob(new Blob(['RIFF']), 'export.wav');
  assert.deepEqual(result, { saved: false, cancelled: true, path: null });
});

test('saveBlob falls back to anchor download when running in a standard browser', async (t) => {
  const prevWebview = globalThis.pywebview;
  const prevDocument = globalThis.document;
  const prevCreate = URL.createObjectURL;
  const prevRevoke = URL.revokeObjectURL;
  const created = [];
  const clicked = [];
  t.after(() => {
    if (prevWebview === undefined) delete globalThis.pywebview;
    else globalThis.pywebview = prevWebview;
    if (prevDocument === undefined) delete globalThis.document;
    else globalThis.document = prevDocument;
    URL.createObjectURL = prevCreate;
    URL.revokeObjectURL = prevRevoke;
  });
  delete globalThis.pywebview;
  URL.createObjectURL = () => 'blob:mock-url';
  URL.revokeObjectURL = () => {};
  globalThis.document = {
    createElement(tag) {
      assert.equal(tag, 'a');
      const el = {
        href: '',
        download: '',
        click() {
          clicked.push({ href: el.href, download: el.download });
        },
      };
      created.push(el);
      return el;
    },
  };
  const result = await saveBlob(new Blob(['hello']), 'staff2audio-staff-2.wav');
  assert.deepEqual(result, { saved: true, cancelled: false, path: null });
  assert.deepEqual(clicked, [{ href: 'blob:mock-url', download: 'staff2audio-staff-2.wav' }]);
});

test('openLocalNotice delegates to pywebview when present and returns false in browsers', async (t) => {
  const prev = globalThis.pywebview;
  t.after(() => {
    if (prev === undefined) delete globalThis.pywebview;
    else globalThis.pywebview = prev;
  });
  delete globalThis.pywebview;
  assert.equal(await openLocalNotice('/static/THIRD_PARTY_NOTICES.txt', 'Notices'), false);

  const opened = [];
  globalThis.pywebview = {
    api: {
      async open_notice(path, title) {
        opened.push({ path, title });
        return { opened: true };
      },
    },
  };
  assert.equal(await openLocalNotice('/static/THIRD_PARTY_NOTICES.txt', 'Notices'), true);
  assert.deepEqual(opened, [{ path: '/static/THIRD_PARTY_NOTICES.txt', title: 'Notices' }]);
});
