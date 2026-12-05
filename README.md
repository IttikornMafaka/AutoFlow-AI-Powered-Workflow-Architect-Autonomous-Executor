<<<<<<< HEAD
# AutoFlow

AutoFlow turns a project brief into an editable implementation plan. It designs the architecture, recommends a technology stack, and lays out tasks and dependencies on a React Flow canvas. Each generated task includes a deliverable and a check for completion.

- **Generate with AI** creates a draft from a brief and optional preferred technologies.
- **Suggested Tech** groups recommendations by category and explains each choice.
- **Apply draft** loads the plan in the editor. Undo can restore the previous graph.
- **Export JSON** saves an editable workflow. **Import JSON** reopens it. **Save as PNG** exports the diagram for sharing.

AutoFlow plans and visualizes work. People implement the tasks described by the workflow.

## How it works

```mermaid
flowchart LR
    User["Project brief and preferred technologies"] --> UI["Next.js editor"]
    UI --> Proxy["POST /api/plan"]
    Proxy --> API["FastAPI POST /plan"]
    subgraph Python["Python Planning Agent · LangGraph"]
        Generate["Generate architecture, stack, and tasks"]
        Validate["Validate task IDs, dependencies, and checks"]
        Layout["Build and lay out nodes and edges"]
        Generate --> Validate --> Layout
    end
    API --> Generate
    Generate <-->|Structured output| OpenAI["OpenAI Responses API"]
    Layout --> Preview["Preview draft and Suggested Tech"]
    Preview --> Apply["Apply draft"]
    Apply --> Canvas["Edit on canvas or export"]
```

The Next.js route validates the request and forwards it privately to FastAPI. The Python agent calls OpenAI once per generation, parses the structured plan with Pydantic, and checks dependencies before laying it out. Generated flows follow **Start → Design Architecture → Implementation and verification → END**. Independent tasks appear on parallel branches in the diagram, and all branches reach END.

| Area | Location |
| --- | --- |
| Workflow canvas, planner form, and Suggested Tech | `src/app/page.tsx` |
| Next.js proxy and request validation | `src/app/api/plan/route.js` |
| FastAPI, OpenAI call, and LangGraph planner | `ai/main.py` |
| Undo and redo | `src/app/workflow-history.ts` |
| PNG export | `src/app/workflow-png.ts` |

## Local development

Use **Node.js 24**, **Python 3.11 or later**, and **uv**. Run these commands from the repository root.

```powershell
npm ci
uv sync --locked --group dev
```

Create `ai/.env` locally and set `OPENAI_API_KEY`. The editor defaults to port 8001 for the planner. If you change the address, set `AI_PLANNER_URL` in `.env.local`. If you set an internal planner token, use the same value in both env files.

**Terminal 1 · Python planner**

```powershell
uv run --locked --group dev python -m uvicorn ai.main:app --host 127.0.0.1 --port 8001
```

**Terminal 2 · Next.js editor**

```powershell
npm run dev
```

Open [AutoFlow](http://localhost:3000). To check Python separately, open [FastAPI docs](http://127.0.0.1:8001/docs) or request [GET /health](http://127.0.0.1:8001/health). A successful health response confirms the planner is configured. Testing **Generate with AI** exercises the actual model call.

## Environment variables
=======
>>>>>>> 89399f5fa7f07f7e1832583863421e057b2d9121

| Variable | Process | Default or purpose |
| --- | --- | --- |
| `AI_PLANNER_URL` | Next.js server | `http://127.0.0.1:8001` locally. Use the private planner URL in production. |
| `PLANNER_INTERNAL_TOKEN` | Both servers | Shared secret. Required in a production deployment. Keep the value identical on both services. |
| `OPENAI_API_KEY` | Python only | Required for AI generation. |
| `OPENAI_MODEL` | Python only | `gpt-4o-mini`. If overridden, choose a model that supports Structured Outputs. |
| `PLANNER_CONCURRENCY` | Python only | `3` concurrent requests per worker. Supported values are 1–64. |

Set environment variables in the hosting platform's server-side environment or secret settings. Local env files and env templates are excluded from Git. Build the deployment from the repository source and committed lockfiles.

## Production

1. Install dependencies from the committed locks with `npm ci` and `uv sync --locked --group dev`. The Python project currently declares its runtime packages in the `dev` dependency group.
2. Run FastAPI as a managed service without auto-reload. Bind to loopback when both services share a host. On separate hosts, use a private network and set `AI_PLANNER_URL` accordingly.
3. Build and serve Next.js with `npm run build` followed by `npm start`. Configure the same `PLANNER_INTERNAL_TOKEN` on both services.
4. Terminate HTTPS at the gateway. Require user authentication and enforce per-user request limits on `POST /api/plan` before opening it to external users. The shared token authenticates Next.js to Python.
5. Check `GET /health`, then run **Generate with AI → Apply draft → Undo** using a real project brief. Verify JSON import/export and PNG export before release.

Monitor planner latency and status codes. A saturated worker returns `503` with `Retry-After`. An upstream timeout returns `504`. Size the total concurrency across Python workers against the OpenAI quota.
