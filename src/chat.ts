import { Component, setIcon } from "obsidian";
import {
  MESSAGE_STYLES, SELF, defaultSpeakerColor, normalizeSpeaker,
  type ChatSubmission, type Message, type MessageContent, type MessageFormat, type MessageStyle,
} from "./model";

const TAGS: Record<MessageStyle, "strong" | "em" | "u"> = {
  bold: "strong", italic: "em", underline: "u",
};

export function renderMessageText(parent: HTMLElement, { text, formats }: MessageContent) {
  let offset = 0;
  parent.empty();
  for (const { from, to, styles } of formats ?? []) {
    parent.append(text.slice(offset, from));
    let span = parent;
    for (const style of styles) span = span.createEl(TAGS[style]);
    span.setText(text.slice(from, to));
    offset = to;
  }
  parent.append(text.slice(offset));
}

function readMessageText(input: HTMLElement): MessageContent {
  let text = "";
  const formats: MessageFormat[] = [];
  const append = (value: string, styles: MessageStyle[]) => {
    if (!value) return;
    if (styles.length) {
      const previous = formats.at(-1);
      if (previous?.to === text.length && previous.styles.join() === styles.join()) previous.to += value.length;
      else formats.push({ from: text.length, to: text.length + value.length, styles });
    }
    text += value;
  };

  const read = (parent: HTMLElement, inherited: MessageStyle[]) => {
    let previousBlock = false;
    for (const node of Array.from(parent.childNodes)) {
      if (node.nodeType === Node.TEXT_NODE) {
        if (previousBlock) append("\n", inherited);
        append(node.textContent ?? "", inherited);
        previousBlock = false;
        continue;
      }
      if (!node.instanceOf(HTMLElement)) continue;
      const tag = node.tagName;
      if (tag === "BR") {
        if (node.nextSibling) append("\n", inherited);
        previousBlock = false;
        continue;
      }
      const block = tag === "DIV" || tag === "P";
      if ((block || previousBlock) && node.previousSibling) append("\n", inherited);
      const styles = MESSAGE_STYLES.filter(style => inherited.includes(style)
        || (style === "bold" && (tag === "B" || tag === "STRONG" || /^(bold|[6-9]00)$/.test(node.style.fontWeight)))
        || (style === "italic" && (tag === "I" || tag === "EM" || node.style.fontStyle === "italic"))
        || (style === "underline" && (tag === "U" || node.style.textDecorationLine.includes("underline"))));
      read(node, styles);
      previousBlock = block;
    }
  };

  read(input, []);
  return { text, ...(formats.length ? { formats } : {}) };
}

export class ChatComposer extends Component {
  readonly element: HTMLFormElement;
  readonly input: HTMLElement;
  private readonly name: HTMLInputElement;
  private readonly color: HTMLInputElement;
  private readonly swatch: HTMLElement;
  private readonly send: HTMLButtonElement;
  private readonly cancel: HTMLButtonElement;
  private readonly error: HTMLElement;
  private readonly pills = new Map<string, HTMLButtonElement>();
  private readonly format = new Map<MessageStyle, HTMLButtonElement>();
  private readonly capsButton: HTMLButtonElement;
  private caps = false;
  private colorChanged = false;
  private selection?: Range;
  private selected?: string;
  private editing?: Message;

  constructor(parent: HTMLElement, private readonly speakers: ReadonlyMap<string, string>,
    private readonly submit: (message: ChatSubmission, input: HTMLElement) => Promise<boolean>) {
    super();
    this.element = parent.createEl("form", { cls: "excerpt-chat-composer", attr: { "aria-label": "Chat composer" } });
    const toolbar = this.element.createDiv({ cls: "excerpt-chat-tools", attr: { role: "group", "aria-label": "Message formatting" } });
    for (const style of MESSAGE_STYLES) this.format.set(style, this.button(toolbar, style[0].toUpperCase() + style.slice(1), style));
    this.capsButton = this.button(toolbar, "Caps lock", "case-upper");
    this.cancel = this.button(toolbar, "Cancel message edit", "x");
    this.cancel.hidden = true;

    const fields = this.element.createDiv({ cls: "excerpt-chat-fields" });
    const identity = fields.createDiv({ cls: "excerpt-chat-identity" });
    const picker = identity.createDiv({ cls: "excerpt-chat-color" });
    this.color = picker.createEl("input", { type: "color", attr: { "aria-label": "Character color" } });
    this.swatch = picker.createSpan({ cls: "excerpt-chat-swatch", attr: { "aria-hidden": "true" } });
    this.name = identity.createEl("input", {
      type: "text", placeholder: "@character", attr: { "aria-label": "Character name", autocomplete: "off" },
    });

    const row = fields.createDiv({ cls: "excerpt-chat-input-row" });
    this.input = row.createDiv({
      cls: "excerpt-chat-input",
      attr: { contenteditable: "true", role: "textbox", "aria-multiline": "true", "aria-label": "Message", "data-placeholder": "Message" },
    });
    this.send = this.button(row, "Send message", "send", "submit");
    this.error = this.element.createDiv({ cls: "excerpt-form-error", attr: { role: "alert" } });
    if (this.speakers.size) {
      const list = this.element.createDiv({ cls: "excerpt-chat-speakers", attr: { role: "group", "aria-label": "Characters" } });
      for (const [name, color] of this.speakers) {
        const pill = list.createEl("button", { text: name, attr: { type: "button", "aria-pressed": "false" } });
        pill.setCssProps({ "--excerpt-speaker-color": color });
        this.pills.set(name, pill);
      }
    }
    this.syncColor();
  }

