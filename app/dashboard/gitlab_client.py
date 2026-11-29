"""Live GitLab client for the issue drawer (Layer 3).

Reads issue details and writes comments and labels with a caller-supplied token.
Tokens are used for the request only; they are never logged or stored.
"""

from typing import Any
from urllib.parse import quote

import httpx

from app.dashboard.schemas import (
    GitLabUser,
    IssueDetailResponse,
    IssueLabel,
    IssueNote,
)

_TIMEOUT_SECONDS = 30.0
_NETWORK_ERROR_STATUS = 502

ISSUE_DETAIL_QUERY = """
query($ids: [ID!], $iid: String!) {
  projects(ids: $ids) {
    nodes {
      issue(iid: $iid) {
        iid
        title
        state
        webUrl
        confidential
        descriptionHtml
        createdAt
        updatedAt
        closedAt
        author { name username avatarUrl webUrl }
        assignees { nodes { name username avatarUrl webUrl } }
        labels { nodes { title color textColor } }
        milestone { title dueDate }
        notes(last: 100) {
          pageInfo { hasPreviousPage }
          nodes {
            id
            bodyHtml
            system
            internal
            createdAt
            author { name username avatarUrl webUrl }
          }
        }
      }
    }
  }
}
"""


class GitLabApiError(Exception):
    """A GitLab request failed.

    Attributes:
        status_code: HTTP status returned by GitLab, or 502 for network errors
            and malformed or GraphQL-level failures
        message: Short description of the failure
    """

    def __init__(self, status_code: int, message: str) -> None:
        """Store the failing status code and message."""
        super().__init__(f"GitLab API error {status_code}: {message}")
        self.status_code = status_code
        self.message = message


class ConfidentialIssueError(GitLabApiError):
    """A confidential issue was requested without the user's own token."""

    def __init__(self) -> None:
        """Create the error with the fixed 403 status."""
        super().__init__(403, "Confidential issue.")


