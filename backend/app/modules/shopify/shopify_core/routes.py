"""
Shopify Core Routes: API endpoints for Shopify store, product, and theme operations
"""

from flask import Blueprint, request, jsonify
import os
import logging
from datetime import datetime, timezone
from urllib.parse import urlencode
from .utils import process_images
from ...shopify.shopify_auth.webhook_utils import webhook_manager
from ...auth.utils import require_auth, require_shopify_auth
from ...database import document_store
from ..shopify_utils import shopify_utils
from .publisher import register_publisher
from .extension_delivery import editor_link
from ..collections_agent_service import run_collections_agent

logger = logging.getLogger(__name__)

# Create Blueprint for shopify core routes
shopify_core_bp = Blueprint("shopify_core", __name__)


def extract_shop_name(shop_url: str) -> str:
    """
    Extract shop name from various Shopify URL formats.

    Handles:
    - https://admin.shopify.com/store/{shop-name}/...
    - https://{shop-name}.myshopify.com
    - {shop-name}.myshopify.com
    - {shop-name}

    Args:
        shop_url: The shop URL in any format

    Returns:
        The shop name (e.g., "burhan-dev")
    """
    if not shop_url:
        return ""

    # Handle: https://admin.shopify.com/store/{shop-name}/...
    if "/store/" in shop_url:
        parts = shop_url.split("/store/")
        if len(parts) > 1:
            shop_name = parts[1].split("/")[0].split("?")[0]
            return shop_name

    # Handle: https://{shop-name}.myshopify.com or just {shop-name}
    shop_name = (
        shop_url.replace("https://", "")
        .replace("http://", "")
        .replace(".myshopify.com", "")
        .strip("/")
    )

    # Clean up any remaining path components
    if "/" in shop_name:
        shop_name = shop_name.split("/")[0]

    return shop_name

# =============================================================================
# Store Management Routes
# =============================================================================


@shopify_core_bp.route("/api/connect-shopify-store", methods=["POST"])
@require_auth
def connect_shopify_store():
    """Store Shopify store connection in database and return success."""
    try:
        data = request.get_json()
        if not data:
            return jsonify({"success": False, "error": "Request data is required"}), 400

        shop_domain = data.get("shop_domain")
        access_token = data.get("access_token")

        if not shop_domain or not access_token:
            return (
                jsonify(
                    {
                        "success": False,
                        "error": "Both shop_domain and access_token are required",
                    }
                ),
                400,
            )

        user_id = request.user_id

        shop_url = f"{shop_domain}.myshopify.com"
        # Validate Shopify credentials before proceeding
        is_valid = shopify_utils.validate_shopify_connection(shop_url, access_token)

        if not is_valid:
            return (
                jsonify(
                    {
                        "success": False,
                        "error": "Invalid Shopify credentials. Please check your domain and access token.",
                    }
                ),
                400,
            )

        # Get shop information including shop_id
        shop_info = shopify_utils.get_shop_info(shop_url, access_token)
        shop_id = None

        if shop_info.get("success"):
            shop_id = shop_info.get("shop_id")
            logger.info(f"Retrieved shop_id: {shop_id} for store: {shop_url}")
        else:
            logger.warning(f"Failed to get shop info: {shop_info.get('error')}")

        # store_shopify_credentials now handles store creation internally
        result = document_store.store_shopify_credentials(
            user_id, shop_url, access_token, shop_id
        )

        # Fetch and store live theme ID immediately after store connection
        try:
            logger.info("Fetching live theme ID for newly connected store")
            live_theme_result = shopify_utils.get_live_theme(user_id)

            if live_theme_result.get("success") and live_theme_result.get("theme"):
                live_theme_id = live_theme_result["theme"].get("id")
                logger.info(
                    f"✅ Live theme found: {live_theme_result['theme'].get('name')} (ID: {live_theme_id})"
                )

                # Update store with live_theme_id
                store = document_store.get_user_primary_store(user_id)
                if store:
                    store_id = store.get("PK")
                    document_store.stores_table_ref.update_item(
                        Key={"PK": store_id},
                        UpdateExpression="SET live_theme_id = :theme_id, updated_at = :updated_at",
                        ExpressionAttributeValues={
                            ":theme_id": str(live_theme_id),
                            ":updated_at": document_store._get_timestamp(),
                        },
                    )
                    logger.info(
                        f"✅ Stored live_theme_id: {live_theme_id} for store {store_id}"
                    )
                else:
                    logger.warning(
                        "Store not found after creation, cannot store live_theme_id"
                    )
            else:
                logger.warning(
                    f"⚠️ Failed to get live theme: {live_theme_result.get('error', 'Unknown error')}"
                )
        except Exception as theme_error:
            logger.error(
                f"Error fetching live theme ID during store connection: {str(theme_error)}"
            )
            # Continue even if theme fetch fails - it can be fetched later

        # Register webhooks for subscription updates and add-on purchases
        try:
            # Register subscription webhook
            webhook_result = webhook_manager.ensure_subscription_webhook_registered(
                shop_url, access_token
            )

            if webhook_result["success"]:
                logger.info(
                    f"Subscription webhook registered successfully for user {user_id}"
                )
            else:
                logger.warning(
                    f"Failed to register subscription webhook for user {user_id}: {webhook_result.get('error')}"
                )

            # Register add-on webhook
            addon_webhook_result = webhook_manager.ensure_addon_webhook_registered(
                shop_url, access_token
            )

            if addon_webhook_result["success"]:
                logger.info(
                    f"Add-on webhook registered successfully for user {user_id}"
                )
            else:
                logger.warning(
                    f"Failed to register add-on webhook for user {user_id}: {addon_webhook_result.get('error')}"
                )

        except Exception as webhook_error:
            logger.error(
                f"Error registering webhooks for user {user_id}: {webhook_error}"
            )

        # Mark app installed for this user
        try:
            document_store.mark_shopify_installed(user_id)
        except Exception:
            pass

        # Enrich store with metadata via GraphQL
        try:
            metadata = shopify_utils.get_shop_metadata(user_id)
            if metadata:
                document_store.update_store_metadata(user_id, metadata)
        except Exception:
            pass

        return (
            jsonify(
                {
                    "success": True,
                    "message": "Shopify store connected successfully",
                    "store_id": result.get("store_id"),
                    "store_url": shop_url,
                }
            ),
            200,
        )

    except ValueError as e:
        return jsonify({"success": False, "error": str(e)}), 400
    except Exception as e:
        logger.error(f"Error in connect_shopify_store: {str(e)}")
        return jsonify({"success": False, "error": str(e)}), 500


