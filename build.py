#!/usr/bin/env python3
"""Build bettertym.com into dist/.

    content/home.yml     the homepage's words, edited by hand or by the Better Tym Portal
    templates/home.html  the homepage design, with a slot for each of those words
    demo/                the Main St. Bakery demo shown on the homepage
    static/              files copied as they are: images, icons, robots.txt, sitemap.xml
    portal/              the Better Tym Portal app, served at /portal/
    backend/             the portal's Supabase code; not part of the site

Run:
    pip install -r requirements.txt
    python3 build.py
"""
import datetime
import json
import os
import re
import shutil

import yaml
from jinja2 import Environment, FileSystemLoader, StrictUndefined

ROOT = os.path.dirname(os.path.abspath(__file__))
DIST = os.path.join(ROOT, "dist")
DEMO = os.path.join(ROOT, "demo")


# ---------- how words are written into the page ----------
def esc_text(v):
    """Words between tags."""
    return str(v).replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")


def esc_attr(v):
    """Words inside an attribute value."""
    return esc_text(v).replace('"', "&quot;")


LINK = re.compile(r"\[([^\]]+)\]\(([^)\s]+)\)")
SAFE_URL = re.compile(r"^(https?:|mailto:|tel:|#|/)", re.I)


def md_links(v):
    """Words that may hold [links](https://like-this). Other markup is shown as typed."""
    text, out, pos = str(v), [], 0
    for m in LINK.finditer(text):
        out.append(esc_text(text[pos:m.start()]))
        label, url = m.group(1), m.group(2)
        if SAFE_URL.match(url):
            out.append('<a href="%s">%s</a>' % (esc_attr(url), esc_text(label)))
        else:
            out.append(esc_text(m.group(0)))
        pos = m.end()
    out.append(esc_text(text[pos:]))
    return "".join(out)


def json_str(v):
    """Words inside a JSON or JavaScript string."""
    return json.dumps(str(v), ensure_ascii=False)[1:-1].replace("</", "<\\/")


def digits(v):
    """'$1,500' -> '1500'"""
    return re.sub(r"\D", "", str(v))


def nodot(v):
    """'website.' -> 'website'"""
    return str(v).rstrip(".")


def render_home():
    with open(os.path.join(ROOT, "content", "home.yml"), encoding="utf-8") as f:
        content = yaml.safe_load(f)
    env = Environment(
        loader=FileSystemLoader(os.path.join(ROOT, "templates")),
        autoescape=False,
        trim_blocks=True,
        keep_trailing_newline=True,
        undefined=StrictUndefined,
    )
    env.filters.update(t=esc_text, a=esc_attr, md=md_links, j=json_str, digits=digits, nodot=nodot)
    return env.get_template("home.html").render(year=datetime.date.today().year, **content)


# ---------- Main St. Bakery demo ----------
def read_demo(name):
    with open(os.path.join(DEMO, name), encoding="utf-8") as f:
        return f.read()


MAP_LIVE = """<div class="bk-map bk-gmap"><iframe id="bk-gmap" title="Map of downtown" src="https://maps.google.com/maps?q=Massillon%2C%20OH&amp;ll=40.7967,-81.5215&amp;z=15&amp;output=embed" loading="lazy" referrerpolicy="no-referrer-when-downgrade"></iframe><div class="bk-mapbar"><span id="bk-mapnote">Demo map. The streets are real, the bakery isn't.</span><button type="button" class="bk-near" id="bk-near">Show my area</button></div></div>"""

PANE_CSS = """.scale{position:absolute;left:0;top:0;transform-origin:0 0;pointer-events:none;border:0;display:block;background:#fff}
.before{background:#bdbdbd}
.after{background:#fff;clip-path:inset(0 0 0 var(--pos,50%));transition:clip-path .08s linear}
@media (max-width:560px){.demo-frame{aspect-ratio:4/5}}
"""

PANES = ('<div class="pane before" aria-hidden="true"><iframe class="scale" data-w="1000" src="examples/frame-old.html" title="Example of an outdated bakery website" tabindex="-1" scrolling="no"></iframe></div>\n'
         '          <div class="pane after" aria-hidden="true"><iframe class="scale" data-w="auto" src="examples/frame-new.html" title="Example of the same bakery rebuilt by Better Tym" tabindex="-1" scrolling="no"></iframe></div>\n          ')

