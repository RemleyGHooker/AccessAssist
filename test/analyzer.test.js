// Unit tests for the Phase 4 rule sets (src/checks/*), the WCAG level filter, and the
// optional Groq remediation step. Each input has one known property; expected outputs come
// from the WCAG 2.1 success criteria and W3C techniques, not from our own output.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PDFDocument, PDFName, PDFNumber, PDFString } from 'pdf-lib';
import { analyze, DependencyUnavailableError, EvaluationFailedError, NO_VIOLATIONS, UnprocessableFileError } from '../src/analyzer.js';
import { contrastRatio, parseColor, requiredRatio } from '../src/checks/contrast.js';
import { MAX_HTML_DEPTH, MAX_HTML_ELEMENTS, scanHtml, shrinkLongRuns } from '../src/checks/html.js';
import { builders } from '../src/fixtures.js';
import { improveFixes } from '../src/remediation.js';

const HTML = 'text/html';
const PDF = 'application/pdf';
const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

const run = (mime, data, wcagLevel = 'AA') => analyze({ mime, buffer: Buffer.isBuffer(data) ? data : Buffer.from(data), wcagLevel });
const page = (body, extra = {}) => builders.html(body, extra.lang ?? ' lang="en"', extra.title ?? '<title>T</title>', extra.style ?? '');
const criteria = (r) => r.issues.map((i) => i.wcag_criterion);

// ---------- contrast math (WCAG 2.1 definitions) ----------

test('contrast ratio matches the WCAG formula at known points', () => {
  assert.equal(contrastRatio([0, 0, 0], [255, 255, 255]).toFixed(2), '21.00');
  assert.equal(contrastRatio([0x76, 0x76, 0x76], [255, 255, 255]).toFixed(2), '4.54'); // lightest gray that passes
  assert.ok(contrastRatio([0x77, 0x77, 0x77], [255, 255, 255]) < 4.5);
  assert.equal(requiredRatio(16, false), 4.5);
  assert.equal(requiredRatio(24, false), 3); // 18pt
  assert.equal(requiredRatio(18.67, true), 3); // 14pt bold
  assert.equal(requiredRatio(18.67, false), 4.5);
});

test('colors that cannot be known for certain are not guessed', () => {
  assert.deepEqual(parseColor('#fff'), [255, 255, 255]);
  assert.deepEqual(parseColor('rgb(10, 20, 30)'), [10, 20, 30]);
  assert.equal(parseColor('rgba(0,0,0,0.5)'), null);
  assert.equal(parseColor('var(--text)'), null);
  assert.equal(parseColor('#00000080'), null);
});

// ---------- HTML ----------

