"""
Services — SConstruct (SCons build file)

Uso (PowerShell / cmd, a partir da raiz do repositório):
    scons               → exibe ajuda
    scons prod          → deploy de produção do Worker: schema e migrations do D1,
                          depois `wrangler deploy`
    scons tests         → vitest (gateway + updates + registry + scripts)
    scons tests-edge    → o mesmo que `scons tests`
    scons coverage      → scons tests com relatório de cobertura
    scons coverage-edge → o mesmo que `scons coverage`
    scons lint          → tsc --noEmit
    scons update        → atualiza deps: pnpm (Worker) + uv (tooling de utils/),
                          respeitando ranges/lockfiles
    scons update --latest → mesma coisa, mas ignora ranges/lockfiles (pnpm
                          --latest cruza majors) — usar só antes de uma migração
                          grande, seguido de revisão manual de cada breaking change
    scons clean         → remove outputs de build e cobertura

Pré-requisitos: uv, pnpm e wrangler (instalado pelo pnpm ou no PATH).
`scons prod` exige `wrangler` autenticado na Cloudflare. O deploy automático da
`master` roda por `.github/workflows/services.yml`; este alvo é o equivalente
local, para quando o deploy precisa sair da máquina.
"""

import os
import re
import shutil
import subprocess
import sys
from typing import TextIO

AddOption(
    "--latest",
    dest="latest",
    action="store_true",
    default=False,
    help="scons update --latest: ignora ranges/lockfiles, força major mais novo",
)

# ── Helpers ───────────────────────────────────────────────────────────────────

ROOT = Dir(".").abspath

# O Worker é o próprio repositório. O nome `SERVICES` continua existindo porque
# os comandos do wrangler e do D1 abaixo rodam sempre com `cwd=SERVICES`.
SERVICES = ROOT

_ANSI_RE = re.compile(r"\x1b(?:[@-Z\\-_]|\[[0-?]*[ -/]*[@-~])")


def _find_pnpm() -> str:
    if sys.platform == "win32":
        for name in ("pnpm.cmd", "pnpm.exe", "pnpm"):
            found = shutil.which(name)
            if found:
                return found
    return shutil.which("pnpm") or "pnpm"


def _find_bin(name: str) -> str:
    if sys.platform == "win32":
        for candidate in (f"{name}.cmd", f"{name}.exe", name):
            found = shutil.which(candidate)
            if found:
                return found
    return shutil.which(name) or name


PNPM = _find_pnpm()
WRANGLER = _find_bin("wrangler")


def _run(
    cmd: list[str],
    env: dict | None = None,
    cwd: str | None = None,
    log=None,
    discard_stderr: bool = False,
) -> None:
    """Executa um comando, falha se o código de retorno for ≠ 0.

    Com ``log`` (file handle), espelha stdout+stderr para o terminal E para o
    arquivo (tee). O pipe desliga cores ANSI, deixando o .txt limpo.

    ``discard_stderr=True`` roteia stderr para DEVNULL — útil para ferramentas
    que emitem avisos ruidosos em stderr mas reportam erros reais via código de
    retorno (ex: bandit com comentários em língua não-inglesa).

    stdin sempre vai para DEVNULL: sem isso, o subprocesso herda o stdin do
    scons e qualquer prompt interativo não coberto pelas flags de automação
    (--yes/--frozen-lockfile/etc — ex.: já observado no `wrangler d1
    migrations apply` e no `vercel --prod` do deploy de produção) trava pra
    sempre esperando uma resposta que nunca chega, em silêncio (a própria
    saída do prompt fica bufferizada e nunca aparece no log). Com stdin
    fechado, qualquer prompt recebe EOF na hora e o comando falha rápido e
    visível em vez de travar por horas.
    """
    merged = {**os.environ, **(env or {})}
    run_cwd = cwd or ROOT
    header = f"\n>> [{os.path.relpath(run_cwd, ROOT)}] {' '.join(str(c) for c in cmd)}"
    print(header)
    stderr_dest = subprocess.DEVNULL if discard_stderr else None
    if log is None:
        result = subprocess.run(
            cmd, cwd=run_cwd, env=merged, stderr=stderr_dest, stdin=subprocess.DEVNULL
        )
        rc = result.returncode
    else:
        merged["PYTHONIOENCODING"] = "utf-8"
        log.write(header + "\n")
        log.flush()
        proc = subprocess.Popen(
            cmd,
            cwd=run_cwd,
            env=merged,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL if discard_stderr else subprocess.STDOUT,
            text=True,
            encoding="utf-8",
            errors="replace",
            bufsize=1,
        )
        for line in proc.stdout:  # type: ignore[union-attr]
            sys.stdout.write(line)
            log.write(_ANSI_RE.sub("", line))
        proc.wait()
        rc = proc.returncode
    if rc != 0:
        raise SystemExit(rc)


