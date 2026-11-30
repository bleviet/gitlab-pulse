"""Integration tests for the FastAPI Layer 3 dashboard API."""

import json
import struct
import subprocess
from pathlib import Path

import pandas as pd
import pytest
from fastapi.testclient import TestClient

from app.dashboard.server import create_app
from app.dashboard.service import DashboardService
from app.processor.rule_store import RuleStore
from tests.test_dashboard_service import _write_fixture_data


def test_health_and_empty_dashboard_payload(tmp_path: Path) -> None:
    service = DashboardService(
        analytics_path=tmp_path / "analytics",
        processed_path=tmp_path / "processed",
        state_path=tmp_path / "state" / "sync_state.json",
        rules_path=tmp_path / "rules",
    )
    app = create_app(service=service, frontend_dist=tmp_path / "missing_dist")
    client = TestClient(app)

    health = client.get("/api/health")
    assert health.status_code == 200
    assert health.json() == {"status": "ok"}

    dash = client.get("/api/dashboard")
    assert dash.status_code == 200
    data = dash.json()
    assert data["issues"] == []
    assert data["sync_status"]["status"] == "No sync data"


def test_dashboard_endpoint_serves_parquet_data(tmp_path: Path) -> None:
    analytics_dir, processed_dir, state_file, rules_dir = _write_fixture_data(tmp_path)
    service = DashboardService(
        analytics_path=analytics_dir,
        processed_path=processed_dir,
        state_path=state_file,
        rules_path=rules_dir,
    )
    dist_dir = tmp_path / "dist"
    dist_dir.mkdir()
    dist_dir.joinpath("index.html").write_text("<html><body><div id='root'></div></body></html>", encoding="utf-8")

    app = create_app(service=service, frontend_dist=dist_dir)
    client = TestClient(app)

    res = client.get("/api/dashboard")
    assert res.status_code == 200
    body = res.json()
    assert len(body["issues"]) == 2
    assert body["issues"][0]["contexts"] == ["project::A", "project::B"]

    root = client.get("/")
    assert root.status_code == 200
    assert "<div id='root'>" in root.text

    missing_api = client.get("/api/does-not-exist")
    assert missing_api.status_code == 404


