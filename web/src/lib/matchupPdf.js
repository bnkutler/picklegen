// Build a courtside-readable PDF of one night's matchups and hand it to the
// browser as a download.
//
// This is deliberately its own rendering rather than a screenshot of the page:
// the on-screen table is interactive (score inputs, drag handles, tags) and
// none of that belongs on paper. What matters courtside is round, court, who
// plays whom, and who is sitting out.

import { scoreKey, parseScore } from './standings.js';

// jsPDF is several hundred kilobytes and only matters the moment somebody asks
// for a download, so it is fetched then rather than shipped in the main bundle.
const loadJsPdf = async () => (await import('jspdf')).jsPDF;

// Letter portrait, in points.
const PAGE = { w: 612, h: 792 };
const M = 48; // margin
const COL = {
  court: M,
  teamA: M + 46,
  vs: M + 232,
  teamB: M + 262,
};
const TEAM_W = 178;
const LINE = 13;

const TYPE_LABEL = { gendered: 'gendered', mixed: 'mixed', any: 'open' };

export async function buildMatchupPdf({ result, players, label, clubName, scores }) {
  const jsPDF = await loadJsPdf();
  const doc = new jsPDF({ unit: 'pt', format: 'letter' });
  const nameOf = (id) => players.find((p) => p.id === id)?.name ?? 'unknown';
  const scoring = !!scores && Object.keys(scores).length > 0;

  let y = M;

  /** Start a new page when the next block would not fit. */
  const room = (needed) => {
    if (y + needed <= PAGE.h - M) return;
    doc.addPage();
    y = M;
  };

  // ---- header ----
  doc.setFont('courier', 'bold').setFontSize(16);
  doc.text('picklegen', M, y);
  y += 18;
  if (clubName) {
    doc.setFont('courier', 'normal').setFontSize(10);
    doc.text(clubName, M, y);
    y += 14;
  }
  doc.setFont('courier', 'bold').setFontSize(11);
  doc.text(label, M, y);
  y += 13;
  doc.setFont('courier', 'normal').setFontSize(9);
  const n = result.rounds.length;
  doc.text(`${n} round${n === 1 ? '' : 's'} · ${players.length} players`, M, y);
  y += 10;
  doc.setDrawColor(180).line(M, y, PAGE.w - M, y);
  y += 20;

  // ---- rounds ----
  for (const round of result.rounds) {
    room(64);

    doc.setFont('courier', 'bold').setFontSize(11);
    doc.text(`round ${round.index}`, M, y);
    doc.setFont('courier', 'normal').setFontSize(9);
    doc.text(TYPE_LABEL[round.type] ?? round.type, M + 74, y);
    y += 14;

    if (round.courts.length === 0) {
      doc.setFont('courier', 'normal').setFontSize(9);
      doc.text('no matches this round.', COL.teamA, y);
      y += LINE + 8;
      continue;
    }

    doc.setFont('courier', 'normal').setFontSize(8);
    doc.setTextColor(120);
    doc.text('court', COL.court, y);
    doc.text('team 1', COL.teamA, y);
    doc.text('team 2', COL.teamB, y);
    doc.setTextColor(0);
    y += 11;

    for (const court of round.courts) {
      doc.setFont('courier', 'normal').setFontSize(10);
      const a = doc.splitTextToSize(court.teamA.map(nameOf).join(' & '), TEAM_W);
      const b = doc.splitTextToSize(court.teamB.map(nameOf).join(' & '), TEAM_W);
      const rowH = Math.max(a.length, b.length) * LINE;

      room(rowH + 6);

      doc.setFont('courier', 'bold');
      doc.text(String(court.court), COL.court + 8, y);
      doc.setFont('courier', 'normal');
      doc.text(a, COL.teamA, y);
      doc.setTextColor(140);
      doc.text('vs', COL.vs, y);
      doc.setTextColor(0);
      doc.text(b, COL.teamB, y);

      // A scored night carries its result; an unplayed one leaves room to
      // write one in by hand.
      if (scoring) {
        const entry = scores[scoreKey(round.index, court.court)];
        // Plain ASCII only: the built-in Courier drops an en dash silently,
        // which would print "11  7" with a gap where the separator should be.
        const text = parseScore(entry) ? `${entry.a} - ${entry.b}` : '__ - __';
        doc.setFont('courier', 'bold').setFontSize(9);
        doc.text(text, PAGE.w - M, y, { align: 'right' });
      }

      y += rowH + 4;
    }

    if (round.sittingOut.length > 0) {
      const sitting = doc.splitTextToSize(
        `sitting out: ${round.sittingOut.map(nameOf).join(', ')}`,
        PAGE.w - 2 * M,
      );
      room(sitting.length * LINE + 6);
      doc.setFont('courier', 'italic').setFontSize(9);
      doc.setTextColor(90);
      doc.text(sitting, M, y);
      doc.setTextColor(0);
      y += sitting.length * LINE;
    }

    y += 12;
  }

  // ---- page numbers ----
  const pages = doc.getNumberOfPages();
  for (let i = 1; i <= pages; i += 1) {
    doc.setPage(i);
    doc.setFont('courier', 'normal').setFontSize(8).setTextColor(140);
    doc.text(`${i} / ${pages}`, PAGE.w - M, PAGE.h - 24, { align: 'right' });
  }

  return doc;
}

/** Filesystem-safe, lowercase, no runs of dashes. */
function fileSlug(text) {
  return (
    String(text)
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 60) || 'matchups'
  );
}

export async function downloadMatchupPdf(opts) {
  const doc = await buildMatchupPdf(opts);
  doc.save(`matchups-${fileSlug(opts.label)}.pdf`);
}