@shopify_core_bp.route("/api/user-stores", methods=["GET"])
@require_auth
def get_user_stores():
    """Get user's connected stores"""
    try:
        user_id = request.user_id

        # Get user stores from DynamoDB
        stores = document_store.get_user_stores(user_id)

        # Format the response
        formatted_stores = []
        for store in stores:
            formatted_stores.append(
                {
                    "store_url": store.get("store_url"),
                }
            )

        return jsonify({"success": True, "stores": formatted_stores})

    except Exception as e:
        logger.error(f"Error getting user stores: {str(e)}")
        return (
            jsonify({"success": False, "error": "Failed to retrieve user stores"}),
            500,
        )


@shopify_core_bp.route("/api/shopify/connection-status", methods=["GET"])
@require_auth
def get_shopify_connection_status():
    """Get Shopify connection status for the authenticated user"""
    try:
        user_id = request.user_id
        stores = document_store.get_user_stores(user_id) or []
        status = document_store.get_user_shopify_app_status(user_id) or {}

        uninstalled_at = status.get("shopify_app_uninstall_dt")
        recently_uninstalled = False
        if uninstalled_at:
            try:
                from datetime import datetime, timezone

                ts = (
                    uninstalled_at.replace("Z", "+00:00")
                    if isinstance(uninstalled_at, str)
                    else None
                )
                if ts:
                    t = datetime.fromisoformat(ts)
                    now = datetime.now(timezone.utc)
                    recently_uninstalled = (now - t).total_seconds() <= 600
            except Exception:
                recently_uninstalled = False

        return (
            jsonify(
                {
                    "success": True,
                    "connected": len(stores) > 0,
                    "storeCount": len(stores),
                    "storeUrls": [s.get("store_url") for s in stores],
                    "recentlyUninstalled": recently_uninstalled,
                    "uninstalledAt": uninstalled_at,
                    "shopify_app_installed": status.get("shopify_app_installed", False),
                    "shopify_app_install_dt": status.get("shopify_app_install_dt"),
                    "shopify_app_uninstall_dt": status.get("shopify_app_uninstall_dt"),
                }
            ),
            200,
        )

    except Exception as e:
        logger.error(f"Error getting Shopify connection status: {str(e)}")
        return (
            jsonify({"success": False, "error": "Failed to get connection status"}),
            500,
        )


