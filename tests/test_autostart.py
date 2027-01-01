"""The login item, with a stand-in for launchctl and a scratch home folder."""

import plistlib
import sys
import types

import pytest

from limitful import autostart


class Launchctl:
    def __init__(self, loaded=False, refuse=False):
        self.calls, self.loaded, self.refuse = [], loaded, refuse

    def __call__(self, *args):
        self.calls.append(args)
        code = 0
        if args[0] == "print":
            code = 0 if self.loaded else 113
        elif args[0] == "bootstrap":
            code = 5 if self.refuse else 0
            self.loaded = not self.refuse
        elif args[0] == "bootout":
            code = 0 if self.loaded else 3
            self.loaded = False
        return types.SimpleNamespace(returncode=code, stdout="", stderr="Bootstrap failed: 5: Input/output error")


@pytest.fixture(autouse=True)
def on_a_mac(monkeypatch):
    monkeypatch.setattr(sys, "platform", "darwin")


def test_enable_writes_the_job_and_starts_it(tmp_path):
    run = Launchctl()
    state = autostart.enable(tmp_path / "data", 4747, home=tmp_path, run=run)
    assert state == {"supported": True, "enabled": True, "running": True}
    with open(tmp_path / "Library" / "LaunchAgents" / "dev.limitful.app.plist", "rb") as f:
        job = plistlib.load(f)
    assert job["ProgramArguments"] == [sys.executable, "-m", "limitful", "serve", "--data-dir",
                                       str((tmp_path / "data").resolve()), "--port", "4747"]
    assert job["RunAtLoad"] is True and job["KeepAlive"] is True
    assert [c[0] for c in run.calls] == ["bootout", "bootstrap", "print"]


def test_enable_for_next_login_only_and_disable(tmp_path):
    run = Launchctl()
    state = autostart.enable(tmp_path / "data", 4800, start_now=False, home=tmp_path, run=run)
    assert state == {"supported": True, "enabled": True, "running": False}
    # Nothing is stopped or started: a copy already running stays up until the next login.
    assert not {"bootstrap", "bootout"} & {c[0] for c in run.calls}
    assert autostart.disable(home=tmp_path, run=run) == {"supported": True, "enabled": False, "running": False}
    assert not autostart.plist_path(home=tmp_path).exists()
    autostart.disable(home=tmp_path, run=run)  # twice is fine


def test_a_refused_start_says_so(tmp_path):
    with pytest.raises(autostart.AutostartError, match="could not be started: Bootstrap failed"):
        autostart.enable(tmp_path / "data", 4747, home=tmp_path, run=Launchctl(refuse=True))


def test_other_systems_are_told_plainly(tmp_path, monkeypatch):
    monkeypatch.setattr(sys, "platform", "linux")
    assert autostart.status(home=tmp_path) == {"supported": False, "enabled": False, "running": False}
    with pytest.raises(autostart.AutostartError, match="only supported on macOS"):
        autostart.enable(tmp_path, 4747, home=tmp_path)


def test_python_m_limitful_runs_the_cli():
    import subprocess
    out = subprocess.run([sys.executable, "-m", "limitful", "--version"], capture_output=True, text=True)
    assert out.returncode == 0 and out.stdout.strip()
