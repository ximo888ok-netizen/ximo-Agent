import { execFile } from 'child_process'
import { promisify } from 'util'
import { resolve, join, extname } from 'path'
import { existsSync, mkdirSync, writeFileSync, readFileSync, readdirSync, statSync } from 'fs'
import { tmpdir } from 'os'
import type { Tool } from '@main/tools/Tool'
import type { ToolDefinition, ToolCall, ToolResult, StreamChunk } from '@shared/types'

const execFileAsync = promisify(execFile)

/**
 * 预注入中文字体配置头 — 彻底消除 Matplotlib 在 Windows/Linux 下生成中文图表变方块(□□□)的问题
 */
const PYTHON_PRELUDE = `
import os, sys, json, warnings
warnings.filterwarnings("ignore")
try:
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    plt.rcParams["font.sans-serif"] = ["Microsoft YaHei", "SimHei", "PingFang SC", "Noto Sans CJK SC", "DejaVu Sans"]
    plt.rcParams["axes.unicode_minus"] = False
except Exception:
    pass
`

/**
 * DataAnalystTool — 办公模式本地 Python/DuckDB 数据分析与商业图表出版引擎
 *
 * - action="inspect"：零手写代码快速剖析 CSV / Excel / JSON / Parquet 文件结构（行列数、列名、类型、缺失值、数值分位数、前 8 行预览）
 * - action="run"：执行 Python 数据清洗/建模/Excel 动态公式表生成/Matplotlib & Plotly 300DPI 图表脚本，
 *   自动捕获新生成的 PNG 图表并作为 `ToolResult.screenshot` 送入 `V4.1-Flash` 原生 ViT 视觉自检！
 */
