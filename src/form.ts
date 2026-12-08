import { App, Component, Modal, Notice, setIcon } from "obsidian";
import {
  FIELD_LABELS, SOURCE_FIELDS, SOURCE_TYPES, isSourceType, readExcerptProperties, tagList, writeExcerptProperties,
  type Excerpt, type ExcerptMetadata,
} from "./model";

export class ExcerptForm extends Modal {
  private readonly lifecycle = new Component();

  constructor(app: App, private readonly initial: Excerpt, private readonly editing: boolean,
    private readonly onSave: (metadata: ExcerptMetadata, colors?: Excerpt["colors"]) => Promise<void>,
    private readonly afterSave?: (metadata: ExcerptMetadata) => void) {
    super(app);
  }

  onOpen() {
    this.lifecycle.load();
    this.modalEl.addClass("excerpt-modal");
    this.setTitle(this.editing ? "Edit note" : "Add new note");
    const form = this.contentEl.createEl("form", { cls: "excerpt-form" });
    const fields = form.createDiv({ cls: "excerpt-form-fields" });
    const sourceType = this.dropdown(fields, "Source type");
    const emptySource = sourceType.createEl("option", { value: "", text: this.editing ? "No source type" : "Choose a source type" });
    emptySource.disabled = !this.editing;
    for (const type of SOURCE_TYPES) sourceType.createEl("option", { value: type, text: type });
    sourceType.value = this.initial.type;

    const details = fields.createDiv({ cls: "excerpt-form-details" });
    const source = details.createDiv({ cls: "excerpt-form-grid" });
    const format = this.dropdown(details, "Format");
    format.createEl("option", { value: "text", text: "Plain text" });
    format.createEl("option", { value: "dialogue", text: "Chat" });
    format.value = this.initial.mode;
    const tags = this.field(details, "Tags").createEl("input", {
      type: "text", value: this.initial.tags.map(tag => `#${tag}`).join(" "), placeholder: "#memory #family",
    });
    const error = form.createDiv({ cls: "excerpt-form-error", attr: { role: "alert" } });
    const actions = form.createDiv({ cls: "modal-button-container" });
    const properties = this.editing ? actions.createDiv({ cls: "excerpt-properties-actions" }) : undefined;
    const cancel = actions.createEl("button", { text: "Cancel", attr: { type: "button" } });
    const save = actions.createEl("button", { cls: "mod-cta", text: this.editing ? "Next" : "Create card", attr: { type: "submit" } });

    let type = this.initial.type;
    let draftSource = { ...this.initial.source };
    let copiedColors: Excerpt["colors"] | undefined;
    const sync = () => {
      const choosingSource = !type && !this.editing;
      details.hidden = choosingSource;
      actions.hidden = choosingSource;
      source.empty();
      for (const field of type ? SOURCE_FIELDS[type] : []) {
        const input = this.field(source, FIELD_LABELS[field]).createEl("input", {
          type: "text", value: draftSource[field] ?? "",
        });
        if (field === "timestamp") input.placeholder = "18:32";
        input.oninput = () => { draftSource[field] = input.value; };
      }
    };
    sync();

    this.lifecycle.registerDomEvent(sourceType, "change", () => {
      type = isSourceType(sourceType.value) ? sourceType.value : "";
      sync();
    });
    this.lifecycle.registerDomEvent(tags, "input", () => error.empty());
    this.lifecycle.registerDomEvent(cancel, "click", () => this.close());
    const metadata = (): ExcerptMetadata | undefined => {
      const rawTags = tags.value.split(/[\s,]+/).filter(Boolean);
      const invalid = rawTags.find(tag => !tagList([tag]).length);
      if (invalid) {
        error.setText(`Invalid tag: ${invalid}`);
        return;
      }
      const sourceValues: Excerpt["source"] = {};
      for (const field of type ? SOURCE_FIELDS[type] : []) {
        const value = draftSource[field]?.trim();
        if (value) sourceValues[field] = value;
      }
      if (type === "Book" && draftSource.page) sourceValues.page = draftSource.page;
      const mode = format.value === "dialogue" ? "dialogue" : "text";
      return { type, mode, source: sourceValues, tags: tagList(rawTags) };
    };

    if (properties) {
      const copy = properties.createEl("button", { text: "Copy properties", attr: { type: "button" } });
      const paste = properties.createEl("button", { text: "Paste properties", attr: { type: "button" } });
      const pasteProperties = (raw: string) => {
        const values = readExcerptProperties(raw);
        if (!values) return false;
        type = values.type;
        sourceType.value = type;
        draftSource = { ...values.source };
        format.value = values.mode;
        tags.value = values.tags.map(tag => `#${tag}`).join(" ");
        copiedColors = values.colors;
        error.empty();
        sync();
        return true;
      };
      this.lifecycle.registerDomEvent(copy, "click", () => {
        const values = metadata();
        if (!values) return;
        const clipboard = form.ownerDocument.defaultView?.navigator.clipboard;
        if (!clipboard) {
          error.setText("The clipboard is unavailable.");
          return;
        }
        error.empty();
        const excerpt = { ...this.initial, ...values, colors: { ...this.initial.colors, ...copiedColors } };
        void clipboard.writeText(writeExcerptProperties(excerpt)).then(() => {
          new Notice("Properties copied. Paste them into another card or on a blank line.");
        }).catch(() => error.setText("The properties could not be copied."));
      });
      this.lifecycle.registerDomEvent(paste, "click", () => {
        if (save.disabled) return;
        const clipboard = form.ownerDocument.defaultView?.navigator.clipboard;
        if (!clipboard) {
          error.setText("The clipboard is unavailable.");
          return;
        }
        void clipboard.readText().then(raw => {
          if (!form.isConnected || save.disabled) return;
          if (!pasteProperties(raw)) {
            error.setText("The clipboard does not contain card properties.");
          }
        }).catch(() => error.setText("The properties could not be read from the clipboard."));
      });
      this.lifecycle.registerDomEvent(this.modalEl, "paste", event => {
        if (event.defaultPrevented || save.disabled || !pasteProperties(event.clipboardData?.getData("text/plain") ?? "")) return;
        event.preventDefault();
        event.stopPropagation();
      });
    }

    this.lifecycle.registerDomEvent(form, "submit", event => {
      event.preventDefault();
      if (save.disabled || details.hidden) return;
      const values = metadata();
      if (!values) return;
      save.disabled = true;
      error.empty();
      void this.onSave(values, copiedColors).then(() => {
        this.close();
        this.afterSave?.(values);
      }).catch((failure: unknown) => {
        error.setText(failure instanceof Error ? failure.message : "The note could not be saved.");
        save.disabled = false;
      });
    });

    this.modalEl.tabIndex = -1;
    // Obsidian focuses the first input after onOpen. Keep focus on the dialog.
    queueMicrotask(() => {
      if (this.modalEl.isConnected) this.modalEl.focus({ preventScroll: true });
    });
  }

  onClose() {
    this.lifecycle.unload();
    this.contentEl.empty();
  }

  private field(parent: HTMLElement, label: string) {
    const field = parent.createEl("label", { cls: "excerpt-field" });
    field.createSpan({ text: label });
    return field;
  }

  private dropdown(parent: HTMLElement, label: string) {
    const control = this.field(parent, label).createSpan({ cls: "excerpt-dropdown" });
    const select = control.createEl("select");
    // The native select also receives clicks on the chevron.
    setIcon(control.createSpan({ cls: "excerpt-dropdown-chevron", attr: { "aria-hidden": "true" } }), "chevron-down");
    return select;
  }
}
