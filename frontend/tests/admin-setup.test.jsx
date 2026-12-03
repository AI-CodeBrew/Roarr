import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { authenticate } from "../app/shopify.server";
import { loader as embedStatus } from "../app/routes/_app.api.app-embed-status";
import { loader as blockStatus } from "../app/routes/_app.api.app-blocks-status";
import { action } from "../app/routes/_app.api.enable-app-embed";
import { loader as appLoader } from "../app/routes/_app";
import { loader as setupPage } from "../app/routes/_app.add-to-theme";
import { themeEditorUrl } from "../app/lib/adminThemeEditor";
import { setupProgress } from "../app/lib/adminSetupProgress";
import { checkBlocks, checkEmbed } from "../app/lib/adminThemeChecks";
import DashboardHero from "../app/routes/root.dashboard/DashboardHero";
import { AppBlocksDialog, AppEmbedDialog } from "../app/routes/root.dashboard/DashboardDialogs";

vi.mock("../app/shopify.server", () => ({ authenticate: { admin: vi.fn() } }));
vi.mock("../app/components/onboarding/Onboarding", () => ({ default: () => null }));
vi.mock("@shopify/polaris", () => ({ Modal: ({ children }) => children }));
const header = "\uFEFF/*\n * IMPORTANT: This file is auto-generated.\n */\n";
const type = (handle, app = "roarr", uid = "01a1603e-9aab-7970-8b2b-ce92b2515051") =>
  `shopify://apps/${app}/blocks/${handle}/${uid}`;
const generated = data => header + JSON.stringify(data);
const settings = blocks => generated({ current: { blocks, note: "/* literal */ https://example.com" } });
const get = (loader, query = "?refresh=1") => loader({ request: new Request(`https://admin.example/setup${query}`) });
let graphql;
let filesQuery;
let shopCounter = 0;
const asset = (value, filename = "config/settings_data.json", next = null) => Response.json({ data: {
  theme: { files: { nodes: [{ filename, body: { content: value } }], pageInfo: { hasNextPage: !!next, endCursor: next }, userErrors: [] } },
} });

beforeEach(() => {
  filesQuery = vi.fn();
  graphql = vi.fn(async (query, options) => query.includes("SetupThemeFiles") ? filesQuery(options)
    : Response.json({ data: { themes: { nodes: [{ id: "gid://shopify/OnlineStoreTheme/123" }] } } }));
  authenticate.admin.mockResolvedValue({
    admin: { graphql },
    session: { shop: `test-${++shopCounter}.myshopify.com`, accessToken: "test-token" },
  });
  vi.stubGlobal("fetch", vi.fn());
});
afterEach(() => vi.unstubAllGlobals());

it.each(["", "?shop=different.myshopify.com"])("uses the authenticated shop for editor links regardless of URL %s", async query => {
  const data = await get(appLoader, query);
  expect(data.shop).toBe(`test-${shopCounter}.myshopify.com`);
  const embed = new URL(themeEditorUrl(data.shop, "public-key", { embed: true }));
  expect(embed.hostname).toBe(data.shop);
  expect(embed.pathname).toBe("/admin/themes/current/editor");
  expect(Object.fromEntries(embed.searchParams)).toEqual({ context: "apps", template: "product", activateAppId: "public-key/app-embed" });
  const block = new URL(themeEditorUrl(data.shop, "public-key", { block: "product-details" }));
  expect(Object.fromEntries(block.searchParams)).toEqual({ template: "product", addAppBlockId: "public-key/product-details", target: "mainSection" });
});

it.each([
  ["Roarr", settings({ anyKey: { type: type("app-embed") } }), true],
  ["current UID", settings({ anyKey: { type: type("app-embed", "renamed", "ebeb9ed5-e2fc-0ad9-8966-9355b098d7be00af701c") } }), true],
  ["different app", settings({ anyKey: { type: type("app-embed", "some-other-app", "other-id") } }), false],
  ["disabled", settings({ anyKey: { type: type("app-embed"), disabled: true } }), false],
  ["not installed", generated({ current: {} }), false],
  ["legacy preset", generated({ current: "Default", presets: { Default: { blocks: { roarr: { type: type("app-embed") } } } } }), true],
])("reads %s embed from generated settings", async (_, value, enabled) => {
  filesQuery.mockResolvedValueOnce(asset(value));
  const res = await get(embedStatus);
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ success: true, enabled });
  expect(filesQuery).toHaveBeenCalledWith({ variables: { themeId: "gid://shopify/OnlineStoreTheme/123", filenames: ["config/settings_data.json"], after: null } });
});

