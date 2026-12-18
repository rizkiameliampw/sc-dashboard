import base64
import csv
import gzip
import hmac
import io
import os
import secrets
import threading
from functools import wraps
from typing import List

from flask import Flask, Response, g, jsonify, render_template, request, session
from flask.sessions import SecureCookieSessionInterface
from werkzeug.utils import secure_filename

try:
    from ldap3 import ALL, SIMPLE, Connection, Server
except ImportError:
    Server = None
    Connection = None
    ALL = None
    SIMPLE = None

from db import db_manager
from dem_service import dem_service
from importer import parse_assay_file, parse_geotech_file, parse_survey_file
from ortho_service import ortho_service

BASE_DIR = os.path.dirname(os.path.abspath(__file__))


def required_env(name: str, hint: str = "") -> str:
    """Read a security-critical environment variable or stop the container.

    No secret is kept as a hardcoded fallback in source control: the value must
    come from the runtime environment (see `.env.example`). Fail-fast is
    deliberate -- silently booting with a published default password is worse
    than a container that refuses to start.
    """
    value = (os.environ.get(name) or "").strip()
    if not value:
        suffix = f" - {hint}" if hint else ""
        raise RuntimeError(
            f"Environment variable {name} wajib diisi{suffix}. "
            "Salin .env.example menjadi .env lalu isi nilainya."
        )
    return value


class DualOriginSessionInterface(SecureCookieSessionInterface):
    """Mark the session cookie Secure only when the request arrived over HTTPS (direct or via NPM),
    so LAN HTTP access and the public HTTPS DDNS origin both keep working."""

    def get_cookie_secure(self, app):
        proto = (request.headers.get("X-Forwarded-Proto") or request.scheme or "").split(",")[0].strip().lower()
        return proto == "https"


app = Flask(__name__)
app.session_interface = DualOriginSessionInterface()
app.secret_key = required_env(
    "SECRET_KEY", "kunci penandatangan sesi Flask; buat dengan secrets.token_urlsafe(48)"
)
app.config["MAX_CONTENT_LENGTH"] = int(os.environ.get("MAX_UPLOAD_MB", "100")) * 1024 * 1024
app.config["SESSION_COOKIE_HTTPONLY"] = True
app.config["SESSION_COOKIE_SAMESITE"] = "Lax"

ADMIN_PASSWORD = required_env(
    "ADMIN_PASSWORD", "password bootstrap akun admin lokal (fallback bila LDAP tidak aktif)"
)
SC_API_KEY = required_env(
    "SC_API_KEY", "API key integrasi otomasi (n8n / dashboard BoD)"
)
UTM_EPSG = int(os.environ.get("UTM_EPSG", "32751"))
UPLOADS_DIR = os.environ.get("UPLOADS_DIR", os.path.join(BASE_DIR, "uploads-archive"))

# Active Directory Settings (Default group for Mining Survey: Survey-Admin)
AD_SERVER = os.environ.get("AD_SERVER", "").strip()
AD_DOMAIN = os.environ.get("AD_DOMAIN", "").strip()
AD_SEARCH_BASE = os.environ.get("AD_SEARCH_BASE", "").strip()
AD_ADMIN_GROUP = os.environ.get("AD_ADMIN_GROUP", "Survey-Admin").strip().lower()
AD_VIEWER_GROUP = os.environ.get("AD_VIEWER_GROUP", "").strip().lower()

SEED_CANDIDATES = [
    os.environ.get("SEED_EXCEL_PATH", ""),
    os.path.join(BASE_DIR, "seed", "Export_Survey_SC.csv"),
    os.path.join(BASE_DIR, "seed", "Database_Survey-SC_2026.xlsx"),
    os.path.abspath(os.path.join(BASE_DIR, "..", "MTD", "Database_Survey-SC_2026.xlsx")),
]

_boot_lock = threading.Lock()
_bootstrapped = False


