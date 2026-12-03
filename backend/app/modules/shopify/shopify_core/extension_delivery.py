"""Prepare storefront content without installing templates or changing catalog data."""

import hashlib
import json
import re
from copy import deepcopy
from decimal import Decimal
from urllib.parse import quote, urlencode, urlparse


def _checked(result, action):
    if not result or not result.get("success"):
        detail = (result or {}).get("error") or (result or {}).get("user_errors")
        raise RuntimeError(f"{action} failed: {detail or 'Shopify did not confirm the write'}")
    return result


def editor_link(shop, product=None):
    if not re.fullmatch(r"[a-z0-9][a-z0-9-]*\.myshopify\.com", shop):
        raise ValueError("Invalid shop domain")
    path = "/"
    if product is not None:
        if not product.get("handle"):
            raise ValueError("The selected Shopify product could not be found.")
        path = "/products/" + quote(product["handle"], safe="")
    # Preview the actual assigned template; don't guess a suffix or insert duplicate blocks.
    return f"https://{shop}/admin/themes/current/editor?" + urlencode({"previewPath": path})


def _file_reference(api, source, user, cache, checkpoint):
    if isinstance(source, str) and source.startswith("gid://shopify/MediaImage/"):
        if not api.await_image_ready(source, user):
            raise RuntimeError("The referenced Shopify image is unavailable")
        return source
    if not isinstance(source, str) or urlparse(source).scheme not in {"https", "http"}:
        raise ValueError("A generated image is missing its source URL")
    digest = hashlib.sha256(source.encode()).hexdigest()
    if digest not in cache:
        suffix = urlparse(source).path.rsplit(".", 1)[-1].lower()
        suffix = suffix if suffix in {"jpg", "jpeg", "png", "webp", "gif"} else "jpg"
        result = _checked(api.upload_image_to_shopify(
            image_url=source, filename=f"roarr_{digest[:32]}.{suffix}", user_id=user,
        ), "Upload generated image")
        if not result.get("file_id"):
            raise RuntimeError("Shopify did not return a file ID")
        cache[digest] = result["file_id"]
        checkpoint(cache)
    if not api.await_image_ready(cache[digest], user):
        del cache[digest]
        checkpoint(cache)
        raise RuntimeError("Shopify could not import a generated image. Check the source and retry.")
    return cache[digest]


def deliver_product(api, user, product_id, content, color, cache, checkpoint):
    fields = dict(content.get("text") or {})
    if color:
        fields["color_schema"] = color
    images = content.get("images") or {}
    body = images.get("body_images") or {}
    if not body and "product_images" not in images and "body_images" not in images:
        body = {k: v for k, v in images.items() if "product_image" not in k and isinstance(v, str)}
    files = {key: _file_reference(api, src, user, cache, checkpoint)
             for key, src in body.items() if src}
    if fields:
        _checked(api.set_product_metafields_bulk(product_id, fields, user, "roarr"),
                 "Save product block text")
    if files:
        _checked(api.set_product_file_metafields_bulk(product_id, files, user, "roarr"),
                 "Save product block images")
    if not fields and not files:
        raise ValueError("This page has no generated block content")


def _json_number(value):
    if isinstance(value, Decimal):
        return int(value) if value == value.to_integral_value() else float(value)
    raise TypeError(f"Unsupported JSON value: {type(value).__name__}")


def deliver_store(api, user, page, content, cache, checkpoint):
    payload = deepcopy(content)
    home = payload.get("home_page")
    if not isinstance(home, dict) or not home:
        raise ValueError("This store has no generated home page")
    multi = page.get("mode") in ("multi_product", "multi")
    if payload.get("mode") not in {"multi", "single"}:
        payload["mode"] = "multi" if multi or payload.get("mode") == "multi_product" else "single"
    for key, src in (home.get("images") or {}).items():
        if not src:
            continue
        ref = _file_reference(api, src, user, cache, checkpoint)
        safe_key = key.strip().lower().replace(" ", "_").replace("-", "_")
        _checked(api.set_shop_metafield("roarr", safe_key, "file_reference", ref, user),
                 f"Save homepage image {key}")
        home["images"][key] = ref
    entries = payload.get("product_pages") or []
    entry = payload.get("product_page")
    if not entries and payload["mode"] == "single" and isinstance(entry, dict) and (
        entry.get("text") or entry.get("images")
    ):
        ids = page.get("product_ids") or page.get("productIds") or []
        entries = [{**entry, "id": entry.get("id") or entry.get("product_id") or (ids and ids[0])}]
    for entry in entries:
        if not entry.get("id"):
            raise ValueError("A generated product page is missing its Shopify product ID")
        deliver_product(api, user, str(entry["id"]), entry,
                        entry.get("selected_color") or payload.get("dynamicColor"), cache, checkpoint)
    _checked(api.set_shop_metafield(
        "roarr", "store_generation", "json",
        json.dumps(payload, ensure_ascii=False, separators=(",", ":"), default=_json_number), user,
    ), "Save generated store content")
