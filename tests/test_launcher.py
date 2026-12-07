"""Real socket ownership, GUI lifecycle, and desktop bridge regressions for startup."""
import base64
import errno
import socket
import sys
import threading
import time
from types import SimpleNamespace

import pytest

import run as launcher
from staff2audio import gui as desktop_gui


def test_free_port_is_loopback_and_stays_reserved():
    with launcher.reserve_listener(0) as listener:
        host, port = listener.getsockname()
        assert host == "127.0.0.1" and port > 0
        with socket.socket() as other, pytest.raises(OSError):
            other.bind((host, port))


def test_occupied_default_automatically_chooses_another_port(monkeypatch):
    with launcher.reserve_listener(0) as occupied:
        monkeypatch.setattr(launcher, "DEFAULT_PORT", occupied.getsockname()[1])
        with launcher.reserve_listener(None) as fallback:
            assert fallback.getsockname()[1] != occupied.getsockname()[1]


def test_explicit_busy_port_fails_instead_of_changing_user_choice():
    with launcher.reserve_listener(0) as occupied:
        with pytest.raises(OSError):
            launcher.reserve_listener(occupied.getsockname()[1])


def test_unexpected_socket_error_does_not_fall_back(monkeypatch):
    closed = []
    def fail(_):
        raise OSError(errno.ENETDOWN, "network is down")
    monkeypatch.setattr(launcher.socket, "socket", lambda *args:
                        SimpleNamespace(bind=fail, close=lambda: closed.append(True)))
    with pytest.raises(OSError, match="network is down"):
        launcher.reserve_listener(None)
    assert closed == [True]


@pytest.mark.parametrize("port", ["-1", "65536"])
def test_invalid_cli_port(port):
    with pytest.raises(SystemExit) as error:
        launcher.main(["--port", port])
    assert error.value.code == 2


def test_cli_busy_port_explains_how_to_recover(capsys):
    with launcher.reserve_listener(0) as occupied:
        with pytest.raises(SystemExit) as error:
            launcher.main(["--port", str(occupied.getsockname()[1]), "--no-browser"])
    assert error.value.code == 1
    assert "--port 0" in capsys.readouterr().err


def test_cli_rejects_browser_and_headless_together():
    with pytest.raises(SystemExit) as error:
        launcher.main(["--browser", "--headless"])
    assert error.value.code == 2


def test_browser_waits_for_our_server_and_opens_exactly_once(monkeypatch):
    opened = []
    server = SimpleNamespace(started=False)
    class Startup:
        def is_set(self):
            return False
        def wait(self, _):
            assert not opened
            server.started = True
    monkeypatch.setattr(launcher, "open_browser", opened.append)
    launcher.announce_when_ready(server, "http://127.0.0.1:12345", Startup(), browser=True)
    assert opened == ["http://127.0.0.1:12345"]


@pytest.mark.parametrize("started", [False, True])
def test_stopped_launcher_never_opens_browser(monkeypatch, started):
    stopped = threading.Event()
    stopped.set()
    monkeypatch.setattr(launcher, "open_browser", lambda _: pytest.fail("unexpected browser"))
    launcher.announce_when_ready(SimpleNamespace(started=started), "unused", stopped, browser=True)


def test_no_browser_still_announces_url(monkeypatch, capsys):
    monkeypatch.setattr(launcher, "open_browser", lambda _: pytest.fail("unexpected browser"))
    launcher.announce_when_ready(SimpleNamespace(started=True), "http://127.0.0.1:1",
                                 threading.Event(), browser=False)
    assert "staff2audio is ready: http://127.0.0.1:1" in capsys.readouterr().out


