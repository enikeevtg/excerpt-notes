import { parseYaml, stringifyYaml } from "obsidian";

export const COLLECTION_MARKER = "<!-- excerpt-notes -->";
export const BLOCK_LANGUAGE = "excerpt-note";
export const PROPERTIES_MARKER = "<!-- excerpt-note-properties -->";

export const AI_CHAT = "AI chat";
export const SELF = "@me";
const FRIEND = "@my_friend";
const DEFAULT_COLORS = ["#4c6a9c", "#519c4c", "#34776b", "#9a6447", "#876838", "#67718e"];
export const SOURCE_TYPES = ["Book", "TV show", "Film", "Real life", AI_CHAT, "Other"] as const;
export type SourceType = typeof SOURCE_TYPES[number];
export type SourceField = "title" | "author" | "part" | "chapter" | "page" | "season" | "episode" | "timestamp" | "source";

export const SOURCE_FIELDS: Record<SourceType, readonly Exclude<SourceField, "page">[]> = {
  Book: ["title", "author", "part", "chapter"],
  "TV show": ["title", "season", "episode", "timestamp"],
  Film: ["title", "timestamp"],
  "Real life": ["source"],
  [AI_CHAT]: ["title", "source"],
  Other: ["source"],
};

export const FIELD_LABELS: Record<Exclude<SourceField, "page">, string> = {
  title: "Title",
  author: "Author",
  part: "Part",
  chapter: "Chapter",
  season: "Season",
  episode: "Episode",
  timestamp: "Timestamp",
  source: "Source",
};

export const MESSAGE_STYLES = ["bold", "italic", "underline"] as const;
export type MessageStyle = typeof MESSAGE_STYLES[number];

export interface MessageFormat {
  from: number;
  to: number;
  styles: MessageStyle[];
}

export interface MessageContent {
  text: string;
  formats?: MessageFormat[];
}

export interface Message extends MessageContent {
  id: string;
  kind: "line" | "comment";
  speaker: string;
}

export interface ChatSubmission extends MessageContent {
  speaker: string;
  color: string;
  selected?: string;
  editing?: Message;
}

export interface Excerpt {
  id: string;
  mode: "text" | "dialogue";
  type: SourceType | "";
  source: Partial<Record<SourceField, string>>;
  tags: string[];
  comment: string;
  text: string;
  messages: Message[];
  colors: Record<string, string>;
}

export type ExcerptMetadata = Pick<Excerpt, "type" | "source" | "mode" | "tags">;
export type ExcerptProperties = ExcerptMetadata & Pick<Excerpt, "colors">;

export function excerptMetadata({ type, source, mode, tags }: ExcerptMetadata): ExcerptMetadata {
  return { type, source, mode, tags };
}

export interface Filters {
  type: SourceType | "";
  tags: string[];
}

export interface SearchQuery {
  words: string[];
  tags: string[];
}

export interface NotePosition {
  text: string;
  offset: number;
}

interface Range {
  start: number;
  end: number;
}

export interface ExcerptBlock extends Range {
  excerpt: Excerpt;
}

export interface Note {
  frontmatterEnd: number;
  marker?: Range;
  hasExcerptBlocks: boolean;
  fences: (Range & { closed: boolean })[];
  blocks: ExcerptBlock[];
}

export function newExcerpt(): Excerpt {
  return {
    id: crypto.randomUUID(),
    mode: "text",
    type: "",
    source: {},
    tags: [],
    comment: "",
    text: "",
    messages: [],
    colors: {},
  };
}

