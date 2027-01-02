"""Protected API for Setup #88 physical movement capture."""
from __future__ import annotations

from datetime import datetime, timezone
from uuid import UUID
from zoneinfo import ZoneInfo

import psycopg2
from flask import Blueprint, Response, jsonify, request

from setup_api import (
    SetupAuthenticationError,
    SetupCommandError,
    json_body,
    require_movement_operator,
    require_reader,
    require_setup_command,
    setup_database_dsn,
)
from setup_material_readiness_repository import SetupMaterialReadinessRepository
from setup_movement_repository import (
    MISSED_RECEIPT,
    SetupMovementConflictError,
    SetupMovementRepository,
    SetupMovementRepositoryError,
)

setup_movement_api = Blueprint("setup_movement_api", __name__)

_OUTBOUND_MOVEMENT = {
    "PICKED",
    "LOADED",
    "IN_TRANSIT",
    "DELIVERED",
    "UNLOADED",
    "STAGED",
    "PLACED",
    "RELOCATED",
}


def repo() -> SetupMovementRepository:
    return SetupMovementRepository(setup_database_dsn())


def positive_int(value: object, name: str) -> int:
    if isinstance(value, bool):
        raise SetupCommandError(f"{name} must be an integer")
    try:
        parsed = int(value)
    except (TypeError, ValueError) as exc:
        raise SetupCommandError(f"{name} is required") from exc
    if parsed <= 0:
        raise SetupCommandError(f"{name} must be greater than zero")
    return parsed


def optional_positive_int(value: object, name: str) -> int | None:
    if value in (None, ""):
        return None
    return positive_int(value, name)


def required_uuid(value: object, name: str) -> UUID:
    try:
        return UUID(str(value or "").strip())
    except (TypeError, ValueError, AttributeError) as exc:
        raise SetupCommandError(f"{name} must be a UUID") from exc


def required_timestamp(value: object, name: str) -> str:
    text = str(value or "").strip()
    if not text:
        raise SetupCommandError(f"{name} is required")
    candidate = text[:-1] + "+00:00" if text.endswith("Z") else text
    try:
        parsed = datetime.fromisoformat(candidate)
    except ValueError as exc:
        raise SetupCommandError(f"{name} must be an ISO-8601 timestamp") from exc
    if parsed.tzinfo is None:
        raise SetupCommandError(f"{name} must include a timezone")
    return text


def optional_float(value: object, name: str) -> float | None:
    if value in (None, ""):
        return None
    try:
        return float(value)
    except (TypeError, ValueError) as exc:
        raise SetupCommandError(f"{name} must be numeric") from exc


def optional_nonnegative_int(value: object, name: str) -> int | None:
    if value in (None, ""):
        return None
    if isinstance(value, bool):
        raise SetupCommandError(f"{name} must be an integer")
    try:
        parsed = int(value)
    except (TypeError, ValueError) as exc:
        raise SetupCommandError(f"{name} must be an integer") from exc
    if parsed < 0:
        raise SetupCommandError(f"{name} cannot be negative")
    return parsed


def optional_text(value: object) -> str | None:
    text = str(value or "").strip()
    return text or None


def optional_positive_int_list(value: object, name: str) -> list[int]:
    if value in (None, ""):
        return []
    if not isinstance(value, list):
        raise SetupCommandError(f"{name} must be a JSON array")
    result: list[int] = []
    for item in value:
        parsed = positive_int(item, name)
        if parsed not in result:
            result.append(parsed)
    return result


def normalize_gps_quality(value: object) -> str:
    quality = str(value or "UNASSESSED").strip().upper()
    if quality not in {"UNASSESSED", "QUESTIONABLE", "BAD"}:
        raise SetupCommandError("gps_quality must be UNASSESSED, QUESTIONABLE, or BAD")
    return quality


def normalize_asset_type(value: object) -> str:
    asset_type = str(value or "").strip().upper()
    if asset_type not in {"CONTAINER", "DISPLAY", "CONTROLLER"}:
        raise SetupCommandError("asset_type must be CONTAINER, DISPLAY or CONTROLLER")
    return asset_type


