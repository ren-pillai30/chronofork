import ast
import operator
import re
import xml.etree.ElementTree as ET
import httpx
from bs4 import BeautifulSoup
from ddgs import DDGS

HEADERS = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) ChronoFork/1.0"}

def _geocode_place(client: httpx.Client, place: str) -> dict | None:
    geo = client.get(
        "https://geocoding-api.open-meteo.com/v1/search",
        params={"name": place, "count": 1, "language": "en", "format": "json"},
    ).json()
    results = geo.get("results") or []
    return results[0] if results else None

def get_weather_and_places(city: str, category: str = "cafe") -> str:
    """Fetch live current weather via Open-Meteo and nearby POIs via OpenStreetMap Overpass."""
    try:
        with httpx.Client(timeout=10.0, headers=HEADERS) as client:
            loc = _geocode_place(client, city)
            if not loc:
                return f"Could not geocode city: {city}"
            lat, lon = loc["latitude"], loc["longitude"]

            weather = client.get(
                "https://api.open-meteo.com/v1/forecast",
                params={"latitude": lat, "longitude": lon, "current_weather": True},
            ).json().get("current_weather", {})

            overpass_query = f"""
            [out:json][timeout:8];
            (
              node["amenity"="{category}"](around:3500,{lat},{lon});
              node["tourism"="{category}"](around:3500,{lat},{lon});
            );
            out body 6;
            """
            osm = client.post("https://overpass-api.de/api/interpreter", data={"data": overpass_query}).json()
            places = [
                el.get("tags", {}).get("name")
                for el in osm.get("elements", [])
                if el.get("tags", {}).get("name")
            ][:5]

        return (
            f"Location: {loc.get('name')}, {loc.get('country')} ({lat}, {lon}) | "
            f"Weather: {weather.get('temperature')}°C, wind {weather.get('windspeed')} km/h | "
            f"Nearby {category}s: {', '.join(places) if places else 'None listed in OSM radius'}"
        )
    except Exception as e:
        return f"Weather/Places tool error: {type(e).__name__}: {e}"

def get_route_distance(origin: str, destination: str, mode: str = "driving") -> str:
    """Calculate real road/walking distance (km) and duration (minutes) between two cities or places."""
    try:
        profile = "foot" if mode.lower() in {"walk", "walking", "foot"} else "driving"
        with httpx.Client(timeout=10.0, headers=HEADERS) as client:
            src = _geocode_place(client, origin)
            dst = _geocode_place(client, destination)
            if not src or not dst:
                return f"Could not geocode origin '{origin}' or destination '{destination}'."

            url = (
                f"http://router.project-osrm.org/route/v1/{profile}/"
                f"{src['longitude']},{src['latitude']};{dst['longitude']},{dst['latitude']}"
            )
            data = client.get(url, params={"overview": "false"}).json()
            routes = data.get("routes") or []
            if not routes:
                return f"No route found between {origin} and {destination}."

            dist_km = round(routes[0]["distance"] / 1000.0, 1)
            dur_mins = round(routes[0]["duration"] / 60.0)
            hours, mins = divmod(dur_mins, 60)
            time_str = f"{hours}h {mins}m" if hours else f"{mins} mins"
            return (
                f"Route ({profile}): {src.get('name')} -> {dst.get('name')} | "
                f"Distance: {dist_km} km | Estimated travel time: {time_str}"
            )
    except Exception as e:
        return f"Route error: {type(e).__name__}: {e}"

