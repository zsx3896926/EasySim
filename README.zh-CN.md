# EasySim 智仿

**面向嘉立创 EDA 专业版的开源电路与 PCB 仿真工作台** &nbsp; | &nbsp; [English](README.md) / 简体中文 &nbsp; | &nbsp; [MIT 许可证](LICENSE)

用 SPICE 仿真原理图，在 PCB 上定位发热器件。AI 提出改板建议后，可以先预演再决定是否应用。**本地试跑演示无需 API Key。**

[快速启动](#快速启动) &nbsp; / &nbsp; [复现演示](#复现演示) &nbsp; / &nbsp; [导入自己的工程](#导入自己的工程) &nbsp; / &nbsp; [AI 助手](#ai-助手)

![EasySim 工作台实录，依次展示 3.3 V 稳压电路、PCB 热区、降压方案预演、热场重算和启动波形](docs/images/ldo-demo.gif)

**3.3 V 电源轨输出 3.29 V，为什么 U1 还会过热？** 这个案例用 12 V 供电，负载只消耗 **0.94 W**，AMS1117 自身却耗散了 **2.46 W**。动图展示了改用同步降压电路和 2 oz 铜厚后的仿真结果。前后两张热图的色标范围不同，请对照各自的温度刻度。

## 快速启动

准备好 **Python 3.10 或更高版本**、**Node.js 20 或更高版本**和 npm。

```sh
git clone https://github.com/zsx3896926/EasySim.git
cd EasySim
```

在仓库根目录按所用终端创建并激活 Python 虚拟环境。

| 终端 | 创建 | 激活 |
| --- | --- | --- |
| Windows PowerShell | `py -3 -m venv .venv` | `.\.venv\Scripts\Activate.ps1` |
| macOS / Linux | `python3 -m venv .venv` | `source .venv/bin/activate` |

```sh
python -m pip install -r requirements.txt
npm ci
npm run dev
```

保持终端运行，浏览器打开 [127.0.0.1:5186](http://127.0.0.1:5186)。本地 API 默认使用 8786 端口。如果前端端口被占用，请以 Vite 输出的地址为准。

## 复现演示

1. 点击左上角工程名，选择 **JLC-LDO-3V3-MCU 线性稳压过热排雷板**。加载工程后会自动运行仿真。
2. 进入**原理图与波形**，查看输出电压和 U1 上方标出的耗散功率。切到 **PCB 热场与电源**，观察热区位置。
3. 打开 **AI 助手**，点击**预演**。核对降压方案的拓扑和铜厚后，在对应卡片上点击**应用变更并重算**。
4. 回到**原理图与波形**，检查新电路的启动瞬态。按 **F5** 重新仿真，按 **Ctrl+K** 检索器件和命令。

只想核对功耗时，装好 Python 依赖后在仓库根目录运行[直流功耗示例](samples/ldo_power.py)即可，无需启动前端和服务端。

```sh
python -m samples.ldo_power
```

| 输入功率 | 二极管损耗 | 稳压器损耗 | 负载功耗 |
| ---: | ---: | ---: | ---: |
| 3.486 W | 0.086 W | 2.459 W | 0.940 W |

表中数据来自 SPICE 直流工作点，已分别四舍五入。热场估算还受散热边界、铜厚和器件位置影响。预演和完整联仿的温度反馈流程不同。部分输入电压或铺铜改动可能导致完整联仿输出异常高温，请先检查收敛情况，关键指标仍需用实板验证。

## 更多案例

| 同步降压电路启动波形 | USB 高速差分信号 |
| --- | --- |
| [![同步降压电源原理图、输出电压与电感电流](docs/images/buck.png)](docs/images/buck.png) | [![USB 时域反射曲线与眼图](docs/images/usb-eye.png)](docs/images/usb-eye.png) |
| **JLC-BUCK-5V3A** 可查看开关节点、输出电压和电感电流。 | **JLC-USB-HS-DIFF** 可查看 480 Mb/s 通道的 TDR 曲线和 PRBS-7 眼图。 |

[内置工程](engine/presets.py)还提供 PT100 模拟前端，可用于交流频响和蒙特卡洛公差分析。555 定时器案例能生成瞬态波形，但直流工作点可能不收敛，波形仅供探索。

可用[内置求解器](engine/spice_solver.py)扫描参数，用 [ngspice](engine/ngspice_bridge.py) 交叉核对支持的电路，再用 [PCB 求解器](engine/pcb_physics.py)估算板温和直流压降。

## 导入自己的工程

先点击**导入 .epro2 工程**，打开仓库中的 [RC 低通滤波示例](samples/JLC-RC-LowPass-Demo.epro2)。也可以从命令行查看解析结果。

```sh
python engine/cli.py ingest samples/JLC-RC-LowPass-Demo.epro2
```

- **完整工程**支持 `.epro2` 和项目 ZIP 压缩包。使用 `.eprj3` 时，保留配套工程文件，通过本地路径导入。
- **单文件**支持 `.esch2`、`.epcb2` 和 SPICE `.cir` 网表。单独导入原理图或网表时会生成示意布局，单独导入 PCB 时会配套通用测试电路。分析前请核对模型和几何数据。
- **改板导出**建议从实际导入的工程压缩包开始。导出后请核对副本中的 `EASYSIM_ECO_MANIFEST.json`，并在嘉立创 EDA 专业版中重新检查。内置案例可能使用示例压缩包作为导出底稿。

## AI 助手

点击**预演**即可调用本地求解器。需要对话时，在 **AI 网关**中配置服务，或在启动前通过服务端环境变量 `JLC_API_KEY` 和 `JLC_API_URL` 指定密钥与兼容 OpenAI 的 Chat Completions 接口地址。默认服务为 JLC 网关。

打开线性稳压案例后，可以试着这样提问。

> 保留 12 V 输入和 11.5 Ω 负载，对比原稳压电路与同步降压方案。先给出两种方案的仿真输出电压、功耗和启动波形，等我确认再应用改动。

对话时，消息、SPICE 网表、仿真摘要等工程上下文会发送给所配置的服务商。处理保密工程前请先核对服务地址。应用建议前，请检查改动内容及仿真结果。

## 开发与测试

| 命令 | 用途 |
| --- | --- |
| `npm run doctor` | 检查 Python、数值库、ngspice 路径和网关配置 |
| `python engine/cli.py simulate --project jlc-ldo-3v3-mcu` | 输出完整联仿的 JSON 摘要 |
| `npm run build` | 构建前端 |
| `npm test` | 运行 Python 测试，包含原生 ngspice 集成测试 |
| `npm run bench` | 运行[求解器基准测试](engine/benchmark.py) |

运行演示时可以不安装原生 ngspice。运行完整测试套件前，请将 `ngspice` 加入 PATH，64 位 Windows 也可以运行 `npm run setup:ngspice`。缺少外部 QuadVision 工程时，相关测试会自动跳过。

[反馈问题](https://github.com/zsx3896926/EasySim/issues/new)时，请附上操作系统、Python 和 Node.js 版本、案例名或可公开的最小网表，以及预期结果与实际结果。提交前请移除密钥和保密信息。
