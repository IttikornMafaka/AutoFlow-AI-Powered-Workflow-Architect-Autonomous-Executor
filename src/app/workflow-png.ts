type ImageNode = {
  x: number;
  y: number;
  width: number;
  height: number;
  category: string;
  color: string;
  label: string;
  description: string;
};

export function downloadFile(file: Blob, filename: string) {
  const url = URL.createObjectURL(file);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function drawEdge(context: CanvasRenderingContext2D, path: SVGPathElement) {
  const geometry = path.getAttribute("d");
  if (!geometry) return;
  context.strokeStyle = "#9682ce";
  context.lineWidth = 2.25;
  context.stroke(new Path2D(geometry));

  const length = path.getTotalLength();
  if (length < 1) return;
  const tip = path.getPointAtLength(length);
  const along = path.getPointAtLength(Math.max(length - 2, 0));
  context.save();
  context.translate(tip.x, tip.y);
  context.rotate(Math.atan2(tip.y - along.y, tip.x - along.x));
  context.fillStyle = "#c1adf8";
  context.beginPath();
  context.moveTo(0, 0);
  context.lineTo(-11, -5);
  context.lineTo(-11, 5);
  context.closePath();
  context.fill();
  context.restore();
}

function drawNode(context: CanvasRenderingContext2D, node: ImageNode) {
  const { x, y, width, height } = node;
  const inset = 14;
  const textWidth = width - inset * 2;
  context.fillStyle = "#2a2238";
  context.strokeStyle = "#6b5a82";
  context.lineWidth = 1;
  context.beginPath();
  context.roundRect(x, y, width, height, 11);
  context.fill();
  context.stroke();

  context.textBaseline = "top";
  context.font = '700 13px "Segoe UI", Tahoma, sans-serif';
  context.fillStyle = node.color;
  context.fillText(node.category, x + inset, y + 13, textWidth);
  context.font = '700 17px "Segoe UI", Tahoma, sans-serif';
  context.fillStyle = "#faf7ff";
  context.fillText(node.label, x + inset, y + 35, textWidth);
  context.font = '14px "Segoe UI", Tahoma, sans-serif';
  context.fillStyle = "#ded3eb";
  context.fillText(node.description, x + inset, y + 61, textWidth);
}

export async function renderWorkflowPng(canvas: HTMLElement, nodes: ImageNode[]) {
  if (!nodes.length) throw new Error("The workflow is empty.");
  const paths = Array.from(canvas.querySelectorAll<SVGPathElement>(".workflow-edge-line"));
  const boxes = [
    ...nodes,
    ...paths.map((path) => path.getBBox()),
  ];
  const bounds = boxes.reduce(
    (result, box) => ({
      left: Math.min(result.left, box.x),
      top: Math.min(result.top, box.y),
      right: Math.max(result.right, box.x + box.width),
      bottom: Math.max(result.bottom, box.y + box.height),
    }),
    { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity },
  );

  const padding = 36;
  const width = bounds.right - bounds.left + padding * 2;
  const height = bounds.bottom - bounds.top + padding * 2;
  const scale = Math.min(2, 8192 / Math.max(width, height), Math.sqrt(24_000_000 / (width * height)));
  const image = document.createElement("canvas");
  image.width = Math.max(1, Math.ceil(width * scale));
  image.height = Math.max(1, Math.ceil(height * scale));
  const context = image.getContext("2d");
  if (!context) throw new Error("Canvas is unavailable.");

  context.fillStyle = "#110e1c";
  context.fillRect(0, 0, image.width, image.height);
  context.scale(scale, scale);
  context.translate(padding - bounds.left, padding - bounds.top);
  context.lineJoin = "round";
  context.lineCap = "round";
  for (const path of paths) drawEdge(context, path);
  for (const node of nodes) drawNode(context, node);

  return new Promise<Blob>((resolve, reject) => {
    image.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error("Could not encode the workflow image."));
    }, "image/png");
  });
}
