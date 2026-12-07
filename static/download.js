// Shared export helper: uses the native pywebview Save File dialog when running
// inside the desktop GUI window, and falls back to <a download> in browsers.

export async function blobToBase64(blob) {
  if (typeof FileReader !== "undefined") {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const result = String(reader.result || "");
        const comma = result.indexOf(",");
        resolve(comma >= 0 ? result.slice(comma + 1) : result);
      };
      reader.onerror = () =>
        reject(reader.error || new Error("Could not read exported data."));
      reader.readAsDataURL(blob);
    });
  }
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

export async function saveBlob(blob, filename) {
  const api = globalThis.pywebview?.api;
  if (api && typeof api.save_file === "function") {
    const data = await blobToBase64(blob);
    const result = await api.save_file(filename, data);
    if (result && result.cancelled) {
      return { saved: false, cancelled: true, path: null };
    }
    return { saved: true, cancelled: false, path: result?.path || null };
  }
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  return { saved: true, cancelled: false, path: null };
}

export async function openLocalNotice(path, title = "Notice") {
  const api = globalThis.pywebview?.api;
  if (api && typeof api.open_notice === "function") {
    await api.open_notice(path, title);
    return true;
  }
  return false;
}