def normalize_action(value: object) -> str:
    action = str(value or "").strip().upper()
    if action not in {
        "PICKED",
        "LOADED",
        "IN_TRANSIT",
        "DELIVERED",
        "UNLOADED",
        "STAGED",
        "PLACED",
        "RELOCATED",
        "RETURNED",
        "CONTAINER_MOVE",
        "DISPLAY_MOVE",
        "CONTROLLER_MOVE",
    }:
        raise SetupCommandError("Unsupported Setup movement action")
    return action


def _validate_live_pick_demand(
    *,
    season_year: int,
    asset_type: str,
    asset_id: int,
) -> None:
    status = SetupMaterialReadinessRepository(
        setup_database_dsn()
    ).pick_demand_status(
        season_year=season_year,
        asset_type=asset_type,
        asset_id=asset_id,
    )

    if not status.get("demanded"):
        raise SetupMovementConflictError("Asset is not on the current Pick List.")

    if status.get("pick_delayed"):
        raise SetupMovementConflictError("DELAYED — DO NOT PICK YET")

    observation = status.get("current_observation") or {}
    movement_status = str(observation.get("movement_status") or "").upper()
    if movement_status in _OUTBOUND_MOVEMENT:
        raise SetupMovementConflictError(
            f"Asset is already in {movement_status} movement state."
        )

    # Preserve conservative behavior for movement evidence created before
    # explicit movement_status existed. RETURNED is the explicit future reset.
    if not movement_status and observation.get("last_movement_event_id") is not None:
        raise SetupMovementConflictError(
            "Asset already has Setup movement evidence and is not an active home pick."
        )


@setup_movement_api.get("/api/setup/locate/assets")
def api_setup_locate_assets() -> Response:
    """Read #88 state only; never repair missing geographic continuity here."""
    base_repo, _email, _access = require_reader()
    raw_year = request.args.get("season_year", "").strip()
    if not raw_year.isdigit() or len(raw_year) != 4:
        raise SetupCommandError("A four-digit season_year is required")
    session = base_repo.movement_summary(int(raw_year))
    if session.get("setup_session_id") is None:
        return jsonify(error="No Setup Session exists for this year"), 404
    from setup_production_report import movement_picture
    from setup_locate_assets import locate_assets
    movement_repo = repo()
    picture = movement_picture(movement_repo, session["setup_session_id"], include_unobserved=True)
    picture["controller_observations"] = movement_repo.controller_observations(session["setup_session_id"])
    response = jsonify(locate_assets(picture))
    response.headers["Cache-Control"] = "no-store, max-age=0"
    return response


@setup_movement_api.get("/api/setup/movements/search")
def api_setup_movement_search() -> Response:
    require_movement_operator()
    query = str(request.args.get("q") or "").strip()
    if not query:
        return jsonify(assets=[])
    if len(query) > 120:
        raise SetupCommandError("Movement asset search is too long")
    return jsonify(assets=repo().search_assets(query=query))


@setup_movement_api.get("/api/setup/movements/state")
def api_setup_movement_state() -> Response:
    require_reader()
    raw_year = request.args.get("season_year", "").strip()
    if not raw_year.isdigit():
        raise SetupCommandError("season_year is required")
    asset_type = normalize_asset_type(request.args.get("asset_type"))
    asset_id = positive_int(request.args.get("asset_id"), "asset_id")
    state = repo().current_state(
        season_year=int(raw_year),
        asset_type=asset_type,
        asset_id=asset_id,
    )
    if state is None:
        return jsonify(error="Movement asset was not found"), 404
    return jsonify(state=state)