FIT_JS = """
  /* Fit each demo pane: draw the site at a real width, then scale it to the frame */
  function fitPanes(){
    if (!demo) return;
    var W = demo.clientWidth;
    demo.querySelectorAll(".scale").forEach(function(box){
      var dw = box.dataset.w === "auto" ? (window.innerWidth < 700 ? 400 : 980) : +box.dataset.w;
      var k = W / dw, H = box.parentNode.clientHeight;
      box.style.width = dw + "px"; box.style.height = (H / k) + "px";
      box.style.transform = "scale(" + k + ")";
    });
  }
  fitPanes();
  if ("ResizeObserver" in window && demo) new ResizeObserver(fitPanes).observe(demo); else window.addEventListener("resize", fitPanes);
"""

DEMO_PAGE_HEAD = """<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Main St. Bakery demo</title>
<meta name="robots" content="noindex">
<meta name="description" content="An example homepage designed by Better Tym for a made-up bakery.">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=DM+Sans:wght@400;500;600;700&family=Caveat:wght@700&family=Fraunces:ital,opsz,wght@0,9..144,600;0,9..144,700;1,9..144,500;1,9..144,600&display=swap" rel="stylesheet">
<style>
html,body{margin:0;background:#fff}
.ribbon{position:sticky;top:0;z-index:5;display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;background:#11151F;color:#fff;font:600 14px/1.4 "DM Sans",system-ui,sans-serif;padding:10px 18px}
.ribbon b{background:#FFD02E;color:#11151F;padding:1px 6px;border-radius:3px}
.ribbon a{color:#FFD02E}
"""

DEMO_PAGE_BODY = """
</style>
</head>
<body>
<div class="ribbon"><span><b>Example</b> A made-up bakery, designed by Better Tym. Not a real business.</span><a href="../">← Back to bettertym.com</a></div>
"""

DEMO_PAGE_SCRIPT = """
<script>
document.querySelectorAll("[data-bk-status]").forEach(function(el){
  var d = new Date(), day = d.getDay(), h = d.getHours(), open = day >= 2 && day <= 6 && h >= 6 && h < 18;
  el.classList.toggle("open", open); el.querySelector("span").textContent = open ? "Open now" : "Closed now";
});
(function(){
  var btn = document.getElementById("bk-near"), map = document.getElementById("bk-gmap"), note = document.getElementById("bk-mapnote");
  if (!btn || !map) return;
  if (!("geolocation" in navigator)) { btn.hidden = true; return; }
  btn.addEventListener("click", function(){
    btn.disabled = true; btn.textContent = "Finding you…";
    navigator.geolocation.getCurrentPosition(function(p){
      var lat = p.coords.latitude.toFixed(3), lng = p.coords.longitude.toFixed(3);
      map.src = "https://maps.google.com/maps?ll=" + lat + "," + lng + "&z=15&output=embed";
      note.textContent = "Showing your area. Your location stays on your device.";
      btn.textContent = "Back to downtown"; btn.disabled = false;
      btn.onclick = function(){ location.reload(); };
    }, function(){
      note.textContent = "Couldn't get your location, so here's downtown.";
      btn.textContent = "Show my area"; btn.disabled = false;
    }, { timeout: 10000, maximumAge: 600000 });
  }, { once: true });
})();
</script>
</body>
</html>
"""

FRAME_FONTS = '<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin><link href="https://fonts.googleapis.com/css2?family=Caveat:wght@700&family=DM+Sans:wght@400;500;600;700&family=Fraunces:ital,opsz,wght@0,9..144,600;0,9..144,700;1,9..144,500;1,9..144,600&display=swap" rel="stylesheet">'
FRAME_HEAD = '<!DOCTYPE html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n<meta name="viewport" content="width=device-width, initial-scale=1">\n<meta name="robots" content="noindex, nofollow">\n<title>{t}</title>\n'
FRAME_STATUS = """<script>document.querySelectorAll("[data-bk-status]").forEach(function(el){var d=new Date(),day=d.getDay(),h=d.getHours(),o=day>=2&&day<=6&&h>=6&&h<18;el.classList.toggle("open",o);el.querySelector("span").textContent=o?"Open now":"Closed now";});</script>"""


