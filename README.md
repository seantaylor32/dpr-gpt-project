# Daily Patriot Report — Top Posts API (Render-ready)

This tiny API returns the **top Facebook posts in the last 24h** from a maintained list of Pages, ranked by **shares**. It powers your Custom GPT Action.

## 1) Files to include
- `server.js` — Express server
- `package.json`
- `.env.example` — copy to `.env` and fill in values
- `cleaned_followed_pages.csv` — your Pages list with columns: `page_name,page_url`

## 2) Local run
```bash
cp .env.example .env
# edit .env and set FB_GRAPH_TOKEN
npm install
node server.js
# open http://localhost:8787/top-posts?hours=24&limit=50&include_ads=false
```

## 3) Deploy to Render (free tier works)
1. Create a **new private GitHub repo** and push these files (plus your `cleaned_followed_pages.csv`).  
2. In **Render → New → Web Service**, connect the repo.
3. Environment:
   - **Build Command:** `npm install`
   - **Start Command:** `node server.js`
   - **Environment Variables:**  
     - `FB_GRAPH_TOKEN` = your Graph API token  
     - `PAGE_CSV_PATH` = `./cleaned_followed_pages.csv`  
     - *(optional)* `API_KEY` = random string; add this header in your GPT Action: `x-api-key: <value>`
4. Deploy. Note the public URL (e.g., `https://dpr-top-posts.onrender.com`).

## 4) Connect your GPT Action
Set the OpenAPI server URL to your Render URL. Your GPT will call:
```
GET /top-posts?hours=24&limit=50&include_ads=false
```
Return JSON contains `items[]` with: `page_name,page_id,created_time,permalink_url,message,photo_url,reactions_total,comments_total,shares_total,total_interactions`.

## Notes
- This code uses `full_picture` to return a `photo_url` when available.
- For public pages you don't manage, Meta may require **Page Public Content Access** on your app; for pages you manage, use a Page/User token with appropriate scopes.