def convert_currency(amount: float, from_currency: str, to_currency: str) -> str:
    """Convert money between currencies using live ECB exchange rates (e.g., USD to INR, EUR to JPY)."""
    try:
        src = from_currency.strip().upper()
        dst = to_currency.strip().upper()
        val = float(amount)
        if src == dst:
            return f"{val:.2f} {src} = {val:.2f} {dst}"
        with httpx.Client(timeout=10.0, headers=HEADERS) as client:
            resp = client.get(
                "https://api.frankfurter.app/latest",
                params={"amount": val, "from": src, "to": dst},
            )
            if resp.status_code != 200:
                return f"Currency conversion unavailable for {src} -> {dst} (HTTP {resp.status_code})."
            data = resp.json()
            converted = data.get("rates", {}).get(dst)
            if converted is None:
                return f"Unsupported currency pair: {src} -> {dst}"
            return f"{val:,.2f} {src} = {converted:,.2f} {dst} (Rate date: {data.get('date')})"
    except Exception as e:
        return f"Currency error: {type(e).__name__}: {e}"

def get_public_holidays(country_code: str, year: int = 2026) -> str:
    """Fetch official public holidays for a 2-letter ISO country code (e.g., IN, US, JP, DE, GB)."""
    try:
        code = country_code.strip().upper()
        yr = int(year)
        with httpx.Client(timeout=10.0, headers=HEADERS) as client:
            resp = client.get(f"https://date.nager.at/api/v3/PublicHolidays/{yr}/{code}")
            if resp.status_code != 200:
                return f"No holiday calendar returned for {code} in {yr} (HTTP {resp.status_code}). Use web_search instead."
            holidays = resp.json()
            if not holidays:
                return f"No holidays listed for {code} in {yr}. Use web_search for regional holidays."
            lines = [f"- {h.get('date')}: {h.get('name')} ({h.get('localName')})" for h in holidays[:15]]
            return f"Public Holidays for {code} ({yr}):\n" + "\n".join(lines)
    except Exception as e:
        return f"Holiday lookup error: {type(e).__name__}: {e}"

def web_search(query: str) -> str:
    """Search live web results via DuckDuckGo for current facts, products, prices, articles, and local info."""
    try:
        hits = []
        with DDGS() as ddgs:
            for r in ddgs.text(query, max_results=5):
                hits.append(f"- {r.get('title')}: {r.get('body')} (URL: {r.get('href')})")
        return "\n".join(hits) if hits else "Search error: No results found."
    except Exception as e:
        return f"Search error: {type(e).__name__}: {e}"

def fetch_webpage(url: str) -> str:
    """Fetch and extract clean main-article readable text from a webpage URL."""
    try:
        with httpx.Client(timeout=12.0, follow_redirects=True, headers=HEADERS) as client:
            resp = client.get(url)
            resp.raise_for_status()
            soup = BeautifulSoup(resp.text, "html.parser")
            for tag in soup(["script", "style", "nav", "footer", "header", "aside"]):
                tag.decompose()
            container = soup.find("article") or soup.find("main") or soup.body or soup
            text = re.sub(r"\s+", " ", container.get_text(" ", strip=True))
            return text[:3500] if text else "Empty page content."
    except Exception as e:
        return f"Fetch error ({url}): {type(e).__name__}: {e}"

def search_wikipedia(query: str) -> str:
    """Quick authoritative factual lookup on Wikipedia returning the top matching article summary."""
    try:
        with httpx.Client(timeout=10.0, headers=HEADERS) as client:
            search_resp = client.get(
                "https://en.wikipedia.org/w/api.php",
                params={"action": "opensearch", "search": query, "limit": 2, "format": "json"},
            ).json()
            titles = search_resp[1] if len(search_resp) > 1 else []
            if not titles:
                return f"Wikipedia: No article found for '{query}'."

            blocks = []
            for title in titles:
                summary = client.get(
                    f"https://en.wikipedia.org/api/rest_v1/page/summary/{title.replace(' ', '_')}"
                ).json()
                extract = summary.get("extract", "")
                page_url = summary.get("content_urls", {}).get("desktop", {}).get("page", "")
                if extract:
                    blocks.append(f"Title: {title}\nURL: {page_url}\nSummary: {extract[:1400]}")
            return "\n\n---\n\n".join(blocks) if blocks else f"Wikipedia: Empty summary for '{query}'."
    except Exception as e:
        return f"Wikipedia error: {type(e).__name__}: {e}"

