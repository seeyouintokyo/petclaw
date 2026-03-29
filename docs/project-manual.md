# Peon Pet OpenClaw Demo Project Manual

## Purpose

Use this as the one-shot prompt when starting from a fresh `peon-pet` checkout and you want the assistant to complete all OpenClaw demo integration work in one pass.

## One-Shot Prompt Template

```text
你现在在 `peon-pet` 仓库里工作，目标是把它改造成一个可现场演示的 OpenClaw 桌宠。

【目标】
把默认 peon-pet 改成 OpenClaw 生态演示版：
1. 视觉上替换成我提供的小龙虾/桌面组件素材
2. 状态上接到 OpenClaw，会随着工作流状态切换动画
3. 本地能直接启动、看到效果、验证状态联动
4. 不改 OpenClaw 本体代码，只改 peon-pet

【硬约束】
- 这是 OpenClaw 演示项目，不是网页广告项目
- 不要改事件协议设计
- 事件名必须继续沿用：
  `SessionStart`
  `Stop`
  `UserPromptSubmit`
  `PermissionRequest`
  `PostToolUseFailure`
  `PreCompact`
- `renderer/app.js` 的动画语义保持：
  `sleeping / waking / typing / alarmed / celebrate / annoyed`
- 如果素材表的行顺序和语义不一致，可以在素材构建阶段重排行，不要改协议含义
- 不要删除已有角色（`orc` / `capybara` / `hello-kitty` 等）
- 不要改 OpenClaw 仓库代码；如果需要 bridge，就只在 peon-pet 内实现

【状态接入要求】
- peon-pet 要接到 OpenClaw 状态
- 优先方案：在 peon-pet 内实现本地 bridge，并暴露 `remoteUrl/state`
- `/state` 返回的数据格式必须符合 `main.js` 里 `syncRemoteSessionsToTracker` 需要的格式：
  `sessions: { sid: { timestamp, cwd, event } }`
- `timestamp` 用秒
- 如果 OpenClaw 没有现成 HTTP 接口，可以在 peon-pet 内自己轮询/转换，但不要改 OpenClaw 本身

【素材要求】
- 新增一个角色，例如 `openclaw-demo`
- 在 `main.js` 的 `BUNDLED_CHARS` 里加映射
- 素材最终落到 `renderer/assets/`，至少包括：
  `openclaw-demo-sprite-atlas.png`
  `openclaw-demo-borders.png`
  `openclaw-demo-dock-icon.png`
  `openclaw-demo-bg.png`
- 如果我把新素材放到项目根目录或者 `素材包/` 目录，你要自动识别并用它们生成最终资产
- 你选定了哪些素材，必须同步回 `素材包` 的固定文件名，避免“实际显示内容”和“素材包里的文件”不一致
- 如果素材已经有透明背景，就保留透明
- 如果素材是白底/灰底/黑底预览图，就在构建时安全去底，但不要把主体抠坏
- 边框必须完整显示，不能因为裁切只剩碎片
- 台灯/键盘这类组件如果需要，可以单独作为背景组件摆放，但不能和龙虾主体打架

【动画语义】
按下面语义驱动：
1. `sleeping`：空闲/待机
2. `waking`：新会话开始
3. `typing`：用户发起任务/工作中
4. `alarmed`：需要授权或 compact 前提醒
5. `celebrate`：任务成功结束
6. `annoyed`：失败/报错

【工作方式】
- 先检查并确认入口与映射：
  `renderer/app.js`
  `main.js`
  `renderer/assets/*`
- 然后直接修改，不要只给方案
- 如果你发现我放进来的素材名字不规范，不要停下，直接适配
- 如果当前已有窗口在跑，替换后帮我重启到最新版本
- 除非真有阻塞，否则不要反复问我确认

【必须执行的验证】
1. 依赖：
   `npm install`（如果已装就说明已装）
2. 测试：
   `npm test`
3. 启动：
   `npm run dev -- --character openclaw-demo --spawn-test`
   如果是 remote 模式，按你接入后的实际命令启动
4. 状态联动验证：
   至少验证 3 类事件触发后的动画变化
5. 如果 bridge 或状态拉取失败，要继续修到能演示为止

【输出格式】
最后只按下面格式给我结果：
- 本轮改动
- 素材替换映射（旧 -> 新）
- OpenClaw 状态联动验证结果
- 启动命令
- 未完成项（如果有）

直接开始做，不要停在分析。
```

