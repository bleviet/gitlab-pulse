"""Launcher for the Python reference server used by the contract suite.

Runs ``app.dashboard.server.create_app`` with the stub UI directory from
``PULSE_UI_DIST`` so SPA behaviour does not depend on a local ``packages/ui/dist``
build. Data paths stay relative to the working directory, which the suite
points at an isolated temporary directory.
"""

import os
from pathlib import Path

import uvicorn

from app.dashboard.server import create_app

dist = os.environ.get("PULSE_UI_DIST")
application = create_app(frontend_dist=Path(dist) if dist else None)
uvicorn.run(
    application,
    host=os.environ.get("HOST", "127.0.0.1"),
    port=int(os.environ.get("PORT", "8501")),
    log_level="warning",
)