def search_arxiv(query: str, max_results: int = 4) -> str:
    """Search academic papers and preprints on arXiv by keyword or topic."""
    try:
        limit = max(1, min(int(max_results), 6))
        with httpx.Client(timeout=12.0, headers=HEADERS) as client:
            resp = client.get(
                "http://export.arxiv.org/api/query",
                params={
                    "search_query": f"all:{query}",
                    "start": 0,
                    "max_results": limit,
                    "sortBy": "relevance",
                },
            )
            resp.raise_for_status()
            root = ET.fromstring(resp.text)
            ns = {"atom": "http://www.w3.org/2005/Atom"}
            entries = root.findall("atom:entry", ns)
            if not entries:
                return f"arXiv: No papers found for '{query}'."

            papers = []
            for entry in entries:
                title = re.sub(r"\s+", " ", (entry.findtext("atom:title", "", ns) or "")).strip()
                summary = re.sub(r"\s+", " ", (entry.findtext("atom:summary", "", ns) or "")).strip()
                published = (entry.findtext("atom:published", "", ns) or "")[:10]
                link = (entry.findtext("atom:id", "", ns) or "").strip()
                authors = [
                    a.findtext("atom:name", "", ns)
                    for a in entry.findall("atom:author", ns)[:3]
                ]
                papers.append(
                    f"- [{published}] {title} (Authors: {', '.join(authors)})\n"
                    f"  URL: {link}\n"
                    f"  Abstract: {summary[:650]}..."
                )
            return "\n\n".join(papers)
    except Exception as e:
        return f"arXiv error: {type(e).__name__}: {e}"

def search_hackernews(query: str, max_results: int = 5) -> str:
    """Search Hacker News discussions and engineering threads via Algolia HN API."""
    try:
        limit = max(1, min(int(max_results), 8))
        with httpx.Client(timeout=10.0, headers=HEADERS) as client:
            resp = client.get(
                "https://hn.algolia.com/api/v1/search",
                params={"query": query, "tags": "story", "hitsPerPage": limit},
            ).json()
            hits = resp.get("hits") or []
            if not hits:
                return f"Hacker News: No discussions found for '{query}'."

            items = []
            for h in hits:
                title = h.get("title") or "Untitled"
                points = h.get("points") or 0
                comments = h.get("num_comments") or 0
                created = (h.get("created_at") or "")[:10]
                url = h.get("url") or f"https://news.ycombinator.com/item?id={h.get('objectID')}"
                items.append(
                    f"- [{created} | {points} pts | {comments} comments] {title} (URL: {url})"
                )
            return "\n".join(items)
    except Exception as e:
        return f"Hacker News error: {type(e).__name__}: {e}"

_OPS = {
    ast.Add: operator.add,
    ast.Sub: operator.sub,
    ast.Mult: operator.mul,
    ast.Div: operator.truediv,
    ast.Pow: operator.pow,
    ast.USub: operator.neg,
}

def _eval_ast(node):
    if isinstance(node, ast.Constant) and isinstance(node.value, (int, float)):
        return node.value
    if isinstance(node, ast.BinOp) and type(node.op) in _OPS:
        return _OPS[type(node.op)](_eval_ast(node.left), _eval_ast(node.right))
    if isinstance(node, ast.UnaryOp) and type(node.op) in _OPS:
        return _OPS[type(node.op)](_eval_ast(node.operand))
    raise ValueError("Unsupported math expression")

def calculate_math(expression: str) -> str:
    """Safely evaluate basic arithmetic expressions via AST."""
    try:
        tree = ast.parse(expression.strip(), mode="eval")
        result = _eval_ast(tree.body)
        return f"{expression} = {round(result, 6)}"
    except Exception as e:
        return f"Math error: {e}"
