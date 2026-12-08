import { history, insertNewline, invertedEffects, isolateHistory, redo, selectAll, standardKeymap, undo } from "@codemirror/commands";
import { ChangeSet, Compartment, EditorState, StateEffect, StateField, Transaction, type ChangeDesc, type Extension } from "@codemirror/state";
import { Decoration, EditorView, keymap } from "@codemirror/view";
import { MESSAGE_STYLES, type MessageContent, type MessageFormat, type MessageStyle } from "./model";

export const MESSAGE_TAGS = { bold: "strong", italic: "em", underline: "u" } as const;

function messageRuns(formats: MessageFormat[], from: number, to: number) {
  const runs: MessageFormat[] = [];
  if (from >= to) return runs;
  let offset = from;
  for (const format of formats) {
    if (format.to <= from) continue;
    if (format.from >= to) break;
    const start = Math.max(from, format.from);
    if (offset < start) runs.push({ from: offset, to: start, styles: [] });
    offset = Math.min(to, format.to);
    if (start < offset) runs.push({ from: start, to: offset, styles: format.styles });
  }
  if (offset < to) runs.push({ from: offset, to, styles: [] });
  return runs;
}

function addFormat(formats: MessageFormat[], from: number, to: number, styles: MessageStyle[]) {
  if (from >= to || !styles.length) return;
  const previous = formats.at(-1);
  if (previous?.to === from && previous.styles.join() === styles.join()) previous.to = to;
  else formats.push({ from, to, styles });
}

function caretStyles(formats: MessageFormat[], position: number) {
  const index = Math.max(0, position - 1);
  return formats.find(({ from, to }) => from <= index && index < to)?.styles ?? [];
}

function mapFormats(formats: MessageFormat[], changes: ChangeDesc, insertedStyles?: (from: number, to: number) => MessageStyle[]) {
  const mapped: MessageFormat[] = [];
  const copy = (from: number, to: number, start: number) => {
    for (const run of messageRuns(formats, from, to)) {
      addFormat(mapped, start + run.from - from, start + run.to - from, run.styles);
    }
  };
  let previous = 0;
  let next = 0;
  changes.iterChangedRanges((from, to, start, end) => {
    copy(previous, from, next);
    if (start < end && insertedStyles) addFormat(mapped, start, end, insertedStyles(from, to));
    previous = to;
    next = end;
  });
  copy(previous, changes.length, next);
  return mapped;
}

const setFormats = StateEffect.define<MessageFormat[]>({ map: mapFormats });
const setTypingStyles = StateEffect.define<MessageStyle[]>();
const formatState = StateField.define<{ formats: MessageFormat[]; typing?: MessageStyle[] }>({
  create: () => ({ formats: [] }),
  update(value, transaction) {
    // CodeMirror applies the oldest snapshot last when undoing grouped edits.
    for (let index = transaction.effects.length - 1; index >= 0; index--) {
      const effect = transaction.effects[index];
      if (effect.is(setFormats)) return { formats: effect.value };
      if (effect.is(setTypingStyles)) return { ...value, typing: effect.value };
    }
    if (transaction.docChanged) {
      return {
        ...value,
        formats: mapFormats(value.formats, transaction.changes, (from, to) =>
          value.typing ?? caretStyles(value.formats, from === to ? from : from + 1)),
      };
    }
    if (value.typing && transaction.selection && !transaction.startState.selection.eq(transaction.selection)) {
      return { formats: value.formats };
    }
    return value;
  },
  provide: field => EditorView.decorations.from(field, ({ formats }) => Decoration.set(
    formats.flatMap(({ from, to, styles }) => styles.map(style => Decoration.mark({ tagName: MESSAGE_TAGS[style] }).range(from, to))),
    true,
  )),
});

export class ChatEditor {
  private view: EditorView;
  private readonly editable = new Compartment();
  private readonly extensions: Extension;
  caps = false;

  constructor(private readonly parent: HTMLElement, submit: () => void, update: () => void) {
    const insertText = (view: EditorView, text: string, userEvent: "input.type" | "input.paste") =>
      view.dispatch(view.state.replaceSelection(text), { userEvent, scrollIntoView: true });
    this.extensions = [
      formatState,
      history(),
      invertedEffects.of(transaction => transaction.docChanged || transaction.effects.some(effect => effect.is(setFormats))
        ? [setFormats.of(transaction.startState.field(formatState).formats)] : []),
      EditorView.lineWrapping,
      EditorView.contentAttributes.of({ "aria-label": "Message", "aria-multiline": "true", "aria-placeholder": "Message", spellcheck: "true" }),
      EditorView.editorAttributes.of(view => view.state.doc.length ? null : { "data-placeholder": "Message" }),
      this.editable.of([]),
      EditorView.updateListener.of(update),
      EditorView.domEventHandlers({
        beforeinput: (event, view) => {
          if (!this.caps || view.state.readOnly || event.defaultPrevented || !event.cancelable || event.isComposing
            || event.inputType !== "insertText" || !event.data) return false;
          const upper = event.data.toLocaleUpperCase();
          if (upper === event.data) return false;
          insertText(view, upper, "input.type");
          return true;
        },
        drop: () => true,
        paste: (event, view) => {
          if (event.defaultPrevented || view.state.readOnly) return false;
          const text = event.clipboardData?.getData("text/plain");
          if (text) insertText(view, this.caps ? text.toLocaleUpperCase() : text, "input.paste");
          return true;
        },
        keydown: (event, view) => {
          if (event.isComposing || event.shiftKey || event.altKey || !(event.metaKey || event.ctrlKey)) return false;
          const key = event.key.toLowerCase();
          if (key !== "a" && (event.code !== "KeyA" || /^[a-z]$/.test(key))) return false;
          event.stopPropagation();
          return selectAll(view);
        },
      }),
      keymap.of([
        { key: "Enter", run: () => { submit(); return true; }, stopPropagation: true },
        { key: "Shift-Enter", run: insertNewline, stopPropagation: true },
        { key: "Mod-b", run: () => this.toggleFormat("bold"), stopPropagation: true },
        { key: "Mod-i", run: () => this.toggleFormat("italic"), stopPropagation: true },
        { key: "Mod-u", run: () => this.toggleFormat("underline"), stopPropagation: true },
        { key: "Mod-z", run: undo, preventDefault: true, stopPropagation: true },
        { key: "Mod-Shift-z", run: redo, preventDefault: true, stopPropagation: true },
        { key: "Mod-y", run: redo, preventDefault: true, stopPropagation: true },
        ...standardKeymap,
      ]),
    ];
    this.view = this.createView();
  }

