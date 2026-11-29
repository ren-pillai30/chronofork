import httpx
import trafilatura

HEADERS = {"User-Agent": "ChronoFork-Agent/1.0"}

def fetch_webpage(url: str) -> str:
    """Fetch a webpage URL and extract its clean main text content."""
    try:
        with httpx.Client(timeout=12.0, follow_redirects=True, headers=HEADERS) as client:
            resp = client.get(url)
            resp.raise_for_status()
        text = trafilatura.extract(resp.text, include_comments=False, include_tables=True)
        if not text:
            return "Could not extract readable text from this URL."
        return text[:3500]
    except Exception as e:
        return f"Fetch error: {e}"

def get_weather_and_places(city: str, category: str = "tourism") -> str:
    """Get live current weather and nearby OpenStreetMap places (e.g., cafe, restaurant, museum, hotel, park) for a city."""
    try:
        with httpx.Client(timeout=12.0, headers=HEADERS) as client:
            geo = client.get(
                "https://geocoding-api.open-meteo.com/v1/search",
                params={"name": city, "count": 1, "format": "json"},
            ).json()
            if not geo.get("results"):
                return f"City not found: {city}"

            place = geo["results"][0]
            lat, lon = place["latitude"], place["longitude"]
            resolved_name = f"{place['name']}, {place.get('country', '')}"

            weather = client.get(
                "https://api.open-meteo.com/v1/forecast",
                params={"latitude": lat, "longitude": lon, "current_weather": "true"},
            ).json().get("current_weather", {})
            weather_str = f"{weather.get('temperature')}°C, windspeed {weather.get('windspeed')} km/h"

            tag_key = "tourism" if category.lower() in ("attraction", "sightseeing", "tourism", "museum") else "amenity"
            tag_val = "attraction" if category.lower() in ("attraction", "sightseeing", "tourism") else category.lower()
            overpass_query = f'[out:json][timeout:8];node(around:3500,{lat},{lon})["{tag_key}"="{tag_val}"];out 6;'

            names = []
            for endpoint in ("https://overpass-api.de/api/interpreter", "https://overpass.kumi.systems/api/interpreter"):
                try:
                    osm_resp = client.post(endpoint, data={"data": overpass_query})
                    if osm_resp.status_code == 200 and osm_resp.text.strip().startswith("{"):
                        names = [el["tags"]["name"] for el in osm_resp.json().get("elements", []) if el.get("tags", {}).get("name")]
                        break
                except Exception:
                    continue

            places_str = ", ".join(names[:6]) if names else f"OpenStreetMap busy for '{category}' (use web_search for {city} {category} names)"
            return (
                f"Location: {resolved_name} ({lat}, {lon})\n"
                f"Current Weather: {weather_str}\n"
                f"Nearby {category}: {places_str}"
            )
    except Exception as e:
        return f"Weather/Places error: {e}"
