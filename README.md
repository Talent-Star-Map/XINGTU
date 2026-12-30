# ✦ 星图 —— 岗位能力图谱动态演化与分析系统

基于多源异构数据 + 大模型 + 知识图谱，新一代信息技术领域岗位能力分析平台。

升级已有站点先核对[试用版发布与回退](ops/commercial-rollout.md)，确认岗位展示、保存回执的三张增量表和前后端版本一致。

新服务器六服务部署、数据盘布局和 SSH 访问方式见 [新服务器 Docker 部署](deploy/newserver/README.md)。运行凭据和数据库备份不通过 Git 共享。

团队连接新机：首次双击 [Setup.cmd](deploy/team-access/Setup.cmd)，以后使用桌面 `XINGTU Web` / `XINGTU Graph`，连接在后台自动重连。Navicat、Neo4j Desktop 与本地热重载开发配置见 [团队便捷连接](deploy/team-access/README.md)。

小星在网页内提供连续动作陪伴。浏览器切到后台后仍需桌面陪伴时，使用 [浏览器联动扩展](browser-companion/README.md) 与 [本地宿主](desktop-companion/README.md)；普通访客无需安装即可使用网页小星。

---

## 快速开始

从仓库根目录开始。以下两种方式都连接自己机器上的 MySQL。

```bash
git clone https://github.com/Talent-Star-Map/XINGTU.git
cd XINGTU
```

首次启动前，复制根目录的 [.env.example](.env.example) 为 `.env`，并复制 [backend/.env.example](backend/.env.example) 为 `backend/.env`。如已有配置，请直接编辑相应文件。填写以下三项，真实值保存在本机。

| 文件 | 配置项 | 本地设置 |
|---|---|---|
| `.env` | `MYSQL_ROOT_PASSWORD` | 为本地开发数据库生成随机密码。下方连接串中的 `<密码>` 替换成同一密码；可选仅由字母和数字组成的随机值，避免 URL 转义。 |
| `backend/.env` | `DATABASE_URL` | 按下方所选启动方式填写完整连接串。 |
| `backend/.env` | `JWT_SECRET` | 单独生成至少 32 个字符的随机密钥。 |

### 方式一：全部服务在 Docker 中运行

在 `backend/.env` 填写 `DATABASE_URL=mysql+pymysql://root:<密码>@mysql:3306/xingtu`。这里的 `mysql` 是 Compose 网络内的服务名。回到仓库根目录执行：

```bash
docker compose config --quiet
docker compose up -d --wait mysql
docker compose up -d --build api frontend
```

浏览器打开 http://localhost:3000 。

### 方式二：数据库在 Docker 中，前后端在本机开发

在 `backend/.env` 填写 `DATABASE_URL=mysql+pymysql://root:<密码>@127.0.0.1:3308/xingtu`。容器内 MySQL 的 3306 端口映射到本机的 3308 端口。

在仓库根目录打开第一个终端，启动数据库和 API：

```bash
docker compose config --quiet
docker compose up -d --wait mysql
cd backend
python -m pip install -r requirements.txt
python -m uvicorn main:app --host 127.0.0.1 --port 8081 --reload
```

在仓库根目录打开第二个终端，启动前端：

```bash
cd frontend
npm ci
npm run dev
```

开发页面为 http://localhost:5173 。在 `frontend` 下执行 `npm run typecheck` 可单独检查类型；`npm run build` 会准备面试资源、检查类型并打包。

---

## 本地演示账号

仅在隔离的本地开发库中导入下方种子数据。公开的示例口令只供本机演示，部署到共享或公网环境时请使用独立账户和凭据。

| 角色 | 邮箱 | 密码 | 用户名 |
|---|---|---|---|
| 求职者 | xing@test.com | Xing123 | Xing |
| 企业 | tu@test.com | Tu123 | Tu |
| 管理员 | admin@xingtu.com | Admin1234 | 系统管理员 |

> 管理员端入口在角色选择页底部"管理员入口"按钮。质检功能（数据质量报告、准确率测试等）已集中到管理员端，求职端/企业端不再展示。
> 账号通过 `backend/sql/seed_users.sql` 和 `backend/sql/seed_admin.sql` 初始化，幂等可重复执行。

---

## 服务地址

| 服务 | 全部服务在 Docker 中 | 本机开发前后端 |
|---|---|---|
| 浏览器前端 | http://localhost:3000 | http://localhost:5173 |
| 本机访问 API | http://localhost:8081 | http://localhost:8081 |
| 后端连接 MySQL | `mysql:3306` | `127.0.0.1:3308` |
| 本机数据库客户端连接 MySQL | `127.0.0.1:3308` | `127.0.0.1:3308` |

需要连接团队环境的成员，按[团队便捷连接说明](deploy/team-access/README.md)配置 SSH 隧道；服务器部署参考[新服务器 Docker 部署](deploy/newserver/README.md)。

---

## 数据库表结构

