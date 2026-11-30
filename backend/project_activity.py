import fcntl
import json
import uuid
from contextlib import contextmanager

from fastapi import HTTPException


@contextmanager
def json_write_lock(path):
    """Serialize short read-modify-write operations while other tools process media."""
    with path.with_suffix(".write.lock").open("a") as handle:
        fcntl.flock(handle, fcntl.LOCK_EX)
        yield


def write_json_file(path, data):
    temporary = path.with_name(f".{path.stem}.{uuid.uuid4().hex}.tmp")
    try:
        temporary.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
        temporary.replace(path)
    finally:
        temporary.unlink(missing_ok=True)


@contextmanager
def project_activity(project_file, *, deleting=False):
    """Allow simultaneous studio tools, but exclude deletion while they run."""
    # Project JSON is replaced by saves, so lock a separate, stable inode.
    lock_path = project_file.with_suffix(".lock")
    with lock_path.open("a") as handle:
        mode = fcntl.LOCK_EX if deleting else fcntl.LOCK_SH
        try:
            fcntl.flock(handle, mode | fcntl.LOCK_NB)
        except BlockingIOError:
            raise HTTPException(409, "This project is busy. Try again when its current task finishes.")
        if not project_file.is_file() and not deleting:
            raise HTTPException(404, "Project not found")
        yield