#: `_run` fecha o stdin, então o pnpm não pode perguntar antes de recriar um
#: node_modules incompatível (troca de store/versão do pnpm). Sem
#: `confirmModulesPurge=false` ele aborta com
#: ERR_PNPM_ABORTED_REMOVE_MODULES_DIR_NO_TTY em vez de reinstalar.
PNPM_INSTALL = ["install", "--frozen-lockfile", "--config.confirmModulesPurge=false"]


def _open_log(name: str):
    logdir = os.path.join(ROOT, ".scons-logs")
    os.makedirs(logdir, exist_ok=True)
    return open(os.path.join(logdir, f"{name}.txt"), "w", encoding="utf-8")


# ── Lint ──────────────────────────────────────────────────────────────────────


def _pnpm_install_if_needed(log) -> None:
    """Instala deps do Worker se node_modules ausente ou desatualizado."""
    modules = os.path.join(ROOT, "node_modules")
    lock = os.path.join(ROOT, "pnpm-lock.yaml")
    stamp = os.path.join(modules, ".pnpm-install-stamp")
    if (
        not os.path.isdir(modules)
        or not os.path.isfile(stamp)
        or (os.path.isfile(lock) and os.path.getmtime(lock) > os.path.getmtime(stamp))
    ):
        _run([PNPM, *PNPM_INSTALL], log=log)
        open(stamp, "w").close()  # noqa: PTH123 WPS515


def _action_lint(target, source, env):
    with _open_log("lint") as log:
        # ── services (gateway + updates unificados) ──────────────────────────
        _pnpm_install_if_needed(log)
        _run([PNPM, "exec", "tsc", "--noEmit"], log=log)
    print("\n>> log completo (limpo) em .scons-logs/lint.txt")


# ── Tests ─────────────────────────────────────────────────────────────────────


def _run_services_suite(log, *, coverage: bool):
    """Suíte do Worker: vitest (gateway + updates unificados; worker.ts +
    scripts/release.ts).

    `exec vitest run` (não `run test --`): `pnpm run test -- --coverage`
    repassa o "--" literal pro vitest em vez de servir só de separador —
    confirmado ao vivo, a cobertura nunca ativava.

    Com ``coverage=True``, ativa --coverage no vitest (relatório em coverage/).
    """
    _pnpm_install_if_needed(log)
    test_cmd = [PNPM, "exec", "vitest", "run"]
    if coverage:
        test_cmd.append("--coverage")
    _run(test_cmd, log=log)


def _action_tests(target, source, env):
    with _open_log("tests") as log:
        _run_services_suite(log, coverage=False)
    print("\n>> log completo (limpo) em .scons-logs/tests.txt")


def _action_tests_edge(target, source, env):
    with _open_log("tests-edge") as log:
        _run_services_suite(log, coverage=False)
    print("\n>> log completo (limpo) em .scons-logs/tests-edge.txt")


def _action_coverage(target, source, env):
    with _open_log("coverage") as log:
        _run_services_suite(log, coverage=True)
    print("\n>> log completo (limpo) em .scons-logs/coverage.txt")
    print(">> cobertura HTML: coverage/index.html")


def _action_coverage_edge(target, source, env):
    with _open_log("coverage-edge") as log:
        _run_services_suite(log, coverage=True)
    print("\n>> log completo (limpo) em .scons-logs/coverage-edge.txt")
    print(">> cobertura HTML: coverage/index.html")


# ── Update (deps) ─────────────────────────────────────────────────────────────


