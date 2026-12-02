import { AGENTS } from '../lib/agents.js';

const money = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: 0, maximumFractionDigits: 2 });
const ink = '#25211c';
const red = '#a92517';
const muted = '#625b53';
const line = '#d6ccc0';

export async function exportReport({ agents, summary, researchMode }, pitch) {
  const { jsPDF } = await import('jspdf');
  const pdf = new jsPDF({ unit: 'pt', format: 'a4', compress: true });
  const width = pdf.internal.pageSize.getWidth();
  const height = pdf.internal.pageSize.getHeight();
  const margin = 52;
  const contentWidth = width - 2 * margin;
  const scale = 2.5;
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d');
  const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
  const useBitmap = (value) => /[^\x20-\x7e]/.test(value);
  let y;

  pdf.setProperties({
    title: 'Redline Board — Venture Decision Memo',
    creator: 'Redline Board',
  });

  function resetPage() {
    pdf.setFillColor('#faf6ef');
    pdf.rect(0, 0, width, height, 'F');
    pdf.setFont('helvetica', 'bold').setFontSize(11).setTextColor(red);
    pdf.text('REDLINE BOARD', margin, 36);
    pdf.setFont('helvetica', 'normal').setFontSize(8).setTextColor(muted);
    pdf.text('VENTURE DECISION MEMO', width - margin, 36, { align: 'right' });
    pdf.setDrawColor(line).line(margin, 47, width - margin, 47);
    y = 72;
  }

  function ensure(space) {
    if (y + space <= height - 55) return;
    pdf.addPage();
    resetPage();
  }

  function textWidth(value, size, bold) {
    if (!useBitmap(value)) return pdf.getTextWidth(value);
    context.font = (bold ? 'bold ' : '') + size * scale + 'px system-ui, sans-serif';
    return context.measureText(value).width / scale;
  }

  function wrap(value, size, bold, maxWidth) {
    const output = [];
    let row = '';
    for (const word of value.split(/\s+/u)) {
      if (!word) continue;
      const joined = row ? row + ' ' + word : word;
      if (textWidth(joined, size, bold) <= maxWidth) {
        row = joined;
        continue;
      }
      if (row) output.push(row);
      row = '';
      if (textWidth(word, size, bold) <= maxWidth) {
        row = word;
        continue;
      }
      for (const { segment } of graphemes.segment(word)) {
        if (row && textWidth(row + segment, size, bold) > maxWidth) {
          output.push(row);
          row = '';
        }
        row += segment;
      }
    }
    if (row) output.push(row);
    return output;
  }

  function write(text, { size = 10, color = ink, bold = false, indent = 0 } = {}) {
    const spacing = size * 1.5;
    const face = bold ? 'bold' : 'normal';
    for (const paragraph of String(text).split(/\r?\n/)) {
      pdf.setFont('helvetica', face).setFontSize(size);
      const rows = wrap(paragraph, size, bold, contentWidth - indent - 4);
      if (!rows.length) y += spacing;
      for (const row of rows) {
        ensure(spacing);
        if (useBitmap(row)) {
          // The browser supplies glyphs outside the built-in PDF font.
          canvas.width = Math.ceil((textWidth(row, size, bold) + 4) * scale);
          canvas.height = Math.ceil(spacing * scale);
          context.font = (bold ? 'bold ' : '') + size * scale + 'px system-ui, sans-serif';
          context.fillStyle = color;
          context.fillText(row, scale, size * scale);
          pdf.addImage(canvas, 'PNG', margin + indent, y, canvas.width / scale, canvas.height / scale, undefined, 'FAST');
        } else {
          pdf.setFont('helvetica', face).setFontSize(size).setTextColor(color);
          pdf.text(row, margin + indent, y + size);
        }
        y += spacing;
      }
    }
  }

  function label(value) {
    ensure(45);
    y += 9;
    write(value.toUpperCase(), { size: 9, color: red, bold: true });
  }

  function list(name, items) {
    label(name);
    if (!items.length) write('None reported.', { color: muted });
    for (const item of items) write('- ' + item, { indent: 8 });
  }

  function finances({ investment, cost, earnings }) {
    write('Hypothetical investment: ' + money.format(investment), { bold: true });
    write('[Estimate] Total cost: ' + money.format(cost));
    write('[Estimate] Smooth-case profit in months 1-12: ' + money.format(earnings));
  }

  resetPage();
  write('Venture Decision Memo', { size: 26, bold: true });
  write("Illustrative USD. Panel cost and profit are median estimates.", { color: muted });
  write(researchMode === 'web' ? 'Web search results were available to the panel.' : 'Research used the pitch and model knowledge.', { color: muted });
  label('Executive summary');
  write(summary.investCount + ' Invest / ' + summary.passCount + ' Pass', { bold: true });
  finances({
    investment: summary.totalInvestment,
    cost: summary.estimatedTotalCost,
    earnings: summary.smoothCaseEarnings,
  });
  list('Pros', summary.pros);
  list('Cons', summary.cons);
  list('Flaws and risks', summary.flaws);

  label('Panel allocations');
  for (const evaluation of agents) {
    const agent = AGENTS.find(({ id }) => id === evaluation.id);
    write(agent.name + ' / ' + evaluation.verdict + ' / ' + money.format(evaluation.investmentAmount));
  }

  label('Founder pitch');
  write(pitch.pitch);
  if (pitch.market) {
    label('Market context');
    write(pitch.market);
  }
  if (pitch.capital) {
    label('Capital context');
    write(pitch.capital);
  }
  if (pitch.researchTopic) {
    label('Public research topic');
    write(pitch.researchTopic);
  }

  for (const evaluation of agents) {
    const agent = AGENTS.find(({ id }) => id === evaluation.id);
    ensure(95);
    y += 21;
    write(agent.name + ' / ' + agent.role, { size: 16, bold: true });
    write(evaluation.model, { color: muted });
    label('Research findings');
    for (const { area, tag, text, source } of evaluation.research.findings) {
      write((area ? area + ' / ' : '') + '[' + tag + '] ' + text);
      if (source) write('Source: ' + source, { size: 9, color: muted, indent: 8 });
    }
    list('Evidence gaps', evaluation.research.gaps);
    label('Decision');
    write(evaluation.verdict + ' / ' + evaluation.rationale, { bold: true });
    finances({
      investment: evaluation.investmentAmount,
      cost: evaluation.estimatedTotalCost,
      earnings: evaluation.smoothCaseEarnings,
    });
    list('Pros', evaluation.pros);
    list('Cons', evaluation.cons);
    list('Flaws and risks', evaluation.flaws);
    list('Estimate assumptions', evaluation.assumptions);
  }

  for (let page = 1; page <= pdf.getNumberOfPages(); page += 1) {
    pdf.setPage(page).setDrawColor(line);
    pdf.line(margin, height - 41, width - margin, height - 41);
    pdf.setFont('helvetica', 'normal').setFontSize(8).setTextColor(muted);
    pdf.text('REDLINE BOARD / INVESTMENT PANEL', margin, height - 26);
    pdf.text(page + ' / ' + pdf.getNumberOfPages(), width - margin, height - 26, { align: 'right' });
  }

  pdf.save('redline-board-decision-memo.pdf');
}
