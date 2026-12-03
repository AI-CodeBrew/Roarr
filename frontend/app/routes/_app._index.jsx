import { boundary } from "@shopify/shopify-app-react-router/server";
import { useCallback, useEffect, useRef, useState } from "react";
import { useRouteLoaderData } from "react-router";
import DashboardBuildFlows from "./root.dashboard/DashboardBuildFlows.jsx";
import DashboardHero from "./root.dashboard/DashboardHero.jsx";
import { usePages } from "../lib/PagesContext";
import { AppBlocksDialog, AppEmbedDialog } from "./root.dashboard/DashboardDialogs.jsx";
import { themeEditorUrl } from "../lib/adminThemeEditor";
import { setupProgress } from "../lib/adminSetupProgress";
import { checkBlocks, checkEmbed } from "../lib/adminThemeChecks";

/** Last known "has generated pages" answer, so the setup pill is right on the first paint. */
const SETUP_PAGES_CACHE_KEY = "roarr:hasGeneratedPages";

export default function Index() {
  const { shop: sessionShop, apiKey: shopifyClientId } = useRouteLoaderData("routes/_app");
  const { storeDetails, pages, pagesLoaded, error: pagesError, refreshPages } = usePages();
  const [appBlocksStatus, setAppBlocksStatus] = useState(null);
  const [embedState, setEmbedState] = useState("checking");
  const [appBlocksModalOpen, setAppBlocksModalOpen] = useState(false);
  const [appEmbedModalOpen, setAppEmbedModalOpen] = useState(false);
  const [enableEmbedError, setEnableEmbedError] = useState(null);
  const storeName =
    storeDetails?.name ||
    storeDetails?.shop_name ||
    storeDetails?.shopName ||
    storeDetails?.domain ||
    null;
  const pageCount = Array.isArray(pages) ? pages.length : 0;
  const latestBlocks = useRef(0);
  const latestEmbed = useRef(0);

  const fetchAppBlocksStatus = useCallback(async ({ force = false } = {}) => {
    const seq = ++latestBlocks.current;
    const data = await checkBlocks(force);
    if (seq === latestBlocks.current) setAppBlocksStatus(data);
  }, []);

  const fetchEmbedStatus = useCallback(async ({ force = false } = {}) => {
    const seq = ++latestEmbed.current;
    const state = await checkEmbed(force);
    if (seq === latestEmbed.current) setEmbedState(state);
  }, []);

  useEffect(() => {
    fetchAppBlocksStatus();
    fetchEmbedStatus();
  }, [fetchAppBlocksStatus, fetchEmbedStatus]);

  // Set when the theme editor is opened in another tab. Coming back to this tab then skips the
  // 60-second app-blocks cache, so what the merchant just saved in the editor shows right away.
  const themeEditorOpenedRef = useRef(false);

  useEffect(() => {
    function onVisibilityChange() {
      if (document.visibilityState !== "visible") return;
      const force = themeEditorOpenedRef.current;
      themeEditorOpenedRef.current = false;
      fetchAppBlocksStatus({ force });
      fetchEmbedStatus({ force });
    }
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => document.removeEventListener("visibilitychange", onVisibilityChange);
  }, [fetchAppBlocksStatus, fetchEmbedStatus]);

  const recheckAppBlocks = useCallback(() => {
    setAppBlocksStatus(null);
    setEmbedState("checking");
    void fetchAppBlocksStatus({ force: true });
    void fetchEmbedStatus({ force: true });
    if (pagesError && !pagesLoaded) void refreshPages().catch(() => {});
  }, [fetchAppBlocksStatus, fetchEmbedStatus, pagesError, pagesLoaded, refreshPages]);

  function openEditor(options) {
    setEnableEmbedError(null);
    const url = themeEditorUrl(sessionShop, shopifyClientId, options);
    if (!url) {
      setEnableEmbedError("Could not identify your shop. Reopen Roarr from Shopify admin.");
      setAppBlocksModalOpen(false);
      setAppEmbedModalOpen(true);
      return;
    }
    themeEditorOpenedRef.current = true;
    window.open(url, "_blank", "noopener,noreferrer");
    setAppEmbedModalOpen(false);
  }

  const enabledAppBlockCount = appBlocksStatus?.enabledCount ?? 0;
  const appBlocksButtonLabel =
    appBlocksStatus === null
      ? "Checking app blocks…"
      : !appBlocksStatus.success ? "App block status unavailable"
        : `${enabledAppBlockCount} app block${enabledAppBlockCount === 1 ? "" : "s"} enabled`;

  // The second step (a generated page) is only known once the pages list arrives. Until then the pill
  // shows the last known answer (or "checking") instead of flashing "Finish setup" and flipping.
  const hasPages = pageCount > 0;
  const [cachedHasPages, setCachedHasPages] = useState(null);
  const pagesCacheKey = `${SETUP_PAGES_CACHE_KEY}:${sessionShop}`;

  useEffect(() => {
    try {
      const raw = window.sessionStorage.getItem(pagesCacheKey);
      setCachedHasPages(raw === "true" || raw === "false" ? raw === "true" : null);
    } catch {
      /* storage blocked: the pill just starts in the checking state */
    }
  }, [pagesCacheKey]);

  useEffect(() => {
    if (!pagesLoaded) return;
    try {
      window.sessionStorage.setItem(pagesCacheKey, String(hasPages));
    } catch {
      /* ignore */
    }
  }, [pagesLoaded, hasPages, pagesCacheKey]);

  const setup = setupProgress({ embedState, hasPages, pagesLoaded, pagesError, cachedHasPages });

  return (
    <s-page heading="Dashboard" inlineSize="large">
      <s-button
        slot="secondary-actions"
        variant="secondary"
        onClick={() => setAppBlocksModalOpen(true)}
        aria-label="View Roarr app blocks status"
      >
        {appBlocksButtonLabel}
      </s-button>
      <s-button
        slot="secondary-actions"
        variant="secondary"
        onClick={recheckAppBlocks}
        aria-label="Recheck theme and setup status"
      >
        Recheck
      </s-button>
      <div style={{ maxWidth: "1150px", margin: "-12px auto 0", padding: "0 16px 16px" }}>
        <div className="flex flex-col gap-3 overflow-x-hidden">
          <DashboardHero
            storeName={storeName}
            setup={setup}
            embed={{
              variant: { checking: "pending", on: "on", off: "attention", unavailable: "unknown" }[embedState],
              label: { checking: "Checking", on: "Enabled", off: "Turn on", unavailable: "Unavailable" }[embedState],
              onClick: () => {
                setEnableEmbedError(null);
                setAppEmbedModalOpen(true);
              },
            }}
            onManageTheme={() => openEditor({ embed: true })}
          />

          <DashboardBuildFlows />

        </div>
      </div>
      <AppEmbedDialog
        open={appEmbedModalOpen}
        onClose={() => setAppEmbedModalOpen(false)}
        error={enableEmbedError}
        state={embedState}
        onOpenThemeEditor={() => openEditor({ embed: true })}
      />

      <AppBlocksDialog
        open={appBlocksModalOpen}
        onClose={() => setAppBlocksModalOpen(false)}
        status={appBlocksStatus}
        onOpenThemeEditor={() => openEditor()}
        onAddBlock={block => openEditor({ block })}
      />
    </s-page>
  );
}

export const headers = (headersArgs) => {
  return boundary.headers(headersArgs);
};
