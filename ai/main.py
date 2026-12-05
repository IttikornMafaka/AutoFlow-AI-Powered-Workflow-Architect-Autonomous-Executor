import asyncio
import json
import os
from contextlib import asynccontextmanager
from hmac import compare_digest
from pathlib import Path
from typing import Literal, TypedDict

from openai import APIError, APIStatusError, APITimeoutError, AsyncOpenAI
from dotenv import load_dotenv
from fastapi import FastAPI, Header, HTTPException
from langgraph.graph import END, START, StateGraph
from pydantic import BaseModel, ConfigDict, Field

load_dotenv()
load_dotenv(Path(__file__).with_name(".env"))


@asynccontextmanager
async def lifespan(app: FastAPI):
    concurrency = int(os.getenv("PLANNER_CONCURRENCY", "3"))
    if not 1 <= concurrency <= 64:
        raise ValueError("PLANNER_CONCURRENCY must be between 1 and 64.")

    app.state.plan_slots = asyncio.Semaphore(concurrency)
    app.state.internal_token = os.getenv("PLANNER_INTERNAL_TOKEN", "")
    api_key = os.getenv("OPENAI_API_KEY")
    if api_key:
        async with AsyncOpenAI(api_key=api_key, timeout=75, max_retries=0) as client:
            app.state.openai_client = client
            yield
    else:
        app.state.openai_client = None
        yield


app = FastAPI(title="AutoFlow Planning API", lifespan=lifespan)


@app.get("/health", include_in_schema=False)
async def health():
    if app.state.openai_client is None:
        raise HTTPException(status_code=503, detail="Planner is not configured.")
    return {"status": "ok"}

# รูปแบบข้อมูลที่หน้า AutoFlow ส่งเข้า POST /plan
class PlanRequest(BaseModel) : 
    prompt : str = Field(min_length=1,max_length=2000)
    preferred_technologies: str = Field(default="", max_length=500)


# รูปแบบของงานหนึ่งชิ้นที่ Qwen ต้องวางแผน
class Task(BaseModel) : 
    # ปฏิเสธฟิลด์ที่ไม่ได้กำหนดไว้ใน class นี้
    model_config = ConfigDict(extra="forbid")
    
    id : str 
    title : str 
    # Literal ตัวแปรสามารถรับค่าอะไรได้บ้างแบบเจาะจง
    kind : Literal["custom","frontend","backend","database","agent","mcp","input","process","prompt","embed","retrieve","evaluate","model","output"]
    description : str 
    tool : str 
    deliverable : str # ผลที่ควรได้เมื่อทำงานเสร็จ
    acceptance_check: str
    technology_reason: str
    depends_on : list[str] # ID ของงานที่ต้องเสร็จก่อนเริ่มงานนี้

class StackChoice(BaseModel):
    model_config = ConfigDict(extra="forbid")

    category: Literal["frontend", "backend", "language", "database", "ai", "infrastructure", "other"]
    name: str
    reason: str


class ArchitecturePlan(BaseModel):
    model_config = ConfigDict(extra="forbid")

    components: list[str]
    interfaces_and_data_flow: str
    technology_decisions: list[str]
    recommended_stack: list[StackChoice]
    design_check: str


class ProjectPlan(BaseModel) : 
    model_config = ConfigDict(extra="forbid")
    
    architecture: ArchitecturePlan
    project_summary : str 
    assumptions : list[str] # สมมติฐานที่ใช้เมื่อโจทย์มีข้อมูลไม่ครบ
    tasks : list[Task]
    
# ข้อมูลที่แต่ละขั้นของ LangGraph ส่งต่อกันระหว่างประมวลผล
# total=False หมายถึงไม่ต้องมีทุก key ตั้งแต่เริ่ม แต่ละขั้นจะเติมข้อมูลของตัวเอง
class PlannerState(TypedDict,total=False) : 
    prompt : str 
    preferred_technologies: str
    plan : ProjectPlan  
    levels : dict[str,int] # # ตำแหน่งคอลัมน์ของแต่ละงาน อ้างอิงด้วย ID
    workflow : dict
    
