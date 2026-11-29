"""Tests for the live GitLab issue endpoints, with GitLab mocked via respx."""

import json
from collections.abc import Sequence
from pathlib import Path
from typing import Any

import httpx
import pytest
import respx
from fastapi.testclient import TestClient

from app.dashboard.schemas import AdminJobResponse
from app.dashboard.server import create_app
from app.dashboard.service import DashboardService

GITLAB = "https://gitlab.test"
GRAPHQL_URL = f"{GITLAB}/api/graphql"
USER_URL = f"{GITLAB}/api/v4/user"
ISSUE_URL = f"{GITLAB}/api/v4/projects/7/issues/3"
NOTES_URL = f"{ISSUE_URL}/notes"
LABELS_URL = f"{GITLAB}/api/v4/projects/7/labels"
PROJECT_URL = f"{GITLAB}/api/v4/projects/7"
DETAIL_URL = "/api/gitlab/projects/7/issues/3"

USER_HEADERS = {"X-GitLab-Token": "user-token"}


def _graphql_user(username: str, avatar: str = "https://cdn.test/a.png") -> dict[str, Any]:
    return {
        "name": username.title(),
        "username": username,
        "avatarUrl": avatar,
        "webUrl": f"{GITLAB}/{username}",
    }


def _graphql_issue(
    notes: list[dict[str, Any]] | None = None,
    has_previous_page: bool = False,
    confidential: bool = False,
) -> dict[str, Any]:
    return {
        "data": {
            "projects": {
                "nodes": [
                    {
                        "issue": {
                            "iid": "3",
                            "title": "Broken build",
                            "state": "opened",
                            "confidential": confidential,
                            "webUrl": f"{GITLAB}/g/p/-/issues/3",
                            "descriptionHtml": "<p>Details</p>",
                            "createdAt": "2025-01-01T10:00:00Z",
                            "updatedAt": "2025-01-05T10:00:00Z",
                            "closedAt": None,
                            "author": _graphql_user("ada", "/uploads/ada.png"),
                            "assignees": {"nodes": [_graphql_user("bob")]},
                            "labels": {
                                "nodes": [
                                    {
                                        "title": "bug",
                                        "color": "#d9534f",
                                        "textColor": "#ffffff",
                                    }
                                ]
                            },
                            "milestone": {"title": "M1", "dueDate": "2025-02-01"},
                            "notes": {
                                "pageInfo": {"hasPreviousPage": has_previous_page},
                                "nodes": notes if notes is not None else [],
                            },
                        }
                    }
                ]
            }
        }
    }


def _note(
    note_id: str,
    created_at: str,
    *,
    system: bool = False,
    internal: bool = False,
    body: str = "<p>hi</p>",
) -> dict[str, Any]:
    return {
        "id": f"gid://gitlab/Note/{note_id}",
        "bodyHtml": body,
        "system": system,
        "internal": internal,
        "createdAt": created_at,
        "author": _graphql_user("ada"),
    }


@pytest.fixture
def service(tmp_path: Path) -> DashboardService:
    processed = tmp_path / "processed"
    processed.mkdir()
    processed.joinpath("issues_7.parquet").touch()
    return DashboardService(
        analytics_path=tmp_path / "analytics",
        processed_path=processed,
        state_path=tmp_path / "state" / "sync_state.json",
        rules_path=tmp_path / "rules",
    )


