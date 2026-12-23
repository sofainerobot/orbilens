const { doSearch } = require("../../server.js");

exports.handler = async (event) => {
  const p = event.queryStringParameters || {};
  const q = (p.q || "").trim();
  const types = ["web", "ai", "images", "videos", "files", "code"];
  const type = types.includes(p.type) ? p.type : "web";
  const lang = p.lang === "ar" ? "ar" : "en";
  if (!q) {
    return { statusCode: 400, headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ error: "empty query" }) };
  }
  try {
    const data = await doSearch(type, q, lang);
    return { statusCode: 200, headers: { 'Access-Control-Allow-Origin': '*', 'Content-Type': 'application/json' },
      headers: { "Content-Type": "application/json; charset=utf-8" },
      body: JSON.stringify(data) };
  } catch (e) {
    return { statusCode: 502, headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ error: "search failed", detail: String(e.message || e) }) };
  }
};