def _action_update(target, source, env):
    """Atualiza as dependências do repositório.

    Default: `pnpm update` fica dentro dos ranges do package.json; o uv respeita
    os constraints do pyproject.toml (tooling de utils/, pin do Python 3.13
    intocado).

    `scons update --latest`: `pnpm update --latest` ignora os ranges do
    package.json e cruza majors (reescreve o package.json com a versão mais
    nova de cada pacote) — uso preparatório de migração grande, nunca rotina;
    depois é revisão manual por pacote major-bumped contra changelog/docs. Do
    lado Python, `uv lock --upgrade` já resolve pro mais novo permitido pelos
    `>=` sem teto do pyproject.toml (não há range a "ignorar" lá).

    Não roda lint/tests ao final: o gate continua sendo
    `scons lint && scons tests`, manual, depois de revisar os lockfiles.
    """
    latest = bool(GetOption("latest"))
    pnpm_update_args = ["update", "--latest"] if latest else ["update"]
    with _open_log("update") as log:
        _run([PNPM, *pnpm_update_args], log=log)
        if os.path.isfile(os.path.join(ROOT, "pyproject.toml")):
            _run(["uv", "lock", "--upgrade"], log=log)
            _run(["uv", "sync"], log=log)
    print("\n>> log completo em .scons-logs/update.txt")
    if latest:
        print(
            ">> --latest: ranges/lockfiles ignorados — revise cada dep com "
            "major bump contra changelog/docs antes de commitar"
        )
    else:
        print(">> revise uv.lock / pnpm-lock.yaml antes de commitar")


# ── Clean ─────────────────────────────────────────────────────────────────────


def _action_clean(target, source, env):
    paths = [
        "coverage",
        "dist",
        ".wrangler/tmp",
    ]
    for path in paths:
        full = os.path.join(ROOT, path.replace("/", os.sep))
        if os.path.isdir(full):
            shutil.rmtree(full)
            print(f">> removido: {path}")
        elif os.path.isfile(full):
            os.remove(full)
            print(f">> removido: {path}")


# ── Prod (deploy) ─────────────────────────────────────────────────────────────
# `scons prod` — deploy de produção do Worker (Cloudflare: gateway + updates +
# registry): schema e migrations do D1 primeiro, depois `wrangler deploy`. É o
# equivalente local do job de deploy de `.github/workflows/services.yml`, que
# roda sozinho na `master`.
#
# Requer `wrangler` autenticado localmente (CLOUDFLARE_API_TOKEN ou
# `wrangler login`).


def _check_wrangler_auth() -> None:
    """Falha cedo e claro se o wrangler não estiver autenticado na Cloudflare.

    Sem isto, um CLOUDFLARE_API_TOKEN inválido/sem escopo só estoura no meio do
    deploy (no `d1 migrations apply`), com erro críptico da API. Este preflight
    checa `whoami` antes de qualquer passo Cloudflare.
    """
    # encoding/errors explícitos: o wrangler imprime emoji (⛅️) em UTF-8, e o
    # `text=True` sozinho decodifica no code page do Windows (cp1252) — estoura
    # UnicodeDecodeError na thread de leitura do subprocess. Só olhamos o
    # returncode aqui, então errors="replace" basta.
    result = subprocess.run(
        [WRANGLER, "whoami"],
        cwd=SERVICES,
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
    )
    if result.returncode != 0:
        print(
            "\n[scons prod] wrangler não autenticado na Cloudflare.\n"
            "  O deploy do Worker (services) precisa de credencial válida com\n"
            "  permissão D1:Edit + Workers Scripts:Edit + R2:Edit.\n"
            "  Opções:\n"
            "    1) Regenere o CLOUDFLARE_API_TOKEN em\n"
            "       dash.cloudflare.com > My Profile > API Tokens (template\n"
            "       'Edit Cloudflare Workers' + adicione D1:Edit) e reexporte.\n"
            "    2) Ou rode `wrangler login` (OAuth) e REMOVA\n"
            "       CLOUDFLARE_API_TOKEN do ambiente (o env var tem prioridade\n"
            "       e sombreia o login).\n"
            "  Confirme com `wrangler whoami` antes de repetir `scons prod`.\n"
        )
        raise SystemExit(1)


