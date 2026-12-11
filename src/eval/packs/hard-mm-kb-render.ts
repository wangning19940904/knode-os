import fs from 'node:fs';
import { createCanvas, GlobalFonts, type SKRSContext2D } from '@napi-rs/canvas';

/**
 * Deterministic PNG renderers for `hard-mm-kb` using `@napi-rs/canvas`.
 * Renders crisp, high-contrast flowcharts, report tables, group chat screenshots,
 * and KPI bar charts with full Chinese + English typography and zero external
 * downloads or model calls.
 */

let registeredFontFamily: string | null = null;

function ensureFontFamily(): string {
  if (registeredFontFamily) return registeredFontFamily;
  const candidates: { file: string; alias: string }[] = [
    { file: '/System/Library/Fonts/Hiragino Sans GB.ttc', alias: 'KnodeCJK' },
    { file: '/System/Library/Fonts/STHeiti Medium.ttc', alias: 'KnodeCJK' },
    { file: '/System/Library/Fonts/Supplemental/Arial Unicode.ttf', alias: 'KnodeCJK' },
    { file: '/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc', alias: 'KnodeCJK' },
    { file: '/usr/share/fonts/truetype/noto/NotoSansCJK-Regular.ttc', alias: 'KnodeCJK' },
  ];
  for (const cand of candidates) {
    if (!fs.existsSync(cand.file)) continue;
    try {
      GlobalFonts.registerFromPath(cand.file, cand.alias);
      registeredFontFamily = cand.alias;
      return registeredFontFamily;
    } catch {
      // try next candidate
    }
  }
  registeredFontFamily = 'sans-serif';
  return registeredFontFamily;
}

function font(sizePx: number, weight: 'normal' | 'bold' = 'normal'): string {
  const family = ensureFontFamily();
  return `${weight === 'bold' ? '700 ' : ''}${sizePx}px "${family}", sans-serif`;
}

function drawRoundedRect(
  ctx: SKRSContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
  fill: string,
  stroke?: string,
  lineWidth = 2,
): void {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
  ctx.fillStyle = fill;
  ctx.fill();
  if (stroke) {
    ctx.strokeStyle = stroke;
    ctx.lineWidth = lineWidth;
    ctx.stroke();
  }
}

function wrapText(ctx: SKRSContext2D, text: string, maxWidth: number): string[] {
  const lines: string[] = [];
  for (const para of text.split('\n')) {
    let current = '';
    for (const ch of Array.from(para)) {
      const next = current + ch;
      if (current && ctx.measureText(next).width > maxWidth) {
        lines.push(current);
        current = ch === ' ' ? '' : ch;
      } else {
        current = next;
      }
    }
    if (current || !para) lines.push(current);
  }
  return lines;
}

/* ----------------------------- 1. Flowchart ------------------------------ */

export interface FlowNodeSpec {
  id: string;
  label: string;
  sublabel?: string;
  x: number;
  y: number;
  w: number;
  h: number;
  tone?: 'slate' | 'blue' | 'amber' | 'red' | 'green';
}

export interface FlowEdgeSpec {
  from: string;
  to: string;
  label: string;
  labelDx?: number;
  labelDy?: number;
}

export interface FlowchartSpec {
  title: string;
  subtitle: string;
  footer?: string;
  width?: number;
  height?: number;
  nodes: FlowNodeSpec[];
  edges: FlowEdgeSpec[];
}

const NODE_TONES: Record<NonNullable<FlowNodeSpec['tone']>, { fill: string; stroke: string; text: string }> = {
  slate: { fill: '#f8fafc', stroke: '#475569', text: '#0f172a' },
  blue: { fill: '#eff6ff', stroke: '#2563eb', text: '#1e3a8a' },
  amber: { fill: '#fffbeb', stroke: '#d97706', text: '#78350f' },
  red: { fill: '#fef2f2', stroke: '#dc2626', text: '#7f1d1d' },
  green: { fill: '#f0fdf4', stroke: '#16a34a', text: '#14532d' },
};

