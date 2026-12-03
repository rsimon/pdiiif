import { PdfDictionary } from './common.js';
import { Annotation } from '../iiif.js';
import {
  BoxSelector,
  SelectorStyle,
  SupportedSelector,
  SvgSelector,
} from '@iiif/helpers';
import { PointSelector } from '@iiif/presentation-3';
import Color from 'color';
import { SAXParser, SaxEventType, Tag, Text } from 'sax-wasm';
import { saxParserWasm } from '../util.js';
import { textEncoder } from './util.js';

export type AnnotationFont = 'Helvetica' | 'Times-Roman' | 'Courier';

const STANDARD_FONT_FACES: Record<
  AnnotationFont,
  [string, string, string, string]
> = {
  Helvetica: [
    'Helvetica',
    'Helvetica-Bold',
    'Helvetica-Oblique',
    'Helvetica-BoldOblique',
  ],
  'Times-Roman': [
    'Times-Roman',
    'Times-Bold',
    'Times-Italic',
    'Times-BoldItalic',
  ],
  Courier: [
    'Courier',
    'Courier-Bold',
    'Courier-Oblique',
    'Courier-BoldOblique',
  ],
};

export function annotationFontResourceName(
  font: AnnotationFont,
  bold: boolean,
  italic: boolean
): string {
  const suffix = bold
    ? italic
      ? 'BoldItalic'
      : 'Bold'
    : italic
      ? 'Italic'
      : 'Regular';
  return `annFont${font.replace(/[^a-zA-Z0-9]/g, '')}${suffix}`;
}

export function annotationFontFaces(
  font: AnnotationFont
): Array<{ resourceName: string; baseFont: string }> {
  return STANDARD_FONT_FACES[font].map((baseFont, idx) => ({
    resourceName: annotationFontResourceName(font, idx % 2 === 1, idx >= 2),
    baseFont,
  }));
}

export interface AnnotationTextRun {
  text: string;
  bold: boolean;
  italic: boolean;
  underline: boolean;
  color?: [number, number, number];
  lineBreak?: boolean;
}

interface AnnotationTextStyle {
  bold: boolean;
  italic: boolean;
  underline: boolean;
  color?: [number, number, number];
}

