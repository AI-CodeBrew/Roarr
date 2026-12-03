import { authenticate } from "../shopify.server";
import { isAppEmbedEnabled, readThemeFiles, themeStatusLoader } from "../lib/adminThemeStatus.server";

export const loader = themeStatusLoader(request => authenticate.admin(request), async (admin, themeId) => {
  const key = "config/settings_data.json";
  for await (const { filename, value } of readThemeFiles(admin, themeId, [key])) {
    if (filename === key) return { enabled: isAppEmbedEnabled(value) };
  }
  throw new Error("Missing theme settings");
});
