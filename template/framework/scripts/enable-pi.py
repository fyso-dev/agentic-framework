"""Enable the Pi mise profile while preserving existing project settings."""
import os
from pathlib import Path
import subprocess
import tempfile

import tomlkit

config = Path(".miserc.toml")
document = tomlkit.parse(config.read_text(encoding="utf-8")) if config.exists() else tomlkit.document()
profiles = document.setdefault("env", tomlkit.array())
if "pi" not in profiles:
    profiles.append("pi")
    with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", dir=config.parent, delete=False) as output:
        staged = Path(output.name)
        output.write(tomlkit.dumps(document))
    try:
        staged.replace(config)
    finally:
        staged.unlink(missing_ok=True)

# mise exports MISE_ENV to tasks, where it would override the updated file.
os.environ.pop("MISE_ENV", None)
subprocess.run(["mise", "install"], check=True)
