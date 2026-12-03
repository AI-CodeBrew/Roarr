import { authenticate } from "../shopify.server";

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

// Theme app extensions must be turned on by the merchant in the theme editor.
// Writing config/settings_data.json from the app is a direct theme edit.
export async function action({ request }) {
  await authenticate.admin(request);
  if (request.method !== "POST") {
    return json({ success: false, error: "Method not allowed" }, 405);
  }
  return json(
    {
      success: false,
      error: "Turn on Roarr Theme Extension from the theme editor.",
    },
    400,
  );
}