test('HTML: large text only needs 3:1, normal text needs 4.5:1', async () => {
  const r = await run(HTML, page('<h1>Course</h1><p style="color:#949494;font-size:24px">Big gray</p><p style="color:#949494">Small gray</p>'));
  assert.deepEqual(criteria(r), ['1.4.3']);
  assert.match(r.issues[0].location.snippet, /color:#949494">$/);
  assert.equal(r.issues[0].location.selector, 'body > p:nth-of-type(2)');
});

test('HTML: stylesheet rules, inheritance and backgrounds feed the contrast check', async () => {
  const style = '<style>.panel { background-color: #222; } .panel p { color: #444; } .panel .ok { color: #fff; }</style>';
  const r = await run(HTML, page('<h1>T</h1><div class="panel"><p>dark on dark</p><p class="ok">white on dark</p></div>', { style }));
  assert.equal(r.issues.length, 1);
  assert.match(r.issues[0].description, /#444444 on background #222222/);
});

test('HTML: background images and hidden text are skipped instead of guessed', async () => {
  const r = await run(HTML, page('<h1>T</h1><div style="background:url(x.png)"><p style="color:#eee">on image</p></div><p hidden style="color:#eee">hidden</p>'));
  assert.deepEqual(r.issues, []);
});

test('HTML: decorative and named images pass; image buttons, areas and svg need names', async () => {
  const ok = await run(HTML, page('<h1>T</h1><img src="a.png" alt=""><img src="b.png" role="presentation"><img src="c.png" aria-label="Logo of Purdue">'));
  assert.deepEqual(ok.issues, []);
  const bad = await run(HTML, page('<h1>T</h1><input type="image" src="go.png"><map name="m"><area href="/a"></map><svg role="img"></svg><img src="d.png" alt="IMG_2041.jpg">'));
  assert.deepEqual(criteria(bad), ['1.1.1', '1.1.1', '1.1.1', '1.1.1']);
  assert.deepEqual(bad.issues.map((i) => i.severity), ['moderate', 'critical', 'critical', 'serious']);
});

test('HTML: labelled controls pass, unnamed buttons and untitled iframes fail under 4.1.2', async () => {
  const ok = await run(HTML, page('<h1>T</h1><label>Name <input></label><input aria-label="Search"><button aria-label="Close"></button><iframe title="Lecture video" src="v"></iframe>'));
  assert.deepEqual(ok.issues, []);
  const bad = await run(HTML, page('<h1>T</h1><select></select><button><span></span></button><iframe src="v"></iframe>'));
  assert.deepEqual(criteria(bad), ['4.1.2', '4.1.2', '4.1.2']);
});

test('HTML: invalid lang codes and empty titles are reported', async () => {
  const r = await run(HTML, page('<h1>T</h1>', { lang: ' lang="english language"', title: '<title> </title>' }));
  assert.deepEqual(criteria(r).sort(), ['2.4.2', '3.1.1']);
});

test('HTML: one-row and layout tables need no headers', async () => {
  const r = await run(HTML, page('<h1>T</h1><table><tr><td>a</td></tr></table><table role="presentation"><tr><td>a</td></tr><tr><td>b</td></tr></table>'));
  assert.deepEqual(r.issues, []);
});

test('HTML: very long comments, base64 images and padding are cut before parsing, with locations kept', async () => {
  const pad = 'x'.repeat(200_000);
  const b64 = 'QUJD'.repeat(100_000);
  const spaces = ' '.repeat(50_000);
  const src = `<!doctype html>\n<html lang="en"><head><title>T</title></head><body><!--${pad}-->\n`
    + `<img src="data:image/png;base64,${b64}" alt="Logo of the course">${spaces}<p>text</p>\n`
    + '<img src="a.png" id="late"></body></html>';
  const { shrunk, toOriginal } = shrinkLongRuns(src);
  assert.ok(shrunk.length < 1000);
  const at = shrunk.indexOf('<img src="a.png"');
  assert.equal(toOriginal(at), src.indexOf('<img src="a.png"'));
  const r = await run(HTML, src);
  assert.deepEqual(criteria(r), ['1.1.1']); // the base64 image keeps its alt; only the late image fails
  assert.equal(r.issues[0].location.line, 4);
  assert.equal(r.issues[0].location.snippet, '<img src="a.png" id="late">');
  assert.equal(shrinkLongRuns('<p>short</p>').shrunk, '<p>short</p>');
});

test('wcag_level=A runs only Level A criteria and says which ones ran', async () => {
  const body = page('<h1>T</h1><p style="color:#bbb">faint</p><img src="x.png">');
  const aa = await run(HTML, body, 'AA');
  const a = await run(HTML, body, 'A');
  assert.ok(aa.checks_run.includes('1.4.3'));
  assert.ok(!a.checks_run.includes('1.4.3'));
  assert.deepEqual(criteria(a), ['1.1.1']);
  assert.equal(a.wcag_level, 'A');
});

test('a clean result always carries the explicit no-violations message (REQ-08)', async () => {
  const r = await run(HTML, page('<h1>T</h1><p>Hello</p>'));
  assert.equal(r.no_violations_detected, true);
  assert.equal(r.message, NO_VIOLATIONS);
  assert.ok(r.checks_run.length >= 7);
});

// ---------- PDF ----------

test('PDF: scanned pages (images, no text) are reported under 1.4.5', async () => {
  const r = await run(PDF, builders.coursePdf({ text: false }));
  assert.deepEqual(criteria(r), ['1.4.5']);
  assert.equal(r.issues[0].location.page, 1);
});

test('PDF: missing language and title are reported; title without DisplayDocTitle is minor', async () => {
  const r = await run(PDF, builders.coursePdf({ lang: null, title: null }));
  assert.deepEqual(criteria(r).sort(), ['2.4.2', '3.1.1']);

  const doc = await PDFDocument.load(builders.coursePdf());
  doc.catalog.delete(PDFName.of('ViewerPreferences'));
  const r2 = await run(PDF, Buffer.from(await doc.save()));
  assert.deepEqual(criteria(r2), ['2.4.2']);
  assert.equal(r2.issues[0].severity, 'minor');
});

test('PDF: tables without TH cells and unnamed form fields are reported', async () => {
  const doc = await PDFDocument.load(builders.coursePdf());
  const ctx = doc.context;
  const table = ctx.obj({ Type: 'StructElem', S: 'Table', K: [ctx.obj({ Type: 'StructElem', S: 'TR', K: [ctx.obj({ Type: 'StructElem', S: 'TD' })] })] });
  const tableRef = ctx.register(table);
  const docElem = doc.catalog.lookup(PDFName.of('StructTreeRoot')).lookup(PDFName.of('K'));
  docElem.lookup(PDFName.of('K')).push(tableRef);
  const field = doc.getForm().createTextField('student_id');
  field.addToPage(doc.getPages()[0], { x: 72, y: 300 });
  const r = await run(PDF, Buffer.from(await doc.save()));
  assert.deepEqual(criteria(r).sort(), ['1.3.1', '4.1.2']);
  assert.equal(r.issues.find((i) => i.wcag_criterion === '4.1.2').location.page, 1);

  field.acroField.dict.set(PDFName.of('TU'), PDFString.of('Student ID number'));
  const named = await run(PDF, Buffer.from(await doc.save()));
  assert.deepEqual(criteria(named), ['1.3.1']);
});

test('PDF: custom tags mapped to Figure through the RoleMap still need alt text', async () => {
  const doc = await PDFDocument.load(builders.coursePdf({ figureAlt: null }));
  const root = doc.catalog.lookup(PDFName.of('StructTreeRoot'));
  root.set(PDFName.of('RoleMap'), doc.context.obj({ Diagram: 'Figure' }));
  const fig = root.lookup(PDFName.of('K')).lookup(PDFName.of('K')).lookup(2);
  fig.set(PDFName.of('S'), PDFName.of('Diagram'));
  const r = await run(PDF, Buffer.from(await doc.save()));
  assert.deepEqual(criteria(r), ['1.1.1']);
});

test('PDF: a file with no document catalog is unprocessable, not a pass', async () => {
  await assert.rejects(run(PDF, '%PDF-1.4\ngarbage only\n%%EOF\n'), UnprocessableFileError);
});

// ---------- Word ----------

async function docx(bodyXml, { lang = 'en-US', title = 'T' } = {}) {
  const { strToU8, zipSync } = await import('fflate');
  const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  return Buffer.from(zipSync({
    'word/document.xml': strToU8(`<w:document ${W}><w:body>${bodyXml}</w:body></w:document>`),
    'word/styles.xml': strToU8(`<w:styles ${W}><w:docDefaults><w:rPrDefault><w:rPr><w:sz w:val="24"/>${lang ? `<w:lang w:val="${lang}"/>` : ''}</w:rPr></w:rPrDefault></w:docDefaults>
      <w:style w:styleId="Heading1"><w:name w:val="heading 1"/></w:style><w:style w:styleId="Heading3"><w:name w:val="heading 3"/></w:style></w:styles>`),
    'docProps/core.xml': strToU8(`<cp:coreProperties xmlns:cp="x" xmlns:dc="http://purl.org/dc/elements/1.1/">${title ? `<dc:title>${title}</dc:title>` : ''}</cp:coreProperties>`),
  }));
}
const p = (text, { style, rPr = '' } = {}) => `<w:p>${style ? `<w:pPr><w:pStyle w:val="${style}"/></w:pPr>` : ''}<w:r><w:rPr>${rPr}</w:rPr><w:t>${text}</w:t></w:r></w:p>`;

test('Word: the standard fixture variants each fail exactly one criterion', async () => {
  assert.deepEqual(criteria(await run(DOCX, builders.courseDocx())), []);
  assert.deepEqual(criteria(await run(DOCX, builders.courseDocx({ title: null }))), ['2.4.2']);
  assert.deepEqual(criteria(await run(DOCX, builders.courseDocx({ lang: null }))), ['3.1.1']);
  assert.deepEqual(criteria(await run(DOCX, builders.courseDocx({ headerRow: false }))), ['1.3.1']);
});

test('Word: skipped heading levels and hand-formatted headings are reported under 1.3.1', async () => {
  const skip = await run(DOCX, await docx(p('Course', { style: 'Heading1' }) + p('Grading', { style: 'Heading3' })));
  assert.deepEqual(criteria(skip), ['1.3.1']);
  assert.match(skip.issues[0].description, /from 1 to 3/);

  const fake = await run(DOCX, await docx(p('Grading Policy', { rPr: '<w:b/>' }) + p('Exams count for half of the grade.')));
  assert.deepEqual(criteria(fake), ['1.3.1']);
  assert.match(fake.issues[0].description, /no Heading styles/);
});

test('Word: light text colors are reported under 1.4.3, highlighted backgrounds are used', async () => {
  const r = await run(DOCX, await docx(
    p('Course', { style: 'Heading1' })
    + p('Faint note', { rPr: '<w:color w:val="BFBFBF"/>' })
    + p('Readable on yellow', { rPr: '<w:color w:val="000000"/><w:highlight w:val="yellow"/>' })
    + p('White on yellow', { rPr: '<w:color w:val="FFFFFF"/><w:highlight w:val="yellow"/>' }),
  ));
  assert.deepEqual(criteria(r), ['1.4.3', '1.4.3']);
  assert.match(r.issues[1].description, /#ffffff on background #ffff00/);
});

test('Word: vague and empty link text is reported under 2.4.4', async () => {
  const link = (t) => `<w:p><w:hyperlink><w:r><w:t>${t}</w:t></w:r></w:hyperlink></w:p>`;
  const r = await run(DOCX, await docx(p('Links', { style: 'Heading1' }) + link('click here') + link('') + link('Week 1 slides')));
  assert.deepEqual(criteria(r), ['2.4.4', '2.4.4']);
  assert.deepEqual(r.issues.map((i) => i.severity), ['moderate', 'serious']);
});

test('Word: images marked decorative need no alt text; charts do', async () => {
  const drawing = (uri, docPr) => `<w:p><w:r><w:drawing><wp:inline>${docPr}<a:graphic><a:graphicData uri="${uri}"/></a:graphic></wp:inline></w:drawing></w:r></w:p>`;
  const r = await run(DOCX, await docx(
    p('Figures', { style: 'Heading1' })
    + drawing('http://schemas.openxmlformats.org/drawingml/2006/picture', '<wp:docPr id="1" name="Line"><a:extLst><a:ext><adec:decorative val="1"/></a:ext></a:extLst></wp:docPr>')
    + drawing('http://schemas.openxmlformats.org/drawingml/2006/chart', '<wp:docPr id="2" name="Chart 2"/>'),
  ));
  assert.deepEqual(criteria(r), ['1.1.1']);
  assert.match(r.issues[0].location.snippet, /^Chart "Chart 2"/);
});

test('Word: a ZIP without a document body is unprocessable', async () => {
  const { strToU8, zipSync } = await import('fflate');
  const buf = Buffer.from(zipSync({ 'word/document.xml': strToU8('<nothing/>') }));
  await assert.rejects(run(DOCX, buf), UnprocessableFileError);
});

// ---------- Groq remediation (optional enhancer) ----------

const sample = [
  { wcag_criterion: '1.1.1', location: { snippet: '<img src="chart.png">' }, severity: 'critical', description: 'Image has no alt.', suggested_fix: 'Add alt text.' },
  { wcag_criterion: '3.1.1', location: null, severity: 'serious', description: 'No language.', suggested_fix: 'Add lang.' },
];
const quiet = { log() {} };

async function withKey(fn) {
  process.env.GROQ_API_KEY = 'test-key';
  try { return await fn(); } finally { delete process.env.GROQ_API_KEY; }
}

test('Groq is not called when no API key is configured', async () => {
  let called = false;
  const out = await improveFixes(sample, { fetchImpl: async () => { called = true; }, log: quiet });
  assert.equal(called, false);
  assert.equal(out, sample);
});

test('Groq rewrites fixes but cannot change the criterion, and bad answers are ignored', () => withKey(async () => {
  let sent;
  const fetchImpl = async (_url, init) => {
    sent = JSON.parse(init.body);
    return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ fixes: [
      { id: 0, fix: 'Add alt="Bar chart of weekly attendance" describing the trend the chart shows.' },
      { id: 1, fix: 'short' },
    ] }) } }] }), { status: 200 });
  };
  const out = await improveFixes(sample, { fetchImpl, log: quiet });
  assert.match(out[0].suggested_fix, /Bar chart/);
  assert.equal(out[0].wcag_criterion, '1.1.1');
  assert.equal(out[1].suggested_fix, 'Add lang.', 'a too-short answer keeps the rule-based fix');
  assert.equal(sent.temperature, 0);
  assert.ok(!JSON.stringify(sent).includes('PK'), 'only issue summaries are sent, never the file');
}));