export function renderFlowchartPng(spec: FlowchartSpec): Buffer {
  const width = spec.width ?? 1360;
  const height = spec.height ?? 860;
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d');

  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, width, height);

  ctx.fillStyle = '#0f172a';
  ctx.fillRect(0, 0, width, 96);
  ctx.fillStyle = '#ffffff';
  ctx.font = font(28, 'bold');
  ctx.fillText(spec.title, 36, 46);
  ctx.fillStyle = '#cbd5e1';
  ctx.font = font(17);
  ctx.fillText(spec.subtitle, 36, 76);

  const nodeMap = new Map(spec.nodes.map((n) => [n.id, n]));

  for (const edge of spec.edges) {
    const src = nodeMap.get(edge.from);
    const dst = nodeMap.get(edge.to);
    if (!src || !dst) continue;

    const srcCx = src.x + src.w / 2;
    const srcCy = src.y + src.h / 2;
    const dstCx = dst.x + dst.w / 2;
    const dstCy = dst.y + dst.h / 2;

    let startX = srcCx;
    let startY = srcCy;
    let endX = dstCx;
    let endY = dstCy;

    if (Math.abs(dstCy - srcCy) >= Math.abs(dstCx - srcCx)) {
      if (dstCy > srcCy) {
        startY = src.y + src.h;
        endY = dst.y;
      } else {
        startY = src.y;
        endY = dst.y + dst.h;
      }
    } else if (dstCx > srcCx) {
      startX = src.x + src.w;
      endX = dst.x;
    } else {
      startX = src.x;
      endX = dst.x + dst.w;
    }

    ctx.strokeStyle = '#334155';
    ctx.lineWidth = 2.6;
    ctx.beginPath();
    ctx.moveTo(startX, startY);
    ctx.lineTo(endX, endY);
    ctx.stroke();

    const angle = Math.atan2(endY - startY, endX - startX);
    const headLen = 13;
    ctx.fillStyle = '#334155';
    ctx.beginPath();
    ctx.moveTo(endX, endY);
    ctx.lineTo(endX - headLen * Math.cos(angle - Math.PI / 6), endY - headLen * Math.sin(angle - Math.PI / 6));
    ctx.lineTo(endX - headLen * Math.cos(angle + Math.PI / 6), endY - headLen * Math.sin(angle + Math.PI / 6));
    ctx.closePath();
    ctx.fill();

    if (edge.label) {
      ctx.font = font(15, 'bold');
      const tw = ctx.measureText(edge.label).width;
      const midX = (startX + endX) / 2 + (edge.labelDx ?? 0);
      const midY = (startY + endY) / 2 + (edge.labelDy ?? 0);
      const padX = 10;
      const boxW = tw + padX * 2;
      const boxH = 28;
      drawRoundedRect(ctx, midX - boxW / 2, midY - boxH / 2, boxW, boxH, 6, '#fef9c3', '#ca8a04', 1.5);
      ctx.fillStyle = '#713f12';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(edge.label, midX, midY + 1);
      ctx.textAlign = 'left';
      ctx.textBaseline = 'alphabetic';
    }
  }

  for (const node of spec.nodes) {
    const tone = NODE_TONES[node.tone ?? 'slate'];
    drawRoundedRect(ctx, node.x, node.y, node.w, node.h, 12, tone.fill, tone.stroke, 2.5);
    ctx.fillStyle = tone.text;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = font(19, 'bold');
    const labelLines = wrapText(ctx, node.label, node.w - 24);
    if (node.sublabel) {
      const topY = node.y + node.h / 2 - 14;
      labelLines.forEach((line, i) => ctx.fillText(line, node.x + node.w / 2, topY + i * 22));
      ctx.font = font(15);
      ctx.fillStyle = '#334155';
      ctx.fillText(node.sublabel, node.x + node.w / 2, node.y + node.h - 22);
    } else {
      const totalH = labelLines.length * 24;
      const startY = node.y + (node.h - totalH) / 2 + 12;
      labelLines.forEach((line, i) => ctx.fillText(line, node.x + node.w / 2, startY + i * 24));
    }
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
  }

  if (spec.footer) {
    ctx.fillStyle = '#64748b';
    ctx.font = font(14);
    ctx.fillText(spec.footer, 36, height - 22);
  }

  return canvas.toBuffer('image/png');
}

/* ----------------------------- 2. Report Table --------------------------- */

