### ChronoFork Deterministic Evaluation Benchmark

| Scenario | Provider | Status | Nodes | Tools Used | Faults | Tokens | Wall Latency |
| :--- | :--- | :---: | :---: | :--- | :---: | :---: | :---: |
| Arithmetic & Multi-Step Reasoning | `groq` | **PASS** | 4 | `calculate_math` | 0 | 934 | 1,808 ms |
| Arithmetic & Multi-Step Reasoning | `gemini` | **PASS** | 4 | `calculate_math` | 0 | 793 | 2,235 ms |
| Live Geo/Weather Retrieval | `groq` | **PASS** | 15 | `get_weather_and_places -> web_search -> get_weather_and_places -> web_search -> web_search -> web_search -> fetch_webpage` | 0 | 5,858 | 36,504 ms |
| Live Geo/Weather Retrieval | `gemini` | **PASS** | 12 | `get_weather_and_places -> web_search -> web_search -> web_search -> web_search` | 0 | 5,136 | 30,140 ms |
| Chaos 429 Rate-Limit Self-Healing | `groq` | **PASS** | 15 | `get_weather_and_places -> web_search -> fetch_webpage -> web_search -> fetch_webpage -> web_search -> web_search` | 1 | 9,336 | 20,127 ms |
| Chaos 429 Rate-Limit Self-Healing | `gemini` | **PASS** | 14 | `get_weather_and_places -> web_search -> web_search -> web_search -> web_search -> web_search` | 1 | 7,414 | 19,461 ms |
