"""Temporary browser-review entry point for the accepted Setup Session candidate.

Acceptance infrastructure only. It imports the exact detached Setup production
candidate and injects one explicitly selected existing operator identity at the
WSGI boundary so normal Setup authorization and narrow command behavior can be
reviewed against a disposable current-production PostgreSQL clone.
"""
from __future__ import annotations

import os
import re

from werkzeug.wrappers import Response
import sys
from collections.abc import Callable


APP_DIR = os.environ["MSB_SETUP_PREVIEW_APP_DIR"]
OPERATOR_EMAIL = os.environ["MSB_SETUP_PREVIEW_OPERATOR_EMAIL"].strip().lower()
HOST = os.environ.get("MSB_SETUP_PREVIEW_HOST", "127.0.0.1")
PORT = int(os.environ.get("MSB_SETUP_PREVIEW_PORT", "8794"))

if not OPERATOR_EMAIL:
    raise RuntimeError("MSB_SETUP_PREVIEW_OPERATOR_EMAIL is required")

sys.path.insert(0, APP_DIR)
from production_backend import app  # noqa: E402

# Browser acceptance must never post a clone-only test correction into
# Production Directus. PostgreSQL preparation/authorization still executes
# against the disposable clone; only the final external Directus create call
# is replaced with a no-write preview sink.
import setup_work_order_intake_api as intake_api  # noqa: E402


class PreviewDirectusIntakeClient:
    """No-write Directus boundary used only by disposable browser review."""

    def create_intake(self, payload):
        if payload.get("source_system") != "SETUP":
            raise RuntimeError("Preview Intake payload source_system is not SETUP")
        if payload.get("source_form_name") != "SETUP_CORRECTION":
            raise RuntimeError("Preview Intake payload source_form_name is invalid")
        if str(payload.get("triage_dropdown") or "") != "1":
            raise RuntimeError("Preview Intake payload is not Submitted")
        return {"intake_id": 0, "preview_only": True}


intake_api.directus_client = lambda: PreviewDirectusIntakeClient()


# Only this disposable listener decorates documents, including the mounted
# FieldWiring application. No URL guessing, account flag or production asset.
PREVIEW_NOTICE = "TEST DATABASE — CHANGES WILL BE DISCARDED"
PREVIEW_BANNER = """
<style>
#msb-preview-warning, dialog[open]::before {
  display:block!important; background:#ff921f!important; color:#161007!important;
  text-align:center; font:800 15px/1.25 system-ui,sans-serif!important;
  padding:7px 4px; box-sizing:border-box; pointer-events:none;
}
#msb-preview-warning { position:fixed; bottom:0; left:0; right:0; z-index:2147483647; }
body { padding-bottom:60px!important; }
html { scroll-padding-bottom:60px; }
dialog[open]::before { content:"NOTICE"; position:sticky; top:0; z-index:1000; grid-column:1/-1; }
@media print {
  body { padding-bottom:0!important; }
  #msb-preview-warning { position:static; }
  /* A separate body-level banner starts a default-size page before the
     named portrait report. Keep the warning inside the isolated sheet. */
  body.setup-print-perform-task #msb-preview-warning,
  body.setup-print-schedulable-tasks #msb-preview-warning { display:none!important; }
  body.setup-print-perform-task #setup-perform-print-sheet::before,
  body.setup-print-schedulable-tasks #setup-board205-schedulable-print-sheet::before {
    content:"NOTICE"; display:block; color:#000; font:800 10pt/1.25 system-ui,sans-serif;
    text-align:center; border:1px solid #000; padding:4pt; margin-bottom:6pt;
  }
}
</style>
<div id="msb-preview-warning" role="note">NOTICE</div>
""".replace("NOTICE", PREVIEW_NOTICE)


def preview_response(wrapped, environ, start_response):
    """Mark HTML and browser tabs without changing API, download or asset bodies."""
    response = Response.from_app(wrapped, environ)
    if (response.mimetype == "text/html" and environ["REQUEST_METHOD"] != "HEAD"
            and "attachment" not in response.headers.get("Content-Disposition", "")
            and not response.headers.get("Content-Encoding")):
        html = response.get_data(as_text=True)
        html = re.sub(r"(<title[^>]*>)", r"\1[TEST DATABASE] ", html, count=1, flags=re.I)
        body = re.search(r"<body\b[^>]*>", html, re.I)
        boundary = body.end() if body else 0
        response.set_data(html[:boundary] + PREVIEW_BANNER + html[boundary:])
        response.headers.pop("ETag", None)
        response.headers.pop("Last-Modified", None)
        response.headers["Cache-Control"] = "no-store"
    return response(environ, start_response)


class PreviewIdentityMiddleware:
    """Inject one reviewed Cloudflare identity only inside the preview process."""

    def __init__(self, wrapped: Callable) -> None:
        self.wrapped = wrapped

    def __call__(self, environ: dict, start_response: Callable):
        environ["HTTP_CF_ACCESS_AUTHENTICATED_USER_EMAIL"] = OPERATOR_EMAIL
        return preview_response(self.wrapped, environ, start_response)


# Both applications stay on the one disposable Setup preview listener so the
# real /fieldwiring/ -> /setup/locate/ -> /fieldwiring/ links can be reviewed.
from pathlib import Path  # noqa: E402
from setup_gis_preview import mount_fieldwiring_preview  # noqa: E402

app.wsgi_app = PreviewIdentityMiddleware(
    mount_fieldwiring_preview(app.wsgi_app, Path(APP_DIR).resolve().parents[1])
)


if __name__ == "__main__":
    app.run(host=HOST, port=PORT, debug=False, use_reloader=False)