def _upgrade_d1_schema(
    log: TextIO,
    *,
    skip_missing_tables: bool = False,
    tables_filter: set[str] | None = None,
) -> None:
    """Adiciona colunas novas sem quebrar bancos D1 já existentes.

    Quando executado antes do schema base, tabelas ainda inexistentes precisam
    ser deixadas para o ``CREATE TABLE IF NOT EXISTS``. Em seguida o mesmo
    preflight é executado novamente depois das migrations para cobrir tabelas
    criadas durante o deploy.
    """
    columns: tuple[tuple[str, str, str], ...] = (
        ("gha_bot_config", "self_hosted_enabled", "INTEGER NOT NULL DEFAULT 0"),
        ("issues", "github_repo", "TEXT"),
        ("issues", "github_number", "INTEGER"),
        ("issues", "github_url", "TEXT"),
        ("issues", "github_sync_state", "TEXT NOT NULL DEFAULT 'pending'"),
        ("issues", "github_sync_error", "TEXT"),
        ("issues", "core_repo", "TEXT"),
        ("issues", "core_number", "INTEGER"),
        ("issues", "core_url", "TEXT"),
        ("issues", "approved_at", "TEXT"),
        ("issues", "approved_by", "TEXT"),
        ("issues", "promotion_lease_until", "TEXT"),
        ("issues", "promotion_operation_token", "TEXT"),
        ("issues", "response_version", "INTEGER NOT NULL DEFAULT 0"),
        ("issues", "response_sync_lease_until", "TEXT"),
        ("issues", "response_sync_operation_token", "TEXT"),
        ("rag_packages", "package_name", "TEXT"),
        ("rag_packages", "version", "TEXT NOT NULL DEFAULT '0.0.1'"),
        ("rag_packages", "status", "TEXT NOT NULL DEFAULT 'ready'"),
        ("rag_packages", "status_reason", "TEXT"),
        ("rag_packages", "embed_model", "TEXT"),
        ("rag_packages", "publisher_id", "TEXT"),
        ("rag_packages", "verified", "INTEGER NOT NULL DEFAULT 0"),
        ("rag_packages", "downloads_count", "INTEGER NOT NULL DEFAULT 0"),
        ("rag_packages", "license", "TEXT"),
        ("rag_packages", "description", "TEXT"),
        ("rag_packages", "updated_at", "TEXT"),
        ("skills_catalog", "package_name", "TEXT"),
        ("skills_catalog", "version", "TEXT NOT NULL DEFAULT '0.0.1'"),
        ("skills_catalog", "tags", "TEXT NOT NULL DEFAULT '[]'"),
        ("skills_catalog", "category", "TEXT"),
        ("skills_catalog", "catalog_source", "TEXT NOT NULL DEFAULT 'curated'"),
        ("skills_catalog", "vectora_verified", "INTEGER NOT NULL DEFAULT 0"),
        ("skills_catalog", "publisher_id", "TEXT"),
        ("skills_catalog", "verified", "INTEGER NOT NULL DEFAULT 0"),
        ("skills_catalog", "downloads_count", "INTEGER NOT NULL DEFAULT 0"),
        ("skills_catalog", "updated_at", "TEXT"),
        ("mcp_catalog", "icon_url", "TEXT"),
        ("mcp_catalog", "publisher", "TEXT"),
        ("mcp_catalog", "publisher_url", "TEXT"),
        ("mcp_catalog", "stars_count", "INTEGER NOT NULL DEFAULT 0"),
        ("mcp_catalog", "runtime_hint", "TEXT"),
        ("mcp_catalog", "package_identifier", "TEXT"),
        ("mcp_catalog", "transport", "TEXT NOT NULL DEFAULT 'stdio'"),
        ("mcp_catalog", "server_url", "TEXT"),
        ("mcp_catalog", "catalog_source", "TEXT NOT NULL DEFAULT 'curated'"),
        ("mcp_catalog", "vectora_verified", "INTEGER NOT NULL DEFAULT 0"),
        ("mcp_catalog", "downloads_count", "INTEGER NOT NULL DEFAULT 0"),
        ("mcp_catalog", "snapshot_id", "TEXT"),
        ("mcp_catalog", "last_seen_at", "TEXT"),
        ("mcp_catalog", "catalog_status", "TEXT NOT NULL DEFAULT 'active'"),
        ("mcp_catalog", "updated_at", "TEXT"),
        ("issue_comments", "updated_at", "TEXT"),
        ("issue_comments", "deleted_at", "TEXT"),
        ("github_webhook_deliveries", "attempt_token", "TEXT"),
        ("github_webhook_deliveries", "lease_until", "TEXT"),
        ("gha_bot_review_jobs", "callback_secret_hash", "TEXT"),
    )
    if tables_filter is not None:
        columns = tuple(row for row in columns if row[0] in tables_filter)
    tables = {table for table, _, _ in columns}
    existing: dict[str, set[str]] = {}
    table_exists: dict[str, bool] = {}
    for table in tables:
        table_result = subprocess.run(
            [
                WRANGLER,
                "d1",
                "execute",
                "vectora-db",
                "--remote",
                "--command",
                f"SELECT name FROM sqlite_master WHERE type='table' AND name='{table}' LIMIT 1",
                "--json",
            ],
            cwd=SERVICES,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            check=False,
        )
        if table_result.returncode != 0:
            raise SystemExit(
                f"[scons prod] não foi possível consultar a existência da tabela D1: {table}"
            )
        table_exists[table] = re.search(
            rf'"name"\s*:\s*"{re.escape(table)}"',
            table_result.stdout,
        ) is not None
        if not table_exists[table]:
            existing[table] = set()
            continue
        result = subprocess.run(
            [
                WRANGLER,
                "d1",
                "execute",
                "vectora-db",
                "--remote",
                "--command",
                f"PRAGMA table_info({table})",
                "--json",
            ],
            cwd=SERVICES,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            check=False,
        )
        if result.returncode != 0:
            raise SystemExit(
                f"[scons prod] não foi possível consultar o schema D1: {table}"
            )
        existing[table] = set(
            re.findall(r'"name"\s*:\s*"([^"]+)"', result.stdout)
        )
    for table, column, definition in columns:
        if not table_exists[table]:
            if skip_missing_tables:
                continue
            raise SystemExit(f"[scons prod] tabela D1 ausente: {table}")
        if column in existing[table]:
            continue
        _run(
            [
                WRANGLER,
                "d1",
                "execute",
                "vectora-db",
                "--remote",
                "--command",
                f"ALTER TABLE {table} ADD COLUMN {column} {definition}",
            ],
            log=log,
            cwd=SERVICES,
        )

    if table_exists.get("skills_catalog"):
        # SQLite não permite DEFAULT(datetime('now')) em ALTER TABLE ADD
        # COLUMN. Repare linhas legadas e preserve o default para inserts.
        _run(
            [
                WRANGLER,
                "d1",
                "execute",
                "vectora-db",
                "--remote",
                "--command",
                "CREATE TRIGGER IF NOT EXISTS skills_catalog_updated_at_default AFTER INSERT ON skills_catalog WHEN NEW.updated_at IS NULL BEGIN UPDATE skills_catalog SET updated_at = datetime('now') WHERE id = NEW.id AND updated_at IS NULL; END",
            ],
            log=log,
            cwd=SERVICES,
        )

        _run(
            [
                WRANGLER,
                "d1",
                "execute",
                "vectora-db",
                "--remote",
                "--command",
                "UPDATE skills_catalog SET updated_at = datetime('now') WHERE updated_at IS NULL",
            ],
            log=log,
            cwd=SERVICES,
        )

    if table_exists.get("mcp_catalog"):
        _run(
            [
                WRANGLER,
                "d1",
                "execute",
                "vectora-db",
                "--remote",
                "--command",
                "CREATE TRIGGER IF NOT EXISTS mcp_catalog_updated_at_default AFTER INSERT ON mcp_catalog WHEN NEW.updated_at IS NULL BEGIN UPDATE mcp_catalog SET updated_at = datetime('now') WHERE id = NEW.id AND updated_at IS NULL; END",
            ],
            log=log,
            cwd=SERVICES,
        )
        _run(
            [
                WRANGLER,
                "d1",
                "execute",
                "vectora-db",
                "--remote",
                "--command",
                "UPDATE mcp_catalog SET updated_at = datetime('now') WHERE updated_at IS NULL",
            ],
            log=log,
            cwd=SERVICES,
        )


