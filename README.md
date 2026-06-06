# YouTube Summarizer

Live site:

https://summarizer-yt.netlify.app/

## Preview

<p align="left">
  <a href="https://summarizer-yt.netlify.app/">
    <img
      src="https://d33wubrfki0l68.cloudfront.net/6a24a7c579cdc6896db3afdb/screenshot_2026-06-06-23-05-56-0000.webp"
      alt="Preview of https://summarizer-yt.netlify.app/"
      width="640"
      height="360"
    />
  </a>
</p>

This app summarizes YouTube videos and Shorts. The frontend is a Parcel static app, and the backend is a Netlify Function.

## What The App Does

1. User pastes a YouTube URL, `youtu.be` URL, or YouTube Shorts URL.
2. Frontend extracts the YouTube video ID.
3. Netlify Function first tries to read YouTube captions/transcripts.
4. If captions are missing or unusable, the function downloads audio with `yt-dlp`.
5. Audio is transcribed with OpenAI.
6. The transcript is summarized with OpenAI.
7. The summary is returned to the browser.

## Important Limitation

Local audio extraction can work while Netlify fails because YouTube may challenge Netlify server IPs with bot protection.

If Netlify returns:

```text
YouTube rejected the provided cookies
```

then the function is deployed correctly, but YouTube rejected the exported cookies from Netlify. Re-export fresh YouTube cookies while signed in and update the Netlify cookie environment variable.

## Files That Matter

- `index.html`: main frontend page
- `js/helper.js`: YouTube URL parsing
- `netlify/functions/summary.js`: transcript, audio extraction, transcription, summarization
- `netlify.toml`: Netlify build/function config
- `netlify/bin/yt-dlp`: standalone Linux `yt-dlp` binary for Netlify Functions
- `.env`: local secrets only, ignored by Git

## Secrets

Never commit secrets.

Local `.env` should contain:

```bash
OPENAI_API_KEY=your_openai_api_key
NETLIFY_AUTH_TOKEN=your_netlify_token
```

Netlify production Functions should contain:

```text
OPENAI_API_KEY
YOUTUBE_COOKIES_GZIP_BASE64 optional
YOUTUBE_COOKIES_BASE64 optional fallback
```

`NETLIFY_AUTH_TOKEN` is only for your local terminal or private CI. Do not add it to Netlify env vars.

## Install

```bash
cd /Users/homesachin/Desktop/zoneone/YouTube-Summarizer
npm install
```

## Run Locally

Load local secrets:

```bash
set -a
source .env
set +a
```

Start Netlify Dev:

```bash
npx netlify-cli dev
```

Open:

```text
http://localhost:8888
```

Test the function directly:

```bash
curl -sS "http://localhost:8888/.netlify/functions/summary?v=TTXgYh7guCQ"
```

## Build

```bash
npm run build
```

Build output goes to `dist`.

## Set OpenAI Key On Netlify

```bash
set -a
source .env
set +a

npx netlify-cli env:set OPENAI_API_KEY "$OPENAI_API_KEY" \
  --site 7e539fea-92d7-4b40-8065-344fbc7a4c60 \
  --auth "$NETLIFY_AUTH_TOKEN" \
  --secret \
  --force \
  --context production \
  --scope functions
```

## Export YouTube Cookies

Only needed if Netlify audio extraction is blocked by YouTube.

1. Open YouTube in your browser.
2. Sign in.
3. Export cookies in Netscape `cookies.txt` format.
4. Save the export as `cookies.txt` in this project folder.
5. Do not commit this file.

Create a smaller YouTube/Google-only cookie file:

```bash
node -e 'const fs=require("fs"); const domains=/\.(youtube|google)\.com$|^youtube\.com$|^google\.com$|^accounts\.google\.com$/; const lines=fs.readFileSync("cookies.txt","utf8").split(/\r?\n/); const keep=lines.filter(l=>l.startsWith("#") || (l.split("\t").length>=7 && domains.test(l.split("\t")[0]))); fs.writeFileSync("youtube.cookies.txt", keep.join("\n")+"\n"); console.log("bytes", fs.statSync("youtube.cookies.txt").size);'
```

Create gzip+base64 value:

```bash
node -e "const fs=require('fs'); const zlib=require('zlib'); process.stdout.write(zlib.gzipSync(fs.readFileSync('youtube.cookies.txt')).toString('base64'))" | pbcopy
```

Add it in Netlify dashboard:

```text
Project configuration -> Environment variables -> Add variable
Key: YOUTUBE_COOKIES_GZIP_BASE64
Scope: Functions
Context: Production
Value: paste clipboard
```

## Deploy

Direct production deploy may return `JSONHTTPError: Forbidden` on this site. If it works, use:

```bash
npm run build

npx netlify-cli deploy --prod \
  --dir dist \
  --functions netlify/functions \
  --site 7e539fea-92d7-4b40-8065-344fbc7a4c60 \
  --auth "$NETLIFY_AUTH_TOKEN"
```

If `--prod` is forbidden, use draft deploy then publish:

```bash
npm run build

npx netlify-cli deploy \
  --dir dist \
  --functions netlify/functions \
  --site 7e539fea-92d7-4b40-8065-344fbc7a4c60 \
  --auth "$NETLIFY_AUTH_TOKEN" \
  --json
```

Copy the `deploy_id` from the output, then publish it:

```bash
npx netlify-cli api restoreSiteDeploy \
  --data '{"site_id":"7e539fea-92d7-4b40-8065-344fbc7a4c60","deploy_id":"PASTE_DEPLOY_ID_HERE"}' \
  --auth "$NETLIFY_AUTH_TOKEN"
```

## Test Production

```bash
curl -sS "https://summarizer-yt.netlify.app/.netlify/functions/summary?v=TTXgYh7guCQ"
```

Or open:

https://summarizer-yt.netlify.app/

## Current Netlify Site

- Site URL: https://summarizer-yt.netlify.app/
- Site ID: `7e539fea-92d7-4b40-8065-344fbc7a4c60`

## Security Notes

- `.env`, `cookies.txt`, `youtube.cookies.txt`, and `*.cookies.txt` are ignored by Git.
- YouTube cookies are session credentials. Treat them as secrets.
- Rotate OpenAI and Netlify tokens if they are pasted into chat, committed, logged, or shared.
