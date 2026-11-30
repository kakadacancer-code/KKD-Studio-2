from concurrent.futures import ThreadPoolExecutor, as_completed
from html import unescape
from urllib.parse import urlparse

from ddgs import DDGS
from fastapi import APIRouter, HTTPException, Query

router = APIRouter(tags=["Platform Video Search"])

PLATFORMS = {
    "bilibili": "bilibili.com",
    "douyin": "douyin.com",
    "kuaishou": "kuaishou.com",
    "xigua": "ixigua.com",
    "acfun": "acfun.cn",
    "weibo": "weibo.com",
}



# KKD_THUMBNAILS_V1
from functools import lru_cache as _kkd_cache
from html.parser import HTMLParser as _KKDParser
from urllib.parse import urljoin as _kkd_urljoin
import requests as _kkd_requests


class _KKDImageParser(_KKDParser):
    def __init__(self):
        super().__init__()
        self.images = {}

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)

        if tag != "meta":
            return

        key = (
            attrs.get("property")
            or attrs.get("name")
            or attrs.get("itemprop")
            or ""
        ).lower()

        if key in (
            "og:image",
            "og:image:url",
            "twitter:image",
            "thumbnailurl",
        ):
            value = attrs.get("content")

            if value:
                self.images.setdefault(key, value)


@_kkd_cache(maxsize=512)
def _kkd_thumbnail(url, domain):
    parsed = urlparse(url)
    host = (parsed.hostname or "").lower()

    if (
        parsed.scheme != "https"
        or not (
            host == domain
            or host.endswith("." + domain)
        )
    ):
        return None

    # Search results can lead to redirect pages.
    # Do not follow redirects to arbitrary hosts.
    try:
        with _kkd_requests.get(
            url,
            timeout=(3, 5),
            allow_redirects=False,
            stream=True,
            headers={
                "User-Agent": (
                    "Mozilla/5.0 "
                    "(X11; Linux x86_64) "
                    "AppleWebKit/537.36 "
                    "Chrome/131.0 Safari/537.36"
                ),
                "Accept": "text/html",
            },
        ) as response:

            if response.status_code != 200:
                return None

            content_type = response.headers.get(
                "content-type", ""
            ).lower()

            if (
                "text/html" not in content_type
                and "application/xhtml+xml"
                not in content_type
            ):
                return None

            chunks = bytearray()

            for chunk in response.iter_content(
                chunk_size=32768
            ):
                chunks.extend(chunk)

                if len(chunks) >= 262144:
                    break

        parser = _KKDImageParser()
        parser.feed(
            chunks.decode("utf-8", errors="ignore")
        )

        for key in (
            "og:image",
            "og:image:url",
            "twitter:image",
            "thumbnailurl",
        ):
            image = parser.images.get(key)

            if image:
                image = _kkd_urljoin(url, image.strip())
                image_url = urlparse(image)

                if image_url.scheme in ("https", "http"):
                    return image

    except Exception:
        # Some platforms block metadata access.
        return None

    return None


def search_one(platform, title, limit):
    domain = PLATFORMS[platform]

    try:
        matches = DDGS(timeout=10).text(
            f"site:{domain} {title}",
            max_results=limit * 3,
            region="cn-zh",
        ) or []

    except Exception as error:
        return [], str(error)[:200]

    results = []
    seen = set()

    for match in matches:
        url = str(
            match.get("href")
            or match.get("url")
            or ""
        )

        parsed = urlparse(url)
        host = (parsed.hostname or "").lower()

        if parsed.scheme != "https":
            continue

        if host != domain and not host.endswith(
            "." + domain
        ):
            continue

        if url in seen:
            continue

        seen.add(url)

        results.append({
            "platform": platform,
            "title": unescape(
                str(match.get("title") or "Untitled video")
            ),
            "description": unescape(
                str(match.get("body") or "")
            )[:300],
            "url": url,
        })

        if len(results) >= limit:
            break


    # Fetch publicly exposed preview images.
    # Missing thumbnails do not break search.
    if results:
        with ThreadPoolExecutor(max_workers=4) as pool:
            thumbnails = list(
                pool.map(
                    lambda video: _kkd_thumbnail(
                        video["url"], domain
                    ),
                    results,
                )
            )

        for video, thumbnail in zip(
            results, thumbnails
        ):
            video["thumbnail"] = thumbnail

    return results, None


@router.get("/api/platforms/search")
def search_platform_videos(
    q: str = Query(min_length=2, max_length=120),
    platform: str = "all",
    limit: int = Query(default=6, ge=1, le=10),
):
    if platform != "all" and platform not in PLATFORMS:
        raise HTTPException(
            status_code=400,
            detail="Unknown video platform",
        )

    selected = (
        list(PLATFORMS)
        if platform == "all"
        else [platform]
    )

    collected = {}
    errors = {}

    # Concurrent requests keep "All Platforms" reasonably fast.
    with ThreadPoolExecutor(max_workers=3) as executor:
        jobs = {
            executor.submit(
                search_one, name, q, limit
            ): name
            for name in selected
        }

        for future in as_completed(jobs):
            name = jobs[future]

            try:
                results, error = future.result()

                collected[name] = results

                if error:
                    errors[name] = error

            except Exception as error:
                collected[name] = []
                errors[name] = str(error)[:200]

    # Keep predictable platform ordering.
    results = []

    for name in selected:
        results.extend(collected.get(name, []))

    return {
        "query": q,
        "platform": platform,
        "results": results,
        "count": len(results),
        "errors": errors,
    }