@setup_movement_api.get("/api/setup/movements/inquiry-snapshot")
def api_inquiry_snapshot() -> Response:
    """GAL 2027-01-01 #512 — reader-scoped, all-unit staging reference."""
    _, email, _ = require_reader()
    raw_year = request.args.get("season_year", "").strip()
    if not raw_year.isdigit() or len(raw_year) != 4:
        raise SetupCommandError("A four-digit season_year is required")
    from setup_scheduling_board_repository import SetupSchedulingBoardRepository
    data = SetupSchedulingBoardRepository(setup_database_dsn()).takedown_materials(
        int(raw_year), inquiry=True)
    if not data["session"]:
        return jsonify(error="No eligible Setup Session exists for this season"), 404
    response = jsonify(snapshot=dict(format_version=1, operator_email=email,
        generated_at=datetime.now(timezone.utc).isoformat(), **data))
    response.headers["Cache-Control"] = "no-store, max-age=0"
    return response


@setup_movement_api.get("/api/setup/movements/expected/<int:container_id>")
def api_expected_contents(container_id: int) -> Response:
    """An inquiry is independent of deliveries, scans and annual scheduling."""
    require_reader()
    unit = repo().expected_contents(container_id)
    if not unit:
        return jsonify(error="Container not found"), 404
    response = jsonify(unit=unit)
    response.headers["Cache-Control"] = "no-store"
    return response


@setup_movement_api.get("/api/setup/movements/container-contents")
def api_setup_container_contents() -> Response:
    require_movement_operator()
    raw_year = request.args.get("season_year", "").strip()
    if not raw_year.isdigit():
        raise SetupCommandError("season_year is required")
    container_id = positive_int(request.args.get("container_id"), "container_id")
    contents = repo().container_contents(
        season_year=int(raw_year),
        container_id=container_id,
    )
    if contents is None:
        return jsonify(error="Container was not found"), 404
    return jsonify(container=contents)


@setup_movement_api.route("/api/setup/movements/takedown-scan-pick/<int:cid>", methods=["GET","POST"])
def takedown_scan_pick(cid: int):
    """Preview a missing Workshop request or confirm exactly one scanned pick."""
    if request.method == "POST":
        require_setup_command()
    _, email, _ = require_movement_operator()
    verify = request.args.get("intent") == "verify-workshop"
    if request.method == "GET":
        year = positive_int(request.args.get("season_year"), "season_year")
        response = jsonify(offer=repo().scan_pick(email, year, cid, verify=verify))
    else:
        data = json_body()
        if data.pop("confirm_workshop", None) is not True:
            raise SetupCommandError("Confirm physical presence at the Workshop first.")
        if (set(data) != {"operation","season_year","stage_id","client_event_id","device_id",
                          "capture_method","captured_operator_email"}
                or data["operation"] != "TAKEDOWN" or data["capture_method"] not in ("HID_SCAN", "MANUAL_ENTRY")
                or type(data["stage_id"]) is not int or type(data["season_year"]) is not int
                or not isinstance(data["device_id"],str) or not data["device_id"].strip()
                or str(data["captured_operator_email"]).lower() != email.lower()):
            raise SetupCommandError("Check the Workshop scan and signed-in operator.")
        movement = repo().scan_pick(email, data["season_year"], cid,
            positive_int(data["stage_id"], "stage_id"),
            required_uuid(data["client_event_id"], "client_event_id"), data["device_id"], verify=verify, method=data["capture_method"])
        response = jsonify(movement=movement)
    response.headers["Cache-Control"] = "no-store"
    return response


