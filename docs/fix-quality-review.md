# Fix quality review (REQ-06, AC-06)

Status: In Progress

| | Reviewer |
| --- | --- |
| Name | Prisha |
| Date | 12/12/2026 |
| Latest Commit | 5295543 |

For each row answer Y or N for each question, in the order R / A / U:

- **R, relevant:** the fix addresses the problem described, under the right WCAG criterion.
- **A, accurate:** following the steps would really fix it (try it in the named program when unsure).
- **U, useful:** a professor with no accessibility training could follow it.

A row passes when both reviewers answer Y to all three. AC-06 is met when every row passes; correct any failing text in `src/checks/` and review that row again.

| # | File | WCAG | Problem shown to the user | Suggested fix | Relevant | Accurate | Useful | Screenshot |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | HTML | 1.1.1 | Image has no alt attribute, so screen reader users get no description of it. | Add a descriptive alt attribute, or alt="" if the image is purely decorative. | Y | Y | Y | |
| 2 | HTML | 1.1.1 | Image alt text "IMG_2041.jpg" is a file name or generic word, so it does not describe the image. | Replace the alt text with a short description of what the image shows or does, or use alt="" if it is decorative. | Y | Y | Y | |
| 3 | HTML | 1.1.1 | Image button has no alt text, so screen reader users cannot tell what it does. | Add an alt attribute that names the action, for example alt="Search". | Y | Y | Y | |
| 4 | HTML | 1.1.1 | Image map area has no alt text, so screen reader users cannot tell where the link goes. | Add an alt attribute to the area that describes the link destination. | Y | Y | Y | |
| 5 | HTML | 1.1.1 | SVG image has role="img" but no accessible name. | Add an aria-label to the svg, or a &lt;title> element as its first child, describing the image. | Y | Y | Y | |
| 6 | HTML | 1.3.1 | Heading level jumps from 1 to 3, so the outline screen reader users navigate by has a gap. | Use a level 2 heading here, or restructure the headings so each level follows the one above it. | Y | Y | Y | |
| 7 | HTML | 1.3.1 | Data table has no header cells, so screen readers cannot announce which row or column a cell belongs to. | Mark the header row or column with &lt;th> elements (with scope="col" or scope="row"). If the table is only for layout, add role="presentation". | Y | Y | Y | |
| 8 | HTML | 1.4.3 | Text color #999999 on background #ffffff has a contrast ratio of 2.84:1, below the 4.5:1 minimum, so it is hard to read for people with low vision. | Darken the text or lighten the background until the contrast ratio is at least 4.5:1 (for example, use #595959 or darker text on a white background). | Y | Y | Y | |
| 9 | HTML | 2.4.2 | The page has no title, so screen reader and browser-tab users cannot tell what the page is. | Add a &lt;title> element inside &lt;head> that describes the page, for example &lt;title>ECE 101 Syllabus&lt;/title>. | Y | Y | Y | |
| 10 | HTML | 2.4.4 | Link text "click here" does not say where the link goes when read on its own. | Rewrite the link text to name its destination, for example "Download the Week 1 slides" instead of "click here". | Y | Y | Y | |
| 11 | HTML | 2.4.4 | Link has no text, so screen reader users hear only "link" with no destination. | Put descriptive text inside the link, or give an image inside it alt text that says where the link goes. | Y | Y | Y | |
| 12 | HTML | 3.1.1 | The page does not declare its language, so screen readers may mispronounce it. | Add a lang attribute to the html element, for example &lt;html lang="en">. | Y | Y | Y | |
| 13 | HTML | 3.1.1 | The page language "english language" is not a valid language code, so screen readers cannot use it. | Use a valid BCP 47 language code on the html element, for example lang="en" or lang="es-MX". | Y | Y | Y | |
| 14 | HTML | 4.1.2 | Form field has no label, so screen reader users are not told what to enter. | Add a &lt;label for="..."> that matches the field's id, or an aria-label describing the field. | Y | Y | Y | |
| 15 | HTML | 4.1.2 | Button has no text or label, so screen reader users cannot tell what it does. | Put text inside the button, or add an aria-label naming its action (for example aria-label="Close"). | Y | Y | Y | |
| 16 | HTML | 4.1.2 | Embedded frame has no title, so screen reader users cannot tell what it contains. | Add a title attribute to the iframe describing its content, for example title="Lecture 3 video". | Y | Y | Y | |
| 17 | PDF | 1.1.1 | The PDF is not tagged, so the images on page(s) 1 have no alternate text for screen reader users. | Tag the PDF (for example, export from Word with "Document structure tags for accessibility" on, or use Acrobat's Autotag), then add alternate text to each Figure tag. | Y | Y | Y | |
| 18 | PDF | 1.1.1 | Figure on page 1 has no alternate text, so screen reader users get no description of it. | In Acrobat, open Accessibility > Set Alternate Text (or the figure's tag properties) and enter a short description. Mark purely decorative images as artifacts instead. | Y | Y | Y | |
| 19 | PDF | 1.3.1 | The PDF is not tagged, so screen readers cannot identify its headings, lists, tables or reading order. | Recreate the PDF from the source document with tagging enabled (in Word: File > Save As > PDF > Options > "Document structure tags for accessibility"), or run Autotag in Acrobat and review the tags. | Y | Y | Y | |
| 20 | PDF | 1.3.1 | Text on page 1 is not part of the tag structure, so screen readers may skip it or read it in the wrong order. | In Acrobat, open the Reading Order tool, select the text and give it a tag (for example Text/Paragraph), then check its position in the Tags panel. Mark it as an artifact only if it is decoration such as a page number. | Y | Y | Y | |
| 21 | PDF | 1.3.1 | Table has no header cells (TH tags), so screen readers cannot announce which row or column a cell belongs to. | Mark the header row or column cells with TH tags (in Acrobat: Table Editor > Table Cell Properties > Header cell), or mark the table as an artifact if it is only for layout. | Y | Y | Y | |
| 22 | PDF | 1.4.3 | Text color #b3b3b3 on background #ffffff on page 1 has a contrast ratio of 2.09:1, below the 4.5:1 minimum, so it is hard to read for people with low vision. | In the source document, darken the text or lighten the background until the contrast ratio is at least 4.5:1, then export the PDF again (in Acrobat: Edit PDF, select the text, and change its color). | Y | Y | Y | |
| 23 | PDF | 1.4.5 | Page(s) 1 contain images but no real text, which usually means a scanned page. Screen readers cannot read it and the text cannot be resized or searched. | Run OCR (for example, Acrobat > Scan & OCR > Recognize Text) or recreate the page from the original digital source, then tag it. | Y | Y | Y | |
| 24 | PDF | 2.4.2 | The PDF has no document title, so screen readers and browser tabs show only the file name. | Set a descriptive title (in Word: File > Info > Title; in Acrobat: File > Properties > Description > Title) and set Initial View > Show to "Document Title". | Y | Y | Y | |
| 25 | PDF | 2.4.2 | The PDF has a title, but viewers are not told to display it, so the file name is shown instead. | In Acrobat, open File > Properties > Initial View and set Show to "Document Title" (DisplayDocTitle). | Y | Y | Y | |
| 26 | PDF | 3.1.1 | The PDF does not declare its language, so screen readers may mispronounce it. | Set the document language (in Acrobat: File > Properties > Advanced > Language; in Word, set the proofing language before exporting). | Y | Y | Y | |
| 27 | PDF | 4.1.2 | Form field "student_id" has no tooltip (accessible name), so screen reader users are not told what to enter. | In Acrobat, open the field's Properties > General and enter a Tooltip that describes what to enter. | Y | Y | Y | |
| 28 | Word | 1.1.1 | Image "Picture 1" has no alt text, so screen reader users get no description of it. | Right-click the image in Word, choose "Edit Alt Text", and describe what it shows, or tick "Mark as decorative" if it adds no information. | Y | Y | Y | |
| 29 | Word | 1.3.1 | Table 1 has no header row marked, so screen readers cannot announce which column a cell belongs to. | Select the first row, open Table Properties > Row, and tick "Repeat as header row at the top of each page". | Y | Y | Y | |
| 30 | Word | 1.3.1 | Heading level jumps from 1 to 3, so the outline screen reader users navigate by has a gap. | Apply the "Heading 2" style here instead, so heading levels go down one step at a time. | Y | Y | Y | |
| 31 | Word | 1.3.1 | The document uses bold or large text as headings (1 paragraph(s)) but no Heading styles, so screen reader users cannot navigate by heading. | Apply Word's built-in "Heading 1", "Heading 2"... styles from the Home tab to section titles instead of formatting them by hand. | Y | Y | Y | |
| 32 | Word | 1.4.3 | Text color #a6a6a6 on background #ffffff has a contrast ratio of 2.43:1, below the 4.5:1 minimum, so it is hard to read for people with low vision. | Change the font color (Home > Font Color) to a darker shade, or "Automatic", so the contrast ratio is at least 4.5:1. If the color comes from a style, change it once for the whole document with Home > Styles > Modify. | Y | Y | Y | |
| 33 | Word | 2.4.2 | The Word document has no title, so screen readers, browser tabs and exported PDFs show only the file name. | In Word, open File > Info and fill in the Title property with a descriptive title. | Y | Y | Y | |
| 34 | Word | 2.4.4 | Link text "click here" does not say where the link goes when read on its own. | Edit the link (Insert > Link) and change "Text to display" to name the destination, for example "Week 1 slides". | Y | Y | Y | |
| 35 | Word | 2.4.4 | Link has no text, so screen reader users hear only "link" with no destination. | Select the link and type descriptive text for it (Insert > Link > Text to display). | Y | Y | Y | |
| 36 | Word | 3.1.1 | The Word document does not declare its language, so screen readers may mispronounce it. | Select all text, open Review > Language > Set Proofing Language, choose the document's language, and click "Default". | Y | Y | Y | |

**Result:** 36 of 36 rows passed.
