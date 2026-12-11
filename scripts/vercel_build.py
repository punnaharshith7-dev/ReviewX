"""Build ReviewX's React client before Vercel bundles the FastAPI app."""
import subprocess


subprocess.run(["npm", "ci", "--prefix", "frontend", "--no-audit", "--no-fund"], check=True)
subprocess.run(["npm", "run", "build", "--prefix", "frontend"], check=True)