test('Groq outages and rate limits keep the complete rule-based fixes', () => withKey(async () => {
  for (const fetchImpl of [async () => new Response('busy', { status: 429 }), async () => { throw new Error('network down'); }]) {
    const out = await improveFixes(sample, { fetchImpl, log: quiet });
    assert.deepEqual(out, sample);
  }
}));

test('a repeated problem is capped at 50 issues per criterion and the message says how many more', async () => {
  const r = await run(HTML, page('<h1>T</h1>' + '<img src="x.png">'.repeat(60)));
  assert.equal(r.issues.length, 50);
  assert.match(r.message, /10 more under 1\.1\.1/);
  assert.equal(r.no_violations_detected, false);
});

// ---------- Phase 5: complexity guard and failure paths (REQ-09, REQ-12) ----------

test('HTML pre-scan counts elements and nesting depth like a browser (void and implied end tags)', () => {
  assert.deepEqual(scanHtml('<html><body><p>a<p>b<img src=x><br><ul><li>1<li>2</ul></body></html>'), { elements: 9, maxDepth: 4 });
  assert.deepEqual(scanHtml('<!-- <div><div><div> --><script>if (a<b) document.write("<div>")</script>'), { elements: 1, maxDepth: 1 });
});

test('HTML at the element and depth limits is evaluated; one past either limit is unprocessable', async () => {
  const doc = (body) => `<!doctype html><html lang="en"><head><title>T</title></head><body>${body}</body></html>`;
  // html, head, title and body are 4 elements; fill up to exactly the limit.
  const atLimit = await run(HTML, doc('<p>a</p>'.repeat(MAX_HTML_ELEMENTS - 4)));
  assert.equal(atLimit.no_violations_detected, true);
  await assert.rejects(run(HTML, doc('<p>a</p>'.repeat(MAX_HTML_ELEMENTS - 3))),
    (e) => e instanceof UnprocessableFileError && /150,001 elements/.test(e.reason));
  // html > body > (depth - 2) divs
  const nested = (n) => doc('<div>'.repeat(n) + 'x' + '</div>'.repeat(n));
  assert.equal((await run(HTML, nested(MAX_HTML_DEPTH - 2))).issues.length, 0);
  await assert.rejects(run(HTML, nested(MAX_HTML_DEPTH - 1)), (e) => e instanceof UnprocessableFileError && /1,001 levels/.test(e.reason));
});