it.each([
  ["denied", () => new Response(null, { status: 403 })],
  ["malformed", () => asset("/* generated */ {broken")],
  ["missing current", () => asset("{}")],
  ["missing body", () => Response.json({})],
])("returns unknown after %s settings read and retries without a stale negative", async (_, failure) => {
  filesQuery.mockResolvedValueOnce(failure()).mockResolvedValueOnce(asset(settings({})));
  const first = await get(embedStatus);
  expect(first.ok).toBe(false);
  expect(await first.json()).not.toHaveProperty("enabled");
  expect(await (await get(embedStatus, "")).json()).toEqual({ success: true, enabled: false });
});

it.each([embedStatus, blockStatus])("reports missing main theme as unavailable", async loader => {
  graphql.mockResolvedValueOnce(Response.json({ data: { themes: { nodes: [] } } }));
  const res = await get(loader);
  expect(res.ok).toBe(false);
  expect(await res.json()).toMatchObject({ success: false });
  expect(fetch).not.toHaveBeenCalled();
});

it("distinguishes no live theme from lookup failure on the setup page", async () => {
  graphql.mockResolvedValueOnce(Response.json({ data: { themes: { nodes: [] } } }));
  expect((await get(setupPage)).error).toBe("NO_THEME");
  graphql.mockResolvedValueOnce(Response.json({ errors: [{ message: "Denied" }] }));
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    expect((await get(setupPage)).error).toBe("FETCH_ERROR");
  } finally { log.mockRestore(); }
});

it("rechecks saved embed changes through the cache", async () => {
  filesQuery.mockResolvedValueOnce(asset(settings({}))).mockResolvedValueOnce(asset(settings({ saved: { type: type("app-embed") } })));
  expect((await (await get(embedStatus, "")).json()).enabled).toBe(false);
  expect((await (await get(embedStatus, "")).json()).enabled).toBe(false);
  expect(filesQuery).toHaveBeenCalledTimes(1);
  expect((await (await get(embedStatus)).json()).enabled).toBe(true);
});

it("counts enabled block instances in generated JSON, excluding unrelated apps, settings and disabled parents", async () => {
  filesQuery.mockResolvedValueOnce(asset(generated({ sections: {
      product: { blocks: {
        first: { type: type("product-details") },
        other: { type: type("faq", "other", "other-id") },
      }, settings: { arbitrary: { type: type("faq") } } },
      hidden: { disabled: true, blocks: { one: { type: type("faq") } } },
    } }), "templates/product.json", "next-page"))
    .mockResolvedValueOnce(asset(generated({ sections: { nested: { blocks: { second: { type: type("product-details") } } } } }), "sections/header-group.json"));
  const result = await (await get(blockStatus)).json();
  expect(result).toMatchObject({ success: true, enabledCount: 2, enabledBlockTypes: 1 });
  expect(result.blocks.find(b => b.handle === "product-details").count).toBe(2);
  expect(filesQuery.mock.calls[1][0].variables).toMatchObject({ filenames: ["templates/*.json", "sections/*.json"], after: "next-page" });
});

it("does not present a partial block scan as a successful zero count", async () => {
  filesQuery.mockResolvedValueOnce(asset("bad json", "sections/header-group.json"));
  const res = await get(blockStatus);
  expect(res.ok).toBe(false);
  expect(await res.json()).not.toHaveProperty("enabledCount");
});

