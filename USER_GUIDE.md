# Skylore 使用指南

适用于 [Git 发行版 beta](https://github.com/skylore-zroy/skylore/tree/beta) · Windows x64 / Apple Silicon Mac · 按 1.0.0-beta.5 核对

Skylore 让你在一台电脑上组织多个 AI 客户端，用信箱传递任务，在看板查看进度，并在需要时进入成员的终端。任务分给谁、是否返工、何时交付，由你和团队决定。

| 你想做什么 | 从哪里开始 |
| --- | --- |
| 第一次用，想先看看界面 | [安装并打开看板](#安装并打开看板) |
| 试着发任务、收回信，不调用模型 | [跑通第一项任务](#跑通第一项任务) |
| 让一个 AI 开始工作 | [接入真实客户端](#接入真实客户端) |
| 找到某个成员、任务或原会话 | [读懂看板](#读懂看板) |
| 组织多人协作 | [组建团队](#组建团队) |
| 已经安装，想更新或回退 | [更新与回退](#更新与回退) |
| 看板离线、客户端没响应 | [排查问题](#排查问题) |

## 安装并打开看板

准备好 Git。只看独立看板或做信箱演练，无需编译 Rust，也无需配置模型账号。使用真实 AI 时，再单独安装、登录对应客户端。

### 1. 下载程序

在 Windows PowerShell 或 macOS 终端中，进入准备长期存放程序的目录，执行以下命令。

```sh
git clone --branch beta https://github.com/skylore-zroy/skylore.git
cd skylore
```

看到 `Install` 和 `Start` 文件就说明分支选对了。公开仓库的 `main` 提供说明，`beta` 提供两套系统的程序。请保留这个克隆目录，后续更新会用到它。GitHub 的 Download ZIP 缺少 Git 记录，不能代替这一步。

### 2. 安装并启动

| 系统 | 首次安装 | 以后打开看板 |
| --- | --- | --- |
| Windows x64 | 双击 `Install.cmd` | 双击 `Start.cmd` |
| macOS arm64 | 打开 `Install.command` | 打开 `Start.command` |

等安装成功再运行 Start。系统提示阻止运行时，先核对来源和文件完整性，保留系统安全防护。

首次启动时，如果本机还没有项目，Skylore 会创建 `local`。看到「项目总览」和空任务列表就算成功。已有一个项目时会打开它。多个项目时，按提示选择，或用下节的命令指定项目。

### 3. 让当前终端找到程序

如果只用 Start 打开已有看板，可以跳过。要继续下面的练习，按系统执行对应的两行命令。它们只影响当前终端，新开窗口后按需重做。

**Windows PowerShell**

```powershell
$env:Path = "$env:LOCALAPPDATA\Skylore\git\bin;$env:Path"
skylore --version
```

**macOS 终端**

```sh
export PATH="$HOME/.local/share/skylore-git/bin:$PATH"
skylore --version
```

终端应输出 `skylore` 和版本号。下文的 `skylore` 命令在两个系统上通用。项目数据与程序分开保存，建议把实际开发目录也放在发行仓库之外。

## 跑通第一项任务

下面用 `garden-demo` 做一次演练。你会扮演收发双方，**不会启动 AI，也不会消耗模型额度**。如果已有同名项目，请把下文的项目名统一换成新名字。

### 创建项目和两个信箱

```sh
skylore --project garden-demo init
skylore --project garden-demo register project
skylore --project garden-demo register writer
skylore --project garden-demo board
```

这里的 `garden-demo` 是项目，`project` 是负责决策的成员地址，`writer` 是另一个成员地址。使用不带启动命令的 `register` 登记地址时，信箱可以收信，背后没有运行模型。

### 发出任务并检查来信

```sh
skylore --project garden-demo org task-set welcome --title "欢迎文案" --member writer
skylore --project garden-demo send writer --from project --task welcome --id brief-01 --expect result "请写一句欢迎语，最多十五个字。"
skylore --project garden-demo inbox writer
```

收件箱里应有一封编号为 `brief-01` 的信。任务编号 `welcome` 把相关信件和报告串在一起。同一个任务可以有多封信，每封新信都要用新编号。

### 上报进度并回复原信

```sh
skylore --project garden-demo report --from writer --task welcome --status 开发中 --step 拟稿 "正在核对字数"
skylore --project garden-demo reply brief-01 --from writer --kind result "欢迎来到花园。"
skylore --project garden-demo inbox project
skylore --project garden-demo receipt writer brief-01
```

回信会出现在 `project` 的收件箱。对照看板和终端，你可以看到三种不同记录。

| 记录 | 回答的问题 |
| --- | --- |
| `receipt` 投递回执 | 原信有没有入箱、唤醒请求结果如何、是否收到关联回信 |
| `report` 进度上报 | 成员说自己正在做什么，下一步是什么 |
| `reply` 回信 | 收件人如何答复这封具体的信 |

### 结束演练

看完结果后，用一条总体上报记录结论。

```sh
skylore --project garden-demo report --from project --task welcome --overall --status 已结案 "欢迎语符合要求，本次演练结束。"
skylore --project garden-demo logs --task welcome
```

任务结束后可以在「任务目录」查历史。只想整理画面时，点「归档」，以后可在「已归档」恢复。归档只改变展示，不会停止进程、删除信件、代替验收或部署程序。

## 接入真实客户端

请先在终端单独启动准备使用的客户端，确认能登录并正常对话。然后进入一个你允许 AI 访问的工作目录。以下命令以当前目录 `.` 为成员工作目录，**不要在 Skylore 发行仓库里做开发**。

### 选择客户端

下面三行分别登记三个独立实例。只执行你安装过、打算使用的那一行即可。DSH 用户先把 `PROVIDER` 和 `MODEL` 替换为本机已配置的供应商和模型标识。Skylore 优先查找 `dsh-tui`，该模式需要同时提供这两项。

```sh
skylore --project garden-demo client coder codex --cwd .
skylore --project garden-demo client editor claude --cwd .
skylore --project garden-demo client helper dsh --provider PROVIDER --model MODEL --cwd .
```

- 实例是独立的收件地址。客户端负责运行会话，模型由客户端配置或登记时的 `--model` 指定。只填客户端实际支持的模型名。
- 如果程序不在当前 PATH 中，可在登记时加 `--executable` 和可信程序的完整路径。用 `skylore client --help` 查看可用选项。
- macOS 的 tmux 终端模式需要先安装 tmux。Claude Code 如需原生交互终端，可在首次登记时使用 `client editor claude --tui --cwd .`。各平台和客户端支持的接管方式会有差异，以会话页实际提供的操作为准。

### 唤醒并检查结果

以下示例使用刚登记的 `coder`。如果选了别的客户端，把各行的 `coder` 一起换成对应地址。

**从带 `--wake` 的命令开始，可能产生模型费用。** 先用一个无需改文件的任务验证连接。

```sh
skylore --project garden-demo org task-set hello --title "客户端连通验证" --member coder
skylore --project garden-demo send coder --from project --id hello-01 --task hello --wake --expect result "不要修改文件。请通过 Skylore 回复这封信，结果写 READY。"
skylore --project garden-demo receipt coder hello-01
skylore --project garden-demo session coder
skylore --project garden-demo inbox project
```

唤醒是异步的。客户端已启动、已经在终端输出文字、Project 收到正式回信，是三个不同的状态。若第一次查询仍在等待，稍后再查回执和会话，先不要重复派工。只需把消息放入信箱时，省略 `--wake`。

### 在 Codex 里使用项目看板

独立看板可以直接用 Start 打开。如果要在支持 MCP 面板的 Codex 桌面端使用插件，请在宿主里添加本地 MCP 服务，启动程序选 `node`，参数填写下表对应的 `codex.mjs` 绝对路径。将用户目录变量展开为实际路径，保存后重新加载宿主。

| 平台 | MCP 入口 |
| --- | --- |
| Windows | `%LOCALAPPDATA%\Skylore\git\bin\codex.mjs` |
| macOS | `~/.local/share/skylore-git/bin/codex.mjs` |

登记一个 Codex 工程师和把当前 Codex 对话指定为 Project 是两件事。

1. 确认项目有一个仅收信的 `project` 地址。上面的演练已建立该地址。
2. 在希望担任 Project 的 **Codex 桌面对话**中，让 Codex 用本机 Git 版执行以下命令。普通系统终端没有该对话的宿主身份。
3. 确认状态中的 `bound` 和 `current` 都为 `true`，再从该对话打开 Skylore 看板入口。

```sh
skylore --project garden-demo project-thread bind
skylore --project garden-demo project-thread status
```

如果 Codex 找不到程序，请让它使用安装位置下的完整路径。面板按当前会话匹配唯一项目，不能确认身份时请先核对绑定。不要把带临时凭据的看板链接复制到另一个会话。

## 读懂看板

### 项目总览

要回答「现在谁在做哪件事」，先在团队任务流里选任务，再选成员范围。

| 控件 | 用法 |
| --- | --- |
| 全部任务 | 选择一项任务，聚焦它的成员和传递路线。切回全部任务可对照并行工作 |
| 本轮团队 | 看参与本轮协作的人，包括尚未轮到的成员 |
| 正在活动 | 缩小到当前有活动记录的成员。人少时可切回「本轮团队」 |
| 项目全员 | 查找已登记、目前未参与任务的成员 |
| 分组背景 | 显示或隐藏分组轮廓，成员归属保持不变 |
| 预设路线 | 显示已上报的计划路径。虚线表示计划，实际进度看回执和上报 |
| 月弧 / 群岛 | 切换皮肤。用全屏放大团队任务流，用准心返回当前焦点 |

点击成员查看会话，点击任务查看摘要。看不到已完成任务时，先到下方「任务目录」按编号、标题或成员搜索，再检查「已归档」。**图上没有动画时，不能单凭这一点判断任务已结束。**

### 会话管理

找到对应成员，先看任务和会话，再选可用操作。

- **接入原生现场** 连接正在运行的客户端。切模型、确认操作和快捷键由该客户端提供。
- **恢复原生会话** 使用已记录的原生会话 ID 继续此前的对话。原会话不可用时，先查启动或恢复失败的原因。
- **只有记录** 可能是仅收信的成员，也可能是客户端尚未成功启动。先查 `session`，再决定是否需要唤醒。

在 macOS 的 tmux 现场，按 `Ctrl+B`，松开后按 `D` 可暂离。需要继续工作时重新接入即可。Windows 的终端由平台适配层提供，不使用这套 tmux 快捷键。

### 团队与工作区

这里可以核对专业组、直属成员、任务关联和工作目录。工作区用于记录代码位置。关联工作区不会自动创建 Git 分支或工作树。

## 组建团队

对一个小任务，像第一项练习那样用 `org task-set` 直接关联成员就够了。要反复做同类工作时，可以建专业组，保留组内约定，按任务选择复用或新开会话。

下面把 `writer` 加入内容组，登记一项关联该组的工作。登记关系不会唤醒成员。

```sh
skylore --project garden-demo org group-set content --title 内容组
skylore --project garden-demo org member-set writer --group content
skylore --project garden-demo org task-set notice --group content --title 公告文案
skylore --project garden-demo org show
```

`member-set` 会设置成员的完整组列表。已有多个组时，先看 `org show`，再重复使用 `--group` 一次列全。若希望把原直属任务升级为专业组，先查 `skylore org promote-task --help`，无需换任务编号。

### 一套实用的分工

| 角色 | 主要职责 |
| --- | --- |
| Project | 明确目标、边界和验收条件，攻克难点，处理分歧，向用户汇报 |
| Delivery | 需要多人协作时安排先后顺序、并行工作和交接 |
| 开发成员 | 实现、测试并提交证据，直接预约 Review |
| Review | 复用已有证据，重点核对缺陷。简单问题退回原开发，技术难题交给 Project，通过后直送 Project |

界面的运行缺陷可以由 Review 核对，视觉效果留给 Project 和用户确认。上表是协作约定，成员仍需主动发信、回信和上报。

### 定制协作规范

```sh
skylore --project garden-demo guide project --init personal
skylore --project garden-demo guide project --init project
skylore --project garden-demo guide project
```

前两条命令分别创建个人和当前项目的 Markdown 文件并返回位置，已有内容会保留。编辑后用第三条查看实际加载的规范。个人层适合写「所有项目使用中文汇报」，项目层适合写「提交页面修改时附窄屏验证结果」。普通偏好按项目、个人、官方默认的顺序采用，官方核心原则和用户明确的全局限制优先。

## 更新与回退

### 日常更新

在最初克隆的 **Skylore 程序目录** 打开终端，先检查分支和本地修改。

```sh
git branch --show-current
git status --short
```

分支为 `beta` 且第二条命令没有输出时，执行以下命令。

```sh
git pull --ff-only
```

重新打开 Start，再用 `skylore --version` 核对运行版本。已有会话可以继续使用原版本。若看板仍显示旧版，关闭旧看板，等待后台空闲后重新从 Start 打开。无需反复安装或停止正在执行任务的成员。

- **目录里只有说明文件**。确认在官方发行仓库且本地没有修改，再执行 `git fetch origin` 和 `git switch beta`。首次使用该克隆需运行 Install。
- **移动了克隆目录**。从新位置再执行一次 Install，让固定入口找到它。
- **拉取有冲突**。先保留自己的改动。不要用强制重置清理不明文件，必要时换一个空目录重新克隆。
- **旧安装包迁移**。先备份数据，再按首次安装流程克隆和安装。之后使用 Git 版的 Start，避免从旧快捷方式启动。

### 临时回退

先确认旧版本兼容当前数据，并备份数据目录。执行 `git fetch --tags origin` 和 `git tag --list`，仅选择可信的已发布版本。把下行的 `VERSION_TAG` 替换成实际标签，执行后重新打开 Start。

```sh
git switch --detach VERSION_TAG
```

要回到测试通道，执行以下命令，再打开 Start。

```sh
git switch beta
git pull --ff-only
```

回退只切换程序，不能把数据还原到以前的状态。启动器在新版本校验失败时会尝试已验证的本机副本，此时应核对实际运行的版本。

## 排查问题

| 现象 | 先检查什么 |
| --- | --- |
| 找不到 `skylore` | 确认已运行 Install，在当前终端重新执行上面的 PATH 设置。Windows 用 `Get-Command skylore`，macOS 用 `command -v skylore` 核对路径 |
| 看板打开了另一个项目 | 运行 `skylore board --list-projects`，再用 `skylore --project garden-demo board` 明确选择项目。请替换示例名 |
| 看板离线或链接过期 | 重新从 Start 或项目命令打开，避免使用旧书签。用 `skylore health` 查看后台。空闲时后台可能已正常退出 |
| 看板没有任务 | 确认项目、任务筛选、成员范围和归档状态。用 `snapshot` 对照项目数据 |
| 打开终端时提示 Node.js 错误 | 先在同一终端单独启动对应 CLI，检查它的安装、运行环境与登录状态。独立看板、宿主插件和 AI 客户端的依赖不同 |
| 原信已入箱，唤醒仍为 `not_confirmed` | 核对是否使用了 `--wake`，检查暂停范围、客户端路径、工作目录和启动日志。此时不能断言成员已经接手 |
| 终端有输出，回执仍为 `no_reply` | 检查成员是否通过 `reply` 关联了原信。终端输出和进度上报不会自动变成正式回信 |

排查上面的真实客户端示例时，可依次执行下面的只读命令。

```sh
skylore --project garden-demo receipt coder hello-01
skylore --project garden-demo logs --id hello-01
skylore --project garden-demo session coder
skylore --project garden-demo snapshot
```

只有确认原信未送达客户端、故障已排除，才由原发件人执行 `skylore --project garden-demo retry-wake coder hello-01 --from project`，沿用原信，避免重复派工。

### 数据保存在哪里

| 内容 | Windows | macOS |
| --- | --- | --- |
| Git 版启动器 | `%LOCALAPPDATA%\Skylore\git\bin` | `~/.local/share/skylore-git/bin` |
| 默认项目数据 | `%LOCALAPPDATA%\Skylore\v1` | `~/.skylore-1` |

设置了 `--home` 或 `SKYLORE_V1_HOME` 时，以实际指定的数据目录为准。备份项目时还要考虑工作区代码和客户端自己的原生会话，它们可能保存在别处。

反馈问题时，提供操作系统、Skylore 版本、客户端及版本、复现步骤、预期与实际结果、脱敏后的首条错误即可。**不要公开看板完整地址、密钥、私人路径、原始信件、会话 ID 或项目快照。**