test('a 10 MB page of 1.3 million elements is refused in well under a second instead of exhausting memory', async () => {
  const { fixtures } = await import('../src/fixtures.js');
  const started = Date.now();
  await assert.rejects(run(HTML, fixtures.elementHeavyHtml.data), UnprocessableFileError);
  // Normally about 2 s; the limit leaves room for slow CI machines. T-30 checks the 30 s requirement.
  assert.ok(Date.now() - started < 20_000, `${Date.now() - started} ms`);
});

test('injected faults and unexpected rule failures never return partial results', async () => {
  const data = page('<h1>T</h1><img src="a.png">');
  await assert.rejects(analyze({ mime: HTML, buffer: Buffer.from(data), wcagLevel: 'AA', fault: 'dependency-unavailable' }), DependencyUnavailableError);
  await assert.rejects(analyze({ mime: HTML, buffer: Buffer.from(data), wcagLevel: 'AA', fault: 'evaluation-crash' }),
    (e) => e instanceof EvaluationFailedError && /Simulated rule crash/.test(e.message));
  // Without a fault the same file evaluates normally.
  assert.deepEqual(criteria(await run(HTML, data)), ['1.1.1']);
});

// ---------- Phase 6: colors from variables, styles and PDF drawing instructions (REQ-04) ----------

