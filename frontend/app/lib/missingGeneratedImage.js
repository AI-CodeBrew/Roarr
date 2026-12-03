/** Shown in a section image slot until AI generation returns a real picture. */
export const MISSING_GENERATED_IMAGE_URL = "/image-not-generated.jpg";

/**
 * Setting keys that hold a generated picture. Empty strings on these keys are
 * preview-only stand-ins so the section keeps its image frame.
 */
export function isGeneratedImageKey(key) {
    const k = String(key || "");
    if (!k) return false;
    if (/(position|width|height|ratio|align|radius|size|opacity|style|count|shape|_pos$|^img_pos$|^show_|^use_|^has_)/i.test(k)) {
        return false;
    }
    if (/(^|_)(image|img|photo|picture|avatar|portrait)(_|$)/i.test(k)) return true;
    if (/(^|_)banner_image/i.test(k)) return true;
    if (/(^|_)(hero|story|gallery|lookbook|slide)_\d+$/i.test(k)) return true;
    return false;
}

/** Deep-copy preview context and fill blank generated-image fields. Does not mutate the original. */
export function withMissingImagePlaceholders(value) {
    if (Array.isArray(value)) {
        return value.map((item) => withMissingImagePlaceholders(item));
    }
    if (value && typeof value === "object") {
        const out = {};
        for (const [k, v] of Object.entries(value)) {
            if (typeof v === "string" && v.trim() === "" && isGeneratedImageKey(k)) {
                out[k] = MISSING_GENERATED_IMAGE_URL;
            } else {
                out[k] = withMissingImagePlaceholders(v);
            }
        }
        return out;
    }
    return value;
}
