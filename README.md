# 时缝之战 · 轮抓、建卡与对局

圣杯杀「时缝之战」的网页工具。

新前端（`client/`）的进度和待办见 [TODO.md](TODO.md)。

- **轮抓**：模拟轮抓，其余座位由AI代抓；10抓留7。
- **建卡**：幻身卡、篡者卡，按模板导出 txt。
- **单人对战 AI**：选一组当自己的角色（只操作幻身、只操作篡者或两个都操作），其他组全部由AI操作。
- **对局（本地测试）**：一个人同时扮演GM和所有组，熟悉回合、行动点、地图、宣战与战斗流程。
- **联机**：玩家从首页选房间，输入昵称后自动入座，也可以观战。主持人可选择仅轮抓与结算，或接着建卡和对局。
- **喵式轮抽法**：建房时选「轮抓规则」，或由主持人在等待开局时开关。包里有能拿的 ★ 却没拿，整场只能有一次；抓完后主持人点「开始扰动」，每个人抓到的一整组随机换给别人，没有人拿回自己的。
- **轮抓回顾**：独立页面（`review.html`），导入导出的包记录 TXT / JSON，按抓分页回看每个包的全部卡牌与有效高稀有度；也可在顶栏点「轮抓回顾」进入。
- **轮抓推演台**：独立页面（`deduce.html`），导入多个座位的包记录 TXT / JSON，按「座位 × 轮次」推演每抓候选并支持确定 / 排除传播；可在顶栏点「轮抓推演」进入。

## 两种用法

- **离线单机**可直接打开根目录的 `index.html`。请保留同级的 `engine/` 和 `assets/` 目录。旧界面通过相对路径加载本地引擎，内置素材库保存在页面里，无需联网。
- **服务器版**（推荐）：洗牌、抽牌、结算、AI 全部在服务器上运算，玩家只收到自己能看到的信息；单人对战也在服务器上跑，关掉网页再打开可以接着打。

## 构建和运行

需要 Node.js 22.13 或以上。服务器只用 Node.js 内置模块。首次构建新前端时，在项目根目录运行以下命令。

```powershell
npm --prefix client ci
npm --prefix client run build
node server/server.js --host 127.0.0.1 --port 8080 --gm 你的GM密码
```

打开 [首页](http://127.0.0.1:8080/) 使用新前端，或打开 [旧界面](http://127.0.0.1:8080/legacy)（也可用 `/legacy.html`）。如果启动时缺少 `client/dist/index.html`，首页会自动显示旧界面。更新前端后请重新构建并重启服务器。默认存档目录为 `data/`。

玩家用同一浏览器打开服务器地址时，会尝试恢复原来的身份。断线后座位默认保留 500 秒（可用 `SEAT_GRACE_MS` 调整）。如果回来时原位已被占用，服务器会寻找可用的座位。

## 运行测试

在项目根目录逐个运行 `server/test/*.js` 下的 23 个文件。其中 `login.js` 是联机测试共用的登录辅助模块。单独运行一项可用 `node server/test/smoke.js`。

```powershell
Get-ChildItem -Path server/test/*.js -File | ForEach-Object {
  node $_.FullName
  if ($LASTEXITCODE -ne 0) { throw "测试失败 $($_.Name)" }
}
```

## 设置群友主持账号

管理员可以留空 GM 账号，使用服务器的 `GM_KEY` 登录。群友主持账号使用单独的账号和密码，可管理自己创建的房间，也可受邀主持共享房间。

- `GM_HOSTS_JSON` 是由 `{ "name", "salt", "hash" }` 对象组成的 JSON 数组。`name` 接受 2 至 24 个小写英文字母、数字、连字符或下划线。
- 使用 `crypto.randomBytes(16).toString('hex')` 生成每个账号的 `salt`，再用 `crypto.scryptSync(password, salt, 32).toString('hex')` 计算 `hash`。环境变量只填写盐和哈希。
- `GM_HOST_SHARED_ROOMS` 可填写用逗号分隔的房间号。群友主持人可开局和管理这些房间的座位。共享房间的删除与服务器素材库的写入由管理员负责。

设置环境变量后重启 Node.js 服务。群友在首页「账号与主持设置」中填写账号和密码登录。

## 部署到服务器

在 Windows 项目根目录运行 `powershell -ExecutionPolicy Bypass -File deploy/pack.ps1` 生成 `shengbeisha.tar.gz`。默认复用已有的 `client/dist/`，缺少入口文件或指定 `-Build` 时会重新构建。需要构建时请先运行 `npm --prefix client ci`。

压缩包包含 `engine/` 和 `client/dist/`。当前 `deploy/install.sh` 只复制部分目录，首次部署和更新都需要在服务器的解压目录中先执行以下命令，再按 [部署说明](deploy/部署说明.md) 运行安装脚本。

```bash
sudo mkdir -p /opt/shengbeisha/client
sudo cp -r engine /opt/shengbeisha/
sudo cp -r client/dist /opt/shengbeisha/client/
```

## 目录

| 路径 | 内容 |
|---|---|
| `engine/` | 唯一的规则引擎源码。服务器和测试通过 `engine/index.js` 加载，新前端与 `/legacy` 加载同一组脚本 |
| `client/` | 新前端，使用 Vite、React 19、TypeScript、Zustand、Motion 和 Three.js。构建产物位于 `client/dist/`，由服务器在 `/` 提供 |
| `index.html` | 旧界面（`/legacy`）及离线入口，保留内置素材库 |
| `assets/` | 地图底图、职阶图标等静态素材 |
| `review.html` | 轮抓回顾独立页面：导入包记录 TXT / JSON，按抓分页回看（服务器地址 `/review`） |
| `deduce.html` | 轮抓推演台独立页面：导入多座位包记录 TXT / JSON，按座位 × 轮次推演候选（服务器地址 `/deduce`） |
| `tutorial.html` | 战斗教程页面，截图在 `assets/tutorial/`（服务器地址 `/tutorial`，首页「准备开战」旁有入口） |
| `server/server.js` | 服务器：接口、推送、AI、存档 |
| `server/test/*.js` | 23 个测试相关文件，覆盖轮抓、建卡、规则、技能脚本、连锁、地图、联机、回顾和个人风格等 |
| `server/tools/skillscripts.js` | 技能自动化覆盖率；加能力名可查正文指纹，写脚本时用 |
| `server/tools/selfplay.js` | AI 自动对打，估计每项能力的强弱：`node server/tools/selfplay.js --games 4000` |
| `server/tools/drafttrain.js` | 训练轮抓 AI。`play` 跑对打，`fit` 算每项能力的强弱，`duel` 让新旧 AI 同桌比。引擎权重 `BRAIN_W` 位于 `engine/draft.js` |
| `deploy/` | 部署脚本、nginx 和 systemd 配置 |
