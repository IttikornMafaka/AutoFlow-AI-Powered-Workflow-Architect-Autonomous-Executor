"use client";

import { createContext, memo, useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useReducer, useRef, useState, type ChangeEvent, type FormEvent } from "react";
import {
  addEdge, Background, BaseEdge, ConnectionMode, Controls, getSmoothStepPath,
  Handle, MiniMap, Position, useUpdateNodeInternals,
  ReactFlow,
  type Connection, type Edge, type EdgeChangeset, type EdgeProps, type Node, type NodeChangeset, type NodeProps,
} from "@xyflow/react";
import { z } from "zod";
import { workflowHistory } from "./workflow-history";
import { downloadFile, renderWorkflowPng } from "./workflow-png";
import "@xyflow/react/dist/style.css";

const catalog = {
  custom: { label: "Custom Node", icon: "◇", color: "#dbc8f5", detail: "Define your own step" },

  frontend: { label: "Frontend", icon: "▣", color: "#68dcf5", detail: "React, Next.js, or Vue" },
  backend: { label: "Backend", icon: "⚙", color: "#89a9ff", detail: "FastAPI, NestJS, or Django" },
  database: { label: "Database", icon: "▤", color: "#78e1b1", detail: "PostgreSQL, Redis, or MongoDB" },
  mcp: { label: "MCP", icon: "⟐", color: "#ffa9cb", detail: "Connect an MCP server" },
  agent: { label: "AI Agent", icon: "✧", color: "#c3a4ff", detail: "Plan, reason, and use tools" },
  start: { label: "Start", icon: "▶", color: "#82edbc", detail: "One outgoing connection from any side" },
  end: { label: "End", icon: "■", color: "#ffabbb", detail: "One incoming connection" },
  input: { label: "Data Input", icon: "↳", color: "#66d9ff", detail: "PDF, text, or JSON" },
  process: { label: "Preprocessing", icon: "≋", color: "#94a9fb", detail: "Extract, clean, and chunk" },
  embed: { label: "Embeddings", icon: "⠿", color: "#c095ff", detail: "Convert text to vectors" },
  retrieve: { label: "Retrieval", icon: "⌕", color: "#56e2ba", detail: "Search a vector index" },
  prompt: { label: "Prompt", icon: "❯", color: "#ffb97d", detail: "Compose model instructions" },
  model: { label: "LLM", icon: "✦", color: "#b29aff", detail: "Generate structured output" },
  evaluate: { label: "Evaluation", icon: "✓", color: "#f5d470", detail: "Check quality and grounding" },
  output: { label: "Output", icon: "↗", color: "#81e5a4", detail: "Report, Markdown, or JSON" },
} as const;

const kind = z.enum(["start", "end", "input", "process", "embed", "retrieve", "prompt", "model", "evaluate", "output", "frontend", "backend", "database", "mcp", "agent", "custom"]);
const libraryGroups = [
  { label: "Architecture", items: ["frontend", "backend", "database"] },
  { label: "AI & Tools", items: ["agent", "mcp", "prompt", "model", "embed", "retrieve", "evaluate"] },
  { label: "Workflow", items: ["custom", "start", "input", "process", "output", "end"] },
] as const satisfies ReadonlyArray<{ label: string; items: readonly z.infer<typeof kind>[] }>;

const stackCategories = {
  frontend: "Frontend",
  backend: "Backend",
  language: "Language",
  database: "Database",
  ai: "AI",
  infrastructure: "Infrastructure",
  other: "Other",
} as const;
const stackChoiceSchema = z.object({
  category: z.enum(["frontend", "backend", "language", "database", "ai", "infrastructure", "other"]),
  name: z.string(),
  reason: z.string(),
});