def _action_prod(target, source, env):
    # Preflight ANTES de publicar qualquer coisa: credencial Cloudflare válida,
    # senão o deploy estoura no meio do D1 sem erro claro.
    _check_wrangler_auth()
    with _open_log("prod") as log:
        # Bancos antigos podem ter catálogos sem as colunas usadas pelo
        # seed do schema base. Atualize tabelas já existentes antes de
        # reaplicar 0001_schema.sql; tabelas novas são criadas pelo próprio
        # schema e recebem uma segunda verificação após as migrations.
        _upgrade_d1_schema(
            log,
            skip_missing_tables=True,
            tables_filter={"skills_catalog", "mcp_catalog"},
        )
        # Migrations ANTES do deploy do worker: o código deployado assume o
        # schema mais novo (ex.: users.role) — publicar worker sem aplicar as
        # migrations quebra rotas em produção com SQLITE_ERROR.
        # Sem flag de confirmação: `wrangler d1 migrations apply` moderno
        # detecta stdin não-TTY sozinho (`_run()` já redireciona pra
        # DEVNULL) e pula o prompt interativo automaticamente — uma flag
        # `--skip-confirmation` chegou a existir numa versão anterior do
        # wrangler mas não existe mais (`Unknown arguments`), então passá-la
        # quebra o comando em vez de proteger contra o prompt.
        #
        # `0001_schema.sql` fica FORA do rastreamento de `d1 migrations apply`
        # de propósito (arquivo único idempotente, reaplicado por completo a
        # cada mudança de schema — ver o cabeçalho do próprio arquivo). Isso
        # significa que `d1 migrations apply` sozinho NUNCA propaga uma tabela
        # nova adicionada ali pra produção — só os arquivos numerados em
        # `migrations/000N_*.sql` entram nesse rastreamento. Sem o `d1
        # execute` abaixo, uma tabela como `gha_bot_config` (adicionada a
        # `0001_schema.sql` no código, nunca reaplicada manualmente) fica
        # inexistente em produção indefinidamente, e a migration numerada que
        # depende dela (`ALTER TABLE gha_bot_config ADD COLUMN ...`) falha com
        # `no such table` no primeiro deploy que tentar rodá-la. Reaplicar
        # aqui, sempre, antes de `migrations apply`, é seguro (só `CREATE
        # TABLE/INDEX IF NOT EXISTS`) e elimina esse modo de falha de vez.
        _run(
            [
                WRANGLER,
                "d1",
                "execute",
                "vectora-db",
                "--remote",
                "--file=migrations/0001_schema.sql",
            ],
            log=log,
            cwd=SERVICES,
        )
        _run(
            [
                WRANGLER,
                "d1",
                "migrations",
                "apply",
                "vectora-db",
                "--remote",
            ],
            log=log,
            cwd=SERVICES,
        )
        # O upgrade aditivo só roda depois das migrations, que criam as
        # tabelas auxiliares consultadas pelo preflight.
        _upgrade_d1_schema(log)
        _run(
            [
                WRANGLER,
                "d1",
                "execute",
                "vectora-db",
                "--remote",
                "--command",
                "CREATE UNIQUE INDEX IF NOT EXISTS idx_issues_github_identity ON issues(github_repo, github_number) WHERE github_repo IS NOT NULL AND github_number IS NOT NULL",
            ],
            log=log,
            cwd=SERVICES,
        )
        _run([WRANGLER, "deploy"], log=log, cwd=SERVICES)
    print("\n>> deploy de produção concluído: services (Cloudflare Worker)")
    print(">> log completo em .scons-logs/prod.txt")


