import io
import json
import re
import tarfile
import zipfile
from collections import Counter
from pathlib import PurePosixPath
from fastapi import HTTPException

MAX_FILES = 4000
MAX_ARCHIVE = 24 * 1024 * 1024
MAX_FILE = 2 * 1024 * 1024
SKIP = {".git",".hg",".svn","node_modules",".venv","venv","__pycache__",".pytest_cache",".mypy_cache",".next","dist","build","coverage","vendor","target",".idea",".vscode"}
LANGUAGES = {".py":"Python",".pyi":"Python",".js":"JavaScript",".jsx":"JavaScript",".mjs":"JavaScript",".cjs":"JavaScript",".ts":"TypeScript",".tsx":"TypeScript",".java":"Java",".kt":"Kotlin",".go":"Go",".rs":"Rust",".c":"C",".h":"C/C++",".cc":"C++",".cpp":"C++",".hpp":"C++",".cs":"C#",".rb":"Ruby",".php":"PHP",".swift":"Swift",".scala":"Scala",".sh":"Shell",".bash":"Shell",".sql":"SQL",".r":"R",".lua":"Lua",".dart":"Dart",".ex":"Elixir",".exs":"Elixir",".erl":"Erlang",".hs":"Haskell",".clj":"Clojure",".cljs":"Clojure",".vue":"Vue",".svelte":"Svelte",".html":"HTML",".htm":"HTML",".css":"CSS",".scss":"SCSS",".sass":"SCSS",".less":"Less",".xml":"XML",".json":"JSON",".yaml":"YAML",".yml":"YAML",".toml":"TOML",".md":"Markdown",".mdx":"Markdown",".tf":"Terraform",".proto":"Protocol Buffers",".graphql":"GraphQL",".gql":"GraphQL",".pl":"Perl",".pm":"Perl",".m":"Objective-C",".mm":"Objective-C++"}
SPECIAL={"dockerfile":"Dockerfile","makefile":"Makefile","justfile":"Just","jenkinsfile":"Groovy","gemfile":"Ruby","rakefile":"Ruby"}
SECRET=re.compile(r"""(?i)(password|api[_-]?key|access[_-]?token|client[_-]?secret)\s*[:=]\s*(['"])([^'"]{6,})\2""")
TOKEN=re.compile(r"\b(?:gh[pousr]_[A-Za-z0-9_]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-[A-Za-z0-9_-]{20,}|AKIA[A-Z0-9]{16})\b")

def lang_for(path):
    return SPECIAL.get(path.name.lower(),LANGUAGES.get(path.suffix.lower()))

def findings(path,text,lang):
    found=[]
    for n,line in enumerate(text.splitlines(),1):
        s=line.strip()
        tests=[]
        if SECRET.search(line) or TOKEN.search(line): tests.append(("Security","High","Possible hard coded credential","Rotate it and load its replacement from a secret manager."))
        if lang=="Python" and re.search(r"verify\s*=\s*False",line): tests.append(("Security","High","TLS verification is disabled","Enable certificate verification or configure a trusted CA."))
        if lang in {"Python","JavaScript","TypeScript","Java","Go","Ruby","PHP","C","C++","C#"} and re.search(r"\beval\s*\(",line): tests.append(("Security","High","Dynamic evaluation needs review","Check whether untrusted input can reach this evaluation."))
        if lang in {"JavaScript","TypeScript"} and "innerHTML" in line and "=" in line: tests.append(("Security","Medium","HTML inserted without a visible safety check","Sanitize untrusted markup or render it as text."))
        if lang=="Python" and re.search(r"yaml\.load\s*\(",line) and "SafeLoader" not in line: tests.append(("Security","High","YAML loader may construct objects","Use yaml.safe_load for untrusted YAML."))
        if lang=="Python" and "subprocess." in line and "shell=True" in line: tests.append(("Security","High","Shell command execution needs review","Pass a validated argument list and avoid invoking a shell with external values."))
        if lang in {"JavaScript","TypeScript"} and re.fullmatch(r"debugger\s*;?",s): tests.append(("Quality","Low","Debugger statement remains in source","Remove the debugging statement before shipping."))
        if re.search(r"\b(TODO|FIXME|XXX)\b",s,re.I): tests.append(("Maintainability","Low","Unresolved code marker","Resolve or track this item before release."))
        if lang=="Python" and re.match(r"except\s*:\s*(?:pass)?$",s): tests.append(("Bug","Medium","Broad exception handler","Catch the specific exceptions this operation can recover from."))
        if lang=="Python" and re.search(r"\bdef\s+\w+\s*\([^)]*=\s*(?:\[\s*\]|\{\s*\})",s): tests.append(("Bug","Medium","Mutable function default","Use None and create a fresh collection inside the function."))
        found.extend({"path":str(path),"line":n,"category":c,"severity":v,"title":t,"fix":f} for c,v,t,f in tests)
    return found