def test_admin_auth_and_operations(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setenv("ADMIN_PASSWORD", "secret-pass")
    service = DashboardService(
        analytics_path=tmp_path / "analytics",
        processed_path=tmp_path / "processed",
        state_path=tmp_path / "state" / "sync_state.json",
        rules_path=tmp_path / "rules",
    )
    app = create_app(service=service, frontend_dist=tmp_path / "missing_dist")
    client = TestClient(app)

    assert client.get("/api/admin/status").json() == {"authenticated": False}
    assert client.post("/api/admin/clear-cache").status_code == 401
    assert client.post("/api/admin/login", json={"password": "wrong"}).status_code == 401

    login_res = client.post("/api/admin/login", json={"password": "secret-pass"})
    assert login_res.status_code == 200
    assert login_res.json() == {"authenticated": True}
    assert client.get("/api/admin/status").json() == {"authenticated": True}

    cache_res = client.post("/api/admin/clear-cache")
    assert cache_res.status_code == 200
    assert cache_res.json() == {"ok": True}

    def fake_run(cmd, **_kwargs):
        return subprocess.CompletedProcess(
            args=cmd,
            returncode=0,
            stdout=f"ran {' '.join(cmd)}",
            stderr="",
        )

    monkeypatch.setattr("app.dashboard.admin.subprocess.run", fake_run)
    proc_res = client.post("/api/admin/run/processor")
    assert proc_res.status_code == 200
    assert proc_res.json()["success"] is True
    assert "app/processor/main.py" in proc_res.json()["stdout"]

    logout_res = client.post("/api/admin/logout")
    assert logout_res.status_code == 200
    assert logout_res.json() == {"authenticated": False}
    assert client.post("/api/admin/clear-cache").status_code == 401


def test_favicon_assets_and_missing_icon_do_not_return_html(tmp_path: Path) -> None:
    repo_root = Path(__file__).resolve().parents[1]
    favicon_png = repo_root / "packages" / "ui" / "public" / "static" / "favicon.png"
    favicon_32 = repo_root / "packages" / "ui" / "public" / "static" / "favicon-32x32.png"
    favicon_ico = repo_root / "packages" / "ui" / "public" / "favicon.ico"

    for png_path in (favicon_png, favicon_32):
        assert png_path.is_file()
        png_bytes = png_path.read_bytes()
        assert png_bytes[:8] == b"\x89PNG\r\n\x1a\n"
        bit_depth = struct.unpack(">B", png_bytes[24:25])[0]
        assert bit_depth == 8

    assert favicon_ico.is_file()
    assert favicon_ico.read_bytes()[:4] == b"\x00\x00\x01\x00"

    dist_dir = tmp_path / "dist"
    dist_dir.mkdir()
    dist_dir.joinpath("index.html").write_text("<html></html>", encoding="utf-8")

    service = DashboardService(
        analytics_path=tmp_path / "analytics",
        processed_path=tmp_path / "processed",
        state_path=tmp_path / "state" / "sync_state.json",
        rules_path=tmp_path / "rules",
    )
    app = create_app(service=service, frontend_dist=dist_dir)
    client = TestClient(app)

    missing_ico = client.get("/favicon.ico")
    assert missing_ico.status_code == 404

    dist_dir.joinpath("favicon.ico").write_bytes(favicon_ico.read_bytes())
    present_ico = client.get("/favicon.ico")
    assert present_ico.status_code == 200
    assert present_ico.headers["content-type"].startswith("image/")
    assert present_ico.headers["cache-control"] == "no-cache"
    assert present_ico.content[:4] == b"\x00\x00\x01\x00"


def _rules_client(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, calls: list[list[str]] | None = None
) -> tuple[TestClient, Path]:
    monkeypatch.setenv("ADMIN_PASSWORD", "secret-pass")
    analytics_dir, processed_dir, state_file, rules_dir = _write_fixture_data(tmp_path)
    service = DashboardService(
        analytics_path=analytics_dir,
        processed_path=processed_dir,
        state_path=state_file,
        rules_path=rules_dir,
    )
    template_dir = tmp_path / "template_rules"
    template_dir.mkdir()
    store = RuleStore(user_path=rules_dir, template_path=template_dir)
    client = TestClient(
        create_app(
            service=service,
            frontend_dist=tmp_path / "missing_dist",
            rule_store=store,
        )
    )

    def fake_run(cmd: list[str], **_kwargs: object) -> subprocess.CompletedProcess[str]:
        if calls is not None:
            calls.append(list(cmd))
        return subprocess.CompletedProcess(args=cmd, returncode=0, stdout="ok", stderr="")

    monkeypatch.setattr("app.dashboard.admin.subprocess.run", fake_run)
    return client, rules_dir


def _login(client: TestClient) -> None:
    res = client.post("/api/admin/login", json={"password": "secret-pass"})
    assert res.status_code == 200


def test_get_rules_returns_ordered_lists(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    client, _ = _rules_client(tmp_path, monkeypatch)

    res = client.get("/api/rules")

    assert res.status_code == 200
    body = res.json()
    assert body["source"] == "user"
    assert body["load_errors"] == {}
    item = body["rule_sets"][0]
    assert item["name"] == "default"
    assert len(item["revision"]) == 64
    category = item["rule"]["classification"][0]
    assert category["name"] == "priority"
    assert [v["name"] for v in category["values"]] == ["P1", "P2"]
    assert category["values"][0]["labels"] == ["priority::1"]
    assert item["rule"]["workflow"]["stages"][0]["description"] == "Peer review"


def test_put_rules_requires_login(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    client, _ = _rules_client(tmp_path, monkeypatch)
    item = client.get("/api/rules").json()["rule_sets"][0]

    res = client.put(
        "/api/admin/rules/default",
        json={"revision": item["revision"], "rule": item["rule"]},
    )

    assert res.status_code == 401


def test_put_rules_saves_runs_processor_and_refreshes_dashboard(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    calls: list[list[str]] = []
    client, rules_dir = _rules_client(tmp_path, monkeypatch, calls)
    _login(client)
    assert client.get("/api/dashboard").json()["stages"][0]["description"] == "Peer review"
    item = client.get("/api/rules").json()["rule_sets"][0]
    rule = item["rule"]
    rule["workflow"]["stages"][0]["description"] = "Second pair of eyes"
    rule["classification"][0]["values"].reverse()

    res = client.put(
        "/api/admin/rules/default", json={"revision": item["revision"], "rule": rule}
    )

    assert res.status_code == 200
    body = res.json()
    assert body["job"]["success"] is True
    assert body["rule_set"]["revision"] != item["revision"]
    assert any("app/processor/main.py" in cmd for cmd in calls)
    text = rules_dir.joinpath("default.yaml").read_text(encoding="utf-8")
    assert "Second pair of eyes" in text
    assert text.index("P2:") < text.index("P1:")
    assert (
        client.get("/api/dashboard").json()["stages"][0]["description"]
        == "Second pair of eyes"
    )


def test_put_rules_stale_revision_conflicts(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    client, _ = _rules_client(tmp_path, monkeypatch)
    _login(client)
    item = client.get("/api/rules").json()["rule_sets"][0]

    res = client.put(
        "/api/admin/rules/default", json={"revision": "stale", "rule": item["rule"]}
    )

    assert res.status_code == 409
    assert "Reload" in res.json()["detail"]


def test_put_rules_invalid_body_lists_problems(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    client, rules_dir = _rules_client(tmp_path, monkeypatch)
    _login(client)
    item = client.get("/api/rules").json()["rule_sets"][0]
    before = rules_dir.joinpath("default.yaml").read_bytes()
    rule = item["rule"]
    rule["workflow"]["stages"][0]["name"] = ""
    rule["classification"][0]["values"][0]["labels"] = ["regex:("]

    res = client.put(
        "/api/admin/rules/default", json={"revision": item["revision"], "rule": rule}
    )

    assert res.status_code == 422
    detail = res.json()["detail"]
    assert detail["message"] == "2 problems need fixing before these rules can be saved."
    assert {p["path"] for p in detail["problems"]} == {
        "workflow.stages.0.name",
        "classification.priority.0.labels.0",
    }
    assert rules_dir.joinpath("default.yaml").read_bytes() == before


def test_put_rules_unknown_name_not_found(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    client, _ = _rules_client(tmp_path, monkeypatch)
    _login(client)
    item = client.get("/api/rules").json()["rule_sets"][0]

    res = client.put(
        "/api/admin/rules/nope", json={"revision": item["revision"], "rule": item["rule"]}
    )

    assert res.status_code == 404


def test_put_rules_duplicate_classification_values_rejected(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    client, _ = _rules_client(tmp_path, monkeypatch)
    _login(client)
    item = client.get("/api/rules").json()["rule_sets"][0]
    rule = item["rule"]
    rule["classification"][0]["values"][1]["name"] = "P1"

    res = client.put(
        "/api/admin/rules/default", json={"revision": item["revision"], "rule": rule}
    )

    assert res.status_code == 422
    paths = [p["path"] for p in res.json()["detail"]["problems"]]
    assert paths == ["classification.priority.1.name"]


def test_put_rules_duplicate_names_skip_other_validation(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    client, _ = _rules_client(tmp_path, monkeypatch)
    _login(client)
    item = client.get("/api/rules").json()["rule_sets"][0]
    rule = item["rule"]
    rule["classification"] = [
        {
            "name": "type",
            "values": [
                {"name": "A", "labels": [], "title": []},
                {"name": "B", "labels": [], "title": []},
                {"name": "A", "labels": [], "title": []},
                {"name": "C", "labels": ["regex:("], "title": []},
            ],
        }
    ]

    res = client.put(
        "/api/admin/rules/default", json={"revision": item["revision"], "rule": rule}
    )

    assert res.status_code == 422
    detail = res.json()["detail"]
    assert detail["message"] == "1 problem needs fixing before these rules can be saved."
    assert [p["path"] for p in detail["problems"]] == ["classification.type.2.name"]


def test_put_rules_existing_project_conflict_does_not_block_edit(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    client, rules_dir = _rules_client(tmp_path, monkeypatch)
    rules_dir.joinpath("second.yaml").write_text("team: second\n", encoding="utf-8")
    _login(client)
    item = next(
        i for i in client.get("/api/rules").json()["rule_sets"] if i["name"] == "default"
    )
    rule = item["rule"]
    rule["workflow"]["stages"][0]["description"] = "Edited"

    ok = client.put(
        "/api/admin/rules/default", json={"revision": item["revision"], "rule": rule}
    )
    assert ok.status_code == 200

    item = next(
        i for i in client.get("/api/rules").json()["rule_sets"] if i["name"] == "default"
    )
    rule = item["rule"]
    rule["project_ids"] = [5]
    rules_dir.joinpath("second.yaml").write_text(
        "project_ids: [5]\nteam: second\n", encoding="utf-8"
    )
    bad = client.put(
        "/api/admin/rules/default", json={"revision": item["revision"], "rule": rule}
    )
    assert bad.status_code == 422
    assert [p["path"] for p in bad.json()["detail"]["problems"]] == ["project_ids"]


def test_first_save_from_template_seeds_user_dir(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("ADMIN_PASSWORD", "secret-pass")
    template = tmp_path / "template"
    user = tmp_path / "user"
    template.mkdir()
    template.joinpath("default.yaml").write_text(
        "team: default\nworkflow:\n  stages:\n    - name: Review\n", encoding="utf-8"
    )
    template.joinpath("other.yaml").write_text("project_ids: [5]\n", encoding="utf-8")
    before = template.joinpath("default.yaml").read_bytes()
    service = DashboardService(
        analytics_path=tmp_path / "analytics",
        processed_path=tmp_path / "processed",
        state_path=tmp_path / "state.json",
        rules_path=user,
    )
    client = TestClient(
        create_app(
            service=service,
            frontend_dist=tmp_path / "missing_dist",
            rule_store=RuleStore(user_path=user, template_path=template),
        )
    )
    monkeypatch.setattr(
        "app.dashboard.admin.subprocess.run",
        lambda cmd, **_kw: subprocess.CompletedProcess(cmd, 0, "ok", ""),
    )
    _login(client)
    first = client.get("/api/rules").json()
    assert first["source"] == "template"
    item = first["rule_sets"][0]

    res = client.put(
        "/api/admin/rules/default", json={"revision": item["revision"], "rule": item["rule"]}
    )

    assert res.status_code == 200
    assert client.get("/api/rules").json()["source"] == "user"
    assert template.joinpath("default.yaml").read_bytes() == before
    assert user.joinpath("default.yaml").is_file()
    assert user.joinpath("other.yaml").is_file()
    assert list(user.glob("*.tmp")) == []


def test_get_rules_reports_malformed_file(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    client, rules_dir = _rules_client(tmp_path, monkeypatch)
    rules_dir.joinpath("broken.yaml").write_text("project_ids: [unclosed\n", encoding="utf-8")

    body = client.get("/api/rules").json()

    assert [i["name"] for i in body["rule_sets"]] == ["default"]
    assert list(body["load_errors"]) == ["broken.yaml"]


def test_broken_rule_file_can_be_read_and_fixed_as_text(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    client, rules_dir = _rules_client(tmp_path, monkeypatch)
    rules_dir.joinpath("broken.yaml").write_text("project_ids: [unclosed\n", encoding="utf-8")
    _login(client)

    read = client.get("/api/rules/broken/text")

    assert read.status_code == 200
    assert read.json()["text"] == "project_ids: [unclosed\n"
    saved = client.put(
        "/api/admin/rules/broken/text",
        json={"revision": read.json()["revision"], "text": "project_ids: [9]\nteam: fixed\n"},
    )
    assert saved.status_code == 200
    body = client.get("/api/rules").json()
    assert body["load_errors"] == {}
    assert [i["name"] for i in body["rule_sets"]] == ["broken", "default"]


def test_get_rules_flags_a_file_that_shares_a_project(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    client, rules_dir = _rules_client(tmp_path, monkeypatch)
    rules_dir.joinpath("a.yaml").write_text("project_ids: [5]\nteam: a\n", encoding="utf-8")
    rules_dir.joinpath("b.yaml").write_text("project_ids: [5]\nteam: b\n", encoding="utf-8")

    body = client.get("/api/rules").json()

    assert [i["name"] for i in body["rule_sets"]] == ["a", "b", "default"]
    assert list(body["load_errors"]) == ["b.yaml"]
    assert "Project 5 is claimed by both 'a.yaml' and 'b.yaml'" in body["load_errors"]["b.yaml"]


def test_preview_requires_login_and_known_name(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    client, _ = _rules_client(tmp_path, monkeypatch)
    item = client.get("/api/rules").json()["rule_sets"][0]
    payload = {"rule": item["rule"]}

    assert client.post("/api/admin/rules/default/preview", json=payload).status_code == 401
    _login(client)
    assert client.post("/api/admin/rules/nope/preview", json=payload).status_code == 404
    assert client.post("/api/admin/rules/..%5Cx/preview", json=payload).status_code in (404, 422)


def test_preview_invalid_draft_returns_problems_without_impact(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    client, _ = _rules_client(tmp_path, monkeypatch)
    _login(client)
    rule = client.get("/api/rules").json()["rule_sets"][0]["rule"]
    rule["classification"][0]["values"][0]["labels"] = ["regex:("]

    res = client.post("/api/admin/rules/default/preview", json={"rule": rule})

    assert res.status_code == 200
    body = res.json()
    assert [p["path"] for p in body["problems"]] == ["classification.priority.0.labels.0"]
    assert body["impact"] is None


def test_preview_valid_draft_returns_impact_and_writes_nothing(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("ADMIN_PASSWORD", "secret-pass")
    template = tmp_path / "template"
    user = tmp_path / "user"
    template.mkdir()
    template.joinpath("default.yaml").write_text(
        "team: default\nworkflow:\n  stages:\n    - name: Review\n", encoding="utf-8"
    )
    before = template.joinpath("default.yaml").read_bytes()
    service = DashboardService(
        analytics_path=tmp_path / "analytics",
        processed_path=tmp_path / "processed",
        state_path=tmp_path / "state.json",
        rules_path=template,
    )
    client = TestClient(
        create_app(
            service=service,
            frontend_dist=tmp_path / "missing_dist",
            rule_store=RuleStore(user_path=user, template_path=template),
        )
    )
    _login(client)
    rule = client.get("/api/rules").json()["rule_sets"][0]["rule"]

    res = client.post("/api/admin/rules/default/preview", json={"rule": rule})

    assert res.status_code == 200
    body = res.json()
    assert body["problems"] == []
    assert body["impact"]["total_issues"] == 0
    assert body["impact"]["project_ids"] == []
    assert template.joinpath("default.yaml").read_bytes() == before
    assert not user.exists()


def test_preview_conflicting_rule_files_return_409(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    client, rules_dir = _rules_client(tmp_path, monkeypatch)
    for file_name in ("p_a.yaml", "p_b.yaml"):
        rules_dir.joinpath(file_name).write_text("project_ids: [5]\n", encoding="utf-8")
    pd.DataFrame({"id": [1]}).to_parquet(tmp_path / "processed" / "issues_101.parquet")
    _login(client)
    rule = next(
        i for i in client.get("/api/rules").json()["rule_sets"] if i["name"] == "default"
    )["rule"]

    res = client.post("/api/admin/rules/default/preview", json={"rule": rule})

    assert res.status_code == 409
    assert "Two rule files claim the same project" in res.json()["detail"]


def test_preview_skips_work_when_client_disconnected(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    client, _ = _rules_client(tmp_path, monkeypatch)
    _login(client)
    rule = client.get("/api/rules").json()["rule_sets"][0]["rule"]

    async def disconnected(_self: object) -> bool:
        return True

    def fail(*_args: object, **_kwargs: object) -> None:
        raise AssertionError("summarize_impact must not run")

    monkeypatch.setattr("starlette.requests.Request.is_disconnected", disconnected)
    monkeypatch.setattr("app.dashboard.rules_api.summarize_impact", fail)

    res = client.post("/api/admin/rules/default/preview", json={"rule": rule})

    assert res.status_code == 200
    assert res.json()["impact"] is None


def _new_rule(rule: dict[str, object], team: str, project_ids: list[int]) -> dict[str, object]:
    return {**rule, "team": team, "project_ids": project_ids}


def test_create_rule_set(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    calls: list[list[str]] = []
    client, rules_dir = _rules_client(tmp_path, monkeypatch, calls)
    base = client.get("/api/rules").json()["rule_sets"][0]["rule"]

    assert client.post(
        "/api/admin/rules", json={"rule": _new_rule(base, "Backend Team", [7])}
    ).status_code == 401
    _login(client)

    res = client.post(
        "/api/admin/rules", json={"rule": _new_rule(base, "Backend Team", [7])}
    )
    assert res.status_code == 200
    assert res.json()["rule_set"]["name"] == "backend-team"
    assert res.json()["job"]["success"] is True
    assert any("app/processor/main.py" in cmd for cmd in calls)
    assert rules_dir.joinpath("backend-team.yaml").is_file()
    names = [i["name"] for i in client.get("/api/rules").json()["rule_sets"]]
    assert names == ["backend-team", "default"]

    second = client.post(
        "/api/admin/rules", json={"rule": _new_rule(base, "Backend Team", [8])}
    )
    assert second.status_code == 200
    assert second.json()["rule_set"]["name"] == "backend-team-2"


def test_create_rule_set_validates_projects(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    client, _ = _rules_client(tmp_path, monkeypatch)
    _login(client)
    base = client.get("/api/rules").json()["rule_sets"][0]["rule"]
    assert client.post(
        "/api/admin/rules", json={"rule": _new_rule(base, "A", [7])}
    ).status_code == 200

    claimed = client.post("/api/admin/rules", json={"rule": _new_rule(base, "B", [7])})
    assert claimed.status_code == 422
    assert [p["path"] for p in claimed.json()["detail"]["problems"]] == ["project_ids"]

    second_default = client.post("/api/admin/rules", json={"rule": _new_rule(base, "C", [])})
    assert second_default.status_code == 422
    assert [p["path"] for p in second_default.json()["detail"]["problems"]] == ["project_ids"]

    no_team = client.post("/api/admin/rules", json={"rule": _new_rule(base, " ", [9])})
    assert no_team.status_code == 422
    assert [p["path"] for p in no_team.json()["detail"]["problems"]] == ["team"]


def test_delete_rule_set(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    calls: list[list[str]] = []
    client, rules_dir = _rules_client(tmp_path, monkeypatch, calls)
    base = client.get("/api/rules").json()["rule_sets"][0]
    created = client.post(
        "/api/admin/rules", json={"rule": _new_rule(base["rule"], "Temp", [7])}
    )
    assert created.status_code == 401
    _login(client)
    created = client.post(
        "/api/admin/rules", json={"rule": _new_rule(base["rule"], "Temp", [7])}
    ).json()["rule_set"]
    calls.clear()

    url = "/api/admin/rules/temp"
    client.cookies.clear()
    assert client.delete(url, params={"revision": created["revision"]}).status_code == 401
    _login(client)

    default = client.delete("/api/admin/rules/default", params={"revision": base["revision"]})
    assert default.status_code == 422
    assert default.json()["detail"] == (
        "The rule set that applies to all other projects cannot be deleted."
    )
    assert client.delete(url, params={"revision": "stale"}).status_code == 409
    assert client.delete("/api/admin/rules/nope", params={"revision": "x"}).status_code == 404

    ok = client.delete(url, params={"revision": created["revision"]})
    assert ok.status_code == 200
    assert ok.json()["job"]["success"] is True
    assert any("app/processor/main.py" in cmd for cmd in calls)
    assert not rules_dir.joinpath("temp.yaml").exists()
    assert len(list((rules_dir / ".history").glob("temp-*.yaml"))) == 1


def test_rule_versions(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("ADMIN_PASSWORD", "secret-pass")
    template = tmp_path / "template"
    user = tmp_path / "user"
    template.mkdir()
    template.joinpath("default.yaml").write_text(
        "team: shipped\nworkflow:\n  stages:\n    - name: Review\n", encoding="utf-8"
    )
    service = DashboardService(
        analytics_path=tmp_path / "analytics",
        processed_path=tmp_path / "processed",
        state_path=tmp_path / "state.json",
        rules_path=user,
    )
    client = TestClient(
        create_app(
            service=service,
            frontend_dist=tmp_path / "missing_dist",
            rule_store=RuleStore(user_path=user, template_path=template),
        )
    )
    monkeypatch.setattr(
        "app.dashboard.admin.subprocess.run",
        lambda cmd, **_kw: subprocess.CompletedProcess(cmd, 0, "ok", ""),
    )
    assert client.get("/api/admin/rules/default/versions").status_code == 401
    _login(client)
    item = client.get("/api/rules").json()["rule_sets"][0]
    for team in ("one", "two"):
        rule = {**item["rule"], "team": team}
        res = client.put(
            "/api/admin/rules/default", json={"revision": item["revision"], "rule": rule}
        )
        assert res.status_code == 200
        item = res.json()["rule_set"]

    versions = client.get("/api/admin/rules/default/versions").json()["versions"]
    assert [v["kind"] for v in versions] == ["history", "template"]
    assert versions[0]["saved_at"].endswith("+00:00") and versions[1]["saved_at"] is None
    assert client.get("/api/admin/rules/nope/versions").status_code == 404

    newest = client.get(f"/api/admin/rules/default/versions/{versions[0]['id']}")
    assert newest.json()["rule"]["team"] == "one"
    shipped = client.get("/api/admin/rules/default/versions/template")
    assert shipped.json()["rule"]["team"] == "shipped"
    assert client.get("/api/admin/rules/default/versions/not-an-id").status_code == 404
    assert client.get("/api/admin/rules/nope/versions/template").status_code == 404
    history_dir = user / ".history"
    broken = next(history_dir.glob("default-*.yaml"))
    broken.write_text("team: [unclosed\n", encoding="utf-8")
    unreadable = client.get(f"/api/admin/rules/default/versions/{broken.stem[len('default-'):]}")
    assert unreadable.status_code == 422
    assert unreadable.json()["detail"] == "This version cannot be read."


def test_default_name_and_deleting_extra_defaults(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    client, rules_dir = _rules_client(tmp_path, monkeypatch)
    assert client.get("/api/rules").json()["default_name"] == "default"
    rules_dir.joinpath("zeta.yaml").write_text("team: zeta\n", encoding="utf-8")
    body = client.get("/api/rules").json()
    assert body["default_name"] == "default"
    revisions = {i["name"]: i["revision"] for i in body["rule_sets"]}
    _login(client)

    effective = client.delete(
        "/api/admin/rules/default", params={"revision": revisions["default"]}
    )
    assert effective.status_code == 422
    assert "cannot be deleted" in effective.json()["detail"]

    extra = client.delete("/api/admin/rules/zeta", params={"revision": revisions["zeta"]})
    assert extra.status_code == 200
    assert not rules_dir.joinpath("zeta.yaml").exists()


def test_default_name_is_none_without_default_and_last_set_is_protected(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    client, rules_dir = _rules_client(tmp_path, monkeypatch)
    rules_dir.joinpath("default.yaml").write_text(
        "team: only\nproject_ids: [3]\n", encoding="utf-8"
    )
    body = client.get("/api/rules").json()
    assert body["default_name"] is None
    _login(client)

    res = client.delete(
        "/api/admin/rules/default", params={"revision": body["rule_sets"][0]["revision"]}
    )

    assert res.status_code == 422
    assert res.json()["detail"] == "The last rule set cannot be deleted."
    assert rules_dir.joinpath("default.yaml").is_file()


def test_rules_response_includes_palette_defaults(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    client, _ = _rules_client(tmp_path, monkeypatch)

    defaults = client.get("/api/rules").json()["palette_defaults"]

    assert defaults["light"]["bug"] == "#b51c3c"
    assert defaults["dark"]["bug"] == "#f5576c"


def test_invalid_colour_change_is_rejected_but_unchanged_named_colour_is_not(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    client, rules_dir = _rules_client(tmp_path, monkeypatch)
    rules_dir.joinpath("default.yaml").write_text(
        'team: default\ncolors:\n  light:\n    bug: red\nworkflow:\n  stages:\n    - name: Review\n',
        encoding="utf-8",
    )
    _login(client)
    item = client.get("/api/rules").json()["rule_sets"][0]
    rule = item["rule"]

    rule["workflow"]["stages"][0]["description"] = "Edited"
    ok = client.put(
        "/api/admin/rules/default", json={"revision": item["revision"], "rule": rule}
    )
    assert ok.status_code == 200

    item = ok.json()["rule_set"]
    original = json.loads(json.dumps(item["rule"]))
    rule = item["rule"]
    rule["colors"]["light"]["bug"] = "blue"
    bad = client.put(
        "/api/admin/rules/default", json={"revision": item["revision"], "rule": rule}
    )
    assert bad.status_code == 422
    assert [p["path"] for p in bad.json()["detail"]["problems"]] == ["colors.light.bug"]

    created = client.post(
        "/api/admin/rules",
        json={"rule": {**original, "team": "Copy", "project_ids": [4]}},
    )
    assert created.status_code == 200


def test_rule_text_endpoint(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    client, rules_dir = _rules_client(tmp_path, monkeypatch)

    res = client.get("/api/rules/default/text")

    assert res.status_code == 200
    assert res.json()["text"] == rules_dir.joinpath("default.yaml").read_text(encoding="utf-8")
    assert res.json()["path"].endswith("default.yaml")
    assert client.get("/api/rules/nope/text").status_code == 404

    _login(client)
    item = client.get("/api/rules").json()["rule_sets"][0]
    item["rule"]["workflow"]["stages"][0]["description"] = "Fresh text"
    assert client.put(
        "/api/admin/rules/default", json={"revision": item["revision"], "rule": item["rule"]}
    ).status_code == 200
    assert "Fresh text" in client.get("/api/rules/default/text").json()["text"]


def test_put_rule_text_saves_valid_yaml_and_preserves_comments(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    client, rules_dir = _rules_client(tmp_path, monkeypatch)
    item = client.get("/api/rules").json()["rule_sets"][0]

    unauth = client.put(
        "/api/admin/rules/default/text",
        json={"revision": item["revision"], "text": "team: x\n"},
    )
    assert unauth.status_code == 401

    _login(client)

    syntax_err = client.put(
        "/api/admin/rules/default/text",
        json={"revision": item["revision"], "text": "team: [unclosed\n"},
    )
    assert syntax_err.status_code == 422
    assert "YAML syntax error" in syntax_err.json()["detail"]

    invalid_rule = client.put(
        "/api/admin/rules/default/text",
        json={"revision": item["revision"], "text": "team: ''\n"},
    )
    assert invalid_rule.status_code == 422
    assert invalid_rule.json()["detail"]["problems"][0]["path"] == "team"

    stale = client.put(
        "/api/admin/rules/default/text",
        json={"revision": "wrong-rev", "text": "team: updated\n"},
    )
    assert stale.status_code == 409

    yaml_text = (
        "# Custom team comment\n"
        "team: platform\n"
        "workflow:\n"
        "  stages:\n"
        "    - name: Coding\n"
        "      labels: ['workflow::coding']\n"
        "      type: active\n"
    )
    saved = client.put(
        "/api/admin/rules/default/text",
        json={"revision": item["revision"], "text": yaml_text},
    )
    assert saved.status_code == 200
    assert saved.json()["rule_set"]["rule"]["team"] == "platform"
    assert saved.json()["job"]["success"] is True
    stored_text = rules_dir.joinpath("default.yaml").read_text(encoding="utf-8")
    assert "# Custom team comment" in stored_text
    assert "Coding" in stored_text


def test_import_rule_text_creates_and_replaces_with_history(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    client, rules_dir = _rules_client(tmp_path, monkeypatch)
    text = "# Imported comment\nteam: platform\nproject_ids: [77]\n"

    assert client.post("/api/admin/rules/platform/import", json={"text": text}).status_code == 401

    _login(client)

    created = client.post("/api/admin/rules/platform/import", json={"text": text})
    assert created.status_code == 200
    assert created.json()["rule_set"]["name"] == "platform"
    assert created.json()["rule_set"]["rule"]["project_ids"] == [77]
    assert created.json()["job"]["success"] is True
    assert "# Imported comment" in rules_dir.joinpath("platform.yaml").read_text(encoding="utf-8")
    assert not list(rules_dir.joinpath(".history").glob("platform-*.yaml"))

    replaced = client.post(
        "/api/admin/rules/platform/import",
        json={"text": "team: platform\nproject_ids: [77]\nvalidation:\n  stale_threshold_days: 9\n"},
    )
    assert replaced.status_code == 200
    assert replaced.json()["rule_set"]["rule"]["validation"]["stale_threshold_days"] == 9
    snapshots = list(rules_dir.joinpath(".history").glob("platform-*.yaml"))
    assert len(snapshots) == 1
    assert "# Imported comment" in snapshots[0].read_text(encoding="utf-8")
    names = [r["name"] for r in client.get("/api/rules").json()["rule_sets"]]
    assert "platform" in names


def test_import_rule_text_rejects_bad_input(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    client, rules_dir = _rules_client(tmp_path, monkeypatch)
    _login(client)
    before = sorted(p.name for p in rules_dir.glob("*.yaml"))

    syntax = client.post("/api/admin/rules/new/import", json={"text": "team: [unclosed\n"})
    assert syntax.status_code == 422
    assert "YAML syntax error" in syntax.json()["detail"]

    invalid = client.post("/api/admin/rules/new/import", json={"text": "team: ''\n"})
    assert invalid.status_code == 422
    assert invalid.json()["detail"]["problems"][0]["path"] == "team"

    bad_name = client.post("/api/admin/rules/Bad Name/import", json={"text": "team: x\n"})
    assert bad_name.status_code == 422

    traversal = client.post("/api/admin/rules/..%2Fescape/import", json={"text": "team: x\n"})
    assert traversal.status_code in (404, 422)

    assert sorted(p.name for p in rules_dir.glob("*.yaml")) == before


def test_import_rule_text_replaces_unreadable_file_and_scopes_colour_exemption(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    client, rules_dir = _rules_client(tmp_path, monkeypatch)
    _login(client)

    broken = rules_dir.joinpath("broken.yaml")
    broken.write_text("team: [unclosed\n", encoding="utf-8")
    fixed = client.post(
        "/api/admin/rules/broken/import", json={"text": "team: fixed\nproject_ids: [66]\n"}
    )
    assert fixed.status_code == 200
    snapshots = list(rules_dir.joinpath(".history").glob("broken-*.yaml"))
    assert len(snapshots) == 1
    assert snapshots[0].read_text(encoding="utf-8") == "team: [unclosed\n"

    legacy = "team: legacy\nproject_ids: [55]\ncolors:\n  light:\n    bug: blue\n"
    rules_dir.joinpath("legacy.yaml").write_text(legacy, encoding="utf-8")
    replaced = client.post("/api/admin/rules/legacy/import", json={"text": legacy})
    assert replaced.status_code == 200

    created = client.post("/api/admin/rules/legacy-copy/import", json={"text": legacy})
    assert created.status_code == 422
    assert "colors.light.bug" in [p["path"] for p in created.json()["detail"]["problems"]]
    assert not rules_dir.joinpath("legacy-copy.yaml").exists()


def _template_client(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> tuple[TestClient, Path, Path]:
    monkeypatch.setenv("ADMIN_PASSWORD", "secret-pass")
    template = tmp_path / "template"
    user = tmp_path / "user"
    template.mkdir()
    template.joinpath("default.yaml").write_text("team: default\n", encoding="utf-8")
    service = DashboardService(
        analytics_path=tmp_path / "analytics",
        processed_path=tmp_path / "processed",
        state_path=tmp_path / "state.json",
        rules_path=user,
    )
    client = TestClient(
        create_app(
            service=service,
            frontend_dist=tmp_path / "missing_dist",
            rule_store=RuleStore(user_path=user, template_path=template),
        )
    )
    monkeypatch.setattr(
        "app.dashboard.admin.subprocess.run",
        lambda cmd, **_kw: subprocess.CompletedProcess(cmd, 0, "ok", ""),
    )
    _login(client)
    return client, template, user


def test_import_rule_text_checks_name_before_content(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    client, _ = _rules_client(tmp_path, monkeypatch)
    _login(client)

    for suffix in ("import", "import/preview"):
        res = client.post(f"/api/admin/rules/Bad Name/{suffix}", json={"text": "team: [unclosed\n"})
        assert res.status_code == 422
        assert "Rule set names may only use" in res.json()["detail"]


def test_import_preview_returns_impact_without_writing(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    client, rules_dir = _rules_client(tmp_path, monkeypatch)
    text = "team: platform\nproject_ids: [77]\n"
    before = sorted(p.name for p in rules_dir.glob("*.yaml"))

    assert (
        client.post("/api/admin/rules/platform/import/preview", json={"text": text}).status_code
        == 401
    )
    _login(client)

    created = client.post("/api/admin/rules/platform/import/preview", json={"text": text})
    assert created.status_code == 200
    assert created.json()["problems"] == []
    assert created.json()["impact"] is not None

    replaced = client.post(
        "/api/admin/rules/default/import/preview",
        json={"text": "team: default\nvalidation:\n  stale_threshold_days: 3\n"},
    )
    assert replaced.status_code == 200
    assert replaced.json()["impact"] is not None

    broken = client.post("/api/admin/rules/platform/import/preview", json={"text": "team: ''\n"})
    assert broken.status_code == 422
    assert broken.json()["detail"]["problems"][0]["path"] == "team"
    syntax = client.post(
        "/api/admin/rules/platform/import/preview", json={"text": "team: [unclosed\n"}
    )
    assert syntax.status_code == 422

    assert sorted(p.name for p in rules_dir.glob("*.yaml")) == before
    assert not rules_dir.joinpath(".history").exists()


def test_import_keeps_unchanged_project_ids_on_replace_only(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    client, rules_dir = _rules_client(tmp_path, monkeypatch)
    _login(client)
    text = "team: dup\nproject_ids: [5]\n"
    rules_dir.joinpath("dup1.yaml").write_text(text, encoding="utf-8")
    rules_dir.joinpath("dup2.yaml").write_text(text, encoding="utf-8")

    replaced = client.post("/api/admin/rules/dup1/import", json={"text": text})
    assert replaced.status_code == 200

    created = client.post("/api/admin/rules/dup3/import", json={"text": text})
    assert created.status_code == 422
    assert {p["path"] for p in created.json()["detail"]["problems"]} == {"project_ids"}

    changed = client.post(
        "/api/admin/rules/dup1/import", json={"text": "team: dup\nproject_ids: [5, 6]\n"}
    )
    assert changed.status_code == 422


def test_import_from_template_source_seeds_user_dir(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    client, template, user = _template_client(tmp_path, monkeypatch)
    before = template.joinpath("default.yaml").read_bytes()
    assert client.get("/api/rules").json()["source"] == "template"

    preview = client.post(
        "/api/admin/rules/extra/import/preview", json={"text": "team: extra\nproject_ids: [8]\n"}
    )
    assert preview.status_code == 200
    assert not user.exists()

    created = client.post(
        "/api/admin/rules/extra/import", json={"text": "team: extra\nproject_ids: [8]\n"}
    )
    assert created.status_code == 200
    assert client.get("/api/rules").json()["source"] == "user"
    assert user.joinpath("default.yaml").is_file()
    assert user.joinpath("extra.yaml").is_file()
    assert not list(user.joinpath(".history").glob("*.yaml"))

    replaced = client.post("/api/admin/rules/default/import", json={"text": "team: renamed\n"})
    assert replaced.status_code == 200
    snapshots = list(user.joinpath(".history").glob("default-*.yaml"))
    assert len(snapshots) == 1
    assert snapshots[0].read_text(encoding="utf-8") == "team: default\n"
    assert template.joinpath("default.yaml").read_bytes() == before
