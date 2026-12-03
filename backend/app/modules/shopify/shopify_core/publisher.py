"""Publish jobs end at merchant handoff. Saving metafields does not publish a theme."""

import logging
import threading
import time
from datetime import datetime, timezone

from flask import jsonify, request

from ...auth.utils import require_shopify_auth
from ...credits import wallet_service
from ...database import document_store
from ....constants.credits import shop_skips_credit_gates
from ..shopify_utils import shopify_utils
from .extension_delivery import deliver_product, deliver_store, editor_link

logger = logging.getLogger(__name__)


def _product_id(page, data):
    metadata = page.get("metadata") or {}
    candidates = (page.get("new_product_id"), page.get("product_id"),
                  metadata.get("new_product_id"), metadata.get("product_id"),
                  (page.get("original_content") or {}).get("product_id"),
                  data.get("product_id"), data.get("productId"), data.get("uploaded_product_id"))
    return next((str(pid) for pid in candidates if str(pid).split("/")[-1].isdigit()), None)


class Busy(Exception):
    pass


def _claim(page_id, user, start):
    def claim(row):
        if not row or row.get("user_id") != user:
            raise ValueError("Generated page not found")
        previous = float(row.get("publish_started_at") or 0)
        if previous < 10**12:  # Older publishers used epoch seconds.
            previous *= 1000
        if row.get("publish_status") == "in_progress" and start - previous < 900_000:
            raise Busy("Content preparation is already in progress.")
        return {**row, "publish_status": "in_progress", "publish_error": "", "publish_started_at": start}
    return document_store.pages_table_ref.locked_write({"PK": page_id}, claim)


def _save(page_id, start, **fields):
    def update(row):
        if not row or row.get("publish_started_at") != start:
            raise Busy("This preparation was superseded.")
        return {**row, **fields, "updated_at": datetime.now(timezone.utc).isoformat()}
    document_store.pages_table_ref.locked_write({"PK": page_id}, update)


def _merge_content(stored, edits):
    merged = dict(stored)
    for key, value in edits.items():
        if isinstance(value, dict) and isinstance(merged.get(key), dict):
            merged[key] = _merge_content(merged[key], value)
        else:
            merged[key] = value
    return merged


def _prepare(user, page_id, page, data, store):
    stored = page.get("generation_data") or {}
    edits = data.get("magic_response", data.get("generation_data", {}))
    if not isinstance(edits, dict) or not isinstance(stored, dict):
        raise ValueError("Invalid generated content.")
    content = _merge_content(stored, edits)
    if not isinstance(content, dict) or not content:
        raise ValueError("No generated content was found on this page.")
    if store != bool(content.get("home_page")):
        raise ValueError("The generated page does not match this publishing flow.")
    if store:
        content = _merge_content(content, {key: data[key] for key in
            ("stylePreferences", "dynamicColor", "headingFont", "bodyFont") if data.get(key)})

    cache = dict(page.get("delivery_files") or {})
    start = page["publish_started_at"]
    def checkpoint(files):
        _save(page_id, start, delivery_files=files)
    with shopify_utils.credentials_scope():
        if store:
            link = editor_link(user)
            deliver_store(shopify_utils, user, page, content, cache, checkpoint)
        else:
            product_id = _product_id(page, data)
            if not product_id:
                raise ValueError("Select or create a Shopify product before preparing this page.")
            link = editor_link(user, shopify_utils.get_product(str(product_id), user))
            colors = content.get("color_schemes") or []
            color = data.get("selected_color") or content.get("selected_color") or (colors and colors[0])
            deliver_product(shopify_utils, user, str(product_id), content, color, cache, checkpoint)

    fields = {"publish_status": "editor_required", "publish_error": "", "preview_link": link,
              "delivery_prepared_at": datetime.now(timezone.utc).isoformat()}
    if not store:
        fields["product_id"] = str(product_id)
    previous = page.get("generation_data")
    if previous != content:
        if previous:
            history = list(page.get("generation_history") or [])
            history.append({"generation_data": previous, "updated_at": datetime.now(timezone.utc).isoformat()})
            fields["generation_history"] = history[-20:]
        fields["generation_data"] = content
    # Never reset legacy publication/snapshots or infer visibility from this operation.
    _save(page_id, start, **fields)
    return {"success": True, "page_id": page_id, "publish_status": "editor_required", "preview_link": link}


def _run(user, page_id, page, data, store):
    try:
        _prepare(user, page_id, page, data, store)
    except Exception as exc:
        logger.exception("Content preparation failed for %s", page_id)
        _save(page_id, page["publish_started_at"], publish_status="failed", publish_error=str(exc))


def register_publisher(bp):
    @bp.route("/api/publish-page", methods=["POST"])
    @bp.route("/api/publish-store", methods=["POST"])
    @bp.route("/api/publish-generated-content", methods=["POST"])
    @bp.route("/api/update-publish-page", methods=["POST"])
    @bp.route("/api/update-publish-store", methods=["POST"])
    @require_shopify_auth
    def prepare_content():
        user = request.user_id
        data = request.get_json() or {}
        page_id = str(data.get("page_id") or data.get("pageId") or "")
        page = document_store.get_generated_page_by_id(page_id) if page_id else None
        if not page or page.get("user_id") != user:
            return jsonify(success=False, error="Generated page not found"), 404
        store = request.path.endswith("-store")
        claimed = None
        try:
            initial_store = store and ("/update-" not in request.path or not (
                page.get("published") or page.get("delivery_prepared_at")))
            if initial_store and not shop_skips_credit_gates(document_store.get_shop_details(user)):
                if not (((wallet_service.get_wallet(user) or {}).get("balance") or 0) > 0 or wallet_service.has_active_purchase(user)):
                    return jsonify(success=False, code="purchase_required", error="A credit pack is required to prepare this store."), 402
            start = time.time_ns() // 1_000_000
            claimed = _claim(page_id, user, start)
            if "/update-" in request.path:
                return jsonify(_prepare(user, page_id, claimed, data, store))
            threading.Thread(target=_run, args=(user, page_id, claimed, data, store), daemon=True).start()
            return jsonify(success=True, started=True, publish_started_at=start, page_id=page_id), 202
        except Busy as exc:
            return jsonify(success=False, error=str(exc)), 409
        except Exception as exc:
            if claimed:
                _save(page_id, start, publish_status="failed", publish_error=str(exc))
            logger.exception("Could not prepare %s", page_id)
            return jsonify(success=False, error=str(exc)), 400 if isinstance(exc, ValueError) else 500

