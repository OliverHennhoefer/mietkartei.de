"""Builds only the public static homepage for Cloudflare."""

import hashlib
import html
import json
import re
import subprocess
from datetime import datetime, timedelta, timezone
from pathlib import Path
from shutil import copyfile, copytree, rmtree

from build_guides import build_guides, json_ld
from build_reference_cases import build_reference_cases


ROOT = Path(__file__).resolve().parents[1]
OUTPUT = ROOT / "dist" / "homepage"
if OUTPUT.exists():
    rmtree(OUTPUT)
OUTPUT.mkdir(parents=True)

for filename in (
    "index.html",
    "impressum/index.html",
    "datenschutz/index.html",
    "auftragsverarbeitung/index.html",
    "fragen/index.html",
    "nebenkostenabrechnung/index.html",
    "nebenkostenabrechnung/erstellen/index.html",
    "preise/index.html",
    "styles.css",
    "robots.txt",
    "sitemap.xml",
    "llms.txt",
    ".well-known/security.txt",
    "_headers",
    "_redirects",
    "assets/social.png",
    "assets/social-nebenkostenabrechnung.png",
    "assets/rechenbeispiele.js",
    "assets/film.js",
    "assets/highlighter.js",
):
    destination = OUTPUT / filename
    destination.parent.mkdir(parents=True, exist_ok=True)
    copyfile(ROOT / "website" / filename, destination)

(OUTPUT / "assets" / "screenshots").mkdir(parents=True, exist_ok=True)
for screenshot in sorted((ROOT / "website" / "assets" / "screenshots").glob("*.png")):
    copyfile(screenshot, OUTPUT / "assets" / "screenshots" / screenshot.name)

# The introduction film (rendered from video/): its poster on the homepage stage and the
# preview the README links from.
for filename in ("mietkartei-einfuehrung.mp4", "buehne.webp", "vorschau.webp"):
    destination = OUTPUT / "assets" / "film" / filename
    destination.parent.mkdir(parents=True, exist_ok=True)
    copyfile(ROOT / "website" / "assets" / "film" / filename, destination)

for filename in (
    "mark.svg",
    "mark-white.svg",
    "lockup-highlight.svg",
    "lockup-highlight-white.svg",
    "favicon.svg",
    "apple-touch-icon.png",
):
    destination = OUTPUT / "assets" / "brand" / filename
    destination.parent.mkdir(parents=True, exist_ok=True)
    copyfile(ROOT / "assets" / "brand" / filename, destination)

# RFC 9116 makes an expired security.txt invalid, so the build fails a month before it runs out.
expires = re.search(r"^Expires: (\S+)$", (OUTPUT / ".well-known" / "security.txt").read_text(), re.M)
if not expires or datetime.fromisoformat(expires[1]) < datetime.now(timezone.utc) + timedelta(days=30):
    raise ValueError("website/.well-known/security.txt: move Expires up to a year ahead")

# Browsers without SVG favicons (Safari) and crawlers ask for /favicon.ico at the root.
copyfile(ROOT / "assets" / "brand" / "favicon.ico", OUTPUT / "favicon.ico")

for filename in ("Geist.woff2", "OFL.txt"):
    destination = OUTPUT / "assets" / "fonts" / "geist" / filename
    destination.parent.mkdir(parents=True, exist_ok=True)
    copyfile(ROOT / "assets" / "brand" / "fonts" / "geist" / filename, destination)



