import base64
import hashlib
import io
import json
import os
import re
import secrets
import tarfile
import time
from contextlib import asynccontextmanager
from urllib.parse import urlencode, urlparse

import httpx
from fastapi import Depends, FastAPI, HTTPException, Query, Request
from fastapi import File, UploadFile
from fastapi.responses import FileResponse, JSONResponse, RedirectResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field, SecretStr
from sqlalchemy import delete, select, update
from sqlalchemy.orm import Session
from starlette.exceptions import HTTPException as StarletteHTTPException

from . import demo, github
from .analysis import analyze, redact
from .codebase import analyze_zip
from .store import Base, Login, Review, Setting, ROOT, cipher, database, digest, engine

ORIGIN = os.getenv("APP_ORIGIN", "http://localhost:8000").rstrip("/")
COOKIE_SECURE = ORIGIN.startswith("https:")
COOKIE = "reviewx_session"
REPO_PATTERN = re.compile(r"^[a-zA-Z0-9_.-]+/[a-zA-Z0-9_.-]+$")


@asynccontextmanager
async def lifespan(app):
    Base.metadata.create_all(engine)
    try:
        yield
    finally:
        engine.dispose()


app = FastAPI(title="ReviewX", lifespan=lifespan)


@app.middleware("http")
async def origin_guard(request, call_next):
    if request.method in {"POST", "PUT", "PATCH", "DELETE"}:
        origin = request.headers.get("origin")
        if request.headers.get("sec-fetch-site") == "cross-site" or (origin and origin != ORIGIN and
                not (not COOKIE_SECURE and urlparse(origin).hostname in {"localhost", "127.0.0.1"} and
                     urlparse(ORIGIN).hostname in {"localhost", "127.0.0.1"})):
            return JSONResponse({"detail": "Request origin does not match this workspace."}, 403)
        if request.headers.get("x-reviewx-request") != "studio":
            return JSONResponse({"detail": "Missing workspace request header."}, 403)
    response = await call_next(request)
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["Referrer-Policy"] = "no-referrer"
    response.headers["X-Frame-Options"] = "DENY"
    if request.url.path.startswith("/api/"):
        response.headers["Cache-Control"] = "no-store"
    return response


@app.exception_handler(httpx.RequestError)
async def upstream_error(request, exc):
    return JSONResponse({"detail": "The upstream service could not be reached. Try again shortly."}, 502)


def who(request: Request, db: Session = Depends(database)):
    login = db.get(Login, digest(request.cookies.get(COOKIE, "")))
    if not login or login.expires < time.time():
        raise HTTPException(401, "Sign in to open your workspace.")
    return login


def token(login):
    return cipher.decrypt(login.token.encode()).decode()


def settings(login, db):
    row = db.get(Setting, login.owner)
    return row.values if row else {}


def ai_config(login, db):
    saved = settings(login, db)
    key = saved.get("llm_api_key") or os.getenv("LLM_API_KEY", "")
    if not key:
        return None
    return {"key": key, "url": (saved.get("llm_base_url") or os.getenv("LLM_BASE_URL", "https://api.openai.com/v1")).rstrip("/"),
            "model": saved.get("llm_model") or os.getenv("LLM_MODEL", "gpt-4o-mini")}


def session_info(login, db):
    saved = settings(login, db)
    return {"login": login.login, "demo": login.demo, "ai": bool(saved.get("llm_api_key") or os.getenv("LLM_API_KEY")),
            "sandbox": bool(os.getenv("RUNNER_URL") and os.getenv("RUNNER_SECRET")),
            "connected": bool(login.demo or login.token), "github_app": bool(os.getenv("GITHUB_CLIENT_ID") and os.getenv("GITHUB_CLIENT_SECRET")),
            "llm_model": saved.get("llm_model") or os.getenv("LLM_MODEL", "gpt-4o-mini"),
            "llm_base_url": saved.get("llm_base_url") or os.getenv("LLM_BASE_URL", "https://api.openai.com/v1")}


def sign_in(db, identity=None, value="", redirect=False):
    opaque = secrets.token_urlsafe(32)
    login = Login(id=digest(opaque), owner=str(identity["id"]) if identity else "demo-" + secrets.token_hex(12),
                  login=identity["login"] if identity else "Demo pilot", demo=identity is None,
                  token=cipher.encrypt(value.encode()).decode() if value else "", expires=int(time.time()) + 86400)
    expired = Login.expires < int(time.time())
    expired_demos = select(Login.owner).where(expired, Login.demo.is_(True))
    db.execute(delete(Review).where(Review.owner.in_(expired_demos)))
    db.execute(delete(Login).where(expired))
    db.add(login)
    db.commit()
    response = RedirectResponse("/studio", status_code=303) if redirect else JSONResponse(session_info(login, db))
    response.set_cookie(COOKIE, opaque, max_age=86400, httponly=True, secure=COOKIE_SECURE, samesite="lax", path="/")
    return response