const stepSchema = z.object({
  id: z.string(),
  type: z.literal("aiStep"),
  position: z.object({ x: z.number(), y: z.number() }),
  data: z.object({ kind, label: z.string(), description: z.string(), tool: z.string(), technologyReason: z.string().optional(), recommendedStack: z.array(stackChoiceSchema).optional(), connectionMode: z.enum(["single", "multiple"]).optional() }),
});
const graphSchema = z.object({
  nodes: z.array(stepSchema),
  edges: z.array(z.object({
    id: z.string(),
    source: z.string(),
    target: z.string(),
    sourceHandle: z.string().nullish(),
    targetHandle: z.string().nullish(),
  })),
});
type Graph = z.infer<typeof graphSchema>;
const generatedPlanSchema = z.object({
  summary: z.string(),
  assumptions: z.array(z.string()),
  draft: graphSchema,
});
type GeneratedPlan = z.infer<typeof generatedPlanSchema>;
const workflowFileSchema = z.object({
  format: z.literal("autoflow.workflow"),
  version: z.literal(1),
  workflow: graphSchema,
});

function isValidGraph({ nodes, edges }: Graph) {
  const nodeIds = new Set(nodes.map((node) => node.id));
  const edgeIds = new Set(edges.map((edge) => edge.id));
  return nodeIds.size === nodes.length && edgeIds.size === edges.length
    && nodes.every((node) => node.id.trim())
    && edges.every((edge) => edge.id.trim() && nodeIds.has(edge.source) && nodeIds.has(edge.target));
}

type Step = Node<z.infer<typeof stepSchema>["data"], "aiStep">;

function step(id: string, kind: Step["data"]["kind"], label: string, x: number, y: number, tool = ""): Step {
  return { id, type: "aiStep", position: { x, y }, data: { kind, label, description: kind === "custom" ? "" : catalog[kind].detail, tool } };
}

const defaults = {
  nodes: [
    step("start", "start", "Start", -260, 0),
    step("pdf", "input", "Source documents", 0, 0, "PDF"),
    step("chunks", "process", "Extract & chunk", 260, 0, "Text splitter"),
    step("vectors", "embed", "Encode chunks", 520, 0, "Embedding model"),
    step("search", "retrieve", "Retrieve context", 0, 210, "Vector store"),
    step("answer", "model", "Generate answer", 260, 210, "Chat model"),
    step("review", "evaluate", "Check grounding", 520, 210, "Groundedness rubric"),
    step("end", "end", "End", 780, 210),
  ],
  edges: [
    ["start", "pdf"], ["pdf", "chunks"], ["chunks", "vectors"], ["vectors", "search"],
    ["search", "answer"], ["answer", "review"], ["review", "end"],
  ].map(([source, target]) => ({
    id: source + "-" + target,
    source,
    target,
    sourceHandle: "right",
    targetHandle: "left",
  })),
};
const edgeStyle = {
  type: "workflow",
};

function WorkflowEdge({
  id, source, target, sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition,
}: EdgeProps) {
  const { outgoing } = useContext(WiringContext);
  const sharesRoute = outgoing.get(target)?.has(source);
  const lane = sharesRoute ? (source < target ? 12 : -12) : 0;
  const sourceIsVertical = sourcePosition === Position.Top || sourcePosition === Position.Bottom;
  const targetIsVertical = targetPosition === Position.Top || targetPosition === Position.Bottom;
  const targetNormal = {
    [Position.Top]: { x: 0, y: -1 },
    [Position.Right]: { x: 1, y: 0 },
    [Position.Bottom]: { x: 0, y: 1 },
    [Position.Left]: { x: -1, y: 0 },
  }[targetPosition];
  const anchorX = targetX + (targetIsVertical ? lane : 0);
  const anchorY = targetY + (targetIsVertical ? 0 : lane);
  const tipX = anchorX + targetNormal.x * 5;
  const tipY = anchorY + targetNormal.y * 5;
  const baseX = tipX + targetNormal.x * 10;
  const baseY = tipY + targetNormal.y * 10;
  const [path] = getSmoothStepPath({
    sourceX: sourceX + (sourceIsVertical ? lane : 0),
    sourceY: sourceY + (sourceIsVertical ? 0 : lane),
    targetX: baseX,
    targetY: baseY,
    sourcePosition,
    targetPosition,
    borderRadius: 18,
    offset: 24,
  });

  return (
    <>
      <BaseEdge
        id={id}
        path={`${path}L${tipX} ${tipY}`}
        interactionWidth={22}
        className="workflow-edge-line"
      />
      <path
        className="workflow-edge-arrow"
        d={`M ${tipX} ${tipY} L ${baseX - targetNormal.y * 5} ${baseY + targetNormal.x * 5} L ${baseX + targetNormal.y * 5} ${baseY - targetNormal.x * 5} Z`}
        aria-hidden="true"
      />
    </>
  );
}

