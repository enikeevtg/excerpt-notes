import {
  Component, ConfirmationModal, Editor, MarkdownView, Menu, Modal, Notice, Plugin, TFile, TFolder, editorInfoField,
  type EditorPosition,
} from "obsidian";
import { EditorView, ViewPlugin } from "@codemirror/view";
import { ExcerptCard, type CardTextField } from "./card";
import { ExcerptDrag } from "./drag";
import { ExcerptForm } from "./form";
import { NotePositions } from "./positions";
import { ExcerptSearch, SEARCH_PLACEHOLDER, type SearchResult } from "./search";
import {
  BLOCK_LANGUAGE, COLLECTION_MARKER, SOURCE_TYPES, changeRange, chatSpeakers, convertChatFormat, deleteChatMessage, excerptMetadata,
  findBlock, insertBlock, insertionOffset, isSourceType, matchesExcerpt, moveBlock, moveBlockToPosition, newExcerpt, parseSearch,
  positionIn, readExcerpt, readExcerptProperties, readStandaloneExcerpt, replaceBlock, scanNote, submitChat, tagList, writeExcerpt,
  type Excerpt, type ExcerptMetadata, type Filters, type NotePosition, type SearchQuery,
} from "./model";

interface NoteState {
  query: string;
  search: SearchQuery;
  filters: Filters;
  expanded: Set<string>;
  listeners: Set<() => void>;
  revealed?: string;
  chatPositions: Map<string, ChatPosition>;
}

interface ChatPosition {
  previous: HTMLElement;
  scroller: HTMLElement;
  cardTop: number;
  composerTop?: number;
  chat: string;
}

interface WriteOptions {
  preferred?: MarkdownView;
  cursor?: () => EditorPosition | undefined;
  preserveScroll?: boolean;
}

interface CollectionPane {
  file: TFile;
  toolbar: HTMLElement;
  content?: string;
  dispose: () => void;
}

interface NoteChange {
  start: number;
  before: string;
  after: string;
}

interface NoteHistory {
  content: string;
  undo: NoteChange[];
  redo: NoteChange[];
}

type Mutation = (text: string) => string;

export default class ExcerptNotes extends Plugin {
  private readonly states = new WeakMap<TFile, NoteState>();
  private readonly panes = new Map<MarkdownView, CollectionPane>();
  private readonly historyEvents = new Map<Document, Component>();
  private readonly histories = new WeakMap<TFile, NoteHistory>();
  private readonly writes = new WeakMap<TFile, Promise<void>>();
  private readonly drag = this.addChild(new ExcerptDrag());
  private readonly positions = new NotePositions();
  private readonly collections = new Set<string>();
  private readonly filters = new Map<string, Filters>();
  private readonly editors = new Set<EditorView>();
  private readonly cursors = new WeakMap<Editor, TFile>();
  private readonly contextPositions = new WeakMap<Editor, { file: TFile; at: number; position: NotePosition }>();
  private persist = Promise.resolve();
  private viewSync?: number;

