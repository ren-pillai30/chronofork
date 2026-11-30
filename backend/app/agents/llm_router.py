import base64
import json
import os
import time
from dotenv import load_dotenv
from google import genai
from google.genai import types
from groq import Groq
from app.tools.live_tools import (
    calculate_math,
    convert_currency,
    fetch_webpage,
    get_public_holidays,
    get_route_distance,
    get_weather_and_places,
    search_arxiv,
    search_hackernews,
    search_wikipedia,
    web_search,
)

load_dotenv()

gemini_client = genai.Client(api_key=os.getenv("GEMINI_API_KEY"))
groq_client = Groq(api_key=os.getenv("GROQ_API_KEY"))

SYSTEM_PROMPT = (
    "You are ChronoFork, a practical AI assistant for everyday decisions, travel/budget planning, quick factual lookups, and deep research.\n"
    "1. DAILY LIFE & PLANNING: Help users plan trips, compare routes (get_route_distance), check weather/places (get_weather_and_places), "
    "convert prices/budgets (convert_currency), verify holiday schedules (get_public_holidays + web_search for regional dates), compare products/prices (web_search + fetch_webpage), and calculate splits or totals (calculate_math). "
    "Give concrete, actionable recommendations rather than vague advice.\n"
    "2. QUICK LOOKUPS: For direct factual questions or definitions, make 1 targeted tool call (search_wikipedia, web_search, convert_currency, etc.) and answer concisely.\n"
    "3. EXTENSIVE RESEARCH: For deep research or literature reviews, triangulate across search_arxiv (academic papers), search_hackernews (practitioner consensus), "
    "web_search, and fetch_webpage (reading top primary URLs in full), then synthesize a clear report with inline source links.\n"
    "4. RESILIENCE: NEVER repeat the exact same tool call with identical arguments. If a tool returns a 429, 503, or empty result, immediately pivot to an alternative tool."
)

TOOLS = {
    "web_search": web_search,
    "fetch_webpage": fetch_webpage,
    "search_wikipedia": search_wikipedia,
    "search_arxiv": search_arxiv,
    "search_hackernews": search_hackernews,
    "get_weather_and_places": get_weather_and_places,
    "get_route_distance": get_route_distance,
    "convert_currency": convert_currency,
    "get_public_holidays": get_public_holidays,
    "calculate_math": calculate_math,
}