def dependency_findings(path,text):
    found=[];name=path.name.lower()
    def add(line,title,fix): found.append({"path":str(path),"line":line,"category":"Supply chain","severity":"Medium","title":title,"fix":fix})
    if name.startswith("requirements") and name.endswith(".txt"):
        for n,line in enumerate(text.splitlines(),1):
            value=line.strip()
            if not value or value.startswith(("#","-")): continue
            if re.search(r"(?i)(git\+|https?://|\s@\s*https?://)",value): add(n,"Dependency is installed from a direct URL","Prefer a reviewed package index release and lock its resolved version and hash." )
            elif not re.search(r"(?:===|==|~=|>=|<=|!=|>|<)",value): add(n,"Dependency version is not constrained","Pin dependencies in a lock file so installs resolve to reviewed versions." )
    elif name=="package.json":
        try:
            package=json.loads(text)
            for section in ("dependencies","devDependencies","optionalDependencies"):
                for package_name,version in (package.get(section,{}) or {}).items():
                    if isinstance(version,str) and (version in {"*","latest"} or re.search(r"(?i)^(?:git\+|https?://)",version)):
                        match=re.search(r"[\"']"+re.escape(package_name)+r"[\"']\s*:\s*[\"']"+re.escape(str(version))+r"[\"']",text)
                        add(text.count("\n",0,match.start())+1 if match else 1,"Dependency uses a floating or direct URL version","Use a reviewed registry release and commit the package lock file." )
        except (json.JSONDecodeError,AttributeError,TypeError): pass
    elif name=="cargo.toml":
        for n,line in enumerate(text.splitlines(),1):
            if re.search(r"(?i)^\s*(?:git|branch|rev)\s*=",line): add(n,"Rust dependency uses a mutable Git reference","Prefer a registry release or pin the Git dependency to an immutable commit." )
    elif name=="gemfile":
        for n,line in enumerate(text.splitlines(),1):
            if re.search(r"(?i)\bgit\s*:",line) or re.search(r"(?i)source\s+['\"]http://",line): add(n,"Ruby dependency uses a direct or insecure source","Use HTTPS and a reviewed released package version." )
    elif name=="composer.json":
        try:
            package=json.loads(text)
            for section in ("require","require-dev"):
                for package_name,version in (package.get(section,{}) or {}).items():
                    if isinstance(version,str) and (version=="*" or version.lower().startswith("dev-") or "http://" in version.lower()):
                        match=re.search(r"[\"']"+re.escape(package_name)+r"[\"']\s*:\s*[\"']"+re.escape(str(version))+r"[\"']",text)
                        add(text.count("\n",0,match.start())+1 if match else 1,"PHP dependency uses a floating or development version","Pin a reviewed stable release and commit composer.lock." )
        except (json.JSONDecodeError,AttributeError,TypeError): pass
    return found

def inspect(entries):
    count=total=blank=comments=todo=0
    languages=Counter(); extensions=Counter(); folders=Counter(); rows=[]; largest=[]; issues=[]
    comment={"Python":"#","Shell":"#","Ruby":"#","R":"#","JavaScript":"//","TypeScript":"//","Java":"//","Go":"//","Rust":"//","C":"//","C++":"//","C#":"//","Kotlin":"//","Swift":"//","Scala":"//","SQL":"--"}
    for name,data in entries:
        path=PurePosixPath(name)
        if path.is_absolute() or ".." in path.parts or any(x.lower() in SKIP for x in path.parts[:-1]) or not data or len(data)>MAX_FILE or b"\0" in data: continue
        try: text=data.decode("utf-8-sig")
        except UnicodeDecodeError: continue
        if len(text)>1000000: continue
        count+=1; total+=len(data)
        if total>60*1024*1024: raise HTTPException(413,"Project source exceeds the 60 MiB analysis limit.")
        lang=lang_for(path); ext=path.suffix.lower() or "[no extension]"; extensions[ext]+=1
        if lang: languages[lang]+=1
        parent=str(path.parent)
        if parent!=".": folders[parent]+=1
        lines=text.splitlines(); n=len(lines); b=sum(not x.strip() for x in lines); blank+=b
        token=comment.get(lang); c=sum(1 for x in lines if token and x.lstrip().startswith(token)); comments+=c
        rows.append({"path":str(path),"language":lang or "Text","lines":n,"loc":max(0,n-b-c),"bytes":len(data)})
        largest.append({"path":str(path),"lines":n,"bytes":len(data)})
        todo+=len(re.findall(r"\b(TODO|FIXME|XXX)\b",text,re.I))
        if lang: issues.extend(findings(path,text,lang))
        issues.extend(dependency_findings(path,text))
        if n>=500: issues.append({"path":str(path),"line":1,"category":"Maintainability","severity":"Medium","title":"Large source file","fix":"Consider separating distinct responsibilities into smaller modules."})
        longest=max((len(x.encode("utf-8")) for x in lines),default=0)
        if longest>160: issues.append({"path":str(path),"line":1,"category":"Maintainability","severity":"Low","title":"Long source line","fix":"Consider formatting this line for easier review."})
    if not count: raise HTTPException(422,"No readable source or text files were found.")
    dirs={str(PurePosixPath(r["path"]).parent) for r in rows if str(PurePosixPath(r["path"]).parent)!="."}
    return {"summary":{"files":count,"folders":len(dirs),"lines":sum(r["lines"] for r in rows),"loc":sum(r["loc"] for r in rows),"blank_lines":blank,"comment_lines":comments,"source_bytes":total,"todo":todo,"average_file_lines":round(sum(r["lines"] for r in rows)/count,1),"issues":len(issues)},"languages":[{"name":k,"files":v,"share":round(v*100/count,1)} for k,v in languages.most_common()],"extensions":[{"name":k,"files":v} for k,v in extensions.most_common(15)],"largest_files":sorted(largest,key=lambda r:-r["lines"])[:15],"folders":[{"path":k,"files":v} for k,v in folders.most_common(30)],"issues":sorted(issues,key=lambda x:({"High":0,"Medium":1,"Low":2}[x["severity"]],x["path"],x["line"]))[:500],"issue_count":len(issues),"file_rows":rows,"truncated":len(issues)>500}