  async onload() {
    const settings: unknown = await this.loadData();
    if (settings && typeof settings === "object" && "collections" in settings && Array.isArray(settings.collections)) {
      for (const path of settings.collections) if (typeof path === "string") this.collections.add(path);
    }
    if (settings && typeof settings === "object" && "filters" in settings
      && settings.filters && typeof settings.filters === "object") {
      for (const [path, value] of Object.entries(settings.filters)) {
        if (!value || typeof value !== "object") continue;
        const filters = value as { type?: unknown; tags?: unknown };
        this.filters.set(path, {
          type: isSourceType(filters.type) ? filters.type : "",
          tags: tagList(Array.isArray(filters.tags) ? filters.tags.filter((tag): tag is string => typeof tag === "string") : []),
        });
      }
    }

    this.registerMarkdownPostProcessor((el, context) => this.positions.registerSection(el, context));
    this.registerMarkdownCodeBlockProcessor(BLOCK_LANGUAGE, (source, el, context) => {
      const excerpt = readExcerpt(source);
      if (!excerpt) {
        el.createEl("pre", { text: source });
        return;
      }
      const file = this.app.vault.getAbstractFileByPath(context.sourcePath);
      if (!(file instanceof TFile)) {
        el.createEl("pre", { text: source });
        return;
      }
      const state = this.state(file);
      context.addChild(new ExcerptCard(el, file.path, excerpt, {
        subscribe: listener => {
          state.listeners.add(listener);
          return () => { state.listeners.delete(listener); };
        },
        matches: candidate => candidate.id === state.revealed || matchesExcerpt(candidate, state.search, state.filters.type),
        expanded: () => state.expanded.has(excerpt.id),
        toggle: expanded => {
          if (expanded) state.expanded.add(excerpt.id);
          else state.expanded.delete(excerpt.id);
          this.notify(state);
        },
        edit: () => { void this.editMetadata(file, excerpt.id).catch(error => this.report(error)); },
        delete: () => this.confirmDelete(file, excerpt.id),
        saveText: (field, before, value) => this.updateText(file, excerpt.id, field, before, value),
        sendMessage: (message, card, input) => this.updateChat(file, excerpt.id, card, current => submitChat(current, message), input),
        deleteMessage: async (message, card) => { await this.updateChat(file, excerpt.id, card, current => deleteChatMessage(current, message)); },
        observeChatPosition: (card, input) => this.observeChatPosition(state, excerpt, card, input),
        pasteProperties: properties => this.updateExcerpt(file, excerpt.id, current => this.applyMetadata(current, properties, properties.colors)),
        copied: () => { new Notice("Card copied. Paste it into a Markdown editor."); },
        beginDrag: (event, card) => this.startDrag(file, excerpt.id, event, card),
        moveBy: direction => this.moveBy(file, excerpt.id, direction),
        report: error => this.report(error),
      }));
    });

    this.registerEditorExtension([
      ViewPlugin.define(view => {
        this.editors.add(view);
        const events = new Component();
        events.load();
        events.registerDomEvent(view.dom, "contextmenu", event => {
          const info = view.state.field(editorInfoField, false);
          if (!info?.editor || !info.file) return;
          const offset = view.posAtCoords({ x: event.clientX, y: event.clientY });
          if (offset !== null) {
            this.contextPositions.set(info.editor, {
              file: info.file, at: Date.now(), position: { text: view.state.doc.toString(), offset },
            });
          }
        }, { capture: true });
        return { destroy: () => { events.unload(); this.editors.delete(view); } };
      }),
      EditorView.updateListener.of(update => {
        if ((!update.selectionSet && !update.focusChanged) || !update.view.hasFocus) return;
        const info = update.state.field(editorInfoField, false);
        if (info?.editor && info.file) this.cursors.set(info.editor, info.file);
      }),
    ]);

    this.addCommand({
      id: "add",
      name: "Add new note",
      checkCallback: checking => {
        const view = this.app.workspace.getActiveViewOfType(MarkdownView);
        if (!view?.file) return false;
        if (!checking) this.addNote(view.file, view, this.cursorPosition(view));
        return true;
      },
    });
    this.addCommand({
      id: "search",
      name: "Search note",
      callback: () => this.searchVault(),
    });

    this.registerEvent(this.app.workspace.on("editor-menu", (menu, editor, info) => {
      if (!(info instanceof MarkdownView) || !info.file) return;
      const file = info.file;
      const click = this.contextPositions.get(editor);
      this.contextPositions.delete(editor);
      const position = click?.file === file && Date.now() - click.at < 1000 ? click.position : this.cursorPosition(info, true);
      this.addMenuItem(menu, () => this.addNote(file, info, position));
    }));
    this.registerEvent(this.app.workspace.on("editor-paste", (event, editor) => this.pasteCard(event, editor)));

    this.registerEvent(this.app.workspace.on("active-leaf-change", () => this.scheduleSync()));
    this.registerEvent(this.app.workspace.on("layout-change", () => this.scheduleSync()));
    this.registerEvent(this.app.workspace.on("file-open", () => this.scheduleSync()));
    this.registerEvent(this.app.workspace.on("editor-change", () => this.scheduleSync()));
    this.registerEvent(this.app.vault.on("modify", () => this.scheduleSync()));
    this.registerEvent(this.app.vault.on("rename", (file, before) => {
      const moved = (path: string) => path === before || (file instanceof TFolder && path.startsWith(`${before}/`));
      let changed = false;
      for (const path of [...this.collections]) {
        if (!moved(path)) continue;
        this.collections.delete(path);
        this.collections.add(file.path + path.slice(before.length));
        changed = true;
      }
      for (const [path, filters] of [...this.filters]) {
        if (!moved(path)) continue;
        this.filters.delete(path);
        this.filters.set(file.path + path.slice(before.length), filters);
        changed = true;
      }
      if (changed) void this.saveSettings().catch(error => this.report(error));
      this.scheduleSync();
    }));
    this.app.workspace.onLayoutReady(() => this.scheduleSync());
  }

