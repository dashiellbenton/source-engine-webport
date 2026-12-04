#!/usr/bin/env python3
"""Turn a single-file Unity WebGL page into an SVG that a CDN will actually render.

    python3 make_unity_svg.py game.html            -> game.svg
    python3 make_unity_svg.py game.html out.svg

WHY
---
jsDelivr serves .html as `text/plain; charset=utf-8` to deter phishing, so navigating to the
page shows its source. It serves .svg as `image/svg+xml`, and an SVG opened as a TOP-LEVEL
document executes its <script> (that is only blocked when an SVG is loaded through <img>).
So the same page, wrapped in an SVG, is directly runnable from the CDN.

WHAT HAS TO CHANGE
------------------
An SVG document is XML, not HTML. Four things a Unity WebGL page relies on behave
differently, and the generated SVG shims all four:

* `document.body` is null. There is no body element in an SVG document, and the loader calls
  `document.body.appendChild` / `removeChild`, plus requestFullscreen/requestPointerLock on
  it. A real XHTML <body> is created inside the <foreignObject> and `document.body` is
  redefined to return it -- so it is a genuine HTMLBodyElement and everything Unity does to
  it works.

* `document.createElement("script")` does NOT produce a runnable script. Per the DOM spec,
  createElement uses the HTML namespace only for HTML documents and application/xhtml+xml;
  for image/svg+xml the namespace is null, and a null-namespace <script> never executes. The
  loader creates the framework script that way, so createElement is shimmed to
  createElementNS(XHTML).

* `<base href>` does not exist. A CDN-hosted page uses it to point every relative fetch at
  the CDN; it is an HTML-head element, and xml:base is gone from modern browsers. Relative
  URLs passed to fetch and XMLHttpRequest are resolved against that same root instead.

* A `<script src="...">` resolves against the DOCUMENT base, which the fetch shim does not
  touch. Without absolutising it the payload downloads from the CDN and then the loader
  script itself 404s against whatever host is serving the SVG. The `src` setter on
  HTMLScriptElement is patched to absolutise relative values.

Everything else -- canvas, WebGL, fetch, the CDN manifest -- is unchanged.
"""
import html
import os
import re
import sys

XHTML = "http://www.w3.org/1999/xhtml"

SHIM = """
// --- SVG document shims (see tools/make_svg_page.py) ---
(function () {
  var XHTML = 'http://www.w3.org/1999/xhtml';

  // createElement must produce HTML-namespaced elements, or a created <script> never runs.
  var svgCreate = document.createElement.bind(document);
  document.createElement = function (tag) {
    try { return document.createElementNS(XHTML, tag); }
    catch (e) { return svgCreate(tag); }
  };

  // SVG documents have no <base>.
  //
  // The HTML page redirects every relative fetch to the CDN with
  // <base href="https://cdn.jsdelivr.net/.../">. That element is HTML-head-only, and
  // xml:base is gone from modern browsers, so in an SVG the page fetched
  // "Build/....part000" relative to wherever the SVG was served and got a 404.
  // Resolving relative URLs against the same root reproduces what <base> did.
  var BASE = '__WEBPORT_BASE__';
  if (BASE) {
    var isAbsolute = function (u) { return /^[a-z][a-z0-9+.-]*:/i.test(u) || u.indexOf('//') === 0; };
    var realFetch = window.fetch && window.fetch.bind(window);
    if (realFetch) {
      window.fetch = function (input, init) {
        try {
          if (typeof input === 'string' && !isAbsolute(input)) {
            input = new URL(input, BASE).toString();
          } else if (input && typeof input === 'object' && input.url && !isAbsolute(input.url)) {
            input = new Request(new URL(input.url, BASE).toString(), input);
          }
        } catch (e) {}
        return realFetch(input, init);
      };
    }
    // A <script src="Build/..."> resolves against the DOCUMENT base, which fetch shims do
    // not touch -- the payload downloaded from the CDN but the loader script itself 404'd
    // against the page's own host. Absolutise relative script sources on assignment.
    try {
      var srcDesc = Object.getOwnPropertyDescriptor(HTMLScriptElement.prototype, 'src');
      if (srcDesc && srcDesc.set) {
        Object.defineProperty(HTMLScriptElement.prototype, 'src', {
          configurable: true,
          get: srcDesc.get,
          set: function (v) {
            try {
              if (typeof v === 'string' && !isAbsolute(v)) { v = new URL(v, BASE).toString(); }
            } catch (e) {}
            srcDesc.set.call(this, v);
          }
        });
      }
    } catch (e) {}

    // Unity's loader reaches for XMLHttpRequest in places too.
    var realOpen = XMLHttpRequest.prototype.open;
    XMLHttpRequest.prototype.open = function (method, url) {
      try {
        if (typeof url === 'string' && !isAbsolute(url)) {
          arguments[1] = new URL(url, BASE).toString();
        }
      } catch (e) {}
      return realOpen.apply(this, arguments);
    };
  }

  // document.body is null in an SVG document; point it at the real <body> inside the
  // foreignObject so the loader's appendChild/fullscreen/pointerlock calls land somewhere.
  var body = document.getElementById('svg-body');
  if (body) {
    try {
      Object.defineProperty(document, 'body', {
        configurable: true,
        get: function () { return body; }
      });
    } catch (e) {}
  }
})();
"""


