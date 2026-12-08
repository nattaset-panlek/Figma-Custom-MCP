#!/usr/bin/env node
// EXAMPLE ONLY. Shows the pattern "tokens from config -> steps file -> figma-batch".
// It writes a steps file that builds one simple card (title, body, button) with build_tree,
// describes it, lints the layer structure and stores a snapshot for diff_since later.
//
// Usage:
//   node examples/build-card.example.mjs [tokens.json] [content.json] > .work/card.steps.json
//   node scripts/figma-batch.mjs .work/card.steps.json --label "example card"
//
// Swap the tokens file for your own design system; swap the content for your own copy.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const tokens = JSON.parse(fs.readFileSync(process.argv[2] || path.join(here, "tokens.example.json"), "utf8"));
const content = process.argv[3]
  ? JSON.parse(fs.readFileSync(process.argv[3], "utf8"))
  : { title: "Card title", body: "One or two lines of supporting text.", button: "Continue" };

const rgb = (hex) => {
  const h = hex.replace("#", "");
  return { r: parseInt(h.slice(0, 2), 16) / 255, g: parseInt(h.slice(2, 4), 16) / 255, b: parseInt(h.slice(4, 6), 16) / 255, a: 1 };
};
const solid = (hex) => [{ type: "solid", ...rgb(hex) }];

const { color: c, space: s, radius: r, size: z, font } = tokens;
const W = 360, pad = s.pad;
const titleH = Math.round(z.title * 1.3), bodyH = Math.round(z.body * 1.5) * 2, btnH = 44;
const yTitle = pad, yBody = yTitle + titleH + s.gap, yBtn = yBody + bodyH + s.gap * 2;
const H = yBtn + btnH + pad;

const tree = {
  name: "card", x: 0, y: 0, w: W, h: H, fills: solid(c.surface), radius: r.card, clip: true,
  stroke: { ...rgb(c.border), w: 1, align: "INSIDE" },
  children: [
    { name: "title", text: content.title, font, weight: 700, size: z.title, color: rgb(c.text), x: pad, y: yTitle, w: W - pad * 2, h: titleH, align: "LEFT" },
    { name: "body", text: content.body, font, weight: 400, size: z.body, color: rgb(c.muted), x: pad, y: yBody, w: W - pad * 2, h: bodyH, align: "LEFT", lines: 2 },
    {
      name: "button", x: pad, y: yBtn, w: W - pad * 2, h: btnH, fills: solid(c.accent), radius: r.button,
      children: [{ name: "label", text: content.button, font, weight: 600, size: z.button, color: rgb(c.onAccent), x: 0, y: 0, w: W - pad * 2, h: btnH, align: "CENTER" }],
    },
  ],
};

const steps = [
  { as: "card", cmd: "build_tree", params: { tree, x: 0, y: 0 } },
  { cmd: "describe", params: { nodeId: "@card", depth: 3 } },
  { cmd: "lint_structure", params: { nodeId: "@card" } },
  { cmd: "snapshot", params: { nodeId: "@card" } },
];
process.stdout.write(JSON.stringify(steps, null, 2) + "\n");
