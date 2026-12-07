"""Launch the source checkout or frozen executable in a native GUI window or local server."""
from __future__ import annotations

import argparse
import errno
import os
import socket
import sys
import threading
import time
import webbrowser

import uvicorn


HOST = "127.0.0.1"
DEFAULT_PORT = 8765


def _ensure_stdio() -> None:
    """Guard windowed Windows executables where stdout/stderr may be None."""
    if sys.stdout is None:
        sys.stdout = open(os.devnull, "w", encoding="utf-8")
    if sys.stderr is None:
        sys.stderr = open(os.devnull, "w", encoding="utf-8")


class _BackgroundServer(uvicorn.Server):
    """Run Uvicorn on a worker thread while the native GUI owns the main thread."""

    def install_signal_handlers(self) -> None:
        return


def reserve_listener(port: int | None) -> socket.socket:
    """Keep the port reserved through server startup; never probe then rebind."""
    listener = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    try:
        try:
            listener.bind((HOST, DEFAULT_PORT if port is None else port))
        except OSError as exc:
            if port is not None or exc.errno not in {errno.EADDRINUSE, errno.EACCES}:
                raise
            listener.bind((HOST, 0))
        listener.listen(128)
        listener.setblocking(False)
        return listener
    except BaseException:
        listener.close()
        raise


def open_browser(url: str) -> bool:
    # Frozen Linux libraries belong to staff2audio, not to the external browser.
    key = "LD_LIBRARY_PATH"
    saved = os.environ.get(key)
    if getattr(sys, "frozen", False) and sys.platform.startswith("linux"):
        original = os.environ.get(key + "_ORIG")
        if original is None:
            os.environ.pop(key, None)
        else:
            os.environ[key] = original
    try:
        return webbrowser.open(url)
    finally:
        if saved is None:
            os.environ.pop(key, None)
        else:
            os.environ[key] = saved


def launch_gui(url: str, *, debug: bool = False) -> None:
    """Open the embedded native desktop window without spawning a browser."""
    from staff2audio.gui import run_gui

    run_gui(url, debug=debug)


def wait_for_server(server, thread: threading.Thread, *, timeout: float = 30.0) -> bool:
    """Wait until the background Uvicorn server is accepting requests or exits."""
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if server.started:
            return True
        if not thread.is_alive():
            return False
        time.sleep(0.02)
    return bool(server.started)


def announce_when_ready(server, url: str, stopped: threading.Event, *, browser: bool):
    """Only announce/open our own successfully started server."""
    while not stopped.is_set():
        if server.started:
            print(f"staff2audio is ready: {url}", flush=True)
            print("Keep this window open. Press Ctrl+C to stop staff2audio.", flush=True)
            if browser:
                try:
                    if not open_browser(url):
                        print("Open the address above in your browser.", flush=True)
                except Exception:
                    print("Open the address above in your browser.", flush=True)
            return
        stopped.wait(.05)


def _run_with_gui(config: uvicorn.Config, listener: socket.socket, url: str, *, debug: bool = False) -> int:
    server = _BackgroundServer(config)
    errors: list[BaseException] = []

    def serve() -> None:
        try:
            server.run(sockets=[listener])
        except BaseException as exc:  # pragma: no cover - surfaced to caller below
            errors.append(exc)

    server_thread = threading.Thread(target=serve, name="staff2audio-server", daemon=True)
    server_thread.start()
    try:
        if not wait_for_server(server, server_thread):
            detail = f": {errors[0]}" if errors else ""
            print(f"staff2audio local service failed to start{detail}", file=sys.stderr, flush=True)
            return 1
        print(f"staff2audio is ready: {url}", flush=True)
        try:
            launch_gui(url, debug=debug)
        except Exception as exc:
            print(
                f"Could not open the desktop GUI window: {exc}\n"
                "Run with --browser to open in your default browser, or --headless for server-only mode.",
                file=sys.stderr,
                flush=True,
            )
            return 1
        return 0
    finally:
        server.should_exit = True
        server_thread.join(timeout=5)


def main(argv: list[str] | None = None) -> int:
    _ensure_stdio()
    parser = argparse.ArgumentParser(description="staff2audio local score-to-piano desktop app")
    parser.add_argument(
        "--port",
        type=int,
        default=None,
        help="use a specific port (0 chooses a free port); default: 8765 or a free port",
    )
    mode_group = parser.add_mutually_exclusive_group()
    mode_group.add_argument(
        "--headless",
        "--no-gui",
        "--no-browser",
        dest="headless",
        action="store_true",
        help="print the local URL without opening a GUI window or browser",
    )
    mode_group.add_argument(
        "--browser",
        action="store_true",
        help="open in the default system browser instead of the desktop GUI window",
    )
    parser.add_argument(
        "--debug-gui",
        action="store_true",
        help="enable developer tools inside the desktop GUI window",
    )
    args = parser.parse_args(argv)
    if args.port is not None and not 0 <= args.port <= 65535:
        parser.error("port must be between 0 and 65535")
    try:
        listener = reserve_listener(args.port)
    except OSError as exc:
        parser.exit(1, f"Cannot start staff2audio on the requested port: {exc}. Try --port 0.\n")

    with listener:
        # A direct import keeps the frozen module graph explicit. Pin Uvicorn's
        # pure-Python drivers instead of discovering optional native extras.
        from app import app

        port = listener.getsockname()[1]
        url = f"http://{HOST}:{port}"
        config = uvicorn.Config(
            app,
            host=HOST,
            port=port,
            loop="asyncio",
            http="h11",
            ws="none",
            lifespan="on",
        )
        if not args.headless and not args.browser:
            return _run_with_gui(config, listener, url, debug=args.debug_gui)

        server = uvicorn.Server(config)
        stopped = threading.Event()
        announcer = threading.Thread(
            target=announce_when_ready,
            args=(server, url, stopped),
            kwargs={"browser": args.browser},
            daemon=True,
        )
        announcer.start()
        try:
            server.run(sockets=[listener])
        finally:
            stopped.set()
            announcer.join(timeout=1)
        return 0 if server.started else 1


if __name__ == "__main__":
    raise SystemExit(main())
