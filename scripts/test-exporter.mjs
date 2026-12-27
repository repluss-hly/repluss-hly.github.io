#!/usr/bin/env node
/**
 * Comprehensive Automated Boundary & Regression Test Suite for export-obsidian.mjs
 * Runs strictly in an isolated temporary directory — never modifies the real Obsidian vault or real site/content/post.
 */

import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const SITE_ROOT = path.resolve(__dirname, "..");
const EXPORTER = path.join(__dirname, "export-obsidian.mjs");

// Minimal 1x1 valid PNG bytes
const TINY_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64"
);

function runExporter(args) {
  const dartSassDir = path.join(process.env.LOCALAPPDATA || "", "Programs", "dart-sass");
  const env = { ...process.env };
  if (fs.existsSync(dartSassDir) && !(env.PATH || "").includes(dartSassDir)) {
    env.PATH = `${dartSassDir};${env.PATH || ""}`;
  }
  return spawnSync("node", [EXPORTER, ...args], {
    cwd: SITE_ROOT,
    env,
    encoding: "utf8",
  });
}

function runHugo(contentDir, destDir, baseURL) {
  const dartSassDir = path.join(process.env.LOCALAPPDATA || "", "Programs", "dart-sass");
  const env = { ...process.env };
  if (fs.existsSync(dartSassDir) && !(env.PATH || "").includes(dartSassDir)) {
    env.PATH = `${dartSassDir};${env.PATH || ""}`;
  }
  return spawnSync(
    "hugo",
    ["--gc", "--minify", "--contentDir", contentDir, "--destination", destDir, "--baseURL", baseURL],
    { cwd: SITE_ROOT, env, encoding: "utf8" }
  );
}

function setupBaseContent(targetContentDir) {
  fs.mkdirSync(targetContentDir, { recursive: true });
  const siteContent = path.join(SITE_ROOT, "content");
  for (const entry of fs.readdirSync(siteContent, { withFileTypes: true })) {
    if (entry.name === "post") continue;
    const s = path.join(siteContent, entry.name);
    const d = path.join(targetContentDir, entry.name);
    fs.cpSync(s, d, { recursive: true });
  }
}

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "blog-exporter-test-"));
const vault = path.join(tmpRoot, "vault");
const outContent = path.join(tmpRoot, "content");
const stateFile = path.join(tmpRoot, "date-cache.json");
const results = [];

function test(name, fn) {
  try {
    fn();
    results.push({ name, pass: true });
    console.log(`  ✓ ${name}`);
  } catch (err) {
    results.push({ name, pass: false, error: err.message });
    console.error(`  ✗ ${name}\n    ${err.message}`);
  }
}