def ensure_bootstrapped() -> None:
    global _bootstrapped
    if _bootstrapped:
        return
    with _boot_lock:
        if _bootstrapped:
            return
        db_manager.init_db(admin_password=ADMIN_PASSWORD)
        if db_manager.get_total_points() == 0:
            aliases = db_manager.get_location_aliases()
            for candidate in SEED_CANDIDATES:
                if candidate and os.path.isfile(candidate):
                    try:
                        parsed = parse_survey_file(
                            candidate,
                            os.path.basename(candidate),
                            utm_epsg=UTM_EPSG,
                            custom_aliases=aliases,
                        )
                        report = db_manager.insert_parsed_batch(
                            parsed,
                            filename=os.path.basename(candidate),
                            uploaded_by="system-seed",
                        )
                        print(
                            f"[SC-Dashboard Seed] Imported {report['inserted_rows']} points "
                            f"(skipped duplicates={report['skipped_duplicates']}, warnings={report['warning_count']}) "
                            f"from {candidate}"
                        )
                    except Exception as err:
                        print(f"[SC-Dashboard Seed Error] {candidate}: {err}")
                    break
        _bootstrapped = True


# ── CSP NONCE, SECURITY HEADERS & GZIP COMPRESSION ───────────────────────────
@app.before_request
def before_any_request() -> None:
    ensure_bootstrapped()
    g.csp_nonce = base64.b64encode(secrets.token_bytes(16)).decode("ascii")


@app.context_processor
def inject_csp_nonce():
    asset_files = [
        os.path.join(BASE_DIR, "static", "js", "dashboard.js"),
        os.path.join(BASE_DIR, "static", "css", "style.css"),
    ]
    mtimes = [int(os.path.getmtime(p)) for p in asset_files if os.path.isfile(p)]
    asset_v = str(max(mtimes)) if mtimes else "1"
    return {
        "csp_nonce": getattr(g, "csp_nonce", ""),
        "has_local_maplibre": os.path.isfile(os.path.join(BASE_DIR, "static", "vendor", "maplibre-gl.js")),
        "asset_v": asset_v,
    }


@app.after_request
def finalize_response(response: Response) -> Response:
    # Automatic Gzip compression for JSON/CSV/JS/CSS payloads > 1 KB
    accept_enc = request.headers.get("Accept-Encoding", "")
    if (
        "gzip" in accept_enc.lower()
        and response.status_code == 200
        and not response.direct_passthrough
        and "Content-Encoding" not in response.headers
        and (
            response.mimetype.startswith("application/json")
            or response.mimetype.startswith("text/")
            or response.mimetype == "application/javascript"
        )
    ):
        data = response.get_data()
        if len(data) > 1024:
            compressed = gzip.compress(data, compresslevel=5)
            response.set_data(compressed)
            response.headers["Content-Encoding"] = "gzip"
            response.headers["Content-Length"] = str(len(compressed))
            vary = response.headers.get("Vary", "")
            if "Accept-Encoding" not in vary:
                response.headers["Vary"] = f"{vary}, Accept-Encoding".strip(", ")

    # Security Headers + WebGL & Basemap-ready CSP
    response.headers["Strict-Transport-Security"] = "max-age=31536000; includeSubDomains"
    response.headers["X-Frame-Options"] = "SAMEORIGIN"
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["Referrer-Policy"] = "strict-origin-when-cross-origin"
    response.headers["Permissions-Policy"] = "camera=(), microphone=(), geolocation=(), payment=()"
    response.headers["Cross-Origin-Opener-Policy"] = "same-origin"
    response.headers["Cross-Origin-Resource-Policy"] = "same-origin"
    if request.path == "/api/logout":
        response.headers["Clear-Site-Data"] = '"cookies"'
    response.headers.pop("X-Powered-By", None)

    nonce = getattr(g, "csp_nonce", "")
    tile_hosts = (
        "https://server.arcgisonline.com https://services.arcgisonline.com "
        "https://mt0.google.com https://mt1.google.com https://mt2.google.com https://mt3.google.com "
        "https://*.tile.openstreetmap.org https://tile.openstreetmap.org "
        "https://*.tile.opentopomap.org https://*.basemaps.cartocdn.com "
        "https://demotiles.maplibre.org"
    )
    csp_policy = (
        "default-src 'self'; "
        f"script-src 'self' 'nonce-{nonce}'; "
        "style-src 'self' 'unsafe-inline'; "
        "worker-src 'self' blob:; "
        "child-src 'self' blob:; "
        f"img-src 'self' data: blob: {tile_hosts}; "
        f"connect-src 'self' {tile_hosts}; "
        "font-src 'self' data:; "
        "object-src 'none'; "
        "base-uri 'self'; "
        "form-action 'self'; "
        "frame-ancestors 'self';"
    )
    response.headers["Content-Security-Policy"] = csp_policy
    return response


