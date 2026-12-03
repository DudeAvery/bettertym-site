# bettertym.com source

This branch holds the source for bettertym.com. `main` holds the finished files that GitHub Pages serves today; this branch takes over when the site moves to Cloudflare Pages, as the first site on the Better Tym Portal.

## Where things live

- `content/home.yml`: every word on the homepage. Headlines, the rotating jokes, prices, plans, steps, FAQ, the contact email and the footer. Edit it by hand, or in the Better Tym Portal at bettertym.com/portal/.
- `templates/home.html`: the homepage design. Each `{{ ... }}` slot is filled from `content/home.yml`.
- `demo/`: the Main St. Bakery demo shown on the homepage.
- `static/`: files copied as they are. Icons, the share image, robots.txt, sitemap.xml and the demo photos.
- `content/fields.yml`: which words and photos the portal lets people change, with labels and limits.
- `portal/`: the Better Tym Portal app, served at bettertym.com/portal/.
- `backend/`: the portal's server code and database setup on Supabase. Saved here for safekeeping; never published to the site.
- `build.py`: fills the design with the words and writes the finished site to `dist/`.

## Build

```
pip install -r requirements.txt
python3 build.py
```

Then open `dist/index.html`.

## Writing in content/home.yml

- Plain text only. The build takes care of characters like `&` and `<`.
- FAQ answers can hold links written `[label](https://example.com)`. `mailto:`, `tel:`, `#section` and `/page` links work too.
- `site.email` is used everywhere on the page except inside FAQ answers, which type their own.
- The prices under `pricing` also feed the price list that search engines read, so the two always match.
- Adding a line to `hero.rotator` adds it to the rotating headline and to the scrolling ticker.

## Cloudflare Pages settings, for the move

- Production branch: `source`
- Build command: `pip install -r requirements.txt && python3 build.py`
- Build output directory: `dist`