# ── Help ──────────────────────────────────────────────────────────────────────


def _action_help(target, source, env):
    sys.stdout.write("""
  Services — alvos SCons  (rodar da raiz do repositório)

  Produto final
    scons prod             deploy de produção do Worker: schema e migrations do D1,
                           depois `wrangler deploy` (o deploy automático da master
                           roda por .github/workflows/services.yml)

  Qualidade
    scons tests            vitest (gateway + updates + registry + scripts)
    scons tests-edge       o mesmo que `scons tests`
    scons coverage         scons tests COM relatório de cobertura
    scons coverage-edge    o mesmo que `scons coverage`
    scons lint             tsc --noEmit
    scons clean            remove coverage/, dist/ e .wrangler/tmp

  Manutenção
    scons update           atualiza deps: pnpm (Worker) + uv (tooling de utils/)
    scons update --latest  idem, mas ignora ranges/lockfiles (major bumps) —
                           só antes de migração grande, com revisão manual depois
""")
    sys.stdout.flush()


# ── Alvos SCons ───────────────────────────────────────────────────────────────

env = Environment(ENV=os.environ)
env.Decider("timestamp-match")


def _cmd(name: str, action, deps: list | None = None):
    t = env.Command(f"_{name}", deps or [], action)
    env.AlwaysBuild(t)
    env.Alias(name, t)
    return t


_cmd("prod",           _action_prod)

_cmd("tests",         _action_tests)
_cmd("tests-edge",    _action_tests_edge)
_cmd("coverage",      _action_coverage)
_cmd("coverage-edge", _action_coverage_edge)
_cmd("lint",          _action_lint)
_cmd("update",        _action_update)
_cmd("clean",         _action_clean)
_cmd("help",          _action_help)

Default(env.Command("_default", [], _action_help))