export function tagList(tags: string[]): string[] {
  return [...new Set(tags
    .map(tag => tag.trim().replace(/^#+/, "").toLowerCase())
    .filter(tag => /^[\p{L}\p{M}\p{N}_/-]+$/u.test(tag) && /[^\p{N}/-]/u.test(tag)))];
}

export function isSourceType(value: unknown): value is SourceType {
  return SOURCE_TYPES.some(type => type === value);
}

export function normalizeSpeaker(value: string): string {
  const name = value.trim().replace(/^@+/, "").replace(/[\r\n]+/g, " ").trim();
  if (!name) return "";
  return name.toLowerCase() === "me" ? SELF : `@${name}`;
}

function messageKind(speaker: string): Message["kind"] {
  return speaker === SELF ? "comment" : "line";
}

export function defaultSpeakerColor(index: number): string {
  return DEFAULT_COLORS[index % DEFAULT_COLORS.length];
}

export function chatSpeakers(excerpt: Excerpt) {
  const speakers = new Map<string, string>([[SELF, excerpt.colors[SELF] ?? "#6d5aa8"]]);
  const names = new Set([...excerpt.messages.map(message => message.speaker), ...Object.keys(excerpt.colors)]);
  for (const name of names) {
    if (speakers.has(name)) continue;
    speakers.set(name, excerpt.colors[name] ?? defaultSpeakerColor(speakers.size - 1));
  }
  return speakers;
}

function findCurrentMessage(excerpt: Excerpt, before: Message) {
  const current = excerpt.messages.find(message => message.id === before.id);
  if (!current || current.speaker !== before.speaker || current.text !== before.text
    || JSON.stringify(current.formats) !== JSON.stringify(before.formats)) {
    throw new Error("This message changed. Open the message again.");
  }
  return current;
}

export function deleteChatMessage(excerpt: Excerpt, before: Message): Excerpt {
  if (excerpt.mode !== "dialogue") throw new Error("This card no longer uses the chat format.");
  const message = findCurrentMessage(excerpt, before);
  return { ...excerpt, colors: Object.fromEntries(chatSpeakers(excerpt)), messages: excerpt.messages.filter(item => item !== message) };
}

export function submitChat(excerpt: Excerpt, submission: ChatSubmission): Excerpt {
  if (excerpt.mode !== "dialogue") throw new Error("This card no longer uses the chat format.");
  const { speaker, selected, editing, text, formats, color } = submission;
  const speakers = chatSpeakers(excerpt);
  if (selected && !speakers.has(selected)) throw new Error("This character changed. Select the character again.");
  if (editing) findCurrentMessage(excerpt, editing);
  const rename = selected && selected !== SELF && selected !== speaker && !speakers.has(speaker) ? selected : undefined;
  const next: Message = {
    id: editing?.id ?? crypto.randomUUID(),
    kind: messageKind(speaker),
    speaker,
    text,
    ...(formats?.length ? { formats } : {}),
  };
  const messages = excerpt.messages.map(message => {
    if (message.id === editing?.id) return next;
    return message.speaker === rename ? { ...message, speaker } : message;
  });
  if (!editing) messages.push(next);
  if (rename) speakers.delete(rename);
  speakers.set(speaker, color);
  return { ...excerpt, messages, colors: Object.fromEntries(speakers) };
}

const CHAT_ROLE = /^(?:\*\*)?(User|You(?: said)?|Пользователь|Вы(?: сказали)?|Assistant|ChatGPT(?: said)?|Ассистент)(?:\*\*)?[ \t]*:(?:\*\*)?[ \t]*(.*)$/iu;
const USER_ROLE = /^(?:User|You(?: said)?|Пользователь|Вы(?: сказали)?)$/iu;
const CODE_FENCE = /^ {0,3}(`{3,}|~{3,})/;

function readLegacyAiTranscript(transcript: string): Message[] {
  if (!transcript.split(/\r?\n/).some(line => CHAT_ROLE.test(line))) return [];
  const messages: Message[] = [];
  let speaker = "@Assistant";
  let lines: string[] = [];
  let fence: string | undefined;
  const add = () => {
    const text = lines.join("\n").trim();
    if (text) messages.push({
      id: crypto.randomUUID(),
      kind: messageKind(speaker),
      speaker,
      text,
    });
  };
  for (const line of transcript.split(/\r?\n/)) {
    const marker = CODE_FENCE.exec(line)?.[1];
    if (fence) {
      lines.push(line);
      if (marker && marker[0] === fence[0] && marker.length >= fence.length && line.trim() === marker) fence = undefined;
      continue;
    }
    if (marker) {
      fence = marker;
      lines.push(line);
      continue;
    }
    const role = CHAT_ROLE.exec(line);
    if (!role) {
      lines.push(line.startsWith("\\") && CHAT_ROLE.test(line.slice(1)) ? line.slice(1) : line);
      continue;
    }
    add();
    speaker = USER_ROLE.test(role[1]) ? SELF : "@Assistant";
    lines = [role[2]];
    fence = CODE_FENCE.exec(role[2])?.[1];
  }
  add();
  return messages;
}

function writeChatTranscript(messages: Message[]): string {
  return messages.map(message => {
    const text = message.text.replace(/\r?\n/g, "\n  ");
    const name = message.speaker.replace(/[\\[\]]/g, "\\$&");
    return `– ${text} [${name}]`;
  }).join("\n");
}

function readChatTranscript(transcript: string): Message[] {
  const messages: Message[] = [];
  let lines: string[] | undefined;
  const add = () => {
    if (!lines) return;
    while (lines.at(-1) === "") lines.pop();
    const turn = lines.join("\n");
    const ending = /[ \t]\[((?:\\.|[^[\]\\\r\n])+)\][ \t]*$/.exec(turn);
    const name = ending && normalizeSpeaker(ending[1].replace(/\\([\\[\]])/g, "$1"));
    const text = ending && name ? turn.slice(0, ending.index) : turn;
    if (!text.trim()) return;
    const speaker = name || (messages.at(-1)?.speaker === SELF || !messages.length ? FRIEND : SELF);
    messages.push({ id: crypto.randomUUID(), kind: messageKind(speaker), speaker, text });
  };
  for (const line of transcript.split(/\r?\n/)) {
    if (line.startsWith("–")) {
      add();
      lines = [line.replace(/^–[ \t]?/, "")];
    } else {
      lines?.push(line.replace(/^ {2}/, ""));
    }
  }
  add();
  return messages;
}

export function convertChatFormat(excerpt: Excerpt): Excerpt {
  if (excerpt.mode === "text") {
    const text = excerpt.messages.length || readChatTranscript(excerpt.text).length ? writeChatTranscript(excerpt.messages) : excerpt.text;
    return { ...excerpt, text };
  }
  const parsed = readChatTranscript(excerpt.text);
  const messages = parsed.length ? parsed : excerpt.type === AI_CHAT && !excerpt.messages.length
    ? readLegacyAiTranscript(excerpt.text) : [];
  if (!messages.length) return excerpt;
  const key = (message: Message) => JSON.stringify([message.speaker, message.text]);
  const previous = new Map<string, Message[]>();
  for (const message of excerpt.messages) {
    const matched = previous.get(key(message)) ?? [];
    matched.push(message);
    previous.set(key(message), matched);
  }
  return { ...excerpt, messages: messages.map(message => previous.get(key(message))?.shift() ?? message) };
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : {};
}

function asText(value: unknown): string {
  return typeof value === "string" ? value : typeof value === "number" ? String(value) : "";
}

function readMessageFormats(value: unknown, length: number): MessageFormat[] {
  if (!Array.isArray(value)) return [];
  const formats: MessageFormat[] = [];
  let end = 0;
  for (const item of value) {
    const { from, to, styles } = asRecord(item);
    if (typeof from !== "number" || typeof to !== "number" || !Number.isInteger(from) || !Number.isInteger(to)
      || from < end || to <= from || to > length || !Array.isArray(styles)) continue;
    const marks = MESSAGE_STYLES.filter(style => styles.includes(style));
    if (!marks.length) continue;
    formats.push({ from, to, styles: marks });
    end = to;
  }
  return formats;
}

export function readExcerpt(raw: string): Excerpt | undefined {
  let value: Record<string, unknown>;
  try {
    value = asRecord(parseYaml(raw));
  } catch {
    return;
  }
  if (typeof value.id !== "string" || !value.id || (value.mode !== "text" && value.mode !== "dialogue")) return;
  const type = isSourceType(value.type) ? value.type : "";
  const source = asRecord(value.source);
  const fields: readonly SourceField[] = type === "Book" ? [...SOURCE_FIELDS.Book, "page"] : type ? SOURCE_FIELDS[type] : [];
  const messages = Array.isArray(value.messages) ? value.messages.flatMap((item: unknown) => {
    const message = asRecord(item);
    if (typeof message.id !== "string" || (message.kind !== "line" && message.kind !== "comment")) return [];
    const speaker = normalizeSpeaker(asText(message.speaker)) || (message.kind === "comment" ? SELF : FRIEND);
    const text = asText(message.text);
    const formats = readMessageFormats(message.formats, text.length);
    return [{ id: message.id, kind: messageKind(speaker), speaker, text, ...(formats.length ? { formats } : {}) } satisfies Message];
  }) : [];
  const colors = Object.fromEntries(Object.entries(asRecord(value.colors)).flatMap(([name, color]) => {
    const speaker = normalizeSpeaker(name);
    return speaker && typeof color === "string" && /^#[\da-f]{6}$/i.test(color) ? [[speaker, color]] : [];
  }));
  return {
    id: value.id,
    mode: value.mode,
    type,
    source: Object.fromEntries(fields.flatMap(field => {
      const text = asText(source[field]);
      return text ? [[field, text]] : [];
    })),
    tags: tagList(Array.isArray(value.tags) ? value.tags.filter((tag): tag is string => typeof tag === "string") : []),
    comment: asText(value.comment),
    text: asText(value.text),
    messages,
    colors,
  };
}

export function writeExcerpt(excerpt: Excerpt): string {
  const { id, mode, type, source, tags, comment, text, messages, colors } = excerpt;
  const raw = stringifyYaml({
    id,
    mode,
    ...(type ? { type, source } : {}),
    ...(tags.length ? { tags: tags.map(tag => `#${tag}`) } : {}),
    ...(comment ? { comment } : {}),
    ...(mode === "text" || text ? { text } : {}),
    ...(mode === "dialogue" || messages.length ? { messages } : {}),
    ...(Object.keys(colors).length ? { colors } : {}),
  }).trimEnd();
  let length = 3;
  for (const match of raw.matchAll(/^ {0,3}(`{3,})[ \t]*$/gm)) length = Math.max(length, match[1].length + 1);
  const fence = "`".repeat(length);
  return `${fence}${BLOCK_LANGUAGE}\n${raw}\n${fence}`;
}

export function readStandaloneExcerpt(text: string): Excerpt | undefined {
  const raw = text.trim();
  if (!raw.startsWith("```") || !raw.includes(BLOCK_LANGUAGE)) return;
  const [block] = scanNote(raw).blocks;
  if (block?.start === 0 && block.end === raw.length) return block.excerpt;
}

export function writeExcerptProperties(excerpt: Excerpt): string {
  const blank = { ...newExcerpt(), ...excerptMetadata(excerpt), colors: Object.fromEntries(chatSpeakers(excerpt)) };
  return PROPERTIES_MARKER + "\n" + writeExcerpt(blank) + "\n";
}

export function readExcerptProperties(text: string): ExcerptProperties | undefined {
  const raw = text.trimStart();
  if (!raw.startsWith(PROPERTIES_MARKER)) return;
  const excerpt = readStandaloneExcerpt(raw.slice(PROPERTIES_MARKER.length));
  if (excerpt) return { ...excerptMetadata(excerpt), colors: excerpt.colors };
}

export function getFrontmatterEnd(text: string): number {
  const frontmatter = /^(?:\uFEFF)?---[ \t]*\r?\n[\s\S]*?^(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/m.exec(text);
  if (frontmatter?.index === 0) return frontmatter[0].length;
  return text.startsWith("\uFEFF") ? 1 : 0;
}

export function scanNote(text: string, readCards = true): Note {
  const note: Note = { frontmatterEnd: getFrontmatterEnd(text), hasExcerptBlocks: false, fences: [], blocks: [] };
  let fence: { start: number; body: number; marker: string; language: string } | undefined;
  let htmlComment = false;
  const lines = /[^\n]+(?:\n|$)|\n/g;
  lines.lastIndex = note.frontmatterEnd;
  for (let match = lines.exec(text); match; match = lines.exec(text)) {
    const start = match.index;
    const line = match[0].replace(/\r?\n$/, "");
    if (fence) {
      const closing = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(line)?.[1];
      if (!closing || closing[0] !== fence.marker[0] || closing.length < fence.marker.length) continue;
      const range = { start: fence.start, end: start + line.length };
      note.fences.push({ ...range, closed: true });
      if (fence.language === BLOCK_LANGUAGE) {
        note.hasExcerptBlocks = true;
        if (readCards) {
          const excerpt = readExcerpt(text.slice(fence.body, start));
          if (excerpt) note.blocks.push({ ...range, excerpt });
        }
      }
      fence = undefined;
      continue;
    }
    if (!htmlComment && line === COLLECTION_MARKER) {
      note.marker ??= { start, end: start + line.length };
      continue;
    }
    if (!htmlComment) {
      const opening = /^ {0,3}(`{3,}|~{3,})[ \t]*(.*)$/.exec(line);
      if (opening && (opening[1][0] === "~" || !opening[2].includes("`"))) {
        fence = { start, body: lines.lastIndex, marker: opening[1], language: opening[2].trim() };
        continue;
      }
    }
    if (htmlComment) {
      if (line.includes("-->")) htmlComment = false;
    } else if (line.trimStart().startsWith("<!--") && !line.includes("-->")) {
      htmlComment = true;
    }
  }
  if (fence) note.fences.push({ start: fence.start, end: text.length, closed: false });
  return note;
}

export function insertBlock(text: string, offset: number, block: string): string {
  const newline = text.includes("\r\n") ? "\r\n" : "\n";
  const before = text.slice(0, offset);
  const after = text.slice(offset);
  const leading = !before || before === "\uFEFF" || /\r?\n[ \t]*\r?\n$/.test(before)
    ? "" : before.endsWith("\n") ? newline : newline.repeat(2);
  const trailing = !after ? newline
    : /^(?:\r?\n)[ \t]*\r?\n/.test(after) ? ""
    : after.startsWith("\n") || after.startsWith("\r\n") ? newline : newline.repeat(2);
  return before + leading + block.replace(/\r?\n/g, newline) + trailing + after;
}

export function insertionOffset(note: Note, cursor: number | undefined): number {
  const start = note.marker?.end ?? note.frontmatterEnd;
  if (cursor === undefined) return start;
  if (cursor <= note.frontmatterEnd || (note.marker && cursor >= note.marker.start && cursor <= note.marker.end)) return start;
  const fence = note.fences.find(range => cursor > range.start && cursor <= range.end);
  return fence ? (fence.closed ? fence.end : fence.start) : cursor;
}

export function findBlock(note: Note, id: string): ExcerptBlock | undefined {
  const blocks = note.blocks.filter(block => block.excerpt.id === id);
  return blocks.length === 1 ? blocks[0] : undefined;
}

export function replaceBlock(text: string, block: ExcerptBlock, excerpt: Excerpt): string {
  const newline = text.includes("\r\n") ? "\r\n" : "\n";
  return text.slice(0, block.start) + writeExcerpt(excerpt).replace(/\r?\n/g, newline) + text.slice(block.end);
}

export function moveBlock(text: string, id: string, anchor: string, after: boolean): string {
  const note = scanNote(text);
  const from = findBlock(note, id);
  const to = findBlock(note, anchor);
  if (!from || !to || from === to) return text;
  return moveBlockToOffset(text, from, after ? to.end : to.start);
}

export function moveBlockToPosition(text: string, id: string, position: NotePosition): string {
  const note = scanNote(text);
  const block = findBlock(note, id);
  if (!block) return text;
  let offset = positionIn(text, position);
  if (text !== position.text && offset > 0 && offset < text.length && !/[\r\n]/.test(text[offset]) && text[offset - 1] !== "\n") {
    if (position.offset === position.text.length || /[\r\n]/.test(position.text[position.offset])) {
      const end = text.indexOf("\n", offset);
      offset = end === -1 ? text.length : end - (text[end - 1] === "\r" ? 1 : 0);
    } else {
      offset = text.lastIndexOf("\n", offset - 1) + 1;
    }
  }
  return moveBlockToOffset(text, block, insertionOffset(note, offset));
}

function moveBlockToOffset(text: string, block: ExcerptBlock, offset: number): string {
  const start = block.start;
  const following = /^\r?\n[ \t]*\r?\n/.exec(text.slice(block.end))?.[0] ?? "";
  const end = block.end + following.length;
  if (offset >= start && offset <= end) return text;
  const without = text.slice(0, start) + text.slice(end);
  return insertBlock(without, offset > end ? offset - (end - start) : offset, text.slice(block.start, block.end));
}

export function changeRange(before: string, after: string) {
  let start = 0;
  while (start < before.length && start < after.length && before[start] === after[start]) start++;
  let oldEnd = before.length;
  let newEnd = after.length;
  while (oldEnd > start && newEnd > start && before[oldEnd - 1] === after[newEnd - 1]) {
    oldEnd--;
    newEnd--;
  }
  return { start, oldEnd, newEnd };
}

export function positionIn(text: string, position: NotePosition): number {
  if (text === position.text) return position.offset;
  const { start, oldEnd, newEnd } = changeRange(position.text, text);
  if (position.offset >= oldEnd) return position.offset + newEnd - oldEnd;
  return position.offset > start ? newEnd : position.offset;
}

export function parseSearch(query: string): SearchQuery {
  const words: string[] = [];
  const tags: string[] = [];
  for (const token of query.toLowerCase().split(/[\s,]+/).filter(Boolean)) {
    if (token.startsWith("#")) tags.push(...tagList([token]));
    else words.push(token);
  }
  return { words, tags: [...new Set(tags)] };
}

export function matchesExcerpt(excerpt: Excerpt, { words, tags }: SearchQuery, type: Filters["type"] = "", path = ""): boolean {
  if (type && excerpt.type !== type) return false;
  if (tags.some(tag => !excerpt.tags.includes(tag))) return false;
  if (!words.length) return true;
  const body = excerpt.mode === "text" ? [excerpt.text] : excerpt.messages.flatMap(message => [message.speaker, message.text]);
  const searchable = [path, excerpt.type, ...Object.values(excerpt.source), ...body, excerpt.comment, ...excerpt.tags]
    .join("\n").toLowerCase();
  return words.every(word => searchable.includes(word));
}

export function sourceLocation(source: Excerpt["source"]): string {
  const number = (value: string) => /^\d+$/.test(value) ? value.padStart(2, "0") : value;
  return [
    source.part && `Part ${source.part}`,
    source.chapter && `Ch. ${source.chapter}`,
    source.season && `S${number(source.season)}`,
    source.episode && `E${number(source.episode)}`,
    source.timestamp,
  ].filter(Boolean).join(" · ");
}