it("rejects mid-scan Shopify file errors and retries instead of serving a partial count", async () => {
  const first = () => asset(generated({ sections: { main: { blocks: { one: { type: type("faq") } } } } }), "templates/index.json", "next-page");
  filesQuery.mockResolvedValueOnce(first()).mockResolvedValueOnce(Response.json({
    data: { theme: { files: { nodes: [], pageInfo: { hasNextPage: false }, userErrors: [{ code: "ERROR" }] } } },
  }));
  expect((await get(blockStatus)).ok).toBe(false);
  filesQuery.mockResolvedValueOnce(first()).mockResolvedValueOnce(asset(generated({ sections: {} }), "sections/header-group.json"));
  expect((await (await get(blockStatus, "")).json()).enabledCount).toBe(1);
});

it("does not write theme settings through the old enable endpoint", async () => {
  const res = await action({ request: new Request("https://admin.example/enable", { method: "POST" }) });
  expect(res.ok).toBe(false);
  expect(graphql).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
});

it.each([
  ["on", "Enabled in your live theme"], ["off", "Turn on Roarr Theme Extension"],
  ["checking", "Checking your theme"], ["unavailable", "Couldn’t verify"],
])("renders the %s embed dialog state", (state, text) => {
  const html = renderToStaticMarkup(<AppEmbedDialog open state={state} />);
  expect(html).toContain(text);
  if (state !== "off") expect(html).not.toContain("Turn on Roarr Theme Extension");
});

it("does not render a setup count, disabled CTA, or an empty block count on status failure", () => {
  const hero = renderToStaticMarkup(<DashboardHero setup={{ state: "unavailable", total: 2, completed: 1 }}
    embed={{ variant: "unknown", label: "Unavailable" }} />);
  expect(hero).toContain("Setup status unavailable");
  expect(hero).not.toMatch(/Finish setup|1\/2|1 of 2|Turn on/);
  const dialog = renderToStaticMarkup(<AppBlocksDialog open status={{ success: false }} />);
  expect(dialog).toContain("App block status unavailable");
  expect(dialog).not.toMatch(/of 0 blocks|automatically/);
});

it.each([
  [{ embedState: "on", pagesLoaded: true, hasPages: true }, "complete"],
  [{ embedState: "off", pagesLoaded: true, hasPages: true }, "incomplete"],
  [{ embedState: "on", pagesLoaded: true, hasPages: false, cachedHasPages: true }, "incomplete"],
  [{ embedState: "on", cachedHasPages: true }, "complete"],
  [{ embedState: "on", hasPages: false, cachedHasPages: null }, "checking"],
  [{ embedState: "checking", pagesLoaded: true }, "checking"],
  [{ embedState: "unavailable", pagesLoaded: true, hasPages: true }, "unavailable"],
  [{ embedState: "on", cachedHasPages: true, pagesError: "Denied" }, "unavailable"],
])("distinguishes setup progress for %o", (inputs, state) => {
  expect(setupProgress(inputs).state).toBe(state);
});

it.each([
  [new Response("<html>sign in</html>"), "unavailable"],
  [Response.json({ success: true, enabled: false }, { status: 503 }), "unavailable"],
  [Response.json({ success: false, enabled: false }), "unavailable"],
  [Response.json({ success: true, enabled: "false" }), "unavailable"],
  [Response.json({ success: true, enabled: false }), "off"],
  [Response.json({ success: true, enabled: true }), "on"],
])("renders the real fetch-to-dialog outcome for %s", async (response, expected) => {
  fetch.mockResolvedValueOnce(response);
  const state = await checkEmbed(true);
  expect(state).toBe(expected);
  expect(fetch).toHaveBeenCalledWith("/api/app-embed-status?refresh=1", { cache: "no-store" });
  const dialog = renderToStaticMarkup(<AppEmbedDialog open state={state} />);
  expect(dialog.includes("Turn on Roarr Theme Extension")).toBe(state === "off");
});

it("keeps client-side network failure distinct from a verified zero", async () => {
  fetch.mockRejectedValueOnce(new Error("offline"));
  expect(await checkBlocks()).toEqual({ success: false });
  fetch.mockResolvedValueOnce(Response.json({ success: true, enabledCount: 0, blocks: [] }));
  expect(await checkBlocks()).toMatchObject({ success: true, enabledCount: 0 });
});