@pytest.fixture
def client(
    service: DashboardService, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> TestClient:
    monkeypatch.setenv("GITLAB_URL", GITLAB)
    monkeypatch.setenv("GITLAB_TOKEN", "server-token")
    monkeypatch.delenv("GITLAB_DEFAULT_USER_TOKEN", raising=False)
    app = create_app(service=service, frontend_dist=tmp_path / "missing_dist")
    return TestClient(app)


def test_detail_parsing(client: TestClient) -> None:
    notes = [
        _note("2", "2025-01-03T10:00:00Z", body="<p>second</p>"),
        _note("1", "2025-01-02T10:00:00Z", system=True, body="<p>added label</p>"),
    ]
    with respx.mock:
        respx.post(GRAPHQL_URL).respond(json=_graphql_issue(notes, has_previous_page=True))
        res = client.get(DETAIL_URL, headers=USER_HEADERS)

    assert res.status_code == 200
    body = res.json()
    assert body["project_id"] == 7
    assert body["iid"] == 3
    assert body["state"] == "opened"
    assert body["description_html"] == "<p>Details</p>"
    assert body["milestone"] == "M1"
    assert body["milestone_due_date"] == "2025-02-01"
    assert body["labels"] == [
        {"name": "bug", "color": "#d9534f", "text_color": "#ffffff"}
    ]
    assert body["assignees"][0]["username"] == "bob"
    assert body["author"]["avatar_url"] == f"{GITLAB}/uploads/ada.png"
    assert body["assignees"][0]["avatar_url"] == "https://cdn.test/a.png"
    assert [n["body_html"] for n in body["notes"]] == [
        "<p>added label</p>",
        "<p>second</p>",
    ]
    assert [n["system"] for n in body["notes"]] == [True, False]
    assert body["notes_truncated"] is True


def test_graphql_request_shape(client: TestClient) -> None:
    with respx.mock:
        route = respx.post(GRAPHQL_URL).respond(json=_graphql_issue())
        client.get(DETAIL_URL, headers=USER_HEADERS)

    sent = json.loads(route.calls.last.request.content)
    assert sent["variables"] == {"ids": ["gid://gitlab/Project/7"], "iid": "3"}


def test_internal_notes_dropped_with_server_token(client: TestClient) -> None:
    notes = [
        _note("1", "2025-01-02T10:00:00Z", body="<p>public</p>"),
        _note("2", "2025-01-03T10:00:00Z", internal=True, body="<p>secret</p>"),
    ]
    with respx.mock:
        route = respx.post(GRAPHQL_URL).respond(json=_graphql_issue(notes))
        res = client.get(DETAIL_URL)

    assert res.status_code == 200
    assert [n["body_html"] for n in res.json()["notes"]] == ["<p>public</p>"]
    assert route.calls.last.request.headers["Authorization"] == "Bearer server-token"


def test_internal_notes_kept_with_user_token(client: TestClient) -> None:
    notes = [
        _note("1", "2025-01-02T10:00:00Z", body="<p>public</p>"),
        _note("2", "2025-01-03T10:00:00Z", internal=True, body="<p>secret</p>"),
    ]
    with respx.mock:
        respx.post(GRAPHQL_URL).respond(json=_graphql_issue(notes))
        res = client.get(DETAIL_URL, headers=USER_HEADERS)

    assert [n["body_html"] for n in res.json()["notes"]] == [
        "<p>public</p>",
        "<p>secret</p>",
    ]


def test_user_token_takes_precedence_over_server_token(client: TestClient) -> None:
    with respx.mock:
        route = respx.post(GRAPHQL_URL).respond(json=_graphql_issue())
        client.get(DETAIL_URL, headers=USER_HEADERS)

    assert route.calls.last.request.headers["Authorization"] == "Bearer user-token"


def test_empty_user_token_header_falls_back_to_server_token(
    client: TestClient,
) -> None:
    with respx.mock:
        route = respx.post(GRAPHQL_URL).respond(json=_graphql_issue())
        client.get(DETAIL_URL, headers={"X-GitLab-Token": ""})

    assert route.calls.last.request.headers["Authorization"] == "Bearer server-token"


def test_read_without_any_token_is_401(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.delenv("GITLAB_TOKEN")
    with respx.mock:
        route = respx.post(GRAPHQL_URL).respond(json=_graphql_issue())
        detail = client.get(DETAIL_URL)
        labels = client.get("/api/gitlab/projects/7/labels")

    assert detail.status_code == 401
    assert detail.json()["detail"] == "No GitLab token available."
    assert labels.status_code == 401
    assert not route.called


@pytest.mark.parametrize(
    ("gitlab_status", "expected_status", "expected_detail"),
    [
        (401, 401, "GitLab rejected the access token."),
        (403, 403, "GitLab denied this action for your account."),
        (404, 404, "Not found in GitLab."),
        (500, 502, "GitLab request failed."),
    ],
)
def test_gitlab_error_mapping(
    client: TestClient,
    gitlab_status: int,
    expected_status: int,
    expected_detail: str,
) -> None:
    with respx.mock:
        respx.post(GRAPHQL_URL).respond(
            status_code=gitlab_status, json={"message": "nope"}
        )
        res = client.get(DETAIL_URL, headers=USER_HEADERS)

    assert res.status_code == expected_status
    assert res.json()["detail"] == expected_detail


def test_unknown_issue_is_404(client: TestClient) -> None:
    with respx.mock:
        respx.post(GRAPHQL_URL).respond(
            json={"data": {"projects": {"nodes": [{"issue": None}]}}}
        )
        res = client.get(DETAIL_URL, headers=USER_HEADERS)

    assert res.status_code == 404
    assert res.json()["detail"] == "Not found in GitLab."


def test_unknown_project_is_404(client: TestClient) -> None:
    with respx.mock:
        respx.post(GRAPHQL_URL).respond(json={"data": {"projects": {"nodes": []}}})
        res = client.get(DETAIL_URL, headers=USER_HEADERS)

    assert res.status_code == 404


def test_graphql_errors_are_502(client: TestClient) -> None:
    with respx.mock:
        respx.post(GRAPHQL_URL).respond(json={"errors": [{"message": "boom"}]})
        res = client.get(DETAIL_URL, headers=USER_HEADERS)

    assert res.status_code == 502
    assert res.json()["detail"] == "GitLab request failed."


def test_network_error_is_502(client: TestClient) -> None:
    with respx.mock:
        respx.post(GRAPHQL_URL).mock(side_effect=httpx.ConnectError("down"))
        res = client.get(DETAIL_URL, headers=USER_HEADERS)

    assert res.status_code == 502


def test_user_endpoint_returns_profile(client: TestClient) -> None:
    with respx.mock:
        route = respx.get(USER_URL).respond(
            json={
                "name": "Ada Lovelace",
                "username": "ada",
                "avatar_url": "/uploads/ada.png",
                "web_url": f"{GITLAB}/ada",
            }
        )
        res = client.get("/api/gitlab/user", headers=USER_HEADERS)

    assert res.status_code == 200
    assert res.json() == {
        "name": "Ada Lovelace",
        "username": "ada",
        "avatar_url": f"{GITLAB}/uploads/ada.png",
        "web_url": f"{GITLAB}/ada",
    }
    assert route.calls.last.request.headers["Authorization"] == "Bearer user-token"


def test_write_endpoints_require_user_token_even_with_server_token(
    client: TestClient,
) -> None:
    with respx.mock(assert_all_called=False) as mock:
        catch_all = mock.route().respond(json={})
        responses = [
            client.get("/api/gitlab/user"),
            client.post(f"{DETAIL_URL}/notes", json={"body": "hello"}),
            client.put(f"{DETAIL_URL}/labels", json={"add": ["bug"]}),
            client.post("/api/gitlab/projects/7/sync"),
        ]

    for res in responses:
        assert res.status_code == 401
        assert (
            res.json()["detail"]
            == "A personal GitLab access token is required for this action."
        )
    assert not catch_all.called


def test_post_note_sends_body_and_returns_refreshed_detail(
    client: TestClient,
) -> None:
    notes = [_note("9", "2025-01-06T10:00:00Z", body="<p>hello</p>")]
    with respx.mock:
        note_route = respx.post(NOTES_URL).respond(status_code=201, json={"id": 9})
        graphql_route = respx.post(GRAPHQL_URL).respond(json=_graphql_issue(notes))
        res = client.post(
            f"{DETAIL_URL}/notes", json={"body": "hello"}, headers=USER_HEADERS
        )

    assert res.status_code == 200
    assert json.loads(note_route.calls.last.request.content) == {"body": "hello"}
    assert note_route.calls.last.request.headers["Authorization"] == "Bearer user-token"
    assert (
        graphql_route.calls.last.request.headers["Authorization"]
        == "Bearer user-token"
    )
    assert res.json()["notes"][0]["body_html"] == "<p>hello</p>"


def test_post_note_gitlab_forbidden(client: TestClient) -> None:
    with respx.mock:
        respx.post(NOTES_URL).respond(status_code=403, json={"message": "403 Forbidden"})
        res = client.post(
            f"{DETAIL_URL}/notes", json={"body": "hello"}, headers=USER_HEADERS
        )

    assert res.status_code == 403
    assert res.json()["detail"] == "GitLab denied this action for your account."


@pytest.mark.parametrize("body", ["", "   \n\t"])
def test_blank_note_is_422(client: TestClient, body: str) -> None:
    with respx.mock(assert_all_called=False) as mock:
        catch_all = mock.route().respond(json={})
        res = client.post(
            f"{DETAIL_URL}/notes", json={"body": body}, headers=USER_HEADERS
        )

    assert res.status_code == 422
    assert not catch_all.called


def test_put_labels_sends_add_and_remove(client: TestClient) -> None:
    with respx.mock:
        put_route = respx.put(ISSUE_URL).respond(json={"iid": 3})
        respx.post(GRAPHQL_URL).respond(json=_graphql_issue())
        res = client.put(
            f"{DETAIL_URL}/labels",
            json={"add": ["bug", "p1"], "remove": ["triage"]},
            headers=USER_HEADERS,
        )

    assert res.status_code == 200
    assert json.loads(put_route.calls.last.request.content) == {
        "add_labels": "bug,p1",
        "remove_labels": "triage",
    }
    assert put_route.calls.last.request.headers["Authorization"] == "Bearer user-token"
    assert res.json()["labels"][0]["name"] == "bug"


def test_put_labels_omits_empty_side(client: TestClient) -> None:
    with respx.mock:
        put_route = respx.put(ISSUE_URL).respond(json={"iid": 3})
        respx.post(GRAPHQL_URL).respond(json=_graphql_issue())
        client.put(
            f"{DETAIL_URL}/labels", json={"remove": ["triage"]}, headers=USER_HEADERS
        )

    assert json.loads(put_route.calls.last.request.content) == {
        "remove_labels": "triage"
    }


def test_put_labels_rejects_empty_request(client: TestClient) -> None:
    with respx.mock(assert_all_called=False) as mock:
        catch_all = mock.route().respond(json={})
        res = client.put(
            f"{DETAIL_URL}/labels",
            json={"add": [], "remove": []},
            headers=USER_HEADERS,
        )

    assert res.status_code == 422
    assert not catch_all.called


def test_label_listing_follows_next_page(client: TestClient) -> None:
    def label(name: str) -> dict[str, str]:
        return {"name": name, "color": "#112233", "text_color": "#ffffff"}

    def responder(request: httpx.Request) -> httpx.Response:
        page = request.url.params.get("page", "1")
        if page == "1":
            return httpx.Response(200, json=[label("a"), label("b")], headers={"X-Next-Page": "2"})
        return httpx.Response(200, json=[label("c")], headers={"X-Next-Page": ""})

    with respx.mock:
        route = respx.get(LABELS_URL).mock(side_effect=responder)
        res = client.get("/api/gitlab/projects/7/labels", headers=USER_HEADERS)

    assert res.status_code == 200
    assert [item["name"] for item in res.json()] == ["a", "b", "c"]
    assert route.call_count == 2
    first = route.calls[0].request.url.params
    assert first["per_page"] == "100"
    assert first["include_ancestor_groups"] == "true"


class _ScriptRecorder:
    def __init__(self, results: dict[str, bool]) -> None:
        self.results = results
        self.calls: list[tuple[str, tuple[str, ...]]] = []

    async def __call__(
        self, script_path: str, step: str, args: Sequence[str] = ()
    ) -> AdminJobResponse:
        self.calls.append((script_path, tuple(args)))
        success = self.results[script_path]
        return AdminJobResponse(
            step=step,
            returncode=0 if success else 1,
            stdout="",
            stderr="",
            success=success,
        )


def _install_recorder(
    monkeypatch: pytest.MonkeyPatch,
    service: DashboardService,
    results: dict[str, bool],
) -> tuple[_ScriptRecorder, list[int]]:
    recorder = _ScriptRecorder(results)
    cleared: list[int] = []
    monkeypatch.setattr("app.dashboard.admin._run_script", recorder)
    monkeypatch.setattr(service, "clear_cache", lambda: cleared.append(1))
    return recorder, cleared


def test_sync_runs_collector_then_processor(
    client: TestClient, service: DashboardService, monkeypatch: pytest.MonkeyPatch
) -> None:
    recorder, cleared = _install_recorder(
        monkeypatch,
        service,
        {"app/collector/orchestrator.py": True, "app/processor/main.py": True},
    )
    with respx.mock:
        respx.get(PROJECT_URL).respond(json={"id": 7})
        res = client.post("/api/gitlab/projects/7/sync", headers=USER_HEADERS)

    assert res.status_code == 200
    assert res.json() == {"success": True}
    assert recorder.calls == [
        ("app/collector/orchestrator.py", ("--project-ids", "7")),
        ("app/processor/main.py", ()),
    ]
    assert len(cleared) == 2


def test_sync_skips_processor_when_collector_fails(
    client: TestClient, service: DashboardService, monkeypatch: pytest.MonkeyPatch
) -> None:
    recorder, cleared = _install_recorder(
        monkeypatch,
        service,
        {"app/collector/orchestrator.py": False, "app/processor/main.py": True},
    )
    with respx.mock:
        respx.get(PROJECT_URL).respond(json={"id": 7})
        res = client.post("/api/gitlab/projects/7/sync", headers=USER_HEADERS)

    assert res.status_code == 200
    assert res.json() == {"success": False}
    assert [call[0] for call in recorder.calls] == ["app/collector/orchestrator.py"]
    assert cleared == []


def test_sync_reports_processor_failure(
    client: TestClient, service: DashboardService, monkeypatch: pytest.MonkeyPatch
) -> None:
    _install_recorder(
        monkeypatch,
        service,
        {"app/collector/orchestrator.py": True, "app/processor/main.py": False},
    )
    with respx.mock:
        respx.get(PROJECT_URL).respond(json={"id": 7})
        res = client.post("/api/gitlab/projects/7/sync", headers=USER_HEADERS)

    assert res.json() == {"success": False}


def test_sync_rejects_invalid_token_without_running_anything(
    client: TestClient, service: DashboardService, monkeypatch: pytest.MonkeyPatch
) -> None:
    recorder, _ = _install_recorder(
        monkeypatch,
        service,
        {"app/collector/orchestrator.py": True, "app/processor/main.py": True},
    )
    with respx.mock:
        respx.get(PROJECT_URL).respond(
            status_code=401, json={"message": "401 Unauthorized"}
        )
        res = client.post("/api/gitlab/projects/7/sync", headers=USER_HEADERS)

    assert res.status_code == 401
    assert res.json()["detail"] == "GitLab rejected the access token."
    assert recorder.calls == []


@pytest.mark.parametrize(
    ("gitlab_status", "expected_status"), [(403, 403), (404, 404)]
)
def test_sync_requires_project_access_for_user_token(
    client: TestClient,
    service: DashboardService,
    monkeypatch: pytest.MonkeyPatch,
    gitlab_status: int,
    expected_status: int,
) -> None:
    recorder, _ = _install_recorder(
        monkeypatch,
        service,
        {"app/collector/orchestrator.py": True, "app/processor/main.py": True},
    )
    with respx.mock:
        route = respx.get(PROJECT_URL).respond(
            status_code=gitlab_status, json={"message": "nope"}
        )
        res = client.post("/api/gitlab/projects/7/sync", headers=USER_HEADERS)

    assert res.status_code == expected_status
    assert route.calls.last.request.headers["Authorization"] == "Bearer user-token"
    assert recorder.calls == []


def test_sync_rejects_untracked_project(
    client: TestClient, service: DashboardService, monkeypatch: pytest.MonkeyPatch
) -> None:
    recorder, _ = _install_recorder(
        monkeypatch,
        service,
        {"app/collector/orchestrator.py": True, "app/processor/main.py": True},
    )
    with respx.mock(assert_all_called=False) as mock:
        catch_all = mock.route().respond(json={})
        res = client.post("/api/gitlab/projects/99/sync", headers=USER_HEADERS)

    assert res.status_code == 404
    assert res.json()["detail"] == "Project is not tracked by GitLab Pulse."
    assert recorder.calls == []
    assert not catch_all.called


def test_server_token_fallback_only_for_tracked_projects(client: TestClient) -> None:
    with respx.mock(assert_all_called=False) as mock:
        catch_all = mock.route().respond(json={})
        detail = client.get("/api/gitlab/projects/99/issues/3")
        labels = client.get("/api/gitlab/projects/99/labels")

    for res in (detail, labels):
        assert res.status_code == 401
        assert (
            res.json()["detail"]
            == "A personal GitLab access token is required for this project."
        )
    assert not catch_all.called


def test_user_token_reads_untracked_project(client: TestClient) -> None:
    with respx.mock:
        route = respx.post(GRAPHQL_URL).respond(json=_graphql_issue())
        res = client.get("/api/gitlab/projects/99/issues/3", headers=USER_HEADERS)

    assert res.status_code == 200
    assert route.calls.last.request.headers["Authorization"] == "Bearer user-token"


def test_confidential_issue_needs_user_token(client: TestClient) -> None:
    with respx.mock:
        respx.post(GRAPHQL_URL).respond(json=_graphql_issue(confidential=True))
        denied = client.get(DETAIL_URL)
        allowed = client.get(DETAIL_URL, headers=USER_HEADERS)

    assert denied.status_code == 403
    assert (
        denied.json()["detail"]
        == "Connect your GitLab account to view this confidential issue."
    )
    assert allowed.status_code == 200
    assert "confidential" not in allowed.json()


def test_notes_query_asks_for_newest_notes(client: TestClient) -> None:
    with respx.mock:
        route = respx.post(GRAPHQL_URL).respond(json=_graphql_issue())
        client.get(DETAIL_URL, headers=USER_HEADERS)

    query = json.loads(route.calls.last.request.content)["query"]
    assert "notes(last: 100)" in query
    assert "hasPreviousPage" in query


SECRET = "0123456789abcdef0123456789abcdef"
PNG_BYTES = b"\x89PNG\r\n\x1a\nfake"


def _upload_url(project_id: int, filename: str) -> str:
    return f"{GITLAB}/api/v4/projects/{project_id}/uploads/{SECRET}/{filename}"


def test_upload_proxy_streams_image_with_safe_headers(client: TestClient) -> None:
    with respx.mock:
        route = respx.get(_upload_url(7, "my%20caf%C3%A9.png")).respond(
            content=PNG_BYTES, headers={"Content-Type": "image/PNG; charset=binary"}
        )
        res = client.get(
            f"/api/gitlab/projects/7/uploads/{SECRET}/my%20caf%C3%A9.png",
            headers=USER_HEADERS,
        )

    assert res.status_code == 200
    assert res.content == PNG_BYTES
    assert res.headers["content-type"] == "image/png"
    assert res.headers["x-content-type-options"] == "nosniff"
    assert res.headers["content-security-policy"] == "sandbox; default-src 'none'"
    assert res.headers["cache-control"] == "private, max-age=300"
    assert route.calls.last.request.headers["Authorization"] == "Bearer user-token"
    assert route.calls.last.request.url.raw_path.endswith(b"/my%20caf%C3%A9.png")


def test_upload_proxy_uses_server_token_for_tracked_project(client: TestClient) -> None:
    with respx.mock:
        route = respx.get(_upload_url(7, "a.png")).respond(
            content=PNG_BYTES, headers={"Content-Type": "image/png"}
        )
        res = client.get(f"/api/gitlab/projects/7/uploads/{SECRET}/a.png")

    assert res.status_code == 200
    assert route.calls.last.request.headers["Authorization"] == "Bearer server-token"


def test_upload_proxy_untracked_project_needs_user_token(client: TestClient) -> None:
    with respx.mock(assert_all_called=False) as mock:
        catch_all = mock.route().respond(json={})
        res = client.get(f"/api/gitlab/projects/99/uploads/{SECRET}/a.png")

    assert res.status_code == 401
    assert not catch_all.called


@pytest.mark.parametrize("secret", ["abc", "0123456789ABCDEF0123456789ABCDEF", "z" * 32])
def test_upload_proxy_rejects_bad_secret(client: TestClient, secret: str) -> None:
    with respx.mock(assert_all_called=False) as mock:
        catch_all = mock.route().respond(json={})
        res = client.get(
            f"/api/gitlab/projects/7/uploads/{secret}/a.png", headers=USER_HEADERS
        )

    assert res.status_code == 422
    assert not catch_all.called


@pytest.mark.parametrize("filename", ["%2e", "%2e%2e"])
def test_upload_proxy_rejects_dot_segment_filename(
    client: TestClient, filename: str
) -> None:
    with respx.mock(assert_all_called=False) as mock:
        catch_all = mock.route().respond(json={})
        res = client.get(
            f"/api/gitlab/projects/7/uploads/{'a' * 32}/{filename}",
            headers=USER_HEADERS,
        )

    assert res.status_code == 422
    assert not catch_all.called


def test_upload_proxy_streams_svg_with_safe_headers(client: TestClient) -> None:
    svg = b'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="10" height="10"/></svg>'
    with respx.mock:
        respx.get(_upload_url(7, "diagram.svg")).respond(
            content=svg, headers={"Content-Type": "image/svg+xml; charset=utf-8"}
        )
        res = client.get(
            f"/api/gitlab/projects/7/uploads/{SECRET}/diagram.svg",
            headers=USER_HEADERS,
        )

    assert res.status_code == 200
    assert res.content == svg
    assert res.headers["content-type"] == "image/svg+xml"
    assert res.headers["x-content-type-options"] == "nosniff"
    assert res.headers["content-security-policy"] == "sandbox; default-src 'none'"
    assert res.headers["content-disposition"] == "attachment"


@pytest.mark.parametrize(
    ("filename", "payload", "upstream_ct", "expected_ct"),
    [
        ("chart.png", PNG_BYTES, "application/octet-stream", "image/png"),
        (
            "diagram.svg",
            b'<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg"></svg>',
            "application/octet-stream",
            "image/svg+xml",
        ),
        (
            "diagram.svg",
            b'<svg xmlns="http://www.w3.org/2000/svg"></svg>',
            "text/plain; charset=utf-8",
            "image/svg+xml",
        ),
    ],
)
def test_upload_proxy_sniffs_octet_stream_images(
    client: TestClient,
    filename: str,
    payload: bytes,
    upstream_ct: str,
    expected_ct: str,
) -> None:
    with respx.mock:
        respx.get(_upload_url(7, filename)).respond(
            content=payload, headers={"Content-Type": upstream_ct}
        )
        res = client.get(
            f"/api/gitlab/projects/7/uploads/{SECRET}/{filename}",
            headers=USER_HEADERS,
        )

    assert res.status_code == 200
    assert res.headers["content-type"] == expected_ct
    assert res.content == payload
    if expected_ct == "image/svg+xml":
        assert res.headers["content-disposition"] == "attachment"


@pytest.mark.parametrize(
    ("filename", "content_type"),
    [
        ("a.html", "text/html; charset=utf-8"),
        ("a.js", "application/javascript"),
        ("fake.png", "application/octet-stream"),
        ("fake.svg", "application/octet-stream"),
        ("a", ""),
    ],
)
def test_upload_proxy_refuses_non_image_content(
    client: TestClient, filename: str, content_type: str
) -> None:
    with respx.mock:
        respx.get(_upload_url(7, filename)).respond(
            content=b"<html></html>", headers={"Content-Type": content_type}
        )
        res = client.get(
            f"/api/gitlab/projects/7/uploads/{SECRET}/{filename}", headers=USER_HEADERS
        )

    assert res.status_code == 415
    assert res.json()["detail"] == "Only image uploads can be shown in GitLab Pulse."


def test_upload_proxy_maps_gitlab_404(client: TestClient) -> None:
    with respx.mock:
        respx.get(_upload_url(7, "a.png")).respond(status_code=404, json={"message": "404"})
        res = client.get(
            f"/api/gitlab/projects/7/uploads/{SECRET}/a.png", headers=USER_HEADERS
        )

    assert res.status_code == 404
    assert res.json()["detail"] == "Not found in GitLab."


def test_default_user_token_enables_writes_and_sets_flag(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("GITLAB_DEFAULT_USER_TOKEN", "default-pat")
    with respx.mock:
        user_route = respx.get(f"{GITLAB}/api/v4/user").respond(
            json={"name": "Root", "username": "root", "avatar_url": None, "web_url": None}
        )
        detail_route = respx.post(GRAPHQL_URL).respond(json=_graphql_issue([]))
        note_route = respx.post(f"{GITLAB}/api/v4/projects/7/issues/3/notes").respond(
            json={"id": 1}
        )

        user_res = client.get("/api/gitlab/user")
        detail_res = client.get(DETAIL_URL)
        note_res = client.post(f"{DETAIL_URL}/notes", json={"body": "hi"})

    assert user_res.status_code == 200
    assert user_res.json()["username"] == "root"
    assert user_route.calls.last.request.headers["Authorization"] == "Bearer default-pat"
    assert detail_res.status_code == 200
    assert detail_res.json()["server_write_enabled"] is True
    assert detail_route.calls[0].request.headers["Authorization"] == "Bearer default-pat"
    assert note_res.status_code == 200
    assert note_res.json()["server_write_enabled"] is True
    assert note_route.calls.last.request.headers["Authorization"] == "Bearer default-pat"


def test_header_token_overrides_default_user_token(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("GITLAB_DEFAULT_USER_TOKEN", "default-pat")
    with respx.mock:
        user_route = respx.get(f"{GITLAB}/api/v4/user").respond(
            json={"name": "Ada", "username": "ada", "avatar_url": None, "web_url": None}
        )
        res = client.get("/api/gitlab/user", headers=USER_HEADERS)

    assert res.status_code == 200
    assert user_route.calls.last.request.headers["Authorization"] == "Bearer user-token"