def _authorize_takedown_pick(payload, email):
    """Only a current Workshop request or exact retry may enter #88 as PICKED."""
    from setup_scheduling_board_repository import SetupSchedulingBoardRepository
    if (payload.get("operation") != "TAKEDOWN" or payload.get("asset_type") != "CONTAINER"
            or payload.get("training") or type(payload.get("asset_id")) is not int
            or str(payload.get("captured_operator_email") or "").lower() != email.lower()
            or any(k in payload for k in ("reconciliation","unloaded_display_ids",
                                          "display_placement","destination_stage_id","destination_location_note"))):
        raise SetupCommandError("Check Takedown operator and Container identity")
    event_id = required_uuid(payload.get("client_event_id"), "client_event_id")
    board = SetupSchedulingBoardRepository(setup_database_dsn())
    year = positive_int(payload.get("season_year"), "season_year")
    data = board.takedown_materials(year)
    if not data["session"] or data["session"]["session_status"] in ("COMPLETE", "HISTORICAL_VERIFICATION"):
        raise SetupCommandError("Open Takedown season required")
    if not any(u["container_id"] == payload["asset_id"] and u["route"] == "WORKSHOP" for u in data["items"]):
        # A lost acknowledgement must remain replayable after the unit has moved.
        with board.connect() as conn, conn.cursor() as cur:
            cur.execute("""SELECT 1 FROM ops.setup_movement_event WHERE setup_session_id=%s
                           AND client_event_id=%s::uuid AND container_id=%s AND event_type='PICKED'
                           AND notes='TAKEDOWN | WORKSHOP_PICK'""",
                        (data["session"]["setup_session_id"],str(event_id),payload["asset_id"]))
            if not cur.fetchone():
                raise SetupCommandError("No current Takedown Workshop pick. Check location or demand.")
    return dict(payload,movement_action="PICKED",notes="TAKEDOWN | WORKSHOP_PICK")


def _west_arrival(payload: dict, email: str) -> dict:
    """Translate only the authorized 2026 advance stop into #88 location evidence."""
    # A distinct command fails closed on old servers. Never accept client-specified
    # contents, Stage, destination or pick flags for this temporary stop.
    if (payload.get("operation") != "TAKEDOWN" or payload.get("season_year") != 2026
            or payload.get("asset_type") != "CONTAINER" or payload.get("training")
            or type(payload.get("asset_id")) is not int or payload["asset_id"] <= 0
            or payload.get("capture_method") not in ("HID_SCAN", "MANUAL_ENTRY")
            or type(payload.get("offline_captured")) is not bool
            or str(payload.get("captured_operator_email") or "").lower() != email.lower()
            or any(key in payload for key in ("destination_stage_id", "destination_location_note",
                   "display_placement", "unloaded_display_ids", "reconciliation"))):
        raise SetupCommandError("Check west lot operator, operation, season and Container ID")
    zone = ZoneInfo("America/Chicago")
    observed = datetime.fromisoformat(required_timestamp(
        payload.get("occurred_at"), "occurred_at").replace("Z", "+00:00")).astimezone(zone)
    now = datetime.now(zone)
    # Validate the capture clock, not a fixed list of permitted work days.
    # Offline events retain the observation date across midnight and New Year.
    if ((observed - now).total_seconds() > 300
            or (not payload["offline_captured"] and observed.date() != now.date())):
        raise SetupCommandError("Check the tablet clock and local scan time for west lot arrival")
    result = {key: payload.get(key) for key in (
        "season_year", "client_event_id", "asset_type", "asset_id", "occurred_at",
        "device_id", "captured_operator_email", "capture_method", "offline_captured")}
    return dict(result, movement_action="STAGED",
                destination_location_note="Food Collection parking lot — west side",
                notes="TAKEDOWN 2026 | WEST_LOT_ARRIVAL | temporary hold")