  onload() {
    for (const [style, button] of this.format) {
      this.registerDomEvent(button, "pointerdown", event => event.preventDefault());
      this.registerDomEvent(button, "click", () => {
        this.focusMessage();
        this.input.ownerDocument.execCommand(style);
        this.syncFormat();
      });
    }
    this.registerDomEvent(this.capsButton, "pointerdown", event => event.preventDefault());
    this.registerDomEvent(this.capsButton, "click", () => this.toggleCaps());
    this.registerDomEvent(this.cancel, "click", () => { this.cancelEdit(); });
    const rememberSelection = () => {
      const range = this.messageSelection();
      if (!range) return;
      this.selection = range.cloneRange();
      this.syncFormat();
    };
    this.registerDomEvent(this.input, "input", rememberSelection);
    this.registerDomEvent(this.input, "keyup", rememberSelection);
    this.registerDomEvent(this.input, "pointerup", rememberSelection);
    this.registerDomEvent(this.input, "beforeinput", event => {
      if (!event.instanceOf(InputEvent) || !this.caps || !event.cancelable || event.isComposing
        || event.inputType !== "insertText" || !event.data) return;
      const upper = event.data.toLocaleUpperCase();
      if (upper === event.data) return;
      event.preventDefault();
      this.input.ownerDocument.execCommand("insertText", false, upper);
    });
    this.registerDomEvent(this.input, "paste", event => {
      event.preventDefault();
      const text = event.clipboardData?.getData("text/plain") ?? "";
      this.input.ownerDocument.execCommand("insertText", false, this.caps ? text.toLocaleUpperCase() : text);
    });
    this.registerDomEvent(this.input, "drop", event => event.preventDefault());
    this.registerDomEvent(this.input, "keydown", event => {
      if (event.isComposing) return;
      const key = event.key.toLowerCase();
      const selectAll = (event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey
        && (key === "a" || (event.code === "KeyA" && !/^[a-z]$/.test(key)));
      if (selectAll) {
        event.preventDefault();
        event.stopPropagation();
        const doc = this.input.ownerDocument;
        const range = doc.createRange();
        range.selectNodeContents(this.input);
        const selection = doc.getSelection();
        selection?.removeAllRanges();
        selection?.addRange(range);
        this.selection = range.cloneRange();
        this.syncFormat();
        return;
      }
      if (event.key !== "Enter" || event.shiftKey) return;
      event.preventDefault();
      event.stopPropagation();
      this.element.requestSubmit();
    });
    const changeColor = () => {
      this.colorChanged = true;
      this.updateSwatch();
    };
    this.registerDomEvent(this.color, "input", changeColor);
    this.registerDomEvent(this.color, "change", changeColor);
    this.registerDomEvent(this.name, "input", () => {
      if (this.name.value.trim() && !this.name.value.startsWith("@")) {
        const caret = this.name.selectionStart;
        this.name.value = "@" + this.name.value;
        if (caret !== null) this.name.setSelectionRange(caret + 1, caret + 1);
      }
      this.syncColor();
      this.error.empty();
    });
    for (const [name, pill] of this.pills) {
      this.registerDomEvent(pill, "click", () => {
        if (this.send.disabled) return;
        if (this.selected === name) this.setSelection();
        else this.select(name);
      });
    }
    this.registerDomEvent(this.element, "submit", event => {
      event.preventDefault();
      void this.sendMessage();
    });
    this.syncFormat();
  }

  cancelEdit() {
    if (!this.editing || this.send.disabled) return false;
    this.reset();
    return true;
  }

  edit(message: Message) {
    if (this.send.disabled) return;
    this.editing = message;
    this.select(message.speaker);
    this.selection = undefined;
    this.caps = false;
    renderMessageText(this.input, message);
    this.cancel.hidden = false;
    this.send.setAttribute("aria-label", "Save message");
  }

  private button(parent: HTMLElement, label: string, icon: string, type = "button") {
    const button = parent.createEl("button", { cls: "clickable-icon", attr: { type, "aria-label": label, title: label } });
    setIcon(button, icon);
    return button;
  }

  private select(name?: string) {
    this.name.value = name ?? "";
    this.colorChanged = false;
    this.setSelection(name);
  }

  private setSelection(name?: string) {
    this.selected = name || undefined;
    this.syncColor();
    for (const [speaker, pill] of this.pills) pill.setAttribute("aria-pressed", String(speaker === name));
    this.error.empty();
  }

  private syncColor() {
    if (this.colorChanged) return;
    const speaker = normalizeSpeaker(this.name.value);
    const renamed = this.selected && this.selected !== SELF ? this.speakers.get(this.selected) : undefined;
    this.color.value = this.speakers.get(speaker) ?? renamed ?? defaultSpeakerColor(this.speakers.size - 1);
    this.updateSwatch();
  }

  private updateSwatch() {
    this.swatch.setCssProps({ "--excerpt-speaker-color": this.color.value });
  }

  private messageSelection() {
    const selection = this.input.ownerDocument.getSelection();
    if (!selection?.rangeCount) return;
    const range = selection.getRangeAt(0);
    if (this.input.contains(range.startContainer) && this.input.contains(range.endContainer)) return range;
  }

  private focusMessage() {
    if (this.input.ownerDocument.activeElement === this.input && this.messageSelection()) return;
    this.input.focus();
    const selection = this.input.ownerDocument.getSelection();
    if (!selection) return;
    const range = this.selection?.cloneRange() ?? this.input.ownerDocument.createRange();
    if (!this.selection || !this.input.contains(range.startContainer) || !this.input.contains(range.endContainer)) {
      range.selectNodeContents(this.input);
      range.collapse(false);
    }
    selection.removeAllRanges();
    selection.addRange(range);
  }

  private syncFormat() {
    const doc = this.input.ownerDocument;
    for (const [style, button] of this.format) button.setAttribute("aria-pressed", String(doc.queryCommandState(style)));
    this.capsButton.setAttribute("aria-pressed", String(this.caps));
  }

  private toggleCaps() {
    this.focusMessage();
    const range = this.messageSelection();
    if (range && !range.collapsed) {
      const fragment = range.cloneContents();
      const text = fragment.textContent ?? "";
      const upper = text.toLocaleUpperCase();
      const lower = upper === text;
      const doc = this.input.ownerDocument;
      const walker = doc.createTreeWalker(fragment, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const value = node.textContent ?? "";
        node.textContent = lower ? value.toLocaleLowerCase() : value.toLocaleUpperCase();
      }
      const holder = this.input.cloneNode(false) as HTMLElement;
      holder.append(fragment);
      doc.execCommand("insertHTML", false, holder.innerHTML);
    } else {
      this.caps = !this.caps;
    }
    this.syncFormat();
  }

  private reset() {
    this.editing = undefined;
    this.selection = undefined;
    this.caps = false;
    this.input.empty();
    this.cancel.hidden = true;
    this.send.setAttribute("aria-label", "Send message");
    this.select();
    this.syncFormat();
  }

  private async sendMessage() {
    if (this.send.disabled) return;
    const speaker = normalizeSpeaker(this.name.value);
    const body = readMessageText(this.input);
    if (!speaker || !body.text.trim()) {
      this.error.setText(speaker ? "Enter a message." : "Enter a character name.");
      return;
    }
    this.send.disabled = true;
    this.name.disabled = true;
    this.color.disabled = true;
    this.input.contentEditable = "false";
    this.error.empty();
    let willRerender = false;
    try {
      willRerender = await this.submit({ ...body, speaker, selected: this.selected, editing: this.editing, color: this.color.value }, this.input);
      // Keep the draft's height until Obsidian replaces the card.
      if (!willRerender) this.reset();
    } catch (error) {
      this.error.setText(error instanceof Error ? error.message : "The message could not be saved.");
    } finally {
      if (!willRerender) {
        this.send.disabled = false;
        this.name.disabled = false;
        this.color.disabled = false;
        this.input.contentEditable = "true";
      }
    }
  }
}