# ── AUTHENTICATION & RBAC (Active Directory Survey-Admin + Local Fallback) ───
def _extract_api_token() -> str:
    header_key = (request.headers.get("X-API-Key") or request.headers.get("X-Api-Key") or "").strip()
    if header_key:
        return header_key
    auth_header = (request.headers.get("Authorization") or "").strip()
    if auth_header.lower().startswith("bearer "):
        return auth_header[7:].strip()
    return ""


def is_valid_api_token() -> bool:
    if not SC_API_KEY:
        return False
    token = _extract_api_token()
    return bool(token) and hmac.compare_digest(token, SC_API_KEY)


def api_or_admin_required(f):
    @wraps(f)
    def decorated(*args, **kwargs):
        if is_valid_api_token():
            return f(*args, **kwargs)
        if "user_id" not in session:
            return jsonify({"error": "Unauthorized. Silakan login menggunakan akun Survey-Admin."}), 401
        if session.get("role") != "admin":
            return jsonify({"error": "Forbidden. Akun Anda tidak memiliki hak akses upload (Survey-Admin)."}), 403
        return f(*args, **kwargs)

    return decorated


def authenticate_ad_user(username: str, password: str):
    if not AD_SERVER or Server is None:
        return None

    user_principal = f"{username}@{AD_DOMAIN}" if ("@" not in username and "\\" not in username and AD_DOMAIN) else username
    clean_username = username.split("@")[0].split("\\")[-1].strip()

    try:
        server = Server(AD_SERVER, get_info=ALL, connect_timeout=4)
        conn = Connection(server, user=user_principal, password=password, authentication=SIMPLE)
        if not conn.bind():
            return None

        search_filter = f"(sAMAccountName={clean_username})"
        conn.search(AD_SEARCH_BASE, search_filter, attributes=["displayName", "memberOf"])
        if not conn.entries:
            conn.unbind()
            return None

        entry = conn.entries[0]
        groups = [str(grp).lower() for grp in getattr(entry, "memberOf", [])]
        conn.unbind()

        role = None
        if AD_ADMIN_GROUP and any(AD_ADMIN_GROUP in grp for grp in groups):
            role = "admin"
        elif AD_VIEWER_GROUP and any(AD_VIEWER_GROUP in grp for grp in groups):
            role = "viewer"
        elif not AD_ADMIN_GROUP and not AD_VIEWER_GROUP:
            role = "admin"

        if role is None:
            return {
                "error_msg": (
                    f"Akses Ditolak: Akun '{clean_username}' tidak terdaftar dalam grup Active Directory "
                    f"'{os.environ.get('AD_ADMIN_GROUP', 'Survey-Admin')}'."
                )
            }

        display_name = (
            str(entry.displayName)
            if hasattr(entry, "displayName") and entry.displayName
            else clean_username
        )
        return {"username": clean_username, "display_name": display_name, "role": role}
    except Exception as err:
        print(f"[AD Auth Error]: {err}")
        return None


def _parse_multi_arg(param_name: str) -> List[str]:
    values: List[str] = []
    for raw in request.args.getlist(param_name):
        for part in raw.split(","):
            cleaned = part.strip().upper()
            if cleaned:
                values.append(cleaned)
    return values


# ── ROUTES: PAGES & HEALTH ────────────────────────────────────────────────────
@app.route("/")
def index():
    return render_template("index.html")


@app.route("/favicon.ico")
def favicon():
    return app.send_static_file("favicon.svg")


@app.route("/healthz")
def healthz():
    return jsonify(
        {
            "status": "ok",
            "db_engine": db_manager.engine,
            "utm_epsg": UTM_EPSG,
            "total_points": db_manager.get_total_points(),
        }
    )