@app.get("/api/health")
def health():
    return {"status": "ok"}


@app.get("/api/config")
def config():
    return {"oauth": bool(os.getenv("GITHUB_CLIENT_ID") and os.getenv("GITHUB_CLIENT_SECRET"))}


@app.get("/api/session")
def session(login=Depends(who), db: Session = Depends(database)):
    return session_info(login, db)


@app.get("/api/settings")
def read_settings(login=Depends(who), db: Session = Depends(database)):
    return session_info(login, db)


class Preferences(BaseModel):
    llm_api_key: SecretStr | None = Field(default=None, max_length=1024)
    llm_model: str = Field(min_length=1, max_length=120)
    llm_base_url: str = Field(min_length=8, max_length=400)


@app.put("/api/settings")
def save_settings(body: Preferences, login=Depends(who), db: Session = Depends(database)):
    saved = settings(login, db)
    key = body.llm_api_key.get_secret_value().strip() if body.llm_api_key else ""
    if key:
        saved["llm_api_key"] = key
    base = body.llm_base_url.strip().rstrip("/")
    parsed = urlparse(base)
    if parsed.scheme != "https" and parsed.hostname not in {"localhost", "127.0.0.1"}:
        raise HTTPException(422, "Use HTTPS for the AI provider URL.")
    if parsed.scheme not in {"http", "https"} or not parsed.netloc or parsed.username or parsed.password:
        raise HTTPException(422, "Enter a valid AI provider URL.")
    saved.update({"llm_model": body.llm_model.strip(), "llm_base_url": base})
    row = db.get(Setting, login.owner)
    if row:
        row.values = saved
    else:
        db.add(Setting(owner=login.owner, values=saved))
    db.commit()
    return session_info(login, db)


@app.post("/api/auth/demo")
def demo_login(db: Session = Depends(database)):
    return sign_in(db)


class Credential(BaseModel):
    token: SecretStr = Field(min_length=10, max_length=1024)


@app.post("/api/auth/token")
def token_login(body: Credential, db: Session = Depends(database)):
    value = body.token.get_secret_value().strip()
    with github.client(value) as api:
        identity = github.get(api, "/user")
    return sign_in(db, identity, value)


@app.get("/api/auth/github")
def oauth():
    if not config()["oauth"]:
        raise HTTPException(503, "Configure GitHub OAuth or sign in with a fine-grained token.")
    state, verifier = secrets.token_urlsafe(32), secrets.token_urlsafe(48)
    challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).rstrip(b"=").decode()
    params = {"client_id": os.environ["GITHUB_CLIENT_ID"], "state": state, "scope": "repo",
              "redirect_uri": ORIGIN + "/api/auth/callback", "code_challenge": challenge, "code_challenge_method": "S256"}
    response = RedirectResponse("https://github.com/login/oauth/authorize?" + urlencode(params))
    response.set_cookie("rx_oauth", cipher.encrypt(json.dumps([state, verifier]).encode()).decode(),
                        max_age=600, httponly=True, secure=COOKIE_SECURE, samesite="lax", path="/api/auth/callback")
    return response


@app.get("/api/auth/callback")
def callback(request: Request, code: str = "", state: str = "", db: Session = Depends(database)):
    try:
        saved, verifier = json.loads(cipher.decrypt(request.cookies.get("rx_oauth", "").encode(), ttl=600))
    except Exception:
        return RedirectResponse("/signin?error=oauth")
    if not code or not secrets.compare_digest(saved, state):
        return RedirectResponse("/signin?error=oauth")
    exchange = httpx.post("https://github.com/login/oauth/access_token", headers={"Accept": "application/json"},
                          data={"client_id": os.getenv("GITHUB_CLIENT_ID"), "client_secret": os.getenv("GITHUB_CLIENT_SECRET"),
                                "code": code, "code_verifier": verifier, "redirect_uri": ORIGIN + "/api/auth/callback"}, timeout=20)
    value = exchange.json().get("access_token") if exchange.is_success else None
    if not value:
        return RedirectResponse("/signin?error=oauth")
    with github.client(value) as api:
        identity = github.get(api, "/user")
    response = sign_in(db, identity, value, redirect=True)
    response.delete_cookie("rx_oauth", path="/api/auth/callback")
    return response


@app.post("/api/logout")
def logout(login=Depends(who), db: Session = Depends(database)):
    if login.demo:
        db.execute(delete(Review).where(Review.owner == login.owner))
    db.delete(login)
    db.commit()
    response = JSONResponse({"ok": True})
    response.delete_cookie(COOKIE)
    return response