const edgeTypes = { workflow: memo(WorkflowEdge) };

const ports = [
  { id: "top", position: Position.Top },
  { id: "right", position: Position.Right },
  { id: "bottom", position: Position.Bottom },
  { id: "left", position: Position.Left },
] as const;


type Side = (typeof ports)[number]["id"];
type Endpoint = { nodeId: string; side: Side };

function indexConnections(edges: Edge[]) {
  const anchors = new Map<string, Set<string>>();
  const outgoing = new Map<string, Set<string>>();

  function add(index: Map<string, Set<string>>, id: string, value: string) {
    const values = index.get(id);
    if (values) values.add(value);
    else index.set(id, new Set([value]));
  }

  for (const edge of edges) {
    add(anchors, edge.source, edge.sourceHandle ?? "right");
    add(anchors, edge.target, edge.targetHandle ?? "left");
    add(outgoing, edge.source, edge.target);
  }
  return { anchors, outgoing };
}

const WiringContext = createContext<ReturnType<typeof indexConnections> & {
  pending: Endpoint | null;
  choose: (endpoint: Endpoint) => void;
}>({ ...indexConnections([]), pending: null, choose: () => {} });
function StepCard({ id, data, selected }: NodeProps<Step>) {
  const { anchors, pending, choose } = useContext(WiringContext);
  const updateNodeInternals = useUpdateNodeInternals();
  const anchorKey = [...anchors.get(id) ?? []].sort().join("|");
  useLayoutEffect(() => { updateNodeInternals(id); }, [anchorKey, id, updateNodeInternals]);
  const item = catalog[data.kind];
  return (
    <div className={selected ? "step selected" : "step"}>

      <div className="step-type" style={{ "--node-color": item.color } as React.CSSProperties}><span>{item.icon}</span>{item.label}</div>
      <strong>{data.label || item.label}</strong>
      <small>{data.tool || data.description || item.detail}</small>
      {ports.map(({ id: side }) => {
        const active = pending?.nodeId === id && pending.side === side;
        return (
          <button
            key={side}
            type="button"
            className={`wire-side wire-side-${side} nodrag nopan`}
            aria-label={`${pending ? "Connect to" : "Connect from"} ${data.label || item.label}, ${side} side`}
            aria-pressed={active}
            disabled={pending ? data.kind === "start" && pending.nodeId !== id : data.kind === "end"}
            onClick={(event) => { event.stopPropagation(); choose({ nodeId: id, side }); }}
          />
        );
      })}
      {[...anchors.get(id) ?? []].map((anchor) => {
        const [side, offset = "50"] = anchor.split(":");
        const port = ports.find((candidate) => candidate.id === side);
        if (!port) return null;
        const horizontal = side === "top" || side === "bottom";
        return <Handle key={anchor} id={anchor} type="source" position={port.position}
          className="edge-anchor" isConnectable={false}
          style={horizontal ? { left: offset + "%" } : { top: offset + "%" }} />;
      })}
    </div>
  );
}

const nodeTypes = { aiStep: memo(StepCard) };

function restorePort(handle: string | null | undefined, fallback: string) {
  return handle && /^(top|right|bottom|left)(?::(?:100|[1-9]?\d))?$/.test(handle) ? handle : fallback;
}

type Workflow = { nodes: Step[]; edges: Edge[] };