async def generate_plan(state: PlannerState):
    client = app.state.openai_client
    response = await client.responses.parse(
        model=os.getenv("OPENAI_MODEL", "gpt-4o-mini"),
        instructions=(
            "Design an implementation plan specifically for the project brief supplied in the input JSON. "
            "Write in the language of the brief. In architecture, identify the necessary components and what each owns, "
            "describe exactly how data or requests move between them, and justify specific technology choices against "
            "the project's requirements and constraints. Give a concrete check for reviewing the design. "
            "In recommended_stack, recommend one coherent project-wide stack by category. "
            "For web apps include the applicable frontend, backend, language, and database choices. "
            "Name concrete technologies such as Next.js, JavaScript, and PostgreSQL, with a project-specific reason. "
            "Omit categories not needed by the project, reuse applicable preferred technologies, and align task tools with this stack. "
            "Then return 1 to 24 implementation tasks at the smallest useful level of detail. "
            "Separate distinct implementation units such as data models, endpoints, screens, and integrations when relevant. "
            "Separate verification of the essential success and failure paths into its own task when the project warrants it. "
            "Start, architecture design, and END are added by AutoFlow, so exclude those from tasks. "
            "Cover every explicit requirement with a task or a stated assumption if clarification is needed. "
            "Scope the plan to the user's requested deliverable, budget, platform, and constraints. "
            "For each task, name the project-specific component or behavior being built, explain how to implement it, "
            "identify a concrete deliverable, and provide one observable acceptance check with an expected result. "
            "Include verification of the project's critical behavior and failure cases that follow from the brief. "
            "Add deployment only when it is requested or needed to deliver the project. "
            "Use unique task IDs and only real prerequisite task IDs in depends_on. "
            "Keep independent tasks parallel, minimize unnecessary components, and avoid circular dependencies. "
            "Honor applicable preferred technologies. Flag conflicts and important unknowns in assumptions. "
            "For technical tasks, give the exact name of a framework, library, service, or model in tool, "
            "and explain in technology_reason which project requirement it satisfies and how it fits the stack. "
            "Use an empty tool and technology_reason for tasks that need no technology recommendation. "
            "Describe assumptions honestly and avoid inventing external access or capabilities."
        ),
        input=json.dumps({
            "project_brief": state["prompt"],
            "preferred_technologies": state.get("preferred_technologies", ""),
        }, ensure_ascii=False),
        text_format=ProjectPlan,  # ให้ SDK แปลงผลลัพธ์เป็น Pydantic model เดิม
        max_output_tokens=8000,
        store=False,
    )

    if response.output_parsed is None:
        raise ValueError("OpenAI did not return a complete project plan.")

    return {"plan": response.output_parsed}