@shopify_core_bp.route("/api/shopify/check-app-status", methods=["POST"])
def check_app_status():
    """Check if the app is installed for a given store"""
    try:
        data = request.get_json()
        if not data or not data.get("store_url"):
            return (
                jsonify(
                    {"success": False, "error": "store_url is required in request body"}
                ),
                400,
            )

        store_url = data.get("store_url")
        store = document_store.get_store_by_shop_url(store_url)
        print(store)

        if not store or store.get("archived", False):
            # Only report not installed; no user-based logic here
            return (
                jsonify({"status": True, "appInstalled": False, "redirectUrl": None}),
                200,
            )

        # Store is installed (not archived) - include masked owner email
        # Email is stored on the store item metadata
        owner_email = store.get("email", "Unknown")
        if isinstance(owner_email, str) and "@" in owner_email:
            name, domain = owner_email.split("@", 1)
            masked_email = f"{name[:3]}***@{domain}"
        else:
            masked_email = owner_email

        # Scenario B: Store is already installed elsewhere (attachedWith)
        status_ok = False
        redirect_url = None
        try:
            params = urlencode(
                {"guard": "STORE_CONNECTED_ELSEWHERE", "who": masked_email}
            )
            redirect_url = f"{os.getenv('FRONTEND_URL')}/connected-accounts?{params}"
        except Exception:
            redirect_url = None

        return (
            jsonify(
                {
                    "status": False,
                    "appInstalled": True,
                    "attachedWith": masked_email,
                    "redirectUrl": redirect_url,
                }
            ),
            200,
        )

    except Exception as e:
        return jsonify({"success": False, "error": str(e)}), 500


@shopify_core_bp.route("/api/shopify/store-insights", methods=["GET"])
@require_auth
def get_store_insights():
    """Get comprehensive store insights including products, orders, and sales"""
    try:
        # Get user ID from authenticated token
        user_id = request.user_id

        # Check if user has Shopify credentials
        shopify_credentials = document_store.get_shopify_credentials(user_id)
        if not shopify_credentials:
            return (
                jsonify(
                    {
                        "success": False,
                        "error": "No Shopify store connected. Please connect your store first.",
                    }
                ),
                400,
            )

        # Get store insights
        insights = shopify_utils.get_store_insights(user_id)

        return jsonify({"success": True, "insights": insights})

    except Exception as e:
        logger.error(f"Error in get_store_insights: {str(e)}")
        return jsonify({"success": False, "error": str(e)}), 500


# =============================================================================
# Product Routes
# =============================================================================


@shopify_core_bp.route("/api/shopify-products", methods=["GET"])
@require_auth
def get_shopify_products():
    """Get products from the user's Shopify store"""
    try:
        # Get user ID from authenticated token
        user_id = request.user_id

        # Check if user has Shopify credentials
        shopify_credentials = document_store.get_shopify_credentials(user_id)
        if not shopify_credentials:
            return (
                jsonify(
                    {
                        "success": False,
                        "error": "No Shopify store configured. Please connect your store first.",
                    }
                ),
                400,
            )

        # Use the actual Shopify utils to get products from the store
        try:
            products = shopify_utils.get_products(user_id, limit=50)
            logger.info(
                f"Retrieved {len(products)} products from Shopify store for user {user_id}"
            )

            return jsonify({"success": True, "products": products}), 200

        except Exception as shopify_error:
            logger.error(
                f"Error fetching products from Shopify for user {user_id}: {str(shopify_error)}"
            )
            return (
                jsonify(
                    {
                        "success": False,
                        "error": f"Failed to fetch products from Shopify: {str(shopify_error)}",
                    }
                ),
                500,
            )

    except Exception as e:
        logger.error(f"Error getting Shopify products: {str(e)}")
        return jsonify({"success": False, "error": str(e)}), 500


@shopify_core_bp.route("/api/shopify/collections-agent", methods=["POST"])
@require_shopify_auth
def run_shopify_collections_agent():
    """
    Build quality-first collection recommendations for multi-product stores.

    Request body (optional):
    - products: explicit catalog override for testing
    - collections: explicit collections override for testing
    """
    user_id = None
    try:
        user_id = request.user_id
        payload = request.get_json(silent=True) or {}

        # Allow payload overrides for deterministic testing.
        input_products = payload.get("products")
        input_collections = payload.get("collections")

        if isinstance(input_products, list):
            products = input_products
        else:
            # Fetch a larger page-size so we can properly create collections.
            products = shopify_utils.get_products(user_id, limit=250)

        if isinstance(input_collections, list):
            collections = input_collections
        else:
            collections = shopify_utils.get_collections_with_products(
                user_id=user_id,
                per_collection_product_limit=250,
            )

        if not products:
            return (
                jsonify(
                    {
                        "success": False,
                        "error": "No products found. Add products before running Collections Agent.",
                    }
                ),
                400,
            )

        result = run_collections_agent(
            products_raw=products,
            collections_raw=collections or [],
            user_id=user_id,
            target_cards=3,
        )
        return jsonify({"success": True, "collections_agent": result}), 200
    except Exception as e:
        logger.error(f"Error running collections agent for user {user_id}: {e}")
        return jsonify({"success": False, "error": str(e)}), 500