| 表名 | 用途 | ORM 模型 |
|---|---|---|
| `jobs` | 爬虫整合主表（31 列，求职者端浏览市场岗位/文章） | `database.py::CrawledJob` |
| `enterprise_jobs` | 企业端发布岗位表（14 列，企业端 TalentSearch/JobManage/Dashboard） | `database.py::Job` |
| `jobseekers` | 求职者账号表 | `database.py::Jobseeker` |
| `enterprises` | 企业端账号表 | `database.py::Enterprise` |
| `admins` | 管理员账号表 | `database.py::Admin` |
| `match_records` | 人岗匹配记录表 | `database.py::MatchRecord` |
| `verify_codes` | 验证码表 | `database.py::VerifyCode` |
| `user_skills` | 用户已掌握技能（按岗位区分） | SQL 直接操作 |
| `diagnosis_history` | 诊断历史记录（含完整技能数据） | SQL 直接操作 |
| `learning_progress` | 学习进度（按用户+岗位+技能） | SQL 直接操作 |
| `skill_resources` | 技能学习资源（管理员后台维护，33 技能 88 条） | `database.py::SkillResource` |
| `llm_configs` | 模型配置表（管理员端「模型配置」页面维护，LLM 路由层读取） | `database.py::LlmConfig` |
| `resumes` | 简历主表（求职者端简历中心） | `database.py::Resume` |
| `resume_sections` | 简历区块内容（content 存 JSON） | `database.py::ResumeSection` |
| `resume_shares` | 简历分享链接（token/有效期/访问次数） | `database.py::ResumeShare` |
| `resume_templates` | 简历模板（50 套，管理员上下架） | `database.py::ResumeTemplate` |

> ⚠️ **注意 `jobs` 和 `enterprise_jobs` 是两张不同的表**：
> - `jobs` = 爬虫采集的真实市场岗位（求职者端浏览）
> - `enterprise_jobs` = 企业自己发布的岗位（企业端管理）
> - 命名刻意区分以避免冲突，前后端引用时务必看准

---

## 种子数据 SQL 脚本

在本地 API 首次启动并建表后，可在连接本地 `xingtu` 数据库的 Navicat 中执行 `backend/sql/` 下的演示脚本：

| 脚本 | 作用 |
|---|---|
| `seed_users.sql` | 求职者 Xing/Xing123 + 企业端 Tu/Tu123 测试账号 |
| `seed_admin.sql` | 默认管理员 admin@xingtu.com / Admin1234 |
| `seed_rcx.sql` | 企业端测试数据：10 求职者 + 10 岗位(enterprise_jobs) + 10 匹配记录 |
| `seed_jobs.sql` | 爬虫主表(jobs) 15 条种子岗位数据 |

密码哈希说明：脚本中的密码用 `bcrypt(salt_rounds=12)` 预计算，后端 `auth.py` 用 `bcrypt.checkpw` 校验，完全兼容。

重置密码命令：
```bash
python -c "import bcrypt; print(bcrypt.hashpw('新密码'.encode(), bcrypt.gensalt()).decode())"
```

---

## ⚠️ 不要提交依赖到仓库

已通过 `.gitignore` 排除 `node_modules/`、`dist/`、`*.db`，各自本地安装即可。

---

## 准确率验证（离线可复现）

后端三项核心指标（JD 解析 / 简历提取 / 人岗匹配）各有独立验证脚本，纯 Python 直跑，**不依赖数据库、网络与 LLM**：

```bash
cd backend
python tests/test_jd_parser.py      # JD 技能解析   F1 0.9553（104 条 JD）
python tests/test_resume.py         # 简历技能提取   F1 0.9633（100 条简历）
python tests/test_resume_fields.py  # 简历字段提取   61 项（姓名/手机/邮箱/学校/经历分条）
python tests/test_resume_gen.py     # AI 生成不编造  57 项（事实取自资料 + 润色校验）
python tests/test_resume_import.py  # 导入映射防脏   21 项（自我评价不会变成工作经历）
python tests/test_resume_formats.py # 简历格式覆盖   5 项（图片/扫描 PDF/.doc；缺 OCR 依赖时 SKIP）
python tests/test_job_agent.py      # 人岗匹配       Top-5 1.0000 / MRR 0.9525（全量约 7 分钟，--quick 更快）
python tests/test_our_modules.py    # 纯函数单测     20 PASS
python tests/test_quality.py        # 质检模块单测   14 PASS
```

`test_resume_formats.py` 需要可选依赖（RapidOCR / LibreOffice / Word 任一），缺失的用例记 SKIP 不记 FAIL，换机器不会莫名其妙变红。

测试集在 `backend/test_data/`（104 条 JD + 100 条简历 + 100 组匹配对），口径细节见 `docs/JOBMATCH-LOGIC.md` 与各脚本头部注释。

权限校验需要连库（先按上文起好后端依赖的 MySQL）：

```bash
cd backend
python tests/test_authz.py         # 未登录 / 角色错误 / 越权访问 35 项
```

## 提交前自检

CI 的 `Credential check` 会扫描所有已跟踪文件，扫到疑似明文凭据就整条流水线失败。推送前本地跑一遍，省一次「推上去才红」的来回：

```bash
python scripts/check_repository_secrets.py    # 输出 0 finding(s) 才算过
```

连接串里的占位密码统一写 `REMOVED_SECRET`（脚本显式排除该标记），测试要用的密钥现生成或写占位常量，不要提交像真实凭据的字面量。

---

## 技术栈

React + Vite + TypeScript + FastAPI + SQLAlchemy + MySQL + Docker