@setup_movement_api.post("/api/setup/movements")
def api_setup_movement_record() -> tuple[Response, int] | Response:
    require_setup_command()
    _base_repo, email, access = require_movement_operator()
    payload = json_body()

    season_year = positive_int(payload.get("season_year"), "season_year")
    asset_type = normalize_asset_type(payload.get("asset_type"))
    asset_id = positive_int(payload.get("asset_id"), "asset_id")
    # Only the dedicated command may issue a loaded receipt.
    if any(tag in str(payload.get("notes") or "").upper() for tag in ("WORKSHOP_RECEIPT", "TRAILER_LOAD")):
        raise SetupCommandError("Use Trailer Loading or Workshop Receiving.")
    td_pick = payload.get("movement_action") == "TAKEDOWN_PICK"
    if td_pick:
        payload = _authorize_takedown_pick(payload,email)
    elif payload.get("movement_action") == "WEST_LOT_ARRIVAL":
        payload = _west_arrival(payload, email)
    elif payload.get("operation") == "TAKEDOWN":
        raise SetupCommandError("Unsupported Takedown movement")
    movement_action = normalize_action(payload.get("movement_action"))
    offline_captured = bool(payload.get("offline_captured", False))
    if (asset_type == "CONTROLLER") != (movement_action == "CONTROLLER_MOVE"):
        raise SetupCommandError("Controller location requires CONTROLLER_MOVE")

    # Online PICKED is checked against the current authoritative Pick List.
    # Offline replay preserves the original field observation even if the live
    # schedule has changed since capture; the client only queues cached-valid
    # active demand and the DB still enforces identity/idempotency/state safety.
    if not td_pick and movement_action == "PICKED" and not offline_captured:
        _validate_live_pick_demand(
            season_year=season_year,
            asset_type=asset_type,
            asset_id=asset_id,
        )

    placement = payload.get("display_placement")
    if placement is not None:
        if asset_type != "DISPLAY" or movement_action != "DISPLAY_MOVE" or placement != "YES":
            raise SetupCommandError("Only confirmed Display placement can detach a Display")
        if not optional_positive_int(payload.get("destination_stage_id"), "destination_stage_id"):
            raise SetupCommandError("Confirm the actual Stage for this Display placement")

    reconciliation = payload.get("reconciliation")
    if reconciliation is not None:
        if not isinstance(reconciliation, dict) or reconciliation.get("decision") not in {"EMPTY", "NOT_EMPTY", "NOT_SURE"}:
            raise SetupCommandError("Choose Empty, Not Empty, or Not Sure")
        if asset_type != "CONTAINER" or movement_action not in {"CONTAINER_MOVE", "RETURNED"}:
            raise SetupCommandError("Contents reconciliation requires a Container location or return")
        if payload.get("unloaded_display_ids"):
            raise SetupCommandError("Use remaining Display Names for reconciliation")
        for key in ("expected_display_ids", "remaining_display_ids"):
            if key in reconciliation:
                reconciliation[key] = optional_positive_int_list(reconciliation[key], key)
        if "prior_event_id" in reconciliation:
            reconciliation["prior_event_id"] = optional_positive_int(reconciliation["prior_event_id"], "prior_event_id")
        if reconciliation.get("prior_client_event_id"):
            reconciliation["prior_client_event_id"] = str(required_uuid(reconciliation["prior_client_event_id"], "prior_client_event_id"))
        if "identify_remaining" in reconciliation and not isinstance(reconciliation["identify_remaining"], bool):
            raise SetupCommandError("identify_remaining must be true or false")

    result = repo().record_event(
        email=email,
        season_year=season_year,
        client_event_id=required_uuid(payload.get("client_event_id"), "client_event_id"),
        asset_type=asset_type,
        asset_id=asset_id,
        movement_action=movement_action,
        occurred_at=required_timestamp(payload.get("occurred_at"), "occurred_at"),
        device_id=optional_text(payload.get("device_id")),
        captured_operator_email=(
            optional_text(payload.get("captured_operator_email"))
            if offline_captured
            else email
        ) or str(access.get("authenticated_email") or email),
        capture_method=str(payload.get("capture_method") or "HID_SCAN").strip().upper(),
        offline_captured=offline_captured,
        gps_latitude=optional_float(payload.get("gps_latitude"), "gps_latitude"),
        gps_longitude=optional_float(payload.get("gps_longitude"), "gps_longitude"),
        gps_accuracy_m=optional_float(payload.get("gps_accuracy_m"), "gps_accuracy_m"),
        destination_stage_id=optional_positive_int(
            payload.get("destination_stage_id"),
            "destination_stage_id",
        ),
        destination_location_note=optional_text(
            payload.get("destination_location_note")
        ),
        notes=optional_text(payload.get("notes")),
        unloaded_display_ids=optional_positive_int_list(
            payload.get("unloaded_display_ids"),
            "unloaded_display_ids",
        ),
        gps_fix_at=(
            required_timestamp(payload.get("gps_fix_at"), "gps_fix_at")
            if payload.get("gps_fix_at")
            else None
        ),
        gps_fix_age_ms=optional_nonnegative_int(
            payload.get("gps_fix_age_ms"),
            "gps_fix_age_ms",
        ),
        gps_quality=normalize_gps_quality(payload.get("gps_quality")),
        gps_quality_note=optional_text(payload.get("gps_quality_note")),
        reconciliation=reconciliation,
    )
    status = 200 if result.get("duplicate_event") else 201
    return jsonify(movement=result), status


