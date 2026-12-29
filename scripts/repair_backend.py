#!/usr/bin/env python3
"""Restart an outdated local studio API and verify the required live routes."""
import argparse
import fcntl
import json
import os
import select
import signal
import subprocess
import sys
import tempfile
import time
from pathlib import Path
from urllib.error import URLError
from urllib.request import ProxyHandler, build_opener

BACKEND = Path(__file__).resolve().parents[1] / "backend"
BASE = "http://localhost:8000"
http = build_opener(ProxyHandler({}))
REQUIRED_ROUTES = {
    "/api/projects/{pid}": "delete",
    "/api/projects/{pid}/render-dubbed/v3": "post",
}
TRANSLATION_ROUTES = ("translate-local-batch", "translate-local-next", "translate")


def supports_studio(paths):
    return (all(method in paths.get(path, {}) for path, method in REQUIRED_ROUTES.items())
            and any("post" in paths.get("/api/projects/{pid}/" + route, {}) for route in TRANSLATION_ROUTES))


def supports_current_tools(paths):
    return (supports_studio(paths) and "post" in paths.get("/api/projects/{pid}/dub-next/v3", {})
            and "post" in paths.get("/api/projects/{pid}/translate-local-batch", {})
            and "post" in paths.get("/api/projects/{pid}/translate-local-preview/{segment_id}", {}))


def jobs_running(projects):
    for lock in projects.glob("[0-9a-f]" * 12 + ".lock"):
        with lock.open("rb") as handle:
            try:
                fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError:
                return True
    return False


def live_status():
    try:
        with http.open(BASE + "/api/health", timeout=2) as response:
            health = json.load(response)
        if health.get("app") != "KKD Studio":
            raise RuntimeError("Port 8000 belongs to another application.")
        with http.open(BASE + "/openapi.json", timeout=3) as response:
            paths = json.load(response)["paths"]
        if supports_current_tools(paths):
            return "ready"
        return "compatible" if supports_studio(paths) else "old"
    except URLError as error:
        if isinstance(error.reason, ConnectionRefusedError):
            return "stopped"
        raise RuntimeError(f"Could not inspect {BASE}: {error}") from error


def serves_checkout(args, cwd):
    if not any(Path(arg).name == "uvicorn" for arg in args):
        return False
    app_dir = cwd
    for index, arg in enumerate(args):
        if arg == "--app-dir" and index + 1 < len(args):
            app_dir = cwd / args[index + 1]
        elif arg.startswith("--app-dir="):
            app_dir = cwd / arg.partition("=")[2]
    return (("main:app" in args and app_dir.resolve() == BACKEND)
            or ("backend.main:app" in args and (app_dir / "backend").resolve() == BACKEND))


def studio_process():
    result = subprocess.run(
        ["lsof", "-nP", "-t", "-a", "-iTCP:8000", "-sTCP:LISTEN"],
        capture_output=True, text=True,
    )
    listeners = {int(line) for line in result.stdout.splitlines()}
    owners = []
    for pid in listeners:
        proc = Path("/proc") / str(pid)
        args = (proc / "cmdline").read_bytes().decode().strip("\0").split("\0")
        if proc.stat().st_uid == os.getuid() and serves_checkout(args, (proc / "cwd").resolve()):
            owners.append(pid)
    if len(owners) == 1:
        owner = owners[0]
        # Uvicorn's reloader and its child can share the same listening socket.
        for pid in listeners - {owner}:
            status = (Path("/proc") / str(pid) / "status").read_text().splitlines()
            if f"PPid:\t{owner}" not in status:
                break
        else:
            return owner
    raise RuntimeError(
        f"Could not identify this checkout as the only server on port 8000 (PIDs {sorted(listeners)}). "
        "Stop the old backend in its own terminal, then run this command again."
    )