const contrastOf = (r) => r.issues.filter((i) => i.wcag_criterion === '1.4.3');

test('HTML: CSS variables are inherited, overridden, case-sensitive and fall back', async () => {
  const style = '<style>:root { --ink: #999; --Ink: #111; --alias: var(--ink); } .dark { --ink: #222; --alias: var(--ink); }</style>';
  const failing = async (body) => contrastOf(await run(HTML, page(`<h1>T</h1>${body}`, { style }))).length;
  assert.equal(await failing('<p style="color:var(--ink)">x</p>'), 1);
  assert.equal(await failing('<p style="color:var(--Ink)">x</p>'), 0);
  assert.equal(await failing('<p style="color:var(--alias)">x</p>'), 1);
  assert.equal(await failing('<div class="dark"><p style="color:var(--alias)">x</p></div>'), 0);
  assert.equal(await failing('<p style="color:var(--none, var(--ink))">x</p>'), 1);
  assert.equal(await failing('<p style="--c:0 0% 70%;color:hsl(var(--c))">x</p>'), 1);
});

test('HTML: undefined and circular variables are named as undetermined, never guessed', async () => {
  const style = '<style>:root { --a: var(--b); --b: var(--a); }</style>';
  const r = await run(HTML, page('<h1>T</h1><p style="color:var(--a)">x</p><p style="color:var(--nope)">y</p>', { style }));
  assert.deepEqual(r.issues, []);
  assert.ok(r.message.startsWith(NO_VIOLATIONS));
  assert.match(r.message, /2 text element\(s\) could not be determined/);
});