@setup_movement_api.errorhandler(SetupAuthenticationError)
def movement_authentication_error(
    exc: SetupAuthenticationError,
) -> tuple[Response, int]:
    return jsonify(
        error="Setup Session sign-in identity is unavailable",
        engineering_error=str(exc),
    ), 401


@setup_movement_api.errorhandler(SetupCommandError)
def movement_command_error(exc: SetupCommandError) -> tuple[Response, int]:
    return jsonify(error=str(exc), engineering_error=str(exc)), 403


@setup_movement_api.errorhandler(SetupMovementConflictError)
def movement_conflict_error(
    exc: SetupMovementConflictError,
) -> tuple[Response, int]:
    return jsonify(error=str(exc), engineering_error=str(exc)), 409


@setup_movement_api.errorhandler(SetupMovementRepositoryError)
def movement_repository_error(
    exc: SetupMovementRepositoryError,
) -> tuple[Response, int]:
    return jsonify(
        error="Setup movement is temporarily unavailable.",
        engineering_error=str(exc),
    ), 503


@setup_movement_api.errorhandler(psycopg2.Error)
def movement_database_error(exc: psycopg2.Error) -> tuple[Response, int]:
    sqlstate = exc.pgcode or ""
    if sqlstate == "42501":
        status = 403
    elif sqlstate in {"23505", "23514"}:
        status = 409
    elif sqlstate in {"22023", "23503"}:
        status = 400
    elif sqlstate == "P0002":
        status = 404
    else:
        status = 500
    message = (
        exc.diag.message_primary
        or "Setup movement database command failed"
    ).strip()
    return jsonify(error=message, engineering_error=str(exc)), status


@setup_movement_api.get("/api/setup/container-pickups")
def api_setup_container_pickups():
    require_reader()
    year = positive_int(request.args.get("season_year"), "season_year")
    operation = request.args.get("operation", "SETUP")
    if operation == "TAKEDOWN":
        response = jsonify(units=repo().takedown_pickups(year))
    elif operation == "SETUP":
        response = jsonify(repo().pickup_list(year))
    else:
        raise SetupCommandError("Choose Setup or Takedown.")
    response.headers["Cache-Control"] = "no-store"
    return response


@setup_movement_api.post("/api/setup/container-pickups")
def api_setup_container_pickup_record():
    require_setup_command()
    _, email, _ = require_movement_operator()
    payload = json_body()
    if payload.get("training"):
        raise SetupCommandError("Training cannot record pickup requests")
    action = str(payload.get("action") or "").upper()
    if action not in {"REQUEST", "CANCEL"}:
        raise SetupCommandError("Unsupported pickup action")
    try:
        event_id = repo().record_pickup(
            email=email, season_year=positive_int(payload.get("season_year"), "season_year"),
            client_event_id=required_uuid(payload.get("client_event_id"), "client_event_id"),
            container_id=positive_int(payload.get("container_id"), "container_id"), action=action,
            stage_id=optional_positive_int(payload.get("stage_id"), "stage_id"),
            location_note=optional_text(payload.get("location_note")), empty_confirmed=payload.get("empty_confirmed") is True)
    except psycopg2.Error as exc:
        if exc.pgcode in {"22023", "23503", "23514", "P0002", "P0003"}:
            raise SetupCommandError("Check container, active season, Stage, pickup location and empty confirmation") from exc
        if exc.pgcode == "23505":
            return jsonify(error="Pickup retry has different data; reload before submitting"), 409
        raise
    return jsonify(pickup_event_id=event_id), 201


