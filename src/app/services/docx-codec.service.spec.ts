import { TestBed } from '@angular/core/testing';
import JSZip from 'jszip';
import { DocxCodecService } from './docx-codec.service';

describe('DocxCodecService', () => {
  let service: DocxCodecService;

  beforeEach(() => {
    TestBed.configureTestingModule({});
    service = TestBed.inject(DocxCodecService);
  });

  it('splits a real .docx document at Word page break boundaries and exports updated runs', async () => {
    const zip = new JSZip();
    const xml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
      <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
        <w:body>
          <w:p>
            <w:pPr><w:pStyle w:val="Heading1"/></w:pPr>
            <w:r><w:t>First Page Heading</w:t></w:r>
          </w:p>
          <w:p>
            <w:r><w:rPr><w:b/></w:rPr><w:t>Original first paragraph.</w:t></w:r>
            <w:r><w:br w:type="page"/></w:r>
          </w:p>
          <w:p>
            <w:pPr><w:pStyle w:val="Heading1"/></w:pPr>
            <w:r><w:t>Second Page Heading</w:t></w:r>
          </w:p>
          <w:p>
            <w:r><w:t>Second page content.</w:t></w:r>
          </w:p>
          <w:sectPr/>
        </w:body>
      </w:document>`;

    zip.file('word/document.xml', xml);
    const base64 = await zip.generateAsync({ type: 'base64' });

    const imported = await service.importDocxFromBase64('Sample.docx', base64);
    expect(imported.pages.length).toBe(2);
    expect(imported.pages[0].sourceHtml).toContain('<h2>First Page Heading</h2>');
    expect(imported.pages[0].sourceHtml).toContain('<strong>Original first paragraph.</strong>');
    expect(imported.pages[1].sourceHtml).toContain('<h2>Second Page Heading</h2>');

    const exportedBase64 = await service.exportProjectToDocxBase64(
      {
        id: 'p1',
        name: 'Sample.docx',
        sourceFileName: 'Sample.docx',
        sourceDocxBase64: base64,
        pages: imported.pages,
      },
      [
        '<h2>First Page Heading</h2><p><strong>Corrected first paragraph.</strong></p>',
        '<h2>Second Page Heading</h2><p>Second page content.</p>',
      ]
    );

    const exportedZip = await JSZip.loadAsync(exportedBase64, { base64: true });
    const exportedXml = await exportedZip.file('word/document.xml')?.async('string');
    expect(exportedXml).toContain('Corrected first paragraph.');
    expect(exportedXml).toContain('Second page content.');
    expect(exportedXml).toContain('Heading1');
  });
});