@shopify_core_bp.route("/api/get-shopify-product", methods=["GET"])
@require_auth
def get_shopify_product():
    """Get detailed information for a specific Shopify product"""
    try:
        # Get user ID from authenticated token
        user_id = request.user_id
        logger.info(f"User ID: {user_id}")

        # Get product ID from query parameters
        product_id = request.args.get("product_id")

        if not product_id:
            return jsonify({"success": False, "error": "Product ID is required"}), 400

        # Get product details using shopify_utils
        product_details = shopify_utils.get_product(product_id, user_id)

        return jsonify({"success": True, "product": product_details}), 200

    except Exception as e:
        logger.error(
            f"Error getting Shopify product {product_id} for user {user_id}: {str(e)}"
        )
        return jsonify({"success": False, "error": str(e)}), 500


@shopify_core_bp.route("/api/add-shopify-product", methods=["POST"])
@require_auth
def add_shopify_product():
    """Add a new product to Shopify store"""
    try:
        data = request.get_json()
        title = data.get("title", "")
        description = data.get("description", "")
        price = data.get("price", "")
        category = data.get("category", "")
        tags = data.get("tags", "")
        status = data.get("status", "draft")
        inventory_quantity = data.get("inventory_quantity", 0)
        images = data.get("images", [])

        if isinstance(description, list):
            description = "\n".join(description)

        if not title:
            return jsonify({"success": False, "error": "Title is required"}), 400

        # Get user ID from authenticated token
        user_id = request.user_id

        # Check if user has Shopify credentials
        shopify_credentials = document_store.get_shopify_credentials(user_id)
        if not shopify_credentials:
            return (
                jsonify(
                    {
                        "success": False,
                        "error": "No Shopify store configured. Please connect your store first.",
                    }
                ),
                400,
            )

        # Validate and format price
        try:
            # Convert price to float and back to string to ensure proper format
            price_float = float(price) if price else 0.0
            formatted_price = f"{price_float:.2f}"
        except (ValueError, TypeError):
            formatted_price = "0.00"
            logger.warning(f"Invalid price format '{price}', using default '0.00'")

        # Prepare product data for Shopify
        product_data = {
            "title": title,
            "body_html": description,
            "product_type": category if category else "General",
            "tags": tags if isinstance(tags, str) else ",".join(tags) if tags else "",
            "status": status,
            "price": formatted_price,
            "inventory_quantity": int(inventory_quantity) if inventory_quantity else 0,
            "inventory_management": "shopify",
        }

        # Log the product data for debugging
        logger.info(f"Prepared product data for Shopify: {product_data}")
        logger.info(f"Images received: {len(images) if images else 0}")

        # Process images (convert base64 to temp files)
        temp_files_to_cleanup = []
        if images and len(images) > 0:
            try:
                logger.info(f"Starting to process {len(images)} images")
                processed_images, temp_files = process_images(images)
                temp_files_to_cleanup = temp_files

                logger.info(f"Processed {len(processed_images)} images")
                logger.info(f"Temp files created: {temp_files}")

                product_data["images"] = processed_images  # Pass base64 images directly

                logger.info(f"Total images prepared: {len(product_data['images'])}")
            except Exception as e:
                logger.error(f"Error processing images: {str(e)}")
                logger.error(f"Exception type: {type(e)}")
                import traceback

                logger.error(f"Traceback: {traceback.format_exc()}")
                product_data["images"] = []
        else:
            logger.info("No images provided")

        # Create the product in Shopify
        try:
            logger.info(f"Creating product with data: {product_data}")
            logger.info(f"Product title: {product_data.get('title')}")
            logger.info(f"Product description: {product_data.get('body_html')}")
            logger.info(f"Product price: {product_data.get('price')}")
            logger.info(
                f"Product tags: {product_data.get('tags')} (type: {type(product_data.get('tags'))})"
            )

            new_product = shopify_utils.create_product(product_data, user_id)

            logger.info(
                f"Successfully created product {new_product.get('id')} in Shopify store for user {user_id}"
            )

            return (
                jsonify(
                    {
                        "success": True,
                        "message": "Product created successfully",
                        "product": new_product,
                    }
                ),
                200,
            )

        except Exception as shopify_error:
            logger.error(f"Error creating product in Shopify: {str(shopify_error)}")
            logger.error(f"Product data that caused error: {product_data}")
            logger.error(f"Error type: {type(shopify_error)}")
            logger.error(f"Error details: {shopify_error}")
            return (
                jsonify(
                    {
                        "success": False,
                        "error": f"Failed to create product in Shopify: {str(shopify_error)}",
                    }
                ),
                500,
            )
        finally:
            # Clean up temporary files
            for temp_file in temp_files_to_cleanup:
                try:
                    os.unlink(temp_file)
                    logger.info(f"Cleaned up temp file: {temp_file}")
                except Exception as e:
                    logger.error(f"Error cleaning up temp file {temp_file}: {str(e)}")

    except Exception as e:
        logger.error(f"Error creating Shopify product: {str(e)}")
        return jsonify({"success": False, "error": str(e)}), 500