export class DataAnalystTool implements Tool {
  readonly definition: ToolDefinition = {
    name: 'data_analyst',
    description:
      '本地 Python 数据分析与商业图表引擎（支持 pandas / openpyxl / duckdb / matplotlib / plotly / python-pptx）。\n' +
      '- action="inspect"：快速剖析指定 CSV / Excel(.xlsx) / JSON / Parquet 的表结构、缺失值、统计分布与样例行\n' +
      '- action="run"：运行 Python 分析/制表/绘图脚本（已自动配置微软雅黑/黑体防中文方块乱码，生成的 PNG 图表会自动回传给原生视觉通道自检画质）\n' +
      '所有数值计算、透视汇总与图表绘制必须使用本工具做真实计算，禁止心算编造数据。',
    parameters: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['inspect', 'run'],
          description: 'inspect=剖析数据文件结构；run=执行 Python 数据分析/图表生成脚本'
        },
        filePath: {
          type: 'string',
          description: '待剖析的数据文件路径（action=inspect 时必填，支持 .csv/.xlsx/.xls/.json/.parquet）'
        },
        code: {
          type: 'string',
          description: 'Python 分析脚本（action=run 时必填）。如需保存图表，直接 plt.savefig("chart.png", dpi=200, bbox_inches="tight")'
        },
        cwd: {
          type: 'string',
          description: '工作目录（输出 Excel/PNG/HTML 图表的保存位置，默认当前目录）'
        },
        timeoutSec: {
          type: 'number',
          default: 90,
          description: '脚本超时秒数（默认 90，最大 240）'
        }
      },
      required: ['action']
    }
  }

  async execute(
    toolCall: ToolCall,
    onChunk?: (chunk: StreamChunk) => void,
    signal?: AbortSignal
  ): Promise<ToolResult> {
    const action = (toolCall.arguments.action as string) || 'inspect'
    const cwd = resolve((toolCall.arguments.cwd as string) || '.')
    const timeoutMs = Math.max(10, Math.min(240, Number(toolCall.arguments.timeoutSec) || 90)) * 1000

    onChunk?.({ toolStatus: 'calling', toolName: 'data_analyst' })

    const pythonBin = await this.detectPython()
    if (!pythonBin) {
      return this.error(toolCall.id, '未检测到本机 Python 3 环境，请先安装 Python 3 并安装 pandas / openpyxl / matplotlib。')
    }

    const workTmp = join(tmpdir(), 'ximo-data-analyst')
    if (!existsSync(workTmp)) mkdirSync(workTmp, { recursive: true })

    if (action === 'inspect') {
      const target = resolve(cwd, String(toolCall.arguments.filePath || ''))
      if (!target || !existsSync(target)) {
        return this.error(toolCall.id, `数据文件不存在：${target}`)
      }
      const script = `${PYTHON_PRELUDE}
path = ${JSON.stringify(target)}
ext = os.path.splitext(path)[1].lower()
import pandas as pd
if ext in (".xlsx", ".xls"):
    xl = pd.ExcelFile(path)
    print("Sheets:", xl.sheet_names)
    for name in xl.sheet_names[:5]:
        df = xl.parse(name)
        print(f"\\n=== Sheet: {name} ({len(df)} 行 × {len(df.columns)} 列) ===")
        print("列与类型:", {str(c): str(t) for c, t in df.dtypes.items()})
        print("缺失值:", {str(c): int(v) for c, v in df.isna().sum().items() if v > 0})
        print(df.head(8).to_string(index=False))
        num = df.select_dtypes(include="number")
        if not num.empty:
            print("\\n数值汇总:")
            print(num.describe().round(4).to_string())
elif ext == ".csv":
    df = pd.read_csv(path, low_memory=False)
    print(f"CSV: {len(df)} 行 × {len(df.columns)} 列")
    print("列与类型:", {str(c): str(t) for c, t in df.dtypes.items()})
    print("缺失值:", {str(c): int(v) for c, v in df.isna().sum().items() if v > 0})
    print(df.head(10).to_string(index=False))
    num = df.select_dtypes(include="number")
    if not num.empty:
        print("\\n数值汇总:")
        print(num.describe().round(4).to_string())
elif ext == ".json":
    df = pd.read_json(path)
    print(f"JSON: {len(df)} 行 × {len(df.columns)} 列")
    print(df.head(10).to_string(index=False))
elif ext == ".parquet":
    df = pd.read_parquet(path)
    print(f"Parquet: {len(df)} 行 × {len(df.columns)} 列")
    print(df.head(10).to_string(index=False))
else:
    raise ValueError("不支持的数据格式: " + ext)
`
      return await this.runPythonScript(toolCall.id, pythonBin, workTmp, cwd, script, timeoutMs, signal)
    }

    if (action === 'run') {
      const code = String(toolCall.arguments.code || '')
      if (!code.trim()) return this.error(toolCall.id, 'run 操作需要 code 参数')
      const script = `${PYTHON_PRELUDE}\n${code}\n`
      return await this.runPythonScript(toolCall.id, pythonBin, workTmp, cwd, script, timeoutMs, signal)
    }

    return this.error(toolCall.id, `未知操作: ${action}`)
  }

  private async detectPython(): Promise<string | null> {
    for (const bin of process.platform === 'win32' ? ['python', 'py', 'python3'] : ['python3', 'python']) {
      try {
        await execFileAsync(bin, ['--version'], { timeout: 4_000, windowsHide: true })
        return bin
      } catch {
        continue
      }
    }
    return null
  }

  private snapshotImages(dir: string): Map<string, number> {
    const map = new Map<string, number>()
    try {
      for (const name of readdirSync(dir)) {
        if (!/\.(png|jpe?g|webp)$/i.test(name)) continue
        const full = join(dir, name)
        try {
          map.set(full, statSync(full).mtimeMs)
        } catch { /* ignore */ }
      }
    } catch { /* ignore */ }
    return map
  }

  private async runPythonScript(
    toolCallId: string,
    pythonBin: string,
    workTmp: string,
    cwd: string,
    script: string,
    timeoutMs: number,
    signal?: AbortSignal
  ): Promise<ToolResult> {
    const scriptPath = join(workTmp, `job-${Date.now()}-${Math.random().toString(36).slice(2, 6)}.py`)
    writeFileSync(scriptPath, script, 'utf-8')

    const beforeImages = this.snapshotImages(cwd)
    const started = Date.now()

    try {
      const { stdout, stderr } = await execFileAsync(pythonBin, ['-X', 'utf8', scriptPath], {
        cwd: existsSync(cwd) ? cwd : undefined,
        timeout: timeoutMs,
        maxBuffer: 4 * 1024 * 1024,
        windowsHide: true,
        env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
        signal,
      })

      // 自动发现本轮新产出/更新的图片图表，直接作为 screenshot 回传给 V4.1-Flash 原生 ViT 视觉自检
      const afterImages = this.snapshotImages(cwd)
      const newCharts: string[] = []
      for (const [imgPath, mtime] of afterImages.entries()) {
        const prev = beforeImages.get(imgPath)
        if (prev === undefined || mtime > prev) newCharts.push(imgPath)
      }

      let chartDataUrl: string | undefined
      if (newCharts.length > 0) {
        const latestChart = newCharts[newCharts.length - 1]
        try {
          const buf = readFileSync(latestChart)
          if (buf.length > 0 && buf.length <= 8 * 1024 * 1024) {
            const mime = extname(latestChart).toLowerCase() === '.png' ? 'image/png' : 'image/jpeg'
            chartDataUrl = `data:${mime};base64,${buf.toString('base64')}`
          }
        } catch { /* ignore */ }
      }

      const elapsed = ((Date.now() - started) / 1000).toFixed(2)
      const out = (stdout || '').trim()
      const err = (stderr || '').trim()
      const parts = [
        `## 📊 数据分析执行完成（${elapsed}s）`,
        out ? `\`\`\`\n${out.slice(0, 12_000)}\n\`\`\`` : '*(无标准输出)*',
      ]
      if (err) parts.push(`### 提示/警告\n\`\`\`\n${err.slice(0, 2000)}\n\`\`\``)
      if (newCharts.length > 0) {
        parts.push(`### 已产出图表（已同步送入原生视觉通道自检）\n${newCharts.map((p) => `- \`${p}\``).join('\n')}`)
      }

      return {
        toolCallId,
        toolName: 'data_analyst',
        content: parts.join('\n\n'),
        success: true,
        displayType: 'text',
        ...(chartDataUrl ? { screenshot: chartDataUrl } : {}),
        metadata: { elapsed, charts: newCharts },
      }
    } catch (e) {
      const err = e as { stdout?: string; stderr?: string; message?: string }
      const detail = `${err.stderr || ''}\n${err.stdout || ''}`.trim() || err.message || '执行失败'
      return this.error(toolCallId, `Python 数据脚本报错：\n${detail.slice(0, 4000)}`)
    }
  }

  private error(toolCallId: string, msg: string): ToolResult {
    return { toolCallId, toolName: 'data_analyst', content: '', success: false, error: msg }
  }
}
