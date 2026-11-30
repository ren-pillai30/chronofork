import ast
import operator
import re
import httpx
from bs4 import BeautifulSoup
from ddgs import DDGS

HEADERS = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) ChronoFork/1.0"}

def get_weather_and_places(city: str, category: str = "cafe") -> str:
    """Fetch live current weather via Open-Meteo and nearby POIs via OpenStreetMap Overpass."""
    try:
        with httpx.Client(timeout=10.0, headers=HEADERS) as client:
            geo = client.get(
                "https://geocoding-api.open-meteo.com/v1/search",
                params={"name": city, "count": 1, "language": "en", "format": "json"},
            ).json()
            results = geo.get("results") or []
            if not results:
                return f"Could not geocode city: {city}"
            loc = results[0]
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

def web_search(query: str) -> str:
    """Search live web results via DuckDuckGo."""
    try:
        hits = []
        with DDGS() as ddgs:
            for r in ddgs.text(query, max_results=4):
                hits.append(f"- {r.get('title')}: {r.get('body')} (URL: {r.get('href')})")
        return "\n".join(hits) if hits else "Search error: No results found."
    except Exception as e:
        return f"Search error: {type(e).__name__}: {e}"

def fetch_webpage(url: str) -> str:
    """Fetch and strip clean readable text from a webpage URL."""
    try:
        with httpx.Client(timeout=10.0, follow_redirects=True, headers=HEADERS) as client:
            resp = client.get(url)
            resp.raise_for_status()
            soup = BeautifulSoup(resp.text, "html.parser")
            for tag in soup(["script", "style", "nav", "footer", "header"]):
                tag.decompose()
            text = re.sub(r"\s+", " ", soup.get_text(" ", strip=True))
            return text[:1800] if text else "Empty page content."
    except Exception as e:
        return f"Fetch error ({url}): {type(e).__name__}: {e}"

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
