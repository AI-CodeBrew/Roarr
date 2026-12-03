// A legacy `published` flag can refer to an earlier run. Only accept this run's editor handoff.
export async function awaitPublishHandoff(response, fetchStatus, {
  delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  now = Date.now,
} = {}) {
  const data = await response.json();
  if (!response.ok || data.success !== true) throw new Error(data.error || "Could not prepare content.");
  if (!data.started || !data.publish_started_at) throw new Error("Missing preparation job ID.");
  const deadline = now() + 15 * 60 * 1000;
  while (now() < deadline) {
    const status = await fetchStatus().then((r) => r.ok ? r.json() : null).catch(() => null);
    if (status && Number(status.publish_started_at) === Number(data.publish_started_at)) {
      if (status.publish_status === "failed") throw new Error(status.publish_error || "Content preparation failed.");
      if (status.publish_status === "editor_required" && status.preview_link) return status;
    }
    await delay(3000);
  }
  throw new Error("Preparation was not confirmed. Check the saved page before trying again.");
}
