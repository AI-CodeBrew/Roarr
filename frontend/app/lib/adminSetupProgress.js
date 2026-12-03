// Only report an incomplete step after it was checked. While pages load, a
// shop-scoped cached answer prevents the pill flashing "Finish setup".
export function setupProgress({ embedState, hasPages, pagesLoaded, pagesError, cachedHasPages }) {
  const total = 2;
  const pageStep = pagesLoaded ? hasPages : hasPages || cachedHasPages;
  const completed = Number(embedState === "on") + Number(pageStep === true);
  let state;
  if (embedState === "unavailable" || (pagesError && !pagesLoaded)) state = "unavailable";
  else if (embedState === "checking" || pageStep == null) state = "checking";
  else state = completed === total ? "complete" : "incomplete";
  return { state, completed, total };
}
