import { shopifyAuthenticatedFetch } from "../../../lib/shopifyAuthenticatedFetch.js";
import { awaitPublishHandoff } from "../../../lib/publishHandoff.js";
import { useState, useEffect, useRef } from "react";
import { Box } from "@shopify/polaris";
import { Rocket } from "lucide-react";
import GenerateContainer from "../utils/GenerateContainer.jsx";
import GenerateProgressCard from "../utils/GenerateProgressCard.jsx";
import PublishProgressView from "../../../components/PublishProgressView.jsx";
import { PrimaryButton, SecondaryButton } from "../../../components/RoarrUI.jsx";
import { usePages } from "../../../lib/PagesContext";
import { usePosthogAfterIdentify } from "../../../lib/PosthogIdentityContext";
import { useAppBridge } from "@shopify/app-bridge-react";
import { CreditWalletWidget } from "../../../components/CreditWalletWidget.jsx";

/**
 * Step 6: Publish page
 * Shows a final action button that calls the server-side publish endpoint.
 */

function PublishStep({
  productId,
  category,
  magicResponse,
  selectedColor,
  onBack,
  pageId,
  selectedTemplate = null,
  hideStepIndicator = false,
  autoStart = false,
  onAutoStartConsumed,
  onComplete,
  completeButtonText = "Create New Page",
  pageHeading = null,
}) {
  const shopify = useAppBridge()
  const [isPublishing, setIsPublishing] = useState(false);
  const [publishError, setPublishError] = useState("");
  const [publishResult, setPublishResult] = useState(null);
  const [currentPublishStep, setCurrentPublishStep] = useState(0);
  const [isPublishComplete, setIsPublishComplete] = useState(false);
  const { refreshPages } = usePages();
  const hasInitiatedPublishRef = useRef(false);
  const [isLoading, setIsLoading] = useState(false);


  const posthog = usePosthogAfterIdentify();
  useEffect(() => {
    if (!posthog || !posthog.__loaded) return;
    posthog.capture('page_viewed', {
      page_name: 'template_preview',
      page_path: '/app',
    })
  }, [posthog, posthog?.__loaded]);
  // Refetch pages on mount
  useEffect(() => {
    refreshPages().catch((err) => {
      console.error("Error refetching pages:", err);
    });
  }, [refreshPages]);

  const publishSteps = [
    "Preparing Page Data",
    "Preparing product block content",
    "Generating Editor URL",
    "Finalizing",
  ];

  const getPreviewUrlFromResult = (result) => {
    if (!result || typeof result !== "object") return "";

    // Support a few common shapes/keys coming back from the Python backend.
    const candidates = [
      result.previewLink,
      result.preview_link,
      result.previewUrl,
      result.preview_url,
      result.themeEditorUrl,
      result.theme_editor_url,
      result.theme_editor_link,
      result.editorUrl,
      result.editor_url,
      result.url,
      result.link,
    ].filter(Boolean);

    const first = candidates[0];
    return typeof first === "string" ? first : "";
  };

  const previewUrl = getPreviewUrlFromResult(publishResult);

  const handlePublish = async () => {
    // Prevent double calls
    if (hasInitiatedPublishRef.current || isPublishing) {
      return;
    }

    hasInitiatedPublishRef.current = true;
    setPublishError("");
    setPublishResult(null);
    setIsPublishing(true);
    setCurrentPublishStep(0);
    setIsPublishComplete(false);

    // Consume autoStart flag when manually clicking the button
    if (autoStart && onAutoStartConsumed) {
      onAutoStartConsumed();
    }

    // Start progress animation
    const totalSteps = publishSteps.length;
    let step = 0;
    const stepInterval = setInterval(() => {
      step += 1;
      setCurrentPublishStep(step);

      // When reaching the final step, wait for API call to complete
      if (step >= totalSteps - 1) {
        clearInterval(stepInterval);
      }
    }, 1500);

    try {
      const normalizedSelectedTemplate =
        [1, 2, 3, 4, 5, 6, 7, 8].includes(Number(selectedTemplate)) ? Number(selectedTemplate) : undefined;

      const res = await shopifyAuthenticatedFetch(shopify, "/api/publish-page", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          productId,
          category,
          magicResponse,
          selectedColor,
          pageId,
          selectedTemplate: normalizedSelectedTemplate,
        }),
      });

      const result = await awaitPublishHandoff(res, () => shopifyAuthenticatedFetch(shopify, `/api/generation-status/${pageId}`));
      clearInterval(stepInterval);

      // Complete all steps
      setCurrentPublishStep(totalSteps);
      setIsPublishComplete(true);
      setPublishResult(result);

    } catch (err) {
      clearInterval(stepInterval);
      setPublishError(err?.message || "Publish failed");
      setCurrentPublishStep(0);
      setIsPublishComplete(false);
      hasInitiatedPublishRef.current = false; // Reset on error so user can retry
    } finally {
      setIsPublishing(false);
    }
  };

  // If user came from Configuration "Push", auto-trigger publishing once.
  useEffect(() => {
    if (!autoStart) return;
    if (isPublishing) return;
    if (publishResult) return;
    if (hasInitiatedPublishRef.current) return; // Prevent double calls
    if (!productId || !magicResponse) return;
    onAutoStartConsumed?.();
    // Fire-and-forget; UI is driven by isPublishing/publishResult state.
    handlePublish();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoStart, productId, magicResponse]);

  const statusForIndex = (index) => {
    const isCompleted =
      index < currentPublishStep ||
      (index === publishSteps.length - 1 && isPublishComplete);
    const isActive =
      index === currentPublishStep &&
      !(index === publishSteps.length - 1 && isPublishComplete);
    if (isCompleted) return "done";
    if (isActive) return "active";
    return "todo";
  };

  const heading =
    pageHeading ||
    (publishResult ? "Finish in the theme editor" : "Publish to Shopify");

  return (
    <s-page heading={heading} inlineSize="large">
      <CreditWalletWidget floating={false} slot="secondary-actions" />
      <Box className="bg-[#f2f2f2] overflow-y-auto overflow-x-hidden">
        <GenerateContainer style={{ maxWidth: "1150px" }}
          className="pb-[88px] md:pb-4"
          bottomActions={
            !publishResult ? (
              <div className="flex flex-col gap-2 sm:flex-row sm:justify-end">
                {onBack && (
                  <SecondaryButton
                    onClick={onBack}
                    disabled={isPublishing}
                    className="w-full sm:w-auto"
                  >
                    Back
                  </SecondaryButton>
                )}

                <PrimaryButton
                  onClick={handlePublish}
                  loading={isPublishing}
                  disabled={!magicResponse || isPublishing}
                  className="w-full sm:w-auto"
                >
                  {isPublishing ? null : <Rocket size={16} aria-hidden />}
                  {isPublishing ? "Pushing..." : "Push"}
                </PrimaryButton>
              </div>
            ) : (
              <div className="flex flex-col gap-2 sm:flex-row sm:justify-end">
                <PrimaryButton
                  onClick={async () => {
                    setIsLoading(true);
                    try {
                      await refreshPages();
                      await onComplete?.();
                    } catch (error) {
                      console.error("Error completing publish flow:", error);
                      setIsLoading(false);
                    }
                  }}
                  className="w-full sm:w-auto"
                  disabled={isLoading}
                  loading={isLoading}
                >
                  {isLoading ? "Redirecting..." : completeButtonText || 'Open Dashboard'}
                </PrimaryButton>
              </div>
            )
          }
        >
          <PublishProgressView
            title={publishResult ? "Block content prepared" : "Publish to Shopify"}
            description={
              publishResult
                ? "Open the product template to place your Roarr app blocks."
                : isPublishing
                  ? "Saving generated content to product metafields."
                  : "Prepare the content, then choose its layout in the Shopify theme editor."
            }
            beforeProgress={
              !hideStepIndicator ? (
                <GenerateProgressCard
                  currentStep={publishResult ? 5 : 4}
                  isLoading={isPublishing && !publishResult}
                />
              ) : null
            }
            steps={publishSteps}
            statusForIndex={statusForIndex}
            isPublishing={isPublishing}
            isDone={Boolean(publishResult)}
            successMessage="Choose Add block → Apps → Roarr, arrange your blocks, and save. Changes to a shared template apply to every product using it."
            successLink={previewUrl ? { url: previewUrl, label: "Open product in theme editor" } : null}
            infoTitle="What is happening after 'Push'"
            infoItems={[
              "Generated block text, color, and body images are saved as product metafields.",
              "Existing catalog titles, image galleries, publication status, and assigned templates stay unchanged.",
              "Create and assign a separate product template in Shopify if the layout should apply to just this product.",
            ]}
            error={publishError}
            errorTitle="Push to Shopify Failed"
            onDismissError={() => setPublishError("")}
          />
        </GenerateContainer>
      </Box>

    </s-page>
  );
}

export default function ProductPublishStep({ payload, onBack, onComplete }) {
  if (!payload) return null;

  return (
    <PublishStep
      productId={payload.productId}
      category={payload.category}
      magicResponse={payload.magicResponse}
      selectedColor={payload.selectedColor}
      productTitle={payload.productTitle}
      productDescription={payload.productDescription}
      productHandle={payload.productHandle}
      pageId={payload.pageId}
      selectedTemplate={payload.selectedTemplate}
      autoStart
      hideStepIndicator
      onBack={onBack}
      onComplete={onComplete}
      completeButtonText="Open Dashboard"
    />
  );
}

export { PublishStep };