@setup_movement_api.route("/api/setup/movements/physical-pack/<int:cid>", methods=["GET","POST"])
def api_physical_pack(cid):
    """GAL 2027-01-01 #512 — an unscheduled physical packing check."""
    if not 0 < cid <= 2147483647:
        raise SetupCommandError("Invalid Container identity.")
    if request.method=="GET":
        require_reader()
        response=jsonify(repo().physical_pack_unit(positive_int(request.args.get("season_year"),"season_year"),cid))
        response.headers["Cache-Control"]="no-store"
        return response
    require_setup_command()
    _,email,_access=require_reader()
    data=json_body()
    action=data.get("action")
    allowed={"season_year","check_revision","action","display_id","notes","container_capture_method"}
    if action=="CAPTAIN_COUNT":
        allowed|={"counts","count_mode"}
    if (set(data)!=allowed or not isinstance(action,str) or action not in
        {"BEGIN_CHECK","SCAN","REMOVE","END_CHECK","READY","KIT","ISSUE","RESOLVE","REOPEN","CAPTAIN_COUNT"}
        or data["container_capture_method"] not in ("HID_SCAN","CAMERA_SCAN")
        or type(data["season_year"]) is not int or not 2000<data["season_year"]<=9999
        or type(data["check_revision"]) is not int or not 0<=data["check_revision"]<=2147483647
        or (action in ("SCAN","REMOVE") and (type(data["display_id"]) is not int or not 0<data["display_id"]<=2147483647))
        or (action not in ("SCAN","REMOVE") and data["display_id"] is not None)
        or (data["notes"] is not None and (not isinstance(data["notes"],str) or len(data["notes"])>500))):
        raise SetupCommandError("Check physical Container, packing action, and revision.")
    if action=="CAPTAIN_COUNT" and (data["count_mode"] not in ("BULK","INVENTORY_EXCEPTION")
        or not isinstance(data["counts"],dict) or not data["counts"]
        or any(not isinstance(k,str) or type(v) is not int or not 0<=v<=100000
               for k,v in data["counts"].items())):
        raise SetupCommandError("Enter actual whole-item counts.")
    result=repo().save_physical_pack(data["season_year"],cid,email,data)
    response=jsonify(saved=True,**result)
    response.headers["Cache-Control"]="no-store"
    return response


@setup_movement_api.route("/api/setup/movements/trailer/<int:cid>/scan", methods=["POST"])
def api_loader_scan(cid):
    """Persist one scanner observation against the current shared packing revision."""
    require_setup_command()
    _, email, _ = require_movement_operator()
    data = json_body()
    action = data.get("action")
    if action in ("GROUP_CONFIRM", "FINISH_TRAILER_PACK"):
        # Only scanner-context movement operators may use this dedicated
        # trailer check; the database separately validates canonical groups.
        keys = {"season_year", "revision", "action", "capture_method"}
        groups = None
        if action == "GROUP_CONFIRM":
            keys.add("groups")
            groups = data.get("groups")
            if (not isinstance(groups, list) or not 1 <= len(groups) <= 100 or
                    any(not isinstance(g, dict) or set(g) != {"stage_id", "display_ids"}
                        or type(g["stage_id"]) is not int or not 0 < g["stage_id"] <= 2147483647
                        or not isinstance(g["display_ids"], list) or not g["display_ids"]
                        or any(type(d) is not int or not 0 < d <= 2147483647 for d in g["display_ids"])
                        or len(set(g["display_ids"])) != len(g["display_ids"]) for g in groups)
                    or len({g["stage_id"] for g in groups}) != len(groups)):
                raise SetupCommandError("Select complete Stage groups once.")
        if (set(data) != keys or data["capture_method"] not in ("HID_SCAN", "CAMERA_SCAN")
                or any(type(data[k]) is not int or not 0 <= data[k] <= 2147483647 for k in ("season_year", "revision"))
                or not data["season_year"] or not 0 < cid <= 2147483647):
            raise SetupCommandError("Check the trailer and packing revision.")
        return jsonify(unit=repo().save_trailer_check(data["season_year"], cid, email, data["revision"], action, groups))
    if (set(data) != {"season_year", "revision", "display_id", "action", "capture_method"}
            or data["capture_method"] not in ("HID_SCAN", "CAMERA_SCAN")
            or data["action"] not in ("SCAN", "REMOVE")
            or any(type(data[k]) is not int or not 0 <= data[k] <= 2147483647
                   for k in ("season_year", "revision", "display_id"))
            or not data["display_id"] or not data["season_year"] or not 0 < cid <= 2147483647):
        raise SetupCommandError("Check the scan and container revision.")
    return jsonify(unit=repo().save_loader_scan(data["season_year"], cid, email, data["revision"],
                                                data["display_id"], data["action"]))


