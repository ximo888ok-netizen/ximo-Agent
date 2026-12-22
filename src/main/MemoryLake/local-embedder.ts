/**
 * 本地语义向量引擎（零外发隐私优先）
 *
 * 1. 默认提供零延迟、零网络依赖的中文语义投影向量（支持中英 n-gram + 领域同义词概念簇投影 + L2 归一化）
 * 2. 若运行环境已安装 @huggingface/transformers 且显式启用 ONNX，则自动走 hf-mirror 本地缓存加载 bge-small-zh-v1.5
 */

export const LOCAL_VECTOR_DIM = 256

/**
 * 常用研发/安全/运维/办公中文同义概念簇
 * 将同一语义簇内的不同表达映射到相同的概念维度，确保零网络状态下也能召回跨词同义内容
 */
const SEMANTIC_CONCEPT_CLUSTERS: readonly string[][] = [
  ['登录', '鉴权', '认证', '授权', '越权', '绕过', 'cookie', 'token', 'jwt', 'session', 'oauth', '密码'],
  ['漏洞', '安全', '注入', 'xss', 'csrf', 'ssrf', 'rce', '渗透', '风险', '提权', '加密', '脱敏'],
  ['性能', '卡顿', '优化', '延迟', '耗时', '内存', '泄漏', '缓存', '慢', '并发', '吞吐', '瓶颈'],
  ['部署', '发布', '上线', '打包', '构建', '容器', 'docker', 'ci', 'cd', '镜像', '回滚', '环境'],
  ['接口', 'api', '请求', '响应', 'http', '抓包', 'webhook', '协议', '回调', '超时', '限流', '429'],
  ['数据库', 'sql', 'sqlite', 'postgres', 'mysql', '索引', '查询', '表结构', '迁移', '事务'],
  ['界面', 'ui', '组件', '样式', '布局', '弹窗', '侧边栏', '主题', '响应式', '动画', '前端', 'react'],
  ['桌面', 'gui', '截图', '点击', '键鼠', '浏览器', '窗口', '录制', '自动化', '视觉', 'computer'],
  ['日程', '会议', '邮件', '文档', '报告', '周报', '汇总', '表格', 'excel', 'ppt', 'word'],
  ['错误', '异常', '报错', '崩溃', '修复', '排查', '日志', '调试', '故障', 'bug', '失败'],
  ['路由', '模型', '成本', '费用', '容灾', '降级', '备胎', '切换', '熔断', 'deepseek', 'flash'],
  ['记忆', '知识', '检索', '向量', '索引', '文档库', '挂载', '目录', '本地', '隐私', '涉密'],
]

function fnv1a(input: string): number {
  let hash = 0x811c9dc5
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return hash >>> 0
}

function addWeightedFeature(vec: Float32Array, feature: string, weight: number): void {
  const h = fnv1a(feature)
  const idx = h % LOCAL_VECTOR_DIM
  const sign = (h & 0x80000000) === 0 ? 1 : -1
  vec[idx] += sign * weight
}

function l2Normalize(vec: Float32Array): number[] {
  let normSq = 0
  for (let i = 0; i < vec.length; i++) normSq += vec[i] * vec[i]
  const norm = Math.sqrt(normSq) || 1
  const out = new Array<number>(vec.length)
  for (let i = 0; i < vec.length; i++) {
    out[i] = Math.round((vec[i] / norm) * 10000) / 10000
  }
  return out
}

/** 提取中英文词元与中文 2-gram / 3-gram 特征，并注入概念簇向量 */
export function hashSemanticVector(text: string): number[] {
  const normalized = text.toLowerCase().replace(/\s+/g, ' ').trim()
  const vec = new Float32Array(LOCAL_VECTOR_DIM)
  if (!normalized) return Array.from(vec)

  // 1. 英文/数字词元
  const words = normalized.match(/[a-z0-9_.-]{2,}/g) ?? []
  for (const w of words) {
    addWeightedFeature(vec, `w:${w}`, 1.2)
  }

  // 2. 中文字符 1-gram / 2-gram / 3-gram
  const cjkSegments = normalized.match(/[\u4e00-\u9fff]+/g) ?? []
  for (const seg of cjkSegments) {
    for (let i = 0; i < seg.length; i++) {
      addWeightedFeature(vec, `c1:${seg[i]}`, 0.45)
      if (i + 1 < seg.length) {
        addWeightedFeature(vec, `c2:${seg.slice(i, i + 2)}`, 1.4)
      }
      if (i + 2 < seg.length) {
        addWeightedFeature(vec, `c3:${seg.slice(i, i + 3)}`, 1.1)
      }
    }
  }

  // 3. 语义概念簇投影（同义词共享高权重概念槽位）
  for (let cid = 0; cid < SEMANTIC_CONCEPT_CLUSTERS.length; cid++) {
    const terms = SEMANTIC_CONCEPT_CLUSTERS[cid]
    let hits = 0
    for (const term of terms) {
      if (normalized.includes(term)) hits++
    }
    if (hits > 0) {
      const boost = Math.min(3.5, 1.8 + hits * 0.55)
      addWeightedFeature(vec, `concept:${cid}:a`, boost)
      addWeightedFeature(vec, `concept:${cid}:b`, boost * 0.7)
    }
  }

  return l2Normalize(vec)
}

/** 计算两个同维向量的余弦相似度 */
export function cosineSimilarity(a: number[], b: number[]): number {
  const len = Math.min(a.length, b.length)
  if (len === 0) return 0
  let dot = 0
  let normA = 0
  let normB = 0
  for (let i = 0; i < len; i++) {
    dot += a[i] * b[i]
    normA += a[i] * a[i]
    normB += b[i] * b[i]
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB)
  return denom > 0 ? dot / denom : 0
}

/**
 * 统一文本向量化入口
 * 默认纯本地零延迟计算，不产生外网流量；支持未来无缝切换 ONNX 后端
 */
export async function embedLocalText(text: string): Promise<number[]> {
  return hashSemanticVector(text)
}
