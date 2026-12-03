# 知识图谱 K12 · 开源版

把小学到高中的知识点串成一张可点击的「技能树」：先修关系、年级关卡、知识点详情和配套题库，全部在浏览器里运行。

- 在线演示：<https://xfhr.work/kg/>
- 数据规模：11 学科 · 4,234 个知识点 · 6,671 条先修关系 · 17,104 道题
- 零后端、零 npm 依赖：构建后就是一组静态文件，可以放到任何静态托管上

## 功能

- **技能树**：按「学科 → 年级」展示知识点。先修和课程顺序满足后才能点亮；完成本年级 25% 自动解锁下一年级。支持撤销、自由模式、进度码导出/导入。
- **浏览**：按关键词、学科、年级、领域筛选知识点，查看掌握标准、诊断题和配套练习。
- **图谱**：从任一知识点出发，查看它的先修和后续关系。
- **公开版进度**：只保存在本机浏览器（localStorage + IndexedDB），不上传服务器；换设备用进度码迁移。
- **移动端**：手机 / iPad 自适应，可添加到主屏幕。

## 快速开始

需要 Node.js 18+，不需要安装任何依赖。

```bash
node build-public.mjs     # 生成 public/（明文 JSON）
node serve-public.mjs     # 本地预览
# 打开 http://127.0.0.1:8080/
```

也可以直接用任意静态服务器指向 `public/`：

```bash
python3 -m http.server 8080 -d public
# 或 npx serve public
```

## 部署

### 方式一：DSH（DeepSeek Harness）

DSH 是开发代理，不提供静态托管；可以让它在自己的工作区里构建、预览，或把产物同步到你的服务器。

1. 在 DSH 中打开本仓库目录。
2. 让 DSH 执行：

   ```bash
   node build-public.mjs
   node serve-public.mjs
   ```

3. DSH 终端会输出 `http://127.0.0.1:8080/`，在浏览器打开即可。
4. 要发到自己的服务器，让 DSH 执行（把用户名、主机、路径换成你的）：

   ```bash
   tar -czf kg-public.tar.gz public
   scp kg-public.tar.gz user@your-server:/tmp/
   ssh user@your-server 'sudo rm -rf /var/www/html/kg && sudo mkdir -p /var/www/html/kg && sudo tar -xzf /tmp/kg-public.tar.gz -C /var/www/html/kg --strip-components=1'
   ```

   如果服务器用 Nginx，把 `/kg/` 指到 `public/` 所在目录即可，参考下面的 Nginx 配置。

### 方式二：WorkBuddy

WorkBuddy 支持把本地 HTML 目录「轻量发布」成在线链接，也支持把单端口 HTTP 服务「发布为应用」。

1. 先构建：

   ```bash
   node build-public.mjs
   ```

2. 打开 WorkBuddy，选择 **轻量发布 / 发布为网站**，目录选择 `public/`（里面必须有 `index.html`），发布后会得到在线链接。
3. 如果使用 **发布为应用**，在项目里启动单端口服务：

   ```bash
   node serve-public.mjs
   ```

   然后把 `http://127.0.0.1:8080` 作为应用地址发布。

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

### 方式四：自己的服务器 / Nginx

```bash
node build-public.mjs
rsync -av public/ user@your-server:/var/www/html/kg/
```

Nginx：

```nginx
location /kg/ {
    alias /var/www/html/kg/;
    index index.html;
    try_files $uri $uri/ /kg/index.html;
}
```

公开版不需要任何 API、数据库或环境变量。

## 目录

```text
.
├─ build-public.mjs        # 清洗数据 → public/
├─ serve-public.mjs        # 零依赖静态预览服务器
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
