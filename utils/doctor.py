"""Diagnóstico local e somente leitura do Worker. Não consulta serviços remotos."""

import argparse
import json
import shutil
import sqlite3
import subprocess
import sys
import tomllib
from dataclasses import asdict, dataclass
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


@dataclass(frozen=True)
class Check:
    name: str
    ok: bool
    detail: str


def check_worker_config(path: Path) -> Check:
    try:
        config = tomllib.loads(path.read_text(encoding="utf-8"))
        bindings = {
            item["binding"]
            for group in ("d1_databases", "kv_namespaces", "r2_buckets")
            for item in config.get(group, [])
            if "binding" in item
        }
        bindings.update(
            item["name"]
            for item in config.get("durable_objects", {}).get("bindings", [])
            if "name" in item
        )
        bindings.update(
            item["binding"]
            for item in config.get("queues", {}).get("producers", [])
            if "binding" in item
        )
        bindings.update(
            item["name"] for item in config.get("ratelimits", []) if "name" in item
        )
        required = {
            "DB",
            "KV",
            "R2",
            "GATEWAY_SESSION",
            "OAUTH_RESULT",
            "GATEWAY_METRICS",
            "EMAIL_QUEUE",
            "JOBS_QUEUE",
            "LICENSE_VALIDATE_LIMITER",
            "AUTH_LOGIN_LIMITER",
            "GATEWAY_LIMITER",
        }
        problems = sorted(required - bindings)
        for key in ("QUEUE_TTL_MS", "MAX_PAYLOAD_BYTES"):
            try:
                if int(config.get("vars", {}).get(key, "0")) <= 0:
                    problems.append(key)
            except (ValueError, TypeError):
                problems.append(key)
        return Check(
            "wrangler",
            not problems,
            "Bindings e limites válidos"
            if not problems
            else "Ausentes ou inválidos: " + ", ".join(problems),
        )
    except (
        OSError,
        UnicodeError,
        tomllib.TOMLDecodeError,
        KeyError,
        TypeError,
        AttributeError,
    ) as error:
        return Check(
            "wrangler", False, f"Configuração inválida: {type(error).__name__}"
        )


def check_migrations(path: Path) -> Check:
    files = sorted(path.glob("[0-9]*_*.sql"))
    if not files:
        return Check("migrations", False, "Nenhuma migration encontrada")
    current = ""
    try:
        with sqlite3.connect(":memory:") as db:
            for file in files:
                current = file.name
                db.executescript(file.read_text(encoding="utf-8"))
        return Check(
            "migrations",
            True,
            f"{len(files)} migrations aplicadas em SQLite em memória",
        )
    except (OSError, sqlite3.Error) as error:
        return Check("migrations", False, f"{current}: {error}")


def check_node() -> Check:
    node = shutil.which("node")
    if not node:
        return Check("node", False, "Instale Node.js 24")
    try:
        version = subprocess.run(  # noqa: S603
            [node, "--version"], capture_output=True, text=True, timeout=5, check=True
        ).stdout.strip()
        major = int(version.removeprefix("v").split(".")[0])
        return Check("node", major == 24, f"{version}; o projeto usa Node.js 24")
    except (OSError, ValueError, subprocess.SubprocessError):
        return Check("node", False, "Não foi possível consultar a versão do Node.js")


def report(root: Path = ROOT) -> list[dict]:
    checks = [
        check_node(),
        Check(
            "pnpm",
            bool(shutil.which("pnpm")),
            "Disponível no PATH" if shutil.which("pnpm") else "Instale pnpm",
        ),
        Check(
            "wrangler-local",
            (root / "node_modules/wrangler/package.json").is_file(),
            "Execute pnpm install --frozen-lockfile se ausente",
        ),
        check_worker_config(root / "wrangler.toml"),
        check_migrations(root / "migrations"),
    ]
    return [asdict(check) for check in checks]


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--json", action="store_true", help="Emite resultado JSON")
    args = parser.parse_args()
    checks = report()
    if args.json:
        print(json.dumps(checks, ensure_ascii=False))
    else:
        for check in checks:
            print(
                f"{'OK' if check['ok'] else 'ERRO'} {check['name']}: {check['detail']}"
            )
    return 0 if all(check["ok"] for check in checks) else 1


if __name__ == "__main__":
    sys.exit(main())