# ── ROUTES: AUTHENTICATION ────────────────────────────────────────────────────
@app.route("/api/login", methods=["POST"])
def api_login():
    body = request.get_json(silent=True) or {}
    username = (body.get("username") or "").strip()
    password = body.get("password") or ""

    if not username or not password:
        return jsonify({"error": "Username dan password wajib diisi."}), 400

    ad_result = authenticate_ad_user(username, password)
    if ad_result:
        if "error_msg" in ad_result:
            return jsonify({"error": ad_result["error_msg"]}), 403
        session["user_id"] = f"ad_{ad_result['username']}"
        session["username"] = ad_result["display_name"]
        session["role"] = ad_result["role"]
        session["auth_source"] = "Active Directory"
        return jsonify(
            {
                "ok": True,
                "username": ad_result["display_name"],
                "role": ad_result["role"],
                "auth_source": "Active Directory",
            }
        )

    local_user = db_manager.authenticate_local_user(username, password)
    if local_user:
        session["user_id"] = f"local_{local_user['id']}"
        session["username"] = local_user["username"]
        session["role"] = local_user["role"]
        session["auth_source"] = "Local Admin"
        return jsonify(
            {
                "ok": True,
                "username": local_user["username"],
                "role": local_user["role"],
                "auth_source": "Local Admin",
            }
        )

    return jsonify({"error": "Username atau password tidak sesuai."}), 401


@app.route("/api/logout", methods=["POST"])
def api_logout():
    session.clear()
    return jsonify({"ok": True})


@app.route("/api/me", methods=["GET"])
def api_me():
    if "user_id" in session:
        return jsonify(
            {
                "logged_in": True,
                "username": session.get("username"),
                "role": session.get("role"),
                "auth_source": session.get("auth_source", ""),
            }
        )
    return jsonify({"logged_in": False})


# ── ROUTES: SURVEY GEOSPATIAL DATA & FILTERS ──────────────────────────────────
@app.route("/api/filters", methods=["GET"])
def api_filters():
    return jsonify(db_manager.get_filter_metadata())


def _parse_optional_float(param_name: str):
    raw = (request.args.get(param_name) or "").strip().replace(",", ".")
    if not raw:
        return None
    try:
        return float(raw)
    except ValueError:
        return None


@app.route("/api/points", methods=["GET"])
def api_points():
    id_query = (request.args.get("id") or "").strip()
    lokasi_list = _parse_multi_arg("lokasi")
    contractor_list = _parse_multi_arg("contractor")
    date_from = (request.args.get("date_from") or "").strip()
    date_to = (request.args.get("date_to") or "").strip()
    month = (request.args.get("month") or "").strip()
    assay_status = (request.args.get("assay_status") or "").strip().lower()
    ni_min = _parse_optional_float("ni_min")
    ni_max = _parse_optional_float("ni_max")

    payload = db_manager.query_points_compact(
        id_query=id_query,
        lokasi_list=lokasi_list,
        contractor_list=contractor_list,
        date_from=date_from,
        date_to=date_to,
        month=month,
        assay_status=assay_status,
        ni_min=ni_min,
        ni_max=ni_max,
    )
    return jsonify(payload)


@app.route("/api/search", methods=["GET"])
def api_search():
    q = (request.args.get("q") or "").strip()
    limit = min(max(int(request.args.get("limit", "20") or 20), 1), 50)
    results = db_manager.search_ids(q, limit=limit)
    return jsonify({"query": q, "results": results})


