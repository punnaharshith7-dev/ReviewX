# ReviewX

ReviewX is a GitHub pull request reviewer built with React, FastAPI, PostgreSQL, an OpenAI-compatible LLM API, and Docker. An animated optical-lens sequence introduces the site before sign-in. The opening supports skipping, replay, keyboard controls, and reduced motion.

## Start the full stack

From the project root with Docker Desktop or Docker Engine running, execute the following commands.

```sh
python scripts/setup.py
docker compose up --build -d
```

Open [ReviewX](http://localhost:8000). Choose **Explore demo**, then **Analyze PR**. The sample deployment PR has three findings and a failing Python regression test. The health probe PR has a passing test. Demo comments stay local.

The setup script creates a private `.env` with random database and runner credentials. PostgreSQL and the encryption key persist in Docker volumes. Use `docker compose stop` to stop the project while retaining your data.

## Connect GitHub

From **Get started**, enter a fine-grained GitHub token scoped to the repositories you want to review. Grant **Contents: read** and **Pull requests: read and write** to analyze, run tests, and post review comments. A read-only pull request grant supports analysis. The server encrypts credentials at rest and uses expiring HTTP-only session cookies.

Add a fine-grained token in the GitHub connection form to connect the repositories granted to that token. For an OAuth button, configure the optional GitHub OAuth App below. Add a personal AI key in the signed-in workspace under **Settings**.

For browser OAuth, register a GitHub OAuth App with homepage `http://localhost:8000` and callback `http://localhost:8000/api/auth/callback`. Set `GITHUB_CLIENT_ID` and `GITHUB_CLIENT_SECRET` in `.env`, then run `docker compose up -d studio`. The OAuth flow uses state and PKCE and requests the `repo` scope. Fine-grained tokens let you restrict repository access more closely.

## Enable contextual AI

Set `LLM_API_KEY`, `LLM_MODEL`, and `LLM_BASE_URL` in `.env` and recreate the studio service. The provider must support the OpenAI-compatible chat completions endpoint and JSON object responses. The server sends selected diff excerpts and changed-line numbers to that provider. Credential-pattern scrubbing is best effort. Choose a provider approved for your repository content.

Built-in checks work immediately. The UI identifies which engine reviewed each revision and shows provider failures and partial coverage. The reviewer scans up to 300 changed files and 20,000 patch characters per file. The AI request has a separate input budget. New findings must point to a changed line in the submitted excerpts.

## Review workflow

1. Select a repository, filter its open pull requests, and analyze a revision.
2. Inspect findings by severity, open the changed-file diff, and copy suggested fixes.
3. In **Tests**, choose Python or Node and run that commit's suite. Review the exit status and output.
4. Select findings, preview their comments, and submit the review to GitHub. ReviewX checks the pull request head again before posting.
5. Reopen a saved report from history or export it as Markdown.

## Codebase analysis

Open **Workspace → Codebase analysis** and upload a ZIP archive of a project folder. The report includes language and extension distribution, file and folder counts, source lines, blank and comment lines, TODO markers, largest files, folder breakdown, and code quality or security pattern findings across common languages. Search and filter findings by severity, inspect the file inventory, and export the full JSON report.

Uploads are limited to a 24 MiB ZIP, 4,000 files, 2 MiB per file, and 60 MiB of accepted source. Build outputs, package caches, virtual environments, and VCS metadata are skipped. Analysis uses local language rules and statistics, without sending uploaded files to the configured AI provider. This is a lightweight static scan, not a full language specific compiler or linter.

## Sandbox execution

The API passes an archive pinned to the reviewed SHA to a separate internal runner. The runner starts a disposable Linux container with no network, no host mounts, a read-only root filesystem, a non-root user, dropped capabilities, and bounded resources. The runner limits archives, output, execution time, and concurrency. The API and test containers have no Docker socket. Only the trusted runner service has Docker daemon access. For a shared deployment, place that runner on a dedicated, isolated Docker host.

The test image includes Python, pytest, and Node. It runs `python -m pytest` or `node --test`. Repository-specific dependencies must already be included in the sandbox image. Add trusted dependencies in `runner/Sandbox.Dockerfile` and rebuild when needed. Test runs never install pull-request dependencies from the network. Pytest discovery or import failures appear in the test output.

## Local development

Python 3.12+ and Node 22.12+ are recommended. For a single-process preview, run the following commands from the project root.

```sh
python -m pip install -r requirements.txt
npm --prefix frontend ci
npm --prefix frontend run build
python -m uvicorn backend.main:app --port 8000
```

The standalone server uses SQLite in the ignored `.reviewx` directory unless `DATABASE_URL` is set. Docker Compose uses PostgreSQL. Standalone mode enables sandbox execution only when it has a reachable `RUNNER_URL` and matching `RUNNER_SECRET`. For frontend hot reload, keep FastAPI running and use `npm --prefix frontend run dev`.

Run the backend regression suite with `python -m pip install pytest` and `python -m pytest -q`. Interactive API documentation is available at [the local API docs](http://localhost:8000/docs). Browser write requests require the `X-ReviewX-Request: studio` header.

For HTTPS deployments, set `APP_ORIGIN` to the public origin, update the OAuth callback, protect the database and runner networks, and persist the encryption key volume. The default Compose port binds to loopback for local use.
