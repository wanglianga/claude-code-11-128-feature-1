# E2E（开发期浏览器验证）

这些脚本使用 Playwright + 真实 Chromium 验证构建产物，不参与运行时，也不是交付物的一部分。

前置：

- 已安装 `playwright`（能被 `require('playwright')` 解析，或在 `/tmp/pw128/node_modules/playwright`、
  `/tmp/npm-cache/_npx/playwright-root/node_modules/playwright` 下；
  可用 `npm i -D playwright && npx playwright install chromium` 安装到项目内）。
- 已启动构建产物服务：`npm run build && node server.mjs`（默认 `http://127.0.0.1:4173`）。
- 容器内若缺少 Chromium 系统库，可把 Debian bookworm 的 `libxcomposite1 libxdamage1 libxfixes3
  libxrandr2 libatk1.0-0 libatk-bridge2.0-0 libatspi2.0-0 libdrm2 libgbm1 libxkbcommon0 libxi6
  libxrender1 libwayland-client0 libwayland-server0` 用 `apt-get download` 下载并 `dpkg-deb -x`
  解到本地目录，运行时 `LD_LIBRARY_PATH=<解包目录>/usr/lib/x86_64-linux-gnu`；
  也可用 `CHROME_BIN` 指向已有 Chromium（或 Playwright 的 headless shell）。

运行：

```bash
node e2e/playwright.mjs [baseUrl]       # 主流程 13 项（默认 http://127.0.0.1:4173）
node e2e/scenarios.mjs                  # 扩展流程 9 项（含冻结桌面 / 重开一致 / 存档恢复 / 宽相对比）
node e2e/portals.mjs                    # 传送门专项 17 项（门对渲染、预算停止、穿门日志、拖拽建对、撤销/重做）
node e2e/undetermined.mjs               # 同刻双接触 → 未定暂停
```

本环境（Debian 12 容器、Playwright 1.49 + Chromium 1148 headless shell、本地解包的系统库）
对最终构建的实际执行结果：

- `e2e/playwright.mjs`：`13/13` 通过（4 个关卡标签、直接/反弹关卡成功、单步精确 +1/240、存档与刷新恢复、无控制台错误）。
- `e2e/scenarios.mjs`：`9/9` 通过（诊断表、编辑后冻结横幅、冻结桌面重开一致、存档恢复物理时间）。
- `e2e/portals.mjs`：`17/17` 通过（传送门标签与 fuchsia 门体像素、预算 3 次后「穿门预算停止」、
  3 条穿门日志含门号/入出位置/s/速度/时刻、穿门指标=3、拖拽创建第二对、Ctrl+Z 撤销与 Ctrl+Shift+Z 重做、无控制台错误）。
- `e2e/undetermined.mjs`：进入「接触未定」，列出 2 个候选，自动判定接触 0 条，控制台错误 0。