@app.route("/api/export.csv", methods=["GET"])
def api_export_csv():
    id_query = (request.args.get("id") or "").strip()
    lokasi_list = _parse_multi_arg("lokasi")
    contractor_list = _parse_multi_arg("contractor")
    date_from = (request.args.get("date_from") or "").strip()
    date_to = (request.args.get("date_to") or "").strip()
    month = (request.args.get("month") or "").strip()
    assay_status = (request.args.get("assay_status") or "").strip().lower()
    ni_min = _parse_optional_float("ni_min")
    ni_max = _parse_optional_float("ni_max")

    data = db_manager.query_points_compact(
        id_query=id_query,
        lokasi_list=lokasi_list,
        contractor_list=contractor_list,
        date_from=date_from,
        date_to=date_to,
        month=month,
        assay_status=assay_status,
        ni_min=ni_min,
        ni_max=ni_max,
    )
    lok_dict = data["lokasi_dict"]
    con_dict = data["contractor_dict"]

    output = io.StringIO()
    writer = csv.writer(output)
    writer.writerow(
        ["No", "ID", "X", "Y", "Z", "Lokasi", "Contractor", "Tanggal", "Latitude", "Longitude", "Ni", "Fe", "MgO", "SiO2"]
    )
    for idx, r in enumerate(data["rows"], start=1):
        # columns: ["id", "lon", "lat", "x", "y", "z", "fid", "lok", "con", "dt", "ni", "fe", "mgo", "sio2"]
        writer.writerow(
            [
                idx,
                r[6],
                r[3],
                r[4],
                "" if r[5] is None else r[5],
                lok_dict[r[7]],
                con_dict[r[8]],
                r[9],
                r[2],
                r[1],
                "" if r[10] is None else r[10],
                "" if r[11] is None else r[11],
                "" if r[12] is None else r[12],
                "" if r[13] is None else r[13],
            ]
        )

    csv_bytes = output.getvalue().encode("utf-8-sig")
    return Response(
        csv_bytes,
        mimetype="text/csv",
        headers={"Content-Disposition": "attachment; filename=Export_Survey_SC.csv"},
    )


# ── ROUTES: WEEKLY/MONTHLY UPLOAD, ASSAY UPDATE & ADMIN LOCATION CLEANUP ─────
@app.route("/api/batches", methods=["GET"])
def api_batches():
    limit = min(max(int(request.args.get("limit", "30") or 30), 1), 100)
    return jsonify({"batches": db_manager.list_batches(limit=limit)})


@app.route("/api/upload", methods=["POST"])
@api_or_admin_required
def api_upload():
    if "file" not in request.files:
        return jsonify({"error": "File (.xlsx atau .csv) wajib dilampirkan."}), 400

    uploaded = request.files["file"]
    raw_filename = uploaded.filename or "upload.xlsx"
    lower_name = raw_filename.lower()
    if not (lower_name.endswith(".xlsx") or lower_name.endswith(".csv")):
        return jsonify({"error": "Format file tidak didukung. Harap unggah file .xlsx atau .csv."}), 400

    raw_bytes = uploaded.read()
    if not raw_bytes:
        return jsonify({"error": "File kosong."}), 400

    uploader = session.get("username") or ("api-key" if is_valid_api_token() else "admin")
    safe_name = secure_filename(raw_filename) or "survey_upload.xlsx"

    try:
        aliases = db_manager.get_location_aliases()
        parsed = parse_survey_file(io.BytesIO(raw_bytes), safe_name, utm_epsg=UTM_EPSG, custom_aliases=aliases)
        report = db_manager.insert_parsed_batch(parsed, filename=raw_filename, uploaded_by=uploader)
    except ValueError as err:
        return jsonify({"error": str(err)}), 400
    except Exception as err:
        return jsonify({"error": f"Gagal memproses file: {err}"}), 500

    try:
        os.makedirs(UPLOADS_DIR, exist_ok=True)
        archive_path = os.path.join(UPLOADS_DIR, f"batch_{report['batch_id']}_{safe_name}")
        with open(archive_path, "wb") as fh:
            fh.write(raw_bytes)
    except OSError:
        pass

    return jsonify({"ok": True, "report": report})


