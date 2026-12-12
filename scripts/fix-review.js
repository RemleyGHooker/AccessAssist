// Writes docs/fix-quality-review.md (npm run review:fixes): one example of every kind of fix the
// rules write, for two people to rate against AC-06 ("relevant and useful"). The ratings are left
// blank on purpose: only a person can fill them in. An existing sheet is never overwritten, so
// ratings cannot be lost; delete or rename the file to start a new review.

import { existsSync, writeFileSync } from 'node:fs';
import { strToU8, zipSync } from 'fflate';
import { PDFDocument, PDFName } from 'pdf-lib';
import { analyze } from '../src/analyzer.js';
import { builders, fixtures } from '../src/fixtures.js';

const OUT = new URL('../docs/fix-quality-review.md', import.meta.url);
if (existsSync(OUT)) {
  console.error('docs/fix-quality-review.md already exists; delete or rename it to start a new review.');
  process.exit(1);
}

const HTML = 'text/html';
const PDF = 'application/pdf';
const DOCX = fixtures.accessibleDocx.type;
const page = (body) => Buffer.from(builders.html(`<h1>Week 1</h1>${body}`));

// Word: skipped heading level, hand-formatted heading, vague link and empty link.
const word = (body) => Buffer.from(zipSync({
  'word/document.xml': strToU8(`<w:document><w:body>${body}</w:body></w:document>`),
  'word/styles.xml': strToU8('<w:styles><w:style w:type="paragraph" w:styleId="H1"><w:name w:val="heading 1"/></w:style><w:style w:type="paragraph" w:styleId="H3"><w:name w:val="heading 3"/></w:style></w:styles>'),
}));
const para = (text, style = '', rPr = '') => `<w:p><w:pPr>${style && `<w:pStyle w:val="${style}"/>`}</w:pPr><w:r><w:rPr>${rPr}</w:rPr><w:t>${text}</w:t></w:r></w:p>`;
const link = (text) => `<w:p><w:hyperlink><w:r><w:t>${text}</w:t></w:r></w:hyperlink></w:p>`;

// PDF: table with no header cells, unnamed form field, title that viewers are not told to show.
async function pdfProblems() {
  const doc = await PDFDocument.load(builders.coursePdf());
  const root = doc.catalog.lookup(PDFName.of('StructTreeRoot')).lookup(PDFName.of('K')).lookup(PDFName.of('K'));
  root.push(doc.context.register(doc.context.obj({ Type: 'StructElem', S: 'Table', K: [] })));
  doc.getForm().createTextField('student_id').addToPage(doc.getPages()[0], { x: 72, y: 300 });
  doc.catalog.delete(PDFName.of('ViewerPreferences'));
  return Buffer.from(await doc.save());
}

const samples = [
  ...Object.values(fixtures).filter((f) => f.data.length < 100_000).map((f) => [f.type, f.data]),
  [HTML, page('<img src="a.png" alt="IMG_2041.jpg"><input type="image" src="go.png"><map name="m"><area href="/lab"></map><svg role="img"></svg>')],
  [HTML, page('<table><tr><td>Week</td></tr><tr><td>1</td></tr></table><a href="/x"></a><button></button><iframe src="v"></iframe>')],
  [HTML, Buffer.from(builders.html('<h1>T</h1>', ' lang="english language"'))],
  [PDF, builders.coursePdf({ text: false })],
  [PDF, builders.coursePdf({ lang: null, title: null })],
  [DOCX, builders.courseDocx({ title: null, lang: null, headerRow: false })],
  [PDF, await pdfProblems()],
  [DOCX, word(para('Course', 'H1') + para('Grading', 'H3') + link('click here') + link(''))],
  [DOCX, word(para('Grading policy', '', '<w:b/>') + para('Exams count for half of the grade.'))],
];
const LABEL = { [HTML]: 'HTML', [PDF]: 'PDF', [DOCX]: 'Word' };

const seen = new Set();
const rows = [];
for (const [mime, buffer] of samples) {
  let result;
  try { result = await analyze({ mime, buffer, wcagLevel: 'AA' }); } catch { continue; } // the unreadable fixtures have no fixes
  for (const i of result.issues) {
    const kind = `${mime} ${i.wcag_criterion} ${i.suggested_fix.replace(/[\d.]+/g, '#')}`;
    if (seen.has(kind)) continue;
    seen.add(kind);
    rows.push({ type: LABEL[mime], ...i });
  }
}
rows.sort((a, b) => a.type.localeCompare(b.type) || a.wcag_criterion.localeCompare(b.wcag_criterion));

const cell = (s) => String(s).replace(/\|/g, '\\|').replace(/</g, '&lt;').replace(/\s+/g, ' ');
writeFileSync(OUT, `# Fix quality review (REQ-06, AC-06)

Status: **not reviewed yet.** AC-06 says the quality of the guidance needs human judgment, so this sheet counts as evidence only after people fill it in.

| | Reviewer 1 | Reviewer 2 |
| --- | --- | --- |
| Name | | |
| Date | | |
| Commit reviewed | | |

Work alone first, then compare. For each row answer Y or N for each question, in the order R / A / U:

- **R, relevant:** the fix addresses the problem described, under the right WCAG criterion.
- **A, accurate:** following the steps would really fix it (try it in the named program when unsure).
- **U, useful:** a professor with no accessibility training could follow it.

A row passes when both reviewers answer Y to all three. AC-06 is met when every row passes; correct any failing text in \`src/checks/\` and review that row again.

| # | File | WCAG | Problem shown to the user | Suggested fix | Reviewer 1 (R/A/U) | Reviewer 2 (R/A/U) | Notes |
| --- | --- | --- | --- | --- | --- | --- | --- |
${rows.map((r, n) => `| ${n + 1} | ${r.type} | ${r.wcag_criterion} | ${cell(r.description)} | ${cell(r.suggested_fix)} | | | |`).join('\n')}

**Result:** ___ of ${rows.length} rows passed. Rows corrected and reviewed again: ___
`);
console.log(`docs/fix-quality-review.md written with ${rows.length} fixes to review.`);