# ขั้นที่ 2 ตรวจความสัมพันธ์ของงานและคำนวณคอลัมน์ที่จะวางกล่อง
def validate_plan(state: PlannerState):
    plan = state["plan"]
    tasks = plan.tasks
    design = plan.architecture
    if (
        not design.components
        or any(not component.strip() for component in design.components)
        or not design.interfaces_and_data_flow.strip()
        or not design.design_check.strip()
    ):
        raise ValueError("The plan is missing architecture details.")
    by_id = {task.id: task for task in tasks}  # ใช้ ID ค้นหางาน

    # ตรวจจำนวนงาน และตรวจว่า ID ไม่ว่างและไม่ซ้ำ
    if not 1 <= len(tasks) <= 24:
        raise ValueError(f"Expected 1 to 24 tasks, but received {len(tasks)}.")
    if len(by_id) != len(tasks) or any(not task.id.strip() for task in tasks):
        raise ValueError("Task IDs must be unique and nonempty.")

    # ตรวจว่า dependency ทุกตัวอ้างถึงงานที่มีอยู่ และไม่ถูกระบุซ้ำ
    for task in tasks:
        required = (task.title, task.description, task.deliverable, task.acceptance_check)
        if any(not field.strip() for field in required):
            raise ValueError(f"Missing implementation details or acceptance check on task {task.id}.")
        if task.tool.strip() and not task.technology_reason.strip():
            raise ValueError(f"Missing reason for the recommended technology on task {task.id}.")
        if any(dep not in by_id for dep in task.depends_on):
            raise ValueError(f"Unknown dependency on task {task.id}.")
        if len(set(task.depends_on)) != len(task.depends_on):
            raise ValueError(f"Repeated dependency on task {task.id}.")

    levels = {}  # ID ของงาน → หมายเลขคอลัมน์
    remaining = dict(by_id)  # งานที่ยังไม่ได้จัดคอลัมน์

    while remaining:
        # เลือกงานที่งานก่อนหน้าทุกชิ้นมีคอลัมน์แล้ว
        ready = [
            task for task in remaining.values()
            if all(dep in levels for dep in task.depends_on)
        ]

        # ถ้ายังมีงานเหลือแต่ไม่มีงานไหนพร้อม แสดงว่ามีวงจร เช่น A รอ B และ B รอ A
        if not ready:
            raise ValueError("The plan contains a circular dependency.")

        for task in ready:
            # งานที่ไม่ต้องรออะไรอยู่คอลัมน์ 0
            # งานอื่นอยู่ถัดจากคอลัมน์ขวาสุดของงานที่ต้องรอ
            levels[task.id] = 1 + max(
                (levels[dep] for dep in task.depends_on), default=-1
            )
            del remaining[task.id]

    return {"levels": levels}


# ขั้นที่ 3 แปลงแผนให้เป็น nodes และ edges สำหรับ React Flow
def build_workflow(state: PlannerState):
    tasks = state["plan"].tasks
    levels = state["levels"]
    rows = {}
    nodes = []
    edges = []
    used_ids = {task.id for task in tasks}
    prerequisites = {dependency for task in tasks for dependency in task.depends_on}
    roots = [task.id for task in tasks if not task.depends_on]
    leaves = [task.id for task in tasks if task.id not in prerequisites]

    def add_node(node_id, kind, label, column, description="", tool="", technology_reason=""):
        row = rows.get(column, 0)
        rows[column] = row + 1
        nodes.append({
            "id": node_id,
            "type": "aiStep",
            "position": {"x": column * 300, "y": row * 220},
            "data": {
                "kind": kind, "label": label, "description": description, "tool": tool,
                **({"technologyReason": technology_reason} if tool.strip() and technology_reason.strip() else {}),
            },
        })

    def add_boundary(node_id, kind, label, column, description=""):
        while node_id in used_ids:
            node_id += "_"
        used_ids.add(node_id)
        add_node(node_id, kind, label, column, description)
        return node_id

    def connect(source, target):
        edges.append({
            "id": f"dependency-{len(edges)}",
            "source": source,
            "target": target,
            "sourceHandle": "right",
            "targetHandle": "left",
        })

    design = state["plan"].architecture
    architecture_details = [
        "Components:\n" + "\n".join(f"- {item}" for item in design.components),
        f"Interfaces and data flow:\n{design.interfaces_and_data_flow}",
    ]
    if design.technology_decisions:
        architecture_details.append(
            "Technology decisions:\n" + "\n".join(f"- {item}" for item in design.technology_decisions)
        )
    architecture_details.append(f"Architecture review:\n{design.design_check}")

    start = add_boundary("workflow-start", "start", "Start", 0)
    entry = add_boundary(
        "workflow-architecture", "custom", "Design Architecture", 1, "\n\n".join(architecture_details),
    )
    nodes[-1]["data"]["recommendedStack"] = [
        choice.model_dump() for choice in design.recommended_stack
        if choice.name.strip() and choice.reason.strip()
    ]
    connect(start, entry)
    first_task_column = 2
    for task in tasks:
        add_node(
            task.id, task.kind, task.title, levels[task.id] + first_task_column,
            "\n\n".join(filter(None, (
                task.description,
                f"Deliverable: {task.deliverable}",
                f"Acceptance check: {task.acceptance_check}",
                f"Why this technology: {task.technology_reason}" if task.technology_reason.strip() else "",
            ))),
            task.tool, task.technology_reason,
        )
        for dependency in task.depends_on:
            connect(dependency, task.id)
    for root in roots:
        connect(entry, root)

    end_column = max(levels.values()) + first_task_column + 1
    final_task = leaves[0]
    if len(leaves) > 1:
        final_task = add_boundary("workflow-completion", "custom", "Confirm completion", end_column)
        for leaf in leaves:
            connect(leaf, final_task)
        end_column += 1

    end = add_boundary("workflow-end", "end", "END", end_column)
    connect(final_task, end)
    return {"workflow": {"nodes": nodes, "edges": edges}}

