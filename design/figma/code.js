// @ts-check

const CARD_WIDTH = 600;
const BODY_SIZE = 16;
const BODY_LINE_HEIGHT = 24;
const PREVIEW_HEIGHT = 3 * BODY_LINE_HEIGHT;
const CONTROL_SIZE = 44;

const colors = {
  card: "#F7F7F8",
  border: "#DDDDE3",
  text: "#24242A",
  muted: "#62626E",
  button: "#FFFFFF",
  accent: "#7057BE",
};

const fonts = {
  regular: { family: "Inter", style: "Regular" },
  semibold: { family: "Inter", style: "Semi Bold" },
};

const plain = {
  title: "The Quiet Between",
  location: "Ch. 8 · p. 142",
  tags: ["#memory", "#letting-go"],
  quote: [
    "I kept the ticket long after I forgot where it had taken me.",
    "There was no date left on it, just a crease down the middle.",
    "When I held it to the light, I could almost read the station name.",
    "I put it back in the drawer and left the window open.",
  ].join("\n"),
  comment: "I like the thought that a thing can matter long after you forget why you kept it.",
};

const dialogue = {
  title: "Northbound",
  location: "S02 · E04 · 18:32",
  tags: ["#home", "#change"],
  comment: "The last line is what made me write this down.",
  messages: [
    { speaker: "Mara", text: "Do you miss the place, or who you were there?", accent: "#4C6A9C", fill: "#E6EAF1" },
    { speaker: "Me", text: "This sounds like missing a version of yourself.", accent: colors.accent, fill: "#EBE7F6", own: true },
    { speaker: "Jon", text: "I think I miss the way I paid attention.", accent: "#34776B", fill: "#E3EEEC" },
    { speaker: "Mara", text: "Maybe you can take that part with you.", accent: "#4C6A9C", fill: "#E6EAF1" },
  ],
};

/** @param {string} hex @returns {SolidPaint[]} */
function paint(hex) {
  const number = Number.parseInt(hex.slice(1), 16);
  return [{
    type: "SOLID",
    color: {
      r: ((number >> 16) & 255) / 255,
      g: ((number >> 8) & 255) / 255,
      b: (number & 255) / 255,
    },
  }];
}

/**
 * @param {FrameNode | ComponentNode} parent
 * @param {string} name
 * @param {"VERTICAL" | "HORIZONTAL"} direction
 * @param {number} gap
 */
function stack(parent, name, direction, gap = 0) {
  const frame = figma.createFrame();
  parent.appendChild(frame);
  frame.name = name;
  frame.fills = [];
  frame.clipsContent = false;
  frame.layoutMode = direction;
  frame.primaryAxisSizingMode = "AUTO";
  frame.counterAxisSizingMode = "AUTO";
  frame.itemSpacing = gap;
  return frame;
}

/**
 * @param {FrameNode | ComponentNode} parent
 * @param {string} name
 * @param {string} content
 * @param {{size?: number, lineHeight?: number, color?: string, weight?: keyof typeof fonts, fill?: boolean}} [style]
 */
function text(parent, name, content, style = {}) {
  const layer = figma.createText();
  parent.appendChild(layer);
  layer.name = name;
  layer.fontName = fonts[style.weight ?? "regular"];
  layer.fontSize = style.size ?? BODY_SIZE;
  layer.lineHeight = { unit: "PIXELS", value: style.lineHeight ?? BODY_LINE_HEIGHT };
  layer.fills = paint(style.color ?? colors.text);
  layer.textAutoResize = style.fill ? "HEIGHT" : "WIDTH_AND_HEIGHT";
  layer.characters = content;
  if (style.fill) layer.layoutSizingHorizontal = "FILL";
  return layer;
}

/** @param {FrameNode | ComponentNode} parent @param {string} name @param {number} width @param {number} height */
function frame(parent, name, width, height) {
  const node = figma.createFrame();
  parent.appendChild(node);
  node.name = name;
  node.fills = [];
  node.resize(width, height);
  return node;
}

/** @param {FrameNode} parent @param {string} name @param {string} data @param {string} color @param {boolean} filled */
function vector(parent, name, data, color, filled = false) {
  const node = figma.createVector();
  parent.appendChild(node);
  node.name = name;
  node.vectorPaths = [{ windingRule: "NONZERO", data }];
  node.fills = filled ? paint(color) : [];
  node.strokes = filled ? [] : paint(color);
  if (!filled) {
    node.strokeWeight = 1.5;
    node.strokeCap = "ROUND";
    node.strokeJoin = "ROUND";
  }
  return node;
}

