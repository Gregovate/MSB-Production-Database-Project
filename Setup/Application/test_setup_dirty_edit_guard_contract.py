from pathlib import Path


ROOT = Path(__file__).resolve().parent


def read(name: str) -> str:
    return (ROOT / name).read_text(encoding="utf-8")


def guard_source() -> str:
    return read("setup_catalog_dirty_guard.js")


def test_dirty_guard_asset_is_loaded_and_protected_before_layout_refinement():
    html = read("production.html")
    host = read("production_backend.py")
    guard_index = html.index("setup_catalog_dirty_guard.js?v=2027-01-01.152")
    compact_index = html.index("setup_task_detail_compact.js?v=2026-09-11.1")
    effort_index = html.index("setup_catalog_effort.js?v=2026-09-24.5")
    assert guard_index > effort_index
    assert compact_index > guard_index
    assert '"setup_catalog_dirty_guard.js"' in host


def test_dirty_guard_compares_live_form_directly_to_selected_task():
    js = guard_source()
    assert "function reusableFormState({ strictDuration = false } = {})" in js
    assert "function reusableTaskState(task)" in js
    assert "function annualFormState()" in js
    assert "function annualTaskState(task)" in js
    assert "!sameState(reusableFormState(), reusableTaskState(task))" in js
    assert "!sameState(annualFormState(), annualTaskState(task))" in js
    assert "let baseline" not in js
    assert "captureBaseline" not in js
    assert "baselineMatchesSelection" not in js


def test_dirty_guard_tracks_only_main_reusable_and_annual_save_surfaces():
    js = guard_source()
    for field_id in (
        "edit-task-name",
        "edit-stage-id",
        "edit-action-type",
        "edit-display-order",
        "edit-active-flag",
        "edit-crew-min",
        "edit-crew-max",
        "edit-duration-hours",
        "edit-duration-minute-remainder",
        "edit-completion",
        "edit-readiness",
        "edit-weather",
        "edit-reusable-notes",
        "edit-actual-crew",
        "edit-actual-duration",
        "edit-annual-notes",
    ):
        assert field_id in js

    assert "const effortFieldId = 'edit-effort-level';" in js
    assert "function effortDirty()" in js
    assert "api/setup/tasks/${task.setup_task_id}/effort" in js
    assert "async function persistEffortEdit(" not in js
    assert "Save Effort • Unsaved" not in js
    assert "reusableDirty() || effortDirty()" in js
    assert "edit-requires-display-material" not in js
    assert "setup-resource-select" not in js
    assert "setup-captain-person" not in js


def test_mark_verified_saves_reusable_definition_before_annual_review():
    js = guard_source()
    assert "'mark-verified': 'VERIFIED'" in js
    assert "if (reusableDirty())" in js
    assert "persistReusableEdits({ announce: false, preserveAnnualDraft: true })" in js
    assert "if (!reusableSaved) return;" in js
    assert "await persistAnnualReview(overrides[buttonId]);" in js
    assert "api/setup/tasks/${task.setup_task_id}" in js
    assert "api/setup/session-tasks/${task.setup_session_task_id}/review" in js


def test_reusable_save_preserves_pending_annual_fields_across_reload():
    js = guard_source()
    assert "const preservedAnnual = preserveAnnualDraft ? annualDraft() : null;" in js
    assert "await reloadTasks(task.setup_task_id);" in js
    assert "restoreAnnualDraft(preservedAnnual);" in js


def test_client_build_is_visible_and_write_paths_fail_closed_on_mismatch():
    js = guard_source()
    assert "V0.3.152-storage-location-dropdown" in js
    assert "const CLIENT_BADGE = `Client ${CLIENT_BUILD.split('-')[0]}`;" in js
    assert "badge.textContent = CLIENT_BADGE;" in js
    assert "badge.textContent = ok ? CLIENT_BADGE" in js
    assert "setup-client-build-badge" in js
    assert "window.msbSetupClientBuild = CLIENT_BUILD" in js
    assert "async function ensureServerBuild({ alertUser = true } = {})" in js
    assert "serverVersion === CLIENT_BUILD" in js
    assert "Refresh the page before making changes" in js
    assert "if (!await ensureServerBuild()) return false;" in js


def test_client_and_server_build_identity_are_exactly_synchronized():
    backend = read("production_backend.py")
    js = guard_source()

    server_marker = 'PRODUCTION_VERSION = "'
    client_marker = "const CLIENT_BUILD = '"
    server_version = backend.split(server_marker, 1)[1].split('"', 1)[0]
    client_version = js.split(client_marker, 1)[1].split("'", 1)[0]

    assert server_version == client_version


def test_all_governed_setup_command_requests_require_current_client_server_build():
    production = read("setup_production.js")
    guard = guard_source()

    assert "window.msbSetupEnsureServerBuild = ensureServerBuild;" in guard
    assert "const isSetupCommand = options?.headers?.['X-MSB-Setup-Command'] === '1';" in production
    assert "const checkBuild = window.msbSetupEnsureServerBuild;" in production
    assert "await checkBuild({ alertUser: false })" in production
    assert "Refresh required before changing Setup data." in production


def test_navigation_uses_explicit_save_discard_cancel_decision():
    js = guard_source()
    assert "Save and continue" in js
    assert "Discard and continue" in js
    assert "Stay on this task" in js
    assert "resolveDirtyBeforeNavigation('opening another task')" in js
    assert "resolveDirtyBeforeNavigation('returning to the Reusable Setup Task Catalog')" in js
    assert "changing Setup seasons" in js
    assert "beforeunload" in js
    assert "window.msbSetupHasDirtyEdits = anyDirty;" in js
    assert "window.msbSetupResolveDirtyBeforeNavigation = resolveDirtyBeforeNavigation;" in js
    assert "window.msbSetupCaptureReusableDraft = () => reusableFormState();" in js
    assert "window.msbSetupRestoreReusableDraft = restoreReusableDraft;" in js
    assert "function restoreReusableDraft(values)" in js
    assert "return reusableDirty() || effortDirty() || annualDirty();" in js
    assert "if (reusableDirty() || effortDirty())" in js


def test_prerequisite_reload_path_is_guarded_too():
    js = guard_source()
    assert "#next-dependency-add-button, .next-dependency-remove" in js
    assert "resolveDirtyBeforeNavigation('changing task prerequisites')" in js


def test_existing_save_handlers_are_preempted_at_window_capture_boundary():
    js = guard_source()
    assert "window.addEventListener('click'" in js
    assert "window.addEventListener('change'" in js
    assert "event.stopImmediatePropagation();" in js
    assert "replayDepth" in js
    assert "installSelectionRefreshWrapper" in js