def analyze_zip(data,filename):
    if len(data)>MAX_ARCHIVE: raise HTTPException(413,"ZIP upload exceeds the 24 MiB limit.")
    if not zipfile.is_zipfile(io.BytesIO(data)): raise HTTPException(415,"Choose a valid ZIP archive.")
    entries=[]; seen=set()
    try:
        with zipfile.ZipFile(io.BytesIO(data)) as archive:
            for item in archive.infolist():
                if item.is_dir(): continue
                path=PurePosixPath(item.filename)
                if path.is_absolute() or ".." in path.parts: raise HTTPException(422,"ZIP contains an unsafe file path.")
                if len(entries)>=MAX_FILES: raise HTTPException(413,"ZIP contains more than 4000 files.")
                if item.file_size>MAX_FILE: continue
                if item.file_size and not item.compress_size: raise HTTPException(422,"ZIP contains an invalid entry.")
                if item.compress_size and item.file_size/item.compress_size>150: continue
                if item.flag_bits&1: raise HTTPException(415,"Encrypted ZIP entries are not supported.")
                if any(p.lower() in SKIP for p in path.parts[:-1]): continue
                key="/".join(path.parts)
                if key in seen: continue
                seen.add(key)
                if not lang_for(path) and path.suffix.lower() not in {".txt",".log",".csv"} and path.name.lower() not in {".gitignore",".gitattributes",".editorconfig",".dockerignore",".env.example",".npmrc",".nvmrc"}: continue
                entries.append((key,archive.read(item)))
    except (zipfile.BadZipFile,RuntimeError): raise HTTPException(422,"ZIP is damaged or uses unsupported compression.")
    report=inspect(entries); report.update({"source":"zip","archive_name":PurePosixPath(filename).name[:120]})
    return report


def analyze_tarball(data, filename):
    """Analyze a GitHub source archive using the same bounded scanner as ZIP uploads."""
    if len(data)>MAX_ARCHIVE: raise HTTPException(413,"Repository archive exceeds the 24 MiB analysis limit.")
    entries=[]
    try:
        with tarfile.open(fileobj=io.BytesIO(data),mode="r:gz") as archive:
            for item in archive:
                if not item.isfile(): continue
                path=PurePosixPath(item.name)
                if path.is_absolute() or ".." in path.parts: raise HTTPException(422,"Repository archive contains an unsafe file path.")
                if len(entries)>=MAX_FILES: raise HTTPException(413,"Repository contains more than 4000 files.")
                if item.size>MAX_FILE or any(p.lower() in SKIP for p in path.parts[:-1]): continue
                if not lang_for(path) and path.suffix.lower() not in {".txt",".log",".csv"} and path.name.lower() not in {".gitignore",".gitattributes",".editorconfig",".dockerignore",".env.example",".npmrc",".nvmrc"}: continue
                source=archive.extractfile(item)
                if source: entries.append(("/".join(path.parts[1:]),source.read(MAX_FILE+1)))
    except (tarfile.TarError, OSError): raise HTTPException(422,"GitHub returned a damaged or unsupported source archive.")
    report=inspect(entries); report.update({"source":"github","archive_name":PurePosixPath(filename).name[:120]})
    return report
