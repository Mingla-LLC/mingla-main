const { fetchContentShare, firstQueryValue, renderContentShareGoneHtml, renderContentShareHtml, renderContentShareUnavailableHtml, renderNotFoundHtml, sendSharedHtml } = require("../server/socialPreview");
const { hasValidSharedCardProxySecret } = require("../server/sharedCardProxyAuth");

const createContentShareHandler = (fetchShare = fetchContentShare) => async function contentShareHandler(req, res) {
  if (!hasValidSharedCardProxySecret(req)) return sendSharedHtml(res, renderNotFoundHtml("Shared page not found"), 404);
  const userAgent = firstQueryValue(req.headers?.["user-agent"]) || "";
  const code = firstQueryValue(req.query.code);
  if (typeof code !== "string" || !/^[0-9A-Za-z]{16}$/.test(code)) return sendSharedHtml(res, renderNotFoundHtml("Shared page not found"), 404);
  try {
    const result = await fetchShare(code);
    // #4814 — a well-formed code whose card is gone (410) or unknown (404)
    // gets "This card is no longer on Mingla" with a way into the app; a
    // temporary failure gets "Try again" with its status unchanged.
    if (result.status === 410) return sendSharedHtml(res, renderContentShareGoneHtml(userAgent), 410);
    if ([429, 500, 502, 503].includes(result.status)) return sendSharedHtml(res, renderContentShareUnavailableHtml(code), result.status);
    if (!result.contentShare) return sendSharedHtml(res, renderContentShareGoneHtml(userAgent), 404);
    return sendSharedHtml(res, renderContentShareHtml(
      result.contentShare,
      result.installAttribution,
      result.sharedBy,
      result.friendDiscount,
      userAgent,
    ));
  } catch { return sendSharedHtml(res, renderContentShareUnavailableHtml(code), 503); }
};
module.exports = createContentShareHandler();
module.exports.createContentShareHandler = createContentShareHandler;
