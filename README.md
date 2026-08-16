# DSH Desktop

把 DeepSeek Harness 的 Web GUI 打包成 Windows 桌面 App 的外壳。

## 它是什么

- 一个 Electron 窗口，加载本机 127.0.0.1 上由内置 dsh web 服务提供的页面。
- 窗口里渲染的 UI 与网页版 100% 一致 —— 同一个 SPA、同一个后端进程。
- 程序与数据彻底分离：程序（本目录，除 data/ 外）永不携带数据；数据放在 data/，可删、可搬、可换机。

## 功能特性

- **右侧功能栏**：IDE 式活动栏，作为扩展宿主（register 注册表）。
- **统一扩展安装器**：一个入口装三类扩展（插件 / 预设 / 技能），支持 npm 包名 / git 地址 / 本地 .tgz / .zip。
- **已安装扩展列表 + 右键删除**：列出插件 / 预设 / 技能（带类型徽标），右键删除。
- **插件弹窗**：带「可交互」的插件点击后弹出鲸歌风格面板（如皮肤中心）。
- **托盘常驻 + 关窗弹窗**：关窗最小化到托盘；鲸歌风格关窗弹窗（最小化 / 退出 / 取消，可记住）。
- **开机自启**：写入注册表 Run 键。
- **九色鲸鱼图标**：赤橙黄绿青蓝紫黑白 + 自动随系统深浅色切换。
- **鲸歌（whale-song）主题**：右栏 / 弹窗冰蓝 + 金色细线 + 半透明磨砂，亮 / 暗自适应。

## 目录结构

    dsh-desktop/
      app.manifest.json         App 身份 + 锁定的 dsh 版本 + 结构版本号
      package.json              App 依赖（@deepseek-ai/dsh 精确锁定 + electron）
      main.js                   Electron 外壳：拉起 dsh、托盘/图标/IPC/右栏注入/扩展安装卸载
      preload.js                IPC 桥（contextBridge 暴露 window.dshDesktop）
      config/app.patch.yml      App 专属定制层（随程序分发，官方同步永不覆盖）
      resources/
        bootstrap/              首次运行的 profile 种子模板
        node/                   dsh 的侧车运行时（原版 node.exe，由 download-node.js 获取）
        rightbar.css / rightbar.js        右栏样式与宿主
        close-dialog.css / close-dialog.js  关窗弹窗
        icons/                  九色鲸鱼图标
        whale.svg / icon.png / tray.png / loading.html
      scripts/
        lib.js                  共享逻辑（找 dsh、初始化、拉起、握手）
        verify-core.js          无头验证（不依赖 GUI）
        sync-upstream.js        同步上游 dsh
        export.js               导出数据
        import.js               导入数据
        build-portable.js       组装便携包（electron-builder 之外的备选）
        download-electron.js    裸 https 下载 electron 预编译包
        download-node.js        下载并解压原版 Node 运行时
        verify-bundled.js       用捆绑 Node 跑捆绑 dsh 的回归验证
      data/                     数据目录（首次运行自动生成；删除即重置）

## 运行（开发）

1. 安装依赖（拉取 electron + dsh 全家桶）：

        npm install

2. 启动：

        npm start

3. 无头自检（不依赖 GUI，建议装完先跑一次）：

        npm run verify

启动行为：双击后会先弹出"正在启动"窗口，待内置 dsh 就绪后自动加载 GUI。
冷启动（首次运行 / 杀毒软件扫描 node_modules）可能较慢，超时上限 2 分钟；
若启动失败会弹窗并附上 dsh 日志（data/logs/dsh.stderr.log）尾部，便于定位。

## 数据目录（DSH_HOME）如何工作

外壳启动时按自己所在位置动态计算数据目录，并注入环境变量 DSH_HOME：

- 默认：App 旁边的 data/（便携）。
- 若设了环境变量 DSH_HOME，则优先用它（例如指向共享的 ~/.dsh）。

因此有四种形态，程序只有一份，数据是插拔的：

| 形态 | 组成 | 用途 |
| --- | --- | --- |
| 基础版（干净） | 只发程序，不带 data/ | 首次运行自动初始化空数据 |
| 携带数据版 | 程序 + data/ | 整包搬到新电脑 = 一键转移 |
| 仅数据迁移 | 只搬 data/（或导出文件夹） | 已有安装换机器 / 换人 |
| 重置 | 删掉 data/ | 回到出厂状态 |

注意：data/profiles/node_modules 是 junction 回退链接（机器相关、启动时自动重建），
迁移/导出时无需也不应携带（export.js 已自动排除）。

## 扩展与官方同步（不丢失 App 专属改动）

dsh 本身是三层插件/补丁模型，本 App 直接复用，把"谁拥有什么"分干净：

