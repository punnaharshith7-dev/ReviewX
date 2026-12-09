import io
import os
import tarfile
import tempfile
from contextlib import contextmanager
from unittest.mock import patch

import httpx
import pytest
from fastapi.testclient import TestClient

# Keep test sessions and credentials outside the developer's workspace state.
test_dir = tempfile.TemporaryDirectory()
os.environ["REVIEWX_STATE"] = test_dir.name
os.environ["DATABASE_URL"] = "sqlite:///" + test_dir.name.replace("\\", "/") + "/review.db"
from backend import demo, github, main
from backend.analysis import added_lines, analyze

HEADERS = {"X-ReviewX-Request": "studio"}


@pytest.fixture
def studio():
    with TestClient(main.app, headers=HEADERS) as client:
        yield client


def test_demo_review_flow_and_ownership(studio):
    assert studio.get("/api/repos").status_code == 401
    assert studio.post("/api/auth/demo").json()["demo"]
    repo = studio.get("/api/repos").json()["items"][0]["name"]
    first = studio.get("/api/pulls", params={"repo": repo}).json()["items"][0]
    review = studio.post("/api/reviews", json={"repo": repo, "number": first["number"]}).json()
    assert [(r["category"], r["line"]) for r in review["findings"]] == [("Security",25),("Bug",17),("Quality",8)]
    route = "/api/reviews/" + review["id"]
    assert studio.post(route + "/publish", json={"ids": ["wrong"]}).status_code == 422
    assert studio.post(route + "/publish", json={"ids": [review["findings"][0]["id"]]}).json()["publication"] == "demo"
    assert studio.get("/api/reviews").json()[0]["id"] == review["id"]
    with TestClient(main.app, headers=HEADERS) as stranger:
        stranger.post("/api/auth/demo")
        assert stranger.get(route).status_code == 404
    assert studio.post("/api/logout").is_success
    assert studio.get(route).status_code == 401


def test_write_origin_and_header(studio):
    assert studio.post("/api/auth/demo", headers={"Origin":"https://unrelated.invalid"}).status_code == 403
    assert studio.post("/api/auth/demo", headers={"X-ReviewX-Request":""}).status_code == 403


def test_hunks_and_redaction():
    diff = "@@ -1 +8,2 @@\n-old\n+new\n context\n@@ -10 +22 @@\n+password = 'private-example'"
    assert [n for n,_ in added_lines(diff)] == [8,22]
    report = analyze({}, [{"filename":"cli.py","patch":diff}], 1, demo=True)
    assert "private-example" not in str(report)
    assert report["findings"][0]["line"] == 22
    assert not analyze({}, [{"filename":".env","patch":diff}],1,True)["files"][0]["patch"]


def test_llm_locations_and_fallback(monkeypatch):
    monkeypatch.setenv("LLM_API_KEY","test-only")
    row = {"path":"src/health.py","line":1,"severity":"medium","category":"Bug","title":"Example",
           "detail":"Details","fix":"Fix","replacement":None}
    import json
    message = {"findings":[row,{**row,"line":490}]}
    reply = httpx.Response(200,request=httpx.Request("POST","https://example.invalid"),
                           json={"choices":[{"message":{"content":json.dumps(message)}}]})
    with patch("backend.analysis.httpx.post",return_value=reply):
        result = analyze({},[{"filename":"src/health.py","patch":"@@ -0,0 +1,1 @@\n+health = fetch()"}],1,provider={"key":"test","url":"https://example.invalid/v1","model":"test"})
        assert len(result["findings"]) == 1 and result["engine"].startswith("AI")
    with patch("backend.analysis.httpx.post",side_effect=httpx.ConnectError("offline")):
        result = analyze({},demo.FILES[128],3,provider={"key":"test","url":"https://example.invalid/v1","model":"test"})
        assert len(result["findings"]) >= 3 and result["engine"] == "Built-in checks"


def test_github_review_posts_selected_lines_once(studio, monkeypatch):
    pr = {"number":9,"title":"Change client","user":{"login":"pilot"},"head":{"ref":"test","sha":"a"*40},
          "base":{"ref":"main"},"changed_files":1}
    posted = []

    def handler(request):
        if request.url.path == "/user":
            return httpx.Response(200,json={"id":101,"login":"pilot"})
        if request.url.path.endswith("/files"):
            return httpx.Response(200,json=[demo.FILES[128][1]])
        if request.method == "POST" and request.url.path.endswith("/reviews"):
            import json
            posted.append(json.loads(request.content))
            return httpx.Response(200,json={"html_url":"https://github.com/example/repo/pull/9#pullrequestreview-1"})
        return httpx.Response(200,json=pr)

    @contextmanager
    def client(_):
        with httpx.Client(transport=httpx.MockTransport(handler),base_url="https://api.github.com") as api:
            yield api

    monkeypatch.setattr(github,"client",client)
    monkeypatch.delenv("LLM_API_KEY",raising=False)
    assert studio.post("/api/auth/token",json={"token":"offline-fixture-token"}).is_success
    review = studio.post("/api/reviews",json={"repo":"example/repo","number":9}).json()
    path = "/api/reviews/"+review["id"]+"/publish"
    ids = {"ids":[review["findings"][0]["id"]]}
    pr["head"]["sha"] = "b"*40
    assert studio.post(path,json=ids).status_code == 409
    pr["head"]["sha"] = "a"*40
    assert studio.post(path,json=ids).is_success
    assert studio.post(path,json=ids).is_success
    assert len(posted)==1
    assert posted[0]["comments"][0]["position"]==3


def test_sample_sandbox_archive_matches_review():
    with tarfile.open(fileobj=io.BytesIO(main.demo_archive(128)), mode="r:gz") as tar:
        assert b"queue=[]" in tar.extractfile("sample/src/deploy.py").read()
        assert "sample/tests/test_deploy.py" in tar.getnames()
