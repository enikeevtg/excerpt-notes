import { Component, setIcon } from "obsidian";
import { ChatEditor, MESSAGE_TAGS } from "./chat-editor";
import {
  MESSAGE_STYLES, SELF, defaultSpeakerColor, normalizeSpeaker,
  type ChatSubmission, type Message, type MessageContent, type MessageStyle,
} from "./model";

export function renderMessageText(parent: HTMLElement, { text, formats }: MessageContent) {
  let offset = 0;
  parent.empty();
  for (const { from, to, styles } of formats ?? []) {
    parent.append(text.slice(offset, from));
    let span = parent;
    for (const style of styles) span = span.createEl(MESSAGE_TAGS[style]);
    span.setText(text.slice(from, to));
    offset = to;
  }
  parent.append(text.slice(offset));
}

export class ChatComposer extends Component {
  readonly element: HTMLFormElement;
  readonly input: HTMLElement;
  private readonly editor: ChatEditor;
  private readonly name: HTMLInputElement;
  private readonly color: HTMLInputElement;
  private readonly swatch: HTMLElement;
  private readonly send: HTMLButtonElement;
  private readonly cancel: HTMLButtonElement;
  private readonly error: HTMLElement;
  private readonly pills = new Map<string, HTMLButtonElement>();
  private readonly format = new Map<MessageStyle, HTMLButtonElement>();
  private readonly capsButton: HTMLButtonElement;
  private colorChanged = false;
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
    this.input = row.createDiv({ cls: "excerpt-chat-input" });
    this.editor = new ChatEditor(this.input, () => this.element.requestSubmit(), () => this.syncFormat());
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
      this.registerDomEvent(button, "click", () => { this.editor.toggleFormat(style); });
    }
    this.registerDomEvent(this.capsButton, "pointerdown", event => event.preventDefault());
    this.registerDomEvent(this.capsButton, "click", () => {
      this.editor.toggleCaps();
      this.syncFormat();
    });
    this.registerDomEvent(this.cancel, "click", () => { this.cancelEdit(); });
    this.register(() => this.editor.destroy());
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
    this.editor.load(message);
    this.syncFormat();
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

  private syncFormat() {
    for (const [style, button] of this.format) button.setAttribute("aria-pressed", String(this.editor.formatIsActive(style)));
    this.capsButton.setAttribute("aria-pressed", String(this.editor.caps));
  }

  private reset() {
    this.editing = undefined;
    this.editor.load();
    this.cancel.hidden = true;
    this.send.setAttribute("aria-label", "Send message");
    this.select();
    this.syncFormat();
  }

  private async sendMessage() {
    if (this.send.disabled) return;
    const speaker = normalizeSpeaker(this.name.value);
    const body = this.editor.read();
    if (!speaker || !body.text.trim()) {
      this.error.setText(speaker ? "Enter a message." : "Enter a character name.");
      return;
    }
    this.send.disabled = true;
    this.name.disabled = true;
    this.color.disabled = true;
    this.editor.setEditable(false);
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
        this.editor.setEditable(true);
      }
    }
  }
}
