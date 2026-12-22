import { toolRegistry } from '@main/tools'

// ── MCP 全局单例 ──
// 避免每次 chat:start 都重新连接所有 MCP 服务器（减少连接延迟和开销）
let _mcpSession: import('@main/tools/Mcp/McpClient').McpSession | null = null
let _mcpConnected = false
let _connectingPromise: Promise<import('@main/tools/Mcp/McpClient').McpSession> | null = null
const _registeredMcpTools = new Set<string>()

function clearRegisteredMcpTools(): void {
  for (const name of _registeredMcpTools) {
    toolRegistry.unregister(name)
  }
  _registeredMcpTools.clear()
}

/** 获取（或创建并连接）MCP 会话单例 — 连接后自动将 MCP 工具注册到 toolRegistry */
export async function getMcpSession(timeoutMs: number): Promise<import('@main/tools/Mcp/McpClient').McpSession> {
  if (_mcpSession && _mcpConnected) return _mcpSession
  if (_connectingPromise) return _connectingPromise

  _connectingPromise = (async () => {
    const { McpSession } = await import('@main/tools/Mcp/McpClient')
    if (!_mcpSession) {
      _mcpSession = new McpSession(timeoutMs)
      _mcpConnected = false
    }
    const result = await _mcpSession.connectAll()
    if (result.errors.length > 0) {
      console.warn('[MCP] 部分服务器连接失败:', result.errors)
    }
    _mcpConnected = true
    clearRegisteredMcpTools()
    // 始终覆盖注册最新 MCP 适配器，避免重连后仍指向已断开的旧客户端
    for (const tool of _mcpSession.getTools()) {
      toolRegistry.register(tool)
      _registeredMcpTools.add(tool.definition.name)
    }
    const discoverTool = _mcpSession.getDiscoverTool()
    if (discoverTool) {
      toolRegistry.register(discoverTool)
      _registeredMcpTools.add(discoverTool.definition.name)
    }
    return _mcpSession
  })().finally(() => {
    _connectingPromise = null
  })

  return _connectingPromise
}

/** MCP 设置变更时调用，强制下次重连 */
export function invalidateMcpSession(): void {
  clearRegisteredMcpTools()
  if (_mcpSession) {
    _mcpSession.disconnectAll().catch(() => {})
    _mcpSession = null
    _mcpConnected = false
  }
}