@pytest.mark.parametrize("original", [None, "/system/libraries"])
def test_frozen_linux_browser_gets_system_library_path(monkeypatch, original):
    monkeypatch.setattr(launcher.sys, "frozen", True, raising=False)
    monkeypatch.setattr(launcher.sys, "platform", "linux")
    monkeypatch.setenv("LD_LIBRARY_PATH", "/tmp/staff2audio-libraries")
    if original is None:
        monkeypatch.delenv("LD_LIBRARY_PATH_ORIG", raising=False)
    else:
        monkeypatch.setenv("LD_LIBRARY_PATH_ORIG", original)
    seen = []
    def browser(_):
        seen.append(launcher.os.environ.get("LD_LIBRARY_PATH"))
        raise OSError("browser unavailable")
    monkeypatch.setattr(launcher.webbrowser, "open", browser)
    with pytest.raises(OSError):
        launcher.open_browser("unused")
    assert seen == [original]
    assert launcher.os.environ["LD_LIBRARY_PATH"] == "/tmp/staff2audio-libraries"


def test_default_launch_opens_gui_without_browser_and_stops_server_on_close(monkeypatch, capsys):
    events = []

    class FakeServer:
        def __init__(self, config):
            self.config = config
            self.started = False
            self.should_exit = False

        def run(self, sockets=None):
            events.append(("server_start", sockets[0].getsockname()[0]))
            self.started = True
            while not self.should_exit:
                time.sleep(0.01)
            events.append(("server_stop", True))

    def fake_gui(url, *, debug=False):
        events.append(("gui", url, debug))

    monkeypatch.setattr(launcher, "_BackgroundServer", FakeServer)
    monkeypatch.setattr(launcher, "launch_gui", fake_gui)
    monkeypatch.setattr(launcher, "open_browser", lambda _: pytest.fail("default mode must not spawn a browser"))

    code = launcher.main(["--port", "0"])
    assert code == 0
    assert events[0] == ("server_start", "127.0.0.1")
    assert events[1][0] == "gui" and events[1][1].startswith("http://127.0.0.1:") and events[1][2] is False
    assert events[2] == ("server_stop", True)
    assert f"staff2audio is ready: {events[1][1]}" in capsys.readouterr().out


def test_gui_failure_stops_server_and_never_spawns_browser(monkeypatch, capsys):
    stopped = []

    class FakeServer:
        def __init__(self, config):
            self.started = False
            self.should_exit = False

        def run(self, sockets=None):
            self.started = True
            while not self.should_exit:
                time.sleep(0.01)
            stopped.append(True)

    monkeypatch.setattr(launcher, "_BackgroundServer", FakeServer)
    monkeypatch.setattr(launcher, "launch_gui", lambda url, debug=False: (_ for _ in ()).throw(RuntimeError("no webview")))
    monkeypatch.setattr(launcher, "open_browser", lambda _: pytest.fail("GUI failure must not silently spawn a browser"))

    code = launcher.main(["--port", "0"])
    assert code == 1
    assert stopped == [True]
    err = capsys.readouterr().err
    assert "no webview" in err and "--browser" in err and "--headless" in err


@pytest.mark.parametrize("flag", ["--headless", "--no-gui", "--no-browser"])
def test_headless_aliases_skip_gui_and_browser(monkeypatch, flag):
    seen_browser = []

    class FakeServer:
        def __init__(self, config):
            self.started = False

        def run(self, sockets=None):
            self.started = True

    monkeypatch.setattr(launcher.uvicorn, "Server", FakeServer)
    monkeypatch.setattr(launcher, "launch_gui", lambda *a, **k: pytest.fail("headless must not open GUI"))
    monkeypatch.setattr(launcher, "open_browser", seen_browser.append)

    assert launcher.main(["--port", "0", flag]) == 0
    assert seen_browser == []


