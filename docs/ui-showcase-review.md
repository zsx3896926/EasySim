# EasySim UI Showcase 审查

**结论：Excellent（仅限本次审查的 Web 展台范围）。** 展台的重点不是组件数量，而是让访问者用同一组读数亲手比较两种观察台：优化后先读当前指标和趋势，再切换场景。审查基于桌面与窄屏渲染、源码、计算得到的对比度和真实浏览器交互；不是 Apple 官方认证。

依据：[dickwu/apple-design-skill](https://github.com/dickwu/apple-design-skill)，固定版本 `f3379aca87f2c25ce934a121aefc7c1d2e8b0cdb`。下列文件位于 Skill 的 `references/hig/`；Apple 平台专用规范没有被当作网页硬要求。

## 审查发现与修正

| 优先级 | 发现与修正 | 依据 |
| --- | --- | --- |
| Critical，已修复 | 快速用 `Esc` 关闭后立即按 Enter 再打开时，弹窗可能无法按预期重开。先同步更新内容，再调用 `showModal()` 获取正确的初始焦点；关闭后显式归还焦点。复测菜单关闭、弹窗焦点约束和连续重开。 | `modality.md` · Best practices；`accessibility.md` · Mobility |
| High，已修复 | 输入框普通边界偏弱；选中色板主要靠色差。加强边界对比，并为色板加入勾选符号与可读取的选中状态。强制配色时保留选中边线及开关位置反馈。 | `accessibility.md` · Vision；`color.md` · Inclusive color；`text-fields.md` · Best practices |
| Medium，已修复 | 窄屏 SVG 等比缩放导致刻度偏小；结果区播报范围过大。提高窄屏纵轴字号，将横轴标签放入独立布局；仅播报结果内容。 | `layout.md` · Adaptability；`typography.md` · Ensuring legibility；`accessibility.md` · Vision |

## 设计复核

- **无障碍与网页习惯。** 使用实质标题、地标、跳转链接、可见焦点和原生表单控件。交互目标至少 44 CSS px 高；前后对比用带键盘原生行为的单选组，不把它做成页面导航。主题默认跟随系统并响应运行时变化；手动浅色／深色是用户要求的展台比较功能，可恢复跟随系统。参照 `designing-for-macos.md` · Best practices、`segmented-controls.md` · Best practices、`dark-mode.md` · Best practices。
- **视觉层级。** 观察台的读数、单位、曲线和场景选择是页面主视觉。正文使用系统字体，数值采用等宽或等宽数字；留白划分叙事，阴影只用于强调独立展台与浮层，不让纹理盖住数据。SVG 图标配视觉标签或无障碍名称。参照 `layout.md` · Visual hierarchy、`typography.md` · Conveying hierarchy、`color.md` · Inclusive color。
- **操作与反馈。** 预设菜单是网页披露组件，支持键盘、点外关闭和 `Esc`；开关立即生效，不打开弹窗。示例确认弹窗仅用于演示模态组件，结果和错误留在原页面。无延迟阻塞的动效，支持减少动态效果。参照 `menus.md` · Labels、`toggles.md` · Best practices、`buttons.md` · Role、`modality.md` · Best practices、`motion.md` · Best practices。
- **文案。** 校验提示说明可接受范围，空结果提示下一步。“优化前”明示为演绎而非历史版本，并在读数和弹窗处标明是演示数据。参照 `writing.md` · Getting started。

### 关键颜色对比度

按 CSS 颜色令牌计算相对亮度，不从截图估测。下表是所列配对，不表示整页通过 WCAG 审核。

| 前景 / 背景 | 浅色 | 深色 |
| --- | ---: | ---: |
| 正文 / 画布 | 15.47:1 | 17.17:1 |
| 次级文字 / 画布 | 6.36:1 | 9.59:1 |
| 主按钮文字 / 按钮填充 | 6.30:1 | 8.02:1 |
| 输入框边界 / 输入底色 | 3.30:1 | 3.56:1 |
| 输入框边界 / 卡片底色 | 3.77:1 | 4.12:1 |
| 错误提示 / 卡片底色 | 7.01:1 | 9.24:1 |

## 验收与复现

- `npm ci` 后运行 `npm run showcase`，访问 `http://127.0.0.1:55720/showcase.html`。正常 `npm run build` 和独立 `npm run build:showcase` 均通过；`dist-showcase` 是只包含展台的静态产物。
- Windows Edge + Playwright：本地和 GitHub Pages 均通过 1440 px 浅色、390 px 深色、320 px 浅色流程。320 px 下根字号增至 200%，未出现横向溢出。
- 已操作：主题持久化、跟随系统、优化前后切换时保留卡片和网格、单选方向键、预设、非法输入、弹窗焦点与 `Esc`、再次打开、结果与重置，以及色板和图标选择。另检查减少动态效果、强制配色选中态和系统切换。
- 未测试：Safari／iOS 实机、VoiceOver／NVDA 的实际播报、原生 Dynamic Type。这是浏览器中的组件演示，不调用 AI 网关、求解器或真实工程。