  private createView({ text, formats = [] }: MessageContent = { text: "" }) {
    const carriageReturns = Array.from(text.matchAll(/\r(?=\n)/g), ({ index }) => ({ from: index, to: index + 1 }));
    const doc = text.replace(/\r\n?/g, "\n");
    const marks = carriageReturns.length ? mapFormats(formats, ChangeSet.of(carriageReturns, text.length)) : formats;
    return new EditorView({
      parent: this.parent,
      root: this.parent.ownerDocument,
      state: EditorState.create({
        doc,
        selection: { anchor: doc.length },
        extensions: [this.extensions, formatState.init(() => ({ formats: marks }))],
      }),
    });
  }

  destroy() {
    this.view.destroy();
  }

  load(message?: MessageContent) {
    const focused = this.view.hasFocus;
    this.view.destroy();
    this.caps = false;
    this.view = this.createView(message);
    if (focused) this.view.focus();
  }

  read(): MessageContent {
    const { state } = this.view;
    const { formats } = state.field(formatState);
    return { text: state.doc.toString(), ...(formats.length ? { formats } : {}) };
  }

  setEditable(editable: boolean) {
    this.view.dispatch({ effects: this.editable.reconfigure([EditorState.readOnly.of(!editable), EditorView.editable.of(editable)]) });
  }

  formatIsActive(style: MessageStyle) {
    const { state } = this.view;
    const { from, to, empty } = state.selection.main;
    const { formats, typing } = state.field(formatState);
    return empty ? (typing ?? caretStyles(formats, from)).includes(style)
      : messageRuns(formats, from, to).every(run => run.styles.includes(style));
  }

  toggleFormat(style: MessageStyle) {
    const { state } = this.view;
    if (state.readOnly || this.view.compositionStarted) return false;
    const { from, to, empty } = state.selection.main;
    const active = this.formatIsActive(style);
    const { formats, typing } = state.field(formatState);
    const toggle = (styles: MessageStyle[]) => MESSAGE_STYLES.filter(candidate =>
      candidate === style ? !active : styles.includes(candidate));
    this.view.focus();
    if (empty) {
      this.view.dispatch({
        effects: setTypingStyles.of(toggle(typing ?? caretStyles(formats, from))),
        annotations: Transaction.addToHistory.of(false),
      });
    } else {
      const updated: MessageFormat[] = [];
      for (const run of messageRuns(formats, 0, from)) addFormat(updated, run.from, run.to, run.styles);
      for (const run of messageRuns(formats, from, to)) addFormat(updated, run.from, run.to, toggle(run.styles));
      for (const run of messageRuns(formats, to, state.doc.length)) addFormat(updated, run.from, run.to, run.styles);
      this.view.dispatch({ effects: setFormats.of(updated), annotations: isolateHistory.of("full") });
    }
    return true;
  }

  toggleCaps() {
    const { state } = this.view;
    if (state.readOnly || this.view.compositionStarted) return;
    const { from, to, empty, anchor } = state.selection.main;
    this.view.focus();
    if (empty) {
      this.caps = !this.caps;
      return;
    }

    const text = state.sliceDoc(from, to);
    const lower = text === text.toLocaleUpperCase();
    const { formats } = state.field(formatState);
    const updated: MessageFormat[] = [];
    for (const run of messageRuns(formats, 0, from)) addFormat(updated, run.from, run.to, run.styles);
    let insert = "";
    for (const run of messageRuns(formats, from, to)) {
      const part = state.sliceDoc(run.from, run.to);
      const converted = lower ? part.toLocaleLowerCase() : part.toLocaleUpperCase();
      const start = from + insert.length;
      insert += converted;
      addFormat(updated, start, start + converted.length, run.styles);
    }
    const end = from + insert.length;
    for (const run of messageRuns(formats, to, state.doc.length)) {
      addFormat(updated, end + run.from - to, end + run.to - to, run.styles);
    }
    this.view.dispatch({
      changes: { from, to, insert },
      selection: anchor === from ? { anchor: from, head: end } : { anchor: end, head: from },
      effects: setFormats.of(updated),
      annotations: isolateHistory.of("full"),
    });
  }
}
