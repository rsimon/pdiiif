import { Annotation } from '../iiif.js';
import { SupportedSelector } from '@iiif/helpers';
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
    const isWinAnsiCharacter =
      (codePoint >= 0x20 && codePoint <= 0x7e) ||
      (codePoint >= 0xa0 && codePoint <= 0xff);
    return extensions[character] ?? (isWinAnsiCharacter ? codePoint : 0x3f);
  });
  return `<${bytes.map((byte) => byte.toString(16).padStart(2, '0')).join('')}>`;
}

function annotationTextWidth(
  text: string,
  font: AnnotationFont,
  fontSize: number
): number {
  const narrow = ' !.,:;|ijlItfr\'';
  const wide = 'MW@%&';
  return (
    Array.from(text).reduce((width, character) => {
      if (font === 'Courier') {
        return width + 0.6;
      }
      if (character === ' ') {
        return width + 0.28;
      }
      if (narrow.includes(character)) {
        return width + 0.28;
      }
      if (wide.includes(character)) {
        return width + 0.82;
      }
      if (/[A-Z0-9]/.test(character)) {
        return width + 0.62;
      }
      return width + 0.52;
    }, 0) * fontSize
  );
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