@shopify_core_bp.route("/api/update-shopify-product", methods=["PUT"])
@require_auth
def update_shopify_product():
    """Update a product in Shopify store"""
    try:
        data = request.get_json()
        product_id = data.get("product_id")
        title = data.get("title")
        description = data.get("description")
        price = data.get("price")
        inventory_quantity = data.get("inventory_quantity")
        status = data.get("status")
        category = data.get("category")
        tags = data.get("tags")
        images = data.get("images")

        if not product_id:
            return jsonify({"success": False, "error": "Product ID is required"}), 400

        # Get user ID from authenticated token
        user_id = request.user_id

        # Check if user has Shopify credentials
        shopify_credentials = document_store.get_shopify_credentials(user_id)
        if not shopify_credentials:
            return (
                jsonify(
                    {
                        "success": False,
                        "error": "No Shopify store configured. Please connect your store first.",
                    }
                ),
                400,
            )

        # Update product using Shopify utils
        try:
            # Prepare product data for update
            product_data = {
                "id": product_id,
                "title": title,
                "body_html": description,
                "status": status,
                "product_type": category,
                "tags": (
                    tags if isinstance(tags, str) else ",".join(tags) if tags else ""
                ),
                "variants": [
                    {
                        "price": price,
                        "inventory_quantity": (
                            int(inventory_quantity) if inventory_quantity else 0
                        ),
                    }
                ],
            }

            # Process images if provided
            temp_files_to_cleanup = []
            logger.info(f"Images received for update: {len(images) if images else 0}")
            if images and len(images) > 0:
                try:
                    logger.info(f"Starting to process {len(images)} images for update")
                    logger.info(f"First image type: {type(images[0])}")
                    logger.info(
                        f"First image preview: {str(images[0])[:100] if isinstance(images[0], str) else 'Not a string'}"
                    )

                    processed_images, temp_files = process_images(images)
                    temp_files_to_cleanup = temp_files

                    logger.info(f"Processed {len(processed_images)} images for update")
                    product_data["images"] = processed_images

                except Exception as image_error:
                    logger.error(
                        f"Error processing images for update: {str(image_error)}"
                    )
                    # Continue without images if processing fails
                    product_data["images"] = []
            else:
                logger.info("No images provided for update")

            # Update the product in Shopify
            updated_product = shopify_utils.update_product(product_data, user_id)

            # Clean up temporary files
            for temp_file in temp_files_to_cleanup:
                try:
                    if os.path.exists(temp_file):
                        os.remove(temp_file)
                        logger.info(f"Cleaned up temp file: {temp_file}")
                except Exception as cleanup_error:
                    logger.warning(
                        f"Failed to cleanup temp file {temp_file}: {str(cleanup_error)}"
                    )

            logger.info(f"Successfully updated product {product_id} in Shopify store")

            return (
                jsonify(
                    {
                        "success": True,
                        "message": "Product updated successfully",
                        "product": updated_product,
                    }
                ),
                200,
            )

        except Exception as shopify_error:
            logger.error(f"Error updating product in Shopify: {str(shopify_error)}")
            return (
                jsonify(
                    {
                        "success": False,
                        "error": f"Failed to update product in Shopify: {str(shopify_error)}",
                    }
                ),
                500,
            )

    except Exception as e:
        logger.error(f"Error updating Shopify product: {str(e)}")
        return jsonify({"success": False, "error": str(e)}), 500


@shopify_core_bp.route("/api/delete-shopify-product", methods=["DELETE"])
@require_auth
def delete_shopify_product():
    """Delete a product from Shopify store"""
    try:
        data = request.get_json()
        product_id = data.get("product_id")

        if not product_id:
            return jsonify({"success": False, "error": "Product ID is required"}), 400

        # Get user ID from authenticated token
        user_id = request.user_id

        # Check if user has Shopify credentials
        shopify_credentials = document_store.get_shopify_credentials(user_id)
        if not shopify_credentials:
            return (
                jsonify(
                    {
                        "success": False,
                        "error": "No Shopify store configured. Please connect your store first.",
                    }
                ),
                400,
            )

        # Delete product using Shopify utils
        try:
            # Delete the product in Shopify
            shopify_utils.delete_product(product_id, user_id)

            logger.info(
                f"Successfully deleted product {product_id} from Shopify store for user {user_id}"
            )

            return (
                jsonify({"success": True, "message": "Product deleted successfully"}),
                200,
            )

        except Exception as shopify_error:
            logger.error(f"Error deleting product from Shopify: {str(shopify_error)}")
            return (
                jsonify(
                    {
                        "success": False,
                        "error": f"Failed to delete product from Shopify: {str(shopify_error)}",
                    }
                ),
                500,
            )

    except Exception as e:
        logger.error(f"Error deleting Shopify product: {str(e)}")
        return jsonify({"success": False, "error": str(e)}), 500