@app.route("/api/upload/assay", methods=["POST"])
@api_or_admin_required
def api_upload_assay():
    """Mode 2 Upload: Update Ni, Fe, MgO, SiO2 by Feature ID without wiping empty cells."""
    if "file" not in request.files:
        return jsonify({"error": "File kadar (.xlsx atau .csv) wajib dilampirkan."}), 400

    uploaded = request.files["file"]
    raw_filename = uploaded.filename or "assay_upload.csv"
    lower_name = raw_filename.lower()
    if not (lower_name.endswith(".xlsx") or lower_name.endswith(".csv")):
        return jsonify({"error": "Format file tidak didukung. Harap unggah file .xlsx atau .csv."}), 400

    raw_bytes = uploaded.read()
    if not raw_bytes:
        return jsonify({"error": "File kosong."}), 400

    uploader = session.get("username") or ("api-key" if is_valid_api_token() else "admin")
    safe_name = secure_filename(raw_filename) or "assay_upload.csv"

    try:
        parsed = parse_assay_file(io.BytesIO(raw_bytes), safe_name)
        report = db_manager.update_assay_batch(parsed, filename=raw_filename, uploaded_by=uploader)
    except ValueError as err:
        return jsonify({"error": str(err)}), 400
    except Exception as err:
        return jsonify({"error": f"Gagal memproses file kadar: {err}"}), 500

    try:
        os.makedirs(UPLOADS_DIR, exist_ok=True)
        archive_path = os.path.join(UPLOADS_DIR, f"assay_{report['batch_id']}_{safe_name}")
        with open(archive_path, "wb") as fh:
            fh.write(raw_bytes)
    except OSError:
        pass

    return jsonify({"ok": True, "report": report})


# ── ROUTES: GEOTECH SLOPE MONITORING STAKES ──────────────────────────────────
@app.route("/api/geotech/stakes", methods=["GET"])
def api_geotech_stakes():
    return jsonify(db_manager.list_geotech_stakes())


@app.route("/api/geotech/stakes/<int:stake_id>/history", methods=["GET"])
def api_geotech_stake_history(stake_id: int):
    data = db_manager.get_geotech_stake_history(stake_id)
    if not data:
        return jsonify({"error": "Patok monitoring geotech tidak ditemukan."}), 404
    return jsonify(data)


@app.route("/api/upload/geotech", methods=["POST"])
@api_or_admin_required
def api_upload_geotech():
    """Mode 3 Upload: Upload Slope Monitoring Geotech workbook (.xlsx)."""
    if "file" not in request.files:
        return jsonify({"error": "File monitoring geotech (.xlsx) wajib dilampirkan."}), 400

    uploaded = request.files["file"]
    raw_filename = uploaded.filename or "monitoring_geotech.xlsx"
    if not raw_filename.lower().endswith(".xlsx"):
        return jsonify({"error": "Format file tidak didukung. Harap unggah file .xlsx (contoh: 2026_Monitoring_Geotech.xlsx)."}), 400

    raw_bytes = uploaded.read()
    if not raw_bytes:
        return jsonify({"error": "File kosong."}), 400

    uploader = session.get("username") or ("api-key" if is_valid_api_token() else "admin")
    safe_name = secure_filename(raw_filename) or "monitoring_geotech.xlsx"

    try:
        parsed = parse_geotech_file(io.BytesIO(raw_bytes), safe_name, utm_epsg=UTM_EPSG)
        report = db_manager.upsert_geotech_batch(parsed, filename=raw_filename, uploaded_by=uploader)
    except ValueError as err:
        return jsonify({"error": str(err)}), 400
    except Exception as err:
        return jsonify({"error": f"Gagal memproses file geotech: {err}"}), 500

    try:
        os.makedirs(UPLOADS_DIR, exist_ok=True)
        archive_path = os.path.join(UPLOADS_DIR, f"geotech_{report['batch_id']}_{safe_name}")
        with open(archive_path, "wb") as fh:
            fh.write(raw_bytes)
    except OSError:
        pass

    return jsonify({"ok": True, "report": report})


@app.route("/api/admin/locations", methods=["GET"])
@api_or_admin_required
def api_admin_locations():
    return jsonify(db_manager.list_locations_admin())


@app.route("/api/admin/locations/merge", methods=["POST"])
@api_or_admin_required
def api_admin_locations_merge():
    body = request.get_json(silent=True) or {}
    sources = body.get("sources") or []
    target = body.get("target") or ""
    save_alias = bool(body.get("save_alias", True))
    actor = session.get("username") or "admin"
    try:
        result = db_manager.merge_locations(sources=sources, target=target, save_alias=save_alias, actor=actor)
        return jsonify({"ok": True, **result})
    except ValueError as err:
        return jsonify({"error": str(err)}), 400


