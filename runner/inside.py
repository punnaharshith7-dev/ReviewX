"""Bounded, offline test and quality-check entrypoint for the disposable container."""
import json
import os
import re
import shutil
import subprocess
import sys
import tarfile
import time
from pathlib import Path, PurePosixPath

root = Path("/work/repo")
root.mkdir()
size = 0
seen = set()
with tarfile.open(fileobj=sys.stdin.buffer, mode="r|gz") as archive:
    for index, item in enumerate(archive):
        path = PurePosixPath(item.name)
        if index >= 15000 or path.is_absolute() or ".." in path.parts:
            sys.exit("Archive path or entry limit exceeded.")
        if not item.isfile() or len(path.parts) < 2 or ".git" in path.parts:
            continue
        dest = root.joinpath(*path.parts[1:])
        if dest in seen:
            continue
        seen.add(dest)
        size += item.size
        if size > 100 * 1024 * 1024 or item.size > 16 * 1024 * 1024:
            sys.exit("Archive exceeds the extracted size limit.")
        dest.parent.mkdir(parents=True, exist_ok=True)
        source = archive.extractfile(item)
        if source is None:
            continue
        with source, dest.open("xb") as target:
            shutil.copyfileobj(source, target)
os.chdir(root)
os.environ.update({"CI": "true", "GOTOOLCHAIN": "local", "GOPROXY": "off", "GOSUMDB": "off",
                   "CARGO_NET_OFFLINE": "true", "DOTNET_CLI_TELEMETRY_OPTOUT": "1", "COMPOSER_DISABLE_NETWORK": "1",
                   "HOME": "/tmp", "npm_config_offline": "true"})

files = [p for p in root.rglob("*") if p.is_file() and not any(x in {".git", "node_modules", ".venv", "vendor", "target", "bin", "obj"} for x in p.parts)]
names = {p.name.lower() for p in files}
packages = []
try:
    for package in root.rglob("package.json"):
        if "node_modules" not in package.parts:
            packages.append(json.loads(package.read_text(encoding="utf-8")))
except (OSError, json.JSONDecodeError):
    packages = []
has_python = bool(names & {"pyproject.toml", "setup.py", "setup.cfg", "requirements.txt"}) or any(p.suffix == ".py" for p in files)
has_node = bool(packages) or any(p.suffix in {".js", ".jsx", ".mjs", ".cjs", ".ts", ".tsx"} for p in files)
has_go = "go.mod" in names or any(p.suffix == ".go" for p in files)
has_rust = "cargo.toml" in names
has_java = bool(names & {"pom.xml", "gradlew"}) or any(p.suffix == ".java" for p in files)
has_dotnet = any(p.suffix in {".sln", ".csproj", ".fsproj"} for p in files)
has_ruby = "gemfile" in names or any(p.suffix == ".rb" for p in files)
has_php = "composer.json" in names or any(p.suffix == ".php" for p in files)

def run(label, command, tool=None, timeout=25):
    if tool and not shutil.which(tool):
        return {"name": label, "status": "unavailable", "summary": f"{tool} is not installed in this sandbox image.", "output": ""}
    remaining=deadline-time.monotonic()
    if remaining<=0:
        return {"name":label,"status":"unavailable","summary":"Skipped because the automatic run reached its time budget.","output":""}
    timeout=min(timeout,max(1,int(remaining)))
    try:
        result = subprocess.run(command, cwd=root, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                                text=True, errors="replace", timeout=timeout, env=os.environ.copy())
        output = result.stdout[-8000:]
        no_tests = result.returncode == 5 and label.startswith("Python · pytest")
        if result.returncode == 0 and re.search(r"(?:Ran\s+0\s+tests|#\s*tests\s+0|no test files|running\s+0\s+tests)",output,re.I):
            no_tests = True
        status = "no tests" if no_tests else "passed" if result.returncode == 0 else "failed"
        return {"name": label, "status": status, "summary": f"Exit code {result.returncode}", "exit_code": result.returncode, "output": output}
    except subprocess.TimeoutExpired as error:
        output = error.stdout or ""
        if isinstance(output, bytes): output = output.decode(errors="replace")
        return {"name": label, "status": "timed out", "summary": f"Stopped after {timeout} seconds.", "output": output[-24000:]}
    except (OSError, ValueError) as error:
        return {"name": label, "status": "unavailable", "summary": str(error)[:300], "output": ""}

test_commands = []
if has_python:
    if shutil.which("pytest"):
        test_commands.append(("Python · pytest", ["python", "-m", "pytest", "-q", "--disable-warnings", "-p", "no:cacheprovider"], "python"))
    else:
        test_commands.append(("Python · unittest", ["python", "-m", "unittest", "discover", "-v"], "python"))
if has_node:
    scripts = [p.get("scripts", {}) for p in packages]
    if any("test" in s for s in scripts) and shutil.which("npm"):
        test_commands.append(("Node · npm test", ["npm", "test"], "npm"))
    else:
        test_commands.append(("Node · node --test", ["node", "--test"], "node"))
