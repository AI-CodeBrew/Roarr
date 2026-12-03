import { authenticate } from "../shopify.server";

import { parseThemeJson, readThemeFiles, roarrBlockHandle, themeStatusLoader } from "../lib/adminThemeStatus.server";

const APP_BLOCKS = [
  { handle: "buy-now-button", name: "Buy Now Button" },
  { handle: "product-details", name: "Product Details" },
  { handle: "frequently-bought", name: "Frequently Bought Together" },
  { handle: "bundle", name: "Roarr Bundler" },
  { handle: "comparison-table", name: "Comparison Table" },
  { handle: "bento-grid", name: "Bento Grid (5 Panels)" },
  { handle: "accordion", name: "Accordion" },
  { handle: "image-with-text", name: "Image with Text" },
  { handle: "four-blocks", name: "Four Blocks" },
  { handle: "circular-feature-ring", name: "Circular Feature Ring" },
  { handle: "before-after", name: "Before/After" },
  { handle: "delivery-estimator", name: "Delivery Estimator" },
  { handle: "heading-subheading", name: "Heading Subheading" },
  { handle: "impact-stat", name: "Impact Stats" },
  { handle: "faq", name: "FAQ" },
  { handle: "loved-by-everyone", name: "Loved by Everyone" },
];

const APP_BLOCK_HANDLES = new Set(APP_BLOCKS.map((block) => block.handle));

function collectEnabledHandles(nodes, output) {
  for (const node of Object.values(nodes || {})) {
    if (!node || node.disabled === true) continue;
    const handle = roarrBlockHandle(node.type);
    if (APP_BLOCK_HANDLES.has(handle)) output.push(handle);
    collectEnabledHandles(node.blocks, output);
  }
}

function buildPayload(enabledInstances) {
  const countsByHandle = enabledInstances.reduce((acc, handle) => {
    acc[handle] = (acc[handle] || 0) + 1;
    return acc;
  }, {});

  const blocks = APP_BLOCKS.map((block) => ({
    ...block,
    count: countsByHandle[block.handle] || 0,
    enabled: Boolean(countsByHandle[block.handle]),
  }));

  return {
    enabledCount: enabledInstances.length,
    enabledBlockTypes: blocks.filter((block) => block.enabled).length,
    blocks,
  };
}

export const loader = themeStatusLoader(request => authenticate.admin(request), async (admin, themeId) => {
  const instances = [];
  for await (const { value } of readThemeFiles(admin, themeId, ["templates/*.json", "sections/*.json"])) {
    collectEnabledHandles(parseThemeJson(value).sections, instances);
  }
  return buildPayload(instances);
});
