"""Native desktop GUI window hosting the local staff2audio interface via pywebview."""
from __future__ import annotations

import base64
import binascii
from pathlib import Path
import re
from typing import Any

MAX_EXPORT_BYTES = 128 * 1024 * 1024
_FORBIDDEN_NAME_CHARS = re.compile(r'[\x00-\x1f<>:"/\\|?*]+')


def sanitize_filename(filename: str) -> str:
    """Reduce any caller-supplied filename to a safe cross-platform basename."""
    raw = str(filename or "").replace("\\", "/")
    name = Path(raw).name
    name = _FORBIDDEN_NAME_CHARS.sub("-", name).strip(" .")
    if not name or name in {".", ".."}:
        return "staff2audio-export"
    return name


def file_types_for(filename: str) -> tuple[str, ...]:
    """Return pywebview save-dialog filter patterns for the export extension."""
    suffix = Path(filename).suffix.lower()
    if suffix in {".mid", ".midi"}:
        return ("MIDI files (*.mid)", "All files (*.*)")
    if suffix == ".wav":
        return ("WAV audio (*.wav)", "All files (*.*)")
    return ("All files (*.*)",)


def default_save_directory() -> str:
    """Prefer the user's Downloads folder when available."""
    try:
        home = Path.home()
    except RuntimeError:
        return ""
    downloads = home / "Downloads"
    if downloads.is_dir():
        return str(downloads)
    if home.is_dir():
        return str(home)
    return ""


class DesktopApi:
    """Bounded JavaScript bridge exposed to the embedded pywebview window."""

    def __init__(self, *, base_url: str, webview_module: Any = None):
        self._base_url = base_url.rstrip("/")
        self._webview = webview_module
        self._window: Any = None

    def attach(self, window: Any) -> None:
        self._window = window

    def _save_dialog_type(self) -> int:
        wv = self._webview
        if wv is None:
            return 30
        file_dialog = getattr(wv, "FileDialog", None)
        if file_dialog is not None and hasattr(file_dialog, "SAVE"):
            return file_dialog.SAVE
        return getattr(wv, "SAVE_DIALOG", 30)

    def save_file(self, filename: str, data_base64: str) -> dict[str, Any]:
        """Prompt with a native Save File dialog and write exported MIDI/WAV bytes."""
        if self._window is None:
            raise RuntimeError("Desktop window is not ready.")
        if not isinstance(data_base64, str):
            raise ValueError("Export payload must be base64 text.")
        max_b64_len = (MAX_EXPORT_BYTES * 4 // 3) + 16
        if len(data_base64) > max_b64_len:
            raise ValueError("Export exceeds the 128 MiB desktop save limit.")
        try:
            payload = base64.b64decode(data_base64, validate=True)
        except (binascii.Error, ValueError) as exc:
            raise ValueError("Export payload is not valid base64.") from exc
        if len(payload) > MAX_EXPORT_BYTES:
            raise ValueError("Export exceeds the 128 MiB desktop save limit.")

        safe_name = sanitize_filename(filename)
        selection = self._window.create_file_dialog(
            self._save_dialog_type(),
            directory=default_save_directory(),
            save_filename=safe_name,
            file_types=file_types_for(safe_name),
        )
        if not selection:
            return {"saved": False, "cancelled": True, "path": None}
        chosen = selection[0] if isinstance(selection, (list, tuple)) else selection
        if not chosen:
            return {"saved": False, "cancelled": True, "path": None}
        target = Path(str(chosen))
        target.write_bytes(payload)
        return {"saved": True, "cancelled": False, "path": str(target)}

    def open_notice(self, path: str, title: str = "Notice") -> dict[str, Any]:
        """Open a bundled local notice file in a secondary in-app window."""
        if not isinstance(path, str) or not path.startswith("/static/"):
            raise ValueError("Only bundled /static/ notices can be opened.")
        if ".." in path or "\\" in path or any(ch in path for ch in ("\r", "\n")):
            raise ValueError("Invalid notice path.")
        if self._webview is None:
            raise RuntimeError("Desktop webview is unavailable.")
        clean_title = str(title or "staff2audio · Notice").strip()[:80] or "staff2audio · Notice"
        self._webview.create_window(
            clean_title,
            f"{self._base_url}{path}",
            width=760,
            height=620,
            min_size=(520, 400),
            background_color="#f6f4ef",
            text_select=True,
        )
        return {"opened": True}


def run_gui(
    url: str,
    *,
    title: str = "staff2audio · Score to piano",
    width: int = 1360,
    height: int = 900,
    min_size: tuple[int, int] = (900, 620),
    debug: bool = False,
) -> None:
    """Open the native GUI window pointing at the already-started local server."""
    import webview

    webview.settings["ALLOW_DOWNLOADS"] = True
    webview.settings["OPEN_EXTERNAL_LINKS_IN_BROWSER"] = False

    api = DesktopApi(base_url=url, webview_module=webview)
    window = webview.create_window(
        title,
        url=url,
        js_api=api,
        width=width,
        height=height,
        min_size=min_size,
        background_color="#f6f4ef",
        text_select=True,
    )
    api.attach(window)
    webview.start(private_mode=True, debug=debug)
