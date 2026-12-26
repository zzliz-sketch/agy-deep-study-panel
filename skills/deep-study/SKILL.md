---
name: deep-study
description: 开启或控制右侧「深度学习延申面板」（aux_pane）。当用户输入 /deep-study、要求开启深度学习模式、把某条回复固定（Pin）到右侧面板，或需要边看首条核心回答边追问时激活。普通代码修改或简短问答不要主动激活。
---

# 深度学习延申面板使用流程

仅当用户明确调用 `/deep-study`、提到「开启深度学习模式」「打开学习面板」「Pin 到右侧」或希望边对照核心回答边深入追问时，调用 MCP 工具 `open_study_panel`（来自 `deep-study-panel_study_panel`）。

## 常用操作

1. **开启深度学习模式并打开右侧面板**：
   - 调用 `open_study_panel({ enable_study_mode: true })`。
   - 如果用户同时提出了一个需要系统讲解的问题：
     - 先正常给出结构清晰、完整的高质量核心解答（使用清晰的 Markdown 标题、代码块与 LaTeX 数学公式）；
     - 同时调用 `open_study_panel({ enable_study_mode: true })` 打开右侧面板（本轮结束后 `Stop` Hook 会自动把你的首条核心回答锁定到 Tab 1，后续追问绝不覆盖），或者直接通过 `open_study_panel({ enable_study_mode: true, pin_custom_markdown: "<核心解答全文>", title: "<简短标题>" })` 立即呈现。

2. **将后续某条回复手动 Pin 为新标签页**：
   - 调用 `open_study_panel({ pin_reply_index: <回复序号, 1-based> })`（例如第 2 条回复传 `2`，最新一条传 `-1`），将其作为新标签页固定到右侧，不覆盖原有首条核心标签。

3. **不要打扰普通任务**：
   - 除非用户主动要求，否则不要在常规问答或代码任务中自行调用 `open_study_panel`。
