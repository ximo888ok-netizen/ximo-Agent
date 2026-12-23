import { execFile } from 'child_process'
import { promisify } from 'util'
import { resolve, extname, basename } from 'path'
import { existsSync, readFileSync, statSync } from 'fs'
import type { Tool } from '@main/tools/Tool'
import type { ToolDefinition, ToolCall, ToolResult, StreamChunk, ToolContext } from '@shared/types'

const execFileAsync = promisify(execFile)

/**
 * DocParseTool — 多文档/PDF/扫描件高保真结构化解析工具
 *
 * 双引擎策略：
 * 1. 官方 DeepSeek 通道下，优先调用 DeepSeek Files API（支持 PDF/Word/PPT 最多 1000 页 / 100MiB，
 *    自动完成多栏排版、合并表格与扫描件 OCR 识别）；
 * 2. 本地离线 / 自定义服务商 / API 不可用时，无缝降级为本地 Python（pymupdf / pdfplumber / python-docx / openpyxl）解析。
 */
export class DocParseTool implements Tool {
  readonly definition: ToolDefinition = {
    name: 'doc_parse',
    description:
      '高保真解析 PDF、扫描件、Word(.docx)、Excel(.xlsx)、PPT(.pptx) 与纯文本长文档，还原多栏文字、表格与页码结构。' +
      '官方 DeepSeek 通道自动启用云端富排版解析（最高 1000 页 / 100MiB），离线或第三方通道自动降级本地 Python 解析。',
    parameters: {
      type: 'object',
      properties: {
        filePath: {
          type: 'string',
          description: '本地文档路径（.pdf / .docx / .xlsx / .pptx / .txt / .csv / .md）'
        },
        mode: {
          type: 'string',
          enum: ['rich_layout', 'text_only'],
          default: 'rich_layout',
          description: 'rich_layout=富排版/表格/扫描件识别（默认）；text_only=极速纯文本提取'
        },
        maxPages: {
          type: 'number',
          default: 50,
          description: '本地降级解析时最多读取页数（默认 50）'
        }
      },
      required: ['filePath']
    }
  }

  async execute(
    toolCall: ToolCall,
    onChunk?: (chunk: StreamChunk) => void,
    signal?: AbortSignal,
    context?: ToolContext
  ): Promise<ToolResult> {
    const filePath = resolve(String(toolCall.arguments.filePath || ''))
    const mode = toolCall.arguments.mode === 'text_only' ? 'text_only' : 'rich_layout'
    const maxPages = Math.max(1, Math.min(300, Number(toolCall.arguments.maxPages) || 50))

    if (!filePath || !existsSync(filePath)) {
      return this.error(toolCall.id, `文档不存在：${filePath}`)
    }

    onChunk?.({ toolStatus: 'calling', toolName: 'doc_parse' })

    const ext = extname(filePath).toLowerCase()
    const size = statSync(filePath).size

    // 1. 纯文本类直接读取
    if (['.txt', '.md', '.csv', '.json', '.xml', '.yaml', '.yml', '.log'].includes(ext)) {
      const content = readFileSync(filePath, 'utf-8').slice(0, 60_000)
      return {
        toolCallId: toolCall.id,
        toolName: 'doc_parse',
        content: `## 📄 文档内容：\`${basename(filePath)}\`\n\n${content}`,
        success: true,
        displayType: 'text',
        metadata: { filePath, engine: 'direct', size },
      }
    }

    // 2. 官方 DeepSeek 通道优先尝试 Files API 上传与结构化解析（≤100 MiB）
    const isOfficialDeepSeek = /api\.deepseek\.com/i.test(context?.baseUrl || '')
    if (isOfficialDeepSeek && context?.apiKey && size <= 100 * 1024 * 1024 && ['.pdf', '.docx', '.pptx', '.xlsx'].includes(ext)) {
      const cloudRes = await this.tryDeepSeekFilesParse(filePath, context.apiKey, context.baseUrl!, mode, signal)
      if (cloudRes) {
        return {
          toolCallId: toolCall.id,
          toolName: 'doc_parse',
          content: `## 📄 DeepSeek 云端富排版解析：\`${basename(filePath)}\`\n\n${cloudRes.slice(0, 60_000)}`,
          success: true,
          displayType: 'text',
          metadata: { filePath, engine: 'deepseek_files', size },
        }
      }
    }

    // 3. 本地 Python 高保真解析兜底（pymupdf / pdfplumber / python-docx / openpyxl / python-pptx）
    const localOut = await this.parseLocallyWithPython(filePath, maxPages, signal)
    if (localOut.ok) {
      return {
        toolCallId: toolCall.id,
        toolName: 'doc_parse',
        content: `## 📄 本地文档解析：\`${basename(filePath)}\`\n\n${localOut.text.slice(0, 60_000)}`,
        success: true,
        displayType: 'text',
        metadata: { filePath, engine: 'local_python', size },
      }
    }

    return this.error(toolCall.id, localOut.error || '文档解析失败：请确认已安装 Python 3 及 pymupdf/pdfplumber/python-docx。')
  }

