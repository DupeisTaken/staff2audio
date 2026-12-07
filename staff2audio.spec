"""One native GUI executable, including offline assets. Build on each target OS."""
from pathlib import Path
import sys

root = Path(SPECPATH)
datas = [(str(root / "static"), "static"),
         (str(root / "staff2audio" / "assets"), "staff2audio/assets"),
         (str(root / "build" / "desktop-licenses"), "static/licenses"),
         (str(root / "LICENSE"), ".")]

hiddenimports = [
    # Uvicorn selects these modules by string even with explicit driver names.
    "uvicorn.loops.asyncio",
    "uvicorn.protocols.http.h11_impl",
    "uvicorn.lifespan.on",
    "staff2audio.gui",
    "webview",
]
if sys.platform == "win32":
    hiddenimports += ["webview.platforms.winforms", "webview.platforms.edgechromium", "clr"]
elif sys.platform == "darwin":
    hiddenimports += ["webview.platforms.cocoa"]
else:
    hiddenimports += ["webview.platforms.gtk", "webview.platforms.qt"]

analysis = Analysis(
    [str(root / "run.py")], pathex=[str(root)], datas=datas,
    hiddenimports=hiddenimports,
    excludes=["pytest", "httpx", "tkinter", "matplotlib", "IPython"],
    noarchive=False,
)
pyz = PYZ(analysis.pure)
exe = EXE(pyz, analysis.scripts, analysis.binaries, analysis.datas, [],
          name="staff2audio", debug=False, strip=False, upx=False,
          console=(sys.platform != "win32"))
