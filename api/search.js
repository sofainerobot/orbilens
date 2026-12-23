const { doSearch } = require("../server.js");
module.exports = async (req, res) => {
  const u = new URL(req.url, "http://x");
  try {
    const r = await doSearch(u.searchParams.get("type") || "web", u.searchParams.get("q") || "", u.searchParams.get("lang") || "en");
    res.status(200).json(r);
  } catch (e) { res.status(200).json({ results: [], answer: null, count: 0 }); }
};
