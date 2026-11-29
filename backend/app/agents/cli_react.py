import os
import time
from dotenv import load_dotenv
from google import genai
from google.genai import types
from app.tools.basic_tools import calculate_math, web_search

load_dotenv(dotenv_path="../.env", override=True)
os.environ.pop("GOOGLE_API_KEY", None)

client = genai.Client(
    api_key=os.environ["GEMINI_API_KEY"],
    http_options=types.HttpOptions(timeout=25000),
)
TOOLS = {"web_search": web_search, "calculate_math": calculate_math}

def call_with_retry(model: str, history: list, config: types.GenerateContentConfig):
    for attempt in range(3):
        try:
            return client.models.generate_content(model=model, contents=history, config=config)
        except Exception as e:
            if attempt == 2:
                raise
            wait = 2 ** attempt
            print(f"[RETRY {attempt + 1}/2] Temporary error ({type(e).__name__}), waiting {wait}s...", flush=True)
            time.sleep(wait)

def run_agent(prompt: str, max_steps: int = 8):
    config = types.GenerateContentConfig(
        system_instruction="You are ChronoFork, a precise research agent. Use tools for current facts and math.",
        tools=[web_search, calculate_math],
        automatic_function_calling=types.AutomaticFunctionCallingConfig(disable=True),
        temperature=0.2,
    )
    history = [types.Content(role="user", parts=[types.Part.from_text(text=prompt)])]
    seen_calls = set()

    for step in range(1, max_steps + 1):
        print(f"\n--- Step {step} ---", flush=True)
        response = call_with_retry("gemini-3.5-flash-lite", history, config)
        candidate = response.candidates[0].content
        history.append(candidate)

        if not response.function_calls:
            print(f"\n[FINAL ANSWER]\n{response.text}")
            return

        response_parts = []
        for call in response.function_calls:
            call_sig = f"{call.name}:{call.args}"
            print(f"[ACTION] {call.name}({call.args})", flush=True)

            if call_sig in seen_calls:
                observation = "Error: Duplicate tool call detected. Use existing observations or try a different query."
            else:
                seen_calls.add(call_sig)
                observation = TOOLS[call.name](**call.args)

            print(f"[OBSERVATION] {observation[:220]}...", flush=True)
            response_parts.append(
                types.Part.from_function_response(name=call.name, response={"result": observation})
            )

        history.append(types.Content(role="user", parts=response_parts))

    print("\n[STOPPED] Max steps reached.")

if __name__ == "__main__":
    user_query = input("Ask ChronoFork: ")
    run_agent(user_query)