def add_faq_json_ld(page: Path) -> None:
    """Adds a FAQPage block built from the questions on the page, so both stay in step."""
    text = page.read_text(encoding="utf-8")
    pairs = re.findall(r'<div class="faq-item">\s*<h3>(.*?)</h3>\s*<p>(.*?)</p>', text, re.S)
    path = f"/{page.relative_to(OUTPUT).parent.as_posix()}/"
    if not pairs:
        raise ValueError(f"website{path}index.html: missing FAQ items")
    plain = lambda fragment: html.unescape(re.sub(r"<[^>]+>", "", fragment)).strip()
    faq = {
        "@context": "https://schema.org",
        "@type": "FAQPage",
        "@id": f"https://mietkartei.de{path}#faq",
        "url": f"https://mietkartei.de{path}",
        "inLanguage": "de-DE",
        "mainEntity": [
            {"@type": "Question", "name": plain(q), "acceptedAnswer": {"@type": "Answer", "text": plain(a)}}
            for q, a in pairs
        ],
    }
    block = f'<script type="application/ld+json">{json_ld(faq)}</script>\n    <link rel="stylesheet"'
    page.write_text(text.replace('<link rel="stylesheet"', block, 1), encoding="utf-8")


def fingerprint_screenshots(page: Path) -> None:
    """Appends a content hash to the screenshot URLs, so a retaken screenshot is not served from
    the one-day browser cache of /assets/ under its old name."""
    def versioned(match: re.Match) -> str:
        digest = hashlib.sha256((OUTPUT / match[1].lstrip("/")).read_bytes()).hexdigest()[:10]
        return f'src="{match[1]}?v={digest}"'

    text = page.read_text(encoding="utf-8")
    page.write_text(re.sub(r'src="(/?assets/screenshots/[\w-]+\.png)"', versioned, text), encoding="utf-8")


def build_statement_tool(page: Path) -> None:
    """Builds the free statement tool from the app's sources (app/src/statement-tool/, with the
    app's computation and letter) and links its script and styles in place of the
    <!-- statement-tool --> marker. Needs the app's dependencies: npm ci --prefix app."""
    if not (ROOT / "app" / "node_modules").is_dir():
        raise SystemExit("The statement tool is built from app/: run `npm ci --prefix app` first.")
    subprocess.run(["npm", "run", "--silent", "build:statement-tool", "--prefix", "app"], cwd=ROOT, check=True)
    built = ROOT / "dist" / "statement-tool"
    copytree(built / "assets", OUTPUT / "assets", dirs_exist_ok=True)
    manifest = json.loads((built / ".vite" / "manifest.json").read_text(encoding="utf-8"))
    entry = manifest["src/statement-tool/main.ts"]
    tags = [f'<link rel="stylesheet" href="/{css}">' for css in entry.get("css", [])]
    tags.append(f'<script type="module" src="/{entry["file"]}"></script>')
    text = page.read_text(encoding="utf-8")
    if text.count("    <!-- statement-tool -->\n") != 1:
        raise ValueError(f"{page.relative_to(OUTPUT)}: needs one <!-- statement-tool --> marker")
    page.write_text(text.replace("<!-- statement-tool -->", "\n    ".join(tags)), encoding="utf-8")


def frame_pages() -> None:
    """Puts the one header and footer of website/_header.html and _footer.html into every page,
    so no page drifts from the others, and marks the footer link of the page itself."""
    header = (ROOT / "website" / "_header.html").read_text(encoding="utf-8")
    footer = (ROOT / "website" / "_footer.html").read_text(encoding="utf-8")
    for page in OUTPUT.rglob("*.html"):
        text = page.read_text(encoding="utf-8")
        if text.count("      <!-- header -->\n") != 1 or text.count("      <!-- footer -->\n") != 1:
            raise ValueError(f"{page.relative_to(OUTPUT)}: needs one <!-- header --> and one <!-- footer --> marker")
        folder = page.relative_to(OUTPUT).parent.as_posix()
        path = "/" if folder == "." else f"/{folder}/"
        own = footer.replace(f'<a href="{path}">', f'<a href="{path}" aria-current="page">')
        page_header = (
            re.sub(r'\s*<source media="\(prefers-color-scheme: dark\)"[^>]*>\n', "\n", header)
            if path == "/"
            else header
        )
        text = text.replace("      <!-- header -->\n", page_header).replace("      <!-- footer -->\n", own)
        page.write_text(text, encoding="utf-8")


