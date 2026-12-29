# 时缝之战 · 轮抓、建卡与对局

圣杯杀「时缝之战」的网页工具。

新前端（`client/`）的进度和待办见 [TODO.md](TODO.md)。

- **轮抓**：模拟轮抓，其余座位由AI代抓；10抓留7。
- **建卡**：幻身卡、篡者卡，按模板导出 txt。
- **单人对战 AI**：选一组当自己的角色（只操作幻身、只操作篡者或两个都操作），其他组全部由AI操作。
- **对局（本地测试）**：一个人同时扮演GM和所有组，熟悉回合、行动点、地图、宣战与战斗流程。
- **联机**：玩家从首页选房间，输入昵称后自动入座，也可以观战。主持人可选择仅轮抓与结算，或接着建卡和对局。
- **轮抓回顾**：独立页面（`review.html`），导入导出的包记录 TXT / JSON，按抓分页回看每个包的全部卡牌与有效高稀有度；也可在顶栏点「轮抓回顾」进入。
- **轮抓推演台**：独立页面（`deduce.html`），导入多个座位的包记录 TXT / JSON，按「座位 × 轮次」推演每抓候选并支持确定 / 排除传播；可在顶栏点「轮抓推演」进入。

## 两种用法

- **直接打开 `index.html`**：单机使用，全部在浏览器里运算，数据存在浏览器里。
- **服务器版**（推荐）：洗牌、抽牌、结算、AI 全部在服务器上运算，玩家只收到自己能看到的信息；单人对战也在服务器上跑，关掉网页再打开可以接着打。

## 本机运行服务器

需要 Node.js 22.13 或以上，不需要 `npm install`：

```powershell
node server/server.js --gm 你的GM密码 --port 8080
```

然后打开 http://localhost:8080 。存档在 `data/` 目录。

玩家用同一浏览器打开服务器地址时，会尝试恢复原来的身份。断线满 200 秒后座位会释放，如果回来时原位已被占用，服务器会寻找可用的座位。

## 设置群友主持账号

管理员可以留空 GM 账号，使用服务器的 `GM_KEY` 登录。群友主持账号使用单独的账号和密码，可管理自己创建的房间，也可受邀主持共享房间。

- `GM_HOSTS_JSON` 是由 `{ "name", "salt", "hash" }` 对象组成的 JSON 数组。`name` 接受 2 至 24 个小写英文字母、数字、连字符或下划线。
- 使用 `crypto.randomBytes(16).toString('hex')` 生成每个账号的 `salt`，再用 `crypto.scryptSync(password, salt, 32).toString('hex')` 计算 `hash`。环境变量只填写盐和哈希。
- `GM_HOST_SHARED_ROOMS` 可填写用逗号分隔的房间号。群友主持人可开局和管理这些房间的座位。共享房间的删除与服务器素材库的写入由管理员负责。

设置环境变量后重启 Node.js 服务。群友在首页「账号与主持设置」中填写账号和密码登录。

## 部署到服务器

见 [deploy/部署说明.md](deploy/部署说明.md)（香港服务器，一键脚本）。

## 目录

| 路径 | 内容 |
|---|---|
| `index.html` | 整个前端，也是规则引擎的唯一来源（服务器启动时从这里加载同一份引擎） |
| `review.html` | 轮抓回顾独立页面：导入包记录 TXT / JSON，按抓分页回看（服务器地址 `/review`） |
| `deduce.html` | 轮抓推演台独立页面：导入多座位包记录 TXT / JSON，按座位 × 轮次推演候选（服务器地址 `/deduce`） |
| `server/server.js` | 服务器：接口、推送、AI、存档 |
| `server/test/smoke.js` | 端到端测试：`node server/test/smoke.js` |
| `server/test/gmtools.js` | 轮抓记录 / 手动结算 / GM 指定抓 / 观战视角：`node server/test/gmtools.js` |
| `server/test/scripts.js` | 技能脚本的测试（每份脚本一条用例）：`node server/test/scripts.js` |
| `server/tools/skillscripts.js` | 技能自动化覆盖率；加能力名可查正文指纹，写脚本时用 |
| `server/tools/selfplay.js` | AI 自动对打，估计每项能力的强弱：`node server/tools/selfplay.js --games 4000` |
| `server/tools/drafttrain.js` | 训练轮抓 AI 抓什么技能：`play` 跑对打、`fit` 算每项能力的强弱、`duel` 让新旧 AI 同桌比；结果写在 index.html 的 `BRAIN_W` |
| `deploy/` | 部署脚本、nginx 和 systemd 配置 |