register_publisher(shopify_core_bp)

@shopify_core_bp.route("/api/restore-original-content", methods=["POST"])
@require_shopify_auth
def restore_original_content():
    """
    Restore a Shopify product back to the original content snapshot stored on a generated page.

    Expected input (JSON):
    - page_id (or pageId): generated page id
    """
    try:
        user_id = request.user_id
        data = request.get_json() or {}

        page_id = data.get("page_id") or data.get("pageId")
        if not page_id:
            return jsonify({"success": False, "error": "page_id is required"}), 400

        generated_page = document_store.get_generated_page_by_id(str(page_id))

        if not isinstance(generated_page, dict) or generated_page.get("user_id") != user_id:
            return jsonify({"success": False, "error": "Generated page not found"}), 404

        original_content = generated_page.get("original_content")
        if not isinstance(original_content, dict) or not original_content:
            return (
                jsonify(
                    {
                        "success": False,
                        "error": "original_content not found on generated page",
                    }
                ),
                400,
            )

        product_id = (
            original_content.get("product_id")
            or generated_page.get("product_id")
            or generated_page.get("new_product_id")
        )
        if not product_id:
            return (
                jsonify(
                    {
                        "success": False,
                        "error": "Product ID not found to restore",
                    }
                ),
                400,
            )

        restore_report = {
            "product_id": str(product_id),
            "restored_at": datetime.now(timezone.utc).isoformat(),
            "steps": {},
        }

        # 1) Restore product title + description (prefer raw HTML if present)
        try:
            title = original_content.get("title")
            description_html = original_content.get("description_html")
            description_fallback = original_content.get("description")
            description_to_set = (
                description_html
                if isinstance(description_html, str) and description_html.strip()
                else description_fallback
            )

            update_payload = {"id": str(product_id)}
            if title is not None:
                update_payload["title"] = title
            if description_to_set is not None:
                update_payload["body_html"] = description_to_set

            if len(update_payload.keys()) > 1:
                updated = shopify_utils.update_product(update_payload, user_id)
                restore_report["steps"]["product_update"] = {
                    "success": True,
                    "updated": updated,
                }
            else:
                restore_report["steps"]["product_update"] = {
                    "success": True,
                    "skipped": True,
                    "reason": "No title/description present in original_content",
                }
        except Exception as product_update_error:
            restore_report["steps"]["product_update"] = {
                "success": False,
                "error": str(product_update_error),
            }

        # 2) Restore product template assignment (templateSuffix)
        try:
            template_suffix = original_content.get("template_suffix")
            template_result = shopify_utils.set_product_template_suffix(
                product_id=str(product_id),
                template_suffix=template_suffix,
                user_id=user_id,
            )
            restore_report["steps"]["template_suffix"] = template_result
        except Exception as template_error:
            restore_report["steps"]["template_suffix"] = {
                "success": False,
                "error": str(template_error),
            }

        # 3) Restore product images (replace current images with original URLs if available)
        try:
            images_inputs = []
            images_meta = original_content.get("images_meta")
            if isinstance(images_meta, list) and images_meta:
                for img in images_meta:
                    if not isinstance(img, dict):
                        continue
                    url = img.get("url")
                    if not isinstance(url, str) or not (
                        url.startswith("http://") or url.startswith("https://")
                    ):
                        continue
                    alt = img.get("alt") or img.get("alt_text") or ""
                    images_inputs.append({"url": url, "alt": alt})
            else:
                for url in original_content.get("images") or []:
                    if not isinstance(url, str) or not (
                        url.startswith("http://") or url.startswith("https://")
                    ):
                        continue
                    images_inputs.append({"url": url, "alt": ""})

            print("images_inputs", images_inputs)
            if images_inputs:
                # Delete existing images (GraphQL media delete, then REST fallback)
                should_fallback_to_rest = True
                existing_media_ids = shopify_utils.get_product_media_image_ids(
                    str(product_id), user_id, first=100
                )
                if existing_media_ids:
                    delete_media_result = shopify_utils.delete_product_media(
                        str(product_id), existing_media_ids, user_id
                    )
                    deleted_count = int(delete_media_result.get("deleted_count") or 0)
                    errors = (
                        delete_media_result.get("errors")
                        or delete_media_result.get("error")
                        or []
                    )
                    if deleted_count > 0:
                        should_fallback_to_rest = False
                    else:
                        # If media IDs "do not exist", treat as no-op and fall back to REST.
                        if "do not exist" not in str(errors):
                            logger.warning(
                                f"⚠️ GraphQL media delete had issues; falling back to REST. Error={errors}"
                            )

                rest_delete_result = None
                if should_fallback_to_rest:
                    rest_delete_result = shopify_utils.delete_all_product_images(
                        str(product_id), user_id
                    )

                print("creating media for product images_inputs", images_inputs)
                add_result = shopify_utils.create_media_images_for_product(
                    str(product_id), images_inputs, user_id
                )

                restore_report["steps"]["images"] = {
                    "success": bool(add_result.get("success")),
                    "deleted_media_ids_count": len(existing_media_ids or []),
                    "rest_fallback": bool(should_fallback_to_rest),
                    "rest_delete_result": rest_delete_result,
                    "added": add_result,
                }
            else:
                restore_report["steps"]["images"] = {
                    "success": True,
                    "skipped": True,
                    "reason": "No original image URLs found to restore",
                }

        except Exception as images_error:
            restore_report["steps"]["images"] = {
                "success": False,
                "error": str(images_error),
            }

        # Store a lightweight restore marker on the generated page
        try:
            document_store.update_generated_page(
                page_id=str(page_id),
                last_restore={
                    "restored_at": restore_report["restored_at"],
                    "product_id": str(product_id),
                },
            )
        except Exception:
            # Don't fail the restore if bookkeeping fails
            pass

        # Optional: return a preview URL (based on stored theme_id + template_suffix)
        preview_url = None
        try:
            theme_id = original_content.get("theme_id")
            preview_url = shopify_utils.get_product_preview_url(
                product_id=str(product_id),
                user_id=user_id,
                theme_id=str(theme_id) if theme_id else None,
            )
        except Exception:
            preview_url = None

        overall_success = all(
            bool(step.get("success", False))
            for step in (
                restore_report["steps"].get("product_update", {}),
                restore_report["steps"].get("template_suffix", {}),
                restore_report["steps"].get("images", {}),
            )
            if isinstance(step, dict) and step
        )

        # After a successful restore, disable this generated page
        # (so it won't be treated as an active/enabled generated variant anymore).
        if overall_success:
            try:
                document_store.update_generated_page(
                    page_id=str(page_id),
                    is_enabled=False,
                )
            except Exception:
                # Don't fail the restore if bookkeeping fails
                pass

        return (
            jsonify(
                {
                    "success": overall_success,
                    "message": (
                        "Restore completed"
                        if overall_success
                        else "Restore completed with issues"
                    ),
                    "page_id": str(page_id),
                    "product_id": str(product_id),
                    "preview_url": preview_url,
                    "restore_report": restore_report,
                }
            ),
            200 if overall_success else 207,
        )

    except Exception as e:
        err_msg = str(e)
        logger.error(f"Error in restore-original-content: {err_msg}")
        return jsonify({"success": False, "error": err_msg}), 500

