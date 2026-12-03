// The extension UID changed; previously saved theme files still use the old ID.
const extensionIds = new Set([
  "ebeb9ed5-e2fc-0ad9-8966-9355b098d7be00af701c",
  "01a1603e-9aab-7970-8b2b-ce92b2515051",
]);

export function roarrBlockHandle(type) {
  const match = typeof type === "string" &&
    /^shopify:\/\/apps\/([\w-]+)\/blocks\/([\w-]+)\/([\w-]+)$/.exec(type);
  return match && (match[1] === "roarr" || extensionIds.has(match[3])) ? match[2] : null;
}

export function parseThemeJson(value) {
  // Shopify prepends a generated /* ... */ notice. Only strip leading comments,
  // never comment-like text inside a merchant's settings or URLs.
  const result = JSON.parse(value.trimStart().replace(/^(?:\/\*[\s\S]*?\*\/\s*)+/, ""));
  if (!result || typeof result !== "object" || Array.isArray(result)) throw new Error("Invalid theme JSON");
  return result;
}

export function isAppEmbedEnabled(value) {
  const settings = parseThemeJson(value);
  const current = typeof settings.current === "string"
    ? settings.presets?.[settings.current]
    : settings.current;
  if (!current || typeof current !== "object" || Array.isArray(current)) throw new Error("Missing theme settings");
  if (!Object.hasOwn(current, "blocks")) return false;
  if (!current.blocks || typeof current.blocks !== "object" || Array.isArray(current.blocks)) throw new Error("Invalid embed settings");
  return Object.values(current.blocks).some(block =>
    roarrBlockHandle(block?.type) === "app-embed" && block.disabled !== true
  );
}

export async function* readThemeFiles(admin, themeId, filenames) {
  let after = null;
  const visited = new Set();
  do {
    const response = await admin.graphql(`#graphql
      query SetupThemeFiles($themeId: ID!, $filenames: [String!]!, $after: String) {
        theme(id: $themeId) {
          files(filenames: $filenames, first: 50, after: $after) {
            nodes { filename body {
              ... on OnlineStoreThemeFileBodyText { content }
              ... on OnlineStoreThemeFileBodyBase64 { contentBase64 }
            } }
            pageInfo { hasNextPage endCursor }
            userErrors { code }
          }
        }
      }`, { variables: { themeId, filenames, after } });
    const data = await response.json();
    const files = data?.data?.theme?.files;
    if (!response.ok || data.errors?.length || files?.userErrors?.length ||
      !Array.isArray(files?.nodes) || typeof files.pageInfo?.hasNextPage !== "boolean") {
      throw new Error("Could not read live theme files");
    }
    for (const { filename, body } of files.nodes) {
      const value = body?.content ?? (typeof body?.contentBase64 === "string"
        ? Buffer.from(body.contentBase64, "base64").toString("utf8") : null);
      if (typeof value !== "string") throw new Error("Theme file content unavailable");
      yield { filename, value };
    }
    if (!files.pageInfo.hasNextPage) return;
    after = files.pageInfo.endCursor;
    if (!after || visited.has(after)) throw new Error("Incomplete theme file listing");
    visited.add(after);
  } while (after);
}

export function themeStatusLoader(authenticate, readStatus) {
  const cache = new Map();
  return async ({ request }) => {
    // Let Shopify handle auth responses (including reauthorization redirects).
    const { admin, session } = await authenticate(request);
    const reply = (data, status = 200) =>
      Response.json(data, { status, headers: { "Cache-Control": "private, no-store" } });
    if (!session?.shop || !session.accessToken) return reply({ success: false, error: "No active session" }, 401);
    const cached = cache.get(session.shop);
    if (new URL(request.url).searchParams.get("refresh") !== "1" && cached?.expires > Date.now()) {
      return reply(cached.payload);
    }
    // A forced recheck supersedes older reads, even if they finish later.
    const reading = {};
    cache.set(session.shop, reading);
    try {
      const response = await admin.graphql(`#graphql
        query SetupMainTheme { themes(first: 1, roles: [MAIN]) { nodes { id } } }
      `);
      const data = await response.json();
      const themeId = data?.data?.themes?.nodes?.[0]?.id;
      if (!response.ok || data?.errors?.length || !themeId) throw new Error("Missing live theme");
      const payload = { success: true, ...await readStatus(admin, themeId) };
      if (cache.get(session.shop) === reading) {
        cache.set(session.shop, { payload, expires: Date.now() + 60_000 });
      }
      return reply(payload);
    } catch {
      if (cache.get(session.shop) === reading) cache.delete(session.shop);
      return reply({ success: false, error: "Could not check the live theme. Please recheck." }, 502);
    }
  };
}
