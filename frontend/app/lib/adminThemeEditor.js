// shop must come from the authenticated admin session, not a query parameter.
export function themeEditorUrl(shop, clientId, { embed = false, block } = {}) {
  if (!shop) return null;
  const url = new URL(`https://${shop}/admin/themes/current/editor`);
  url.searchParams.set("template", "product");
  if (embed) {
    url.searchParams.set("context", "apps");
    if (clientId) url.searchParams.set("activateAppId", `${clientId}/app-embed`);
  } else if (block && clientId) {
    url.searchParams.set("addAppBlockId", `${clientId}/${block}`);
    url.searchParams.set("target", "mainSection");
  }
  return url.href;
}
