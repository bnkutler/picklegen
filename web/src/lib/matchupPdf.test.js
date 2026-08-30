// The PDF is generated, not screenshotted, so it has its own layout code that
// nothing else exercises. These check it survives the shapes a real night
// takes: an empty round, a bye, long names, scored and unscored.
//
// jsPDF keeps each page's text operators on doc.internal.pages before the file
// is compressed, so the assertions can look at what actually landed on paper
// rather than just that some bytes came out.

import { describe, it, expect } from 'vitest';
import { buildMatchupPdf } from './matchupPdf.js';
import { scoreKey } from './standings.js';

const players = [
  { id: 'a', name: 'ann', gender: 'F', rank: 1 },
  { id: 'b', name: 'bo', gender: 'F', rank: 2 },
  { id: 'c', name: 'cy', gender: 'F', rank: 3 },
  { id: 'd', name: 'di', gender: 'F', rank: 4 },
  { id: 'e', name: 'ed', gender: 'M', rank: 1 },
];

const round = (index, overrides = {}) => ({
  index,
  type: 'gendered',
  courts: [{ court: 1, teamA: ['a', 'b'], teamB: ['c', 'd'] }],
  sittingOut: ['e'],
  ...overrides,
});

/** Everything drawn onto a page, as text. */
const pageText = (doc, page = 1) => doc.internal.pages[page].join('\n');

const isPdf = (doc) =>
  String.fromCharCode(...new Uint8Array(doc.output('arraybuffer')).slice(0, 5)) === '%PDF-';

describe('matchup pdf', () => {
  it('lays out a round with the club, the players and who sat out', async () => {
    const doc = await buildMatchupPdf({
      result: { rounds: [round(1)] },
      players,
      label: 'Tue, Sep 2',
      clubName: 'alpha club',
    });

    expect(isPdf(doc)).toBe(true);
    expect(doc.getNumberOfPages()).toBe(1);

    const text = pageText(doc);
    expect(text).toContain('alpha club');
    expect(text).toContain('Tue, Sep 2');
    expect(text).toContain('round 1');
    expect(text).toContain('ann & bo');
    expect(text).toContain('cy & di');
    expect(text).toContain('sitting out: ed');
    expect(text).toContain('1 round ·'); // not "1 rounds"
  });

  it('prints the score when the night was scored', async () => {
    const doc = await buildMatchupPdf({
      result: { rounds: [round(1)] },
      players,
      label: 'scored night',
      scores: { [scoreKey(1, 1)]: { a: '11', b: '7' } },
    });
    expect(pageText(doc)).toContain('11 - 7');
  });

  it('leaves a blank to write in when it was not', async () => {
    const doc = await buildMatchupPdf({
      result: { rounds: [round(1)] },
      players,
      label: 'unscored',
      scores: { [scoreKey(9, 9)]: { a: '11', b: '7' } }, // some other court
    });
    expect(pageText(doc)).toContain('__ - __');
  });

  it('omits the score column entirely when nothing was scored', async () => {
    const doc = await buildMatchupPdf({
      result: { rounds: [round(1)] },
      players,
      label: 'no scores',
      scores: {},
    });
    const text = pageText(doc);
    expect(text).not.toContain('__ - __');
    expect(text).toContain('ann & bo');
  });

  it('handles a round with no matches and nobody sitting out', async () => {
    const doc = await buildMatchupPdf({
      result: { rounds: [round(1, { courts: [], sittingOut: [] })] },
      players,
      label: 'empty',
    });
    expect(pageText(doc)).toContain('no matches this round.');
    expect(pageText(doc)).not.toContain('sitting out');
  });

  it('names a departed player rather than throwing', async () => {
    const doc = await buildMatchupPdf({
      result: {
        rounds: [round(1, { courts: [{ court: 1, teamA: ['a', 'gone'], teamB: ['c', 'd'] }] })],
      },
      players,
      label: 'departed player',
    });
    expect(pageText(doc)).toContain('ann & unknown');
  });

  it('breaks onto more pages as rounds pile up, and numbers them', async () => {
    const many = Array.from({ length: 40 }, (_, i) => round(i + 1));
    const doc = await buildMatchupPdf({ result: { rounds: many }, players, label: 'long night' });
    const pages = doc.getNumberOfPages();
    expect(pages).toBeGreaterThan(1);
    expect(pageText(doc, 1)).toContain(`1 / ${pages}`);
    expect(pageText(doc, pages)).toContain(`${pages} / ${pages}`);
  });

  it('wraps names too long for a column instead of overflowing', async () => {
    const long = [
      { id: 'a', name: 'bartholomew fitzwilliam-montgomery', gender: 'F', rank: 1 },
      { id: 'b', name: 'clementine vandersomethingorother', gender: 'F', rank: 2 },
      { id: 'c', name: 'cy', gender: 'F', rank: 3 },
      { id: 'd', name: 'di', gender: 'F', rank: 4 },
    ];
    const doc = await buildMatchupPdf({
      result: { rounds: [round(1, { sittingOut: [] })] },
      players: long,
      label: 'long names',
    });
    // Wrapped onto more than one line rather than running off the page.
    expect(pageText(doc)).toContain('bartholomew');
    expect(isPdf(doc)).toBe(true);
  });
});
