# Agent Bugcard · 工具报错诊断卡

[**打开简体中文演示**](https://vighzhen.github.io/agent-bugcard/?lang=zh-Hans) · [备用 HTML（v0.3.0）](https://cdn.jsdelivr.net/gh/vighzhen/agent-bugcard@v0.3.0/docs/index.html) · [演示离线包](https://vighzhen.github.io/agent-bugcard/agent-bugcard-offline.zip) · [繁體中文](README.zh-Hant.md) · [English](README.md)

Claude Code 或 Codex CLI 报错时，把失败的那一步发给同事。工具在你的电脑上读取会话，把调用顺序、工具类别和你选中的退出码整理成一张卡。命令、文件路径和原始对话留在本机。

![虚构示例：第 3 次命令行调用报错，退出码为 127，可以先确认能否在 PATH 中找到这条命令。](docs/sample.zh-Hans.svg)

先试内置示例。Claude 示例的退出码是 **127**，可以先查命令名和 PATH。切到 Codex 示例，退出码是 **126**，排查方向变成了文件类型和执行权限。这些是 POSIX shell 下的排查建议，程序也可以自行返回同一个数字。

## 发到群聊、工单或 Issue

1. 打开演示，点 **Claude 示例** 或 **Codex 示例**。处理自己的问题时，点 **打开本地日志** 选择一份 JSONL 文件。真实文件的退出码默认隐藏。
2. 选择要分享的调用、类别和退出码。界面和卡片的语言可以分别设置，例如用中文操作，给英文项目生成英文报告。
3. 发微信群或飞书时，点 **复制群聊文本** 或 **保存图片 PNG**。贴 GitHub Issue 或支持 Markdown 的工单时，点 **复制 Markdown**。在正文补一句你期待发生什么，就可以交给维护者。

浏览器不允许直接复制时，页面会选中原文，电脑可按 Ctrl+C 或 ⌘C，手机可长按复制。通过聊天软件收到压缩包时，先解压，再用电脑浏览器打开 `agent-bugcard.html`。演示、解析和导出都能断网使用。

## 从备用地址获取离线文件

在线试用和演示离线包都是浏览器版。需要按版本下载时，打开 [GitHub Releases](https://github.com/vighzhen/agent-bugcard/releases/latest)。如果演示打不开，可用备用 CDN 下载固定为 `v0.3.0` 的 HTML；它不跟随在线演示更新。浏览器可能显示源代码；用“另存为”保存为 `agent-bugcard.html`（文件类型选“所有文件”），再双击打开。Windows 也可以在 PowerShell 中运行：

```powershell
curl.exe -fL "https://cdn.jsdelivr.net/gh/vighzhen/agent-bugcard@v0.3.0/docs/index.html" -o agent-bugcard.html
```

## 会话文件在哪里？

| 工具 | macOS / Linux | Windows 文件资源管理器地址栏 |
| --- | --- | --- |
| Claude Code | `~/.claude/projects/` | `%USERPROFILE%\.claude\projects` |
| Codex CLI | `~/.codex/sessions/` | `%USERPROFILE%\.codex\sessions` |

进入相应子目录选择一份日志，最大 20 MiB。若设置了 `CLAUDE_CONFIG_DIR` 或 `CODEX_HOME`，请从相应的自定义目录查找。页面里的 **在哪里找会话文件？** 也有路径说明。

## 命令行

需要 Node.js 18+。克隆仓库的当前 `main` 分支后运行；上面的 HTML 和离线包不含命令行工具。

```sh
node bin/agent-bugcard.cjs examples/claude.synthetic.jsonl --lang zh-Hans --exit-codes --format text
node bin/agent-bugcard.cjs examples/claude.synthetic.jsonl --lang zh-Hans --call 3 --exit-codes --format svg > receipt.svg
```

上面带 `>` 的导出示例适用于 Bash（或其他 POSIX Shell）和 PowerShell 7.4+。Windows PowerShell 5.1 默认会把重定向结果写成 UTF-16LE；可用 `--output` 直接保存 UTF-8，无需重定向。它只公布完整的新文件，不覆盖已有文件。请选择支持硬链接的可写目录（例如 NTFS 或 ext4）；否则可用浏览器导出，或在支持 UTF-8 的终端重定向输出。

```sh
node bin/agent-bugcard.cjs --format svg --lang zh-Hans --exit-codes --output card.svg examples/claude.synthetic.jsonl
```

如果 CLI 被强制终止，输出位置旁可能残留 `.bugcard-*` 暂存目录，其中可能含有回执正文。请勿分享它；确认该目录中没有仍在进行的导出后，只清理本次留下的暂存目录，不必删除已完整生成的目标文件。

也可以把本地程序的输出通过管道传给 `--stdin`，不用生成中间 JSONL 文件。此参数与文件名二选一，输入仍在本机处理，上限同为 20 MiB。此选项已在当前 `main` 提供，`v0.3.0` 标签不支持。下面的虚构样例在 Bash 或其他 POSIX shell 中运行。Windows PowerShell 请用上面的文件名方式，不要用 `cat` 管道。CLI 输入须为 UTF-8，可带 BOM：

```sh
cat examples/claude.synthetic.jsonl | node bin/agent-bugcard.cjs --stdin --lang zh-Hans --exit-codes --format text
```

`--call`、`--format` 和 `--lang` 各最多提供一次，重复会报错，不会覆盖之前的值。
`--call` 与 `--summary-only` 不能同时使用，因为仅统计模式不展示选中的调用。

**已返回**表示有工具响应，执行结果仍需确认。**未配对**表示没有找到对应的完成记录。程序只显示能识别的失败信号。报告解析问题时请用自己编的最小样例。[反馈问题](https://github.com/vighzhen/agent-bugcard/issues)