def main(src, dst):
    page = open(src, encoding="utf-8").read()

    styles = re.findall(r"<style[^>]*>(.*?)</style>", page, re.S)
    scripts = re.findall(r"<script[^>]*>(.*?)</script>", page, re.S)

    body = re.search(r"<body[^>]*>(.*?)</body>", page, re.S)
    if not body:
        raise SystemExit("no <body> in " + src + " — expected a single-file HTML page")
    markup = body.group(1)
    # Strip the scripts out of the body; they are re-emitted once, in order, below.
    markup = re.sub(r"<script[^>]*>.*?</script>", "", markup, flags=re.S)

    # The body markup has to be well-formed XML inside the foreignObject. Void elements are
    # the only thing our own template uses that HTML lets you leave unclosed.
    for void in ("br", "hr", "img", "input", "meta", "link"):
        markup = re.sub(r"<" + void + r"([^>/]*)>", r"<" + void + r"\1/>", markup)

    for s in scripts:
        if "]]>" in s:
            raise SystemExit("script contains ]]> and cannot go in a CDATA section")

    # <base href> drives every relative fetch on the HTML page; carry its value into the
    # shim, which reimplements it (see the note in SHIM).
    base_tag = re.search(r'<base[^>]+href="([^"]+)"', page)
    base_href = base_tag.group(1) if base_tag else ""
    combined = SHIM.replace("__WEBPORT_BASE__", base_href) + "\n" + "\n".join(scripts)
    css = "\n".join(styles)

    # Built by concatenation, not %-formatting: the CSS is full of literal % values
    # (width: 100%) and percent-formatting chokes on them.
    svg = (
        '<?xml version="1.0" encoding="UTF-8"?>\n'
        '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"\n'
        '     width="100%" height="100%">\n'
        '  <foreignObject x="0" y="0" width="100%" height="100%">\n'
        '    <body xmlns="' + XHTML + '" id="svg-body">\n'
        "      <style>" + css + "</style>\n"
        + markup + "\n"
        "    </body>\n"
        "  </foreignObject>\n"
        '  <script type="application/ecmascript"><![CDATA[\n'
        + combined + "\n"
        "  ]]></script>\n"
        "</svg>\n"
    )

    open(dst, "w", encoding="utf-8").write(svg)

    # Fail here rather than in a browser: an SVG that is not well-formed renders as an XML
    # parse error and nothing else.
    import xml.dom.minidom
    try:
        xml.dom.minidom.parseString(svg.encode("utf-8"))
    except Exception as e:
        raise SystemExit("generated SVG is not well-formed XML: {0}".format(e))

    print("wrote {0} ({1:.1f} KB) - {2} style block(s), {3} script block(s), base {4!r}".format(
        dst, os.path.getsize(dst) / 1024.0, len(styles), len(scripts), base_href or "(none)"))


if __name__ == "__main__":
    if len(sys.argv) not in (2, 3):
        print(__doc__)
        raise SystemExit(2)
    source = sys.argv[1]
    # Default output sits beside the input with the extension swapped, so the common case is
    # a single argument.
    target = sys.argv[2] if len(sys.argv) == 3 else os.path.splitext(source)[0] + ".svg"
    if os.path.abspath(source) == os.path.abspath(target):
        raise SystemExit("refusing to overwrite the input: " + source)
    main(source, target)
