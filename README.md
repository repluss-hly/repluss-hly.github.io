# 个人博客工程（Obsidian × Hugo Stack × GitHub Pages）

本目录（`site`）是独立的 Hugo 静态博客工程与 Git 仓库，与 Obsidian 写作库（同级 `../博客`）物理隔离。  
日常仅在 Obsidian 写作；准备公开时设置 `publish: true` 并主动运行本地脚本导出、校验、发布。

---

## 目录约定与分类规则

Obsidian 写作库（`F:\博客\博客`）内的 **6 个一级目录直接映射为网站一级分类**（按固定顺序展示，空分类自动隐藏）：

1. `技术分享`（子目录如 `Go`、`Redis`、`MySQL`、`Docker` 自动转为主题标签）
2. `算法与数据结构`
3. `科研笔记`（子目录如 `推荐系统`、`论文阅读` 自动转为主题标签）
4. `项目实践`
5. `折腾笔记`（轻量记录桌面小玩具、硬件改装、自托管、踩坑等，不强制封面或摘要）
6. `生活随笔`

- **自动排除**：`草稿箱`、`模板`、`附件`、`备份`、所有隐藏目录（如 `.obsidian`）以及未标 `publish: true` 或标了 `draft: true` 的笔记始终不会进入站点、搜索索引、RSS 或站点地图。
- **新建子目录**：在 6 个一级目录下新增任意二级目录，导出脚本都会自动把它提取为标签并去重。如需新增新的一级分类，只需同步在 `scripts/blog.config.json`（`contentFolders`）和 `config/_default/params.toml`（`[categoryOrder].order`）中追加即可。

---

## 日常写作与 AI 提取关键字流程（路线 1：对话式发布）

1. 在 Obsidian 对应分类目录下新建笔记，使用内置模板插入（已绑定 `模板/` 目录）：
   - `模板/博客文章模板.md`（适合技术长文、科研笔记、项目实践）
   - `模板/折腾笔记模板.md`（轻量属性：仅日期、标签、关键字、发布开关）
2. 写作与贴图完全保持 Obsidian 习惯（支持 `![[图片.png|520]]`、标准 Markdown 图片、公开文章间 `[[双链|别名]]`）。
3. **发布前让 AI 提取关键字并校验推送**：在工作区对话中直接说「帮我给《文章名》提取关键字并发布」，AI 会自动按工作区约定补齐顶部 YAML 属性（不改写正文）、跑 `-DryRun` 校验并在确认后推送：
   ```yaml
   ---
   title: 给桌面小屏做一个番茄钟
   date: 2026-12-27
   slug: desktop-pomodoro        # 稳定英文链接（已发布后不随意修改）
   description: 一句话摘要（便于首页卡片展示）
   tags: [桌面小玩具, 自动化]     # 展示在文章卡片与标签页（不重复填一级/二级目录名）
   keywords: [串口重连, 番茄钟]   # 写入 <meta name="keywords"> 并加入全站中文搜索索引
   publish: true                 # 确认公开时设为布尔值 true
   ---
   ```

---

## Windows 常用命令（在 `F:\博客\site` 运行）

### 1. 本地预览（仅监听本机 `127.0.0.1:1313`）
```powershell
# 预览你的真实写作库（仅导出 publish: true 笔记，不修改 Git 跟踪目录）
powershell -ExecutionPolicy Bypass -File .\scripts\preview.ps1

# 空库时使用隔离中文样例预览页面样式（不影响正式构建）
powershell -ExecutionPolicy Bypass -File .\scripts\preview.ps1 -Demo
```

### 2. 发布前检查（DryRun，不改动站点、不推送）
```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\publish.ps1 -DryRun
```
会输出本次**新增 / 更新 / 撤下**的文章与图片清单，并在暂存目录完整跑一遍 Hugo 构建与隐私泄露检查。

### 3. 正式导出与发布
```powershell
# 仅在本地导出、构建并校验（不自动 commit / push）
powershell -ExecutionPolicy Bypass -File .\scripts\publish.ps1 -LocalOnly

# 导出 -> Hugo 正式构建验证 -> 自动提交并推送到 GitHub（触发 Actions 自动部署）
powershell -ExecutionPolicy Bypass -File .\scripts\publish.ps1
```

### 4. 撤下已发布文章
将对应 Obsidian 笔记的 `publish: true` 改为 `publish: false`（或删除该行 / 移入 `草稿箱`），再运行 `publish.ps1`：
- 脚本会自动删除站点中对应的文章页面与无其他文章引用的孤立图片；
- **不会删除**你的 Obsidian 源笔记和原图；
- ⚠️ **注意**：公开 Git 仓库的提交历史仍会保留旧版本记录，切勿将敏感内容先公开发布再撤回。

---

## 自定义站点资料与配色

### 1. 修改站名、简介、头像或文字标记
- 站名：`config/_default/config.toml` 中的 `title = "博客"`（例如改为 `YLH's blogs`）。
- 简介 / 头像 / 左侧徽标文字：`config/_default/params.toml` 的 `[sidebar]` 段：
  - 将头像图片放入 `assets/img/avatar.png`，设置 `avatar = "img/avatar.png"` 即可替换默认文字标记。
- 关于页面：编辑 `content/page/about/index.md`。

### 2. 修改整体配色
全部浅色与深色色值集中定义在 `assets/scss/custom.scss` 顶部的 `:root` 与 `:root[data-scheme="dark"]` 变量区：
- `--blog-bg`（页面背景）
- `--blog-surface`（文章阅读面）
- `--blog-ink`（标题与正文）
- `--blog-muted`（日期与说明）
- `--blog-accent`（链接与选中态）
- `--blog-glow-teal` / `--blog-glow-slate`（液态玻璃后方环境光斑）

---

## 常见报错排查

| 提示信息 | 原因与处理方式 |
| --- | --- |
| `找不到引用的图片` | 图片未放在 `附件/图片` 或相对路径拼写有误；核对报错给出的 `文章路径:行号` |
| `图片同名歧义` / `双链同名歧义` | 库中存在多张同名图片或多篇同名笔记；改为带目录路径（如 `![[附件/图片/demo.png]]`） |
| `引用了未公开或草稿笔记` / `禁止嵌入非图片` | 公开文章链接或嵌入了未标记 `publish: true` 的笔记；去掉该链接或先公开目标笔记 |
| `Slug 冲突` | 两篇公开文章手动填写了相同 `slug`；修改其中一篇即可 |
| `YAML 属性解析失败` | 笔记顶部 `---` 未闭合、引号未配对或包含非法缩进；修复 Frontmatter 后重试 |

---

## 本地固定构建版本（与 `.github/workflows/deploy.yml` 保持一致）

- Hugo Extended: `0.173.1`
- Dart Sass: `1.108.2`
- Go: `1.27.1`
- Stack 主题模块：`github.com/CaiJimmy/hugo-theme-stack/v4@v4.0.4`
