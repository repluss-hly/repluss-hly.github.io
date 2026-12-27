#!/usr/bin/env node
/**
 * Generates an isolated Chinese demo Obsidian vault under .preview/demo-vault/
 * strictly for local visual verification (never touches the real vault or production build).
 */

import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const SITE_ROOT = path.resolve(__dirname, "..");

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, "ascii");
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

/**
 * Generate a crisp, valid PNG image locally (minimalist misty-teal hardware clock diagram)
 */
function createHardwareDemoPng(width = 760, height = 420) {
  const raw = Buffer.alloc((width * 4 + 1) * height);
  const cx = width * 0.34;
  const cy = height * 0.5;
  const rOuter = 118;
  const rInner = 94;

  for (let y = 0; y < height; y++) {
    const rowStart = y * (width * 4 + 1);
    raw[rowStart] = 0; // filter none
    for (let x = 0; x < width; x++) {
      const idx = rowStart + 1 + x * 4;
      // Soft misty gradient background
      const tx = x / width;
      const ty = y / height;
      let r = Math.round(236 - tx * 16 - ty * 8);
      let g = Math.round(244 - tx * 8 - ty * 6);
      let b = Math.round(242 - tx * 2 + ty * 4);

      // Subtle desk grid lines
      if (x % 40 === 0 || y % 40 === 0) {
        r -= 6;
        g -= 5;
        b -= 5;
      }

      // Circular mini desktop screen on the left
      const dx = x - cx;
      const dy = y - cy;
      const dist = Math.hypot(dx, dy);
      if (dist <= rOuter + 12 && dist > rOuter) {
        // Soft drop shadow halo
        const alpha = Math.max(0, 1 - (dist - rOuter) / 12) * 0.18;
        r = Math.round(r * (1 - alpha) + 18 * alpha);
        g = Math.round(g * (1 - alpha) + 46 * alpha);
        b = Math.round(b * (1 - alpha) + 50 * alpha);
      } else if (dist <= rOuter) {
        // Dark matte anodized bezel
        r = 24; g = 44; b = 50;
        if (dist <= rInner) {
          // OLED face
          r = 16; g = 32; b = 39;
          // Progress arc (top-right 270 deg teal ring)
          const angle = Math.atan2(dy, dx);
          if (dist >= rInner - 14 && dist <= rInner - 6 && angle > -Math.PI * 0.85 && angle < Math.PI * 0.55) {
            r = 120; g = 220; b = 201;
          }
          // Center timer bars (25:00 stylized minimal glyphs)
          if (Math.abs(dy) < 16 && Math.abs(dx) < 42) {
            if (Math.abs(dx) < 3 && (Math.abs(dy + 6) < 3 || Math.abs(dy - 6) < 3)) {
              r = 120; g = 220; b = 201;
            } else if ((Math.abs(dx + 22) < 12 || Math.abs(dx - 22) < 12) && (Math.abs(dy) > 10 || Math.abs(Math.abs(dx) - 22) > 8)) {
              r = 228; g = 242; b = 242;
            }
          }
        }
      }

      // Status cards on the right side
      const bx1 = 430, bx2 = 690;
      if (x >= bx1 && x <= bx2) {
        for (const [by1, by2, barRatio] of [[96, 164, 0.72], [182, 250, 0.48], [268, 336, 0.86]]) {
          if (y >= by1 && y <= by2) {
            const onBorder = x === bx1 || x === bx2 || y === by1 || y === by2;
            if (onBorder) {
              r = 175; g = 204; b = 200;
            } else {
              r = 250; g = 253; b = 252;
              if (y >= by2 - 20 && y <= by2 - 12 && x >= bx1 + 20 && x <= bx2 - 20) {
                const fillEnd = bx1 + 20 + (bx2 - bx1 - 40) * barRatio;
                if (x <= fillEnd) {
                  r = 8; g = 105; b = 95;
                } else {
                  r = 222; g = 234; b = 232;
                }
              }
              if (y >= by1 + 16 && y <= by1 + 24 && x >= bx1 + 20 && x <= bx1 + 130) {
                r = 38; g = 66; b = 74;
              }
            }
          }
        }
      }

      raw[idx] = Math.max(0, Math.min(255, r));
      raw[idx + 1] = Math.max(0, Math.min(255, g));
      raw[idx + 2] = Math.max(0, Math.min(255, b));
      raw[idx + 3] = 255;
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const idat = zlib.deflateSync(raw, { level: 6 });
  return Buffer.concat([
    signature,
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", idat),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

export function createDemoVault(demoVaultDir) {
  fs.rmSync(demoVaultDir, { recursive: true, force: true });
  const dirs = [
    "技术分享/Go",
    "技术分享/Redis",
    "科研笔记/推荐系统",
    "折腾笔记",
    "生活随笔",
    "草稿箱",
    "附件/图片",
  ];
  for (const d of dirs) {
    fs.mkdirSync(path.join(demoVaultDir, d), { recursive: true });
  }

  // Generate real PNG photo/diagram for the tinkering post
  const pngBuf = createHardwareDemoPng(760, 420);
  fs.writeFileSync(path.join(demoVaultDir, "附件/图片/Pasted image 20261227153000.png"), pngBuf);

  // 1. Tinkering note with image (no forced cover, casual hands-on log)
  fs.writeFileSync(
    path.join(demoVaultDir, "折腾笔记/给桌面小屏做一个番茄钟.md"),
    `---
title: 给桌面小屏做一个番茄钟
date: 2026-12-27
slug: desktop-pomodoro
tags: [桌面小玩具, 自动化]
keywords: [串口通信, 番茄钟, 桌面副屏, 防烧屏]
publish: true
---

周末把吃灰的 2.1 寸圆形副屏翻了出来，顺手写了个常驻 Windows 托盘的小程序，把 25 分钟番茄钟和当前专注阶段通过串口推到屏幕上。

![[Pasted image 20261227153000.png|560]]

几个实际踩到的坑记在这里，省得以后重刷固件又忘了：

- **串口休眠断连**：电脑睡眠唤醒后 COM 口句柄会失效，心跳失败两次后重新枚举端口最稳妥。
- **OLED 夜间亮度**：晚上 10 点后自动降到 15% 亮度，每 5 分钟把数字坐标微移 1px 防止烧屏。
- **延伸阅读**：串口重试的上下文取消写法，我顺手整理在了 [[Redis 分布式锁与 Go 超时边界复盘|Go 超时边界复盘]] 里。

顺便记一下 Obsidian 的嵌入示例语法，放在代码块里不应被改写：

\`\`\`markdown
![[未公开草稿图片.png|320]]
[[私密草稿笔记]]
\`\`\`
`,
    "utf8"
  );

  // 2. Long technical post with Go code, table, blockquote, and KaTeX math
  fs.writeFileSync(
    path.join(demoVaultDir, "技术分享/Go/Redis 分布式锁与 Go 超时边界复盘.md"),
    `---
title: Redis 分布式锁与 Go 超时边界复盘
date: 2026-12-20
slug: redis-lock-go-timeout
description: 从一次并发写入复盘出发，拆解 Go context 取消、看门狗续租泄漏与 Fencing Token 保障线性一致性的完整链路。
tags: [Redis, MySQL]
keywords: [分布式锁, Fencing Token, context取消, 看门狗续租, 线性一致性]
publish: true
---

在多实例任务调度里，只靠 \`SET key val NX PX\` 加锁并不等于写操作绝对安全。真正容易出事故的，往往是**业务临界区耗时抖动**与 **Go 上下文取消**叠加的那几百毫秒。

> 核心结论：分布式锁只能降低并发冲突的概率；若存储层无法校验单调递增令牌，就无法在 GC 停顿或网络分区下保证严格互斥。

## 1. 上下文取消与续租协程退出

在 Go 里启动后台续租协程时，必须把父级 \`context.Context\` 透传进去，并在释放锁时主动取消，避免锁已归还但看门狗仍在空转。

\`\`\`go
package lock

import (
    "context"
    "time"
)

type LeaseGuard struct {
    Key   string
    Token string
    TTL   time.Duration
    Renew func(ctx context.Context, key, token string, ttl time.Duration) error
}

func (g *LeaseGuard) KeepAlive(ctx context.Context) {
    ticker := time.NewTicker(g.TTL / 3)
    defer ticker.Stop()

    for {
        select {
        case <-ctx.Done():
            return
        case <-ticker.C:
            _ = g.Renew(ctx, g.Key, g.Token, g.TTL)
        }
    }
}
\`\`\`

## 2. 租约边界与数学推导

设单程网络抖动上界为 $\\Delta$，进程最长 STW 停顿为 $\\tau_{\\max}$，续租周期为 $T_{\\text{renew}}$，租约有效期为 $T_{\\text{lease}}$。为了在非分区场景下不发生误过期，需要满足：

$$
T_{\\text{lease}} > T_{\\text{renew}} + 2\\Delta + \\tau_{\\max}
$$

而在真正落库（例如更新 MySQL 订单状态）时，应额外校验单调递增的栅栏令牌（Fencing Token）：

$$
\\text{token}_{\\text{curr}} > \\text{token}_{\\text{committed}}
$$

## 3. 常见实现对比

| 方案 | 防误删他锁 | 抗 GC 停顿 | 额外改造成本 |
| --- | --- | --- | --- |
| 基础 SET NX + Lua 释放 | 支持 | 不支持 | 低 |
| 看门狗自动续租 | 支持 | 部分缓解 | 中 |
| 锁服务 + 存储层 Fencing Token | 支持 | 支持 | 需加版本号列 |

## 4. 工程落地建议

1. 把锁的 \`TTL\`、续租周期和业务超时统一收口到同一份配置里，避免下游超时大于锁租约。
2. 每次释放锁都用 Lua 比较 \`GET key == token\`，绝不直接 \`DEL\`。
3. 如果想看日常小工具里的轻量化重试写法，可以参考 [[给桌面小屏做一个番茄钟]]。
`,
    "utf8"
  );

  // 3. Coverless essay (pure typography card)
  fs.writeFileSync(
    path.join(demoVaultDir, "生活随笔/雨后傍晚的散步记录.md"),
    `---
title: 雨后傍晚的散步记录
date: 2026-12-12
slug: evening-walk-after-rain
tags: [日常, 思考]
keywords: [雨后, 散步, 写作习惯]
publish: true
---

下了一下午的细雨，傍晚出门时空气像洗过一样清透。路灯刚亮起来，湿漉漉的沥青路面上映出一层淡青和灰蓝。

这半年慢慢养成了一个习惯：写完一段折腾记录或技术复盘，不急着发，先放进写作库里沉淀两天。回头再看时，删掉一半啰嗦的铺垫，只留下几年后自己检索时真正用得上的上下文。

好的个人博客大概也是这样——平时安静地待在角落，需要翻找旧笔记的时候，一眼就能定位到那一年的那一篇。
`,
    "utf8"
  );

  // 4. Research note (shows multi-category ordering)
  fs.writeFileSync(
    path.join(demoVaultDir, "科研笔记/推荐系统/多任务学习中的负迁移与 PLE 结构笔记.md"),
    `---
title: 多任务学习中的负迁移与 PLE 结构笔记
date: 2026-12-05
slug: mtl-ple-notes
tags: [多任务学习]
keywords: [PLE, MMoE, 负迁移, 跷跷板效应, 推荐系统]
publish: true
---

在点击率（CTR）与转化率（CVR）联合建模中，共享底层表示常常引发跷跷板效应。PLE 通过显式区分任务专属专家与共享专家，在多层门控网络中逐步解耦梯度冲突。

对于任务 $k$ 的第 $j$ 层门控输出，其加权融合形式可写为：

$$
g^k(x) = w^k(x) \\cdot S^k(x), \\quad w^k(x) = \\text{Softmax}\\left(W_g^k x\\right)
$$

实际复现时重点观察任务相关性较低场景下共享专家的梯度方差，以及门控网络是否出现坍缩。
`,
    "utf8"
  );

  // 5. Unpublished private draft (MUST NEVER leak into preview or search)
  fs.writeFileSync(
    path.join(demoVaultDir, "草稿箱/私密测试草稿绝对不能泄露.md"),
    `---
title: 私密测试草稿绝对不能泄露
date: 2026-12-27
publish: true
---

这条内容位于草稿箱，即使误标 publish: true 也绝对不允许出现在站点、搜索或 RSS 中。
`,
    "utf8"
  );
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  const target = process.argv[2]
    ? path.resolve(process.argv[2])
    : path.join(SITE_ROOT, ".preview", "demo-vault");
  createDemoVault(target);
  console.log(`已生成隔离样例库: ${target}`);
}
