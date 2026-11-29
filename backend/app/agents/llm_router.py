import base64
import json
import os
import time
from dotenv import load_dotenv
from google import genai
from google.genai import types
from groq import Groq
from app.tools.live_tools import calculate_math, fetch_webpage, get_weather_and_places, web_search

load_dotenv()

gemini_client = genai.Client(api_key=os.getenv("GEMINI_API_KEY"))
groq_client = Groq(api_key=os.getenv("GROQ_API_KEY"))

SYSTEM_PROMPT = (
    "You are ChronoFork's autonomous research agent. "
    "Use tools to verify live facts rather than guessing. "
    "NEVER call the same tool with identical arguments twice. "
    "If a tool returns a 429, 503, or empty result, immediately switch tools or synthesize from what you already have."
)

TOOLS = {
    "get_weather_and_places": get_weather_and_places,
    "web_search": web_search,
    "fetch_webpage": fetch_webpage,
    "calculate_math": calculate_math,
}

OPENAI_TOOLS = [
    {
        "type": "function",
        "function": {
            "name": "get_weather_and_places",
            "description": "Get live current weather (temperature, wind) and real nearby POIs (cafe, museum, park, restaurant, hospital) for a city.",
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
            "name": "web_search",
            "description": "Search the live web via DuckDuckGo for current facts, news, or entities.",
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
            "description": "Fetch and extract clean readable text from a URL.",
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
            "name": "calculate_math",
            "description": "Safely evaluate arithmetic expressions.",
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
            tools=[get_weather_and_places, web_search, fetch_webpage, calculate_math] if allow_tools else None,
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
