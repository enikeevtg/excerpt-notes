import { MarkdownRenderChild, setIcon } from "obsidian";
import { ChatComposer, renderMessageText } from "./chat";
import {
  SELF, chatSpeakers, readExcerptProperties, sourceLocation, writeExcerpt,
  type ChatSubmission, type Excerpt, type ExcerptProperties, type Message,
} from "./model";

export type CardTextField = "text" | "comment";

export interface CardActions {
  subscribe(update: () => void): () => void;
  matches(excerpt: Excerpt): boolean;
  expanded(): boolean;
  toggle(expanded: boolean): void;
  edit(): void;
  delete(): void;
  saveText(field: CardTextField, before: string, value: string): Promise<void>;
  sendMessage(message: ChatSubmission, card: HTMLElement, input: HTMLElement): Promise<boolean>;
  deleteMessage(message: Message, card: HTMLElement): Promise<void>;
  observeChatPosition(card: HTMLElement, input: HTMLElement): (() => void) | undefined;
  pasteProperties(properties: ExcerptProperties): Promise<void>;
  copied(): void;
  beginDrag(event: PointerEvent, card: HTMLElement): void;
  moveBy(direction: -1 | 1): Promise<void>;
  report(error: unknown): void;
}

export class ExcerptCard extends MarkdownRenderChild {
  constructor(container: HTMLElement, private readonly path: string, private readonly excerpt: Excerpt,
    private readonly actions: CardActions) {
    super(container);
  }

