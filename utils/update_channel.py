"""Choose the Vectora desktop update channel for a package version."""

from __future__ import annotations

import re
import sys
from typing import Literal

UpdateChannel = Literal["maintenance", "latest"]
VERSION = re.compile(
    r"^(?P<major>0|[1-9]\d*)\.(?P<minor>0|[1-9]\d*)\.(?P<patch>0|[1-9]\d*)$"
)


def select_update_channel(version: str | None) -> UpdateChannel:
    """Return the update stream for a strict ``major.minor.patch`` version."""
    if version is None:
        raise ValueError("Versão do pacote inválida: None")
    match = VERSION.fullmatch(version.strip())
    if match is None:
        raise ValueError(f"Versão do pacote inválida: {version!r}")
    if match.group("major") == "0" and match.group("minor") == "1":
        return "maintenance"
    return "latest"


def main(argv: list[str] | None = None) -> int:
    """Print the selected channel for a workflow invocation."""
    args = list(sys.argv[1:] if argv is None else argv)
    if len(args) != 1:
        print("usage: update_channel.py MAJOR.MINOR.PATCH", file=sys.stderr)
        return 2
    try:
        print(select_update_channel(args[0]))
    except ValueError as exc:
        print(str(exc), file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
