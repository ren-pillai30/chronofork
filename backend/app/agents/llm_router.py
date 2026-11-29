import json
import os
import time
from dotenv import load_dotenv
from google import genai
from google.genai import types
from groq import Groq
from app.tools.basic_tools import calculate_math, web_search
from app.tools.web_and_geo import fetch_webpage, get_weather_and_places

load_dotenv(dotenv_path="../.env", override=True)
os.environ.pop("GOOGLE_API_KEY", None)

TOOLS = {
    "web_search": web_search,
    "fetch_webpage": fetch_webpage,
    "get_weather_and_places": get_weather_and_places,
    "calculate_math": calculate_math,
}

TOOL_SCHEMAS = [
    {
        "name": "web_search",
        "description": "Search the live web using DuckDuckGo and return top 4 snippets with URLs.",
        "parameters": {
            "type": "object",
            "properties": {"query": {"type": "string", "description": "Search query"}},
            "required": ["query"],
        },
    },
    {
        "name": "fetch_webpage",
        "description": "Fetch a webpage URL and extract its clean readable main text.",
        "parameters": {
            "type": "object",
            "properties": {"url": {"type": "string", "description": "Full http/https URL"}},
            "required": ["url"],
        },
    },
    {
        "name": "get_weather_and_places",
        "description": "Get live current weather and nearby places (cafe, restaurant, museum, hotel, park) for a city.",
        "parameters": {
            "type": "object",
            "properties": {
                "city": {"type": "string", "description": "City name"},
                "category": {"type": "string", "description": "Place type such as cafe, museum, hotel, park"},
            },
            "required": ["city", "category"],
        },
    },
    {
        "name": "calculate_math",
        "description": "Safely evaluate arithmetic expressions supporting +, -, *, /, **, abs(), round(), min(), max().",
        "parameters": {
            "type": "object",
            "properties": {"expression": {"type": "string", "description": "Math expression"}},
            "required": ["expression"],
        },
    },
]

SYSTEM_PROMPT = (
    "You are ChronoFork, a precise research and decision agent. "
    "Use web_search to find URLs and facts, fetch_webpage to read full details when snippets are incomplete, "
    "get_weather_and_places for live weather and local venues, and calculate_math for exact math."
)

def _call_gemini(messages: list[dict]) -> dict:
    client = genai.Client(api_key=os.environ["GEMINI_API_KEY"], http_options=types.HttpOptions(timeout=25000))
    gemini_tools = [types.Tool(function_declarations=[types.FunctionDeclaration(**s) for s in TOOL_SCHEMAS])]
    contents = []
    for m in messages:
        if m["role"] == "user":
            contents.append(types.Content(role="user", parts=[types.Part.from_text(text=m["content"])]))
        elif m["role"] == "assistant":
            if m.get("gemini_content"):
                contents.append(types.Content.model_validate(m["gemini_content"]))
            else:
                parts = []
                if m.get("content"):
                    parts.append(types.Part.from_text(text=m["content"]))
                for tc in m.get("tool_calls", []):
                    parts.append(types.Part.from_function_call(name=tc["name"], args=tc["args"]))
                contents.append(types.Content(role="model", parts=parts))
        elif m["role"] == "tool":
            contents.append(
                types.Content(
                    role="user",
                    parts=[types.Part.from_function_response(name=m["name"], response={"result": m["content"]})],
                )
            )

    res = client.models.generate_content(
        model="gemini-3.5-flash-lite",
        contents=contents,
        config=types.GenerateContentConfig(
            system_instruction=SYSTEM_PROMPT,
            tools=gemini_tools,
            automatic_function_calling=types.AutomaticFunctionCallingConfig(disable=True),
            temperature=0.2,
        ),
    )
    candidate_content = res.candidates[0].content
    text_parts = [p.text for p in (candidate_content.parts or []) if getattr(p, "text", None)]
    tool_calls = [{"id": f"call_{i}", "name": fc.name, "args": dict(fc.args)} for i, fc in enumerate(res.function_calls or [])]
    tokens = getattr(res.usage_metadata, "total_token_count", 0) or 0
    return {
        "content": "\n".join(text_parts),
        "tool_calls": tool_calls,
        "tokens_used": tokens,
        "gemini_content": candidate_content.model_dump(mode="json", exclude_none=True),
    }

def _call_groq(messages: list[dict]) -> dict:
    client = Groq(api_key=os.environ["GROQ_API_KEY"], timeout=25.0)
    groq_tools = [{"type": "function", "function": s} for s in TOOL_SCHEMAS]
    formatted = [{"role": "system", "content": SYSTEM_PROMPT}]
    for m in messages:
        if m["role"] in ("user", "assistant"):
            msg = {"role": m["role"], "content": m.get("content") or ""}
            if m.get("tool_calls"):
                msg["tool_calls"] = [
                    {"id": tc["id"], "type": "function", "function": {"name": tc["name"], "arguments": json.dumps(tc["args"])}}
                    for tc in m["tool_calls"]
                ]
            formatted.append(msg)
        elif m["role"] == "tool":
            formatted.append({"role": "tool", "tool_call_id": m["tool_call_id"], "content": m["content"]})

    res = client.chat.completions.create(
        model="openai/gpt-oss-120b", messages=formatted, tools=groq_tools, temperature=0.2
    )
    choice = res.choices[0].message
    tool_calls = [
        {"id": tc.id, "name": tc.function.name, "args": json.loads(tc.function.arguments or "{}")}
        for tc in (choice.tool_calls or [])
    ]
    tokens = getattr(res.usage, "total_tokens", 0) or 0
    return {"content": choice.content or "", "tool_calls": tool_calls, "tokens_used": tokens}

def generate_step(messages: list[dict], provider: str = "gemini") -> dict:
    fn = _call_groq if provider == "groq" else _call_gemini
    for attempt in range(3):
        t0 = time.perf_counter()
        try:
            out = fn(messages)
            out["latency_ms"] = int((time.perf_counter() - t0) * 1000)
            return out
        except Exception as e:
            if attempt == 2:
                raise
            wait = 2 ** attempt
            print(f"[RETRY {attempt + 1}/2] {provider} error ({type(e).__name__}), waiting {wait}s...", flush=True)
            time.sleep(wait)
