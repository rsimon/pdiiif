import { PDFDocument } from 'pdf-lib';
import tmp from 'tmp';

import fs from 'fs';
import path from 'path';
import { makeRef, serialize } from '../pdf/common';
import { exportPdfText, htmlToAnnotationText } from '../pdf/annos-text';
import PDFGenerator from '../pdf/generator';
import { NodeWriter } from '../io';
import { Annotation } from '../iiif';
import { initializeSaxParser } from '../util';

beforeAll(() => {
  initializeSaxParser(
    fs.readFileSync(
      path.resolve(__dirname, '../../node_modules/sax-wasm/lib/sax-wasm.wasm')
    )
  );
});

describe('JavaScript->PDF value serialization', () => {
  it('should convert Unicode strings with braces to UTF16BE', () => {
    expect(serialize('(Hellö Wörld)')).toBe(
      '<FEFF00480065006C006C00F60020005700F60072006C0064>'
    );
  });
  it('should not convert ASCII strings', () => {
    expect(serialize('(Hello World)')).toBe('(Hello World)');
  });
  it('should not convert strings without braces', () => {
    expect(serialize('HelloWorld')).toBe('HelloWorld');
  });
  it('should convert Uint8Arrays to a hex string', () => {
    expect(serialize(new Uint8Array([0, 16, 32, 64, 128, 256]))).toBe(
      '<001020408000>'
    );
  });
  it('should convert Dates to a PDF date string', () => {
    expect(serialize(new Date('01 Jan 1970 00:00:00 GMT'))).toBe(
      '(D:19700101000000Z)'
    );
  });
  it('should convert objects to dictionaries', () => {
    expect(serialize({ Foo: 'bar' })).toBe('<<\n  /Foo bar\n>>');
  });
  it('should correctly encode PDF references', () => {
    expect(serialize(makeRef(15))).toBe('15 0 R');
    expect(serialize(makeRef({ num: 32 }))).toBe('32 0 R');
  });
});

describe('PDF generation', () => {
  it('uses standard-font page text instead of PDF annotations when requested', async () => {
    const pdfPath = tmp.tmpNameSync({
      prefix: 'pdiiif-test-',
      postfix: '.pdf',
    });
    const writer = new NodeWriter(fs.createWriteStream(pdfPath));
    const anno: Annotation = {
      id: 'test-annotation',
      markup: '<p>Visible <strong>text</strong></p>',
      target: {
        type: 'SpecificResource',
        source: { id: 'canvas', type: 'Canvas' },
        selector: {
          type: 'BoxSelector',
          spatial: { x: 10, y: 20, width: 200, height: 80 },
        },
        selectors: [],
      },
    };
    const pdfgen = new PDFGenerator({
      writer,
      metadata: {},
      langPref: ['en'],
      canvasInfos: [
        {
          canvas: { id: 'canvas', type: 'Canvas' },
          images: [],
          numAnnotations: 1,
        },
      ],
      outline: [],
      annotationsAsText: true,
      annotationFont: 'Times-Roman',
    });
    await pdfgen.setup();
    await pdfgen.renderPage(
      'canvas',
      { width: 300, height: 200 },
      [],
      [anno],
      undefined,
      300
    );
    await pdfgen.end();

    const pdfData = await fs.promises.readFile(pdfPath);
    const parsed = await PDFDocument.load(pdfData.buffer.slice(0), {
      throwOnInvalidObject: false,
    });
    expect(parsed.getPage(0).node.Annots()).toBeUndefined();
    fs.unlinkSync(pdfPath);
  });

  it('renders formatted annotation markup as visible page text', async () => {
    const markup =
      '<p>This <em>is</em> a <span style="color: rgb(204, 0, 0);">test</span> <strong>annotation</strong>. Café €</p>';
    const runs = await htmlToAnnotationText(markup);
    expect(runs.find((run) => run.text === 'is')).toMatchObject({
      italic: true,
    });
    expect(runs.find((run) => run.text === 'test')).toMatchObject({
      color: [0.8, 0, 0],
    });
    expect(runs.find((run) => run.text === 'annotation')).toMatchObject({
      bold: true,
    });

    const anno: Annotation = {
      id: 'test-annotation',
      markup: `${markup}<p><u>underlined</u></p>`,
      target: {
        type: 'SpecificResource',
        source: { id: 'canvas', type: 'Canvas' },
        selector: {
          type: 'BoxSelector',
          spatial: { x: 10, y: 20, width: 200, height: 80 },
        },
        selectors: [],
      },
    };
    const ops = await exportPdfText(anno, 1, 200, 300, 'Times-Roman');
    expect(ops.join('\n')).toContain('/annFontTimesRomanItalic 10 Tf');
    expect(ops.join('\n')).toContain('/annFontTimesRomanBold 10 Tf');
    expect(ops.join('\n')).toContain('0.8 0 0 rg');
    expect(ops.join('\n')).toMatch(/RG 0\.5 w .* m .* l S Q/);
    expect(ops.join('\n')).toContain('<54686973> Tj');
    expect(ops.join('\n')).toContain('<436166e9> Tj');
    expect(ops.join('\n')).toContain('<80> Tj');
  });

  it('should initialize a PDF with the correct metadata', async () => {
    const pdfPath = tmp.tmpNameSync({
      prefix: 'pdiiif-test-',
      postfix: '.pdf',
    });
    const nodeStream = fs.createWriteStream(pdfPath);
    const writer = new NodeWriter(nodeStream);
    const metadata = {
      Title: 'Täst Tütle',
    };
    const pdfgen = new PDFGenerator({
      writer,
      metadata,
      langPref: ['en'],
      canvasInfos: [
        {
          canvas: { id: 'foo', type: 'Canvas' },
          images: [
            {
              resource: { id: 'foo', type: 'Image' },
              x: 0,
              y: 0,
              width: 1024,
              height: 1024
            },
          ],
          numAnnotations: 0,
        },
      ],
      outline: [],
      pageLabels: ['Tüst Läbel']
  });
    await pdfgen.setup();
    const imgBuf = await fs.promises.readFile(
      path.resolve(__dirname, './fixtures/wunder.jpg')
    );
    await pdfgen.renderPage(
      'http://some.fixture',
      { width: 290, height: 400 },
      [
        {
          resource: { id: 'someid', type: 'Image' },
          width: 290, height: 400,
          x: 0, y: 0,
          data: imgBuf,
          numBytes: imgBuf.length,
          corsAvailable: true,
          choiceInfo: {
            enabled: true,
            optional: false,
            visibleByDefault: true
          },
          format: 'jpeg',
        },
      ],
      [],
      undefined,
      72
    );
    await pdfgen.end();

    const pdfData = await fs.promises.readFile(pdfPath);
    const parsed = await PDFDocument.load(pdfData.buffer.slice(0), {
      throwOnInvalidObject: false,
    });
    expect(parsed.getPageCount()).toBe(1);
    expect(parsed.getPage(0).getSize()).toMatchObject({
      width: 290,
      height: 400,
    });
    expect(parsed.getTitle()).toEqual('Täst Tütle');
    fs.unlinkSync(pdfPath);
  });
});
