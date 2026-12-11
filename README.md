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

Set `LLM_API_KEY`, `LLM_MODEL`, and `LLM_BASE_URL` in `.env` and recreate the studio service. Defaults use Gemini's OpenAI-compatible endpoint and `gemini-3.5-flash-lite`; obtain a Gemini API key from Google AI Studio. The provider must support the OpenAI-compatible chat completions endpoint and JSON object responses. The server sends selected diff excerpts and changed-line numbers to that provider. Credential-pattern scrubbing is best effort. Choose a provider approved for your repository content.

Built-in checks work immediately. The UI identifies which engine reviewed each revision and shows provider failures and partial coverage. The reviewer scans up to 300 changed files and 20,000 patch characters per file. The AI request has a separate input budget. New findings must point to a changed line in the submitted excerpts.

## Review workflow

1. Select a repository to browse its branches and complete file tree. Open text files in the workspace and download files from the selected branch.
2. Run **Analyze repo** for language and code statistics, common security and quality findings, and a comparison against the default branch when another branch is selected.
3. Filter the pull requests and analyze a revision. Inspect findings, changed-file diffs, and suggested fixes.
4. In **Tests**, choose automatic detection or run a language-specific suite, lint, type, formatting, or security checks. On GitHub PRs, test suites also run against the base commit and show newly failing or resolved checks. Each check reports passed, failed, timed out, no tests, or unavailable with its own output.
5. Configure ReviewX submission gates in **Settings**. They can prevent ReviewX from posting comments when checks fail or high severity security findings remain. GitHub branch protection is separate and is still needed to block merges.
6. Reopen a saved report from history or export it as Markdown.

## Workspace sections

The signed-in sidebar is grouped into **Review**, **Analyze**, **Collaborate**, and **Workspace**. Repository health summarizes connected repositories and open PRs. Finding tracker stores local open/fixed/dismissed states, assignees, and triage notes. Fix workflow collects suggested replacements and links back to the editable GitHub suggestion preview. Test center runs the supported checks for any saved review. Repository rules provides per-repository severity floors, ignored paths, and required check names. Automation controls webhook review, sandbox execution, and commit status publishing. Team reviews requests a formal GitHub review from an eligible collaborator. Reports exports filtered review summaries to CSV; each saved review also has a print-ready report. Activity & usage lists the latest 100 saved reviews and aggregates outcomes; it does not estimate LLM provider billing. Setup & diagnostics reports integration configuration and guides first-run tasks.

Finding triage metadata is private to the ReviewX account and does not alter GitHub comments. Team review requests and review comment publishing send the chosen action to GitHub only after a user clicks the corresponding button. GitHub webhook automation requires a reachable public HTTPS server and the repository permissions described below.

## Advanced review features

- **Automatic PR checks:** Set a random `GITHUB_WEBHOOK_SECRET`, expose ReviewX at a public HTTPS URL, then add a repository webhook pointing to `/api/webhooks/github`. Subscribe to Pull requests and the `opened`, `reopened`, `ready_for_review`, and `synchronize` actions. The connected fine-grained token needs **Commit statuses: read and write**; Contents read for sandbox tests; Pull requests read for analysis. ReviewX verifies GitHub's HMAC signature, analyzes the new head, optionally runs the isolated automatic test suite, and publishes a commit status linking to the report. Localhost alone cannot receive GitHub webhooks.
- **Patch previews:** Review findings show an editable one-line replacement. Selecting the finding and publishing sends it as GitHub's inline suggestion, where a repository collaborator can apply it. ReviewX does not silently commit changes.
- **Finding discussion:** Ask follow-up questions on a finding; ReviewX sends that question, finding, and a bounded sanitized PR diff excerpt to the configured AI provider.
- **Dependency and license risks:** The repository browser can scan pinned package versions from supported lockfiles against OSV's vulnerability API. Explicit GPL/AGPL license labels in supported lock manifests are surfaced for human compatibility review. This does not replace legal advice or a complete software bill of materials.
- **Trend dashboard:** Insights summarizes review volume, finding severity, test outcomes, repository activity, and average analysis/check duration across the latest 100 saved reviews.
- **Team rules:** Set severity floors, ignored path prefixes, and required checks per repository. ReviewX applies them when posting findings and to automatic webhook check statuses.
- **Exportable reports:** Use the report download action for Markdown or open a print-ready report and choose **Save as PDF** in the browser. The report includes findings and recorded sandbox output.
- **Notifications:** Configure a Slack or Discord incoming webhook under Settings. Review completion, sandbox completion, and blocked quality gates send brief notifications; URLs are encrypted at rest.
- **Email delivery:** Configure `SMTP_HOST`, `SMTP_PORT`, `SMTP_USERNAME`, `SMTP_PASSWORD`, `SMTP_FROM`, and `SMTP_STARTTLS` in the server `.env`, then restart. A user verifies an address with a short-lived email code and opts into review/test, account-change, and new-sign-in messages separately. Email addresses are encrypted at rest; secrets and GitHub tokens are never mailed.
- **Device sessions:** Profile lists the active ReviewX browser sessions, device labels, last activity, and expiry. A user can revoke another active session; the current one uses the normal Sign out action. Device IP addresses are not stored.
- **Finding feedback:** Rate a finding as useful, incorrect, or already known. Recent ratings are sent to future AI reviews as calibration hints and summarized in Activity & usage; they do not update or train the provider model.
- **Coverage insights:** Map changed files and detected added functions to likely test files by filename. This is a test-association heuristic, not executed line or branch coverage.
- **Review replay:** Compare a saved PR review with the previous saved analysis to see findings fixed, introduced, or remaining.
- **Review profiles:** Choose balanced, security, performance, or style emphasis per repository. Existing severity, ignored-path, and required-check rules remain configurable.
- **SARIF:** Export a review as SARIF 2.1 or import SARIF findings into Reports. Imported results are stored in ReviewX and are not automatically published as GitHub code scanning alerts.
- **CI status gate:** Automation includes a GitHub Actions workflow template that waits for the ReviewX commit status. Enable webhook status publishing and require the workflow check in branch protection.
- **Finding ownership and discussion:** Assign findings to a teammate, add workspace-only discussion comments, and track open/fixed/dismissed state.
- **Usage and audit:** Review reported prompt/completion token totals when available, and inspect saved policy and review actions. Provider charges are not estimated because model pricing and account terms vary.
- **Sample repository:** Open the read-only static sample project from the Review sidebar to explore a file and example finding without connecting an account.
- **Keyboard and accessibility:** Use `?` to open the shortcut guide, `Esc` to close it, and normal tab/enter navigation. Reduced-motion styles and accessible control labels are used across the studio.

