"""Prepare local Compose configuration without replacing existing settings."""
import secrets
from pathlib import Path

root = Path(__file__).resolve().parents[1]
try:
    with (root / ".env").open("x", encoding="utf-8") as target:
        config = (root / ".env.example").read_text(encoding="utf-8")
        for key in ("POSTGRES_PASSWORD", "RUNNER_SECRET"):
            config = config.replace(f"{key}=\n", f"{key}={secrets.token_hex(32)}\n")
        target.write(config)
    print("Created .env with local database and runner credentials.")
except FileExistsError:
    print("Using existing .env.")
