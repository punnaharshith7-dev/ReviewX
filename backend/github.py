import re
from contextlib import contextmanager

import httpx
from fastapi import HTTPException

HEAD = re.compile(r"^[a-fA-F0-9]{40}$")


@contextmanager
def client(token):
    with httpx.Client(base_url="https://api.github.com", timeout=20,
                      headers={"Authorization": f"Bearer {token}", "Accept": "application/vnd.github+json",
                               "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "ReviewX-Studio"}) as api:
        yield api


def check(response):
    if response.is_success:
        return
    code = response.status_code
    message = {401: "GitHub rejected the credential. Reconnect your account.",
               403: "GitHub denied access or reached its rate limit.",
               404: "GitHub could not find this repository or pull request.",
               422: "GitHub could not attach this review. Refresh the pull request and review the latest revision.",
               429: "GitHub is rate limiting requests. Try again later."}.get(code, "GitHub could not complete the request.")
    raise HTTPException(code if code in (401, 403, 404, 422, 429) else 502, message)


def rate_limit(response):
    if response.status_code == 403 and response.headers.get("X-RateLimit-Remaining") == "0":
        reset = response.headers.get("X-RateLimit-Reset")
        raise HTTPException(429, "GitHub rate limit reached. " + (f"Try again after {reset}." if reset else "Try again later."))


def get(api, path, **params):
    response = api.get(path, params=params)
    rate_limit(response)
    check(response)
    return response.json()


def pull_info(item):
    return {"number": item["number"], "title": item["title"], "author": item["user"]["login"],
            "branch": item["head"]["ref"], "base": item["base"]["ref"], "sha": item["head"]["sha"]}


def snapshot(api, repo, number):
    path = f"/repos/{repo}/pulls/{number}"
    item = get(api, path)
    files = []
    total = item["changed_files"]
    for page in range(1, 7):
        batch = get(api, path + "/files", per_page=50, page=page)
        files.extend({key: row.get(key) for key in ("filename", "status", "additions", "deletions", "patch", "diff_hunk")} for row in batch)
        if len(batch) < 50 or len(files) >= total:
            break
    if get(api, path)["head"]["sha"] != item["head"]["sha"]:
        raise HTTPException(409, "This pull request changed during analysis. Start a fresh review.")
    return pull_info(item), files, total


def archive(api, repo, sha):
    # Credentials stay on api.github.com. The signed download is fetched separately.
    if not HEAD.fullmatch(sha):
        raise HTTPException(422, "Invalid commit.")
    response = api.get(f"/repos/{repo}/tarball/{sha}")
    rate_limit(response)
    if response.status_code not in (301, 302, 307):
        check(response)
        raise HTTPException(502, "GitHub did not return an archive.")
    location = httpx.URL(response.headers["location"])
    if location.scheme != "https" or location.host != "codeload.github.com":
        raise HTTPException(502, "Unexpected GitHub archive location.")
    data = bytearray()
    with httpx.stream("GET", location, timeout=30) as stream:
        check(stream)
        for chunk in stream.iter_bytes(65536):
            data.extend(chunk)
            if len(data) > 12 * 1024 * 1024:
                raise HTTPException(413, "This repository exceeds the 12 MiB sandbox archive limit.")
    return bytes(data)


def comment_line(patch, line, side):
    """Map a new-side source line to GitHub's per-file unified-diff position."""
    old = new = position = None
    for text in (patch or "").splitlines():
        match = re.match(r"^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@", text)
        if match:
            old, new, position = int(match[1]), int(match[2]), 0
            continue
        if position is None or text.startswith("\\"):
            continue
        position += 1
        if text.startswith("+"):
            if side == "RIGHT" and new == line:
                return position
            new += 1
        elif text.startswith("-"):
            if side == "LEFT" and old == line:
                return position
            old += 1
        else:
            if side == "RIGHT" and new == line:
                return position
            if side == "LEFT" and old == line:
                return position
            old += 1
            new += 1
    return None
