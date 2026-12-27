#!/usr/bin/env node
/**
 * Obsidian Vault -> Hugo Stack Page Bundle Exporter
 * - Enforces strict publish boundary (only whitelisted contentFolders + YAML boolean publish: true + draft !== true)
 * - Maps top-level folder -> category, subfolders -> topic tags (deduplicated with frontmatter tags)
 * - Preserves AI-extracted keywords & description for SEO and site search
 * - Resolves Obsidian ![[image|width]], Markdown images, and public-only [[wikilinks]]
 * - Skips fenced code blocks and inline code spans to avoid rewriting examples
 * - Blocks missing images, ambiguous targets, private note links/embeds, path escapes, and duplicate explicit slugs
 * - Generates into a clean staging dir, diffs against current content/post, verifies Hugo build, then atomically swaps
 */

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const SITE_ROOT = path.resolve(__dirname, "..");

function parseArgs(argv) {
  const opts = {
    mode: "dry-run", // dry-run | apply | preview
    vault: null,
    outputContentDir: null,
    stateFile: null,
    skipHugoVerify: false,
    jsonReport: false,
  };
  for (let i = 2; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--apply") opts.mode = "apply";
    else if (arg === "--dry-run") opts.mode = "dry-run";
    else if (arg === "--preview") opts.mode = "preview";
    else if (arg === "--skip-hugo-verify") opts.skipHugoVerify = true;
    else if (arg === "--json") opts.jsonReport = true;
    else if (arg === "--vault" && argv[i + 1]) opts.vault = argv[++i];
    else if (arg === "--output-content" && argv[i + 1]) opts.outputContentDir = argv[++i];
    else if (arg === "--state-file" && argv[i + 1]) opts.stateFile = argv[++i];
    else throw new Error(`未知参数: ${arg}`);
  }
  return opts;
}

function loadConfig(opts) {
  const basePath = path.join(__dirname, "blog.config.json");
  const cfg = JSON.parse(fs.readFileSync(basePath, "utf8"));

  const localCfgPath = path.join(__dirname, ".local", "local-config.json");
  if (fs.existsSync(localCfgPath)) {
    const localCfg = JSON.parse(fs.readFileSync(localCfgPath, "utf8"));
    Object.assign(cfg, localCfg);
  }

  let vaultDir;
  if (opts.vault) {
    vaultDir = path.resolve(opts.vault);
  } else if (cfg.vaultAbsolutePath) {
    vaultDir = path.resolve(cfg.vaultAbsolutePath);
  } else {
    vaultDir = path.resolve(SITE_ROOT, cfg.vaultRelativePath || "../博客");
  }

  return {
    ...cfg,
    vaultDir,
    imageExtSet: new Set((cfg.imageExtensions || []).map((e) => e.toLowerCase())),
  };
}

function toPosix(p) {
  return p.split(path.sep).join("/");
}

function isSubPath(parentReal, childReal) {
  const rel = path.relative(parentReal, childReal);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

function sha256File(filePath) {
  return crypto.createHash("sha256").update(fs.readFileSync(filePath)).digest("hex");
}

function sha256Text(text) {
  return crypto.createHash("sha256").update(text, "utf8").digest("hex");
}

function formatLocalDate(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

/**
 * Lightweight, strict YAML Frontmatter Parser (supports scalars, booleans, dates, inline arrays, block lists)
 */
function extractFrontmatter(raw) {
  const text = raw.replace(/^\uFEFF/, "");
  const match = text.match(/^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/);
  if (!match) {
    // Check if there is an unclosed frontmatter block at top
    if (/^---[ \t]*\r?\n/.test(text)) {
      return { hasFrontmatter: true, parseError: "Frontmatter 缺少结束分隔符 ---", data: null, body: text, bodyStartLine: 1 };
    }
    return { hasFrontmatter: false, parseError: null, data: {}, body: text, bodyStartLine: 1 };
  }

  const yamlBlock = match[1];
  const body = text.slice(match[0].length);
  const bodyStartLine = match[0].split(/\r?\n/).length;

  try {
    const data = parseSimpleYaml(yamlBlock);
    return { hasFrontmatter: true, parseError: null, data, body, bodyStartLine };
  } catch (err) {
    return { hasFrontmatter: true, parseError: err.message, data: null, body, bodyStartLine };
  }
}

function parseYamlScalar(rawVal) {
  const val = rawVal.trim();
  if (val === "" || val === "null" || val === "~") return null;
  if (val === "true") return true;
  if (val === "false") return false;

  // Quoted string
  if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
    if (val.length < 2) throw new Error(`引号未闭合: ${val}`);
    const quote = val[0];
    const inner = val.slice(1, -1);
    if (quote === '"') {
      return inner.replace(/\\"/g, '"').replace(/\\\\/g, "\\").replace(/\\n/g, "\n");
    }
    return inner.replace(/''/g, "'");
  }
  if (val.startsWith('"') || val.startsWith("'")) {
    throw new Error(`引号未闭合: ${val}`);
  }

  // Inline array: [a, "b, c", d]
  if (val.startsWith("[")) {
    if (!val.endsWith("]")) throw new Error(`数组未闭合: ${val}`);
    const inner = val.slice(1, -1).trim();
    if (!inner) return [];
    const items = [];
    let cur = "";
    let inQuote = null;
    for (let i = 0; i < inner.length; i++) {
      const ch = inner[i];
      if (inQuote) {
        if (ch === "\\" && inQuote === '"' && i + 1 < inner.length) {
          cur += ch + inner[++i];
        } else if (ch === inQuote) {
          inQuote = null;
          cur += ch;
        } else {
          cur += ch;
        }
      } else {
        if (ch === '"' || ch === "'") {
          inQuote = ch;
          cur += ch;
        } else if (ch === ",") {
          if (cur.trim() !== "") items.push(parseYamlScalar(cur));
          cur = "";
        } else {
          cur += ch;
        }
      }
    }
    if (inQuote) throw new Error(`数组内引号未闭合: ${val}`);
    if (cur.trim() !== "") items.push(parseYamlScalar(cur));
    return items;
  }

  // Strip unquoted trailing comment (# ...)
  const cleaned = val.replace(/\s+#.*$/, "").trim();
  if (cleaned === "true") return true;
  if (cleaned === "false") return false;
  if (cleaned === "null" || cleaned === "~" || cleaned === "") return null;

  // Keep dates and numeric-looking slugs as strings, parse pure integers/floats if needed
  if (/^-?\d+(\.\d+)?$/.test(cleaned)) {
    return Number(cleaned);
  }
  return cleaned;
}

function parseSimpleYaml(block) {
  const lines = block.split(/\r?\n/);
  const result = {};
  let currentListKey = null;

  for (let idx = 0; idx < lines.length; idx++) {
    const rawLine = lines[idx];
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;

    // Block list item: "  - value"
    const listMatch = rawLine.match(/^[ \t]+-[ \t]+(.*)$/);
    if (listMatch) {
      if (!currentListKey) {
        throw new Error(`第 ${idx + 2} 行列表项缺少所属键名: ${trimmed}`);
      }
      if (!Array.isArray(result[currentListKey])) result[currentListKey] = [];
      result[currentListKey].push(parseYamlScalar(listMatch[1]));
      continue;
    }

    // Top-level key: value
    const kvMatch = rawLine.match(/^([A-Za-z0-9_\-\u4e00-\u9fff]+)[ \t]*:[ \t]*(.*)$/);
    if (!kvMatch) {
      throw new Error(`第 ${idx + 2} 行 YAML 语法无法解析: ${trimmed}`);
    }

    const key = kvMatch[1].trim();
    const rest = kvMatch[2].trim();
    if (rest === "") {
      result[key] = null;
      currentListKey = key;
    } else {
      result[key] = parseYamlScalar(rest);
      currentListKey = null;
    }
  }

  return result;
}

function normalizeStringList(val) {
  if (!val) return [];
  if (Array.isArray(val)) {
    return val
      .map((item) => (item === null || item === undefined ? "" : String(item).trim()))
      .filter(Boolean);
  }
  if (typeof val === "string") {
    return val
      .split(/[,，]/)
      .map((s) => s.trim())
      .filter(Boolean);
  }
  return [];
}

function normalizeDate(val) {
  if (!val) return null;
  const s = String(val).trim();
  if (!s) return null;
  // Accept YYYY-MM-DD or ISO-like YYYY-MM-DD HH:mm(:ss) or YYYY-MM-DDTHH:mm(:ss)(Z|+08:00)
  const m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T ](\d{1,2}):(\d{2})(?::(\d{2}))?(Z|[+-]\d{2}:?\d{2})?)?$/);
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const probe = new Date(Date.UTC(year, month - 1, day));
  if (
    probe.getUTCFullYear() !== year ||
    probe.getUTCMonth() !== month - 1 ||
    probe.getUTCDate() !== day
  ) {
    return null;
  }
  const yyyy = String(year).padStart(4, "0");
  const mm = String(month).padStart(2, "0");
  const dd = String(day).padStart(2, "0");
  if (m[4] !== undefined) {
    const hh = String(Number(m[4])).padStart(2, "0");
    const min = m[5];
    const sec = m[6] || "00";
    const tz = m[7] ? (m[7] === "Z" ? "Z" : m[7].includes(":") ? m[7] : `${m[7].slice(0, 3)}:${m[7].slice(3)}`) : "+08:00";
    return `${yyyy}-${mm}-${dd}T${hh}:${min}:${sec}${tz}`;
  }
  return `${yyyy}-${mm}-${dd}`;
}