  onunload() {
    if (this.viewSync !== undefined) window.clearTimeout(this.viewSync);
    for (const [view, pane] of this.panes) this.removePane(view, pane);
    this.panes.clear();
  }

  private state(file: TFile): NoteState {
    let state = this.states.get(file);
    if (!state) {
      const filters = this.filters.get(file.path) ?? { type: "", tags: [] };
      const query = filters.tags.map(tag => `#${tag}`).join(" ");
      state = { query, search: parseSearch(query), filters, expanded: new Set(), listeners: new Set(), chatPositions: new Map() };
      this.states.set(file, state);
    }
    return state;
  }

  private notify(state: NoteState) {
    for (const listener of state.listeners) listener();
  }

  private saveSettings(): Promise<void> {
    const save = this.persist.then(() => this.saveData({
      collections: [...this.collections],
      filters: Object.fromEntries(this.filters),
    }));
    this.persist = save.catch(() => {});
    return save;
  }

  private isCollection(file: TFile, text: string): boolean {
    if (this.collections.has(file.path)) return true;
    if (!text.includes(COLLECTION_MARKER) && !text.includes(BLOCK_LANGUAGE)) return false;
    const structure = scanNote(text, false);
    return Boolean(structure.marker) || structure.hasExcerptBlocks;
  }

  private report(error: unknown) {
    new Notice(error instanceof Error ? error.message : "Excerpt Notes could not complete the action.");
  }

  private scheduleSync() {
    if (this.viewSync !== undefined) return;
    this.viewSync = window.setTimeout(() => {
      this.viewSync = undefined;
      this.syncViews();
    }, 40);
  }

  private getContent(view: MarkdownView): string {
    return view.getMode() === "source" ? view.editor.getValue() : view.previewMode.get();
  }

  private syncViews() {
    const seen = new Set<MarkdownView>();
    const open = new Set<TFile>();
    const previouslyOpen = new Set([...this.panes.values()].map(pane => pane.file));
    this.app.workspace.iterateAllLeaves(leaf => {
      const view = leaf.view;
      if (!(view instanceof MarkdownView) || !view.file) return;
      const file = view.file;
      open.add(file);
      const content = this.getContent(view);
      let pane = this.panes.get(view);
      if (pane?.file !== file && pane) {
        this.removePane(view, pane);
        pane = undefined;
      }
      seen.add(view);
      if (!pane) {
        pane = this.createPane(view, file);
        this.panes.set(view, pane);
      }
      if (pane.content === content) return;
      pane.content = content;
      const collection = this.isCollection(file, content);
      pane.toolbar.hidden = !collection;
      view.contentEl.toggleClass("excerpt-collection-pane", collection);
    });

    for (const [view, pane] of this.panes) {
      if (seen.has(view)) continue;
      this.removePane(view, pane);
    }
    for (const file of previouslyOpen) {
      if (open.has(file)) continue;
      const state = this.state(file);
      state.query = state.filters.tags.map(tag => `#${tag}`).join(" ");
      state.search = parseSearch(state.query);
      state.revealed = undefined;
      state.expanded.clear();
      state.chatPositions.clear();
    }
  }

  private removePane(view: MarkdownView, pane: CollectionPane) {
    pane.dispose();
    pane.toolbar.remove();
    view.contentEl.removeClass("excerpt-collection-pane");
    this.panes.delete(view);
    const doc = view.containerEl.ownerDocument;
    if (![...this.panes.keys()].some(pane => pane.containerEl.ownerDocument === doc)) {
      this.historyEvents.get(doc)?.unload();
      this.historyEvents.delete(doc);
    }
  }

