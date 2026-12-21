import json
from pathlib import Path

from doctor import check_migrations, check_worker_config, report


def test_config_rejects_missing_bindings_and_bad_limits(tmp_path: Path):
    config = tmp_path / "wrangler.toml"
    config.write_text('name = "worker"\n[vars]\nQUEUE_TTL_MS = "0"\n')
    result = check_worker_config(config)
    assert not result.ok
    assert "DB" in result.detail
    assert "QUEUE_TTL_MS" in result.detail


def test_migrations_run_only_in_memory_and_report_failure(tmp_path: Path):
    (tmp_path / "0001_schema.sql").write_text("CREATE TABLE example (id INTEGER);")
    assert check_migrations(tmp_path).ok
    (tmp_path / "0002_bad.sql").write_text("INSERT INTO missing VALUES (1);")
    result = check_migrations(tmp_path)
    assert not result.ok
    assert "0002_bad.sql" in result.detail
    assert sorted(p.name for p in tmp_path.iterdir()) == [
        "0001_schema.sql",
        "0002_bad.sql",
    ]


def test_report_has_no_secrets_and_is_serializable():
    checks = report()
    assert checks
    assert all(set(item) == {"name", "ok", "detail"} for item in checks)
    assert isinstance(json.dumps(checks), str)


def test_malformed_config_types_are_reported_without_traceback(tmp_path: Path):
    config = tmp_path / "wrangler.toml"
    config.write_text('durable_objects = "invalid"\n')
    result = check_worker_config(config)
    assert not result.ok
    assert "Configuração inválida" in result.detail