if has_go: test_commands.append(("Go · go test ./...", ["go", "test", "./..."], "go"))
if has_rust: test_commands.append(("Rust · cargo test", ["cargo", "test", "--offline"], "cargo"))
if has_java:
    if (root / "mvnw").is_file(): test_commands.append(("Java · Maven test", ["sh", "./mvnw", "-o", "test"], "sh"))
    elif (root / "gradlew").is_file(): test_commands.append(("Java · Gradle test", ["sh", "./gradlew", "--offline", "test"], "sh"))
    else: test_commands.append(("Java · Maven test", ["mvn", "-o", "test"], "mvn"))
if has_dotnet: test_commands.append((".NET · dotnet test", ["dotnet", "test", "--no-restore"], "dotnet"))
if has_ruby:
    test_commands.append(("Ruby · bundle exec rake test", ["bundle", "exec", "rake", "test"], "bundle"))
if has_php:
    test_commands.append(("PHP · composer test", ["composer", "test", "--no-interaction"], "composer"))

tool = sys.argv[1]
if tool not in {"auto", "python", "node", "go", "rust", "java", "dotnet", "ruby", "php", "lint", "types", "security"}:
    sys.exit("Unknown check suite.")
results = []
deadline=time.monotonic()+58
if tool in {"auto", "python", "node", "go", "rust", "java", "dotnet", "ruby", "php"}:
    if tool == "auto":
        selected = test_commands
    else:
        prefix = {"python":"Python", "node":"Node", "go":"Go", "rust":"Rust", "java":"Java", "dotnet":".NET", "ruby":"Ruby", "php":"PHP"}[tool]
        selected = [spec for spec in test_commands if spec[0].startswith(prefix)]
        if not selected:
            results.append({"name": prefix + " tests", "status": "unavailable", "summary": "No matching project manifest or source files were found.", "output": ""})
    if tool == "auto" and not selected:
        results.append({"name": "Test discovery", "status": "unavailable", "summary": "No supported project manifest or source files were found.", "output": ""})
    for spec in selected:
        results.append(run(*spec))

lint_commands = []
if has_python:
    lint_commands.append(("Python · Ruff lint", ["ruff", "check", "."], "ruff"))
    lint_commands.append(("Python · Ruff format", ["ruff", "format", "--check", "."], "ruff"))
if has_node: lint_commands.append(("JavaScript/TypeScript · ESLint", ["eslint", "."], "eslint"))
if has_node: lint_commands.append(("JavaScript/TypeScript · Prettier", ["prettier", "--check", "."], "prettier"))
if has_go:
    lint_commands.append(("Go · go vet", ["go", "vet", "./..."], "go"))
    lint_commands.append(("Go · gofmt", ["sh", "-c", "test -z \"$(find . -name '*.go' -not -path './vendor/*' -print0 | xargs -0 -r gofmt -l)\""], "sh"))
if has_rust: lint_commands.append(("Rust · rustfmt", ["cargo", "fmt", "--check"], "cargo"))
if has_ruby: lint_commands.append(("Ruby · syntax", ["sh", "-c", "find . -name '*.rb' -not -path './vendor/*' -print0 | xargs -0 -r -n1 ruby -c"], "ruby"))
if has_php: lint_commands.append(("PHP · syntax", ["sh", "-c", "find . -name '*.php' -not -path './vendor/*' -print0 | xargs -0 -r -n1 php -l"], "php"))
if tool in {"auto", "lint"}:
    if lint_commands:
        results.extend(run(name, cmd, binary) for name, cmd, binary in lint_commands)
    else: results.append({"name":"Lint discovery","status":"unavailable","summary":"No supported languages found.","output":""})

type_commands = []
if has_python: type_commands.append(("Python · mypy", ["mypy", "--ignore-missing-imports", "."], "mypy"))
if has_node and any(p.suffix in {".ts", ".tsx"} for p in files): type_commands.append(("TypeScript · tsc", ["tsc", "--noEmit"], "tsc"))
if tool in {"auto", "types"}:
    if type_commands: results.extend(run(name, cmd, binary) for name, cmd, binary in type_commands)
    else: results.append({"name":"Type checks","status":"unavailable","summary":"No supported typed-language project found.","output":""})

if tool in {"auto", "security"}:
    results.append(run("Security · ReviewX static rules", ["python", "/opt/reviewx/checks.py", "security"], "python"))

counts = {status: sum(row["status"] == status for row in results) for status in ("passed", "failed", "timed out", "no tests", "unavailable")}
status = "failed" if counts["failed"] or counts["timed out"] else "passed" if results and not counts["unavailable"] else "partial"
print(json.dumps({"suite":tool,"status":status,"summary":counts,"checks":results,"seconds":0}))
sys.exit(1 if status == "failed" else 0)
