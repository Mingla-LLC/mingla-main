// #4847 B3 — files.usemingla.com/f/<code> (vercel.json rewrites /f/:code and /f/:code/:file here). See
// server/fileShareDocument.js: the share page, and each file streamed through our own domain.
const { handleFileShare } = require("../server/fileShareDocument");

module.exports = async function fileShareHandler(req, res) {
  return handleFileShare(req, res);
};