@app.get("/api/repos")
def repositories(page: int = Query(1, ge=1, le=1000), login=Depends(who)):
    if login.demo:
        return {"items": [{"name": demo.REPO, "private": False}] if page == 1 else [], "more": False}
    with github.client(token(login)) as api:
        rows = github.get(api, "/user/repos", sort="updated", per_page=50, page=page)
    return {"items": [{"name": r["full_name"], "private": r["private"]} for r in rows], "more": len(rows) == 50}


def valid_repo(repo):
    if not REPO_PATTERN.fullmatch(repo) or any(s in (".", "..") for s in repo.split("/")):
        raise HTTPException(422, "Choose a valid owner/repository.")


@app.get("/api/pulls")
def pulls(repo: str, page: int = Query(1, ge=1, le=1000), login=Depends(who)):
    valid_repo(repo)
    if login.demo:
        return {"items": demo.PULLS if repo == demo.REPO and page == 1 else [], "more": False}
    with github.client(token(login)) as api:
        rows = github.get(api, f"/repos/{repo}/pulls", state="open", per_page=50, page=page)
    return {"items": [github.pull_info(r) for r in rows], "more": len(rows) == 50}


class Target(BaseModel):
    repo: str = Field(max_length=250)
    number: int = Field(ge=1)


def card(review):
    return {"id": review.id, "repo": review.repo, "number": review.number, "created": review.created,
            "title": review.report["pull"]["title"], "count": len(review.report["findings"]),
            "sha": review.sha, "publication": review.publication}


def full(review):
    return {**card(review), **review.report, "test": review.test}


def owned(review_id: str, login=Depends(who), db: Session = Depends(database)):
    review = db.get(Review, review_id)
    if not review or review.owner != login.owner:
        raise HTTPException(404, "Review not found.")
    return review


@app.get("/api/reviews")
def history(login=Depends(who), db: Session = Depends(database)):
    rows = db.scalars(select(Review).where(Review.owner == login.owner).order_by(Review.created.desc(), Review.id.desc()).limit(100))
    return [card(row) for row in rows]


@app.get("/api/reviews/{review_id}")
def read_review(review=Depends(owned)):
    return full(review)


@app.post("/api/codebase/analyze")
async def analyze_codebase(file: UploadFile = File(...), login=Depends(who)):
    if not file.filename or not file.filename.lower().endswith(".zip"):
        raise HTTPException(415, "Choose a ZIP archive of your project folder.")
    chunks=[]
    size=0
    while True:
        chunk=await file.read(1024*1024)
        if not chunk: break
        size+=len(chunk)
        if size>24*1024*1024:
            raise HTTPException(413,"ZIP upload exceeds the 24 MiB limit.")
        chunks.append(chunk)
    report=analyze_zip(b"".join(chunks),file.filename)
    report["owner"]=login.login
    return report


@app.post("/api/reviews")
def start(body: Target, login=Depends(who), db: Session = Depends(database)):
    valid_repo(body.repo)
    if login.demo:
        if body.repo != demo.REPO or body.number not in demo.FILES:
            raise HTTPException(404, "Sample pull request not found.")
        pr = next(p for p in demo.PULLS if p["number"] == body.number)
        files = demo.FILES[body.number]
        total = len(files)
    else:
        with github.client(token(login)) as api:
            pr, files, total = github.snapshot(api, body.repo, body.number)
    report = analyze(pr, files, total, login.demo, ai_config(login, db))
    review = Review(owner=login.owner, repo=body.repo, number=body.number, sha=pr["sha"], report=report)
    db.add(review)
    db.commit()
    return full(review)


def demo_archive(number):
    fixture = {"src/__init__.py": "", "tests/__init__.py": ""}
    if number == 128:
        fixture.update({"src/deploy.py": "def enqueue(job, queue=[]):\n    queue.append(job)\n    return queue\n",
                        "tests/test_deploy.py": "from src.deploy import enqueue\ndef test_independent_jobs():\n    enqueue('first')\n    assert enqueue('second') == ['second']\n"})
    else:
        fixture.update({"src/health.py": "def health():\n    return {'status':'ready'}\n",
                        "src/config.py": "def retries():\n    return 'three'\n",
                        "tests/test_health.py": "from src.health import health\ndef test_health():\n    assert health()['status'] == 'ready'\n",
                        "tests/test_config.py": "from src.config import retries\ndef test_retries_are_numeric():\n    assert retries() == 3\n"})
    buf = io.BytesIO()
    with tarfile.open(fileobj=buf, mode="w:gz") as tar:
        for name, source in fixture.items():
            data = source.encode()
            member = tarfile.TarInfo("sample/" + name)
            member.size = len(data)
            tar.addfile(member, io.BytesIO(data))
    return buf.getvalue()