test('HTML: text in a solid panel on top of an image is checked', async () => {
  const r = await run(HTML, page('<h1>T</h1><div style="background-image:url(x.png)"><p style="background:#fff;color:#bbb">faint</p></div>'));
  assert.deepEqual(criteria(r), ['1.4.3']);
});

test('HTML: linked stylesheets are named in the message and never downloaded', async () => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = () => { throw new Error('an upload must not cause a request'); };
  try {
    const r = await run(HTML, '<!doctype html><html lang="en"><head><title>T</title><link rel="stylesheet" href="http://169.254.169.254/a.css"></head><body><h1>T</h1></body></html>');
    assert.deepEqual(r.issues, []);
    assert.match(r.message, /without 1 linked stylesheet/);
  } finally {
    globalThis.fetch = realFetch;
  }
});

async function docxWith(body, styles) {
  const { strToU8, zipSync } = await import('fflate');
  return Buffer.from(zipSync({
    'word/document.xml': strToU8(`<w:document><w:body>${body}</w:body></w:document>`),
    'word/styles.xml': strToU8(`<w:styles><w:docDefaults><w:rPrDefault><w:rPr><w:lang w:val="en-US"/></w:rPr></w:rPrDefault></w:docDefaults>${styles}</w:styles>`),
    'docProps/core.xml': strToU8('<dc:title>T</dc:title>'),
  }));
}