| 层 | 拥有者 | 官方同步时 | 例子 |
| --- | --- | --- | --- |
| bundle 层（官方） | 上游 dsh，精确锁版本 | 只有 bump 版本才变 | dsh-base、dsh-web-app、全部内置插件 |
| App patch 层 | 我们，config/app.patch.yml | 永不被动 | 关闭桌面端无用的 client-hmr 等 |
| 用户层 | 用户，data/ 内 profile 的 cordis.patch.yml + dsh plugin add | 永不被动 | 用户自己装的插件和补丁 |

同步上游 dsh（bump 锁定版本 -> 重装 -> 冒烟）：

        npm run sync-upstream -- --to 0.1.0-rc.7     # 指定版本
        npm run sync-upstream                        # 取 npm 最新（需联网）
        npm run sync-upstream -- --dry-run           # 只预览不执行

App 专属文件（config/app.patch.yml、resources/bootstrap/*）不参与更新，git diff 应只看到版本号与 lockfile。

## 迁移数据

导出（排除派生的 profiles/node_modules）：

        node scripts/export.js [目标目录]

导入（已有 data/ 会先备份为 data.bak-<时间戳>）：

        node scripts/import.js <导出文件夹>

## 打包

两种方式，产物都落在 release/：

1. 正规方式（需联网、electron-builder，本机执行）：

        npm install
        npm run build          # electron-builder --win zip dir

2. 受限/离线备选（无需 electron-builder）：

        # 先确保 node_modules 里有 electron（含 dist）与 @deepseek-ai/dsh 闭包
        # 再获取 dsh 的侧车运行时（原版 Node，必需）
        node scripts/download-node.js 24.16.0
        node scripts/build-portable.js --zip

    自己打包（日常用，推荐）：

        npm run build:portable              # 增量 + 打 zip（约 1 分钟）
        node scripts/build-portable.js      # 只出目录，最快（约十几秒，不打 zip）
        node scripts/build-portable.js --full --zip   # 全量重建（大改/换 dsh 版本时）

    注意：打包前先退出正在运行的 DSH Desktop（否则会因文件占用而删不掉旧目录）。
    electron、node.exe、dsh 闭包默认只在缺失时复制；--full 强制重拷这三块。

    electron / node 预编译包可离线抓取（绕过某些代理下 undici fetch 的失败）：

        node scripts/download-electron.js <url> <out.zip>

产物：

- release/win-unpacked/ —— 免安装便携目录（整个文件夹复制到任意电脑/盘符即可）。
- release/DSH-Desktop-v0.1.0-portable-win32-x64.zip —— 便携 zip（一键转移安装包）。

## 为什么 dsh 用独立原版 Node（而不是 Electron 内嵌 Node）

Electron 内嵌 Node 的 ABI 与普通 Node 不同；dsh 依赖原生插件（node-addon-require-builtin 等）
在其下无法加载，HMR 会报 "expose-internals is required"。所以 dsh 必须跑在独立原版 Node 上：
外壳（main.js）优先用 resources/node/node.exe 拉起 dsh，Electron 只负责窗口。
该 node.exe 由 download-node.js 下载（默认 Node 24 LTS），并随程序一起打包。

## 托盘 / 右栏 / 弹窗

- **右栏**：右侧功能栏是扩展宿主（resources/rightbar.js），见"功能特性"。
- **关窗弹窗**：最小化到托盘 / 直接退出 / 取消，可选"记住我的选择"（存 data/desktop-config.json）；鲸歌风格自绘，托盘右键也有"关闭行为"子菜单可改。
- **开机自启**：按当前 exe 路径写入注册表 Run 键；便携应用移动文件夹后需重新勾选一次。
- **图标**：DeepSeek 鲸鱼（resources/whale.svg），9 色可切换 + "自动（随系统深浅色）"；图标与 wordmark 由 scripts/make-icon.js 生成，npm run icon 可重生成。

## 当前状态与已知边界

- 已验证：DSH_HOME 重定向、首次运行初始化、app.patch.yml 覆盖、动态端口握手、前端 200、__DSH_BOOT__ 注入；打包闭包完整性、0 个重解析点（junction/symlink）、复制到新路径结构完整；捆绑包回归（无 expose-internals 报错）。
- 右栏扩展安装 / 列表 / 右键删除 / 插件弹窗 / 关窗弹窗已实现并真机验证。
- 未做（后续）：自动更新、代码签名（NSIS 配置已就绪，npm run build:installer 出安装包，未签名会触发 SmartScreen 提示）。

真机冒烟（需有桌面会话）：

        $env:DSH_DESKTOP_SMOKE = '1'
        npm start            # 加载后自动退出，看控制台打印 serving URL 与 smoke 行
