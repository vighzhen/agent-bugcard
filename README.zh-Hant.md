# Agent Bugcard · 工具錯誤診斷卡

[**開啟繁體中文示範**](https://vighzhen.github.io/agent-bugcard/?lang=zh-Hant) · [備用 HTML（v0.3.0）](https://cdn.jsdelivr.net/gh/vighzhen/agent-bugcard@v0.3.0/docs/index.html) · [示範離線壓縮檔](https://vighzhen.github.io/agent-bugcard/agent-bugcard-offline.zip) · [简体中文](README.zh-CN.md) · [English](README.md)

遇到 Claude Code 或 Codex CLI 出錯時，可以把失敗的步驟整理給同事。工具會在你的電腦上讀取工作階段，依照你選擇的欄位產生診斷卡。原始對話、指令及檔案路徑都留在本機。

![虛構範例：第 3 次命令列呼叫出錯，結束碼為 127，可先確認 PATH 中是否找得到指令。](docs/sample.zh-Hant.svg)

Claude 範例出現結束碼 **127**，可以先確認指令名稱與 PATH。切到 Codex 範例，結束碼 **126** 提示你先檢查檔案類型與執行權限。這是 POSIX shell 下的檢查方向，程式也可能自行傳回相同數值。

## 貼到群組聊天、工單或 Issue

1. 開啟示範，點 **Claude 範例** 或 **Codex 範例**。要回報自己的問題時，點 **開啟本機記錄檔**，選取一份 JSONL 檔案。每次開啟自己的檔案時，結束碼都會預設隱藏。
2. 選擇願意分享的呼叫、類別和結束碼。**卡片語言**可獨立於介面，例如使用中文操作，輸出英文報告給上游維護者。
3. **複製聊天純文字**適合貼到群組，**儲存圖片 PNG** 可產生圖片附件。要貼到 GitHub Issue 時，點 **複製 Markdown**，並加上一句預期的結果。

若瀏覽器不允許直接複製，頁面會選取文字；在電腦按 Ctrl+C 或 ⌘C，在手機長按複製。收到離線壓縮檔後先解壓縮，再用電腦瀏覽器開啟 `agent-bugcard.html`，離線也可使用範例、解析與匯出。

## 從備用位址取得離線檔案

線上示範與示範離線壓縮檔都是瀏覽器版。若需按版本下載，請開啟 [GitHub Releases](https://github.com/vighzhen/agent-bugcard/releases/latest)。若無法開啟示範，可透過備用 CDN 下載固定為 `v0.3.0` 的 HTML；它不會隨線上示範更新。瀏覽器可能顯示原始碼；請以「另存新檔」儲存為 `agent-bugcard.html`（檔案類型選「所有檔案」），再以瀏覽器開啟。Windows 的 PowerShell 也可以執行：

```powershell
curl.exe -fL "https://cdn.jsdelivr.net/gh/vighzhen/agent-bugcard@v0.3.0/docs/index.html" -o agent-bugcard.html
```

## 到哪裡找工作階段檔案？

| 工具 | macOS / Linux | Windows 檔案總管網址列 |
| --- | --- | --- |
| Claude Code | `~/.claude/projects/` | `%USERPROFILE%\.claude\projects` |
| Codex CLI | `~/.codex/sessions/` | `%USERPROFILE%\.codex\sessions` |

從子資料夾選取一份檔案，最多 20 MiB。若已設定 `CLAUDE_CONFIG_DIR` 或 `CODEX_HOME`，請從自訂資料夾尋找。

## 命令列

需要 Node.js 18+。複製儲存庫目前的 `main` 分支後執行；上方的 HTML 和離線壓縮檔不含命令列工具。

```sh
node bin/agent-bugcard.cjs examples/claude.synthetic.jsonl --lang zh-Hant --exit-codes --format text
node bin/agent-bugcard.cjs examples/claude.synthetic.jsonl --lang zh-Hant --call 3 --exit-codes --format svg > receipt.svg
```

上方含 `>` 的匯出範例適用於 Bash（或其他 POSIX Shell）及 PowerShell 7.4+。Windows PowerShell 5.1 預設會將重新導向的輸出寫成 UTF-16LE；可用 `--output` 直接儲存 UTF-8，不必重新導向。它只公布完整的新檔案，不覆寫現有檔案。請選用支援硬連結的可寫資料夾（例如 NTFS 或 ext4）；否則可用瀏覽器匯出，或在支援 UTF-8 的終端重新導向輸出。

```sh
node bin/agent-bugcard.cjs --format svg --lang zh-Hant --exit-codes --output card.svg examples/claude.synthetic.jsonl
```

如果 CLI 被強制終止，輸出位置旁可能殘留 `.bugcard-*` 暫存資料夾，其中可能含有回執正文。請勿分享它；確認該資料夾中沒有仍在進行的匯出後，只清理本次留下的暫存資料夾，不必刪除已完整產生的目標檔案。

也可透過管線把本機程式的輸出傳給 `--stdin`，不必建立中間 JSONL 檔案。此參數與檔名二選一，輸入仍在本機處理，上限同為 20 MiB。此選項已在目前的 `main` 提供，`v0.3.0` 標籤不支援。下方的虛構範例在 Bash 或其他 POSIX shell 中執行。Windows PowerShell 請使用上方的檔名方式，不要使用 `cat` 管線。CLI 輸入須為 UTF-8，可含 BOM：

```sh
cat examples/claude.synthetic.jsonl | node bin/agent-bugcard.cjs --stdin --lang zh-Hant --exit-codes --format text
```

`--call`、`--format` 和 `--lang` 各最多提供一次，重複會報錯，不會覆蓋前面的值。
`--call` 與 `--summary-only` 不能同時使用，因為僅統計模式不顯示選取的呼叫。

**已傳回**表示有工具回應，執行結果仍需確認。**未配對**表示找不到對應的完成記錄。回報解析問題時，請附自行編寫的最小範例。[回報問題](https://github.com/vighzhen/agent-bugcard/issues)