def test_desktop_api_save_file_writes_bytes_and_sanitizes_name(tmp_path):
    target = tmp_path / "exported.mid"
    calls = []

    class FakeWindow:
        def create_file_dialog(self, dialog_type, **kwargs):
            calls.append((dialog_type, kwargs))
            return (str(target),)

    fake_wv = SimpleNamespace(FileDialog=SimpleNamespace(SAVE=30))
    api = desktop_gui.DesktopApi(base_url="http://127.0.0.1:8765", webview_module=fake_wv)
    api.attach(FakeWindow())

    payload = b"MThd\x00\x00\x00\x06"
    result = api.save_file("../../evil:name?.mid", base64.b64encode(payload).decode("ascii"))
    assert result == {"saved": True, "cancelled": False, "path": str(target)}
    assert target.read_bytes() == payload
    dialog_type, kwargs = calls[0]
    assert dialog_type == 30
    assert kwargs["save_filename"] == "evil-name-.mid"
    assert kwargs["file_types"] == ("MIDI files (*.mid)", "All files (*.*)")


def test_desktop_api_save_file_handles_cancel_and_str_selection(tmp_path):
    target = tmp_path / "piano.wav"

    class CancelWindow:
        def create_file_dialog(self, *args, **kwargs):
            return None

    class StringWindow:
        def create_file_dialog(self, *args, **kwargs):
            return str(target)

    api = desktop_gui.DesktopApi(base_url="http://127.0.0.1:8765")
    api.attach(CancelWindow())
    assert api.save_file("staff.wav", base64.b64encode(b"RIFF").decode("ascii")) == {
        "saved": False, "cancelled": True, "path": None,
    }

    api.attach(StringWindow())
    assert api.save_file("staff.wav", base64.b64encode(b"RIFF").decode("ascii")) == {
        "saved": True, "cancelled": False, "path": str(target),
    }
    assert target.read_bytes() == b"RIFF"


def test_desktop_api_rejects_invalid_base64_and_unsafe_notice_paths():
    created_windows = []

    class FakeWindow:
        def create_file_dialog(self, *args, **kwargs):
            pytest.fail("dialog should not open for invalid payloads")

    fake_wv = SimpleNamespace(
        create_window=lambda title, url, **kwargs: created_windows.append((title, url, kwargs)),
    )
    api = desktop_gui.DesktopApi(base_url="http://127.0.0.1:8765", webview_module=fake_wv)
    api.attach(FakeWindow())

    with pytest.raises(ValueError, match="base64"):
        api.save_file("bad.mid", "%%%not-base64%%%")
    with pytest.raises(ValueError, match="/static/"):
        api.open_notice("https://example.com", "External")
    with pytest.raises(ValueError, match="Invalid notice path"):
        api.open_notice("/static/../secret.txt", "Traversal")

    assert api.open_notice("/static/THIRD_PARTY_NOTICES.txt", "Notices") == {"opened": True}
    assert created_windows[0][0] == "Notices"
    assert created_windows[0][1] == "http://127.0.0.1:8765/static/THIRD_PARTY_NOTICES.txt"


def test_run_gui_configures_private_window_without_external_browser(monkeypatch):
    calls = {}

    class FakeWebview:
        settings = {"ALLOW_DOWNLOADS": False, "OPEN_EXTERNAL_LINKS_IN_BROWSER": True}

        @staticmethod
        def create_window(title, **kwargs):
            calls["create_window"] = (title, kwargs)
            return SimpleNamespace(uid="main")

        @staticmethod
        def start(**kwargs):
            calls["start"] = kwargs

    monkeypatch.setitem(sys.modules, "webview", FakeWebview)
    desktop_gui.run_gui("http://127.0.0.1:8765", debug=True)

    assert FakeWebview.settings["ALLOW_DOWNLOADS"] is True
    assert FakeWebview.settings["OPEN_EXTERNAL_LINKS_IN_BROWSER"] is False
    title, win_kwargs = calls["create_window"]
    assert title == "staff2audio · Score to piano"
    assert win_kwargs["url"] == "http://127.0.0.1:8765"
    assert isinstance(win_kwargs["js_api"], desktop_gui.DesktopApi)
    assert win_kwargs["js_api"]._window is not None
    assert calls["start"] == {"private_mode": True, "debug": True}
