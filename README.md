# 知识图谱 K12 · 开源版

把小学到高中的知识点串成一张可点击的「技能树」：先修关系、年级关卡、知识点详情和配套题库，全部在浏览器里运行。

- 在线演示：<https://xfhr.work/kg/>
- 数据规模：11 学科 · 4,234 个知识点 · 6,671 条先修关系 · 17,104 道题
- 零后端、零 npm 依赖：构建后就是一组静态文件，可以放到任何静态托管上

## 功能

- **技能树**：按「学科 → 年级」展示知识点。先修和课程顺序满足后才能点亮；完成本年级 25% 自动解锁下一年级。支持撤销、自由模式、进度码导出/导入。
- **浏览**：按关键词、学科、年级、领域筛选知识点，查看掌握标准、诊断题和配套练习。
- **图谱**：从任一知识点出发，查看它的先修和后续关系。
- **公开版进度**：默认只保存在本机浏览器（localStorage + IndexedDB），不上传服务器；换设备可以用进度码迁移。
- **免注册同步码**：不建账号，生成一串同步码，在另一台设备输入同一串码即可同步。服务器只保存 AES-GCM 密文，同步码本身不会上传。
- **移动端**：手机 / iPad 自适应，可添加到主屏幕。

## 快速开始

需要 Node.js 18+，不需要安装任何依赖。

```bash
node build-public.mjs     # 生成 public/（明文 JSON）
node serve-public.mjs     # 本地预览（仅本机进度）
# 打开 http://127.0.0.1:8080/
```

想同时测试跨设备同步码，用内置同步服务（静态站 + API 单端口）：

```bash
STATIC_DIR=public PORT=8080 node sync-server.mjs
# 打开 http://127.0.0.1:8080/
```

PowerShell：

```powershell
$env:STATIC_DIR='public'; $env:PORT='8080'; node sync-server.mjs
```

也可以直接用任意静态服务器指向 `public/`：

```bash
python3 -m http.server 8080 -d public
# 或 npx serve public
```

## 免注册同步码

公开版不建账号。点右上角「同步」：

1. **生成同步码**：得到类似 `KG-XXXX-XXXX-XXXX-XXXX-XXXX` 的一串码。当前进度会加密上传。
2. **换设备**：在新设备打开同一个站点，点「同步」→ 输入这串码，进度就会拉下来。
3. 之后每次点亮知识点，会自动同步；断网时只写本机，联网后再补。

- 同步码是唯一的钥匙，**丢失后无法找回**。
- 服务器只保存 AES-GCM 密文；同步码本身不会上传，服务器无法读懂进度。
- 同步 API 是 `sync-server.mjs`（零依赖）。只部署静态文件（例如 GitHub Pages）时，同步码不可用，进度仍按本机保存。
- 数据目录默认为 `./data`，每个同步码一个 `<token>.json`（token 是同步码的 SHA-256）。

## 部署

### 方式一：DSH（DeepSeek Harness）

DSH 是开发代理，不提供静态托管；可以让它在自己的工作区里构建、预览，或把产物同步到你的服务器。

1. 在 DSH 中打开本仓库目录。
2. 让 DSH 执行（带同步码）：

   ```bash
   node build-public.mjs
   STATIC_DIR=public PORT=8080 node sync-server.mjs
   ```

   如果只预览、不需要同步，把第二行换成 `node serve-public.mjs`。

3. DSH 终端会输出 `http://127.0.0.1:8080/`，在浏览器打开即可。
4. 要发到自己的服务器，让 DSH 执行（把用户名、主机、路径换成你的）：

   ```bash
   tar -czf kg-public.tar.gz public
   scp kg-public.tar.gz user@your-server:/tmp/
   ssh user@your-server 'sudo rm -rf /var/www/html/kg && sudo mkdir -p /var/www/html/kg && sudo tar -xzf /tmp/kg-public.tar.gz -C /var/www/html/kg'
   ```

   同步服务按下面的「服务器 / Nginx」部署。

### 方式二：WorkBuddy

WorkBuddy 支持把单端口 HTTP 服务「发布为应用」，静态文件、数据目录和同步 API 可以一起带上。

1. 先构建并启动单端口服务：

   ```bash
   node build-public.mjs
   STATIC_DIR=public PORT=8080 node sync-server.mjs
   ```

