export function applyDraw(ops, op) {
  if (!op) return ops;
  if (op.kind === "clear") return [];
  if (op.kind === "undo") return ops.slice(0, -1);
  return [...ops, op];
}

export function paintBoard(canvas, ops) {
  const context = canvas.getContext("2d");
  const width = canvas.width;
  const height = canvas.height;
  context.clearRect(0, 0, width, height);
  context.fillStyle = "#f4efe6";
  context.fillRect(0, 0, width, height);
  for (const op of ops) stroke(context, op, width, height);
}

function point(value, scale) {
  return Math.max(0, Math.min(1, Number(value) || 0)) * scale;
}

function stroke(context, op, width, height) {
  context.save();
  context.lineCap = "round";
  context.lineJoin = "round";
  context.strokeStyle = op.color || "#1c1406";
  context.fillStyle = op.color || "#1c1406";
  context.lineWidth = Math.max(1, Number(op.size) || 2);
  if (op.kind === "pen" && Array.isArray(op.points) && op.points.length) {
    context.beginPath();
    op.points.forEach(([x, y], index) => {
      const px = point(x, width);
      const py = point(y, height);
      if (index === 0) context.moveTo(px, py);
      else context.lineTo(px, py);
    });
    context.stroke();
  } else if (op.kind === "line") {
    context.beginPath();
    context.moveTo(point(op.x1, width), point(op.y1, height));
    context.lineTo(point(op.x2, width), point(op.y2, height));
    context.stroke();
  } else if (op.kind === "rect") {
    context.strokeRect(point(op.x, width), point(op.y, height), point(op.w, width), point(op.h, height));
  } else if (op.kind === "ellipse") {
    context.beginPath();
    context.ellipse(
      point(op.x, width) + point(op.w, width) / 2,
      point(op.y, height) + point(op.h, height) / 2,
      Math.max(1, Math.abs(point(op.w, width)) / 2),
      Math.max(1, Math.abs(point(op.h, height)) / 2),
      0,
      0,
      Math.PI * 2
    );
    context.stroke();
  } else if (op.kind === "text" && op.text) {
    context.font = `${Math.max(14, (Number(op.size) || 2) * 8)}px "IBM Plex Sans", sans-serif`;
    context.fillText(String(op.text).slice(0, 160), point(op.x, width), point(op.y, height));
  }
  context.restore();
}