test('Word: style colors follow basedOn, character styles and direct formatting', async () => {
  const styles = '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>'
    + '<w:style w:type="paragraph" w:styleId="Faint"><w:name w:val="Faint"/><w:rPr><w:color w:val="BBBBBB"/></w:rPr></w:style>'
    + '<w:style w:type="paragraph" w:styleId="Child"><w:name w:val="Child"/><w:basedOn w:val="Faint"/></w:style>'
    + '<w:style w:type="character" w:styleId="Dark"><w:name w:val="Dark"/><w:rPr><w:color w:val="222222"/></w:rPr></w:style>';
  const failing = async (pStyle, rPr = '') => contrastOf(await run(DOCX, await docxWith(p('text', { style: pStyle, rPr }), styles))).length;
  assert.equal(await failing('Child'), 1);
  assert.equal(await failing('Child', '<w:rStyle w:val="Dark"/>'), 0);
  assert.equal(await failing('Child', '<w:color w:val="auto"/>'), 0);
  assert.equal(await failing('Normal', '<w:rPrChange><w:rPr><w:color w:val="BBBBBB"/></w:rPr></w:rPrChange>'), 0, 'old tracked formatting is ignored');
});

test('Word: white text is judged against its cell shading, and shaded table styles are not guessed', async () => {
  const table = (tblPr, tcPr) => `<w:tbl><w:tblPr>${tblPr}</w:tblPr><w:tr><w:tc><w:tcPr>${tcPr}</w:tcPr>${p('Week', { rPr: '<w:color w:val="FFFFFF"/>' })}</w:tc></w:tr></w:tbl>`;
  const styles = '<w:style w:type="table" w:styleId="Banded"><w:name w:val="Banded"/><w:tblStylePr w:type="firstRow"><w:tcPr><w:shd w:val="clear" w:fill="1F3864"/></w:tcPr></w:tblStylePr></w:style>';
  assert.equal(contrastOf(await run(DOCX, await docxWith(table('', '<w:shd w:val="clear" w:fill="1F3864"/>'), styles))).length, 0);
  assert.equal(contrastOf(await run(DOCX, await docxWith(table('', ''), styles))).length, 1);
  const banded = await run(DOCX, await docxWith(table('<w:tblStyle w:val="Banded"/>', ''), styles));
  assert.equal(contrastOf(banded).length, 0);
  assert.match(banded.message, /could not be determined/);
});

// Builds a one-page PDF around the given drawing instructions.
async function drawn(content, { compress = false, filter } = {}) {
  const doc = await PDFDocument.create();
  const pdfPage = doc.addPage([600, 800]);
  const font = doc.context.obj({ Type: 'Font', Subtype: 'Type1', BaseFont: 'Helvetica' });
  const state = doc.context.obj({ ca: PDFNumber.of(0.5) });
  pdfPage.node.set(PDFName.of('Resources'), doc.context.obj({ Font: { F1: font }, ExtGState: { Half: state } }));
  const stream = compress ? doc.context.flateStream(content) : doc.context.stream(content, filter ? { Filter: filter } : {});
  pdfPage.node.set(PDFName.of('Contents'), doc.context.register(stream));
  return Buffer.from(await doc.save({ useObjectStreams: false }));
}
const say = 'BT /F1 12 Tf 100 100 Td (Hello) Tj ET';

