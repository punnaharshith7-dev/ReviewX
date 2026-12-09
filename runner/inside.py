"""Entrypoint in the disposable test container. Reads a GitHub tarball on stdin."""
import os
import shutil
import sys
import tarfile
from pathlib import Path, PurePosixPath

root = Path("/work/repo")
root.mkdir()
size = 0
with tarfile.open(fileobj=sys.stdin.buffer, mode="r|gz") as archive:
    for index, item in enumerate(archive):
        path = PurePosixPath(item.name)
        if index >= 15000 or path.is_absolute() or ".." in path.parts:
            sys.exit("Archive path or entry limit exceeded.")
        if not item.isfile() or len(path.parts) < 2 or ".git" in path.parts:
            continue
        size += item.size
        if size > 100 * 1024 * 1024 or item.size > 16 * 1024 * 1024:
            sys.exit("Archive exceeds the extracted size limit.")
        dest = root.joinpath(*path.parts[1:])
        dest.parent.mkdir(parents=True, exist_ok=True)
        with archive.extractfile(item) as source, dest.open("xb") as target:
            shutil.copyfileobj(source, target)
os.chdir(root)
if sys.argv[1] == "python":
    os.execvp("python", ["python", "-m", "pytest", "-q", "--disable-warnings", "-p", "no:cacheprovider"])
elif sys.argv[1] == "node":
    os.execvp("node", ["node", "--test"])
sys.exit("Unknown test suite.")
