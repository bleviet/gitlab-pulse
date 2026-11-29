"""Live GitLab issue details and write actions for the issue drawer."""

import asyncio
import os

from fastapi import APIRouter, Header, HTTPException, Path, Response, status

from app.dashboard.admin import run_pipeline_step
from app.dashboard.gitlab_client import (
    ConfidentialIssueError,
    GitLabApiError,
    GitLabIssueClient,
)
from app.dashboard.schemas import (
    GitLabUser,
    IssueDetailResponse,
    IssueLabel,
    IssueLabelsRequest,
    IssueNoteRequest,
    ProjectSyncResponse,
)
from app.dashboard.service import DashboardService

_TOKEN_HEADER = "X-GitLab-Token"
_IMAGE_MEDIA_TYPES = frozenset(
    {
        "image/png",
        "image/jpeg",
        "image/gif",
        "image/webp",
        "image/avif",
        "image/bmp",
    }
)
_PASSTHROUGH_MESSAGES = {
    401: "GitLab rejected the access token.",
    403: "GitLab denied this action for your account.",
    404: "Not found in GitLab.",
}


def _gitlab_url() -> str:
    return os.environ.get("GITLAB_URL", "https://gitlab.com")


def _default_user_token() -> str | None:
    return os.environ.get("GITLAB_DEFAULT_USER_TOKEN", "").strip() or None


def _effective_user_token(user_token: str | None) -> str | None:
    return (user_token or "").strip() or _default_user_token()


def _with_write_flag(detail: IssueDetailResponse) -> IssueDetailResponse:
    if not _default_user_token():
        return detail
    return detail.model_copy(update={"server_write_enabled": True})


def _is_tracked(service: DashboardService, project_id: int) -> bool:
    return (service.processed_path / f"issues_{project_id}.parquet").exists()


def _http_error(exc: GitLabApiError) -> HTTPException:
    message = _PASSTHROUGH_MESSAGES.get(exc.status_code)
    if message is None:
        return HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY, detail="GitLab request failed."
        )
    return HTTPException(status_code=exc.status_code, detail=message)


def _write_client(user_token: str | None) -> GitLabIssueClient:
    token = _effective_user_token(user_token)
    if not token:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="A personal GitLab access token is required for this action.",
        )
    return GitLabIssueClient(_gitlab_url(), token)


def _read_client(
    service: DashboardService, project_id: int, user_token: str | None
) -> tuple[GitLabIssueClient, bool]:
    """Return a client and whether a user token (header or default) is used.

    The server token is only used for projects Pulse already tracks.
    """
    token = _effective_user_token(user_token)
    if token:
        return GitLabIssueClient(_gitlab_url(), token), True
    server_token = os.environ.get("GITLAB_TOKEN", "")
    if not server_token:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="No GitLab token available.",
        )
    if not _is_tracked(service, project_id):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="A personal GitLab access token is required for this project.",
        )
    return GitLabIssueClient(_gitlab_url(), server_token), False


