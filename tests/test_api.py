from collections import deque

import pytest
from fastapi.testclient import TestClient

from app import main


@pytest.fixture(autouse=True)
def _env(monkeypatch):
    monkeypatch.setenv("DATABASE_URL", "postgresql://unused:unused@localhost:5432/unused")
    monkeypatch.setenv("LINK_RATE_LIMIT_PER_MINUTE", "10")
    monkeypatch.setenv("LINK_RATE_LIMIT_PER_HOUR", "100")
    with main.link_rate_limiter._lock:
        main.link_rate_limiter._hits.clear()


def test_items_list_hides_urls(monkeypatch):
    monkeypatch.setattr(
        main,
        "load_items",
        lambda _settings: [
            {
                "id": 1,
                "prefix": "001",
                "name": "测试剧",
                "finished": False,
                "latest_episode": 3,
                "previous_episode": 2,
                "has_baidu": True,
                "has_quark": True,
                "has_xunlei": False,
                "created_at": "2026-12-04T00:00:00",
                "updated_at": "2026-12-04T00:00:00",
            }
        ],
    )
    client = TestClient(main.app)
    response = client.get("/api/items")
    assert response.status_code == 200
    body = response.json()
    assert len(body) == 1
    item = body[0]
    assert item["has_baidu"] is True
    assert item["has_quark"] is True
    assert item["has_xunlei"] is False
    assert "baidu_url" not in item
    assert "quark_url" not in item
    assert "xunlei_url" not in item


def test_item_links_returns_plaintext(monkeypatch):
    monkeypatch.setattr(
        main,
        "load_item_links",
        lambda _settings, item_id: {
            "baidu_url": "https://pan.baidu.com/s/abc?pwd=1234",
            "quark_url": "https://pan.quark.cn/s/xyz",
            "xunlei_url": "",
        }
        if item_id == 7
        else None,
    )
    client = TestClient(main.app)
    ok = client.get("/api/items/7/links")
    assert ok.status_code == 200
    assert ok.json() == {
        "baidu_url": "https://pan.baidu.com/s/abc?pwd=1234",
        "quark_url": "https://pan.quark.cn/s/xyz",
        "xunlei_url": "",
    }
    missing = client.get("/api/items/8/links")
    assert missing.status_code == 404


def test_item_links_rate_limited(monkeypatch):
    monkeypatch.setenv("LINK_RATE_LIMIT_PER_MINUTE", "2")
    monkeypatch.setenv("LINK_RATE_LIMIT_PER_HOUR", "10")
    monkeypatch.setattr(
        main,
        "load_item_links",
        lambda _settings, _item_id: {
            "baidu_url": "https://pan.baidu.com/s/abc",
            "quark_url": "",
            "xunlei_url": "",
        },
    )
    limiter = main.LinkRateLimiter()
    monkeypatch.setattr(main, "link_rate_limiter", limiter)

    client = TestClient(main.app)
    assert client.get("/api/items/1/links").status_code == 200
    assert client.get("/api/items/1/links").status_code == 200
    blocked = client.get("/api/items/1/links")
    assert blocked.status_code == 429
    assert blocked.json()["detail"] == "请求太频繁，请稍后再试"


def test_public_item_strips_urls():
    row = {
        "id": 9,
        "prefix": "009",
        "name": "示例",
        "finished": True,
        "latest_episode": 12,
        "previous_episode": 11,
        "baidu_url": "https://pan.baidu.com/s/secret",
        "quark_url": "",
        "xunlei_url": None,
        "created_at": "2026-12-04T00:00:00",
        "updated_at": "2026-12-04T00:00:00",
    }
    public = main._public_item(row)
    assert public["has_baidu"] is True
    assert public["has_quark"] is False
    assert public["has_xunlei"] is False
    assert "baidu_url" not in public
    assert "quark_url" not in public
    assert "xunlei_url" not in public


def test_link_rate_limiter_sliding_window():
    import time

    limiter = main.LinkRateLimiter()
    assert limiter.allow("ip-a", per_minute=2, per_hour=5) is True
    assert limiter.allow("ip-a", per_minute=2, per_hour=5) is True
    assert limiter.allow("ip-a", per_minute=2, per_hour=5) is False
    assert limiter.allow("ip-b", per_minute=2, per_hour=5) is True
    now = time.monotonic()
    with limiter._lock:
        # Five hits inside the hour window but outside the last minute.
        limiter._hits["ip-c"] = deque([now - 120, now - 110, now - 100, now - 90, now - 80])
    assert limiter.allow("ip-c", per_minute=10, per_hour=5) is False


def test_item_links_strips_trailing_hash_only_for_xunlei(monkeypatch):
    cases = {
        1: {
            "baidu_url": "https://pan.baidu.com/s/abc#",
            "quark_url": "https://pan.quark.cn/s/xyz#",
            "xunlei_url": "https://pan.xunlei.com/s/VO123?pwd=abcd#",
        },
        2: {
            "baidu_url": "",
            "quark_url": "",
            "xunlei_url": "https://pan.xunlei.com/s/VO123?pwd=abcd",
        },
        3: {
            "baidu_url": "",
            "quark_url": "",
            "xunlei_url": "https://pan.xunlei.com/s/VO123#keep",
        },
    }
    monkeypatch.setattr(main, "load_item_links", lambda _settings, item_id: cases.get(item_id))
    client = TestClient(main.app)

    r1 = client.get("/api/items/1/links")
    assert r1.status_code == 200
    assert r1.json() == {
        "baidu_url": "https://pan.baidu.com/s/abc#",
        "quark_url": "https://pan.quark.cn/s/xyz#",
        "xunlei_url": "https://pan.xunlei.com/s/VO123?pwd=abcd",
    }

    r2 = client.get("/api/items/2/links")
    assert r2.status_code == 200
    assert r2.json()["xunlei_url"] == "https://pan.xunlei.com/s/VO123?pwd=abcd"

    r3 = client.get("/api/items/3/links")
    assert r3.status_code == 200
    assert r3.json()["xunlei_url"] == "https://pan.xunlei.com/s/VO123#keep"
