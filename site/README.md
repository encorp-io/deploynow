# DeployNow landing page

A static site with no build step, hosted on Cloudflare Pages:

| File | What it is |
|---|---|
| `index.html`, `styles.css`, `main.js` | The landing page |
| `terms.html` | Terms of Service (open source, as is, use at your own risk) |
| `404.html` | Not-found page (Cloudflare Pages serves it automatically) |
| `downloads/deploynow-ready.md`, `.zip` | Copies of the `deploynow-ready` skill from `skills/`, so it can be downloaded while the repository is private |
| `robots.txt`, `sitemap.xml`, `llms.txt` | Search and AI-crawler files |
| `site.webmanifest` | Web app manifest (name, icons, theme colour) |
| `_headers` | Security headers, caching, and content types for the downloads |

## Search, AI answers (SEO, GEO, AEO)

- The canonical address is `https://deploynow.io/`. It appears in `index.html` (canonical, `og:*`, JSON-LD), `terms.html`, `robots.txt`, `sitemap.xml`, `llms.txt` and the AI prompt on the page. If the site lives elsewhere, replace it everywhere: `grep -rl deploynow.io site | xargs sed -i 's#deploynow.io#your.domain#g'`.
- `index.html` has JSON-LD for the organization, the website, the app (`SoftwareApplication`), the install steps (`HowTo`) and the FAQ (`FAQPage`). Keep the FAQ JSON-LD and the visible FAQ section in sync.
- `llms.txt` is a plain-text summary for AI answer engines. Update it when features change.
- `robots.txt` allows all crawlers, AI crawlers included.
- After the first deploy, add the site to Google Search Console and Bing Webmaster Tools and submit `sitemap.xml`.

## The deploynow-ready skill

The source is `skills/deploynow-ready/SKILL.md`. After changing it, refresh the copies here:

```bash
cp skills/deploynow-ready/SKILL.md site/downloads/deploynow-ready.md
cd skills && rm -f ../site/downloads/deploynow-ready.zip && zip -r ../site/downloads/deploynow-ready.zip deploynow-ready
```

## Cloudflare Pages setup

1. In Cloudflare, go to Workers & Pages → Create → Pages → Connect to Git, and pick `encorp-io/deploynow`.
2. Build settings:
   - Production branch: `main`
   - Framework preset: None
   - Build command: leave empty
   - Build output directory: `site`
3. Save and deploy. Pushes to `main` publish the site, and other branches and pull requests get preview URLs.
4. Optional: under Custom domains, add the domain you want, such as `deploynow.io`.
5. Optional: under Settings → Builds → Build watch paths, include only `site/*` so app changes don't trigger a site deploy.

`_headers` sets security headers and caching for `assets/`.

## Preview locally

```bash
npx serve site    # or: python3 -m http.server -d site
```

## Brand

Brand files in `assets/` are copies from `brand/`. Colours are the tokens at the top of `styles.css`; keep them in sync with `brand/README.md`.

## Social previews (Open Graph)

Every page (`index.html`, `terms.html`, `404.html`) has full Open Graph and Twitter card tags with absolute URLs: `og:title`, `og:description`, `og:url`, `og:type`, `og:site_name`, `og:image` (+ size, type, alt), `twitter:card=summary_large_image`. Icons: `favicon.svg`, `assets/favicon.ico`, `assets/apple-touch-icon.png` and `site.webmanifest`.

The preview image is `assets/og-deploynow.jpg` (1200x630, ~100 KB, small enough for WhatsApp). Its source is `brand/og/og-image.html`. To change it, edit that file and run:

```bash
npm ci                      # for the Geist fonts
node brand/og/render.mjs    # writes assets/og-deploynow.jpg and assets/og.png
```

`assets/og.png` is the same picture at the old URL, for links shared before the rename. LinkedIn, Slack and Discord cache previews per image URL, so when you change the picture, also give it a new file name and update the tags.

After a deploy, check the preview with the [LinkedIn Post Inspector](https://www.linkedin.com/post-inspector/) (it also refreshes LinkedIn's cache), [opengraph.xyz](https://www.opengraph.xyz/url/https%3A%2F%2Fdeploynow.io) and the [Facebook Sharing Debugger](https://developers.facebook.com/tools/debug/?q=https%3A%2F%2Fdeploynow.io).

## Run it as a container (DeployNow)

`Dockerfile` and `nginx.conf` here serve the same files with unprivileged nginx on port 8080, with the same headers as `_headers`, clean URLs (`/terms`), `404.html` and a `GET /health` check. Cloudflare ignores them.

```bash
docker build -t deploynow-site site
docker run --rm -p 8080:8080 deploynow-site
```

In DeployNow: a **Dockerfile from Git** app with repository `encorp-io/deploynow`, branch `main`, Dockerfile `site/Dockerfile` and build context `site`, then a domain on port 8080. The page itself keeps `https://deploynow.io/` as its canonical address, so search engines treat other hosts as mirrors.
