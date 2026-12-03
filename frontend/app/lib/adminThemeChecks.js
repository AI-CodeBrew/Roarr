async function check(path, force) {
  const res = await fetch(`/api/${path}${force ? "?refresh=1" : ""}`, { cache: "no-store" });
  if (!res.ok) throw new Error("Status unavailable");
  const data = await res.json();
  if (data?.success !== true) throw new Error("Status unavailable");
  return data;
}

export async function checkEmbed(force) {
  try {
    const data = await check("app-embed-status", force);
    if (typeof data.enabled === "boolean") return data.enabled ? "on" : "off";
  } catch { /* Network, auth and parsing failures are not evidence of a disabled embed. */ }
  return "unavailable";
}

export async function checkBlocks(force) {
  try {
    const data = await check("app-blocks-status", force);
    if (Array.isArray(data.blocks) && Number.isInteger(data.enabledCount)) return data;
  } catch { /* Do not replace a failed check with a zero count. */ }
  return { success: false };
}