/** @param {FrameNode} parent @param {"Move" | "Expand" | "Collapse" | "Edit message"} kind */
function icon(parent, kind) {
  const control = frame(parent, kind, CONTROL_SIZE, CONTROL_SIZE);
  if (kind === "Move") {
    for (let row = 0; row < 3; row++) {
      for (let column = 0; column < 2; column++) {
        const dot = figma.createEllipse();
        control.appendChild(dot);
        dot.name = "Grip dot";
        dot.resize(2, 2);
        dot.x = 18 + column * 6;
        dot.y = 15 + row * 6;
        dot.fills = paint(colors.muted);
      }
    }
    return control;
  }
  const glyph = kind === "Edit message"
    ? vector(control, "Pencil", "M 1 11 L 0 15 L 4 14 L 14 4 L 11 1 Z M 9 3 L 12 6", colors.muted)
    : vector(control, "Chevron", kind === "Expand" ? "M 0 0 L 5 5 L 10 0" : "M 0 5 L 5 0 L 10 5", colors.muted);
  glyph.x = (CONTROL_SIZE - glyph.width) / 2;
  glyph.y = (CONTROL_SIZE - glyph.height) / 2;
  return control;
}

/** @param {ComponentNode} card @param {typeof plain | typeof dialogue} sample @param {boolean} expanded */
function addHeader(card, sample, expanded) {
  const header = stack(card, "Header", "VERTICAL");
  header.layoutSizingHorizontal = "FILL";
  const row = stack(header, "Source and controls", "HORIZONTAL", 8);
  row.layoutSizingHorizontal = "FILL";
  row.counterAxisAlignItems = "CENTER";
  icon(row, "Move");
  const metadata = stack(row, "Source metadata", "HORIZONTAL", 8);
  metadata.layoutSizingHorizontal = "FILL";
  metadata.counterAxisAlignItems = "CENTER";
  metadata.layoutWrap = "WRAP";
  text(metadata, "Title", sample.title, { weight: "semibold" });
  text(metadata, "Location", sample.location, { size: 12, lineHeight: 18, color: colors.muted });
  icon(row, expanded ? "Collapse" : "Expand");

  const tags = stack(header, "Tags", "HORIZONTAL", 8);
  tags.layoutSizingHorizontal = "FILL";
  tags.paddingLeft = CONTROL_SIZE + row.itemSpacing;
  tags.paddingBottom = 8;
  tags.layoutWrap = "WRAP";
  for (const tag of sample.tags) text(tags, "Tag " + tag, tag, { size: 12, lineHeight: 18, color: colors.muted });
}

/** @param {FrameNode} transcript @param {typeof dialogue.messages[number]} message @param {boolean} expanded */
function addMessage(transcript, message, expanded) {
  const own = Boolean(message.own);
  const row = stack(transcript, "Message from " + message.speaker, "HORIZONTAL", 8);
  row.layoutSizingHorizontal = "FILL";
  row.primaryAxisAlignItems = "SPACE_BETWEEN";
  row.counterAxisAlignItems = "MIN";

  const bubbleAndTail = stack(row, "Bubble and tail", "HORIZONTAL");
  bubbleAndTail.counterAxisAlignItems = "MAX";

  if (!own) vector(bubbleAndTail, "Left tail", "M 8 0 L 8 8 L 0 8 Z", message.accent, true);
  const bubble = stack(bubbleAndTail, "Bubble", "VERTICAL", 2);
  bubble.fills = paint(message.fill);
  bubble.strokes = paint(message.accent);
  bubble.strokeAlign = "INSIDE";
  bubble.strokeLeftWeight = own ? 0 : 4;
  bubble.strokeRightWeight = own ? 4 : 0;
  bubble.strokeTopWeight = 0;
  bubble.strokeBottomWeight = 0;
  bubble.cornerRadius = 8;
  if (own) bubble.bottomRightRadius = 0;
  else bubble.bottomLeftRadius = 0;
  bubble.paddingLeft = own ? 8 : 12;
  bubble.paddingRight = own ? 12 : 8;
  bubble.paddingTop = 4;
  bubble.paddingBottom = 4;
  bubble.maxWidth = 376;
  text(bubble, "Speaker", message.speaker, { size: 12, lineHeight: 18, color: colors.muted, weight: "semibold" });
  const body = text(bubble, "Message text", message.text);
  if (body.width > 356) {
    body.textAutoResize = "HEIGHT";
    body.resize(356, body.height);
  }
  if (own) vector(bubbleAndTail, "Right tail", "M 0 0 L 8 8 L 0 8 Z", message.accent, true);

  const edit = icon(row, "Edit message");
  edit.opacity = expanded ? 1 : 0;
  if (own) row.insertChild(0, edit);
}