  private createPane(view: MarkdownView, file: TFile): CollectionPane {
    const doc = view.containerEl.ownerDocument;
    if (!this.historyEvents.has(doc)) {
      const events = new Component();
      events.load();
      events.registerDomEvent(doc, "keydown", event => this.handleHistoryKey(event, doc), { capture: true });
      this.historyEvents.set(doc, events);
    }
    const state = this.state(file);
    const toolbar = view.contentEl.createDiv({ cls: "excerpt-toolbar", prepend: true, attr: { role: "group", "aria-label": "Excerpt Notes" } });
    const query = toolbar.createEl("input", {
      cls: "excerpt-search", type: "search", placeholder: SEARCH_PLACEHOLDER,
      value: state.query, attr: { "aria-label": SEARCH_PLACEHOLDER },
    });
    const type = toolbar.createEl("select", { attr: { "aria-label": "Source type" } });
    type.createEl("option", { value: "", text: "All sources" });
    for (const name of SOURCE_TYPES) type.createEl("option", { value: name, text: name });
    const clear = toolbar.createEl("button", { text: "Clear filters", attr: { type: "button" } });

    const events = new Component();
    events.load();
    const releaseScroll = (event: WheelEvent | TouchEvent) => {
      for (const [id, position] of state.chatPositions) {
        if (event.targetNode && position.scroller.contains(event.targetNode)) state.chatPositions.delete(id);
      }
    };
    events.registerDomEvent(view.contentEl, "wheel", releaseScroll, { capture: true, passive: true });
    events.registerDomEvent(view.contentEl, "touchmove", releaseScroll, { capture: true, passive: true });
    events.registerDomEvent(view.previewMode.containerEl, "contextmenu", event => {
      if (event.defaultPrevented || view.getMode() !== "preview") return;
      const node = event.targetNode;
      const target = node?.instanceOf(HTMLElement) ? node : node?.parentElement;
      const scroller = target?.closest<HTMLElement>(".markdown-preview-view");
      if (!target || !scroller || target.closest("a, button, input, textarea, select, [contenteditable]")) return;
      const selection = target.ownerDocument.getSelection();
      if (selection && !selection.isCollapsed && selection.anchorNode && scroller.contains(selection.anchorNode)) return;
      const row = this.positions.readingRows(scroller, file.path, this.getContent(view));
      const position = row(event.clientX, event.clientY)?.position;
      event.preventDefault();
      event.stopPropagation();
      const menu = new Menu();
      this.addMenuItem(menu, () => this.addNote(file, view, position));
      menu.showAtMouseEvent(event);
    });

    const sync = () => {
      type.value = state.filters.type;
      if (query.value !== state.query) query.value = state.query;
      clear.disabled = !state.filters.type && !state.query && !state.revealed;
    };
    const update = (value: string, source: Filters["type"]) => {
      state.query = value;
      state.search = parseSearch(value);
      state.revealed = undefined;
      const tags = state.search.tags;
      const previous = state.filters;
      if (previous.type !== source || previous.tags.join(" ") !== tags.join(" ")) {
        const filters = { type: source, tags };
        state.filters = filters;
        if (source || tags.length) this.filters.set(file.path, filters);
        else this.filters.delete(file.path);
        void this.saveSettings().catch(error => this.report(error));
      }
      this.notify(state);
    };
    query.oninput = () => update(query.value, state.filters.type);
    type.onchange = () => update(state.query, isSourceType(type.value) ? type.value : "");
    clear.onclick = () => update("", "");
    state.listeners.add(sync);
    sync();
    return {
      file, toolbar,
      dispose: () => { events.unload(); state.listeners.delete(sync); },
    };
  }

  private addMenuItem(menu: Menu, add: () => void) {
    menu.addItem(item => item.setTitle("Add excerpt note").setIcon("plus").onClick(add));
  }

