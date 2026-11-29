import ast
import operator
from ddgs import DDGS

OPERATORS = {
    ast.Add: operator.add,
    ast.Sub: operator.sub,
    ast.Mult: operator.mul,
    ast.Div: operator.truediv,
    ast.Pow: operator.pow,
    ast.USub: operator.neg,
}
FUNCTIONS = {"abs": abs, "round": round, "min": min, "max": max}

def _eval_node(node):
    if isinstance(node, ast.Constant) and isinstance(node.value, (int, float)):
        return node.value
    if isinstance(node, ast.BinOp) and type(node.op) in OPERATORS:
        return OPERATORS[type(node.op)](_eval_node(node.left), _eval_node(node.right))
    if isinstance(node, ast.UnaryOp) and type(node.op) in OPERATORS:
        return OPERATORS[type(node.op)](_eval_node(node.operand))
    if isinstance(node, ast.Call) and isinstance(node.func, ast.Name) and node.func.id in FUNCTIONS:
        return FUNCTIONS[node.func.id](*[_eval_node(arg) for arg in node.args])
    raise ValueError("Unsupported math expression")

def calculate_math(expression: str) -> str:
    """Safely evaluate a math expression supporting +, -, *, /, **, abs(), round(), min(), max()."""
    try:
        tree = ast.parse(expression.strip(), mode="eval")
        result = _eval_node(tree.body)
        return str(round(result, 6))
    except Exception as e:
        return f"Math error: {e}"

def web_search(query: str) -> str:
    """Search the live web using DuckDuckGo and return top 4 snippets."""
    try:
        results = DDGS().text(query, max_results=4)
        if not results:
            return "No search results found."
        return "\n\n".join(
            f"Title: {r['title']}\nURL: {r['href']}\nSnippet: {r['body']}"
            for r in results
        )
    except Exception as e:
        return f"Search error: {e}"
