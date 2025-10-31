// server.js
import express from "express";
import fetch from "node-fetch";
import csv from "csv-parser";
import fs from "fs";
import path from "path";
import dotenv from "dotenv";
dotenv.config();

const app = express();
const PORT = process.env.PORT || 8787;

// --- CONFIG ---
const CSV_PATH = process.env.PAGE_CSV_PATH || path.resolve("./cleaned_followed_pages.csv");
const GRAPH_BASE = process.env.FB_GRAPH_BASE || "https://graph.facebook.com/v21.0";
const FB_TOKEN = process.env.FB_GRAPH_TOKEN; // required
const DELIVERY_WEBHOOK = process.env.DPR_DELIVERY_WEBHOOK || ""; // optional
const API_KEY = process.env.API_KEY || ""; // optional for simple auth (used by GPT Action header)

if (!FB_TOKEN) {
  console.warn("WARNING: FB_GRAPH_TOKEN is not set. The API will not be able to fetch posts.");
}

// --- helpers ---
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

async function resolvePageId(pageUrlOrName) {
  const key = pageUrlOrName.toLowerCase();

  // extract username/slug from URL if needed
  let handle = pageUrlOrName;
  try {
    if (pageUrlOrName.startsWith("http")) {
      const u = new URL(pageUrlOrName);
      handle = u.pathname.replace(/^\/+|\/+$/g, "");
    }
    // /pages/<slug>/<id> -> use last numeric
    const segs = handle.split("/");
    if (segs.length >= 2 && /^\d+$/.test(segs[segs.length - 1])) {
      return segs[segs.length - 1];
    }
  } catch (_) {}

  const url = `${GRAPH_BASE}/${encodeURIComponent(handle)}?fields=id,name&access_token=${encodeURIComponent(FB_TOKEN)}`;
  const r = await fetch(url);
  if (!r.ok) throw new Error(`Resolve ID failed for ${handle}: ${r.status} ${await r.text()}`);
  const json = await r.json();
  return json.id;
}

function readPagesFromCsv(csvPath) {
  return new Promise((resolve, reject) => {
    const rows = [];
    fs.createReadStream(csvPath)
      .pipe(csv())
      .on("data", (row) => {
        const url = (row.page_url || "").trim();
        const name = (row.page_name || "").trim() || url.split("/").pop();
        if (url && name) rows.push({ name, url });
      })
      .on("end", () => resolve(rows))
      .on("error", reject);
  });
}

function asUnix(hours) {
  const sinceMs = Date.now() - hours * 3600 * 1000;
  return Math.floor(sinceMs / 1000);
}

async function fetchPagePosts(pageId, sinceUnix, after=null) {
  const fields = [
    "created_time",
    "permalink_url",
    "message",
    "full_picture",
    "shares",
    "comments.summary(true).limit(0)",
    "reactions.summary(true).limit(0)"
  ].join(",");

  let url = `${GRAPH_BASE}/${pageId}/feed?since=${sinceUnix}&fields=${encodeURIComponent(fields)}&access_token=${encodeURIComponent(FB_TOKEN)}`;
  if (after) url += `&after=${encodeURIComponent(after)}`;

  const r = await fetch(url);
  if (!r.ok) {
    const body = await r.text();
    throw new Error(`Feed fetch failed for ${pageId}: ${r.status} ${body}`);
  }
  const json = await r.json();
  return json;
}

function scorePost(p) {
  const reacts = p?.reactions?.summary?.total_count || 0;
  const comments = p?.comments?.summary?.total_count || 0;
  const shares = p?.shares?.count || 0;
  return { reacts, comments, shares, total: reacts + comments + shares };
}

async function deliverWebhook(payload) {
  if (!DELIVERY_WEBHOOK) return;
  try {
    const r = await fetch(DELIVERY_WEBHOOK, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload)
    });
    if (!r.ok) console.error("Delivery failed:", r.status, await r.text());
  } catch (e) {
    console.error("Delivery error:", e.message);
  }
}

// Simple API key auth middleware (optional)
app.use((req, res, next) => {
  if (!API_KEY) return next(); // no auth configured
  const got = req.get("x-api-key") || "";
  if (got !== API_KEY) return res.status(401).json({ error: "Unauthorized" });
  next();
});

app.get("/", (_, res) => res.send("DPR Top Posts API is up"));

app.get("/top-posts", async (req, res) => {
  try {
    const hours = Math.max(1, Math.min(168, parseInt(req.query.hours || "24", 10)));
    const limit = Math.max(1, Math.min(100, parseInt(req.query.limit || "50", 10)));
    const includeAds = String(req.query.include_ads || "false") === "true";

    const sinceUnix = asUnix(hours);
    const pages = await readPagesFromCsv(CSV_PATH);

    const results = [];
    for (const page of pages) {
      try {
        const id = await resolvePageId(page.url);
        await sleep(120); // small delay per page
        // paginate a little to avoid missing posts on active pages
        let after = null;
        for (let i = 0; i < 3; i++) {
          const json = await fetchPagePosts(id, sinceUnix, after);
          const posts = json?.data || [];
          for (const p of posts) {
            const s = scorePost(p);
            results.push({
              page_name: page.name,
              page_id: id,
              created_time: p.created_time,
              permalink_url: p.permalink_url,
              message: p.message || "",
              photo_url: p.full_picture || "",
              reactions_total: s.reacts,
              comments_total: s.comments,
              shares_total: s.shares,
              total_interactions: s.total
            });
          }
          after = json?.paging?.cursors?.after || null;
          if (!after) break;
        }
      } catch (e) {
        console.error(e.message);
      }
    }

    const filtered = includeAds ? results : results.filter(r =>
      !/sponsored|shop now|limited time|percent off|deal|buy now|promotion/i.test(r.message || "")
    );

    // Rank STRICTLY by shares
    filtered.sort((a, b) => b.shares_total - a.shares_total);

    const payload = {
      generated_at: new Date().toISOString(),
      window_hours: hours,
      items: filtered.slice(0, limit)
    };

    deliverWebhook(payload).catch(()=>{});
    res.json(payload);
  } catch (err) {
    res.status(500).json({ error: String(err.message || err) });
  }
});

app.listen(PORT, () => console.log(`DPR Top Posts API running on :${PORT}`));