  private cursorPosition(view: MarkdownView, force = false): NotePosition | undefined {
    if (view.getMode() !== "source") return;
    const editor = view.editor;
    if (force || this.cursors.get(editor) === view.file || editor.hasFocus()) {
      return { text: editor.getValue(), offset: editor.posToOffset(editor.getCursor()) };
    }
  }

  private startDrag(file: TFile, id: string, event: PointerEvent, card: HTMLElement) {
    const scroller = card.closest<HTMLElement>(".cm-scroller, .markdown-preview-view");
    if (!scroller) return;
    const editor = [...this.editors].find(item => item.scrollDOM === scroller && item.state.field(editorInfoField, false)?.file === file);
    const preview = [...this.panes.keys()].find(view => view.file === file && view.previewMode.containerEl.contains(scroller));
    const row = editor ? this.positions.editorRows(editor, file.path, id)
      : preview ? this.positions.readingRows(scroller, file.path, this.getContent(preview), id) : undefined;
    if (!row) return;
    this.drag.start(event, card, scroller, row, position => {
      return this.mutate(file, text => moveBlockToPosition(text, id, position));
    }, error => this.report(error));
  }

  private searchVault() {
    const drafts = new Map<TFile, string>();
    for (const leaf of this.app.workspace.getLeavesOfType("markdown")) {
      const view = leaf.view;
      if (view instanceof MarkdownView && view.file && view.getMode() === "source") {
        drafts.set(view.file, view.editor.getValue());
      }
    }
    const active = this.app.workspace.getActiveViewOfType(MarkdownView);
    if (active?.file && active.getMode() === "source") drafts.set(active.file, active.editor.getValue());
    new ExcerptSearch(this.app, drafts, result => {
      void this.openSearchResult(result).catch(error => this.report(error));
    }).open();
  }

  private async openSearchResult({ file, excerpt }: SearchResult) {
    const text = await this.currentContent(file);
    const block = findBlock(scanNote(text), excerpt.id);
    if (!block) throw new Error("This excerpt is no longer in the note.");
    const line = text.slice(0, block.start).split("\n").length - 1;
    const state = this.state(file);
    state.revealed = excerpt.id;
    state.expanded.add(excerpt.id);
    this.notify(state);
    const active = this.app.workspace.getActiveViewOfType(MarkdownView);
    const leaf = this.app.workspace.getLeavesOfType("markdown").find(leaf => leaf.view instanceof MarkdownView
      && leaf.view.file === file && leaf.view.getMode() === "preview")
      ?? this.app.workspace.getLeaf(active?.file === file ? "tab" : false);
    await leaf.openFile(file, { active: true, state: { mode: "preview" }, eState: { scroll: line } });
  }

  private sourceView(file: TFile, preferred?: MarkdownView): MarkdownView | undefined {
    if (preferred?.file === file && preferred.getMode() === "source") return preferred;
    const active = this.app.workspace.getActiveViewOfType(MarkdownView);
    if (active?.file === file && active.getMode() === "source") return active;
    return this.app.workspace.getLeavesOfType("markdown").map(leaf => leaf.view)
      .find((view): view is MarkdownView => view instanceof MarkdownView && view.file === file && view.getMode() === "source");
  }

  private handleHistoryKey(event: KeyboardEvent, doc: Document) {
    const key = event.key.toLowerCase();
    if (event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey === event.metaKey
      || (key !== "z" && (event.code !== "KeyZ" || /^[a-z]$/.test(key)))) return;
    const target = event.targetNode;
    if (!target?.instanceOf(HTMLElement) || target.isContentEditable
      || target.closest("input, textarea, select, .modal-container, .menu")) return;
    const view = this.app.workspace.getActiveViewOfType(MarkdownView);
    const pane = view && this.panes.get(view);
    if (!view?.file || pane?.file !== view.file || view.containerEl.ownerDocument !== doc
      || (target !== doc.body && target !== doc.documentElement && !view.containerEl.contains(target))) return;
    if (pane.toolbar.hidden && !this.histories.has(view.file) && !this.writes.has(view.file)) return;
    event.preventDefault();
    event.stopPropagation();
    if (view.getMode() === "source") {
      if (event.shiftKey) view.editor.redo();
      else view.editor.undo();
    } else {
      void this.restoreChange(view.file, event.shiftKey).catch(error => this.report(error));
    }
  }