const CSS_LENGTH_PAT = /(?<val>\d+(?:\.\d+)?)\s*(?<unit>[[a-z%]+)?/;

async function htmlToPlainText(html: string): Promise<string> {
  if (!saxParserWasm) {
    throw new Error('SAX parser WebAssembly has not been initialized');
  }
  const parser = new SAXParser(SaxEventType.Text);
  await parser.prepareWasm(saxParserWasm);
  const txt: string[] = [];
  parser.eventHandler = (ev, data) => {
    txt.push((data as Text).value);
  }
  parser.write(textEncoder.encode(html));
  parser.end();
  return txt.join('').trim();
}

function styleForTag(tag: Tag, parent: AnnotationTextStyle): AnnotationTextStyle {
  const style = { ...parent };
  const name = tag.name.toLowerCase();
  if (name === 'b' || name === 'strong') {
    style.bold = true;
  } else if (name === 'i' || name === 'em') {
    style.italic = true;
  } else if (name === 'u') {
    style.underline = true;
  }
  const styleAttr = tag.attributes.find(
    (attr) => attr.name.value.toLowerCase() === 'style'
  )?.value.value;
  if (!styleAttr) {
    return style;
  }
  for (const rule of styleAttr.split(';')) {
    const [rawName, ...rawValue] = rule.split(':');
    const property = rawName?.trim().toLowerCase();
    const value = rawValue.join(':').trim();
    if (property === 'font-weight') {
      style.bold = value === 'bold' || Number.parseInt(value, 10) >= 600;
    } else if (property === 'font-style') {
      style.italic = value === 'italic' || value === 'oblique';
    } else if (property === 'text-decoration') {
      style.underline = value.split(/\s+/).includes('underline');
    } else if (property === 'color') {
      try {
        const [r, g, b] = Color(value).rgb().array();
        style.color = [r / 255, g / 255, b / 255];
      } catch {
        // Ignore unsupported CSS colors and retain the inherited color.
      }
    }
  }
  return style;
}

/** Parse the simple inline formatting supported for visible annotation text. */
export async function htmlToAnnotationText(
  html: string
): Promise<AnnotationTextRun[]> {
  if (!saxParserWasm) {
    throw new Error('SAX parser WebAssembly has not been initialized');
  }
  const parser = new SAXParser(
    SaxEventType.Text | SaxEventType.OpenTag | SaxEventType.CloseTag
  );
  await parser.prepareWasm(saxParserWasm);
  const baseStyle: AnnotationTextStyle = {
    bold: false,
    italic: false,
    underline: false,
  };
  const stack: Array<{ name: string; style: AnnotationTextStyle }> = [
    { name: '', style: baseStyle },
  ];
  const runs: AnnotationTextRun[] = [];
  const addBreak = () => {
    if (runs.length > 0 && !runs[runs.length - 1].lineBreak) {
      runs.push({
        text: '',
        ...stack[stack.length - 1].style,
        lineBreak: true,
      });
    }
  };
  parser.eventHandler = (event, data) => {
    if (event === SaxEventType.Text) {
      const text = (data as Text).value.replace(/\s+/g, ' ');
      if (text) {
        const style = stack[stack.length - 1].style;
        runs.push({ text, ...style });
      }
      return;
    }
    const tag = data as Tag;
    const name = tag.name.toLowerCase();
    if (event === SaxEventType.OpenTag) {
      if (name === 'br') {
        addBreak();
        return;
      }
      if (['p', 'div', 'li'].includes(name)) {
        addBreak();
      }
      if (!tag.selfClosing) {
        stack.push({
          name,
          style: styleForTag(tag, stack[stack.length - 1].style),
        });
      }
      return;
    }
    let stackIdx = -1;
    for (let idx = stack.length - 1; idx > 0; idx--) {
      if (stack[idx].name === name) {
        stackIdx = idx;
        break;
      }
    }
    if (stackIdx > 0) {
      stack.splice(stackIdx);
    }
    if (['p', 'div', 'li'].includes(name)) {
      addBreak();
    }
  };
  parser.write(textEncoder.encode(html));
  parser.end();
  while (runs[0]?.lineBreak) {
    runs.shift();
  }
  while (runs[runs.length - 1]?.lineBreak) {
    runs.pop();
  }
  if (runs.length > 0) {
    runs[0].text = runs[0].text.trimStart();
    runs[runs.length - 1].text = runs[runs.length - 1].text.trimEnd();
  }
  return runs.filter((run) => run.lineBreak || run.text.length > 0);
}

function winAnsiHexString(value: string): string {
  const extensions: Record<string, number> = {
    '€': 0x80,
    '‚': 0x82,
    'ƒ': 0x83,
    '„': 0x84,
    '…': 0x85,
    '†': 0x86,
    '‡': 0x87,
    'ˆ': 0x88,
    '‰': 0x89,
    'Š': 0x8a,
    '‹': 0x8b,
    'Œ': 0x8c,
    'Ž': 0x8e,
    '‘': 0x91,
    '’': 0x92,
    '“': 0x93,
    '”': 0x94,
    '•': 0x95,
    '–': 0x96,
    '—': 0x97,
    '˜': 0x98,
    '™': 0x99,
    'š': 0x9a,
    '›': 0x9b,
    'œ': 0x9c,
    'ž': 0x9e,
    'Ÿ': 0x9f,
  };
  const bytes = Array.from(value, (character) => {
    const codePoint = character.codePointAt(0) ?? 0x3f;
    return extensions[character] ?? (codePoint <= 0xff ? codePoint : 0x3f);
  });
  return `<${bytes.map((byte) => byte.toString(16).padStart(2, '0')).join('')}>`;
}

function annotationTextWidth(
  text: string,
  font: AnnotationFont,
  fontSize: number
): number {
  return Array.from(text).length * fontSize * (font === 'Courier' ? 0.6 : 0.53);
}

function annotationSelectors(anno: Annotation): SupportedSelector[] {
  if (anno.target.selector) {
    return [anno.target.selector];
  }
  return anno.target.selectors ?? [];
}

/** Create page-content instructions for an annotation rendered as visible text. */
export async function exportPdfText(
  anno: Annotation,
  unitScale: number,
  pageHeight: number,
  pageWidth: number,
  font: AnnotationFont
): Promise<string[]> {
  const markupRuns = await htmlToAnnotationText(anno.markup);
  const contentOps: string[] = [];
  const fontSize = 10;
  const lineHeight = 12;
  const padding = 2;
  for (const selector of annotationSelectors(anno)) {
    const spatial = selector.spatial;
    if (
      !spatial ||
      spatial.width === undefined ||
      spatial.height === undefined ||
      spatial.width <= 0 ||
      spatial.height <= 0
    ) {
      continue;
    }
    const scaleX = spatial.unit === 'percent' ? pageWidth / 100 : 1;
    const scaleY = spatial.unit === 'percent' ? pageHeight / 100 : 1;
    const x = spatial.x * scaleX * unitScale;
    const y = spatial.y * scaleY * unitScale;
    const width = spatial.width * scaleX * unitScale;
    const height = spatial.height * scaleY * unitScale;
    const maxWidth = Math.max(0, width - padding * 2);
    const lines: AnnotationTextRun[][] = [[]];
    let lineWidth = 0;
    const addLine = () => {
      if (lines[lines.length - 1].length > 0) {
        lines.push([]);
        lineWidth = 0;
      }
    };
    for (const run of markupRuns) {
      if (run.lineBreak) {
        addLine();
        continue;
      }
      const tokens = run.text.match(/\s+|[^\s]+/g) ?? [];
      for (const token of tokens) {
        const isWhitespace = /^\s+$/.test(token);
        const tokenWidth = annotationTextWidth(token, font, fontSize);
        if (isWhitespace && lines[lines.length - 1].length === 0) {
          continue;
        }
        if (!isWhitespace && lineWidth + tokenWidth > maxWidth && lineWidth > 0) {
          addLine();
        }
        if (isWhitespace && lineWidth + tokenWidth > maxWidth) {
          addLine();
          continue;
        }
        lines[lines.length - 1].push({ ...run, text: token });
        lineWidth += tokenWidth;
      }
    }
    const top = pageHeight * unitScale - y - padding - fontSize;
    const bottom = pageHeight * unitScale - y - height + padding;
    for (const [lineIdx, line] of lines.entries()) {
      const baseline = top - lineIdx * lineHeight;
      if (baseline < bottom) {
        break;
      }
      if (line.length === 0) {
        continue;
      }
      const startX = x + padding;
      contentOps.push(`BT 1 0 0 1 ${startX} ${baseline} Tm`);
      let underlineX = startX;
      const underlines: Array<{
        x1: number;
        x2: number;
        color?: [number, number, number];
      }> = [];
      for (const run of line) {
        const resourceName = annotationFontResourceName(
          font,
          run.bold,
          run.italic
        );
        contentOps.push(`/${resourceName} ${fontSize} Tf`);
        const color = run.color ?? [0, 0, 0];
        contentOps.push(`${color.join(' ')} rg`);
        contentOps.push(`${winAnsiHexString(run.text)} Tj`);
        const runWidth = annotationTextWidth(run.text, font, fontSize);
        if (run.underline) {
          underlines.push({
            x1: underlineX,
            x2: underlineX + runWidth,
            color: run.color,
          });
        }
        underlineX += runWidth;
      }
      contentOps.push('ET');
      for (const underline of underlines) {
        const color = underline.color ?? [0, 0, 0];
        contentOps.push(
          `q ${color.join(' ')} RG 0.5 w ${underline.x1} ${baseline - 1.5} m ${underline.x2} ${baseline - 1.5} l S Q`
        );
      }
    }
  }
  return contentOps;
}

function toPdfRect(
  selector: BoxSelector | SvgSelector,
  pageHeight: number,
  unitScale: number
): PdfDictionary | null {
  if (!selector.spatial) {
    return null;
  }
  const lowerY = pageHeight - selector.spatial.y - selector.spatial.height;
  const upperY = pageHeight - selector.spatial.y;
  return {
    Subtype: '/Square',
    Rect: [
      selector.spatial.x * unitScale,
      lowerY * unitScale,
      (selector.spatial.x + selector.spatial.width) * unitScale,
      upperY * unitScale,
    ],
  };
}

function cssColorToRgb(cssColor: string): [number, number, number] | null {
  return Color(cssColor).rgb().array() as [number, number, number];
}

function cssLengthToPdfUserspace(
  cssLength: string,
  unitScale: number,
  referenceDimensionPx?: number
): number | null {
  const match = CSS_LENGTH_PAT.exec(cssLength);
  if (!match || !match.groups) {
    return null;
  }
  const val = parseFloat(match.groups.val);
  const unit = match.groups.unit;
  if (!unit) {
    return val * unitScale;
  }
  switch (unit) {
    case '%':
      if (!referenceDimensionPx) {
        return null;
      }
      return (val / 100) * referenceDimensionPx * unitScale;
    case 'px':
      return unitScale * val;
    default:
      console.warn(`Unsupported CSS length unit: ${unit}`);
      return null;
  }
}

function selectorStyleToPdf(
  style: SelectorStyle,
  unitScale: number
): PdfDictionary {
  const pdfStyle: PdfDictionary = {};
  if (style.stroke || style.strokeDasharray || style.strokeWidth) {
    pdfStyle.BS = {
      Type: '/Border',
      W: style.strokeWidth ?? 1,
      S: style.strokeDasharray ? '/D' : '/S',
    };
    if (style.strokeDasharray) {
      pdfStyle.BS.D = style.strokeDasharray;
    }
  }
  if (style.fill) {
    const rgb = cssColorToRgb(style.fill);
    if (rgb) {
      pdfStyle.IC = rgb.map((c) => c / 255);
    }
  }
  // TODO: Check if fill-opacity is desired and use an Apperance Stream instead of IC
  if (style.strokeWidth) {
    const width = cssLengthToPdfUserspace(style.strokeWidth, unitScale);
    pdfStyle.BS = {
      Type: '/Border',
      W: width,
    };
  }
  return pdfStyle;
}

function selectorToPdf(
  selector: SupportedSelector,
  unitScale: number,
  pageHeight: number
): PdfDictionary {
  const styleDict = selector.style
    ? selectorStyleToPdf(selector.style, unitScale)
    : {};
  switch (selector.type) {
    case 'BoxSelector':
      return {
        Subtype: '/Square',
        ...toPdfRect(selector as BoxSelector, pageHeight, unitScale),
        ...styleDict,
      };
    case 'PointSelector': {
      // TODO: Use a /Stamp with a custom icon (flag?)
      //       This is a bit complicated since we need to povide
      //       an /AP dictionary with a custom /Form that
      //       renders our icon. Luckily, this can be reused, so
      //       we store it once and just reference it in all point-type
      //       annotations.
      const point = selector as PointSelector;
      if (!point.x || !point.y) {
        throw `Only PointSelectors with both x and y coordinates are supported!`;
      }
      return {
        Subtype: '/Circle',
        BS: {
          Type: '/Border',
          W: 2,
          S: '/S',
        },
        IC: [1.0, 1.0, 1.0],
        Rect: [
          point.x * unitScale - 0.5,
          point.y * unitScale - 0.5,
          point.x * unitScale + 1.0,
          point.y * unitScale + 1.0,
        ],
      };
    }
    case 'SvgSelector': {
      const svgSel = selector as SvgSelector;
      switch (svgSel.svgShape) {
        case 'rect':
          return {
            Subtype: '/Square',
            ...toPdfRect(svgSel, pageHeight, unitScale),
            ...styleDict,
          };
        case 'circle':
        case 'ellipse':
          return {
            Subtype: '/Circle',
            Rect: toPdfRect(svgSel, pageHeight, unitScale),
            ...styleDict,
          };
        case 'polyline':
        case 'polygon':
          return {
            Subtype: svgSel.svgShape === 'polyline' ? '/PolyLine' : '/Polygon',
            Vertices:
              svgSel.points?.flatMap(([x, y]) => [
                x * unitScale,
                (pageHeight - y) * unitScale,
              ]) ?? [],
            ...styleDict,
          };
        case 'path':
          return {
            Subtype: '/Ink',
            InkList:
              svgSel.points?.flatMap(([x, y]) => [
                x * unitScale,
                (pageHeight - y) * unitScale,
              ]) ?? [],
            ...styleDict,
          };
        default:
          throw new Error('not implemented yet');
      }
    }
    default:
      throw `${selector.type} selector is currently not supported`;
  }
}

export async function exportPdfAnnotation(
  anno: Annotation,
  unitScale: number,
  pageHeight: number
): Promise<Array<PdfDictionary>> {
  const annoDict: PdfDictionary = {
    Type: '/Annot',
    NM: `(${anno.id})`,
    Contents: `(${await htmlToPlainText(anno.markup)})`,
    F: 4,
    C: [1, 0, 0], // Red title bar
    CA: 1, // Constant opacity of 1
    Border: [0, 0, 5],
    //RC: `(${htmlToPdfRichText(anno.markup)})`,
  };
  if (anno.author) {
    annoDict.T = `(${anno.author})`;
  }
  if (anno.lastModified) {
    annoDict.M = anno.lastModified;
  }
  if (anno.target.selector) {
    return [
      {
        ...annoDict,
        ...selectorToPdf(anno.target.selector, unitScale, pageHeight),
      },
    ] as PdfDictionary[];
  } else if (anno.target.selectors && anno.target.selectors.length > 0) {
    return anno.target.selectors.map((s) => ({
      ...annoDict,
      ...selectorToPdf(s, unitScale, pageHeight),
    })) as PdfDictionary[];
  }
  return [];
}