  private async tryDeepSeekFilesParse(
    filePath: string,
    apiKey: string,
    baseUrl: string,
    mode: 'rich_layout' | 'text_only',
    signal?: AbortSignal
  ): Promise<string | null> {
    try {
      const root = baseUrl.replace(/\/+$/, '')
      const buf = readFileSync(filePath)
      const form = new FormData()
      form.append('file', new Blob([buf]), basename(filePath))
      form.append('purpose', mode === 'rich_layout' ? 'rich_layout_recognition' : 'text_recognition')

      const uploadResp = await fetch(`${root}/files`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${apiKey}` },
        body: form,
        signal,
      })
      if (!uploadResp.ok) return null
      const uploaded = (await uploadResp.json()) as { id?: string; content?: string }
      if (uploaded.content) return uploaded.content
      if (!uploaded.id) return null

      const contentResp = await fetch(`${root}/files/${encodeURIComponent(uploaded.id)}/content`, {
        headers: { Authorization: `Bearer ${apiKey}` },
        signal,
      })
      if (!contentResp.ok) return null
      const text = await contentResp.text()
      return text.trim() || null
    } catch {
      return null
    }
  }

  private async parseLocallyWithPython(
    filePath: string,
    maxPages: number,
    signal?: AbortSignal
  ): Promise<{ ok: boolean; text: string; error?: string }> {
    const pyCode = `
import os, sys
path = sys.argv[1]
max_pages = int(sys.argv[2])
ext = os.path.splitext(path)[1].lower()
out = []
if ext == ".pdf":
    try:
        import fitz
        doc = fitz.open(path)
        out.append(f"总页数: {len(doc)}")
        for i in range(min(len(doc), max_pages)):
            out.append(f"\\n--- 第 {i+1} 页 ---\\n" + doc[i].get_text("text"))
    except ImportError:
        import pypdf
        reader = pypdf.PdfReader(path)
        out.append(f"总页数: {len(reader.pages)}")
        for i in range(min(len(reader.pages), max_pages)):
            out.append(f"\\n--- 第 {i+1} 页 ---\\n" + (reader.pages[i].extract_text() or ""))
elif ext == ".docx":
    import docx
    d = docx.Document(path)
    for p in d.paragraphs:
        if p.text.strip(): out.append(p.text)
    for ti, t in enumerate(d.tables):
        out.append(f"\\n[表格 {ti+1}]")
        for row in t.rows:
            out.append(" | ".join(c.text.strip().replace("\\n", " ") for c in row.cells))
elif ext == ".pptx":
    from pptx import Presentation
    prs = Presentation(path)
    for idx, slide in enumerate(prs.slides, 1):
        out.append(f"\\n--- Slide {idx} ---")
        for shape in slide.shapes:
            if shape.has_text_frame:
                t = shape.text_frame.text.strip()
                if t: out.append(t)
elif ext in (".xlsx", ".xls"):
    import openpyxl
    wb = openpyxl.load_workbook(path, data_only=True)
    for name in wb.sheetnames[:8]:
        ws = wb[name]
        out.append(f"\\n=== Sheet: {name} ({ws.max_row}x{ws.max_column}) ===")
        for r in list(ws.iter_rows(values_only=True))[:120]:
            if any(v is not None for v in r):
                out.append(" | ".join("" if v is None else str(v) for v in r))
else:
    raise ValueError("不支持格式: " + ext)
print("\\n".join(out))
`
    for (const bin of process.platform === 'win32' ? ['python', 'py', 'python3'] : ['python3', 'python']) {
      try {
        const { stdout } = await execFileAsync(bin, ['-X', 'utf8', '-c', pyCode, filePath, String(maxPages)], {
          timeout: 60_000,
          maxBuffer: 8 * 1024 * 1024,
          windowsHide: true,
          env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
          signal,
        })
        return { ok: true, text: stdout.trim() }
      } catch (e) {
        const err = e as { code?: string; stderr?: string; message?: string }
        if (err.code === 'ENOENT') continue
        return { ok: false, text: '', error: (err.stderr || err.message || '本地解析失败').slice(0, 1200) }
      }
    }
    return { ok: false, text: '', error: '未检测到 Python 3 运行时' }
  }

  private error(toolCallId: string, msg: string): ToolResult {
    return { toolCallId, toolName: 'doc_parse', content: '', success: false, error: msg }
  }
}
