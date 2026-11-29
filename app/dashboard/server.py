"""FastAPI application factory serving the dashboard API and built React SPA."""

import asyncio
import contextlib
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from pathlib import Path

from dotenv import load_dotenv
from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles

from app.dashboard.admin import AdminSessions, create_admin_router
from app.dashboard.issues_api import create_issues_router
from app.dashboard.rules_api import create_rules_router
from app.dashboard.scheduler import SyncScheduler, scheduler_from_env
from app.dashboard.schemas import DashboardPayload, HealthResponse, SyncSchedulerStatus
from app.dashboard.service import DashboardService
from app.processor.rule_store import RuleStore

load_dotenv()

_DEFAULT_FRONTEND_DIST = (
    Path(__file__).resolve().parents[2] / "packages" / "ui" / "dist"
)


_ASSET_SUFFIXES = frozenset(
    {".ico", ".png", ".svg", ".js", ".css", ".woff2", ".ttf", ".map", ".jpg", ".jpeg", ".webp"}
)


def create_app(
    service: DashboardService | None = None,
    frontend_dist: Path | None = None,
    rule_store: RuleStore | None = None,
    scheduler: SyncScheduler | None = None,
) -> FastAPI:
    """Create the FastAPI application with API routes and SPA static serving.

    Args:
        service: Dashboard service; defaults to one reading the standard data paths
        frontend_dist: Built SPA directory; defaults to ``packages/ui/dist``
        rule_store: Rule store; defaults to the standard rules directory
        scheduler: Periodic sync scheduler; defaults to one built from the
            ``SYNC_INTERVAL_MINUTES`` environment variable, or none if unset
    """
    dashboard_service = service or DashboardService()
    sync_scheduler = scheduler or scheduler_from_env(dashboard_service)
    dist_dir = frontend_dist if frontend_dist is not None else _DEFAULT_FRONTEND_DIST

    @asynccontextmanager
    async def lifespan(_: FastAPI) -> AsyncIterator[None]:
        task = (
            asyncio.create_task(sync_scheduler.run_forever())
            if sync_scheduler is not None
            else None
        )
        try:
            yield
        finally:
            if task is not None:
                task.cancel()
                with contextlib.suppress(asyncio.CancelledError):
                    await task

    application = FastAPI(
        title="GitLab Pulse API", version="2026.1.0", lifespan=lifespan
    )
    application.add_middleware(GZipMiddleware, minimum_size=1000)
    application.add_middleware(
        CORSMiddleware,
        allow_origins=["http://localhost:5173", "http://127.0.0.1:5173"],
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
    )

    @application.get("/api/health", response_model=HealthResponse)
    def health() -> HealthResponse:
        return HealthResponse(status="ok")

    @application.get("/api/sync/status", response_model=SyncSchedulerStatus)
    def sync_status() -> SyncSchedulerStatus:
        if sync_scheduler is None:
            return SyncSchedulerStatus(enabled=False, interval_minutes=0)
        return sync_scheduler.status()

    @application.get("/api/dashboard", response_model=DashboardPayload)
    def get_dashboard() -> DashboardPayload:
        return dashboard_service.get_dashboard_payload()

    sessions = AdminSessions()
    application.include_router(create_admin_router(dashboard_service, sessions))
    application.include_router(
        create_rules_router(dashboard_service, rule_store or RuleStore(), sessions)
    )
    application.include_router(create_issues_router(dashboard_service))

    index_file = dist_dir / "index.html"
    if index_file.exists():
        assets_dir = dist_dir / "assets"
        if assets_dir.exists():
            application.mount(
                "/assets", StaticFiles(directory=assets_dir), name="frontend-assets"
            )
        static_dir = dist_dir / "static"
        if static_dir.exists():
            application.mount(
                "/static", StaticFiles(directory=static_dir), name="frontend-static"
            )

        @application.get("/", include_in_schema=False)
        def serve_root() -> FileResponse:
            return FileResponse(index_file, headers={"Cache-Control": "no-cache"})

        @application.get("/{full_path:path}", include_in_schema=False)
        def serve_spa_fallback(full_path: str) -> FileResponse:
            if full_path.startswith("api/") or full_path == "api":
                raise HTTPException(status_code=404, detail="API endpoint not found")
            candidate = (dist_dir / full_path).resolve()
            try:
                candidate.relative_to(dist_dir.resolve())
            except ValueError as exc:
                raise HTTPException(status_code=404, detail="Not found") from exc
            if candidate.is_file():
                if candidate.suffix.lower() == ".ico":
                    return FileResponse(
                        candidate,
                        media_type="image/x-icon",
                        headers={"Cache-Control": "no-cache"},
                    )
                return FileResponse(candidate)
            if (
                full_path == "favicon.ico"
                or full_path.startswith(("static/", "assets/"))
                or Path(full_path).suffix.lower() in _ASSET_SUFFIXES
            ):
                raise HTTPException(status_code=404, detail="Not found")
            return FileResponse(index_file, headers={"Cache-Control": "no-cache"})
    else:

        @application.get("/", include_in_schema=False)
        def serve_dev_notice() -> JSONResponse:
            return JSONResponse(
                status_code=200,
                content={
                    "message": "Frontend build not found. Run 'npm run build:ui' or start Vite dev server ('npm run dev:ui').",
                    "api": "/api/dashboard",
                },
            )

    return application


app = create_app()
