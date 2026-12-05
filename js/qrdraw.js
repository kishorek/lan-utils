import qrcode from "../vendor/qrcode.js";

export function drawQr(canvas, text) {
  const qr = qrcode(0, "M");
  qr.addData(String(text || ""));
  qr.make();
  const count = qr.getModuleCount();
  const cell = Math.max(2, Math.floor(280 / count));
  const margin = cell * 2;
  canvas.width = count * cell + margin * 2;
  canvas.height = canvas.width;
  const context = canvas.getContext("2d");
  context.fillStyle = "#f4efe6";
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.fillStyle = "#14120f";
  for (let row = 0; row < count; row += 1) {
    for (let col = 0; col < count; col += 1) {
      if (qr.isDark(row, col)) context.fillRect(margin + col * cell, margin + row * cell, cell, cell);
    }
  }
  return true;
}
