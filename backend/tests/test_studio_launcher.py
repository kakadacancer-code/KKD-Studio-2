import fcntl
import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "scripts"))
import repair_backend as launcher


class StudioLauncherTest(unittest.TestCase):
    def test_distinguishes_compatible_backends_from_the_updated_tools(self):
        paths = {route: {method: {}} for route, method in launcher.REQUIRED_ROUTES.items()}
        paths["/api/projects/{pid}/translate-local-next"] = {"post": {}}
        self.assertTrue(launcher.supports_studio(paths))
        self.assertFalse(launcher.supports_current_tools(paths))
        paths["/api/projects/{pid}/translate-local-batch"] = {"post": {}}
        paths["/api/projects/{pid}/dub-next/v2"] = {"post": {}}
        self.assertFalse(launcher.supports_current_tools(paths))
        paths["/api/projects/{pid}/dub-next/v3"] = {"post": {}}
        self.assertFalse(launcher.supports_current_tools(paths))
        paths["/api/projects/{pid}/translate-local-preview/{segment_id}"] = {"post": {}}
        self.assertTrue(launcher.supports_current_tools(paths))

    def test_relaunch_keeps_an_active_project_job_and_only_replaces_a_verified_owner(self):
        root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        projects = root / "data" / "projects"
        projects.mkdir(parents=True)
        lock = self.enterContext((projects / "abc123def456.lock").open("a"))
        self.enterContext(patch.object(launcher, "BACKEND", root))
        self.enterContext(patch.object(launcher.os, "chdir"))
        self.enterContext(patch.object(launcher, "live_status", return_value="compatible"))
        self.enterContext(patch("builtins.print"))
        paths = {route: {method: {}} for route, method in launcher.REQUIRED_ROUTES.items()}
        for route in ("translate-local-batch", "translate-local-preview/{segment_id}", "dub-next/v3"):
            paths["/api/projects/{pid}/" + route] = {"post": {}}
        schema = self.enterContext(patch.object(launcher.subprocess, "check_output", return_value=json.dumps(paths)))
        owner = self.enterContext(patch.object(launcher, "studio_process", side_effect=RuntimeError("Other launcher")))
        signal = self.enterContext(patch.object(launcher.os, "pidfd_open"))
        fcntl.flock(lock, fcntl.LOCK_SH)
        self.assertEqual(launcher.main(background=True), "busy")
        schema.assert_not_called()
        self.assertTrue(launcher.jobs_running(projects))
        fcntl.flock(lock, fcntl.LOCK_UN)
        self.assertEqual(launcher.main(background=True), "compatible")
        schema.assert_called_once()
        owner.assert_called_once()
        signal.assert_not_called()
        self.assertFalse(launcher.jobs_running(projects))

    def test_verified_idle_server_is_replaced_and_checked_before_the_button_can_submit(self):
        root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        (root / "data/projects").mkdir(parents=True)
        self.enterContext(patch.object(launcher, "BACKEND", root))
        self.enterContext(patch.object(launcher.os, "chdir"))
        self.enterContext(patch("builtins.print"))
        paths = {route: {method: {}} for route, method in launcher.REQUIRED_ROUTES.items()}
        for route in ("translate-local-batch", "translate-local-preview/{segment_id}", "dub-next/v3"):
            paths["/api/projects/{pid}/" + route] = {"post": {}}
        self.enterContext(patch.object(launcher.subprocess, "check_output", return_value=json.dumps(paths)))
        self.enterContext(patch.object(launcher, "live_status", side_effect=["compatible", "stopped", "ready"]))
        self.enterContext(patch.object(launcher, "studio_process", return_value=123))
        log = self.enterContext(tempfile.NamedTemporaryFile(dir=root))
        open_pid = self.enterContext(patch.object(launcher.os, "pidfd_open", return_value=launcher.os.dup(log.fileno())))
        send = self.enterContext(patch.object(launcher.signal, "pidfd_send_signal"))
        self.enterContext(patch.object(launcher.select, "poll")).return_value.poll.return_value = [1]
        self.enterContext(patch.object(launcher.tempfile, "NamedTemporaryFile", return_value=(root / "log").open("wb")))
        server = self.enterContext(patch.object(launcher.subprocess, "Popen"))
        server.return_value.poll.return_value = None
        self.assertEqual(launcher.main(background=True), "ready")
        open_pid.assert_called_once_with(123)
        send.assert_called_once_with(open_pid.return_value, launcher.signal.SIGTERM)
        server.assert_called_once()
        server.return_value.terminate.assert_not_called()
