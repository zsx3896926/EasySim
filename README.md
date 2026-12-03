# EasySim 智仿 — 基于嘉立创生态的电路板与原理图多物理场仿真智能工作台

**EasySim** 是专为嘉立创 (JLC / 嘉立创EDA专业版) 硬件开发者打造的一站式 **原理图 SPICE + PCB 多物理场 + 高速层叠信号完整性 + AI 闭环调参** 智能仿真工作台。

## 核心特性

1. **零 GUI 原生直读嘉立创工程 (`.epro2` / `.eprj3` / `.esch2` / `.epcb2` / `.cir`)**
   - 直接解析嘉立创EDA专业版多段 `DOCHEAD` 矢量符号 (`SYMBOL`)、封装焊盘 (`FOOTPRINT` / `PAD_NET`)、导线连接与立创商城 `C` 编号 BOM；
   - 基于空间并查集 (`Spatial Union-Find`) 与焊盘网络自动提取连接关系，一键合成可运行 SPICE 激励测试台。
2. **基于 `NumPy + SciPy` 的真物理数值 SPICE 引擎 (`engine/spice_solver.py`)**
   - 支持修正节点分析法 (`MNA`) + 带 `pnjlim` 结电压限幅的 **牛顿-拉夫逊非线性直流工作点 (`.OP`)**；
   - 支持梯形/后向欧拉 **瞬态时域分析 (`.TRAN`)**、双游标 (`Cursor A/B`) 测量、调参前后波形虚线对比与 CSV 导出；
   - 支持小信号线性化 **交流波特图 (`.AC` Gain/Phase)**、**参数扫描簇 (`.STEP`)** 与立创 SMT 阻容公差 **蒙特卡洛良率直方分析 (`.MC`)**。
3. **PCB 二维稳态热场与电源直流压降联仿 (`engine/pcb_physics.py`)**
   - 将原理图 `.OP` 求解得到的各器件真实热耗散自动映射至实板封装坐标，通过 `scipy.sparse.linalg.spsolve` 求解二维有限体积热传导与对流散热方程，实时渲染板温云图 `T(x,y)` 与最高芯片结温 `Tj`；
   - 同步计算电源网络铜皮直流压降 `ΔV(x,y)` 与 `IPC-2152` 走线电流密度温升。
4. **嘉立创官方层压结构阻抗、TDR 与高速眼图分析 (`engine/jlc_si.py`)**
   - 内置嘉立创真实层压参数（双面板 `1.6mm`、四层板 `JLC04161H-7628`、四层板 `JLC04161H-3313`、六层板 `JLC06161H-3313`）；
   - 计算单端/边缘耦合差分特性阻抗、最佳嘉立创线宽推荐、包含 ESD/TVS 寄生电容跌落的 `TDR` 时域反射曲线以及 `PRBS-7` 多 UI 高速眼图。
5. **`JLC-API-KEY` 智能仿真副驾与一键闭环调参 (`server/index.mjs`)**
   - 自动从系统或当前进程环境变量加载 `JLC-API-KEY`，接入 `https://claude.jlcops.com/openai/v1/chat/completions` 流式网关，支持模型健康探测与多模型自动容灾路由；
   - 实时感知当前工程拓扑与仿真遥测指标，输出的 `easysim-action` 工程修改卡片可**一键写入参数/网表并重跑对比联仿**。

---

## 快速启动

确保本机已安装 `Node.js >= 20` 以及 `Python >= 3.10`（含 `numpy`、`scipy`）。仅 AI 副驾需要配置 `JLC-API-KEY`；本地仿真不需要。

```powershell
# 1. 安装前端依赖（首次）
npm install

# 2. 启动智能仿真工作台（后端 API :8786 + 前端界面 :5186）
npm run dev
```

也可直接双击根目录下的 `start-easysim.bat`，随后在浏览器打开 `http://127.0.0.1:5186`。

## 命令行诊断与自动化测试

```powershell
# 环境、物理引擎与 JLC-API-KEY 连通体检
npm run doctor

# 运行全套解析、SPICE 精度、热场与层叠单元测试
npm test
```

## Offline development and verification

For the reproducible Windows x64 baseline, use Node.js 24 and Python 3.13. In a clean checkout:

```powershell
python -m venv .venv
$env:Path = "$PWD\.venv\Scripts;$env:Path"
python -m pip install -r requirements.txt
npm ci
npm run setup:ngspice
$env:EASYSIM_OFFLINE = '1'
$env:PYTHONUTF8 = '1'
npm run build
npm test
npm run test:signoff
npm run smoke
```

Dependency installation uses the network. The verification itself needs no AI key, cloud service or private CAD data. `npm run smoke` starts the production server on a free loopback port, imports the checked-in RC and synthetic Buck `.epro2` projects, verifies full simulation and fails unless all nine solver benchmarks pass. The same baseline is configured in `.github/workflows/verify.yml`.

The production browser check is also run in CI. To run it locally after building:

```powershell
python -m pip install -r requirements-browser.txt
python -m playwright install --only-shell chromium
npm run test:browser
```

The test starts a separate offline instance, imports the synthetic Buck archive, exercises the prioritized findings and part navigation, checks mismatched Buck reports, and reads the actual HTML and Markdown downloads. Synthetic browser inputs are not measurements.

Optional private 12-layer coverage: set `EASYSIM_QUADVISION_FIXTURE` to an authorized local QuadVision `.epro2` file and rerun `npm test`. Without it, only the fixture-specific tests are skipped. `npm run bench -- --baseline` runs the nine solver cases without adding any local records. This is not hardware validation.

For a reproducible Buck hardware comparison, see [the bench procedure](benchmarks/buck/README.md). The checked-in synthetic Buck is simulation-only and is not a fabrication release.