  onload() {
    const { excerpt } = this;
    const card = this.containerEl.createEl("article", {
      cls: "excerpt-card",
      attr: { "data-excerpt-id": excerpt.id, "data-excerpt-path": this.path, tabindex: "0" },
    });
    const detailsId = `excerpt-content-${crypto.randomUUID()}`;
    const header = card.createDiv({ cls: "excerpt-card-header" });
    const handle = header.createEl("button", {
      cls: "excerpt-drag-handle",
      attr: { type: "button", "aria-label": "Move quote", title: "Drag to move, or use the arrow keys" },
    });
    setIcon(handle, "grip-vertical");
    const metadata = header.createDiv({ cls: "excerpt-metadata", attr: { title: "Double-click to expand or collapse" } });
    metadata.createSpan({ cls: "excerpt-title", text: excerpt.source.title || excerpt.source.source || "Untitled quote" });
    const location = sourceLocation(excerpt.source);
    if (location) metadata.createSpan({ cls: "excerpt-location", text: location });

    const controls = header.createDiv({ cls: "excerpt-header-actions" });
    const copy = this.iconButton(controls, "Copy card", "copy", "excerpt-copy");
    const edit = this.iconButton(controls, "Edit note", "pencil", "");
    const remove = this.iconButton(controls, "Delete note", "trash-2", "");
    const trigger = this.iconButton(controls, "Expand quote", "chevron-down", "excerpt-toggle");
    this.registerDomEvent(remove, "click", () => this.actions.delete());

    if (excerpt.tags.length) {
      const tags = header.createDiv({ cls: "excerpt-card-tags" });
      for (const tag of excerpt.tags) tags.createSpan({ text: `#${tag}` });
    }

    const body = card.createDiv({ cls: "excerpt-card-body" });
    const viewport = body.createDiv({ cls: "excerpt-card-viewport", attr: { id: detailsId } });
    const content = viewport.createDiv({ cls: "excerpt-card-content" });
    const text = excerpt.mode === "text" ? this.editableText(card, content, "text", "Quote") : undefined;
    const chat = excerpt.mode === "dialogue" ? this.renderChat(card, content, body) : undefined;
    const strip = this.iconButton(body, "Expand quote", "chevron-down", "excerpt-toggle excerpt-toggle-strip");
    const extra = body.createDiv({ cls: "excerpt-card-extra" });
    extra.createEl("h4", { text: "My thoughts" });
    const thoughts = this.editableText(card, extra, "comment", "My thoughts");
    const stopObserving = chat && this.actions.observeChatPosition(card, chat.input);
    if (stopObserving) this.register(stopObserving);
    this.registerDomEvent(edit, "click", () => {
      void Promise.all([text?.save(), thoughts.save()]).then(() => this.actions.edit()).catch(error => this.actions.report(error));
    });
    this.registerDomEvent(card, "paste", event => {
      if (event.defaultPrevented) return;
      const { target } = event;
      const browser = card.ownerDocument.defaultView;
      if (browser && target instanceof browser.HTMLElement && target.closest("input, textarea, select, [contenteditable='true']")) return;
      const properties = readExcerptProperties(event.clipboardData?.getData("text/plain") ?? "");
      if (!properties) return;
      event.preventDefault();
      event.stopPropagation();
      void Promise.all([text?.save(), thoughts.save()])
        .then(() => this.actions.pasteProperties(properties))
        .catch(error => this.actions.report(error));
    });
    if (chat) {
      this.registerDomEvent(card, "keydown", event => {
        if (event.key !== "Escape" || event.isComposing || !chat.cancelEdit()) return;
        event.preventDefault();
        event.stopPropagation();
      });
    }
    this.registerDomEvent(copy, "click", () => {
      const clipboard = card.ownerDocument.defaultView?.navigator.clipboard;
      if (!clipboard) {
        this.actions.report(new Error("The clipboard is unavailable."));
        return;
      }
      const excerptCopy = { ...excerpt, id: crypto.randomUUID(), text: text?.input.value ?? excerpt.text, comment: thoughts.input.value };
      void clipboard.writeText(writeExcerpt(excerptCopy) + "\n").then(() => this.actions.copied()).catch(error => this.actions.report(error));
    });

    let canExpand = !text;
    const toggle = () => {
      if (!canExpand) return;
      const expanded = this.actions.expanded();
      if (expanded && text && text.input.ownerDocument.activeElement === text.input) text.input.blur();
      this.actions.toggle(!expanded);
    };
    for (const button of [trigger, strip]) {
      button.setAttribute("aria-controls", detailsId);
      this.registerDomEvent(button, "click", toggle);
    }
    this.registerDomEvent(header, "dblclick", event => {
      const target = event.targetNode;
      if (target && (handle.contains(target) || controls.contains(target))) return;
      event.preventDefault();
      event.stopPropagation();
      toggle();
    });
    this.registerDomEvent(viewport, "click", () => {
      if (!this.actions.expanded()) toggle();
    });
    this.registerDomEvent(handle, "keydown", event => {
      if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
      event.preventDefault();
      event.stopPropagation();
      void this.actions.moveBy(event.key === "ArrowUp" ? -1 : 1).catch(error => this.actions.report(error));
    });
    this.registerDomEvent(handle, "pointerdown", event => this.actions.beginDrag(event, card));

    // Live Preview can build a widget in a detached document before inserting it.
    const browser = card.ownerDocument.defaultView ?? activeWindow;
    const syncLayout = () => {
      let previewLines = 3;
      if (text) {
        const lineHeight = Number.parseFloat(browser.getComputedStyle(text.mirror).lineHeight);
        const height = text.mirror.getBoundingClientRect().height;
        const lines = text.input.value === "" ? 0
          : height && lineHeight ? Math.round(height / lineHeight) : text.input.value.split("\n").length;
        canExpand = lines > 3;
        previewLines = Math.min(3, lines + 1);
      }
      viewport.setCssProps({
        "--excerpt-content-height": `${content.offsetHeight}px`,
        "--excerpt-preview-lines": String(previewLines),
      });
      if (canExpand && text && text.input.ownerDocument.activeElement === text.input && !this.actions.expanded()) {
        // A short quote can grow past the preview while it is being typed.
        this.actions.toggle(true);
        return;
      }
      const expanded = canExpand && this.actions.expanded();
      card.toggleClass("excerpt-expanded", expanded);
      card.toggleClass("excerpt-fully-visible", !canExpand);
      if (text) {
        text.input.readOnly = canExpand && !expanded;
        text.input.tabIndex = text.input.readOnly ? -1 : 0;
        if (text.input.readOnly && text.input.ownerDocument.activeElement === text.input) text.input.blur();
      }
      for (const button of [trigger, strip]) {
        button.hidden = !canExpand;
        const label = expanded ? "Collapse quote" : "Expand quote";
        button.setAttribute("aria-expanded", String(expanded));
        button.setAttribute("aria-label", label);
        button.title = label;
      }
      if (viewport.offsetHeight) card.addClass("excerpt-card-ready");
    };
    const observer = new ResizeObserver(syncLayout);
    observer.observe(content);
    this.register(() => observer.disconnect());
    if (text) this.registerDomEvent(text.input, "input", syncLayout);
    let layoutFrame: number | undefined;
    const sync = () => {
      const host = this.containerEl.closest(".cm-embed-block, .el-pre") ?? this.containerEl;
      host.toggleClass("excerpt-card-filtered", !this.actions.matches(excerpt));
      syncLayout();
      if (layoutFrame !== undefined) return;
      layoutFrame = browser.requestAnimationFrame(() => {
        layoutFrame = undefined;
        const currentHost = this.containerEl.closest(".cm-embed-block, .el-pre") ?? this.containerEl;
        currentHost.toggleClass("excerpt-card-filtered", !this.actions.matches(excerpt));
        syncLayout();
      });
    };
    this.register(this.actions.subscribe(sync));
    this.register(() => {
      if (layoutFrame !== undefined) browser.cancelAnimationFrame(layoutFrame);
    });
    sync();
  }

