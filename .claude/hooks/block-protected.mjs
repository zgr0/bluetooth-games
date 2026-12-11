#!/usr/bin/env node
/**
 * PreToolUse hook — blocks edits to hand-verified native Bluetooth code.
 *
 * CLAUDE.md asks the agent to propose diffs for native/ rather than editing it.
 * CLAUDE.md is context the agent tries to follow; this hook executes regardless.
 *
 * Covers Edit/Write/NotebookEdit by file path, and Bash/PowerShell by command
 * inspection — without the shell arms, `sed -i` or `Set-Content` is an open
 * back door through the front wall. Paths are normalized to '/' first so the
 * guard also holds on Windows.
 *
 * Install: .claude/hooks/block-protected.mjs  (chmod +x)
 */

import { readFileSync } from 'node:fs';
import { relative, isAbsolute } from 'node:path';

// Windows paths arrive with backslashes; every regex below assumes '/'.
const slash = (s) => s.replace(/\\/g, '/');

// Matched against the path relative to the project root, so node_modules/**/native/
// and similar third-party folders are not caught.
const PROTECTED_REL = [
  /^native(\/|$)/i,
  /^android\/(.*\/)?bluetooth(\/|$)/i,
  /(^|\/)AndroidManifest\.xml$/i,
];

// Shell commands can't be resolved to one path, so match loosely anywhere.
const PROTECTED_CMD = [
  /(^|[\s'"=/])native([/\s'"]|$)/i,
  /android\/(\S*\/)?bluetooth\b/i,
  /AndroidManifest\.xml/i,
];

const PROJECT = slash(process.env.CLAUDE_PROJECT_DIR || process.cwd());

function relToProject(p) {
  if (!p) return '';
  const abs = isAbsolute(p) ? p : `${PROJECT}/${p}`;
  return slash(relative(PROJECT, abs));
}

const REASON =
  'This path is hand-verified native Bluetooth code that no test covers, and ' +
  'this machine cannot verify radio behaviour. Propose the change as a diff in ' +
  'your reply with the reasoning, and it will be applied by hand after review. ' +
  'See CLAUDE.md → Working rules.';

function deny(reason) {
  process.stdout.write(
    JSON.stringify({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'deny',
        permissionDecisionReason: reason,
      },
    })
  );
  process.exit(0);
}

let input = {};
try {
  input = JSON.parse(readFileSync(0, 'utf8') || '{}');
} catch {
  // Malformed payload: fail open rather than wedging the session.
  process.exit(0);
}

const tool = input.tool_name || '';
const args = input.tool_input || {};

// --- file-path tools -------------------------------------------------------
if (/^(Edit|Write|NotebookEdit|MultiEdit)$/.test(tool)) {
  const path = args.file_path || args.notebook_path || '';
  const rel = relToProject(path);
  if (PROTECTED_REL.some((re) => re.test(rel))) {
    deny(`Blocked edit to protected path: ${path}\n\n${REASON}`);
  }
}

// --- shells ----------------------------------------------------------------
// Only inspect commands that could actually write. Reading native/ is fine,
// and the agent needs to read it to propose a sensible diff.
const SHELL_WRITERS = {
  Bash: /\b(sed\s+-i|perl\s+-[a-z]*i|tee|mv|cp|rm|mkdir|touch|truncate|install|patch|git\s+(checkout|apply|restore|rm|mv))\b|>>?\s*\S/,
  // Cmdlets anywhere; short aliases only in command position, so `README.md`
  // or `-cp` in an argument doesn't read as a write.
  PowerShell:
    /\b(Set-Content|Add-Content|Out-File|Remove-Item|Move-Item|Copy-Item|New-Item|Rename-Item|Clear-Content|git\s+(checkout|apply|restore|rm|mv))\b|(^|[;|&({]\s*)(sc|ac|ni|rm|rmdir|del|erase|mv|move|cp|copy|ren|mkdir|md)\s|>>?\s*\S|\[System\.IO\.File\]::(Write|Append|Delete|Move|Copy)/i,
};

if (tool in SHELL_WRITERS) {
  const cmd = slash(args.command || '');
  if (SHELL_WRITERS[tool].test(cmd) && PROTECTED_CMD.some((re) => re.test(cmd))) {
    deny(
      `Blocked shell command that writes to a protected path.\n\n` +
        `Command: ${args.command}\n\n${REASON}`
    );
  }
}

process.exit(0);