  private queueWrite(file: TFile, write: () => Promise<void>): Promise<void> {
    const next = (this.writes.get(file) ?? Promise.resolve()).then(write);
    this.writes.set(file, next.catch(() => {}));
    return next;
  }

  private mutate(file: TFile, transform: Mutation, options?: WriteOptions): Promise<void> {
    return this.queueWrite(file, async () => {
      const change = await this.write(file, transform, options);
      if (!change) return;
      const { before, after } = change;
      const history = this.histories.get(file);
      const undo = history?.content === before ? history.undo : [];
      const { start, oldEnd, newEnd } = changeRange(before, after);
      undo.push({ start, before: before.slice(start, oldEnd), after: after.slice(start, newEnd) });
      this.histories.set(file, { content: after, undo, redo: [] });
    });
  }

  private restoreChange(file: TFile, redo: boolean): Promise<void> {
    return this.queueWrite(file, async () => {
      const history = this.histories.get(file);
      if (!history) return;
      const [from, to] = redo ? [history.redo, history.undo] : [history.undo, history.redo];
      const entry = from.at(-1);
      if (!entry) return;
      const change = await this.write(file, text => {
        if (text !== history.content) throw new Error("The note changed. Excerpt history cannot be applied.");
        const [oldText, newText] = redo ? [entry.before, entry.after] : [entry.after, entry.before];
        return text.slice(0, entry.start) + newText + text.slice(entry.start + oldText.length);
      });
      if (!change) return;
      history.content = change.after;
      from.pop();
      to.push(entry);
    });
  }

  private async write(file: TFile, transform: Mutation, { preferred, cursor, preserveScroll }: WriteOptions = {}) {
    let change: { before: string; after: string } | undefined;
    const update = (before: string) => {
      const after = transform(before);
      if (after !== before) change = { before, after };
      return after;
    };
    const apply = (editor: Editor) => {
      const before = editor.getValue();
      const after = update(before);
      if (after === before) return;
      const { start, oldEnd, newEnd } = changeRange(before, after);
      const text = after.slice(start, newEnd);
      if (preserveScroll) {
        const view = [...this.editors].find(candidate => candidate.state.field(editorInfoField, false)?.editor === editor);
        if (view) {
          // Obsidian's Editor methods scroll to the Markdown selection on every write.
          const changes = view.state.changes({ from: start, to: oldEnd, insert: text });
          view.dispatch({ changes, effects: view.scrollSnapshot().map(changes), scrollIntoView: false });
          return;
        }
      }
      const change = { text, from: editor.offsetToPos(start), to: editor.offsetToPos(oldEnd) };
      const selection = cursor?.();
      if (selection) editor.transaction({ changes: [change], selection: { from: selection } });
      else editor.replaceRange(change.text, change.from, change.to);
    };

    const source = this.sourceView(file, preferred);
    if (source) {
      apply(source.editor);
    } else {
      await this.app.vault.process(file, content => {
        const current = this.sourceView(file, preferred);
        if (!current) return update(content);
        apply(current.editor);
        return content;
      });
    }
    this.scheduleSync();
    return change;
  }

  private async currentContent(file: TFile): Promise<string> {
    return this.sourceView(file)?.editor.getValue() ?? await this.app.vault.read(file);
  }

  private pasteCard(event: ClipboardEvent, editor: Editor) {
    if (event.defaultPrevented) return;
    const raw = event.clipboardData?.getData("text/plain").trim();
    if (!raw) return;
    const properties = readExcerptProperties(raw);
    const excerpt = properties ? { ...newExcerpt(), ...properties } : readStandaloneExcerpt(raw);
    if (!excerpt) return;
    const note = editor.getValue();
    const cursor = editor.getCursor("from");
    const from = editor.posToOffset(cursor);
    const to = editor.posToOffset(editor.getCursor("to"));
    const offset = insertionOffset(scanNote(note, false), from);
    event.preventDefault();
    if (properties && (from !== to || editor.getLine(cursor.line).trim() || offset !== from)) {
      new Notice("Paste card properties on a blank line or in another card’s settings.");
      return;
    }
    const remaining = offset === from ? note.slice(0, from) + note.slice(to) : note;
    const updated = insertBlock(remaining, offset, writeExcerpt({ ...excerpt, id: crypto.randomUUID() }));
    const { start, oldEnd, newEnd } = changeRange(note, updated);
    const end = offset + updated.length - remaining.length;
    const line = updated.slice(0, end).trimEnd().split("\n").length;
    editor.transaction({
      changes: [{ from: editor.offsetToPos(start), to: editor.offsetToPos(oldEnd), text: updated.slice(start, newEnd) }],
      selection: { from: { line, ch: 0 } },
    });
  }