export interface ReportTableSpec {
  orgName: string;
  title: string;
  metaLeft: string[];
  metaRight: string[];
  columns: string[];
  rows: { cells: string[]; highlight?: 'high' | 'low' | 'warn' }[];
  noteTitle?: string;
  noteLines?: string[];
  footer?: string;
}

export function renderReportTablePng(spec: ReportTableSpec): Buffer {
  const width = 1280;
  const rowH = 48;
  const tableTop = 215;
  const tableHeight = (spec.rows.length + 1) * rowH;
  const noteHeight = spec.noteLines?.length ? 64 + spec.noteLines.length * 32 : 0;
  const height = Math.max(620, tableTop + tableHeight + noteHeight + 88);
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d');

  ctx.fillStyle = '#fafaf9';
  ctx.fillRect(0, 0, width, height);
  ctx.strokeStyle = '#d6d3d1';
  ctx.lineWidth = 2;
  ctx.strokeRect(20, 20, width - 40, height - 40);

  ctx.fillStyle = '#1e293b';
  ctx.font = font(20, 'bold');
  ctx.fillText(spec.orgName, 48, 64);
  ctx.fillStyle = '#0f172a';
  ctx.font = font(28, 'bold');
  ctx.fillText(spec.title, 48, 104);
  ctx.strokeStyle = '#0f172a';
  ctx.lineWidth = 2.5;
  ctx.beginPath();
  ctx.moveTo(48, 120);
  ctx.lineTo(width - 48, 120);
  ctx.stroke();

  ctx.font = font(17);
  ctx.fillStyle = '#334155';
  spec.metaLeft.forEach((line, idx) => ctx.fillText(line, 48, 152 + idx * 28));
  spec.metaRight.forEach((line, idx) => ctx.fillText(line, width / 2 + 20, 152 + idx * 28));

  const tableX = 48;
  const tableW = width - 96;
  const colCount = spec.columns.length;
  const colWeights = colCount === 5 ? [0.30, 0.16, 0.14, 0.24, 0.16] : spec.columns.map(() => 1 / colCount);
  const colX: number[] = [];
  let curX = tableX;
  for (const w of colWeights) {
    colX.push(curX);
    curX += tableW * w;
  }

  ctx.fillStyle = '#1e3a8a';
  ctx.fillRect(tableX, tableTop, tableW, rowH);
  ctx.fillStyle = '#ffffff';
  ctx.font = font(18, 'bold');
  spec.columns.forEach((col, i) => ctx.fillText(col, colX[i] + 14, tableTop + 31));

  spec.rows.forEach((row, rIdx) => {
    const y = tableTop + (rIdx + 1) * rowH;
    ctx.fillStyle = row.highlight === 'high'
      ? '#fef2f2'
      : row.highlight === 'low'
        ? '#eff6ff'
        : row.highlight === 'warn'
          ? '#fffbeb'
          : rIdx % 2 === 0
            ? '#ffffff'
            : '#f8fafc';
    ctx.fillRect(tableX, y, tableW, rowH);
    ctx.strokeStyle = '#cbd5e1';
    ctx.lineWidth = 1;
    ctx.strokeRect(tableX, y, tableW, rowH);

    row.cells.forEach((cell, cIdx) => {
      const isStatus = cIdx === colCount - 1 && row.highlight;
      ctx.font = font(17, cIdx === 0 || isStatus ? 'bold' : 'normal');
      ctx.fillStyle = isStatus
        ? row.highlight === 'high' ? '#dc2626' : row.highlight === 'low' ? '#2563eb' : '#b45309'
        : '#0f172a';
      ctx.fillText(cell, colX[cIdx] + 14, y + 31);
    });
  });

  ctx.strokeStyle = '#cbd5e1';
  ctx.lineWidth = 1;
  for (let i = 1; i < colX.length; i++) {
    ctx.beginPath();
    ctx.moveTo(colX[i], tableTop);
    ctx.lineTo(colX[i], tableTop + tableHeight);
    ctx.stroke();
  }

  if (spec.noteLines?.length) {
    const noteTop = tableTop + tableHeight + 24;
    drawRoundedRect(ctx, tableX, noteTop, tableW, noteHeight, 10, '#fffbeb', '#d97706', 2);
    ctx.fillStyle = '#92400e';
    ctx.font = font(18, 'bold');
    ctx.fillText(spec.noteTitle ?? '审核备注 / 医嘱记录', tableX + 20, noteTop + 32);
    ctx.fillStyle = '#1c1917';
    ctx.font = font(17);
    spec.noteLines.forEach((line, idx) => ctx.fillText(line, tableX + 20, noteTop + 64 + idx * 30));
  }

  if (spec.footer) {
    ctx.fillStyle = '#64748b';
    ctx.font = font(14);
    ctx.fillText(spec.footer, 48, height - 34);
  }

  return canvas.toBuffer('image/png');
}

