from __future__ import annotations

import os
import threading
import time
from collections import defaultdict, deque
from pathlib import Path
from urllib.parse import urlparse

import psycopg
from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic_settings import BaseSettings, SettingsConfigDict
from starlette.responses import Response

STATIC = Path(__file__).resolve().parent / "static"

URL_KEYS = ("baidu_url", "quark_url", "xunlei_url")
HAS_KEYS = {
    "baidu_url": "has_baidu",
    "quark_url": "has_quark",
    "xunlei_url": "has_xunlei",
}


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", extra="ignore")

    database_url: str
    library_user_id: str = ""
    database_host_alias: str = ""
    link_rate_limit_per_minute: int = 10
    link_rate_limit_per_hour: int = 100


class LinkRateLimiter:
    """Process-local sliding-window limiter for /links."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._hits: dict[str, deque[float]] = defaultdict(deque)

    def allow(self, key: str, *, per_minute: int, per_hour: int) -> bool:
        now = time.monotonic()
        minute_ago = now - 60
        hour_ago = now - 3600
        with self._lock:
            bucket = self._hits[key]
            while bucket and bucket[0] < hour_ago:
                bucket.popleft()
            recent_minute = sum(1 for stamp in bucket if stamp >= minute_ago)
            if recent_minute >= per_minute or len(bucket) >= per_hour:
                return False
            bucket.append(now)
            return True


link_rate_limiter = LinkRateLimiter()


def database_dsn(url: str, alias: str = "") -> str:
    if url.startswith("postgresql+psycopg://"):
        url = "postgresql://" + url.removeprefix("postgresql+psycopg://")
    alias = alias.strip() or os.environ.get("DATABASE_HOST_ALIAS", "").strip()
    if not alias:
        return url
    parsed = urlparse(url)
    host = parsed.hostname
    if host not in {"localhost", "127.0.0.1"}:
        return url
    marker = f"@{host}"
    netloc = (
        parsed.netloc.replace(marker, f"@{alias}", 1)
        if marker in parsed.netloc
        else parsed.netloc.replace(host, alias, 1)
    )
    return parsed._replace(netloc=netloc).geturl()


def _user_filter(settings: Settings) -> tuple[str, dict[str, int]]:
    user_id = settings.library_user_id.strip()
    if not user_id:
        return "", {}
    return " WHERE user_id = %(user_id)s", {"user_id": int(user_id)}


def _normalize_timestamps(row: dict) -> None:
    for key in ("created_at", "updated_at"):
        stamp = row.get(key)
        if hasattr(stamp, "isoformat"):
            row[key] = stamp.isoformat()


def _normalize_text(row: dict, keys: tuple[str, ...]) -> None:
    for key in keys:
        if row.get(key) is None:
            row[key] = ""


def _clean_link(key: str, raw: object) -> str:
    url = str(raw or "").strip()
    if key == "xunlei_url" and url.endswith("#"):
        url = url[:-1].rstrip()
    return url


def _clean_links(data: dict[str, object]) -> dict[str, str]:
    return {key: _clean_link(key, data.get(key)) for key in URL_KEYS}


def _public_item(row: dict) -> dict:
    _normalize_timestamps(row)
    _normalize_text(row, ("name", "prefix", *URL_KEYS))
    item = {
        "id": row["id"],
        "prefix": row["prefix"],
        "name": row["name"],
        "finished": row["finished"],
        "latest_episode": row["latest_episode"],
        "previous_episode": row["previous_episode"],
        "created_at": row["created_at"],
        "updated_at": row["updated_at"],
    }
    for url_key, has_key in HAS_KEYS.items():
        item[has_key] = bool(_clean_link(url_key, row.get(url_key)))
    return item


def load_items(settings: Settings) -> list[dict]:
    where, params = _user_filter(settings)
    sql = f"""
        SELECT id, prefix, name, finished, latest_episode, previous_episode,
               xunlei_url, quark_url, baidu_url, created_at, updated_at
        FROM library_items
        {where}
    """
    with psycopg.connect(database_dsn(settings.database_url, settings.database_host_alias)) as conn:
        with conn.cursor() as cur:
            cur.execute(sql, params)
            columns = [column.name for column in cur.description]
            rows = [dict(zip(columns, row, strict=True)) for row in cur.fetchall()]
    public = [_public_item(row) for row in rows]
    return sorted(public, key=lambda item: (int(item["prefix"]), item["prefix"]))


def load_item_links(settings: Settings, item_id: int) -> dict[str, str] | None:
    where, params = _user_filter(settings)
    if where:
        where += " AND id = %(item_id)s"
    else:
        where = " WHERE id = %(item_id)s"
    params = {**params, "item_id": item_id}
    sql = f"""
        SELECT baidu_url, quark_url, xunlei_url
        FROM library_items
        {where}
    """
    with psycopg.connect(database_dsn(settings.database_url, settings.database_host_alias)) as conn:
        with conn.cursor() as cur:
            cur.execute(sql, params)
            row = cur.fetchone()
            if row is None:
                return None
            columns = [column.name for column in cur.description]
            data = dict(zip(columns, row, strict=True))
    _normalize_text(data, URL_KEYS)
    return _clean_links(data)


def client_ip(request: Request) -> str:
    forwarded = request.headers.get("x-forwarded-for", "")
    if forwarded:
        return forwarded.split(",")[0].strip() or "unknown"
    if request.client and request.client.host:
        return request.client.host
    return "unknown"


app = FastAPI(title="资源库", docs_url=None, redoc_url=None, openapi_url=None)
app.mount("/static", StaticFiles(directory=STATIC), name="static")


@app.middleware("http")
async def disable_static_cache(request: Request, call_next) -> Response:
    """手机浏览器常强缓存 /static；禁止缓存避免 HTML/JS 版本错配导致弹层失效。"""
    response = await call_next(request)
    path = request.url.path
    if path == "/" or path.endswith(".html"):
        response.headers["Cache-Control"] = "no-store, max-age=0, must-revalidate"
        response.headers["Pragma"] = "no-cache"
    elif path.startswith("/static/"):
        response.headers["Cache-Control"] = "no-cache, must-revalidate"
        response.headers["Pragma"] = "no-cache"
    return response


@app.get("/")
def index() -> FileResponse:
    return FileResponse(
        STATIC / "index.html",
        headers={
            "Cache-Control": "no-store, max-age=0, must-revalidate",
            "Pragma": "no-cache",
        },
    )


@app.get("/api/items")
def items() -> JSONResponse:
    try:
        rows = load_items(Settings())
    except (psycopg.Error, ValueError) as exc:
        raise HTTPException(status_code=503, detail="暂时无法读取资源") from exc
    return JSONResponse(rows, headers={"Cache-Control": "no-store"})


@app.get("/api/items/{item_id}/links")
def item_links(item_id: int, request: Request) -> JSONResponse:
    settings = Settings()
    if not link_rate_limiter.allow(
        client_ip(request),
        per_minute=settings.link_rate_limit_per_minute,
        per_hour=settings.link_rate_limit_per_hour,
    ):
        raise HTTPException(status_code=429, detail="请求太频繁，请稍后再试")
    try:
        links = load_item_links(settings, item_id)
    except (psycopg.Error, ValueError) as exc:
        raise HTTPException(status_code=503, detail="暂时无法读取资源") from exc
    if links is None:
        raise HTTPException(status_code=404, detail="没有找到这部资源")
    return JSONResponse(_clean_links(links), headers={"Cache-Control": "no-store"})