function sanitizeSlugSegment(raw) {
  return String(raw || "")
    .trim()
    .toLowerCase()
    .replace(/[\\/:*?"<>|#%]+/g, "-")
    .replace(/[\s_]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
}

function sanitizeAssetFilename(rawName) {
  const ext = path.extname(rawName).toLowerCase();
  const base = path.basename(rawName, path.extname(rawName));
  const cleanBase = base
    .trim()
    .replace(/[\\/:*?"<>|#%?]+/g, "-")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "") || "image";
  return `${cleanBase}${ext}`;
}

function extractAutoSummary(markdownBody) {
  // Remove fenced code blocks, display math, HTML comments, images, and headings
  const cleaned = markdownBody
    .replace(/(^|\r?\n)(`{3,}|~{3,})[^\r\n]*\r?\n[\s\S]*?\r?\n\2[ \t]*(?=\r?\n|$)/g, "\n")
    .replace(/\$\$[\s\S]*?\$\$/g, " ")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/!\[\[[^\]]+\]\]/g, " ")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[\[([^|\]]+)\|([^\]]+)\]\]/g, "$2")
    .replace(/\[\[([^\]]+)\]\]/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1");

  const lines = cleaned.split(/\r?\n/);
  const proseChunks = [];
  for (const line of lines) {
    const t = line.trim();
    if (!t) {
      if (proseChunks.length > 0) break;
      continue;
    }
    if (/^#{1,6}\s/.test(t) || /^[-*_]{3,}$/.test(t) || /^\|.*\|$/.test(t)) {
      if (proseChunks.length > 0) break;
      continue;
    }
    const stripped = t
      .replace(/^>\s?/, "")
      .replace(/^[-*+]\s+/, "")
      .replace(/^\d+\.\s+/, "")
      .replace(/`([^`]+)`/g, "$1")
      .replace(/\*\*([^*]+)\*\*/g, "$1")
      .replace(/__([^_]+)__/g, "$1")
      .replace(/\*([^*]+)\*/g, "$1")
      .replace(/_([^_]+)_/g, "$1")
      .replace(/~~([^~]+)~~/g, "$1")
      .trim();
    if (stripped) proseChunks.push(stripped);
    if (proseChunks.join(" ").length >= 130) break;
  }

  const joined = proseChunks.join(" ").replace(/\s+/g, " ").trim();
  if (!joined) return "";
  if (joined.length <= 120) return joined;
  return joined.slice(0, 118).trim() + "…";
}

function yamlEscapeString(str) {
  return JSON.stringify(String(str));
}

function buildHugoFrontmatter(meta) {
  const lines = ["---"];
  lines.push(`title: ${yamlEscapeString(meta.title)}`);
  lines.push(`date: ${yamlEscapeString(meta.date)}`);
  lines.push(`slug: ${yamlEscapeString(meta.slug)}`);
  if (meta.description) {
    lines.push(`description: ${yamlEscapeString(meta.description)}`);
  }
  if (meta.image) {
    lines.push(`image: ${yamlEscapeString(meta.image)}`);
  }
  lines.push(`categories:`);
  for (const cat of meta.categories) {
    lines.push(`  - ${yamlEscapeString(cat)}`);
  }
  if (meta.tags.length > 0) {
    lines.push(`tags:`);
    for (const tag of meta.tags) {
      lines.push(`  - ${yamlEscapeString(tag)}`);
    }
  }
  if (meta.keywords.length > 0) {
    lines.push(`keywords:`);
    for (const kw of meta.keywords) {
      lines.push(`  - ${yamlEscapeString(kw)}`);
    }
  }
  lines.push(`math: true`);
  lines.push("---");
  return lines.join("\n");
}

/**
 * Scan the entire vault (excluding hidden dirs like .obsidian/.git/.trash) to build:
 * - allNotes: every .md note (for detecting private link targets & ambiguity)
 * - allImages: every image file (for resolving Obsidian ![[img]] and ambiguity)
 */
function scanVault(vaultDir, cfg) {
  const vaultReal = fs.realpathSync(vaultDir);
  const allNotes = [];
  const allImages = [];
  const excludedTopSet = new Set(cfg.excludedFolders || []);
  const allowedTopSet = new Set(cfg.contentFolders || []);

  function walk(dir) {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.name.startsWith(".")) continue; // Skip .obsidian, .trash, .git, etc.
      const fullPath = path.join(dir, entry.name);
      let realPath;
      try {
        realPath = fs.realpathSync(fullPath);
      } catch {
        continue;
      }
      if (!isSubPath(vaultReal, realPath)) {
        // Ignore or record path-escape symlinks; content checks will catch any referenced escape
        continue;
      }

      if (entry.isDirectory()) {
        walk(fullPath);
      } else if (entry.isFile()) {
        const relPosix = toPosix(path.relative(vaultReal, realPath));
        const ext = path.extname(entry.name).toLowerCase();
        const parts = relPosix.split("/");
        const topFolder = parts.length > 1 ? parts[0] : "";

        if (ext === ".md") {
          const inAllowed = allowedTopSet.has(topFolder) && !excludedTopSet.has(topFolder);
          allNotes.push({
            fullPath: realPath,
            relPosix,
            relNoExt: relPosix.slice(0, -3),
            baseName: path.basename(entry.name, path.extname(entry.name)),
            topFolder,
            subFolders: parts.length > 2 ? parts.slice(1, -1) : [],
            inAllowed,
          });
        } else if (cfg.imageExtSet.has(ext)) {
          allImages.push({
            fullPath: realPath,
            relPosix,
            fileName: entry.name,
            fileNameLower: entry.name.toLowerCase(),
            relLower: relPosix.toLowerCase(),
          });
        }
      }
    }
  }

  walk(vaultReal);
  return { vaultReal, allNotes, allImages };
}

/**
 * Resolve an image reference from a note.
 * Returns { ok: true, image } or { ok: false, reason }
 */
function resolveImageRef(refRaw, note, vaultReal, allImages, cfg) {
  let target = refRaw.trim();
  if (target.startsWith("<") && target.endsWith(">")) {
    target = target.slice(1, -1).trim();
  }
  // Remove optional query/hash for local lookup
  target = target.split("#")[0].split("?")[0];
  try {
    target = decodeURIComponent(target);
  } catch {
    // Keep original if malformed percent-encoding
  }

  // Reject absolute paths or obvious Windows drive paths
  if (path.isAbsolute(target) || /^[A-Za-z]:[\\/]/.test(target)) {
    return { ok: false, reason: `禁止引用本机绝对路径图片: ${refRaw}` };
  }

  const normalizedRel = target.replace(/\\/g, "/");
  const noteDir = path.dirname(note.fullPath);

  // 1. If target has path separator (relative or vault-relative)
  if (normalizedRel.includes("/")) {
    // Try relative to note directory first
    const candidateFromNote = path.resolve(noteDir, normalizedRel);
    if (!isSubPath(vaultReal, candidateFromNote)) {
      return { ok: false, reason: `图片路径越出写作库边界: ${refRaw}` };
    }
    if (fs.existsSync(candidateFromNote) && fs.statSync(candidateFromNote).isFile()) {
      const real = fs.realpathSync(candidateFromNote);
      if (!isSubPath(vaultReal, real)) {
        return { ok: false, reason: `图片软链接越出写作库边界: ${refRaw}` };
      }
      if (!cfg.imageExtSet.has(path.extname(real).toLowerCase())) {
        return { ok: false, reason: `非支持的图片格式: ${refRaw}` };
      }
      return { ok: true, image: { fullPath: real, relPosix: toPosix(path.relative(vaultReal, real)), fileName: path.basename(real) } };
    }

    // Try relative to vault root (Obsidian vault-relative path like 附件/图片/foo.png)
    const candidateFromVault = path.resolve(vaultReal, normalizedRel);
    if (!isSubPath(vaultReal, candidateFromVault)) {
      return { ok: false, reason: `图片路径越出写作库边界: ${refRaw}` };
    }
    if (fs.existsSync(candidateFromVault) && fs.statSync(candidateFromVault).isFile()) {
      const real = fs.realpathSync(candidateFromVault);
      if (!isSubPath(vaultReal, real)) {
        return { ok: false, reason: `图片软链接越出写作库边界: ${refRaw}` };
      }
      if (!cfg.imageExtSet.has(path.extname(real).toLowerCase())) {
        return { ok: false, reason: `非支持的图片格式: ${refRaw}` };
      }
      return { ok: true, image: { fullPath: real, relPosix: toPosix(path.relative(vaultReal, real)), fileName: path.basename(real) } };
    }

    return { ok: false, reason: `找不到引用的图片: ${refRaw}` };
  }

  // 2. Bare filename lookup (Obsidian default style: ![[Pasted image.png]])
  // Check exact match in note's own folder first
  const sameDirCandidate = path.join(noteDir, target);
  if (fs.existsSync(sameDirCandidate) && fs.statSync(sameDirCandidate).isFile()) {
    const real = fs.realpathSync(sameDirCandidate);
    if (isSubPath(vaultReal, real)) {
      return { ok: true, image: { fullPath: real, relPosix: toPosix(path.relative(vaultReal, real)), fileName: path.basename(real) } };
    }
  }

  // Search all vault images by case-insensitive filename (Windows filesystem)
  const lower = target.toLowerCase();
  const matches = allImages.filter((img) => img.fileNameLower === lower);
  if (matches.length === 0) {
    return { ok: false, reason: `找不到引用的图片: ${refRaw}` };
  }
  if (matches.length > 1) {
    const paths = matches.map((m) => m.relPosix).join(" , ");
    return { ok: false, reason: `图片同名歧义 "${refRaw}"，存在多个候选: ${paths}（请改用带目录路径）` };
  }
  return { ok: true, image: matches[0] };
}

/**
 * Resolve an Obsidian wikilink or markdown note link target.
 */
function resolveNoteLink(targetRaw, currentNote, vaultReal, allNotes, publishedByRel) {
  let raw = targetRaw.trim();
  try {
    raw = decodeURIComponent(raw);
  } catch {
    // ignore
  }
  if (path.isAbsolute(raw) || /^[A-Za-z]:[\\/]/.test(raw)) {
    return { ok: false, reason: `禁止链接本机绝对路径: ${targetRaw}` };
  }

  const hashIdx = raw.indexOf("#");
  const notePartRaw = hashIdx >= 0 ? raw.slice(0, hashIdx).trim() : raw;
  const anchorPart = hashIdx >= 0 ? raw.slice(hashIdx + 1).trim() : "";

  // Same-note heading link [[#小节]]
  if (notePartRaw === "") {
    return { ok: true, sameNote: true, anchor: anchorPart };
  }

  const normalized = notePartRaw.replace(/\\/g, "/").replace(/\.md$/i, "");

  let matches = [];
  if (normalized.includes("/")) {
    // Check relative to current note directory first
    const relResolved = path.resolve(path.dirname(currentNote.fullPath), `${normalized}.md`);
    if (!isSubPath(vaultReal, relResolved)) {
      return { ok: false, reason: `链接路径越出写作库边界: ${targetRaw}` };
    }
    const relPosix = toPosix(path.relative(vaultReal, relResolved)).toLowerCase();
    matches = allNotes.filter((n) => n.relPosix.toLowerCase() === relPosix);

    if (matches.length === 0) {
      // Check vault-relative path
      const vaultRel = `${normalized}.md`.toLowerCase();
      matches = allNotes.filter((n) => n.relPosix.toLowerCase() === vaultRel);
    }
  } else {
    const nameLower = normalized.toLowerCase();
    matches = allNotes.filter((n) => n.baseName.toLowerCase() === nameLower);
  }

  if (matches.length === 0) {
    return { ok: false, reason: `指向不存在或未公开的笔记: [[${targetRaw}]]` };
  }
  if (matches.length > 1) {
    const candidates = matches.map((m) => m.relPosix).join(" , ");
    return { ok: false, reason: `双链同名歧义 "[[${targetRaw}]]"，匹配多个笔记: ${candidates}（请补充目录前缀）` };
  }

  const targetNote = matches[0];
  const pub = publishedByRel.get(targetNote.relPosix);
  if (!pub) {
    return { ok: false, reason: `引用了未公开或草稿笔记 "${targetNote.relPosix}"，为防私密信息泄露已阻止发布` };
  }

  return { ok: true, sameNote: false, targetPost: pub, anchor: anchorPart };
}

/**
 * Transform Markdown body while skipping fenced code blocks and inline code spans.
 */
function transformMarkdownBody(body, bodyStartLine, note, ctx) {
  const lines = body.split(/\r?\n/);
  const outLines = [];
  let inFence = false;
  let fenceChar = "";
  let fenceLen = 0;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const lineNo = bodyStartLine + i;

    if (!inFence) {
      const openMatch = line.match(/^[ \t]{0,3}(`{3,}|~{3,})/);
      if (openMatch) {
        inFence = true;
        fenceChar = openMatch[1][0];
        fenceLen = openMatch[1].length;
        outLines.push(line);
        continue;
      }
      outLines.push(transformLineOutsideInlineCode(line, lineNo, note, ctx));
    } else {
      const closeRe = new RegExp(`^[ \\t]{0,3}${fenceChar}{${fenceLen},}[ \\t]*$`);
      if (closeRe.test(line)) {
        inFence = false;
        fenceChar = "";
        fenceLen = 0;
      }
      outLines.push(line);
    }
  }

  return outLines.join("\n");
}

function transformLineOutsideInlineCode(line, lineNo, note, ctx) {
  // Split line into inline-code tokens (`...`, ``...``) vs normal prose segments
  let result = "";
  let i = 0;
  let segStart = 0;

  while (i < line.length) {
    if (line[i] === "`") {
      let ticks = 0;
      while (i + ticks < line.length && line[i + ticks] === "`") ticks++;
      const closeIdx = findClosingBackticks(line, i + ticks, ticks);
      if (closeIdx !== -1) {
        // Transform prose before this inline code span
        result += transformProseSegment(line.slice(segStart, i), lineNo, note, ctx);
        // Copy inline code span verbatim
        result += line.slice(i, closeIdx + ticks);
        i = closeIdx + ticks;
        segStart = i;
        continue;
      } else {
        i += ticks;
        continue;
      }
    }
    i++;
  }

  result += transformProseSegment(line.slice(segStart), lineNo, note, ctx);
  return result;
}

function findClosingBackticks(str, from, count) {
  let idx = from;
  while (idx < str.length) {
    if (str[idx] === "`") {
      let run = 0;
      while (idx + run < str.length && str[idx + run] === "`") run++;
      if (run === count) return idx;
      idx += run;
    } else {
      idx++;
    }
  }
  return -1;
}

function slugifyHeadingAnchor(anchor) {
  return anchor
    .trim()
    .toLowerCase()
    .replace(/\s+/g, "-")
    .replace(/[!"#$%&'()*+,./:;<=>?@[\\\]^`{|}~]/g, "");
}

function transformProseSegment(segment, lineNo, note, ctx) {
  if (!segment) return segment;

  const tokens = [];
  const stash = (replacement) => {
    const id = `\uE000TOK${tokens.length}\uE001`;
    tokens.push(replacement);
    return id;
  };

  // Step 1: Obsidian embeds ![[...]]
  let out = segment.replace(/!\[\[([^\]]+)\]\]/g, (full, inner) => {
    const parts = inner.split("|").map((p) => p.trim());
    const targetRaw = parts[0];
    const ext = path.extname(targetRaw.split("#")[0]).toLowerCase();

    if (ctx.cfg.imageExtSet.has(ext)) {
      const resolved = resolveImageRef(targetRaw, note, ctx.vaultReal, ctx.allImages, ctx.cfg);
      if (!resolved.ok) {
        ctx.errors.push(`${note.relPosix}:${lineNo} -> ${resolved.reason}`);
        return full;
      }

      const relAssetPath = ctx.registerBundleImage(resolved.image);
      let width = "";
      const rawBase = path.basename(resolved.image.fileName, path.extname(resolved.image.fileName));
      let alt = /^pasted image \d+/i.test(rawBase) ? "" : rawBase;
      let caption = "";

      for (const p of parts.slice(1)) {
        const wm = p.match(/^(\d{2,4})(?:x\d{2,4})?$/);
        if (wm) {
          width = wm[1];
        } else if (p) {
          alt = p;
          caption = p;
        }
      }

      const titleParts = [];
      if (width) titleParts.push(`w=${width}`);
      if (caption) titleParts.push(caption);
      const titleSuffix = titleParts.length > 0 ? ` "${titleParts.join(" | ").replace(/"/g, '\\"')}"` : "";
      return stash(`![${alt.replace(/\]/g, "\\]")}](${relAssetPath}${titleSuffix})`);
    }

    // Non-image embed (e.g., ![[未公开笔记]] or ![[草稿]]) -> block!
    ctx.errors.push(`${note.relPosix}:${lineNo} -> 禁止嵌入非图片/笔记内容 "${full}"（为避免误发未公开或整篇嵌套笔记，请改为显式公开双链或直接写入正文）`);
    return full;
  });

  // Step 2: Obsidian wikilinks [[...]] (not preceded by !)
  out = out.replace(/(?<!!)\[\[([^\]]+)\]\]/g, (full, inner) => {
    const pipeIdx = inner.indexOf("|");
    const targetPart = (pipeIdx >= 0 ? inner.slice(0, pipeIdx) : inner).trim();
    const aliasPart = pipeIdx >= 0 ? inner.slice(pipeIdx + 1).trim() : "";

    const resolved = resolveNoteLink(targetPart, note, ctx.vaultReal, ctx.allNotes, ctx.publishedByRel);
    if (!resolved.ok) {
      ctx.errors.push(`${note.relPosix}:${lineNo} -> ${resolved.reason}`);
      return full;
    }

    if (resolved.sameNote) {
      const label = aliasPart || resolved.anchor || targetPart;
      const hash = `#${slugifyHeadingAnchor(resolved.anchor)}`;
      return stash(`[${label}](${hash})`);
    }

    const label = aliasPart || resolved.targetPost.title;
    const anchorSuffix = resolved.anchor ? `#${slugifyHeadingAnchor(resolved.anchor)}` : "";
    return stash(`[${label}]({{< relref "/post/${resolved.targetPost.slug}/index.md${anchorSuffix}" >}})`);
  });

  // Step 3: Standard Markdown images ![alt](dest "title")
  out = out.replace(/!\[([^\]]*)\]\(([^)\r\n]+)\)/g, (full, alt, inside) => {
    const parsed = parseMdLinkDestination(inside);
    if (!parsed) return full;
    const { dest, title } = parsed;
    if (/^(https?:|data:)/i.test(dest)) return full;

    const resolved = resolveImageRef(dest, note, ctx.vaultReal, ctx.allImages, ctx.cfg);
    if (!resolved.ok) {
      ctx.errors.push(`${note.relPosix}:${lineNo} -> ${resolved.reason}`);
      return full;
    }
    const relAssetPath = ctx.registerBundleImage(resolved.image);
    const titleSuffix = title ? ` "${title.replace(/"/g, '\\"')}"` : "";
    return stash(`![${alt}](${relAssetPath}${titleSuffix})`);
  });

  // Step 4: Standard Markdown links [label](dest) pointing to local .md files
  out = out.replace(/(?<!!)\[([^\]]+)\]\(([^)\r\n]+)\)/g, (full, label, inside) => {
    const parsed = parseMdLinkDestination(inside);
    if (!parsed) return full;
    const { dest } = parsed;
    if (/^(https?:|mailto:|tel:|#|\{\{<)/i.test(dest)) return full;

    const cleanDest = dest.split("#")[0].split("?")[0];
    if (cleanDest.toLowerCase().endsWith(".md")) {
      const resolved = resolveNoteLink(dest, note, ctx.vaultReal, ctx.allNotes, ctx.publishedByRel);
      if (!resolved.ok) {
        ctx.errors.push(`${note.relPosix}:${lineNo} -> ${resolved.reason}`);
        return full;
      }
      const anchorSuffix = resolved.anchor ? `#${slugifyHeadingAnchor(resolved.anchor)}` : "";
      return stash(`[${label}]({{< relref "/post/${resolved.targetPost.slug}/index.md${anchorSuffix}" >}})`);
    }
    return full;
  });

  return out.replace(/\uE000TOK(\d+)\uE001/g, (_, idx) => tokens[Number(idx)]);
}

function parseMdLinkDestination(inside) {
  const s = inside.trim();
  if (!s) return null;
  if (s.startsWith("<")) {
    const end = s.indexOf(">");
    if (end === -1) return null;
    const dest = s.slice(1, end).trim();
    const rest = s.slice(end + 1).trim();
    const titleMatch = rest.match(/^"([\s\S]*)"$|^'([\s\S]*)'$/);
    return { dest, title: titleMatch ? (titleMatch[1] ?? titleMatch[2]) : "" };
  }
  // Check trailing quoted title first: path/with spaces.png "title"
  const withTitle = s.match(/^(.+?)\s+(?:"([^"]*)"|'([^']*)')$/);
  if (withTitle) {
    return { dest: withTitle[1].trim(), title: withTitle[2] ?? withTitle[3] ?? "" };
  }
  return { dest: s, title: "" };
}

function loadDateCache(statePath) {
  if (!statePath || !fs.existsSync(statePath)) return {};
  try {
    return JSON.parse(fs.readFileSync(statePath, "utf8"));
  } catch {
    return {};
  }
}

function saveDateCache(statePath, cache) {
  if (!statePath) return;
  fs.mkdirSync(path.dirname(statePath), { recursive: true });
  fs.writeFileSync(statePath, JSON.stringify(cache, null, 2) + "\n", "utf8");
}

function readExistingPostDates(postRoot) {
  const map = new Map();
  if (!fs.existsSync(postRoot)) return map;
  for (const entry of fs.readdirSync(postRoot, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const indexPath = path.join(postRoot, entry.name, "index.md");
    if (!fs.existsSync(indexPath)) continue;
    const fm = extractFrontmatter(fs.readFileSync(indexPath, "utf8"));
    if (fm.data && fm.data.date) {
      const normalized = normalizeDate(fm.data.date);
      if (normalized) map.set(entry.name, normalized);
    }
  }
  return map;
}

function snapshotPostDir(postRoot) {
  const posts = new Map(); // slug -> { indexHash, assets: Map<rel, hash> }
  if (!fs.existsSync(postRoot)) return posts;

  for (const entry of fs.readdirSync(postRoot, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const slug = entry.name;
    const bundleDir = path.join(postRoot, slug);
    const indexPath = path.join(bundleDir, "index.md");
    if (!fs.existsSync(indexPath)) continue;

    const assets = new Map();
    const assetsDir = path.join(bundleDir, "assets");
    if (fs.existsSync(assetsDir)) {
      for (const f of fs.readdirSync(assetsDir, { withFileTypes: true })) {
        if (f.isFile()) {
          assets.set(`${slug}/assets/${f.name}`, sha256File(path.join(assetsDir, f.name)));
        }
      }
    }

    posts.set(slug, {
      indexHash: sha256File(indexPath),
      assets,
    });
  }
  return posts;
}

function diffPostDirs(currentRoot, stagedRoot) {
  const cur = snapshotPostDir(currentRoot);
  const nxt = snapshotPostDir(stagedRoot);

  const report = {
    postsAdded: [],
    postsUpdated: [],
    postsRemoved: [],
    postsUnchanged: [],
    assetsAdded: [],
    assetsUpdated: [],
    assetsRemoved: [],
  };

  const curAssets = new Map();
  const nxtAssets = new Map();

  for (const [slug, info] of cur) {
    for (const [k, h] of info.assets) curAssets.set(k, h);
    if (!nxt.has(slug)) {
      report.postsRemoved.push(slug);
    }
  }

  for (const [slug, info] of nxt) {
    for (const [k, h] of info.assets) nxtAssets.set(k, h);
    if (!cur.has(slug)) {
      report.postsAdded.push(slug);
    } else if (cur.get(slug).indexHash !== info.indexHash) {
      report.postsUpdated.push(slug);
    } else {
      report.postsUnchanged.push(slug);
    }
  }

  for (const [k, h] of nxtAssets) {
    if (!curAssets.has(k)) report.assetsAdded.push(k);
    else if (curAssets.get(k) !== h) report.assetsUpdated.push(k);
  }
  for (const k of curAssets.keys()) {
    if (!nxtAssets.has(k)) report.assetsRemoved.push(k);
  }

  return report;
}

function copyDirRecursive(src, dest) {
  if (!fs.existsSync(src)) return;
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, entry.name);
    const d = path.join(dest, entry.name);
    if (entry.isDirectory()) copyDirRecursive(s, d);
    else if (entry.isFile()) fs.copyFileSync(s, d);
  }
}

function moveDirSafe(src, dest) {
  try {
    fs.renameSync(src, dest);
  } catch (err) {
    if (err.code !== "EXDEV" && err.code !== "EPERM") throw err;
    fs.cpSync(src, dest, { recursive: true });
    fs.rmSync(src, { recursive: true, force: true });
  }
}

function verifyWithHugo(stagingRoot, stagedPostDir, excludedLeakTerms, vaultReal) {
  const stagedContent = path.join(stagingRoot, "content");
  const stagedPublic = path.join(stagingRoot, "public");
  fs.rmSync(stagedContent, { recursive: true, force: true });
  fs.rmSync(stagedPublic, { recursive: true, force: true });
  fs.mkdirSync(stagedContent, { recursive: true });

  // Copy non-post site pages (_index.md, page/*)
  const siteContent = path.join(SITE_ROOT, "content");
  for (const entry of fs.readdirSync(siteContent, { withFileTypes: true })) {
    if (entry.name === "post") continue;
    const s = path.join(siteContent, entry.name);
    const d = path.join(stagedContent, entry.name);
    if (entry.isDirectory()) copyDirRecursive(s, d);
    else if (entry.isFile()) fs.copyFileSync(s, d);
  }
  copyDirRecursive(stagedPostDir, path.join(stagedContent, "post"));

  const dartSassDir = path.join(process.env.LOCALAPPDATA || "", "Programs", "dart-sass");
  const env = { ...process.env };
  if (fs.existsSync(dartSassDir) && !(env.PATH || "").includes(dartSassDir)) {
    env.PATH = `${dartSassDir};${env.PATH || ""}`;
  }

  const res = spawnSync(
    "hugo",
    ["--gc", "--minify", "--contentDir", stagedContent, "--destination", stagedPublic],
    { cwd: SITE_ROOT, env, encoding: "utf8" }
  );

  if (res.status !== 0) {
    throw new Error(`Hugo 暂存构建验证失败:\n${res.stdout}\n${res.stderr}`);
  }

  // Verify core artifacts & check for privacy / local path leaks in HTML, search.json, RSS, sitemap
  const checkFiles = ["index.html", "index.xml", "sitemap.xml", path.join("search", "index.json")];
  for (const rel of checkFiles) {
    const fp = path.join(stagedPublic, rel);
    if (!fs.existsSync(fp)) {
      throw new Error(`Hugo 校验缺失必要产物: ${rel}`);
    }
  }

  const leakErrors = [];
  const escRe = (str) => str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const forbiddenPatterns = [
    new RegExp(escRe(vaultReal), "i"),
    new RegExp(escRe(toPosix(vaultReal)), "i"),
    ...excludedLeakTerms.map((term) => new RegExp(escRe(term))),
  ];

  function scanOutput(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const fp = path.join(dir, entry.name);
      if (entry.isDirectory()) scanOutput(fp);
      else if (/\.(html|xml|json)$/i.test(entry.name)) {
        const txt = fs.readFileSync(fp, "utf8");
        for (const pat of forbiddenPatterns) {
          if (pat.test(txt)) {
            leakErrors.push(`构建产物 ${toPosix(path.relative(stagedPublic, fp))} 疑似泄露敏感内容: ${pat}`);
          }
        }
      }
    }
  }

  scanOutput(stagedPublic);
  if (leakErrors.length > 0) {
    throw new Error(`产物安全检查未通过:\n${leakErrors.join("\n")}`);
  }
}

function main() {
  const opts = parseArgs(process.argv);
  const cfg = loadConfig(opts);

  if (!fs.existsSync(cfg.vaultDir)) {
    console.error(`[错误] 找不到 Obsidian 写作库目录: ${cfg.vaultDir}`);
    process.exit(1);
  }

  const targetContentDir = opts.outputContentDir
    ? path.resolve(opts.outputContentDir)
    : path.join(SITE_ROOT, "content");
  const targetPostDir = path.join(targetContentDir, "post");

  const stateFile = opts.stateFile
    ? path.resolve(opts.stateFile)
    : path.join(__dirname, ".local", "date-cache.json");
  const dateCache = loadDateCache(stateFile);
  const existingPostDates = readExistingPostDates(targetPostDir);

  const { vaultReal, allNotes, allImages } = scanVault(cfg.vaultDir, cfg);
  const errors = [];
  const warnings = [];
  const candidatePosts = [];
  const excludedUnpublishedTitles = [];

  // Phase 1: Parse frontmatter & enforce strict publish boundary
  for (const note of allNotes) {
    const raw = fs.readFileSync(note.fullPath, "utf8");
    const fm = extractFrontmatter(raw);

    if (!note.inAllowed) {
      // Strictly excluded directories (草稿箱, 模板, etc.)
      if (fm.data && fm.data.publish === true) {
        warnings.push(`已跳过非内容目录中的笔记（不参与发布）: ${note.relPosix}`);
      }
      continue;
    }

    if (fm.parseError) {
      // If user appears to have attempted publish: true in malformed YAML, hard-fail so it isn't silently mis-handled
      if (/publish\s*:\s*true/i.test(raw)) {
        errors.push(`${note.relPosix}:1 -> YAML 属性解析失败，已阻止发布: ${fm.parseError}`);
      }
      continue;
    }

    const data = fm.data || {};
    const isDraft = data.draft === true;
    const isPublishTrue = data.publish === true;

    if (!isPublishTrue || isDraft) {
      if (data.publish !== undefined && data.publish !== false && data.publish !== true && !isDraft) {
        warnings.push(`${note.relPosix} 的 publish 值不是布尔值 true（当前值: ${JSON.stringify(data.publish)}），默认不公开`);
      }
      // Track unpublished titles only if long/distinct enough to avoid false positives in leak scan
      if (data.title && String(data.title).trim().length >= 8) {
        excludedUnpublishedTitles.push(String(data.title).trim());
      }
      continue;
    }

    // Valid published note!
    const title = (typeof data.title === "string" && data.title.trim()) ? data.title.trim() : note.baseName;
    const explicitSlug = typeof data.slug === "string" ? data.slug.trim() : "";

    let slug = "";
    if (explicitSlug) {
      if (/[\\/]|\.\./.test(explicitSlug)) {
        errors.push(`${note.relPosix}:1 -> slug 包含非法路径字符: "${explicitSlug}"`);
        continue;
      }
      slug = sanitizeSlugSegment(explicitSlug);
      if (!slug) {
        errors.push(`${note.relPosix}:1 -> slug 清理后为空: "${explicitSlug}"`);
        continue;
      }
    } else {
      slug = sanitizeSlugSegment(note.baseName) || `post-${sha256Text(note.relPosix).slice(0, 8)}`;
    }

    // Resolve date: frontmatter > dateCache > existing exported post > today
    let dateStr = null;
    if (data.date !== undefined && data.date !== null && String(data.date).trim() !== "") {
      dateStr = normalizeDate(data.date);
      if (!dateStr) {
        errors.push(`${note.relPosix}:1 -> date 格式无法解析: ${JSON.stringify(data.date)}（推荐 YYYY-MM-DD）`);
        continue;
      }
    } else if (dateCache[note.relPosix]) {
      dateStr = dateCache[note.relPosix];
    } else if (existingPostDates.has(slug)) {
      dateStr = existingPostDates.get(slug);
    } else {
      dateStr = formatLocalDate(new Date());
    }

    // Category = top-level folder; Tags = subfolders + manual/AI tags (deduplicated)
    const categories = [note.topFolder];
    const tagSet = new Set();
    for (const sub of note.subFolders) tagSet.add(sub);
    for (const t of normalizeStringList(data.tags)) tagSet.add(t);
    const tags = Array.from(tagSet);

    const keywords = Array.from(new Set(normalizeStringList(data.keywords)));
    const description =
      (typeof data.description === "string" && data.description.trim()) ||
      (typeof data.summary === "string" && data.summary.trim()) ||
      extractAutoSummary(fm.body);

    const coverRaw =
      (typeof data.image === "string" && data.image.trim()) ||
      (typeof data.cover === "string" && data.cover.trim()) ||
      "";

    candidatePosts.push({
      note,
      title,
      date: dateStr,
      explicitSlug: Boolean(explicitSlug),
      slug,
      categories,
      tags,
      keywords,
      description,
      coverRaw,
      body: fm.body,
      bodyStartLine: fm.bodyStartLine,
    });
  }

  // Phase 2: Check slug collisions (explicit duplicates = hard error; auto duplicates = deterministic disambiguation)
  const slugGroups = new Map();
  for (const post of candidatePosts) {
    if (!slugGroups.has(post.slug)) slugGroups.set(post.slug, []);
    slugGroups.get(post.slug).push(post);
  }

  for (const [slug, group] of slugGroups) {
    if (group.length <= 1) continue;
    const explicitCount = group.filter((p) => p.explicitSlug).length;
    if (explicitCount >= 1) {
      const files = group.map((p) => p.note.relPosix).join(" , ");
      errors.push(`Slug 冲突 "${slug}"：以下文章使用了相同 slug，请修改其中一个 -> ${files}`);
    } else {
      // Deterministic disambiguation for same-name files without explicit slug
      for (const p of group) {
        const suffix = sha256Text(p.note.relPosix).slice(0, 6);
        p.slug = `${p.slug}-${suffix}`;
      }
    }
  }

  // Verify final slugs are unique
  const finalSlugs = new Set();
  for (const p of candidatePosts) {
    if (finalSlugs.has(p.slug)) {
      errors.push(`Slug 生成后仍存在冲突: ${p.slug} (${p.note.relPosix})`);
    }
    finalSlugs.add(p.slug);
  }

  if (errors.length > 0) {
    printFailure(errors, warnings, opts.jsonReport);
    process.exit(1);
  }

  const publishedByRel = new Map(candidatePosts.map((p) => [p.note.relPosix, p]));

  // Phase 3: Transform content, resolve images & public wikilinks, write into clean staging dir
  const stagingRoot = path.join(SITE_ROOT, ".staging", `run-${process.pid}-${Date.now()}`);
  const stagedPostDir = path.join(stagingRoot, "post");
  fs.mkdirSync(stagedPostDir, { recursive: true });

  const newDateCache = { ...dateCache };

  try {
    for (const post of candidatePosts) {
      const bundleDir = path.join(stagedPostDir, post.slug);
      const bundleAssetsDir = path.join(bundleDir, "assets");
      const copiedByRealPath = new Map(); // realPath -> relAssetPath ("assets/xxx.png")
      const usedAssetNames = new Set();

      const registerBundleImage = (img) => {
        if (copiedByRealPath.has(img.fullPath)) {
          return copiedByRealPath.get(img.fullPath);
        }
        fs.mkdirSync(bundleAssetsDir, { recursive: true });
        let safeName = sanitizeAssetFilename(img.fileName);
        if (usedAssetNames.has(safeName.toLowerCase())) {
          const ext = path.extname(safeName);
          const stem = path.basename(safeName, ext);
          const hash = sha256Text(img.relPosix).slice(0, 6);
          safeName = `${stem}-${hash}${ext}`;
        }
        usedAssetNames.add(safeName.toLowerCase());
        fs.copyFileSync(img.fullPath, path.join(bundleAssetsDir, safeName));
        const relPath = `assets/${safeName}`;
        copiedByRealPath.set(img.fullPath, relPath);
        return relPath;
      };

      let bundleCover = "";
      if (post.coverRaw) {
        const unwrapped = post.coverRaw.replace(/^!?\[\[([^\]|]+)(?:\|[^\]]*)?\]\]$/, "$1").trim();
        if (/^https?:\/\//i.test(unwrapped)) {
          bundleCover = unwrapped;
        } else {
          const resolvedCover = resolveImageRef(unwrapped, post.note, vaultReal, allImages, cfg);
          if (!resolvedCover.ok) {
            errors.push(`${post.note.relPosix}:1 -> 封面图解析失败: ${resolvedCover.reason}`);
          } else {
            bundleCover = registerBundleImage(resolvedCover.image);
          }
        }
      }

      const transformedBody = transformMarkdownBody(post.body, post.bodyStartLine, post.note, {
        cfg,
        vaultReal,
        allNotes,
        allImages,
        publishedByRel,
        errors,
        registerBundleImage,
      });

      fs.mkdirSync(bundleDir, { recursive: true });
      const hugoMd =
        buildHugoFrontmatter({
          title: post.title,
          date: post.date,
          slug: post.slug,
          description: post.description,
          image: bundleCover,
          categories: post.categories,
          tags: post.tags,
          keywords: post.keywords,
        }) +
        "\n\n" +
        transformedBody.replace(/^\r?\n+/, "");

      fs.writeFileSync(path.join(bundleDir, "index.md"), hugoMd, "utf8");
      newDateCache[post.note.relPosix] = post.date;
    }

    if (errors.length > 0) {
      printFailure(errors, warnings, opts.jsonReport);
      process.exit(1);
    }

    // Phase 4: Compute diff before swapping
    const diff = diffPostDirs(targetPostDir, stagedPostDir);

    // Phase 5: Verify Hugo build + leak checks on staging dir
    if (!opts.skipHugoVerify && opts.mode !== "preview") {
      verifyWithHugo(stagingRoot, stagedPostDir, excludedUnpublishedTitles, vaultReal);
    }

    // Phase 6: Apply atomic swap if --apply or --preview
    if (opts.mode === "apply" || opts.mode === "preview") {
      fs.mkdirSync(targetContentDir, { recursive: true });
      const backupDir = path.join(stagingRoot, "prev-post-backup");
      let hadPrev = false;
      if (fs.existsSync(targetPostDir)) {
        moveDirSafe(targetPostDir, backupDir);
        hadPrev = true;
      }
      try {
        moveDirSafe(stagedPostDir, targetPostDir);
      } catch (swapErr) {
        if (hadPrev && fs.existsSync(backupDir)) {
          moveDirSafe(backupDir, targetPostDir);
        }
        throw swapErr;
      }
      if (opts.mode === "apply") {
        saveDateCache(stateFile, newDateCache);
      }
    }

    const summary = {
      ok: true,
      mode: opts.mode,
      publishedCount: candidatePosts.length,
      posts: candidatePosts.map((p) => ({
        title: p.title,
        slug: p.slug,
        date: p.date,
        categories: p.categories,
        tags: p.tags,
        keywords: p.keywords,
        source: p.note.relPosix,
      })),
      diff,
      warnings,
    };

    if (opts.jsonReport) {
      console.log(JSON.stringify(summary, null, 2));
    } else {
      printSummary(summary);
    }
  } finally {
    fs.rmSync(stagingRoot, { recursive: true, force: true });
  }
}

function printFailure(errors, warnings, asJson) {
  if (asJson) {
    console.error(JSON.stringify({ ok: false, errors, warnings }, null, 2));
    return;
  }
  console.error("\n[导出阻断] 发现以下问题，未改动站点内容：");
  for (const e of errors) console.error(`  ✗ ${e}`);
  if (warnings.length > 0) {
    console.error("\n[提示]");
    for (const w of warnings) console.error(`  ! ${w}`);
  }
}

function printSummary(s) {
  const modeLabel = s.mode === "dry-run" ? "检查模式 (DryRun，未写入站点)" : s.mode === "preview" ? "本地预览导出" : "正式导出并已更新 content/post";
  console.log(`\n=== Obsidian 博客导出报告 | ${modeLabel} ===`);
  console.log(`公开文章总数: ${s.publishedCount}`);
  console.log(`文章变更: +${s.diff.postsAdded.length} 新增 | ~${s.diff.postsUpdated.length} 更新 | -${s.diff.postsRemoved.length} 撤下 | =${s.diff.postsUnchanged.length} 未变`);
  console.log(`图片变更: +${s.diff.assetsAdded.length} 新增 | ~${s.diff.assetsUpdated.length} 更新 | -${s.diff.assetsRemoved.length} 清理`);

  const showList = (title, items) => {
    if (items.length === 0) return;
    console.log(`\n${title}:`);
    for (const item of items) console.log(`  - ${item}`);
  };

  showList("新增文章", s.diff.postsAdded);
  showList("变更文章", s.diff.postsUpdated);
  showList("撤下文章", s.diff.postsRemoved);
  showList("新增图片", s.diff.assetsAdded);
  showList("变更图片", s.diff.assetsUpdated);
  showList("清理孤立图片", s.diff.assetsRemoved);

  if (s.warnings.length > 0) {
    showList("提示", s.warnings);
  }
}

try {
  main();
} catch (err) {
  console.error(`\n[导出异常] ${err.message}`);
  process.exit(1);
}
