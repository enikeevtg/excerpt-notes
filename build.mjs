import { build } from "esbuild";

await build({
  entryPoints: ["src/main.ts"],
  bundle: true,
  outfile: "main.js",
  platform: "browser",
  format: "cjs",
  target: "es2022",
  minify: true,
  external: ["obsidian", "@codemirror/state", "@codemirror/view"],
});