  private addNote(file: TFile, view: MarkdownView, position?: NotePosition) {
    const initial = newExcerpt();
    const state = this.state(file);
    const form = new ExcerptForm(this.app, initial, false, async metadata => {
      const excerpt = { ...initial, ...metadata };
      let cursor: EditorPosition | undefined;
      await this.mutate(file, text => {
        const note = scanNote(text, false);
        const offset = insertionOffset(note, position && positionIn(text, position));
        const updated = insertBlock(text, offset, writeExcerpt(excerpt));
        if (view.file === file && view.getMode() === "source") {
          const end = offset + updated.length - text.length;
          cursor = { line: updated.slice(0, end).trimEnd().split("\n").length, ch: 0 };
        }
        return updated;
      }, { preferred: view, cursor: () => cursor });
      form.shouldRestoreSelection = false;
    }, metadata => {
      if (view.file !== file) return;
      if (!matchesExcerpt({ ...initial, ...metadata }, state.search, state.filters.type)) state.revealed = initial.id;
      state.expanded.add(initial.id);
      this.notify(state);
    });
    form.open();
  }

  private confirmDelete(file: TFile, id: string) {
    const title = "Delete excerpt?";
    const details = "This will remove the excerpt from its Markdown note.";
    const remove = async () => {
      try {
        await this.mutate(file, text => {
          const block = findBlock(scanNote(text), id);
          if (!block) throw new Error("This excerpt could not be found in the note.");
          const after = text.slice(block.end).replace(/^\r?\n/, "");
          return text.slice(0, block.start) + after;
        });
        const state = this.state(file);
        state.expanded.delete(id);
        if (state.revealed === id) state.revealed = undefined;
        this.notify(state);
        return true;
      } catch (error) {
        this.report(error);
        return false;
      }
    };
    if (typeof ConfirmationModal === "function") {
      const modal = new ConfirmationModal(this.app).addClass("excerpt-delete-modal");
      modal.setTitle(title).setContent(details);
      modal.addCancelButton("Cancel");
      modal.addButton(button => button.setButtonText("Delete").setDestructive().onClick(async () => {
        button.setDisabled(true);
        const removed = await remove();
        if (!removed) button.setDisabled(false);
        return !removed;
      }));
      modal.open();
      return;
    }

    const modal = new Modal(this.app);
    modal.modalEl.addClass("excerpt-delete-modal");
    modal.setTitle(title).setContent(details);
    const actions = modal.contentEl.createDiv({ cls: "modal-button-container" });
    actions.createEl("button", { text: "Cancel", attr: { type: "button" } }).onclick = () => modal.close();
    const button = actions.createEl("button", { text: "Delete", cls: "mod-warning", attr: { type: "button" } });
    button.onclick = async () => {
      button.disabled = true;
      if (await remove()) modal.close();
      else button.disabled = false;
    };
    modal.open();
  }

  private async editMetadata(file: TFile, id: string) {
    const original = findBlock(scanNote(await this.currentContent(file)), id)?.excerpt;
    if (!original) throw new Error("This quote could not be found in the note.");
    const metadata = excerptMetadata(original);
    new ExcerptForm(this.app, original, true, async (updated, colors) => {
      await this.updateExcerpt(file, id, current => {
        if (JSON.stringify(excerptMetadata(current)) !== JSON.stringify(metadata)) {
          throw new Error("The card settings changed. Close and reopen them to edit the card.");
        }
        return this.applyMetadata(current, updated, colors);
      });
    }).open();
  }