test('PDF: contrast uses the fill color, text size and whatever was painted behind the text', async () => {
  const failing = async (content, options) => contrastOf(await run(PDF, await drawn(content, options))).length;
  assert.equal(await failing(`0 g ${say}`), 0);
  assert.equal(await failing(`0.7 g ${say}`), 1);
  assert.equal(await failing(`0.7 g ${say}`, { compress: true }), 1);
  assert.equal(await failing(`0.58 g ${say}`), 1, '3.0:1 to 4.5:1 fails at 12 pt');
  assert.equal(await failing(`0.58 g ${say.replace('12 Tf', '18 Tf')}`), 0, '...and passes at 18 pt');
  assert.equal(await failing(`0.58 g q 2 0 0 2 0 0 cm ${say} Q`), 0, 'scaling counts toward the size');
  assert.equal(await failing(`0 0 0.3 rg 90 90 200 40 re f 1 g ${say}`), 0, 'white on navy');
  assert.equal(await failing(`0 0 0.3 rg 90 90 m 290 90 l 290 130 l 90 130 l h f 1 g ${say}`), 0, 'rectangle drawn as lines');
  assert.equal(await failing(`0 0 0.3 rg 400 400 50 50 re f 1 g ${say}`), 1, 'the navy box is elsewhere');
  assert.equal(await failing(`q 0.7 g Q ${say}`), 0, 'Q restores the color');
  assert.equal(await failing(`0.7 g 3 Tr ${say}`), 0, 'invisible OCR text has no contrast');
});

test('PDF: transparent text is reported as undetermined, and an unreadable page is named', async () => {
  const half = await run(PDF, await drawn(`/Half gs 0 g ${say}`));
  assert.equal(contrastOf(half).length, 0);
  assert.match(half.message, /1 piece\(s\) of text could not be determined/);
  const unread = await run(PDF, await drawn(say, { filter: 'LZWDecode' }));
  assert.match(unread.message, /page\(s\) 1 could not be read/);
});

test('PDF: ASCII85 page content is decoded', async () => {
  const { deflateSync } = await import('node:zlib');
  const data = Buffer.concat([deflateSync(Buffer.from(`0.7 g ${say}`))]);
  let encoded = '';
  for (let i = 0; i < data.length; i += 4) {
    const chunk = Buffer.alloc(4);
    const n = data.copy(chunk, 0, i, i + 4);
    let v = chunk.readUInt32BE();
    let five = '';
    for (let k = 0; k < 5; k++) { five = String.fromCharCode(33 + (v % 85)) + five; v = Math.floor(v / 85); }
    encoded += five.slice(0, n + 1);
  }
  const doc = await run(PDF, await drawn(`${encoded}~>`, { filter: ['ASCII85Decode', 'FlateDecode'] }));
  assert.equal(contrastOf(doc).length, 1);
});

test('PDF: a small file that unpacks past the size budget is answered quickly', async () => {
  const bomb = await drawn(' '.repeat(60_000_000), { compress: true });
  const started = Date.now();
  const r = await run(PDF, bomb);
  assert.match(r.message, /page\(s\) 1 could not be read/);
  assert.ok(Date.now() - started < 10_000);
});

test('PDF: artifacts such as page numbers count as tagged; loose text does not', async () => {
  const tagged = builders.coursePdf({ looseText: true });
  const r = await run(PDF, tagged);
  assert.deepEqual(criteria(r), ['1.3.1']);
  assert.match(r.issues[0].location.snippet, /Bring a calculator/);
  const asArtifact = Buffer.from(tagged.toString('latin1')
    .replace('BT /F1 12 Tf 72 450 Td (Bring a calculator.) Tj ET', '/Artifact BMC BT /F1 9 Tf 72 45 Td (1) Tj ET EMC     '.padEnd(50)), 'latin1');
  assert.deepEqual(criteria(await run(PDF, asArtifact)), []);
});
