# Excerpt Notes

Save passages, dialogue, and AI chats with source details, tags, and personal comments.

1. Download `main.js`, `manifest.json`, and `styles.css` from the [latest GitHub release](https://github.com/enikeevtg/excerpt-notes/releases/latest). Copy them to `<vault>/.obsidian/plugins/excerpt-notes/` and enable the plugin in Obsidian.
2. Run **Excerpt Notes: Add new note** from the command palette or choose **Add excerpt note** from a Markdown note's context menu.
3. Search a collection with its toolbar, or run **Excerpt Notes: Search note** to search the vault. Use `#tag` to filter by a tag.

Choose the source and format to create a card. Expand a plain-text card to type directly in it, or use the chat composer to send and edit messages. Plain text and My thoughts save when you leave the card.

Use either chevron or double-click the header to expand or collapse a card. The header pencil opens card metadata. Drag the handle to move a card within the Markdown note, or use the copy button and paste the card into another note's editor.

Use **Copy properties** in the card settings to copy its metadata and characters. Use **Paste properties** in another card's settings, or paste on a blank line in a Markdown editor to create an empty card with those properties.

Switch between Plain text and Chat in the metadata form. A chat turn in plain text looks like `– Hello [@me]`. Turns without a name alternate between `@my_friend` and `@me`.

The **Search note** command reads Markdown files across the vault to find excerpts. Search runs locally. The card and property copy buttons write to the system clipboard. The plugin reads clipboard text when you paste or click **Paste properties**.

Build from source with `npm ci && npm run build`.

Push a Git tag that matches the version in `manifest.json` to build and publish a GitHub release. GitHub Actions attests `main.js` and `styles.css` before publishing them with `manifest.json`.

Excerpt Notes is available under the [MIT License](LICENSE).