OPENAI_TOOLS = [
    {
        "type": "function",
        "function": {
            "name": "web_search",
            "description": "Search the live web via DuckDuckGo for current facts, shopping comparisons, prices, news, articles, and local recommendations.",
            "parameters": {
                "type": "object",
                "properties": {
                    "query": {"type": "string", "description": "Search query"},
                },
                "required": ["query"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "fetch_webpage",
            "description": "Fetch and extract clean readable text (up to 3500 chars) from a webpage URL.",
            "parameters": {
                "type": "object",
                "properties": {
                    "url": {"type": "string", "description": "Full HTTP/HTTPS URL"},
                },
                "required": ["url"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "get_route_distance",
            "description": "Calculate real road or walking distance (km) and travel duration between two cities, neighborhoods, or landmarks.",
            "parameters": {
                "type": "object",
                "properties": {
                    "origin": {"type": "string", "description": "Starting city or place"},
                    "destination": {"type": "string", "description": "Destination city or place"},
                    "mode": {"type": "string", "description": "'driving' or 'walking'"},
                },
                "required": ["origin", "destination"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "convert_currency",
            "description": "Convert an amount between currencies using live exchange rates (e.g., USD to INR, EUR to GBP).",
            "parameters": {
                "type": "object",
                "properties": {
                    "amount": {"type": "number", "description": "Numeric amount to convert"},
                    "from_currency": {"type": "string", "description": "3-letter source currency code, e.g. USD"},
                    "to_currency": {"type": "string", "description": "3-letter target currency code, e.g. INR"},
                },
                "required": ["amount", "from_currency", "to_currency"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "get_public_holidays",
            "description": "Check official public holidays for a 2-letter ISO country code (e.g., IN, US, JP, GB, DE) and year.",
            "parameters": {
                "type": "object",
                "properties": {
                    "country_code": {"type": "string", "description": "2-letter ISO country code"},
                    "year": {"type": "integer", "description": "4-digit year, e.g. 2026"},
                },
                "required": ["country_code"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "get_weather_and_places",
            "description": "Get live current weather (temperature, wind) and nearby POIs (cafe, museum, park, restaurant, hospital) for a city.",
            "parameters": {
                "type": "object",
                "properties": {
                    "city": {"type": "string", "description": "City name, e.g. Bengaluru or Chennai"},
                    "category": {"type": "string", "description": "OSM amenity/tourism type: cafe, museum, park, restaurant, hospital"},
                },
                "required": ["city"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "search_wikipedia",
            "description": "Quick authoritative factual lookup on Wikipedia for concepts, entities, history, and definitions.",
            "parameters": {
                "type": "object",
                "properties": {
                    "query": {"type": "string", "description": "Topic or entity name"},
                },
                "required": ["query"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "search_arxiv",
            "description": "Search peer-reviewed computer science, AI, and scientific preprints on arXiv with abstracts and URLs.",
            "parameters": {
                "type": "object",
                "properties": {
                    "query": {"type": "string", "description": "Research topic, method, or paper keywords"},
                    "max_results": {"type": "integer", "description": "Number of papers to return (1-6, default 4)"},
                },
                "required": ["query"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "search_hackernews",
            "description": "Search Hacker News discussions, product reviews, and engineering threads.",
            "parameters": {
                "type": "object",
                "properties": {
                    "query": {"type": "string", "description": "Technology, product, or topic"},
                    "max_results": {"type": "integer", "description": "Number of threads to return (1-8, default 5)"},
                },
                "required": ["query"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "calculate_math",
            "description": "Safely evaluate arithmetic expressions for budgets, discounts, taxes, and splits.",
            "parameters": {
                "type": "object",
                "properties": {
                    "expression": {"type": "string", "description": "Math expression, e.g. (120 * 1.18) + 45"},
                },
                "required": ["expression"],
            },
        },
    },
]

def _serialize_gemini_content(content: types.Content) -> dict:
    parts_data = []
    for p in content.parts or []:
        item = {}
        if p.text is not None:
            item["text"] = p.text
        if p.function_call is not None:
            item["function_call"] = {
                "name": p.function_call.name,
                "args": dict(p.function_call.args or {}),
            }
        if getattr(p, "thought_signature", None):
            item["thought_signature"] = base64.b64encode(p.thought_signature).decode("ascii")
        if item:
            parts_data.append(item)
    return {"role": content.role, "parts": parts_data}

def _deserialize_gemini_content(data: dict) -> types.Content:
    parts = []
    for item in data.get("parts", []):
        sig = base64.b64decode(item["thought_signature"]) if "thought_signature" in item else None
        if "function_call" in item:
            fc = item["function_call"]
            parts.append(types.Part(function_call=types.FunctionCall(name=fc["name"], args=fc.get("args", {})), thought_signature=sig))
        elif "text" in item:
            parts.append(types.Part(text=item["text"], thought_signature=sig))
    return types.Content(role=data.get("role", "model"), parts=parts)

def _call_gemini(messages: list[dict], allow_tools: bool = True) -> dict:
    contents = []
    for m in messages:
        role = m["role"]
        if role == "user":
            contents.append(types.Content(role="user", parts=[types.Part.from_text(text=m["content"])]))
        elif role == "assistant":
            if m.get("gemini_content"):
                contents.append(_deserialize_gemini_content(m["gemini_content"]))
            else:
                parts = []
                if m.get("content"):
                    parts.append(types.Part.from_text(text=m["content"]))
                for tc in m.get("tool_calls", []):
                    parts.append(types.Part.from_function_call(name=tc["name"], args=tc["args"]))
                contents.append(types.Content(role="model", parts=parts))
        elif role == "tool":
            contents.append(
                types.Content(
                    role="user",
                    parts=[types.Part.from_function_response(name=m["name"], response={"result": m["content"]})],
                )
            )

    t0 = time.perf_counter()
    resp = gemini_client.models.generate_content(
        model="gemini-3.5-flash-lite",
        contents=contents,
        config=types.GenerateContentConfig(
            system_instruction=SYSTEM_PROMPT,
            tools=[
                web_search,
                fetch_webpage,
                search_wikipedia,
                search_arxiv,
                search_hackernews,
                get_weather_and_places,
                get_route_distance,
                convert_currency,
                get_public_holidays,
                calculate_math,
            ] if allow_tools else None,
            automatic_function_calling=types.AutomaticFunctionCallingConfig(disable=True),
            temperature=0.2,
        ),
    )
    latency_ms = int((time.perf_counter() - t0) * 1000)

    text_parts = []
    tool_calls = []
    raw_content = resp.candidates[0].content if resp.candidates else None
    if raw_content and raw_content.parts:
        for idx, part in enumerate(raw_content.parts):
            if part.text:
                text_parts.append(part.text)
            if part.function_call:
                tool_calls.append({
                    "id": f"call_{idx}",
                    "name": part.function_call.name,
                    "args": dict(part.function_call.args or {}),
                })

    tokens = getattr(resp.usage_metadata, "total_token_count", 0) or 0
    return {
        "content": "\n".join(text_parts).strip(),
        "tool_calls": tool_calls if allow_tools else [],
        "latency_ms": latency_ms,
        "tokens_used": tokens,
        "gemini_content": _serialize_gemini_content(raw_content) if raw_content else None,
    }

def _call_groq(messages: list[dict], allow_tools: bool = True) -> dict:
    oai_messages = [{"role": "system", "content": SYSTEM_PROMPT}]
    for m in messages:
        role = m["role"]
        if role == "user":
            oai_messages.append({"role": "user", "content": m["content"]})
        elif role == "assistant":
            msg = {"role": "assistant", "content": m.get("content") or ""}
            if m.get("tool_calls"):
                msg["tool_calls"] = [
                    {
                        "id": tc["id"],
                        "type": "function",
                        "function": {"name": tc["name"], "arguments": json.dumps(tc["args"])},
                    }
                    for tc in m["tool_calls"]
                ]
            oai_messages.append(msg)
        elif role == "tool":
            oai_messages.append({
                "role": "tool",
                "tool_call_id": m["tool_call_id"],
                "content": m["content"],
            })

    t0 = time.perf_counter()
    kwargs = {
        "model": "openai/gpt-oss-120b",
        "messages": oai_messages,
        "temperature": 0.2,
    }
    if allow_tools:
        kwargs["tools"] = OPENAI_TOOLS
        kwargs["tool_choice"] = "auto"

    resp = groq_client.chat.completions.create(**kwargs)
    latency_ms = int((time.perf_counter() - t0) * 1000)

    choice = resp.choices[0].message
    tool_calls = []
    if allow_tools and choice.tool_calls:
        for tc in choice.tool_calls:
            tool_calls.append({
                "id": tc.id,
                "name": tc.function.name,
                "args": json.loads(tc.function.arguments or "{}"),
            })

    tokens = getattr(resp.usage, "total_tokens", 0) or 0
    return {
        "content": (choice.content or "").strip(),
        "tool_calls": tool_calls,
        "latency_ms": latency_ms,
        "tokens_used": tokens,
    }

def generate_step(messages: list[dict], provider: str = "gemini", allow_tools: bool = True) -> dict:
    if provider == "groq":
        return _call_groq(messages, allow_tools=allow_tools)
    return _call_gemini(messages, allow_tools=allow_tools)
