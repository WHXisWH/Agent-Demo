# ER Agent

**[English](#english) · [中文](#中文)**

---

## English

### Status

- An MVP built to validate a self-developed agent framework.
- Based on an early version of the AZ ER Agent Plugin.
- Uses your own OpenAI-compatible model API key; default model: Qwen `qwen-flash`.
- **Can do:** run the Core 1–2 analysis, and answer questions about the analysis process and results.
- **Cannot do:** multimodal input; editing or redrawing figures; full step-by-step interaction.
- **Roadmap:** these are current MVP-stage limits, not the end goal — the plan is to self-develop on open-source LLMs and reach a Claude Code–level experience (understands free-form requests, reads local files, edits figures, runs multi-step actions).

### How it works

```mermaid
flowchart TD
    A([You ask in the browser]) --> B[Core 1<br/>fixed analysis on the local study data]
    B --> C{Review gates:<br/>do you approve?}
    C -->|Not yet| P[Paused — waiting for your decision]
    P --> C
    C -->|Approved| D[Core 2<br/>continues to the next step]
    D --> E([Results])
    A -.->|anytime| Q[Ask about the process and results]
    E -.->|anytime| Q
```

### Try these

Type these into the message box:

- Start the analysis — `Run the Core 1-to-2 analysis on this study.`
  → It runs Core 1, then pauses at the review gates. Approve them in the UI to continue to Core 2.
- Find the data — `Where are the data files for this study?`
- Ask about the run — `Why is this run blocked?` · `How many artifacts were produced?`

> Telling it to run only runs Core 1 and stops at the gates. Core 2 runs only after you approve every gate.

### Commands

Requires Node.js 20+, R, and Git installed on the machine.

| When | Command |
|---|---|
| First time (macOS/Linux) | `./setup.sh` — checks the environment, installs what is missing, then starts and opens the browser. |
| First time (Windows) | Right-click `setup.ps1` → Run with PowerShell. |
| Next time (macOS/Linux) | `./start.sh` — just starts and opens the browser. |
| Next time (Windows) | Right-click `start.ps1` → Run with PowerShell. |
| Opens at | `http://127.0.0.1:5173` (on this machine). |

### Other

- Set your model key in `.env` before the first run; change it later by editing `.env`.
- Test datasets are in `datasets/`: `mock_dataset_01_small_molecules_onco`, `mock_dataset_02_cart_nononco`.
- Data and runs stay on this machine; runs are saved in `workspace/`.
- The address is local to this machine, not a public link.
- Running the analysis needs R and its packages; setup installs the packages but may report ones it could not install.

---

## 中文

### 状态概述

- 用于验证自研 agent 框架的 MVP。
- 基于早期版本的 AZ ER Agent Plugin。
- 使用你自己的 OpenAI 兼容大模型 API key;默认模型 Qwen `qwen-flash`。
- **能做:** 跑 Core 1–2 分析,并回答关于分析过程和结果的问题。
- **不能做:** 多模态输入;改图 / 重绘图表;完整的逐步交互。
- **后续规划:** 以上是当前 MVP 阶段的限制,不是终点——目标是在开源大模型上自研,做到跟 Claude Code 一样的交互(自由表达都能懂、能读本地文件、能改图、能多步操作)。

### 工作流程

```mermaid
flowchart TD
    A([你在浏览器里提问 / 请求]) --> B[Core 1<br/>对本地研究数据跑固定分析]
    B --> C{审核点:<br/>你是否确认?}
    C -->|暂不| P[暂停 — 等你决定]
    P --> C
    C -->|已确认| D[Core 2<br/>继续下一步]
    D --> E([结果])
    A -.->|随时| Q[提问了解过程和结果]
    E -.->|随时| Q
```

### 可以试着发的

在消息框里输入这些:

- 开始分析 — `运行这个研究的 Core 1-2 分析`
  → 会先跑 Core 1,然后停在审核点(Gate)。在界面上逐个确认后,才继续跑 Core 2。
- 找数据 — `这个研究的数据文件在哪?`
- 问运行情况 — `这个 run 为什么被卡住了?` · `一共出了多少个产物?`

> 让它运行,只会跑 Core 1 并停在 Gate。只有你把每个 Gate 都确认后,Core 2 才会跑。

### 指令一览

机器上需已安装 Node.js 20+、R 和 Git。

| 场景 | 命令 |
|---|---|
| 首次(macOS/Linux) | `./setup.sh` — 检查环境、装缺失的依赖,然后启动并打开浏览器。 |
| 首次(Windows) | 右键 `setup.ps1` → 使用 PowerShell 运行。 |
| 之后(macOS/Linux) | `./start.sh` — 直接启动并打开浏览器。 |
| 之后(Windows) | 右键 `start.ps1` → 使用 PowerShell 运行。 |
| 打开地址 | `http://127.0.0.1:5173`(本机)。 |

### 其他

- 首次运行前在 `.env` 里填模型 key;之后改模型直接编辑 `.env`。
- 测试数据集在 `datasets/`:`mock_dataset_01_small_molecules_onco`、`mock_dataset_02_cart_nononco`。
- 数据和运行记录都留在本机;运行记录保存在 `workspace/`。
- 地址是本机地址,不是公网链接。
- 跑分析需要 R 及其依赖包;setup 会尝试安装,装不上的会在结尾列出。