  private applyMetadata(current: Excerpt, metadata: ExcerptMetadata, colors?: Excerpt["colors"]): Excerpt {
    const excerpt = { ...current, ...excerptMetadata(metadata) };
    if (colors) excerpt.colors = { ...Object.fromEntries(chatSpeakers(current)), ...colors };
    return current.mode === excerpt.mode ? excerpt : convertChatFormat(excerpt);
  }

  private async updateExcerpt(file: TFile, id: string, transform: (excerpt: Excerpt) => Excerpt, options?: WriteOptions) {
    await this.mutate(file, text => {
      const block = findBlock(scanNote(text), id);
      if (!block) throw new Error("This card could not be found in the note.");
      const updated = transform(block.excerpt);
      return updated === block.excerpt ? text : replaceBlock(text, block, updated);
    }, options);
  }

  private updateText(file: TFile, id: string, field: CardTextField, before: string, value: string) {
    return this.updateExcerpt(file, id, excerpt => {
      if (excerpt[field] === value) return excerpt;
      if (excerpt[field] !== before) throw new Error("This text changed elsewhere. Reopen the note to edit it.");
      return { ...excerpt, [field]: value };
    });
  }

  private async updateChat(file: TFile, id: string, card: HTMLElement, transform: (excerpt: Excerpt) => Excerpt, input?: HTMLElement) {
    const scroller = card.closest<HTMLElement>(".markdown-preview-view, .cm-scroller");
    const state = this.state(file);
    let changed = false;
    let position: ChatPosition | undefined;
    try {
      await this.updateExcerpt(file, id, excerpt => {
        const updated = transform(excerpt);
        const chat = JSON.stringify([updated.messages, updated.colors]);
        if (chat === JSON.stringify([excerpt.messages, excerpt.colors])) return excerpt;
        changed = true;
        if (scroller?.contains(card) && card.getClientRects().length) {
          const viewport = scroller.getBoundingClientRect();
          const composer = input?.getBoundingClientRect();
          const composerTop = composer && composer.top < viewport.bottom && composer.bottom > viewport.top ? composer.top : undefined;
          position = { scroller, previous: card, cardTop: card.getBoundingClientRect().top, composerTop, chat };
          state.chatPositions.set(id, position);
        }
        return updated;
      }, { preserveScroll: true });
    } catch (error) {
      if (state.chatPositions.get(id) === position) state.chatPositions.delete(id);
      throw error;
    }
    return changed;
  }

  private observeChatPosition(state: NoteState, excerpt: Excerpt, card: HTMLElement, input: HTMLElement) {
    const position = state.chatPositions.get(excerpt.id);
    if (!position || position.previous === card || JSON.stringify([excerpt.messages, excerpt.colors]) !== position.chat) return;
    const restore = () => {
      if (state.chatPositions.get(excerpt.id) !== position) return true;
      if (!position.scroller.contains(card) || !card.getClientRects().length) return false;
      state.chatPositions.delete(excerpt.id);
      const delta = position.composerTop !== undefined && input.getClientRects().length
        ? input.getBoundingClientRect().top - position.composerTop
        : card.getBoundingClientRect().top - position.cardTop;
      if (Math.abs(delta) >= 1) position.scroller.scrollTo({ top: position.scroller.scrollTop + delta, behavior: "instant" });
      return true;
    };
    if (restore()) return;
    const observer = new MutationObserver(() => { if (restore()) observer.disconnect(); });
    observer.observe(position.scroller, { childList: true, subtree: true });
    return () => observer.disconnect();
  }

  private async moveBy(file: TFile, id: string, direction: -1 | 1) {
    await this.mutate(file, text => {
      const state = this.state(file);
      const visible = scanNote(text).blocks.filter(block => block.excerpt.id === state.revealed || matchesExcerpt(block.excerpt, state.search, state.filters.type));
      const index = visible.findIndex(block => block.excerpt.id === id);
      const target = index >= 0 ? visible[index + direction] : undefined;
      return target ? moveBlock(text, id, target.excerpt.id, direction === 1) : text;
    });
  }
}