The review queue starts with open pull requests and also lets you display closed or all pull requests.

## Codebase analysis

Open **Workspace → Codebase analysis** and upload a ZIP archive, or select a GitHub repository in the review queue and run **Analyze repo**. The report includes language and extension distribution, file and folder counts, source lines, blank and comment lines, TODO markers, largest files, folder breakdown, and heuristic code quality or security findings across common languages. Repository branches are compared with the default branch to identify new and resolved findings.

Uploads are limited to a 24 MiB ZIP, 4,000 files, 2 MiB per file, and 60 MiB of accepted source. Build outputs, package caches, virtual environments, and VCS metadata are skipped. Analysis uses local language rules and statistics, without sending uploaded files to the configured AI provider. This is a lightweight static scan, not a full language specific compiler or linter.

## Sandbox execution

The API passes an archive pinned to the reviewed SHA to a separate internal runner. The runner starts a disposable Linux container with no network, no host mounts, a read-only root filesystem, a non-root user, dropped capabilities, and bounded resources. The runner limits archives, output, execution time, and concurrency. The API and test containers have no Docker socket. Only the trusted runner service has Docker daemon access. For a shared deployment, place that runner on a dedicated, isolated Docker host.

The sandbox image includes Python/pytest, Node/npm, Go, Rust/Cargo, Java/Maven, Ruby, PHP/Composer, and .NET SDK 8 and 10. Automatic detection inspects common manifests and runs available tests; lint and formatting tools include Ruff, ESLint, Prettier, go vet/gofmt, rustfmt, and language syntax checks. Type checks include mypy and TypeScript. The offline security scan checks common risky code patterns, exposed-secret patterns, and dependency manifests for floating versions and direct URL sources; it does not use a live CVE database. Repository-specific packages must already be present in the image or source archive. Test runs never install pull-request dependencies from the network; unavailable checks and dependency errors are shown in the result summary.

## Deploy to Vercel

The repository includes Vercel's FastAPI entrypoint and build configuration. Vercel builds the React client, serves its static files through the CDN, and runs FastAPI as a Python Function. Vercel does not deploy `compose.yaml`, PostgreSQL, or the Docker-based test runner as Compose services.

1. Import this Git repository in Vercel with the repository root as the project root. The build script in `pyproject.toml` installs the frontend dependencies and builds `frontend/dist`.
2. Create a persistent PostgreSQL database (Neon works) and add its connection URL as `DATABASE_URL`. Use the pooled connection URL and either the `postgresql://` or `postgres://` form; ReviewX converts it to the installed psycopg driver.
3. Add `REVIEWX_KEY` as a stable Fernet key. Generate one with `python -c "from cryptography.fernet import Fernet; print(Fernet.generate_key().decode())"`. Do not rotate it casually: saved GitHub tokens, AI settings, webhooks, and notification addresses are encrypted with it.
4. Set `APP_ORIGIN` to the final HTTPS deployment URL. For GitHub OAuth, set `GITHUB_CLIENT_ID` and `GITHUB_CLIENT_SECRET`, and register `<APP_ORIGIN>/api/auth/callback` as the callback URL.
5. Add optional `LLM_API_KEY`, `GITHUB_WEBHOOK_SECRET`, and SMTP settings in Vercel's Environment Variables. Redeploy after changing them.

Vercel Functions do not have a persistent local filesystem, so Vercel startup requires both `DATABASE_URL` and `REVIEWX_KEY`; SQLite and a generated local key are intentionally rejected there. The Docker sandbox runner cannot run inside the FastAPI Function. To enable PR test execution, deploy the existing runner on a separate isolated Docker host and configure `RUNNER_URL` and `RUNNER_SECRET`; without it, ReviewX still supports review and codebase-analysis features, while sandbox test execution reports unavailable. Keep the runner private, HTTPS-protected, and restricted to the ReviewX API.

Vercel Functions also cap request bodies at 4.5 MB. The current ZIP upload analyzer accepts larger files locally (up to 24 MiB), so Vercel will reject ZIP uploads larger than the platform request limit before ReviewX can analyze them. GitHub repository analysis does not use this ZIP upload path.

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