# ลงทะเบียนขั้นตอนและกำหนดลำดับที่ LangGraph จะเรียก
planner = (
    StateGraph(PlannerState)
    .add_node("generate_plan", generate_plan)
    .add_node("validate_plan", validate_plan)
    .add_node("build_workflow", build_workflow)
    .add_edge(START, "generate_plan")
    .add_edge("generate_plan", "validate_plan")
    .add_edge("validate_plan", "build_workflow")
    .add_edge("build_workflow", END)
    .compile()  # เตรียมกราฟให้เรียกใช้งานได้
)


# endpoint ที่ Next.js เรียกเมื่อผู้ใช้กด Generate with AI
@app.post("/plan")
async def create_plan(request: PlanRequest, x_planner_token: str = Header(default="")):
    # ตัดช่องว่างหัวท้าย แล้วปฏิเสธโจทย์ที่มีแต่ช่องว่าง
    prompt = request.prompt.strip()
    if not prompt:
        raise HTTPException(status_code=422, detail="Enter a project description.")

    internal_token = app.state.internal_token
    if internal_token and not compare_digest(internal_token.encode(), x_planner_token.encode()):
        raise HTTPException(status_code=401, detail="Planner access denied.")
    if app.state.openai_client is None:
        raise HTTPException(status_code=503, detail="OpenAI API key is not configured.")

    slots = app.state.plan_slots
    try:
        await asyncio.wait_for(slots.acquire(), timeout=0.05)
    except TimeoutError as error:
        raise HTTPException(
            status_code=503, detail="The planner is busy. Try again shortly.",
            headers={"Retry-After": "3"},
        ) from error

    try:
        async with asyncio.timeout(80):
            result = await planner.ainvoke({
                "prompt": prompt,
                "preferred_technologies": request.preferred_technologies.strip(),
            })
    except (TimeoutError, APITimeoutError) as error:
        raise HTTPException(status_code=504, detail="The planner took too long. Try again.") from error
    except APIStatusError as error:
        if error.status_code == 429:
            headers = {}
            retry_after = error.response.headers.get("retry-after")
            if retry_after:
                headers["Retry-After"] = retry_after
            raise HTTPException(
                status_code=503, detail="OpenAI quota or rate limit reached.", headers=headers,
            ) from error
        raise HTTPException(
            status_code=502, detail=f"OpenAI returned HTTP {error.status_code}.",
        ) from error
    except APIError as error:
        raise HTTPException(
            status_code=502, detail="Could not complete the request to OpenAI.",
        ) from error
    except ValueError as error:
        raise HTTPException(status_code=502, detail=str(error)) from error
    finally:
        slots.release()
    # ส่งสรุป สมมติฐาน และแผนภาพที่หน้า AutoFlow ใช้แสดงร่าง
    return {
        "summary": result["plan"].project_summary,
        "assumptions": result["plan"].assumptions,
        "draft": result["workflow"],
    }