/* --------------------------- 3. Chat Screenshot -------------------------- */

export interface ChatMessageSpec {
  sender: string;
  role?: string;
  time: string;
  text: string;
  self?: boolean;
}

export interface ChatScreenshotSpec {
  channel: string;
  dateBanner: string;
  messages: ChatMessageSpec[];
}

export function renderChatScreenshotPng(spec: ChatScreenshotSpec): Buffer {
  const width = 920;
  const measureCanvas = createCanvas(width, 200);
  const mctx = measureCanvas.getContext('2d');
  mctx.font = font(18);
  const bubbleMaxW = 640;

  const laidOut = spec.messages.map((msg) => {
    const lines = wrapText(mctx, msg.text, bubbleMaxW - 36);
    const boxH = 26 + lines.length * 28;
    return { msg, lines, boxH };
  });
  const totalH = 140 + laidOut.reduce((sum, x) => sum + x.boxH + 54, 0) + 40;
  const canvas = createCanvas(width, Math.max(540, totalH));
  const ctx = canvas.getContext('2d');

  ctx.fillStyle = '#ededed';
  ctx.fillRect(0, 0, width, canvas.height);

  ctx.fillStyle = '#1e293b';
  ctx.fillRect(0, 0, width, 74);
  ctx.fillStyle = '#ffffff';
  ctx.font = font(22, 'bold');
  ctx.fillText(spec.channel, 28, 46);

  ctx.font = font(15);
  const dateW = ctx.measureText(spec.dateBanner).width + 36;
  drawRoundedRect(ctx, (width - dateW) / 2, 92, dateW, 30, 15, '#d4d4d8');
  ctx.fillStyle = '#3f3f46';
  ctx.textAlign = 'center';
  ctx.fillText(spec.dateBanner, width / 2, 112);
  ctx.textAlign = 'left';

  let curY = 146;
  for (const { msg, lines, boxH } of laidOut) {
    const isSelf = Boolean(msg.self);
    const avatarX = isSelf ? width - 64 : 24;
    ctx.fillStyle = isSelf ? '#16a34a' : '#2563eb';
    ctx.beginPath();
    ctx.arc(avatarX + 20, curY + 24, 20, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#ffffff';
    ctx.font = font(16, 'bold');
    ctx.textAlign = 'center';
    ctx.fillText(Array.from(msg.sender)[0] ?? '?', avatarX + 20, curY + 30);
    ctx.textAlign = 'left';

    const headerText = `${msg.sender}${msg.role ? ` (${msg.role})` : ''}  ${msg.time}`;
    ctx.font = font(14);
    ctx.fillStyle = '#52525b';
    if (isSelf) {
      const hw = ctx.measureText(headerText).width;
      ctx.fillText(headerText, width - 80 - hw, curY + 14);
    } else {
      ctx.fillText(headerText, 80, curY + 14);
    }

    ctx.font = font(18);
    const maxLineW = Math.max(...lines.map((l) => ctx.measureText(l).width), 120);
    const bubbleW = Math.min(bubbleMaxW, maxLineW + 36);
    const bubbleX = isSelf ? width - 80 - bubbleW : 80;
    const bubbleY = curY + 22;
    drawRoundedRect(ctx, bubbleX, bubbleY, bubbleW, boxH, 12, isSelf ? '#dcfce7' : '#ffffff', '#d4d4d8', 1);
    ctx.fillStyle = '#0f172a';
    lines.forEach((line, idx) => ctx.fillText(line, bubbleX + 18, bubbleY + 30 + idx * 28));
    curY = bubbleY + boxH + 28;
  }

  return canvas.toBuffer('image/png');
}

/* ------------------------------ 4. Bar Chart ----------------------------- */

export interface BarChartSeries {
  name: string;
  color: string;
  values: number[];
}

export interface BarChartSpec {
  title: string;
  subtitle: string;
  yLabel: string;
  unit: string;
  categories: string[];
  series: BarChartSeries[];
  footnote?: string;
}

export function renderBarChartPng(spec: BarChartSpec): Buffer {
  const width = 1280;
  const height = 760;
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d');

  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, width, height);
  ctx.strokeStyle = '#e2e8f0';
  ctx.lineWidth = 2;
  ctx.strokeRect(16, 16, width - 32, height - 32);

  ctx.fillStyle = '#0f172a';
  ctx.font = font(26, 'bold');
  ctx.fillText(spec.title, 48, 62);
  ctx.fillStyle = '#475569';
  ctx.font = font(17);
  ctx.fillText(spec.subtitle, 48, 92);

  let lx = width - 48;
  ctx.font = font(16, 'bold');
  for (let s = spec.series.length - 1; s >= 0; s--) {
    const ser = spec.series[s];
    const tw = ctx.measureText(ser.name).width;
    lx -= tw + 36;
    ctx.fillStyle = ser.color;
    ctx.fillRect(lx, 48, 16, 16);
    ctx.fillStyle = '#1e293b';
    ctx.fillText(ser.name, lx + 24, 62);
  }

  const plotX = 110;
  const plotY = 140;
  const plotW = width - 170;
  const plotH = 490;

  const maxVal = Math.max(...spec.series.flatMap((s) => s.values), 1);
  const yMax = Math.ceil((maxVal * 1.18) / 10) * 10;

  const ticks = 5;
  ctx.font = font(15);
  for (let t = 0; t <= ticks; t++) {
    const val = (yMax / ticks) * t;
    const y = plotY + plotH - (val / yMax) * plotH;
    ctx.strokeStyle = t === 0 ? '#334155' : '#e2e8f0';
    ctx.lineWidth = t === 0 ? 2 : 1;
    ctx.beginPath();
    ctx.moveTo(plotX, y);
    ctx.lineTo(plotX + plotW, y);
    ctx.stroke();
    ctx.fillStyle = '#475569';
    ctx.textAlign = 'right';
    ctx.fillText(`${Number.isInteger(val) ? val : val.toFixed(1)}`, plotX - 14, y + 5);
  }
  ctx.textAlign = 'left';
  ctx.fillStyle = '#334155';
  ctx.font = font(16, 'bold');
  ctx.fillText(spec.unit ? `${spec.yLabel} (${spec.unit})` : spec.yLabel, 48, plotY - 16);

  const groupW = plotW / spec.categories.length;
  const sCount = spec.series.length;
  const barW = Math.min(72, (groupW * 0.72) / sCount);
  const gap = 8;

  spec.categories.forEach((cat, cIdx) => {
    const groupCenter = plotX + cIdx * groupW + groupW / 2;
    const totalBarsW = sCount * barW + (sCount - 1) * gap;
    const startX = groupCenter - totalBarsW / 2;

    spec.series.forEach((ser, sIdx) => {
      const val = ser.values[cIdx] ?? 0;
      const barH = (val / yMax) * plotH;
      const bx = startX + sIdx * (barW + gap);
      const by = plotY + plotH - barH;
      drawRoundedRect(ctx, bx, by, barW, barH, 4, ser.color);
      ctx.fillStyle = '#0f172a';
      ctx.font = font(15, 'bold');
      ctx.textAlign = 'center';
      ctx.fillText(`${val}${spec.unit}`, bx + barW / 2, by - 8);
    });

    ctx.fillStyle = '#1e293b';
    ctx.font = font(17, 'bold');
    ctx.textAlign = 'center';
    ctx.fillText(cat, groupCenter, plotY + plotH + 34);
  });
  ctx.textAlign = 'left';

  if (spec.footnote) {
    ctx.fillStyle = '#64748b';
    ctx.font = font(14);
    ctx.fillText(spec.footnote, 48, height - 34);
  }

  return canvas.toBuffer('image/png');
}