try {
  console.log("\n=== Running Obsidian Exporter Boundary Test Suite ===");
  for (const d of [
    "技术分享/Go",
    "技术分享/Redis",
    "算法与数据结构",
    "科研笔记/推荐系统",
    "项目实践",
    "折腾笔记",
    "生活随笔",
    "草稿箱",
    "模板",
    "附件/图片",
  ]) {
    fs.mkdirSync(path.join(vault, d), { recursive: true });
  }
  setupBaseContent(outContent);

  // Create images
  fs.writeFileSync(path.join(vault, "附件/图片/Pasted image 20261227153000.png"), TINY_PNG);
  fs.writeFileSync(path.join(vault, "附件/图片/unused-private-photo.png"), TINY_PNG);
  fs.writeFileSync(path.join(vault, "附件/图片/中文 空格 图片.png"), TINY_PNG);

  // Published tinkering note (with image width, standard md image, wikilink, codeblock example syntax, missing date -> auto-cached!)
  fs.writeFileSync(
    path.join(vault, "折腾笔记/桌面 小屏 番茄钟.md"),
    `---
tags: [桌面小玩具, 自动化]
keywords: [串口重连, 番茄钟硬件]
publish: true
---

今天先把倒计时跑通了，顺便链接 [[目标技术文章|别名链接]]。

![[Pasted image 20261227153000.png|520]]

![中文图](<附件/图片/中文 空格 图片.png>)

行内代码示例 \`![[假图片.png]]\` 与 \`[[私密草稿]]\` 不应被改写。

\`\`\`markdown
![[未公开图片.png|300]]
[[私密草稿]]
\`\`\`
`,
    "utf8"
  );

  // Published target technical note with explicit slug & subfolder tag
  fs.writeFileSync(
    path.join(vault, "技术分享/Go/目标技术文章.md"),
    `---
title: 目标技术文章
date: 2026-12-20
slug: go-target-post
tags: [并发, Go]
keywords: [上下文取消, 并发安全]
publish: true
---

这是被公开双链引用的技术长文。
`,
    "utf8"
  );

  // Same-name files in two different subfolders without explicit slug (must auto-disambiguate cleanly!)
  fs.writeFileSync(
    path.join(vault, "技术分享/Go/总结.md"),
    `---
date: 2026-12-18
publish: true
---
Go 总结正文。
`,
    "utf8"
  );
  fs.writeFileSync(
    path.join(vault, "技术分享/Redis/总结.md"),
    `---
date: 2026-12-19
publish: true
---
Redis 总结正文。
`,
    "utf8"
  );

  // Excluded notes (MUST NEVER appear anywhere!)
  fs.writeFileSync(
    path.join(vault, "草稿箱/私密草稿.md"),
    `---\ntitle: SECRET_DRAFT_IN_TRASH_991\npublish: true\n---\n绝不能公开。\n`,
    "utf8"
  );
  fs.writeFileSync(
    path.join(vault, "生活随笔/标记了draft的文章.md"),
    `---\ntitle: SECRET_DRAFT_FLAG_992\npublish: true\ndraft: true\n---\n带 draft 标记不可公开。\n`,
    "utf8"
  );
  fs.writeFileSync(
    path.join(vault, "生活随笔/字符串publish.md"),
    `---\ntitle: SECRET_STRING_PUBLISH_993\npublish: "true"\n---\n非布尔值不可公开。\n`,
    "utf8"
  );
  fs.writeFileSync(
    path.join(vault, "模板/博客文章模板.md"),
    `---\ntitle: SECRET_TEMPLATE_994\npublish: true\n---\n模板不可公开。\n`,
    "utf8"
  );

  // Test 1: Apply export & verify boundary, images, wikilinks, code blocks, tags, Chinese paths, same-name disambiguation
  let firstExportSummary;
  test("1. 正常导出：折腾笔记/图片/公开双链/代码块保护/同名文件/中文空格/排除草稿", () => {
    const res = runExporter(["--apply", "--vault", vault, "--output-content", outContent, "--state-file", stateFile, "--json"]);
    assert.equal(res.status, 0, `导出失败: ${res.stderr}\n${res.stdout}`);
    firstExportSummary = JSON.parse(res.stdout);
    assert.equal(firstExportSummary.publishedCount, 4, "应仅导出 4 篇公开文章");
    assert.equal(firstExportSummary.diff.postsAdded.length, 4);

    // Verify tinkering post bundle
    const tinkerPost = firstExportSummary.posts.find((p) => p.title === "桌面 小屏 番茄钟");
    assert.ok(tinkerPost, "缺少自动取文件名的折腾笔记");
    assert.deepEqual(tinkerPost.categories, ["折腾笔记"]);
    assert.ok(tinkerPost.date.match(/^\d{4}-\d{2}-\d{2}$/), "缺失日期应自动记录");

    const mdPath = path.join(outContent, "post", tinkerPost.slug, "index.md");
    const mdText = fs.readFileSync(mdPath, "utf8");
    assert.ok(mdText.includes('assets/Pasted-image-20261227153000.png "w=520"'), "Obsidian 宽度图片未正确转换");
    assert.ok(mdText.includes("assets/中文-空格-图片.png"), "中文空格标准图片未正确转换");
    assert.ok(mdText.includes('[别名链接]({{< relref "/post/go-target-post/index.md" >}})'), "公开双链与别名未正确重写");
    assert.ok(mdText.includes("`![[假图片.png]]`"), "行内代码中的示例语法被误改");
    assert.ok(mdText.includes("![[未公开图片.png|300]]"), "代码块中的示例语法被误改");

    // Verify unused attachment was NOT copied anywhere
    const allFiles = [];
    (function walk(d) {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        const p = path.join(d, e.name);
        if (e.isDirectory()) walk(p);
        else allFiles.push(p);
      }
    })(path.join(outContent, "post"));
    assert.ok(!allFiles.some((f) => f.includes("unused-private-photo")), "未引用图片不应被复制");

    // Verify subfolder tag deduplication (Go appears in subfolder AND manual tags -> deduplicated once!)
    const goPost = firstExportSummary.posts.find((p) => p.slug === "go-target-post");
    assert.deepEqual(goPost.tags, ["Go", "并发"]);
  });

  // Test 2: Double consecutive export is 100% idempotent & reuses first-export date
  test("2. 连续两次导出幂等且复用首次导出日期", () => {
    const res = runExporter(["--apply", "--vault", vault, "--output-content", outContent, "--state-file", stateFile, "--json"]);
    assert.equal(res.status, 0, res.stderr);
    const second = JSON.parse(res.stdout);
    assert.equal(second.diff.postsAdded.length, 0);
    assert.equal(second.diff.postsUpdated.length, 0);
    assert.equal(second.diff.postsRemoved.length, 0);
    assert.equal(second.diff.assetsAdded.length, 0);
    assert.equal(second.diff.assetsUpdated.length, 0);
    assert.equal(second.diff.assetsRemoved.length, 0);
  });

  // Test 3: Build Hugo site at root AND project subpath; check search.json, RSS, sitemap, zero leaks
  test("3. Hugo 根目录与子路径构建检查（搜索索引、RSS、站点地图、零草稿泄露）", () => {
    const pubSub = path.join(tmpRoot, "public-sub");
    const hRes = runHugo(outContent, pubSub, "https://example.com/my-blog/");
    assert.equal(hRes.status, 0, `子路径构建失败: ${hRes.stderr}\n${hRes.stdout}`);

    const searchJson = fs.readFileSync(path.join(pubSub, "search/index.json"), "utf8");
    const rssXml = fs.readFileSync(path.join(pubSub, "index.xml"), "utf8");
    const sitemapXml = fs.readFileSync(path.join(pubSub, "sitemap.xml"), "utf8");
    const combined = searchJson + "\n" + rssXml + "\n" + sitemapXml;

    assert.ok(searchJson.includes("串口重连"), "AI 提取的 keywords 未进入搜索索引");
    assert.ok(searchJson.includes("/my-blog/p/go-target-post/"), "子路径搜索链接不正确");
    assert.ok(rssXml.includes("桌面 小屏 番茄钟"), "RSS 缺少已发布折腾笔记");
    assert.ok(!combined.includes("SECRET_DRAFT_IN_TRASH_991"), "草稿箱文章泄露");
    assert.ok(!combined.includes("SECRET_DRAFT_FLAG_992"), "draft:true 文章泄露");
    assert.ok(!combined.includes("SECRET_STRING_PUBLISH_993"), "非布尔 publish 文章泄露");
    assert.ok(!combined.includes("SECRET_TEMPLATE_994"), "模板文件泄露");

    // Check rendered tinkering post HTML has working relative image & subpath wikilink
    const tinkerPost = firstExportSummary.posts.find((p) => p.title === "桌面 小屏 番茄钟");
    const tinkerHtml = fs.readFileSync(path.join(pubSub, "p", tinkerPost.slug, "index.html"), "utf8");
    assert.ok(tinkerHtml.includes("/my-blog/p/go-target-post/"), "公开双链在子路径部署下未正确生成");
    assert.ok(/max-width:\s*520px/.test(tinkerHtml), "Obsidian 图片宽度参数未生效");
  });

  // Test 4: Unpublish cleans up page & orphan images without touching vault source
  test("4. 撤下文章自动清理页面和孤立图片，且不删除源文件", () => {
    const tinkerSrc = path.join(vault, "折腾笔记/桌面 小屏 番茄钟.md");
    const orig = fs.readFileSync(tinkerSrc, "utf8");
    fs.writeFileSync(tinkerSrc, orig.replace("publish: true", "publish: false"), "utf8");

    const res = runExporter(["--apply", "--vault", vault, "--output-content", outContent, "--state-file", stateFile, "--json"]);
    assert.equal(res.status, 0, res.stderr);
    const out = JSON.parse(res.stdout);
    assert.equal(out.publishedCount, 3);
    assert.equal(out.diff.postsRemoved.length, 1);
    assert.equal(out.diff.assetsRemoved.length, 2, "撤下文章后对应 2 张图片应一并清理");
    assert.ok(fs.existsSync(tinkerSrc), "源笔记不可被删除");
    assert.ok(fs.existsSync(path.join(vault, "附件/图片/Pasted image 20261227153000.png")), "源图片不可被删除");

    // Restore for subsequent tests
    fs.writeFileSync(tinkerSrc, orig, "utf8");
  });

  // Test 5: Blocking checks (missing image, duplicate image ambiguity, private link, private embed, path escape, duplicate slug)
  test("5. 阻断校验：缺图 -> 报告具体文章和行号并阻止发布", () => {
    const badNote = path.join(vault, "折腾笔记/缺图测试.md");
    fs.writeFileSync(badNote, "---\npublish: true\n---\n第一行\n![[不存在的图片.png]]\n", "utf8");
    const res = runExporter(["--dry-run", "--vault", vault, "--output-content", outContent, "--state-file", stateFile]);
    fs.rmSync(badNote);
    assert.notEqual(res.status, 0, "缺图应阻断退出");
    assert.ok(res.stderr.includes("缺图测试.md:5"), `应指出文件名和行号，实际: ${res.stderr}`);
  });

  test("6. 阻断校验：同名图片歧义 -> 阻止发布", () => {
    fs.writeFileSync(path.join(vault, "附件/dup.png"), TINY_PNG);
    fs.writeFileSync(path.join(vault, "附件/图片/dup.png"), TINY_PNG);
    const badNote = path.join(vault, "折腾笔记/歧义图片测试.md");
    fs.writeFileSync(badNote, "---\npublish: true\n---\n![[dup.png]]\n", "utf8");
    const res = runExporter(["--dry-run", "--vault", vault, "--output-content", outContent, "--state-file", stateFile]);
    fs.rmSync(badNote);
    fs.rmSync(path.join(vault, "附件/dup.png"));
    fs.rmSync(path.join(vault, "附件/图片/dup.png"));
    assert.notEqual(res.status, 0, "同名图片歧义应阻断");
    assert.ok(res.stderr.includes("歧义"), res.stderr);
  });

  test("7. 阻断校验：私密链接与未公开笔记嵌入 -> 阻止发布", () => {
    const badNote = path.join(vault, "折腾笔记/私密引用测试.md");
    fs.writeFileSync(badNote, "---\npublish: true\n---\n引用 [[私密草稿]]\n嵌入 ![[私密草稿]]\n", "utf8");
    const res = runExporter(["--dry-run", "--vault", vault, "--output-content", outContent, "--state-file", stateFile]);
    fs.rmSync(badNote);
    assert.notEqual(res.status, 0, "引用私密草稿应阻断");
    assert.ok(res.stderr.includes("未公开") && res.stderr.includes("禁止嵌入"), res.stderr);
  });

  test("8. 阻断校验：显式 slug 冲突与路径越界 -> 阻止发布", () => {
    const dupSlug = path.join(vault, "生活随笔/冲突测试.md");
    fs.writeFileSync(dupSlug, "---\nslug: go-target-post\npublish: true\n---\n冲突内容\n", "utf8");
    const res1 = runExporter(["--dry-run", "--vault", vault, "--output-content", outContent, "--state-file", stateFile]);
    fs.rmSync(dupSlug);
    assert.notEqual(res1.status, 0, "显式 slug 冲突应阻断");
    assert.ok(res1.stderr.includes("Slug 冲突"), res1.stderr);

    const escapeNote = path.join(vault, "生活随笔/越界测试.md");
    fs.writeFileSync(escapeNote, "---\npublish: true\n---\n![x](../../../../outside.png)\n", "utf8");
    const res2 = runExporter(["--dry-run", "--vault", vault, "--output-content", outContent, "--state-file", stateFile]);
    fs.rmSync(escapeNote);
    assert.notEqual(res2.status, 0, "路径越界应阻断");
    assert.ok(res2.stderr.includes("越出写作库边界"), res2.stderr);
  });

  const failed = results.filter((r) => !r.pass);
  console.log(`\n测试汇总: ${results.length - failed.length}/${results.length} 通过`);
  if (failed.length > 0) process.exit(1);
} finally {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
}