def build_releases() -> None:
    """Writes releases.json from CHANGELOG.md so self-hosted instances can check for new stable
    releases and show German patch notes without hitting the GitHub REST API rate limit."""
    allowed_headings = {"Neu", "Geändert", "Behoben", "Sicherheit", "Entfernt", "Inkompatibel"}
    version_heading = re.compile(r"^## \[(\d+\.\d+\.\d+)\] - (\d{4}-\d{2}-\d{2})\s*$")
    max_releases = 50
    max_bytes = 480 * 1024
    releases: list[dict] = []
    seen: set[str] = set()
    current_release: dict | None = None
    current_section: dict | None = None

    for number, raw_line in enumerate((ROOT / "CHANGELOG.md").read_text(encoding="utf-8").splitlines(), 1):
        line = raw_line.rstrip()
        if line.startswith("## "):
            current_section = None
            if line.strip() == "## [Unveröffentlicht]":
                current_release = None
                continue
            match = version_heading.match(line)
            if not match:
                raise ValueError(f"CHANGELOG.md:{number}: unexpected version heading {line!r}")
            version, release_date = match.groups()
            try:
                datetime.strptime(release_date, "%Y-%m-%d")
            except ValueError as cause:
                raise ValueError(f"CHANGELOG.md:{number}: invalid date {release_date!r}") from cause
            if version in seen:
                raise ValueError(f"CHANGELOG.md:{number}: duplicate version {version}")
            seen.add(version)
            current_release = {
                "version": version,
                "date": release_date,
                "url": f"https://github.com/OliverHennhoefer/mietkartei.de/releases/tag/v{version}",
                "sections": [],
            }
            releases.append(current_release)
            continue
        if current_release is None:
            continue
        if line.startswith("### "):
            heading = line[4:].strip()
            if heading not in allowed_headings:
                raise ValueError(f"CHANGELOG.md:{number}: unexpected section heading {heading!r}")
            current_section = {"title": heading, "items": []}
            current_release["sections"].append(current_section)
            continue
        if current_section is None:
            continue
        bullet = re.match(r"^-\s+(.+)$", line)
        if bullet:
            current_section["items"].append(bullet.group(1).strip())
            continue
        if not current_section["items"]:
            continue
        sub_bullet = re.match(r"^\s{2,}-\s+(.+)$", line)
        if sub_bullet:
            current_section["items"][-1] = f"{current_section['items'][-1]}\n- {sub_bullet.group(1).strip()}"
        elif re.match(r"^\s{2,}\S", line):
            current_section["items"][-1] = f"{current_section['items'][-1]} {line.strip()}"

    if not releases:
        raise ValueError("CHANGELOG.md: no published releases found")
    for release in releases:
        release["sections"] = [section for section in release["sections"] if section["items"]]
        if not release["sections"]:
            raise ValueError(f"CHANGELOG.md: version {release['version']} has no entries")

    payload = json.dumps(
        {"releases": releases[:max_releases]},
        ensure_ascii=False,
        separators=(",", ":"),
    ) + "\n"
    size = len(payload.encode("utf-8"))
    if size > max_bytes:
        raise ValueError(f"releases.json is {size} bytes, exceeding the {max_bytes}-byte budget")
    (OUTPUT / "releases.json").write_text(payload, encoding="utf-8")


add_faq_json_ld(OUTPUT / "fragen" / "index.html")
add_faq_json_ld(OUTPUT / "nebenkostenabrechnung" / "index.html")
add_faq_json_ld(OUTPUT / "nebenkostenabrechnung" / "erstellen" / "index.html")
build_statement_tool(OUTPUT / "nebenkostenabrechnung" / "erstellen" / "index.html")
fingerprint_screenshots(OUTPUT / "index.html")
fingerprint_screenshots(OUTPUT / "nebenkostenabrechnung" / "index.html")
fingerprint_screenshots(OUTPUT / "nebenkostenabrechnung" / "erstellen" / "index.html")
build_guides(ROOT / "website", OUTPUT)
build_reference_cases(ROOT / "website", OUTPUT)
build_releases()
frame_pages()

print(f"Homepage built: {OUTPUT}")