def ensure_backend(background):
    python = BACKEND / ".venv/bin/python"
    os.chdir(BACKEND)
    status = live_status()
    if status == "ready":
        print(f"The updated studio API is available at {BASE}.")
        return "ready", None
    if status in ("compatible", "old") and jobs_running(BACKEND / "data/projects"):
        print("A project job is active. Finish the current job before starting the updated generator.")
        return "busy", None
    # Verify the replacement can load before touching a running server.
    try:
        local_schema = subprocess.check_output(
            [str(python), "-c", "from main import app; import json; print(json.dumps(app.openapi()['paths']))"],
            text=True,
        )
        if not supports_current_tools(json.loads(local_schema)):
            raise RuntimeError("This checkout is missing required studio routes.")
    except (OSError, ValueError, RuntimeError, subprocess.SubprocessError) as exc:
        if status != "compatible":
            raise
        print(f"The running Studio backend is available. The update could not start. {exc}")
        return "compatible", None
    if status in ("old", "compatible"):
        try:
            pid = studio_process()
        except (OSError, RuntimeError) as exc:
            if status != "compatible":
                raise
            print(f"The running Studio backend can still translate and generate voices. {exc}")
            return "compatible", None
        if jobs_running(BACKEND / "data/projects"):
            print("A project job started during the update check. Let it finish before generating voices.")
            return "busy", None
        print(f"Restarting this studio's backend (PID {pid}). Waiting for active requests…", flush=True)
        try:
            handle = os.pidfd_open(pid)
        except ProcessLookupError:
            pass  # The listener stopped between identification and shutdown.
        else:
            try:
                exited = select.poll()
                exited.register(handle, select.POLLIN)
                try:
                    signal.pidfd_send_signal(handle, signal.SIGTERM)
                except ProcessLookupError:
                    pass
                while not exited.poll(15000):
                    print("Waiting for the previous backend to finish its active requests…", flush=True)
            finally:
                os.close(handle)
        status = live_status()
        if status == "old":
            raise RuntimeError("Another older backend has taken port 8000. Check its launcher.")
        if status == "compatible":
            print("The existing launcher restarted a compatible backend. Restart that launcher from this checkout to enable the updated tools.")
            return "compatible", None
    if status == "ready":
        print(f"The updated studio API is available at {BASE}.")
        return "ready", None
    command = [str(python), "-m", "uvicorn", "main:app",
               "--host", "127.0.0.1", "--port", "8000", "--reload"]
    if background:
        with tempfile.NamedTemporaryFile(prefix="kkd-backend-", suffix=".log", delete=False) as log:
            print(f"Starting the studio API. Backend log: {log.name}", flush=True)
            server = subprocess.Popen(command, stdin=subprocess.DEVNULL, stdout=log,
                                      stderr=subprocess.STDOUT, start_new_session=True)
    else:
        server = subprocess.Popen(command)
    leave_running = False
    try:
        for _ in range(150):
            if server.poll() is not None:
                raise RuntimeError("Backend exited during startup. See its output above.")
            if live_status() == "ready":
                leave_running = True
                print(f"The updated studio API is ready at {BASE}.", flush=True)
                return "ready", None if background else server
            time.sleep(0.2)
        raise RuntimeError("Startup timed out. See the backend output above.")
    finally:
        if not leave_running and server.poll() is None:
            server.terminate()
            server.wait()


def main(background=False):
    # Both the dev launcher and an open editor can request an update.
    with (BACKEND / "data/.studio-start.lock").open("a") as guard:
        fcntl.flock(guard, fcntl.LOCK_EX)
        status, server = ensure_backend(background)
    if server is not None:
        try:
            server.wait()
        finally:
            if server.poll() is None:
                server.terminate()
                server.wait()
    return status


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--background", action="store_true", help="Leave the verified API running after startup.")
    parser.add_argument("--ensure-voice", action="store_true", help="Require the streaming voice API.")
    try:
        args = parser.parse_args()
        status = main(args.background or args.ensure_voice)
        if args.ensure_voice and status != "ready":
            sys.exit(75 if status == "busy" else 1)
    except KeyboardInterrupt:
        pass
    except (OSError, ValueError, KeyError, RuntimeError, subprocess.SubprocessError) as exc:
        sys.exit(f"KKD Studio: {exc}")