class Suite(BaseModel):
    suite: str = Field(pattern="^(python|node)$")


@app.post("/api/reviews/{review_id}/tests")
def run_tests(body: Suite, review=Depends(owned), login=Depends(who), db: Session = Depends(database)):
    url, secret = os.getenv("RUNNER_URL"), os.getenv("RUNNER_SECRET")
    if not url or not secret:
        raise HTTPException(503, "Start the Docker Compose stack to enable sandbox tests.")
    if login.demo:
        data = demo_archive(review.number)
    else:
        with github.client(token(login)) as api:
            pr = github.get(api, f"/repos/{review.repo}/pulls/{review.number}")
            if pr["head"]["sha"] != review.sha or not pr["head"]["repo"]:
                raise HTTPException(409, "The branch changed or was removed. Start a new review.")
            data = github.archive(api, pr["head"]["repo"]["full_name"], review.sha)
    result = httpx.post(url.rstrip("/") + "/test/" + body.suite, content=data,
                        headers={"Authorization": "Bearer " + secret}, timeout=110)
    if not result.is_success:
        raise HTTPException(503, "The sandbox runner is busy or unavailable. Check the runner service and image.")
    review.test = result.json()
    review.test = {**review.test, "output": redact(review.test["output"])}
    db.commit()
    return full(review)


class Selection(BaseModel):
    ids: list[str] = Field(max_length=50)


@app.post("/api/reviews/{review_id}/publish")
def publish(body: Selection, review=Depends(owned), login=Depends(who), db: Session = Depends(database)):
    selected = set(body.ids)
    rows = [f for f in review.report["findings"] if f["id"] in selected]
    if not rows or len(rows) != len(selected):
        raise HTTPException(422, "Select between one and fifty findings in this review.")
    if review.publication and review.publication != "pending":
        return full(review)
    if login.demo:
        review.publication = "demo"
        review.report = {**review.report, "published_ids": [f["id"] for f in rows]}
        db.commit()
        return full(review)
    marker = f"<!-- reviewx:{review.id} -->"
    with github.client(token(login)) as api:
        path = f"/repos/{review.repo}/pulls/{review.number}"
        if review.publication == "pending":
            for page in range(1, 11):
                entries = github.get(api, path + "/reviews", per_page=100, page=page)
                found = next((x for x in entries if marker in (x.get("body") or "") and
                              str((x.get("user") or {}).get("id")) == login.owner), None)
                if found:
                    review.publication = found["html_url"]
                    db.commit()
                    return full(review)
                if len(entries) < 100:
                    break
            raise HTTPException(409, "The previous submission is unconfirmed. Check the GitHub review before retrying.")
        if github.get(api, path)["head"]["sha"] != review.sha:
            raise HTTPException(409, "The pull request has new commits. Analyze it again before posting.")
        claimed = db.execute(update(Review).where(Review.id == review.id, Review.publication == "").values(
            publication="pending", report={**review.report, "published_ids": [f["id"] for f in rows]}))
        db.commit()
        if claimed.rowcount != 1:
            raise HTTPException(409, "Another submission is in progress.")
        comments = []
        for finding in rows:
            comment = f"**{finding['title']}** ({finding['severity']})\n\n{finding['detail']}\n\n{finding['fix']}"
            replacement = finding["replacement"]
            if replacement and "\x60\x60\x60" not in replacement:
                comment += "\n\n\x60\x60\x60suggestion\n" + replacement + "\n\x60\x60\x60"
            file = next((f for f in review.report["files"] if f["filename"] == finding["path"]), None)
            position = github.comment_line(file.get("patch") if file else "", finding["line"], "RIGHT")
            if position is None:
                raise HTTPException(422, f"{finding['path']}:{finding['line']} is no longer present in the review diff.")
            comments.append({"path": finding["path"], "position": position, "body": comment})
        response = api.post(path + "/reviews", json={"commit_id": review.sha, "event": "COMMENT",
                            "body": f"ReviewX · {len(rows)} selected finding(s)\n\n{marker}", "comments": comments})
        if 400 <= response.status_code < 500:
            review.publication = ""
            db.commit()
        github.check(response)
        review.publication = response.json()["html_url"]
        db.commit()
    return full(review)


class StudioFiles(StaticFiles):
    async def get_response(self, path, scope):
        try:
            return await super().get_response(path, scope)
        except StarletteHTTPException as exc:
            if exc.status_code == 404 and path in ("signin", "studio"):
                return FileResponse(self.directory / "index.html")
            raise


DIST = ROOT / "frontend/dist"
if DIST.is_dir():
    app.mount("/", StudioFiles(directory=DIST, html=True), name="studio")