@shopify_core_bp.route("/api/generate-preview-link", methods=["GET"])
@require_shopify_auth
def generate_preview_link():
    """
    Generate a preview link for a generated page.

    This route retrieves a generated page from the database, gets the product ID
    and theme ID, then generates a Shopify admin theme editor preview link.

    Expected input:
    - page_id: The ID of the generated page (from query params)

    Returns:
    - preview_link: The Shopify admin theme editor URL for previewing the page
    """
    try:
        user_id = request.user_id

        # Get page_id from query params
        page_id = request.args.get("page_id")

        if not page_id:
            return jsonify({"success": False, "error": "page_id is required"}), 400

        # Get generated page from database
        generated_page = document_store.get_generated_page_by_id(page_id)
        if not generated_page:
            return jsonify({"success": False, "error": "Generated page not found"}), 404
        if generated_page.get("user_id") != user_id:
            return jsonify({"success": False, "error": "Generated page not found"}), 404
        if generated_page.get("generation_type") == "store":
            link = editor_link(user_id)
        else:
            from .publisher import _product_id
            product_id = _product_id(generated_page, {})
            if not product_id:
                return jsonify({"success": False, "error": "Product ID not found"}), 400
            link = editor_link(user_id, shopify_utils.get_product(str(product_id), user_id))
        return jsonify({"success": True, "preview_link": link})
    except Exception as e:
        logger.exception("Error generating editor link")
        return jsonify({"success": False, "error": str(e)}), 500


