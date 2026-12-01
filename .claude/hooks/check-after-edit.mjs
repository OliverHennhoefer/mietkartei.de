#!/usr/bin/env node
// PostToolUse hook: after an edit to a fragile area, run the few unit tests that guard it and
// hand the first failure back to the agent while it is still working on the change.
//
// Areas:
// - export and restore: a schema or export change that breaks the round trip of export.json, the
//   upgrade of older exports or .github/EXPORT_FORMAT.md
// - statement: the Nebenkostenabrechnung math in the domain modules
//
// Exits 0 in every case. A failure is reported as {"decision":"block","reason":…}, which Claude
// Code passes to the agent; the edit itself has already happened.

import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

const AREAS = [
  {
    name: "export and restore round trip",
    files: [
      /^app\/src\/lib\/server\/db\/schema\.ts$/,
      /^app\/drizzle\/\d{4}_[^/]+\.sql$/,
      /^app\/src\/lib\/server\/(export|export-csv|export-upgrades|restore)(\.spec)?\.ts$/,
    ],
    specs: [
      "src/lib/server/export.spec.ts",
      "src/lib/server/restore.spec.ts",
      "src/lib/server/export-upgrades.spec.ts",
      "src/lib/server/export-format.spec.ts",
    ],
    hint:
      "After a schema change, EXPORT_FORMAT.md is regenerated with " +
      "`UPDATE_EXPORT_FORMAT=1 npx vitest run src/lib/server/export-format.spec.ts` in app/. " +
      "A migration that changes data needs an entry in exportUpgrades (.github/MIGRATIONS.md). " +
      '"no such column" or "has no column named" usually means schema.ts changed without `npm run db:generate`.',
  },
  {
    name: "migrations keep existing data",
    files: [/^app\/src\/lib\/server\/db\/schema\.ts$/, /^app\/drizzle\//],
    specs: ["src/lib/server/db/migrations.spec.ts"],
    hint: "See .github/MIGRATIONS.md, rules 2 to 5.",
  },
  {
    name: "statement",
    files: [
      /^app\/src\/lib\/domain\/(statement|statement-letter|operating-costs|charges|consumption|co2)(\.spec)?\.ts$/,
    ],
    specs: [
      "src/lib/domain/statement.spec.ts",
      "src/lib/domain/operating-costs.spec.ts",
    ],
    hint: "",
  },
];

const MAX_LINES = 60;

const input = JSON.parse(readFileSync(0, "utf8") || "{}");
const root = process.env.CLAUDE_PROJECT_DIR || input.cwd || process.cwd();
const filePath = input.tool_input?.file_path;
if (!filePath) process.exit(0);
const file = relative(root, filePath).split("\\").join("/");

const areas = AREAS.filter((area) =>
  area.files.some((pattern) => pattern.test(file)),
);
if (areas.length === 0) process.exit(0);

const app = join(root, "app");
const vitest = join(app, "node_modules", ".bin", "vitest");
if (!existsSync(vitest) && process.env.CLAUDE_CODE_REMOTE === "true") {
  // A fresh cloud container has no node_modules. Install them on the first guarded edit (about
  // 12 seconds, once), so threads that never touch these files pay nothing.
  spawnSync("npm", ["ci", "--no-audit", "--no-fund", "--loglevel=error"], {
    cwd: app,
    stdio: "ignore",
  });
}
if (!existsSync(vitest)) {
  respond({
    hookSpecificOutput: {
      hookEventName: "PostToolUse",
      additionalContext: `${file} is guarded by fast tests (${areas.map((a) => a.name).join(", ")}), but app/node_modules is missing. Run \`npm ci\` in app/ to enable them.`,
    },
  });
  process.exit(0);
}

// The edited spec runs too, when it is not one of the area's specs anyway.
const specs = new Set(areas.flatMap((area) => area.specs));
const own = file.replace(/^app\//, "").replace(/(?<!\.spec)\.ts$/, ".spec.ts");
if (own.endsWith(".spec.ts") && existsSync(join(app, own))) specs.add(own);

const started = Date.now();
const run = spawnSync(vitest, ["run", "--project", "server", ...specs], {
  cwd: app,
  encoding: "utf8",
  env: { ...process.env, FORCE_COLOR: "0", NO_COLOR: "1", CI: "1" },
  maxBuffer: 64 * 1024 * 1024,
});
const seconds = ((Date.now() - started) / 1000).toFixed(1);
if (run.status === 0) process.exit(0);

const output = `${run.stdout}\n${run.stderr}`;
const lines = output
  .split("\n")
  .filter((line) => !/Proxy environment variables|^\s*$/.test(line));
// Vitest prints the failures after a "Failed Tests" divider; fall back to the tail.
const start = lines.findIndex((line) => /Failed Tests|FAIL /.test(line));
const excerpt = (
  start >= 0 ? lines.slice(start) : lines.slice(-MAX_LINES)
).slice(0, MAX_LINES);
const command = `cd app && npx vitest run ${[...specs].join(" ")}`;
const hints = areas.map((area) => area.hint).filter(Boolean);

respond({
  decision: "block",
  reason: [
    `Your edit to ${file} broke a guard test (${areas.map((a) => a.name).join(", ")}; ${seconds}s).`,
    `Command: ${command}`,
    "",
    ...excerpt,
    "",
    ...hints,
    "If you are in the middle of a change across several files, finish it first; this check runs again after the next edit to these files.",
  ].join("\n"),
});

function respond(json) {
  process.stdout.write(JSON.stringify(json));
}