2. 在 WorkBuddy 里选择 **发布为应用**，项目类型选「单端口 HTTP 服务 / 静态网站」，地址填 `http://127.0.0.1:8080`，按向导发布。
3. 如果 WorkBuddy 的「轻量发布」支持上传整个目录，也可以直接选 `public/`；如果只支持单个 HTML 文件，请用上面的「发布为应用」。
4. 只用轻量发布静态目录时，同步码不可用（没有 API）；用户仍可本机保存和用进度码迁移。

参考：WorkBuddy [轻量发布](https://www.workbuddy.cn/docs/workbuddy/From-Beginner-to-Expert-Guide/Function-Description/Library/Lightweight-Publish)、[网站应用发布](https://www.codebuddy.cn/docs/workbuddy/From-Beginner-to-Expert-Guide/Function-Description/App-Publishing/Web-App)。

### 方式三：GitHub Pages

本仓库的 `gh-pages` 分支已经放了构建好的公开站，不依赖 Actions 权限：

1. 仓库 **Settings → Pages → Build and deployment** 选择 **Deploy from a branch**。
2. 分支选 `gh-pages`，目录选 `/ (root)`，保存。
3. 访问 `https://<你的用户名>.github.io/<仓库名>/`。

更新线上页面：

```bash
node build-public.mjs
git checkout gh-pages
# 把 public/ 的内容覆盖到分支根目录，提交并 push
git checkout main
```

公开版使用相对路径，放在仓库子路径下也能正常工作。

> GitHub Pages 只能托管静态文件，没有 `sync-server`，所以同步码不可用；用户仍可本机保存、用进度码迁移。需要同步码时把同步服务部署到任何 Node 主机，并把站点的 `api/sync` 反代过去。

### 方式四：自己的服务器 / Nginx

静态文件和同步 API 分开部署：

```bash
node build-public.mjs
rsync -av public/ user@your-server:/var/www/html/kg/

# 同步服务（API only）
PORT=4521 DATA_DIR=/opt/kg-sync/data node sync-server.mjs
```

Nginx：

```nginx
location /kg/ {
    alias /var/www/html/kg/;
    index index.html;
    try_files $uri $uri/ /kg/index.html;
}

location /kg/api/ {
    access_log off;
    proxy_pass http://127.0.0.1:4521/;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
    client_max_body_size 1m;
}
```

也可以把 `sync-server.mjs` 交给 systemd 常驻，示例见 [`deploy/kg-sync.service`](deploy/kg-sync.service) 和 [`deploy/nginx-kg-sync.conf`](deploy/nginx-kg-sync.conf)。

如果不需要同步码，只部署 `public/` 静态文件即可，不需要任何后端。

## 目录

```text
.
├─ build-public.mjs        # 清洗数据 → public/
├─ serve-public.mjs        # 零依赖静态预览服务器（仅本机进度）
├─ sync-server.mjs         # 免注册同步码服务（可同时托管 public/）
├─ deploy/                 # systemd / Nginx 示例
├─ site/                   # 前端源码（HTML / CSS / JS）
├─ data_topics.json        # 知识点原始数据
├─ data_dependencies.json  # 先修关系
├─ data_questions_*.json   # 分学科题库
├─ data_cn-curriculum-standards.json
└─ public/                 # 构建产物（gitignore）
```

## 数据与许可

- **代码**：MIT，见 [LICENSE](LICENSE)。
- **知识点 / 题库数据**：来自开源项目 [cn-math-taxonomy](https://github.com/xiaoyang111222/cn-math-taxonomy)（作者 肖杨），按 **CC BY-NC 4.0** 使用，仅限非商业用途，必须保留署名。详见 [NOTICE.md](NOTICE.md)。
- 本项目对原始数据做了字段清洗、结构化、前端展示和技能树逻辑等修改；修改后的数据同样遵循 CC BY-NC 4.0。
- 如果你的用途是商业产品，请先联系数据原作者获得授权。

## 开发说明

- 前端无框架、无构建工具，`site/app.js` 是单文件应用。
- `build-public.mjs` 会校验并清洗原始 JSON，生成 `public/data/core.json`、`q-*.json` 和 `meta.json`。
- 修改 `site/` 后重新执行 `node build-public.mjs`。
- 公开版通过 `public/index.html` 里的 `<meta name="kg-public" content="1">` 切换为明文数据模式；私有加密版复用同一份前端代码。

## 致谢

- 数据：[cn-math-taxonomy](https://github.com/xiaoyang111222/cn-math-taxonomy) / 肖杨
- 字体与图标：系统字体、项目自带 SVG / PNG