def add_demo(s):
    """Swap the homepage's placeholder before/after panes for the live bakery demo frames."""
    assert "family=Anton&family=Figtree:wght@400;500;600;700&display=swap" in s
    a = s.index("/* Before: yo momma's site */")
    b = s.index(".tag{")
    s = s[:a] + PANE_CSS + s[b:]
    s = s.replace(".demo-frame{position:relative;border:2px solid var(--ink);border-radius:var(--radius);overflow:hidden;box-shadow:8px 8px 0 var(--marker);background:#fff;aspect-ratio:4/3.3;",
                  ".demo-frame{position:relative;border:2px solid var(--ink);border-radius:var(--radius);overflow:hidden;box-shadow:8px 8px 0 var(--marker);background:#fff;aspect-ratio:4/3.4;")
    s = s.replace("@media (max-width:480px){.after .nav span{display:none}}\n", "@media (max-width:560px){.demo-frame{aspect-ratio:4/5}}\n")
    a = s.index('<div class="pane before"')
    b = s.index('<div class="demo-foot"')
    s = s[:a] + PANES + s[b:]
    s = s.replace('<p class="demo-cap">Drag to compare. <span class="note">A made-up bakery, before and after.</span></p>',
                  '<p class="demo-cap">Drag to compare. <span class="note">A made-up bakery, before and after.</span> <a href="examples/main-st-bakery.html">See the full demo →</a></p>')
    marker = "  /* Floating icon parallax */"
    assert marker in s
    return s.replace(marker, FIT_JS + "\n" + marker, 1)


def demo_pages():
    bk_css, bk_html, map_svg = read_demo("bakery.css"), read_demo("bakery.html"), read_demo("map_svg.html")
    old_css, old_html = read_demo("old.css"), read_demo("old.html")
    full = DEMO_PAGE_HEAD + bk_css + DEMO_PAGE_BODY + bk_html.replace("{IMG}", "img/").replace("{MAP}", MAP_LIVE) + DEMO_PAGE_SCRIPT
    new = (FRAME_HEAD.format(t="Main St. Bakery demo frame") + FRAME_FONTS + "\n<style>html,body{margin:0;overflow:hidden;background:#fff}\n"
           + bk_css + "</style>\n</head>\n<body>\n" + bk_html.replace("{IMG}", "img/").replace("{MAP}", map_svg) + FRAME_STATUS + "\n</body>\n</html>\n")
    old = (FRAME_HEAD.format(t="Old bakery site demo frame") + "<style>html,body{margin:0;overflow:hidden;background:#bdbdbd}\n"
           + old_css + "</style>\n</head>\n<body>\n" + old_html + "\n</body>\n</html>\n")
    return {"examples/main-st-bakery.html": full, "examples/frame-new.html": new, "examples/frame-old.html": old}


def write(rel, text):
    path = os.path.join(DIST, rel)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8") as f:
        f.write(text)


def main():
    if os.path.isdir(DIST):
        shutil.rmtree(DIST)
    shutil.copytree(os.path.join(ROOT, "static"), DIST)
    write("index.html", add_demo(render_home()))
    for rel, text in demo_pages().items():
        write(rel, text)
    portal = os.path.join(ROOT, "portal")
    if os.path.isdir(portal):
        shutil.copytree(portal, os.path.join(DIST, "portal"))
        # Stamp the release into the portal so its Account screen can show which version is running
        app = os.path.join(DIST, "portal", "app.js")
        with open(app, encoding="utf-8") as f:
            code = f.read()
        with open(app, "w", encoding="utf-8") as f:
            f.write(code.replace('"__BUILD__"', json.dumps(os.environ.get("GITHUB_SHA", "local")[:7]), 1))
    # Lets the portal see when a publish has gone live
    write("version.json", json.dumps({"commit": os.environ.get("GITHUB_SHA", "local")}) + "\n")
    print("Built bettertym.com into dist/")


if __name__ == "__main__":
    main()
