REPO = "orbit-labs/mission-control"
PULLS = [
    {"number": 128, "title": "Refine the deployment pipeline", "author": "mira", "base": "main", "branch": "feat/deploy-pipeline", "sha": "a17f29c" + "0" * 33},
    {"number": 126, "title": "Add a health probe to the API", "author": "jules", "base": "main", "branch": "feat/health-probe", "sha": "92be8fa" + "0" * 33},
]
FILES = {
    128: [
        {"filename": "src/deploy.py", "status": "modified", "additions": 3, "deletions": 1,
         "patch": "@@ -17,2 +17,4 @@\n-def enqueue(job):\n+def enqueue(job, queue=[]):\n+    queue.append(job)\n+    return queue\n "},
        {"filename": "src/client.py", "status": "modified", "additions": 1, "deletions": 1,
         "patch": "@@ -24,2 +24,2 @@\n def fetch_status(url):\n-    return requests.get(url, timeout=5)\n+    return requests.get(url, timeout=5, verify=False)"},
        {"filename": "web/status.js", "status": "modified", "additions": 2, "deletions": 0,
         "patch": "@@ -7,1 +7,3 @@\n export function statusLabel(state) {\n+  debugger;\n+  return state.label;"},
    ],
    126: [
        {"filename": "src/health.py", "status": "added", "additions": 2, "deletions": 0,
         "patch": "@@ -0,0 +1,2 @@\n+def health():\n+    return {'status': 'ready'}"},
        {"filename": "src/config.py", "status": "modified", "additions": 1, "deletions": 1,
         "patch": "@@ -2 +2 @@\n-    retries = 3\n+    retries = 'three'"},
    ],
}