@shopify_core_bp.route("/api/theme-upload-status", methods=["GET"])
@require_auth
def get_store_status():
    """
    Get store status including template uploads, product pages, and subscription plan.

    Purpose:
    - Check if user has templates uploaded (has uploaded_template entries)
    - Return product pages information
    - Return subscription plan and limits
    - Provide template metadata for display

    Upload metadata describes legacy installs only; new publishes prepare app block content.
    The endpoint URL is kept for backward compatibility with frontend.
    """
    try:
        user_id = request.user_id

        # Get store status from database (template uploads, product pages, plan info)
        status_data = document_store.get_store_status(user_id)

        # Get user plan to determine max pages
        from ....constants.plans import (
            DEFAULT_PLAN,
            get_max_pages_for_plan,
            get_plan_name,
        )

        user_plan = status_data.get("subscription_plan", DEFAULT_PLAN)

        # Get product pages from status_data
        product_pages = status_data.get("product_pages", [])
        product_pages_count = status_data.get("product_pages_count", len(product_pages))

        # Get uploaded_template and template_metadata
        uploaded_template = status_data.get("uploaded_template", {})
        if not isinstance(uploaded_template, dict):
            uploaded_template = {}
        template_metadata = status_data.get("template_metadata", [])
        if not isinstance(template_metadata, list):
            template_metadata = []

        # Determine if templates have been uploaded (for backward compatibility)
        # A user has "uploaded" if they have at least one category in uploaded_template
        has_templates_uploaded = len(uploaded_template) > 0

        # Get the most recent template upload for theme_metadata (backward compatibility)
        # Convert uploaded_template to old theme_metadata format if needed
        theme_metadata = None
        if uploaded_template:
            # Get the most recent category upload
            latest_category = None
            latest_timestamp = None
            for category, info in uploaded_template.items():
                if isinstance(info, dict):
                    uploaded_at = info.get("uploaded_at")
                    if uploaded_at and (
                        not latest_timestamp or uploaded_at > latest_timestamp
                    ):
                        latest_timestamp = uploaded_at
                        latest_category = category

            if latest_category:
                theme_metadata = {
                    "category": latest_category,
                    "uploaded_at": latest_timestamp,
                }

        return (
            jsonify(
                {
                    "success": True,
                    "has_store": status_data.get("has_store", False),
                    # Backward compatibility fields
                    "theme_uploaded": has_templates_uploaded,  # True if templates have been uploaded
                    "theme_metadata": theme_metadata,  # Most recent template upload info
                    # New fields
                    "template_metadata": template_metadata,  # All template uploads
                    # Product pages and plan info
                    "subscription_plan": user_plan,
                    "max_pages": get_max_pages_for_plan(user_plan),
                    "plan_name": get_plan_name(user_plan),
                    "product_pages": product_pages,
                    "product_pages_count": product_pages_count,
                }
            ),
            200,
        )

    except Exception as e:
        logger.error(f"Error getting store status: {str(e)}")
        return jsonify({"success": False, "error": str(e)}), 500


@shopify_core_bp.route("/api/shopify/check-coupon-access", methods=["GET"])
@require_shopify_auth
def check_coupon_access():
    """
    Check if the user has access to a specific coupon code
    Query parameter: coupon_code
    """
    try:
        # Get coupon_code from query parameters
        coupon_code = request.args.get("coupon_code")

        if not coupon_code:
            return (
                jsonify(
                    {
                        "success": False,
                        "error": "coupon_code query parameter is required",
                    }
                ),
                400,
            )

        # Get shop domain from request (set by require_shopify_auth)
        shop_domain = (
            request.user_id
        )  # This is the shop domain when using require_shopify_auth

        # Find the store to get the actual user_id (Cognito ID)
        store = document_store.get_shop_details(shop_domain)
        if not store:
            return (
                jsonify(
                    {
                        "success": False,
                        "error": "Store not found. Please connect your Shopify store first.",
                    }
                ),
                404,
            )
        # Get public coupons
        public_coupons = document_store.get_public_copouns()
        print("public_coupons", public_coupons)
        public_coupons_codes = [coupon.get("code") for coupon in public_coupons]
        print("public_coupons_codes", public_coupons_codes)
        # Get allowed coupons from the store
        allowed_coupons = store.get("allowed_coupons", [])
        print("allowed_coupons", allowed_coupons)
        # Check if the coupon_code is in the allowed_coupons list
        has_access = (
            coupon_code in allowed_coupons or coupon_code in public_coupons_codes
        )
        print("has_access", has_access)
        # Optionally verify the coupon exists in the coupons table
        coupon_exists = False
        coupon_details = None
        if has_access:
            coupon_details = document_store.get_coupon_by_code(coupon_code)
            coupon_exists = coupon_details is not None

        return jsonify(
            {
                "success": True,
                "coupon_code": coupon_code,
                "has_access": has_access,
                "coupon_exists": coupon_exists,
                "coupon_details": coupon_details if coupon_details else None,
            }
        )

    except Exception as e:
        logger.error(f"Error checking coupon access: {str(e)}")
        return jsonify({"success": False, "error": str(e)}), 500
