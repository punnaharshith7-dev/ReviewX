"""Small, offline security scan. Reports locations only; never prints secret values."""
import re
import sys
from pathlib import Path

root = Path.cwd()
skip = {".git", "node_modules", ".venv", "vendor", "target", "dist", "build", "coverage", "__pycache__"}
patterns = [
    (re.compile(r"(?i)(password|api[_-]?key|access[_-]?token|client[_-]?secret)\s*[:=]\s*(['\"])[^'\"]{6,}\2"), "Possible hard-coded credential"),
    (re.compile(r"\b(?:gh[pousr]_[A-Za-z0-9_]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-[A-Za-z0-9_-]{20,}|AKIA[A-Z0-9]{16})\b"), "Possible exposed credential"),
    (re.compile(r"(?i)verify\s*=\s*False"), "TLS verification disabled"),
    (re.compile(r"\byaml\.load\s*\("), "Unsafe YAML loader needs review"),
    (re.compile(r"\bshell\s*=\s*True"), "Shell command execution needs review"),
    (re.compile(r"\beval\s*\("), "Dynamic evaluation needs review"),
    (re.compile(r"innerHTML\s*="), "HTML inserted without a visible safety check"),
]
issues = []
for path in root.rglob("*"):
    if not path.is_file() or any(part.lower() in skip for part in path.parts):
        continue
    try:
        if path.stat().st_size > 1024 * 1024:
            continue
        lines = path.read_text(encoding="utf-8-sig").splitlines()
    except (OSError, UnicodeError):
        continue
    for number, line in enumerate(lines, 1):
        for pattern, title in patterns:
            if pattern.search(line):
                issues.append((path.relative_to(root).as_posix(), number, title))
                break
        name=path.name.lower()
        dependency_risk = ((name.startswith("requirements") and name.endswith(".txt") and line.strip() and not line.lstrip().startswith(("#","-")) and not re.search(r"(?:===|==|~=|>=|<=|!=|>|<)",line) ) or
            (name=="cargo.toml" and re.search(r"(?i)^\s*(?:git|branch|rev)\s*=",line)) or
            (name=="gemfile" and (re.search(r"(?i)\bgit\s*:",line) or re.search(r"(?i)source\s+['\"]http://",line))) or
            (name in {"package.json","composer.json"} and re.search(r"(?i)(?:\"\*\"|\"latest\"|\"dev-[^\"]+\"|https?://|git\+)",line)))
        if dependency_risk:
            issues.append((path.relative_to(root).as_posix(),number,"Dependency source or version may be risky"))
        if len(issues) >= 300:
            break
    if len(issues) >= 300:
        break
for path, line, title in issues:
    print(f"{path}:{line}: {title}")
print(f"{len(issues)} potential security finding(s). Results need human review.")
sys.exit(1 if issues else 0)