@app.route("/api/admin/locations/aliases/<path:alias>", methods=["DELETE"])
@api_or_admin_required
def api_admin_delete_alias(alias: str):
    removed = db_manager.delete_location_alias(alias)
    if not removed:
        return jsonify({"error": "Aturan alias tidak ditemukan."}), 404
    return jsonify({"ok": True, "alias": alias})


@app.route("/api/points/<int:point_id>/lokasi", methods=["PATCH"])
@api_or_admin_required
def api_update_point_lokasi(point_id: int):
    body = request.get_json(silent=True) or {}
    new_lokasi = body.get("lokasi") or ""
    try:
        updated = db_manager.update_point_lokasi(point_id, new_lokasi)
        if not updated:
            return jsonify({"error": "Titik survei tidak ditemukan."}), 404
        return jsonify({"ok": True, **updated})
    except ValueError as err:
        return jsonify({"error": str(err)}), 400


@app.route("/api/batches/<int:batch_id>", methods=["DELETE"])
@api_or_admin_required
def api_delete_batch(batch_id: int):
    deleted = db_manager.delete_batch(batch_id)
    if not deleted:
        return jsonify({"error": "Batch upload tidak ditemukan."}), 404
    return jsonify({"ok": True, **deleted})


@app.route("/api/glyphs/<fontstack>/<range_pbf>.pbf", methods=["GET"])
def api_glyphs(fontstack: str, range_pbf: str):
    """Serve bundled local MapLibre PBF glyphs so feature ID labels always render offline & fast."""
    local_pbf = os.path.join(BASE_DIR, "static", "vendor", "fonts", "Noto Sans Bold", f"{range_pbf}.pbf")
    if os.path.isfile(local_pbf):
        with open(local_pbf, "rb") as fh:
            data = fh.read()
        return Response(
            data,
            mimetype="application/x-protobuf",
            headers={"Cache-Control": "public, max-age=604800"},
        )
    # Valid empty protobuf for unused Unicode ranges (Survey IDs are ASCII 0-255)
    return Response(b"", mimetype="application/x-protobuf", headers={"Cache-Control": "public, max-age=86400"})


# ── ROUTES: HISTORICAL WEEKLY ORTHOPHOTO (NAS) ────────────────────────────────
@app.route("/api/ortho/layers", methods=["GET"])
def api_ortho_layers():
    return jsonify(ortho_service.list_catalog())


@app.route("/api/ortho/<layer_id>/tiles/<int:z>/<int:x>/<int:y>.webp", methods=["GET"])
@app.route("/api/ortho/<layer_id>/tiles/<int:z>/<int:x>/<int:y>.png", methods=["GET"])
def api_ortho_tile(layer_id: str, z: int, x: int, y: int):
    if z < 0 or z > 24 or x < 0 or y < 0:
        tile_bytes, mime = ortho_service.get_transparent_tile()
        return Response(tile_bytes, mimetype=mime)

    tile_bytes, mime = ortho_service.render_tile(layer_id, z, x, y)
    return Response(
        tile_bytes,
        mimetype=mime,
        headers={"Cache-Control": "public, max-age=86400"},
    )


# ── ROUTES: LIDAR DEM TERRAIN & HILLSHADE (NAS /data/orthophoto/dem) ─────────
@app.route("/api/dem/layers", methods=["GET"])
def api_dem_layers():
    return jsonify(dem_service.list_catalog())


@app.route("/api/dem/<layer_id>/tiles/<int:z>/<int:x>/<int:y>.png", methods=["GET"])
def api_dem_tile(layer_id: str, z: int, x: int, y: int):
    if z < 0 or z > 22 or x < 0 or y < 0:
        tile_bytes, mime = dem_service.get_flat_tile()
        return Response(tile_bytes, mimetype=mime)

    tile_bytes, mime = dem_service.render_terrarium_tile(layer_id, z, x, y)
    return Response(
        tile_bytes,
        mimetype=mime,
        headers={"Cache-Control": "public, max-age=86400"},
    )


if __name__ == "__main__":
    port = int(os.environ.get("PORT", "8105"))
    app.run(host="0.0.0.0", port=port, debug=False)
