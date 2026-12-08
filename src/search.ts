import { App, Notice, SuggestModal, type TFile } from "obsidian";
import { BLOCK_LANGUAGE, matchesExcerpt, parseSearch, scanNote, sourceLocation, type Excerpt } from "./model";

export const SEARCH_PLACEHOLDER = "Search text, source, or #tag";

export interface SearchResult {
  file: TFile;
  excerpt: Excerpt;
}

export class ExcerptSearch extends SuggestModal<SearchResult> {
  private results?: Promise<SearchResult[]>;
  private closed = false;

  constructor(app: App, private readonly drafts: ReadonlyMap<TFile, string>,
    private readonly openResult: (result: SearchResult) => void) {
    super(app);
    this.setPlaceholder("Search all notes by text, source, or #tag");
    this.inputEl.setAttribute("aria-label", "Search excerpts in this vault");
    this.emptyStateText = "No matching excerpts.";
    this.limit = 100;
  }

  onClose() {
    this.closed = true;
    super.onClose();
  }

  async getSuggestions(query: string) {
    const criteria = parseSearch(query);
    this.results ??= this.load();
    const results = await this.results;
    if (this.closed || query !== this.inputEl.value) return [];
    return results.filter(({ file, excerpt }) => matchesExcerpt(excerpt, criteria, "", file.path)).slice(0, this.limit);
  }

  renderSuggestion({ file, excerpt }: SearchResult, el: HTMLElement) {
    const title = excerpt.source.title || excerpt.source.source || "Untitled note";
    el.createDiv({ cls: "suggestion-title", text: title });
    const details = [file.path, sourceLocation(excerpt.source), ...excerpt.tags.map(tag => `#${tag}`)].filter(Boolean);
    el.createDiv({ cls: "suggestion-note excerpt-search-details", text: details.join(" · ") });
    const snippet = excerpt.mode === "text" ? excerpt.text : excerpt.messages.map(message => message.text).join(" ");
    el.createDiv({ cls: "suggestion-note excerpt-search-snippet", text: snippet.trim().replace(/\s+/g, " ").slice(0, 180) });
  }

  onChooseSuggestion(item: SearchResult) {
    this.openResult(item);
  }

  private async load(): Promise<SearchResult[]> {
    const files = this.app.vault.getMarkdownFiles();
    const results: SearchResult[] = [];
    let unreadable = 0;
    for (let start = 0; start < files.length && !this.closed; start += 16) {
      const blocks = await Promise.all(files.slice(start, start + 16).map(async file => {
        try {
          const content = this.drafts.get(file) ?? await this.app.vault.cachedRead(file);
          return content.includes(BLOCK_LANGUAGE) ? scanNote(content).blocks.map(({ excerpt }) => ({ file, excerpt })) : [];
        } catch {
          unreadable++;
          return [];
        }
      }));
      for (const entries of blocks) results.push(...entries);
    }
    if (!this.closed && unreadable) new Notice(`${unreadable} Markdown file(s) could not be searched.`);
    return results;
  }
}