  private iconButton(parent: HTMLElement, label: string, icon: string, cls: string) {
    const button = parent.createEl("button", {
      cls: cls ? ["clickable-icon", ...cls.split(" ")] : "clickable-icon",
      attr: { type: "button", "aria-label": label, title: label },
    });
    setIcon(button, icon);
    return button;
  }

  private editableText(card: HTMLElement, parent: HTMLElement, field: CardTextField, label: string) {
    const box = parent.createDiv({ cls: field === "text" ? "excerpt-text-box excerpt-plain" : "excerpt-text-box" });
    const mirror = box.createDiv({ cls: "excerpt-text-mirror", attr: { "aria-hidden": "true" } });
    const input = box.createEl("textarea", { attr: { rows: 1, "aria-label": label }, placeholder: label });
    let saved = this.excerpt[field];
    input.value = saved;
    const sync = () => mirror.setText(input.value + " ");
    sync();
    let pending = Promise.resolve();
    const save = () => {
      const operation = pending.then(async () => {
        const value = input.value;
        if (saved === value) return;
        await this.actions.saveText(field, saved, value);
        saved = value;
      });
      pending = operation.catch(() => {});
      return operation;
    };
    const autoSave = () => { void save().catch(error => this.actions.report(error)); };
    this.registerDomEvent(input, "input", sync);
    this.registerDomEvent(card, "focusout", event => {
      const next = event.relatedTarget;
      const browser = card.ownerDocument.defaultView;
      if (browser && next instanceof browser.Node && card.contains(next)) return;
      autoSave();
    });
    this.register(autoSave);
    return { input, mirror, save };
  }

  private renderChat(card: HTMLElement, content: HTMLElement, body: HTMLElement) {
    const speakers = chatSpeakers(this.excerpt);
    const chat = this.addChild(new ChatComposer(body, speakers, (message, input) => this.actions.sendMessage(message, card, input)));
    for (const message of this.excerpt.messages) {
      const row = content.createDiv({ cls: message.speaker === SELF ? "excerpt-message excerpt-message-own" : "excerpt-message" });
      const bubble = row.createDiv({ cls: "excerpt-bubble" });
      const name = message.speaker;
      const color = speakers.get(name);
      if (color) {
        bubble.setCssProps({ "--excerpt-speaker-color": color });
        if (color.toLowerCase() === "#519c4c") bubble.addClass("excerpt-bubble-green");
      }
      bubble.createDiv({ cls: "excerpt-speaker", text: name });
      renderMessageText(bubble.createDiv({ cls: "excerpt-preserve-lines" }), message);
      const controls = row.createDiv({ cls: "excerpt-message-actions" });
      const edit = this.iconButton(controls, `Edit message by ${name}`, "pencil", "excerpt-message-action");
      const remove = this.iconButton(controls, `Delete message by ${name}`, "trash-2", "excerpt-message-action");
      const startEdit = () => {
        chat.edit(message);
        edit.focus({ preventScroll: true });
      };
      this.registerDomEvent(edit, "click", startEdit);
      this.registerDomEvent(remove, "click", () => {
        if (remove.disabled) return;
        remove.disabled = true;
        void this.actions.deleteMessage(message, card).catch(error => {
          remove.disabled = false;
          this.actions.report(error);
        });
      });
      this.registerDomEvent(bubble, "dblclick", () => {
        if (this.actions.expanded()) startEdit();
      });
    }
    return chat;
  }
}