def create_issues_router(service: DashboardService) -> APIRouter:
    """Build the router for live GitLab issue reads and writes.

    The user's personal access token arrives per request in the
    ``X-GitLab-Token`` header and is never logged or stored. Writes require it;
    reads of projects Pulse tracks fall back to the server token, without
    internal notes and confidential issues.
    """
    router = APIRouter(prefix="/api/gitlab", tags=["gitlab"])

    @router.get("/user", response_model=GitLabUser)
    def get_user(
        x_gitlab_token: str | None = Header(default=None, alias=_TOKEN_HEADER),
    ) -> GitLabUser:
        client = _write_client(x_gitlab_token)
        try:
            return client.get_current_user()
        except GitLabApiError as exc:
            raise _http_error(exc) from exc

    @router.get(
        "/projects/{project_id}/issues/{iid}", response_model=IssueDetailResponse
    )
    def get_issue(
        project_id: int,
        iid: int,
        x_gitlab_token: str | None = Header(default=None, alias=_TOKEN_HEADER),
    ) -> IssueDetailResponse:
        client, is_user_token = _read_client(service, project_id, x_gitlab_token)
        try:
            return _with_write_flag(
                client.fetch_issue_detail(
                    project_id, iid, is_user_token, allow_confidential=is_user_token
                )
            )
        except ConfidentialIssueError as exc:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Connect your GitLab account to view this confidential issue.",
            ) from exc
        except GitLabApiError as exc:
            raise _http_error(exc) from exc

    @router.get("/projects/{project_id}/labels", response_model=list[IssueLabel])
    def get_labels(
        project_id: int,
        x_gitlab_token: str | None = Header(default=None, alias=_TOKEN_HEADER),
    ) -> list[IssueLabel]:
        client, _ = _read_client(service, project_id, x_gitlab_token)
        try:
            return client.list_project_labels(project_id)
        except GitLabApiError as exc:
            raise _http_error(exc) from exc

    @router.get("/projects/{project_id}/uploads/{secret}/{filename}")
    def get_upload(
        project_id: int,
        secret: str = Path(pattern=r"^[0-9a-f]{32}$"),
        filename: str = Path(),
        x_gitlab_token: str | None = Header(default=None, alias=_TOKEN_HEADER),
    ) -> Response:
        """Proxy a raster image upload from a GitLab project.

        Browsers request images from other sites without the user's GitLab
        session, so uploads of private projects would not load. The response is
        served from the Pulse origin, where the user's token lives in
        localStorage, so only raster image types are passed through; SVG, HTML
        and every other type are refused so that no active content is served.
        """
        if filename in {".", ".."}:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail="Invalid upload filename.",
            )
        client, _ = _read_client(service, project_id, x_gitlab_token)
        try:
            content, content_type = client.download_upload(project_id, secret, filename)
        except GitLabApiError as exc:
            raise _http_error(exc) from exc
        media_type = content_type.split(";", 1)[0].strip().lower()
        if media_type not in _IMAGE_MEDIA_TYPES:
            raise HTTPException(
                status_code=status.HTTP_415_UNSUPPORTED_MEDIA_TYPE,
                detail="Only image uploads can be shown in GitLab Pulse.",
            )
        return Response(
            content=content,
            media_type=media_type,
            headers={
                "X-Content-Type-Options": "nosniff",
                "Content-Security-Policy": "sandbox; default-src 'none'",
                "Cache-Control": "private, max-age=300",
            },
        )

    @router.post(
        "/projects/{project_id}/issues/{iid}/notes",
        response_model=IssueDetailResponse,
    )
    def post_note(
        project_id: int,
        iid: int,
        payload: IssueNoteRequest,
        x_gitlab_token: str | None = Header(default=None, alias=_TOKEN_HEADER),
    ) -> IssueDetailResponse:
        client = _write_client(x_gitlab_token)
        try:
            client.add_note(project_id, iid, payload.body)
            return _with_write_flag(client.fetch_issue_detail(project_id, iid, True))
        except GitLabApiError as exc:
            raise _http_error(exc) from exc

    @router.put(
        "/projects/{project_id}/issues/{iid}/labels",
        response_model=IssueDetailResponse,
    )
    def put_labels(
        project_id: int,
        iid: int,
        payload: IssueLabelsRequest,
        x_gitlab_token: str | None = Header(default=None, alias=_TOKEN_HEADER),
    ) -> IssueDetailResponse:
        client = _write_client(x_gitlab_token)
        try:
            client.update_labels(project_id, iid, payload.add, payload.remove)
            return _with_write_flag(client.fetch_issue_detail(project_id, iid, True))
        except GitLabApiError as exc:
            raise _http_error(exc) from exc

    @router.post("/projects/{project_id}/sync", response_model=ProjectSyncResponse)
    async def sync_project(
        project_id: int,
        x_gitlab_token: str | None = Header(default=None, alias=_TOKEN_HEADER),
    ) -> ProjectSyncResponse:
        client = _write_client(x_gitlab_token)
        if not _is_tracked(service, project_id):
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Project is not tracked by GitLab Pulse.",
            )
        try:
            await asyncio.to_thread(client.check_project_access, project_id)
        except GitLabApiError as exc:
            raise _http_error(exc) from exc
        collector = await run_pipeline_step(
            "app/collector/orchestrator.py",
            "Collector (L1)",
            service,
            args=["--project-ids", str(project_id)],
        )
        if not collector.success:
            return ProjectSyncResponse(success=False)
        processor = await run_pipeline_step(
            "app/processor/main.py", "Processor (L2)", service
        )
        return ProjectSyncResponse(success=processor.success)

    return router
