/**
 * WindowsSandboxGuard — 面向自主/持续模式终端执行的进程环境净化与高危越界拦截层
 *
 * 借鉴 DeepSeek Harness (`@deepseek-ai/dsh-sandbox-windows-acl`) 安全隔离思想：
 * 1. **敏感凭据环境变量剥离（Env Sanitizer）**：子进程绝不继承宿主机的 LLM API Key、
 *    云厂商私钥、GitHub/NPM 令牌，防止被恶意依赖或提示词注入命令窃取。
 * 2. **凭据目录与破坏性系统指令确定性拦截**：
 *    在命令送入 PowerShell/Bash 前直接阻断读取 `~/.ssh` / `~/.aws` / 浏览器 Cookie 数据库 /
 *    Windows SAM 注册表，以及 `diskpart` / `bcdedit` / `vssadmin delete shadows` / 远程编码脚本直执等极高危操作。
 */

const SENSITIVE_ENV_KEY_RE =
  /^(?:DEEPSEEK_API_KEY|OPENAI_API_KEY|ANTHROPIC_API_KEY|GEMINI_API_KEY|AZURE_OPENAI_API_KEY|AWS_SECRET_ACCESS_KEY|AWS_SESSION_TOKEN|GITHUB_TOKEN|GH_TOKEN|GITLAB_TOKEN|NPM_TOKEN|PYPI_API_TOKEN|STRIPE_SECRET_KEY|SLACK_BOT_TOKEN|FEISHU_APP_SECRET|DINGTALK_SECRET)$/i

const BLOCKED_COMMAND_RULES: Array<{ re: RegExp; reason: string }> = [
  {
    re: /(?:~[\\/]\.ssh|[\\/]\.ssh[\\/]|id_rsa|id_ed25519|id_ecdsa)/i,
    reason: '禁止通过终端命令访问 SSH 私钥目录（.ssh / id_rsa / id_ed25519）',
  },
  {
    re: /(?:~[\\/]\.aws|[\\/]\.aws[\\/](?:credentials|config))/i,
    reason: '禁止通过终端命令访问云凭据目录（.aws）',
  },
  {
    re: /(?:Google[\\/]Chrome[\\/]User Data|Microsoft[\\/]Edge[\\/]User Data)[\\/].*(?:Cookies|Login Data|Local State)/i,
    reason: '禁止直接窃取浏览器 Cookie / 密码库文件（如需操作网页请使用 webmcp_bridge）',
  },
  {
    re: /\b(?:cmdkey\s+\/list|vaultcmd|reg\s+(?:save|export)\s+hklm\\(?:sam|system|security))\b/i,
    reason: '禁止导出 Windows 凭据管理器或 SAM 安全注册表',
  },
  {
    re: /\b(?:diskpart|bcdedit|vssadmin\s+delete\s+shadows|cipher\s+\/w:|format\s+[a-z]:)\b/i,
    reason: '禁止执行破坏性磁盘分区、引导项或卷影清除命令',
  },
  {
    re: /\b(?:iex|invoke-expression)\s*\(\s*(?:\(?\s*new-object\s+net\.webclient|irm\b|invoke-restmethod\b|curl\b)/i,
    reason: '禁止无审计直接下载并执行远程 PowerShell 内存脚本（IEX WebClient/irm）',
  },
]

/** 净化传给子进程的环境变量：剥离所有已知敏感 API Key / 云凭据，并排除 undefined 值 */
export function sanitizeChildEnv(env: NodeJS.ProcessEnv | undefined): Record<string, string> {
  const source = env ?? process.env
  const cleaned: Record<string, string> = {}
  for (const [k, v] of Object.entries(source)) {
    if (typeof v !== 'string') continue
    if (SENSITIVE_ENV_KEY_RE.test(k)) continue
    cleaned[k] = v
  }
  return cleaned
}

/** 对终端命令做 Windows 沙箱安全预检（凭据窃取与系统毁灭指令确定性阻断） */
export function inspectCommandSandboxSafety(command: string): { safe: boolean; reason?: string } {
  const trimmed = (command || '').trim()
  if (!trimmed) return { safe: true }
  for (const rule of BLOCKED_COMMAND_RULES) {
    if (rule.re.test(trimmed)) {
      return { safe: false, reason: `[Windows 沙箱安全拦截] ${rule.reason}` }
    }
  }
  return { safe: true }
}