/** @param {ComponentNode} card @param {string} value */
function addComment(card, value) {
  const section = stack(card, "Comment and edit", "VERTICAL", 8);
  section.layoutSizingHorizontal = "FILL";
  section.paddingTop = 12;
  const divider = frame(section, "Divider", 1, 1);
  divider.fills = paint(colors.border);
  divider.layoutSizingHorizontal = "FILL";
  text(section, "Comment label", "Comment", { size: 14, lineHeight: 20, weight: "semibold" });
  text(section, "Comment text", value, { size: 14, lineHeight: 21, fill: true });
  const edit = stack(section, "Edit", "HORIZONTAL");
  edit.resize(CONTROL_SIZE, CONTROL_SIZE);
  edit.primaryAxisSizingMode = "AUTO";
  edit.counterAxisSizingMode = "FIXED";
  edit.counterAxisAlignItems = "CENTER";
  edit.paddingLeft = 14;
  edit.paddingRight = 14;
  edit.cornerRadius = 6;
  edit.fills = paint(colors.button);
  edit.strokes = paint(colors.border);
  edit.strokeAlign = "INSIDE";
  text(edit, "Edit label", "Edit", { size: 14, lineHeight: 20, weight: "semibold" });
}

/** @param {ComponentNode} card @param {boolean} isDialogue @param {boolean} expanded */
function renderCard(card, isDialogue, expanded) {
  card.name = "Format=" + (isDialogue ? "Dialogue" : "Plain text") + ", State=" + (expanded ? "Expanded" : "Collapsed");
  card.layoutMode = "VERTICAL";
  card.resize(CARD_WIDTH, 1);
  card.layoutSizingHorizontal = "FIXED";
  card.layoutSizingVertical = "HUG";
  card.paddingTop = card.paddingRight = card.paddingBottom = card.paddingLeft = 12;
  card.cornerRadius = 8;
  card.fills = paint(colors.card);
  card.strokes = paint(colors.border);
  card.strokeAlign = "INSIDE";
  const sample = isDialogue ? dialogue : plain;
  addHeader(card, sample, expanded);

  const content = stack(card, "Content", "VERTICAL");
  content.layoutSizingHorizontal = "FILL";
  if (isDialogue) {
    const transcript = stack(content, "Dialogue", "VERTICAL", 8);
    transcript.layoutSizingHorizontal = "FILL";
    transcript.paddingLeft = transcript.paddingRight = 8;
    for (const message of dialogue.messages) addMessage(transcript, message, expanded);
  } else {
    text(content, "Quote", plain.quote, { fill: true });
  }

  if (expanded) {
    addComment(card, sample.comment);
  } else {
    content.resize(CARD_WIDTH - card.paddingLeft - card.paddingRight, PREVIEW_HEIGHT);
    content.layoutSizingHorizontal = "FILL";
    content.layoutSizingVertical = "FIXED";
    content.clipsContent = true;
  }
}

async function makeMockups() {
  await Promise.all(Object.values(fonts).map(font => figma.loadFontAsync(font)));
  const page = figma.currentPage;
  const existing = page.children;
  const insertAtX = existing.length ? Math.max(...existing.map(node => node.x + node.width)) + 96 : 0;
  const insertAtY = existing.length ? Math.min(...existing.map(node => node.y)) : 0;
  const components = /** @type {ComponentNode[]} */ ([]);
  let set = /** @type {ComponentSetNode | undefined} */ (undefined);

  try {
    for (const isDialogue of [false, true]) {
      for (const expanded of [false, true]) {
        const component = figma.createComponent();
        components.push(component);
        renderCard(component, isDialogue, expanded);
      }
    }
    set = figma.combineAsVariants(components, page);
    set.name = "Excerpt card";
    set.description = "Editable Excerpt Notes cards. Format and State switch between text and dialogue and between collapsed and expanded.";
    const gap = 48;
    const inset = 24;
    const secondRow = inset + Math.max(components[0].height, components[1].height) + gap;
    components.forEach((card, index) => {
      card.x = inset + (index % 2) * (CARD_WIDTH + gap);
      card.y = index < 2 ? inset : secondRow;
    });
    set.resizeWithoutConstraints(2 * CARD_WIDTH + gap + 2 * inset, secondRow + Math.max(components[2].height, components[3].height) + inset);
    set.x = insertAtX;
    set.y = insertAtY;
    page.selection = [set];
    figma.viewport.scrollAndZoomIntoView([set]);
  } catch (error) {
    if (set) set.remove();
    else components.forEach(component => component.remove());
    throw error;
  }
}

makeMockups().then(
  () => figma.closePlugin("Created four editable Excerpt Notes card variants."),
  error => figma.closePlugin(error instanceof Error ? error.message : "Could not create the card variants."),
);
