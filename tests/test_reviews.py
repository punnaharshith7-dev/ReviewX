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


def test_device_sessions_email_verification_and_alerts(studio,monkeypatch):
    identity={"id":991120,"login":"mailpilot"}
    def handler(request):
        if request.url.path=="/user": return httpx.Response(200,json=identity)
        return httpx.Response(200,json={})
    @contextmanager
    def client(_):
        with httpx.Client(transport=httpx.MockTransport(handler),base_url="https://api.github.com") as api:
            yield api
    sent=[]
    monkeypatch.setattr(github,"client",client)
    monkeypatch.setattr(main,"smtp_ready",lambda:True)
    monkeypatch.setattr(main,"send_email",lambda to,subject,body:sent.append((to,subject,body)))
    headers={"User-Agent":"Mozilla/5.0 (Windows NT 10.0; Win64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36"}
    assert studio.post("/api/auth/token",json={"token":"email-device-fixture-token"},headers=headers).is_success
    devices=studio.get("/api/devices").json()["items"]
    assert len(devices)==1 and devices[0]["current"] and devices[0]["label"]=="Chrome on Windows"
    assert studio.post("/api/notifications/email/verify",json={"email":"pilot@example.test"}).is_success
    import re
    code=re.search(r"\b(\d{6})\b",sent[-1][2]).group(1)
    result=studio.post("/api/notifications/email/confirm",json={"code":code})
    assert result.is_success and result.json()["email_verified"]
    assert studio.put("/api/notifications",json={"email_updates":True,"email_login_alerts":True,"email_account_updates":True}).is_success
    assert studio.put("/api/profile",json={"display_name":"Pilot","avatar_gender":"neutral","skin_tone":"medium"}).is_success
    assert sent[-1][0]=="pilot@example.test" and "Profile updated" in sent[-1][1]
    first=devices[0]["id"]
    assert studio.post("/api/auth/token",json={"token":"email-device-fixture-token"},headers=headers).is_success
    assert "New sign-in" in sent[-1][1]
    devices=studio.get("/api/devices").json()["items"]
    assert len(devices)==2 and sum(x["current"] for x in devices)==1
    assert studio.delete("/api/devices/"+first).is_success
    assert len(studio.get("/api/devices").json()["items"])==1


def test_email_is_branded_html_with_plain_text_fallback(monkeypatch):
    monkeypatch.setenv("SMTP_HOST","smtp.example.test")
    monkeypatch.setenv("SMTP_FROM","ReviewX <reviewx@example.test>")
    monkeypatch.setenv("SMTP_PORT","587")
    monkeypatch.setenv("SMTP_USERNAME","reviewx@example.test")
    monkeypatch.setenv("SMTP_PASSWORD","abcd efgh ijkl mnop")
    sent=[];auth=[]
    class FakeSMTP:
        def __init__(self,*args,**kwargs): pass
        def __enter__(self): return self
        def __exit__(self,*args): pass
        def ehlo(self): pass
        def starttls(self,**kwargs): pass
        def login(self,user,password): auth.append((user,password))
        def send_message(self,message): sent.append(message)
    monkeypatch.setattr(main.smtplib,"SMTP",FakeSMTP)
    main.send_email("pilot@example.test","Verify your ReviewX email","Your code is 812304. <script>")
    assert auth==[("reviewx@example.test","abcdefghijklmnop")]
    parts={part.get_content_type():part.get_content() for part in sent[0].walk() if not part.is_multipart()}
    assert "Your code is 812304" in parts["text/plain"]
    assert "812304" in parts["text/html"] and "ReviewX" in parts["text/html"]
    assert "&lt;script&gt;" in parts["text/html"]
