import os
import json
import re
import secrets
import subprocess
import threading
import time
import uuid

from fastapi import FastAPI, Header, HTTPException, Request
from starlette.concurrency import run_in_threadpool

app = FastAPI(docs_url=None, redoc_url=None)
slots = threading.BoundedSemaphore(2)
IMAGE = os.getenv("RUNNER_IMAGE", "reviewx-sandbox:local")


def execute(suite, archive):
    name = "reviewx-test-" + uuid.uuid4().hex
    start = time.monotonic()
    command = ["docker", "run", "--rm", "-i", "--pull=never", "--name", name,
               "--network=none", "--read-only", "--cap-drop=ALL", "--security-opt=no-new-privileges",
               "--pids-limit=64", "--cpus=1", "--memory=384m", "--memory-swap=384m",
               "--user=65534:65534", "--tmpfs=/work:rw,nosuid,nodev,noexec,size=128m,mode=1777",
               "--tmpfs=/tmp:rw,nosuid,nodev,noexec,size=32m,mode=1777", "--log-driver=none",
               "--ulimit", "nofile=256:256", IMAGE, suite]
    child = subprocess.Popen(command, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
    output = bytearray()
    truncated = False

    def feed():
        try:
            child.stdin.write(archive)
        except BrokenPipeError:
            pass
        finally:
            child.stdin.close()

    def drain():
        nonlocal truncated
        with child.stdout:
            for block in iter(lambda: child.stdout.read(8192), b""):
                room = 200000 - len(output)
                if room > 0:
                    output.extend(block[:room])
                truncated |= len(block) > max(0, room)

    writer = threading.Thread(target=feed, daemon=True)
    reader = threading.Thread(target=drain, daemon=True)
    writer.start()
    reader.start()
    try:
        code = child.wait(timeout=70)
        if code == 125:
            raise HTTPException(503, "Docker could not start a test container.")
        status = "passed" if code == 0 else "failed"
    except subprocess.TimeoutExpired:
        status, code = "timed out", None
    finally:
        if child.poll() is None:
            try:
                subprocess.run(["docker", "rm", "-f", name], capture_output=True, timeout=12)
            finally:
                child.kill()
                child.wait(timeout=5)
        writer.join(timeout=2)
        reader.join(timeout=2)
    log = output.decode(errors="replace")
    try:
        result = json.loads(log.splitlines()[-1])
        status = result.get("status", status)
        checks = result.get("checks", [])
        summary = result.get("summary", {})
        log = "\n\n".join(f"[{row.get('status','unknown').upper()}] {row.get('name','Check')}: {row.get('summary','')}\n{row.get('output','')}".rstrip() for row in checks)
    except (json.JSONDecodeError, IndexError, AttributeError):
        checks, summary = [], {}
    return {"status": status, "suite": suite, "seconds": round(time.monotonic() - start, 1),
            "exit_code": code, "summary": summary, "checks": checks,
            "output": log + ("\n[output truncated]" if truncated else "")}


@app.post("/test/{suite}")
async def run(suite: str, request: Request, authorization: str = Header("")):
    key = os.getenv("RUNNER_SECRET")
    if not key or not secrets.compare_digest(authorization, "Bearer " + key):
        raise HTTPException(403)
    if suite not in ("auto", "python", "node", "go", "rust", "java", "dotnet", "ruby", "php", "lint", "types", "security"):
        raise HTTPException(422)
    if not slots.acquire(blocking=False):
        raise HTTPException(429)
    try:
        archive = bytearray()
        async for chunk in request.stream():
            archive.extend(chunk)
            if len(archive) > 12 * 1024 * 1024:
                raise HTTPException(413)
        return await run_in_threadpool(execute, suite, archive)
    finally:
        slots.release()