@setup_movement_api.route("/api/setup/movements/trailer/<int:cid>", methods=["GET", "POST"], defaults={"loading": True})
@setup_movement_api.route("/api/setup/movements/workshop/<int:cid>", methods=["GET", "POST"])
def api_workshop_receiving(cid, loading=False):
    """Separate loaded receipt from Setup's Return Empty and from final put-away."""
    if request.method == "POST":
        require_setup_command()
    _, email, access = require_movement_operator()
    manager = bool(access.get("can_manage_setup"))
    if request.method == "POST":
        data = json_body()
        keys = {"season_year","client_event_id","capture_method","device_id","revision","home","exception"}
        verified_ids = None
        observed_storage = None
        unverified_load = False
        if loading and "unverified_load" in data:
            keys.add("unverified_load")
            unverified_load = data["unverified_load"]
            if unverified_load is not True:
                raise SetupCommandError("Explicit physical load confirmation required.")
        if not loading and "observed_storage" in data:
            keys.add("observed_storage")
            observed_storage = data["observed_storage"]
            if not isinstance(observed_storage, str) or not observed_storage.strip() or len(observed_storage)>120:
                raise SetupCommandError("Enter the actual storage location.")
        if loading and "verified_display_ids" in data:
            keys.add("verified_display_ids")
            verified_ids = data["verified_display_ids"]
            if (not isinstance(verified_ids,list) or not verified_ids
                    or any(type(i) is not int or i <= 0 for i in verified_ids)
                    or len(set(verified_ids)) != len(verified_ids)):
                raise SetupCommandError("Scan every assigned Display exactly once.")
        if set(data) != keys or data["capture_method"] not in ("HID_SCAN","CAMERA_SCAN"):
            raise SetupCommandError("Scan a physical Container or Kit.")
        if type(data["revision"]) is not int or not isinstance(data["exception"], str):
            raise SetupCommandError("Invalid Workshop review.")
        exception = data["exception"].strip()
        if verified_ids is not None and unverified_load:
            raise SetupCommandError("Choose one packing evidence path.")
        if loading and exception:
            raise SetupCommandError("Trailer loading requires a packing release.")
        if observed_storage is not None and exception != MISSED_RECEIPT:
            raise SetupCommandError("Storage confirmation requires a missed-receipt check.")
        if exception and exception != MISSED_RECEIPT and (not manager or len(exception) > 250 or len(exception) < 5):
            raise SetupCommandError("Manager exception requires a reason (5–250 characters).")
        unit = repo().receive_workshop(
            positive_int(data["season_year"],"season_year"), cid, email,
            required_uuid(data["client_event_id"],"client_event_id"), data["capture_method"],
            optional_text(data["device_id"]), data["revision"], data["home"], exception, loading=loading,
            verified_ids=verified_ids, observed_storage=observed_storage,
            unverified_load=unverified_load)
    else:
        unit = repo().receiving_unit(positive_int(request.args.get("season_year"),"season_year"), cid, include_storage=not loading)
    response = jsonify(unit=unit, manager=manager)
    response.headers["Cache-Control"] = "no-store"
    return response

