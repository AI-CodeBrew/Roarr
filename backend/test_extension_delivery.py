"""Publisher route contracts. Real Flask blueprint; no network, database or merchant writes."""
import json
import os
import unittest
from copy import deepcopy
from unittest.mock import patch

os.environ.setdefault("SHOPIFY_APP_SECRET", "test-secret")
os.environ.setdefault("OPENAI_API_KEY", "test-key")

from flask import Flask
from app.modules.shopify.shopify_core import publisher, shopify_core_bp
from app.modules.shopify.shopify_utils import ShopifyUtils


class ImmediateThread:
    def __init__(self, *, target, args, daemon):
        self.run = lambda: target(*args)

    def start(self):
        self.run()


class PublisherTests(unittest.TestCase):
    def setUp(self):
        self.shop = "sample.myshopify.com"
        self.page = {"PK": "page", "user_id": self.shop, "product_id": "42", "published": False,
                     "generation_data": {"text": {"product_subtitle": "Soft cotton"}}}
        app = Flask(__name__)
        app.register_blueprint(shopify_core_bp)
        self.client = app.test_client()
        self.addCleanup(patch.stopall)
        patch("app.modules.auth.utils.verify_shopify_token", return_value={"dest": f"https://{self.shop}"}).start()
        patch.object(publisher.threading, "Thread", ImmediateThread).start()
        self.db = patch.object(publisher, "document_store").start()
        self.db.get_generated_page_by_id.side_effect = lambda _: deepcopy(self.page)
        self.db.get_shop_details.return_value = {"is_internal": True}
        def lock(_key, update):
            self.page = deepcopy(update(deepcopy(self.page)))
            return self.page
        self.db.pages_table_ref.locked_write.side_effect = lock
        self.api = patch.object(publisher, "shopify_utils", spec=ShopifyUtils).start()
        self.api.get_product.return_value = {"handle": "cotton-shirt"}
        self.api.set_product_metafields_bulk.return_value = {"success": True}
        self.api.set_product_file_metafields_bulk.return_value = {"success": True}
        self.api.set_shop_metafield.return_value = {"success": True}
        self.api.upload_image_to_shopify.return_value = {"success": True, "file_id": "gid://shopify/MediaImage/7"}
        self.api.await_image_ready.return_value = True

    def post(self, endpoint, **data):
        return self.client.post("/api/" + endpoint, json={"page_id": "page", **data},
                                headers={"Authorization": "Bearer test"})

    def test_initial_and_legacy_reactivation_are_handoffs_not_publications(self):
        for endpoint in ("publish-page", "publish-generated-content"):
            self.assertEqual(self.post(endpoint).status_code, 202)
            self.assertEqual(self.page["publish_status"], "editor_required")
            self.assertFalse(self.page["published"])
            self.assertNotIn("is_enabled", self.page)
            self.assertIn("previewPath=%2Fproducts%2Fcotton-shirt", self.page["preview_link"])
        self.api.update_product.assert_not_called()
        self.api.set_product_template_suffix.assert_not_called()
        self.api.delete_all_product_images.assert_not_called()

    def test_edit_preserves_legacy_state_and_keeps_history(self):
        self.page.update(published=True, is_enabled=False, original_content={"title": "Original"})
        response = self.post("update-publish-page", magic_response={"text": {"product_subtitle": "Edited"}})
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json["publish_status"], "editor_required")
        self.assertFalse(self.page["is_enabled"])
        self.assertEqual(self.page["original_content"]["title"], "Original")
        self.assertEqual(self.page["generation_history"][0]["generation_data"]["text"]["product_subtitle"], "Soft cotton")

    def test_partial_failure_then_retry_reuses_file_without_marking_live(self):
        self.page["generation_data"]["images"] = {"body_images": {"happy_customer_image_1": "https://cdn.example/a.png"}}
        self.api.set_product_file_metafields_bulk.return_value = {"success": False, "error": "scope denied"}
        with self.assertLogs(publisher.logger, "ERROR"):
            self.post("publish-page")
        self.assertEqual(self.page["publish_status"], "failed")
        self.assertIn("scope denied", self.page["publish_error"])
        self.api.set_product_file_metafields_bulk.return_value = {"success": True}
        self.post("publish-page")
        self.api.upload_image_to_shopify.assert_called_once()
        self.assertFalse(self.page["published"])
        self.assertEqual(self.page["publish_status"], "editor_required")

    def test_store_preserves_source_urls_and_prepares_featured_products(self):
        content = {"mode": "multi", "home_page": {"images": {"banner_image": "https://cdn.example/banner.png"}},
                   "product_pages": [{"id": "42", "text": {"product_subtitle": "Featured"}}]}
        self.page.update(generation_type="store", generation_data=deepcopy(content))
        for endpoint in ("publish-store", "update-publish-store"):
            self.assertLess(self.post(endpoint).status_code, 300)
            self.assertEqual(self.page["publish_status"], "editor_required")
            self.assertEqual(self.page["generation_data"], content)
            self.assertFalse(self.page["published"])
        saved = self.api.set_shop_metafield.call_args.args
        self.assertEqual(saved[:3], ("roarr", "store_generation", "json"))
        self.assertEqual(json.loads(saved[3])["home_page"]["images"]["banner_image"], "gid://shopify/MediaImage/7")
        self.api.set_product_metafields_bulk.assert_called_with("42", {"product_subtitle": "Featured"}, self.shop, "roarr")

    def test_ownership_gate_and_running_job_prevent_writes(self):
        self.page["user_id"] = "elsewhere.myshopify.com"
        self.assertEqual(self.post("publish-page").status_code, 404)
        self.page.update(user_id=self.shop, publish_status="in_progress",
                         publish_started_at=publisher.time.time_ns() // 1_000_000)
        self.assertEqual(self.post("publish-page").status_code, 409)
        self.api.get_product.assert_not_called()

    def test_no_catalog_product_is_not_success(self):
        del self.page["product_id"]
        with self.assertLogs(publisher.logger, "ERROR"):
            self.post("publish-page")
        self.assertEqual(self.page["publish_status"], "failed")
        self.api.create_product.assert_not_called()

    def test_partial_store_edits_preserve_unmentioned_images_and_text(self):
        self.page.update(generation_type="store", published=True,
                         generation_data={"home_page": {"text": {"heading": "Old", "subtitle": "Keep"}}})
        response = self.post("update-publish-store", magic_response={"home_page": {"text": {"heading": "New"}}},
                             headingFont="Assistant")
        self.assertEqual(response.status_code, 200)
        saved = json.loads(self.api.set_shop_metafield.call_args.args[3])
        self.assertEqual(saved["home_page"]["text"], {"heading": "New", "subtitle": "Keep"})
        self.assertEqual(saved["headingFont"], "Assistant")

    def test_failed_or_unready_file_cannot_complete(self):
        self.page["generation_data"]["images"] = {"body_images": {"photo": "https://cdn.example/a.png"}}
        self.api.await_image_ready.return_value = False
        with self.assertLogs(publisher.logger, "ERROR"):
            self.post("publish-page")
        self.assertEqual(self.page["publish_status"], "failed")
        self.assertFalse(self.page["delivery_files"])
        self.api.set_product_file_metafields_bulk.assert_not_called()

    def test_store_credit_gate_applies_to_unprepared_draft_update(self):
        self.db.get_shop_details.return_value = {}
        with patch.object(publisher, "wallet_service") as wallet:
            wallet.get_wallet.return_value = {"balance": 0}
            wallet.has_active_purchase.return_value = False
            for endpoint in ("publish-store", "update-publish-store"):
                self.assertEqual(self.post(endpoint).status_code, 402)
        self.db.pages_table_ref.locked_write.assert_not_called()

    def test_multi_store_with_no_premium_product_pages(self):
        self.page.update(generation_type="store", generation_data={
            "mode": "multi", "home_page": {"text": {"heading": "Home"}},
            "product_pages": [], "product_page": {"text": {}, "images": {}},
        })
        self.post("publish-store")
        self.assertEqual(self.page["publish_status"], "editor_required")
        self.api.set_product_metafields_bulk.assert_not_called()

    def test_no_theme_writer_remains_on_shopify_client(self):
        for method in ("update_theme_asset", "upsert_theme_files_batch", "_run_theme_cli_push",
                       "publish_theme_live", "duplicate_theme", "probe_theme_asset_write"):
            self.assertFalse(hasattr(ShopifyUtils, method))
