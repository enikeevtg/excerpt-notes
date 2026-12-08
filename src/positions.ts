import type { EditorView } from "@codemirror/view";
import type { MarkdownPostProcessorContext } from "obsidian";
import { findBlock, insertionOffset, scanNote, type Note, type NotePosition } from "./model";

export interface DropPoint {
  position: NotePosition;
  y: number;
  left: number;
  right: number;
}

export type RowAtPoint = (x: number, y: number) => DropPoint | undefined;

export class NotePositions {
  private readonly sections = new WeakMap<HTMLElement, MarkdownPostProcessorContext>();

  registerSection(element: HTMLElement, context: MarkdownPostProcessorContext) {
    this.sections.set(element, context);
  }

  editorRows(editor: EditorView, path: string, dragged?: string): RowAtPoint {
    const scroller = editor.scrollDOM;
    let doc = editor.state.doc;
    let text = doc.toString();
    let note = scanNote(text);
    return (x, y) => {
      if (doc !== editor.state.doc) {
        doc = editor.state.doc;
        text = doc.toString();
        note = scanNote(text);
      }
      const element = scroller.ownerDocument.elementFromPoint(x, y)?.closest<HTMLElement>(".excerpt-card");
      const card = this.cardPoint(element, scroller, path, text, note, y, dragged);
      if (card !== undefined) return card || undefined;

      const visual = editor.elementAtHeight((y - editor.documentTop) / editor.scaleY);
      const top = editor.documentTop + visual.top * editor.scaleY;
      const bottom = editor.documentTop + visual.bottom * editor.scaleY;
      const after = y > (top + bottom) / 2;
      const line = doc.lineAt(after ? visual.to : visual.from);
      const offset = insertionOffset(note, after ? line.to : line.from);
      const rect = editor.contentDOM.getBoundingClientRect();
      return { position: { text, offset }, y: after ? bottom : top, left: rect.left, right: rect.right };
    };
  }

  readingRows(scroller: HTMLElement, path: string, text: string, dragged?: string): RowAtPoint {
    const note = scanNote(text);
    const lineStarts = [0];
    for (const match of text.matchAll(/\n/g)) lineStarts.push(match.index + 1);
    return (x, y) => {
      const element = scroller.ownerDocument.elementFromPoint(x, y);
      const card = this.cardPoint(element?.closest<HTMLElement>(".excerpt-card"), scroller, path, text, note, y, dragged);
      if (card !== undefined) return card || undefined;

      const bounds = scroller.getBoundingClientRect();
      const page = scroller.querySelector(".markdown-preview-sizer")?.getBoundingClientRect() ?? bounds;
      const row = element?.closest<HTMLElement>(".markdown-preview-section > div");
      let section = row && this.readingSection(row, scroller, path);
      if (!section) {
        const rows = [...scroller.querySelectorAll<HTMLElement>(".markdown-preview-section > div")];
        const candidates = rows.flatMap(candidate => {
          if (!candidate.getClientRects().length) return [];
          const info = this.readingSection(candidate, scroller, path);
          return info ? [info] : [];
        });
        section = candidates.find(candidate => candidate.rect.bottom >= y) ?? candidates.at(-1);
      }
      if (!section) {
        return { position: { text, offset: insertionOffset(note, undefined) }, y: Math.max(page.top, bounds.top), left: page.left, right: page.right };
      }
      const { rect, info } = section;
      const after = y > (rect.top + rect.bottom) / 2;
      const offset = lineStarts[after ? info.lineEnd + 1 : info.lineStart] ?? text.length;
      return {
        position: { text, offset: insertionOffset(note, offset) },
        y: after ? rect.bottom : rect.top,
        left: rect.left,
        right: rect.right,
      };
    };
  }

  private cardPoint(element: HTMLElement | null | undefined, scroller: HTMLElement, path: string, text: string,
    note: Note, y: number, dragged?: string): DropPoint | false | undefined {
    if (!element || element.dataset.excerptPath !== path || !scroller.contains(element)) return;
    if (element.dataset.excerptId === dragged) return false;
    const block = element.dataset.excerptId && findBlock(note, element.dataset.excerptId);
    if (!block) return;
    const rect = element.getBoundingClientRect();
    const after = y > (rect.top + rect.bottom) / 2;
    return {
      position: { text, offset: after ? block.end : block.start },
      y: after ? rect.bottom : rect.top, left: rect.left, right: rect.right,
    };
  }

  private readingSection(row: HTMLElement, scroller: HTMLElement, path: string) {
    for (let element: HTMLElement | null = row; element && element !== scroller; element = element.parentElement) {
      const context = this.sections.get(element);
      if (context?.sourcePath !== path) continue;
      const info = context.getSectionInfo(row);
      if (info) return { info, rect: row.getBoundingClientRect() };
    }
  }
}