class GitLabIssueClient:
    """Client for the GitLab REST and GraphQL endpoints used by the issue drawer."""

    def __init__(self, gitlab_url: str, token: str) -> None:
        """Initialize the client.

        Args:
            gitlab_url: GitLab instance base URL
            token: Personal or server access token sent as a Bearer token
        """
        self.gitlab_url = gitlab_url.rstrip("/")
        self._headers = {"Authorization": f"Bearer {token}"}

    def get_current_user(self) -> GitLabUser:
        """Return the user that owns the token.

        Raises:
            GitLabApiError: If GitLab rejects the request or is unreachable
        """
        response = self._request("GET", "/api/v4/user")
        return self._parse_user(self._json(response))

    def check_project_access(self, project_id: int) -> None:
        """Check that the token can read a project.

        Args:
            project_id: Numeric GitLab project ID

        Raises:
            GitLabApiError: If GitLab denies access, the project does not exist,
                or GitLab is unreachable
        """
        self._request("GET", f"/api/v4/projects/{project_id}")

    def download_upload(
        self, project_id: int, secret: str, filename: str
    ) -> tuple[bytes, str]:
        """Download a project upload (needs GitLab 17.4 or later).

        Args:
            project_id: Numeric GitLab project ID
            secret: The 32 character hex secret from the upload URL
            filename: File name from the upload URL

        Returns:
            The file content and its Content-Type header value

        Raises:
            GitLabApiError: If GitLab rejects the request or is unreachable
        """
        response = self._request(
            "GET",
            f"/api/v4/projects/{project_id}/uploads/{secret}/"
            f"{quote(filename, safe='')}",
        )
        return response.content, response.headers.get("content-type", "")

    def fetch_issue_detail(
        self,
        project_id: int,
        iid: int,
        include_internal_notes: bool,
        allow_confidential: bool = True,
    ) -> IssueDetailResponse:
        """Fetch one issue with its description, labels and notes via GraphQL.

        Args:
            project_id: Numeric GitLab project ID
            iid: Issue IID within the project
            include_internal_notes: Keep internal (confidential) notes when True
            allow_confidential: Return confidential issues; when False they raise
                ConfidentialIssueError

        Returns:
            The issue detail with the newest 100 notes sorted by creation time
            ascending

        Raises:
            ConfidentialIssueError: If the issue is confidential and
                ``allow_confidential`` is False
            GitLabApiError: If the request fails, GraphQL reports errors, or the
                issue does not exist (404)
        """
        response = self._request(
            "POST",
            "/api/graphql",
            json={
                "query": ISSUE_DETAIL_QUERY,
                "variables": {
                    "ids": [f"gid://gitlab/Project/{project_id}"],
                    "iid": str(iid),
                },
            },
        )
        payload = self._json(response)
        if payload.get("errors"):
            raise GitLabApiError(_NETWORK_ERROR_STATUS, "GraphQL request failed.")

        nodes = ((payload.get("data") or {}).get("projects") or {}).get("nodes") or []
        issue = nodes[0].get("issue") if nodes else None
        if not issue:
            raise GitLabApiError(404, "Issue not found.")
        if issue.get("confidential") and not allow_confidential:
            raise ConfidentialIssueError()
        return self._parse_issue(project_id, issue, include_internal_notes)

    def list_project_labels(self, project_id: int) -> list[IssueLabel]:
        """List all labels available to a project, including group labels.

        Raises:
            GitLabApiError: If GitLab rejects the request or is unreachable
        """
        labels: list[IssueLabel] = []
        page = "1"
        while page:
            response = self._request(
                "GET",
                f"/api/v4/projects/{project_id}/labels",
                params={
                    "per_page": "100",
                    "page": page,
                    "include_ancestor_groups": "true",
                },
            )
            for item in self._json_list(response):
                labels.append(
                    IssueLabel(
                        name=item["name"],
                        color=item["color"],
                        text_color=item["text_color"],
                    )
                )
            page = response.headers.get("X-Next-Page", "").strip()
        return labels

    def add_note(self, project_id: int, iid: int, body: str) -> None:
        """Add a comment to an issue.

        Raises:
            GitLabApiError: If GitLab rejects the request or is unreachable
        """
        self._request(
            "POST",
            f"/api/v4/projects/{project_id}/issues/{iid}/notes",
            json={"body": body},
        )

    def update_labels(
        self, project_id: int, iid: int, add: list[str], remove: list[str]
    ) -> None:
        """Add and remove labels on an issue.

        Raises:
            GitLabApiError: If GitLab rejects the request or is unreachable
        """
        data: dict[str, str] = {}
        if add:
            data["add_labels"] = ",".join(add)
        if remove:
            data["remove_labels"] = ",".join(remove)
        self._request(
            "PUT", f"/api/v4/projects/{project_id}/issues/{iid}", json=data
        )

    def _request(
        self,
        method: str,
        path: str,
        json: dict[str, Any] | None = None,
        params: dict[str, str] | None = None,
    ) -> httpx.Response:
        try:
            with httpx.Client(timeout=_TIMEOUT_SECONDS) as client:
                response = client.request(
                    method,
                    f"{self.gitlab_url}{path}",
                    headers=self._headers,
                    json=json,
                    params=params,
                )
        except httpx.HTTPError as exc:
            raise GitLabApiError(
                _NETWORK_ERROR_STATUS, f"Request failed: {type(exc).__name__}"
            ) from exc
        if not response.is_success:
            raise GitLabApiError(response.status_code, self._error_message(response))
        return response

    @staticmethod
    def _error_message(response: httpx.Response) -> str:
        try:
            body = response.json()
        except ValueError:
            return response.reason_phrase
        if isinstance(body, dict):
            detail = body.get("message") or body.get("error")
            if isinstance(detail, str):
                return detail
        return response.reason_phrase

    @staticmethod
    def _json(response: httpx.Response) -> dict[str, Any]:
        try:
            body = response.json()
        except ValueError as exc:
            raise GitLabApiError(_NETWORK_ERROR_STATUS, "Invalid JSON response.") from exc
        if not isinstance(body, dict):
            raise GitLabApiError(_NETWORK_ERROR_STATUS, "Unexpected response shape.")
        return body

    @staticmethod
    def _json_list(response: httpx.Response) -> list[dict[str, Any]]:
        try:
            body = response.json()
        except ValueError as exc:
            raise GitLabApiError(_NETWORK_ERROR_STATUS, "Invalid JSON response.") from exc
        if not isinstance(body, list):
            raise GitLabApiError(_NETWORK_ERROR_STATUS, "Unexpected response shape.")
        return body

    def _absolute(self, url: str | None) -> str | None:
        if url and url.startswith("/"):
            return f"{self.gitlab_url}{url}"
        return url

    def _parse_user(self, raw: dict[str, Any]) -> GitLabUser:
        return GitLabUser(
            name=raw.get("name") or raw["username"],
            username=raw["username"],
            avatar_url=self._absolute(raw.get("avatar_url") or raw.get("avatarUrl")),
            web_url=raw.get("web_url") or raw.get("webUrl"),
        )

    def _parse_optional_user(self, raw: dict[str, Any] | None) -> GitLabUser | None:
        return self._parse_user(raw) if raw else None

    def _parse_issue(
        self, project_id: int, issue: dict[str, Any], include_internal_notes: bool
    ) -> IssueDetailResponse:
        notes_conn = issue.get("notes") or {}
        raw_notes = [
            note
            for note in notes_conn.get("nodes") or []
            if include_internal_notes or not note.get("internal")
        ]
        raw_notes.sort(key=lambda note: note["createdAt"])
        milestone = issue.get("milestone") or {}
        return IssueDetailResponse(
            project_id=project_id,
            iid=int(issue["iid"]),
            title=issue["title"],
            state=issue["state"],
            web_url=issue.get("webUrl"),
            description_html=issue.get("descriptionHtml") or "",
            author=self._parse_optional_user(issue.get("author")),
            assignees=[
                self._parse_user(user)
                for user in (issue.get("assignees") or {}).get("nodes") or []
            ],
            labels=[
                IssueLabel(
                    name=label["title"],
                    color=label["color"],
                    text_color=label["textColor"],
                )
                for label in (issue.get("labels") or {}).get("nodes") or []
            ],
            milestone=milestone.get("title"),
            milestone_due_date=milestone.get("dueDate"),
            created_at=issue["createdAt"],
            updated_at=issue["updatedAt"],
            closed_at=issue.get("closedAt"),
            notes=[
                IssueNote(
                    id=note["id"],
                    author=self._parse_optional_user(note.get("author")),
                    body_html=note.get("bodyHtml") or "",
                    system=bool(note.get("system")),
                    created_at=note["createdAt"],
                )
                for note in raw_notes
            ],
            notes_truncated=bool(
                (notes_conn.get("pageInfo") or {}).get("hasPreviousPage")
            ),
        )