function SuggestedTech({ nodes, isDraft }: { nodes: Step[]; isDraft: boolean }) {
  const headingId = useId();
  const stack = nodes.flatMap((node) => node.data.recommendedStack ?? []);
  const choices = stack.length ? stack : nodes.flatMap(({ data }) => {
    const category = data.kind;
    if (category !== "frontend" && category !== "backend" && category !== "database") return [];
    const name = data.tool.trim();
    return name ? [{ category, name, reason: data.technologyReason ?? "" }] : [];
  }).filter((choice, index, items) =>
    items.findIndex((item) => item.category === choice.category
      && item.name.toLowerCase() === choice.name.toLowerCase()) === index,
  );

  return (
    <section className="suggested-tech" aria-labelledby={headingId}>
      <h2 id={headingId}>Suggested Tech</h2>
      {isDraft && <p className="tech-context">Generated draft</p>}
      {choices.length ? (
        <div className="tech-list">
          {Object.entries(stackCategories).map(([category, title]) => {
            const items = choices.filter((choice) => choice.category === category);
            if (!items.length) return null;
            return (
              <section key={category} className="tech-stack-category">
                <h3>{title}</h3>
                {items.map(({ name, reason }, index) => (
                  <details key={name + ":" + index} className="tech-item">
                    <summary><strong>{name}</strong></summary>
                    {reason && <p>{reason}</p>}
                  </details>
                ))}
              </section>
            );
          })}
        </div>
      ) : (
        <p className="inspector-empty">{isDraft ? "This draft has no stack recommendations." : "Generate a plan to see the recommended stack."}</p>
      )}
    </section>
  );
}
export default function Home() {
  const [history, dispatch] = useReducer(workflowHistory<Workflow>, {
    past: [], current: defaults, future: [], group: null,
  });
  const { nodes, edges } = history.current;
  const connections = useMemo(() => indexConnections(edges), [edges]);
  const [theme, setTheme] = useState<"light" | "dark">("light");

  useEffect(() => {
    try {
      if (window.localStorage.getItem("autoflow.theme") === "dark") setTheme("dark");
    } catch {
      // The editor still works when browser storage is unavailable.
    }
  }, []);

  function toggleTheme() {
    const next = theme === "light" ? "dark" : "light";
    setTheme(next);
    try {
      window.localStorage.setItem("autoflow.theme", next);
    } catch {
      // Apply the theme for this session even without storage.
    }
  }
  const [selectedId, select] = useState<string | null>(null);
  const [message, notify] = useState("");
  const [pending, setPending] = useState<Endpoint | null>(null);
  const [canvasVersion, setCanvasVersion] = useState(0);
  const importInput = useRef<HTMLInputElement>(null);
  const canvasRef = useRef<HTMLDivElement>(null);
  const [exportingPng, setExportingPng] = useState(false);
  const [projectBrief, setProjectBrief] = useState("");
  const [preferredTechnologies, setPreferredTechnologies] = useState("");
  const [generatedPlan, setGeneratedPlan] = useState<GeneratedPlan | null>(null);
  const [isGenerating, setIsGenerating] = useState(false);
  const [planningError, setPlanningError] = useState("");
  const selected = nodes.find((node) => node.id === selectedId);

  const selectedCount = nodes.filter((node) => node.selected).length
    + edges.filter((edge) => edge.selected).length;

  function changeNodes(changes: NodeChangeset<Step>) {
    const positions = changes.getByType("position");
    const isDrag = positions.some((change) => change.dragging !== undefined);
    const update = (current: Workflow) => ({ ...current, nodes: changes.applyTo(current.nodes) });

    if (positions.length) {
      dispatch({
        type: "edit",
        group: isDrag ? "drag" : undefined,
        update,
        record: (before, after) => after.nodes.some((node, index) =>
          node.position.x !== before.nodes[index]?.position.x || node.position.y !== before.nodes[index]?.position.y,
        ),
      });
    } else {
      dispatch({ type: "transient", update });
    }

    if (isDrag && positions.every((change) => change.dragging === false)) {
      dispatch({ type: "finish" });
    }
  }

  function changeEdges(changes: EdgeChangeset<Edge>) {
    dispatch({ type: "transient", update: (current) => ({
      ...current, edges: changes.applyTo(current.edges),
    }) });
  }
  function selectAll() {
    dispatch({ type: "transient", update: (current) => ({
      nodes: current.nodes.map((node) => ({ ...node, selected: true })),
      edges: current.edges.map((edge) => ({ ...edge, selected: true })),
    }) });
    select(null);
  }

  function deleteElements(nodeIds: string[], edgeIds: string[]) {
    if (!nodeIds.length && !edgeIds.length) return;
    const removedNodes = new Set(nodeIds);
    const removedEdges = new Set(edgeIds);
    dispatch({ type: "edit", update: (current) => ({
      nodes: current.nodes.filter((node) => !removedNodes.has(node.id)),
      edges: current.edges.filter((edge) =>
        !removedEdges.has(edge.id) && !removedNodes.has(edge.source) && !removedNodes.has(edge.target),
      ),
    }) });
    select(null);
    setPending(null);
    notify("");
  }

  function deleteSelection() {
    deleteElements(
      nodes.filter((node) => node.selected).map((node) => node.id),
      edges.filter((edge) => edge.selected).map((edge) => edge.id),
    );
  }

  const canUndo = history.past.length > 0;
  const canRedo = history.future.length > 0;
  const walkHistory = useCallback((type: "undo" | "redo") => {
    if (!(type === "undo" ? canUndo : canRedo)) return;
    dispatch({ type });
    dispatch({ type: "transient", update: (current) => ({
      ...current,
      nodes: current.nodes.map((node) => node.dragging ? { ...node, dragging: false } : node),
    }) });
    setPending(null);
    notify(type === "undo" ? "Change undone." : "Change redone.");
  }, [canUndo, canRedo]);

  useEffect(() => {
    function handleKey(event: KeyboardEvent) {
      const target = event.target;
      if (target instanceof HTMLElement &&
        (target.matches("input, textarea, select") || target.isContentEditable)) return;
      const key = event.key.toLowerCase();
      if (!(event.ctrlKey || event.metaKey) || event.altKey || (key !== "z" && key !== "y")) return;
      event.preventDefault();
      walkHistory(key === "y" || event.shiftKey ? "redo" : "undo");
    }

    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, [walkHistory]);
  function insert(type: Step["data"]["kind"]) {
    const id = crypto.randomUUID();
    const column = nodes.length % 3;
    const row = Math.floor(nodes.length / 3);
    dispatch({ type: "edit", update: (current) => ({
      ...current,
      nodes: [...current.nodes, step(id, type, catalog[type].label, column * 260, row * 210)],
    }) });
    select(id);
  }

  function connect(connection: Connection) {
    const source = nodes.find((node) => node.id === connection.source);
    const target = nodes.find((node) => node.id === connection.target);
    if (!source || !target || source.data.kind === "end" || target.data.kind === "start") return;

    const sourceHasOutput = edges.some((edge) => edge.source === source.id);
    const targetHasInput = edges.some((edge) => edge.target === target.id);
    if ((source.data.kind === "start" || source.data.connectionMode === "single") && sourceHasOutput) {
      notify("This node allows only one outgoing connection.");
      return;
    }
    if ((target.data.kind === "end" || target.data.connectionMode === "single") && targetHasInput) {
      notify("This node allows only one incoming connection.");
      return;
    }
    dispatch({ type: "edit", update: (current) => {
      const next = addEdge(connection, current.edges);
      return next === current.edges ? current : { ...current, edges: next };
    } });
    notify("");
  }

  function chooseSide(endpoint: Endpoint) {
    if (!pending) {
      setPending(endpoint);
      notify("Click a side of the destination node, or press Escape to cancel.");
      return;
    }

    setPending(null);
    if (pending.nodeId === endpoint.nodeId) {
      notify("");
      return;
    }

    connect({
      source: pending.nodeId,
      sourceHandle: pending.side,
      target: endpoint.nodeId,
      targetHandle: endpoint.side,
    });
  }
  const chooseSideRef = useRef(chooseSide);
  useLayoutEffect(() => { chooseSideRef.current = chooseSide; });
  const wiring = useMemo(() => ({
    ...connections,
    pending,
    choose: (endpoint: Endpoint) => chooseSideRef.current(endpoint),
  }), [connections, pending]);

  function update(field: "label" | "description" | "tool" | "connectionMode", value: string) {
    dispatch({ type: "edit", group: field === "connectionMode" ? undefined : selectedId + ":" + field, update: (current) => ({
      ...current,
      nodes: current.nodes.map((node) =>
        node.id === selectedId
          ? { ...node, data: { ...node.data, [field]: value, ...(field === "tool" ? { technologyReason: undefined } : {}) } }
          : node,
      ),
    }) });
  }
  function setConnectionMode(mode: "single" | "multiple") {
    if (!selected) return;
    const inputs = edges.filter((edge) => edge.target === selected.id).length;
    const outputs = edges.filter((edge) => edge.source === selected.id).length;
    if (mode === "single" && (inputs > 1 || outputs > 1)) {
      notify("Remove extra connections before selecting single input and output.");
      return;
    }
    if ((selected.data.connectionMode ?? "multiple") !== mode) update("connectionMode", mode);
    notify("");
  }

  async function savePng() {
    if (!canvasRef.current || !nodes.length) return;
    setExportingPng(true);
    try {
      const image = await renderWorkflowPng(canvasRef.current, nodes.map((node) => {
        const item = catalog[node.data.kind];
        return {
          ...node.position,
          width: node.measured?.width ?? 210,
          height: node.measured?.height ?? 88,
          category: item.label,
          color: item.color,
          label: node.data.label || item.label,
          description: node.data.tool || node.data.description || item.detail,
        };
      }));
      downloadFile(image, "autoflow-workflow.png");
      notify("Workflow downloaded as PNG.");
    } catch {
      notify("Could not export the workflow image.");
    } finally {
      setExportingPng(false);
    }
  }
  function openGraph(graph: Graph) {
    setPending(null);
    select(null);
    dispatch({ type: "edit", update: () => ({
      nodes: graph.nodes,
      edges: graph.edges.map((edge) => ({
        ...edge,
        sourceHandle: restorePort(edge.sourceHandle, "right"),
        targetHandle: restorePort(edge.targetHandle, "left"),
      })),
    }) });
    setCanvasVersion((current) => current + 1);
  }

  async function generateDraft(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const prompt = projectBrief.trim();
    if (!prompt || isGenerating) return;

    setIsGenerating(true);
    setPlanningError("");
    setGeneratedPlan(null);

    try {
      const response = await fetch("/api/plan", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ prompt, preferred_technologies: preferredTechnologies.trim() }),
      });
      const body = await response.json().catch(() => null);
      if (!response.ok) {
        throw new Error(typeof body?.detail === "string" ? body.detail : "Could not generate a draft.");
      }
      const result = generatedPlanSchema.safeParse(body);
      if (!result.success || !isValidGraph(result.data.draft)) {
        throw new Error("The planner returned an invalid workflow.");
      }
      setGeneratedPlan(result.data);
    } catch (error) {
      setPlanningError(error instanceof Error ? error.message : "Could not generate a draft.");
    } finally {
      setIsGenerating(false);
    }
  }

  function exportWorkflow() {
    try {
      const workflow = graphSchema.parse({ nodes, edges });
      const content = JSON.stringify({ format: "autoflow.workflow", version: 1, workflow }, null, 2);
      downloadFile(new Blob([content], { type: "application/json" }), "autoflow-workflow.json");
      notify("Workflow exported as JSON.");
    } catch {
      notify("Could not export the workflow.");
    }
  }

  async function importWorkflow(event: ChangeEvent<HTMLInputElement>) {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = "";
    if (!file) return;

    try {
      const parsed = workflowFileSchema.safeParse(JSON.parse(await file.text()));
      if (!parsed.success) {
        notify("Choose a valid AutoFlow workflow JSON file (version 1).");
        return;
      }
      if (!isValidGraph(parsed.data.workflow)) {
        notify("This workflow contains duplicate IDs or broken connections.");
        return;
      }
      openGraph(parsed.data.workflow);
      notify("Workflow imported.");
    } catch {
      notify("Could not read this workflow JSON file.");
    }
  }
  return (
    <main className="studio" data-theme={theme} onKeyDown={(event) => {
      if (event.key === "Escape" && pending) { setPending(null); notify(""); }
    }}>
      <header className="topbar">
        <div className="brand"><span className="brand-icon">✦</span><strong>AutoFlow</strong><span className="brand-divider" aria-hidden="true" /><span className="brand-section">Workflow editor</span></div>
        <div className="actions">
          <button type="button" onClick={toggleTheme} aria-label={theme === "light" ? "Switch to dark mode" : "Switch to light mode"}>
            <span aria-hidden="true">{theme === "light" ? "☾ " : "☀ "}</span>
            {theme === "light" ? "Dark mode" : "Light mode"}
          </button>
          <input hidden ref={importInput} type="file" accept=".json,application/json" onChange={importWorkflow} />
          <button type="button" onClick={() => importInput.current?.click()}>Import JSON</button>
          <button type="button" onClick={exportWorkflow}>Export JSON</button>
          <button className="primary" type="button" onClick={savePng} disabled={exportingPng || !nodes.length}>
            {exportingPng ? "Saving PNG…" : "Save as PNG"}
          </button>
        </div>
      </header>
      <section className="workspace">
        <aside className="library">
          <h2>AI Node Library</h2>
          {libraryGroups.map((group) => (
            <section key={group.label} className="library-group">
              <h3>{group.label}</h3>
              <div className="library-list">
                {group.items.map((key) => {
                  const item = catalog[key];
                  return (
                    <button key={key} type="button" onClick={() => insert(key)}>
                      <span className="library-icon" style={{ "--node-color": item.color } as React.CSSProperties}>{item.icon}</span>
                      <span><strong>{item.label}</strong><small>{item.detail}</small></span>
                      <span className="plus" aria-hidden="true">+</span>
                    </button>
                  );
                })}
              </div>
            </section>
          ))}
        </aside>
        <section className="flow-panel" aria-label="Workflow canvas">
          <div className="flow-title"><div><h1>Document Q&A</h1><p>RAG workflow</p></div><div className="canvas-actions">
            <span className="flow-count">{nodes.length} nodes · {edges.length} connections</span>
            <button type="button" title="Undo (Ctrl/Cmd+Z)" onClick={() => walkHistory("undo")} disabled={!canUndo}>Undo</button>
            <button type="button" title="Redo (Ctrl/Cmd+Shift+Z)" onClick={() => walkHistory("redo")} disabled={!canRedo}>Redo</button>
            <button type="button" onClick={selectAll} disabled={!nodes.length && !edges.length}>Select all</button>
            <button type="button" onClick={deleteSelection} disabled={!selectedCount}>Delete selected</button>
          </div>
          <form className="planner" onSubmit={generateDraft}>
            <label htmlFor="project-brief">Describe your project</label>
            <textarea
              id="project-brief"
              rows={3}
              maxLength={2000}
              value={projectBrief}
              onChange={(event) => setProjectBrief(event.target.value)}
              placeholder="Example: Build a meeting room booking app with sign-in and conflict checks."
            />
            <label htmlFor="preferred-technologies">Preferred technologies <span>(optional)</span></label>
            <input
              id="preferred-technologies"
              maxLength={500}
              value={preferredTechnologies}
              onChange={(event) => setPreferredTechnologies(event.target.value)}
              placeholder="Example: Next.js, FastAPI, PostgreSQL"
              aria-describedby="technology-help"
            />
            <p id="technology-help" className="planner-help">Leave blank to let AI suggest a stack.</p>
            <div className="planner-actions">
              <button type="submit" disabled={isGenerating || !projectBrief.trim()}>
                {isGenerating ? "Generating…" : "Generate with AI"}
              </button>
              <span role="status">{isGenerating ? "Planning your workflow…" : ""}</span>
            </div>
            {planningError && <p role="alert" className="planner-error">{planningError}</p>}
            <div className="suggested-tech-inline">
              <SuggestedTech nodes={generatedPlan?.draft.nodes ?? nodes} isDraft={generatedPlan !== null} />
            </div>
            {generatedPlan && (
              <section className="planner-draft" aria-label="Generated workflow draft">
                <p>{generatedPlan.summary}</p>
                <details>
                  <summary>{generatedPlan.draft.nodes.length} tasks · {generatedPlan.draft.edges.length} connections</summary>
                  <ul>{generatedPlan.draft.nodes.map((node) => (
                    <li key={node.id}>
                      {node.data.label}
                      {node.data.tool && <span className="planner-tool">{node.data.tool}</span>}
                      {node.data.description && (
                        <div className="planner-task-detail">{node.data.description}</div>
                      )}
                    </li>
                  ))}</ul>
                </details>
                {generatedPlan.assumptions.length > 0 && (
                  <details>
                    <summary>Assumptions</summary>
                    <ul>{generatedPlan.assumptions.map((item, index) => <li key={index}>{item}</li>)}</ul>
                  </details>
                )}
                <div className="planner-actions">
                  <button type="button" onClick={() => {
                    openGraph(generatedPlan.draft);
                    setGeneratedPlan(null);
                    notify("AI draft applied.");
                  }}>Apply draft</button>
                  <button type="button" className="planner-secondary" onClick={() => setGeneratedPlan(null)}>Cancel</button>
                </div>
              </section>
            )}
          </form>
          </div>
          <div className="canvas" ref={canvasRef}>
            <WiringContext.Provider value={wiring}>
            <ReactFlow key={canvasVersion} nodes={nodes} edges={edges} nodeTypes={nodeTypes} edgeTypes={edgeTypes}
              onNodesChange={changeNodes} onEdgesChange={changeEdges}
              onBeforeDelete={async ({ nodes: removedNodes, edges: removedEdges }) => {
                deleteElements(removedNodes.map((node) => node.id), removedEdges.map((edge) => edge.id));
                return false;
              }}
              connectionMode={ConnectionMode.Loose} connectOnClick={false}
              onNodeClick={(_, node) => select(node.id)}
              onPaneClick={() => { select(null); setPending(null); notify(""); }} onSelectionStart={() => { select(null); notify(""); }}
              selectionOnDrag panOnDrag={[1, 2]} deleteKeyCode={["Backspace", "Delete"]}
              edgesReconnectable={false} className={theme === "dark" ? "dark" : undefined}
              defaultEdgeOptions={edgeStyle} fitView fitViewOptions={{ padding: 0.12, maxZoom: 1 }}>
              <Background gap={24} size={1.4} color={theme === "dark" ? "#353f55" : "#c4ccda"} />
              <Controls showInteractive={false} />
              <MiniMap pannable zoomable nodeColor={(node) => catalog[node.data.kind as Step["data"]["kind"]].color} />
            </ReactFlow>
            </WiringContext.Provider>
          </div>
          <div className="status" role="status">{message || "Click a side of the source node, then a side of the destination node. Drag on empty canvas to select multiple nodes."}</div>
        </section>
        <aside className="inspector">
          <SuggestedTech nodes={generatedPlan?.draft.nodes ?? nodes} isDraft={generatedPlan !== null} />
          <h2>Node Inspector</h2>
          {selected ? <>
            <p className="type-label" style={{ "--node-color": catalog[selected.data.kind].color } as React.CSSProperties}>{catalog[selected.data.kind].label}</p>
            <label>Node name<input value={selected.data.label} onBlur={() => dispatch({ type: "finish" })} onChange={(event) => update("label", event.target.value)} /></label>
            <label>Tool or model<input value={selected.data.tool} onBlur={() => dispatch({ type: "finish" })} onChange={(event) => update("tool", event.target.value)} /></label>
            <label>Description<textarea rows={5} value={selected.data.description} onBlur={() => dispatch({ type: "finish" })} onChange={(event) => update("description", event.target.value)} /></label>
            {selected.data.kind === "start" || selected.data.kind === "end" ? (
              <p className="connection-note">{catalog[selected.data.kind].detail}</p>
            ) : (
              <label>Connections
                <select value={selected.data.connectionMode ?? "multiple"} onChange={(event) =>
                  setConnectionMode(event.target.value === "single" ? "single" : "multiple")
                }>
                  <option value="multiple">Multiple inputs and outputs</option>
                  <option value="single">One input and one output</option>
                </select>
              </label>
            )}
            <button className="delete" onClick={() => deleteElements([selected.id], [])}>Delete node</button>
          </> : <p className="inspector-empty">Select a node to edit its name, tool, description, and connection settings.</p>}
        </aside>
      </section>
    </main>
  );
}
