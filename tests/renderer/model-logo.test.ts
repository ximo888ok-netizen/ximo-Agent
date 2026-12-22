import { describe, it, expect } from 'vitest'
import { resolveModelLogo, resolveProviderLogo } from '../../src/renderer/src/lib/model-logo'

describe('model-logo 全量模型与第三方服务商 Logo 匹配', () => {
  it.each([
    // 国产主流模型（含 OpenRouter / 硅基流动 / OneAPI 带前缀格式）
    ['deepseek-v4.1-flash', 'deepseek'],
    ['Pro/deepseek-ai/DeepSeek-R1', 'deepseek'],
    ['deepseek-v4-pro', 'deepseek'],
    ['qwen/qwen3-coder-480b', 'qwen'],
    ['QwQ-32B', 'qwen'],
    ['THUDM/glm-4-9b-chat', 'zhipu'],
    ['glm-5-plus', 'zhipu'],
    ['codegeex-4', 'codegeex'],
    ['moonshotai/kimi-k2-thinking', 'kimi'],
    ['moonshot-v1-128k', 'moonshot'],
    ['doubao-1.5-pro-256k', 'doubao'],
    ['bytedance-seed/seed-1.6-thinking', 'doubao'],
    ['ep-20261201-abcd', 'doubao'],
    ['MiniMax-M2.1', 'minimax'],
    ['MiniMax-H3', 'hailuo'],
    ['01-ai/yi-lightning', 'yi'],
    ['baichuan4-turbo', 'baichuan'],
    ['step-3-pro', 'stepfun'],
    ['hunyuan-t1-latest', 'hunyuan'],
    ['ernie-4.5-turbo-128k', 'wenxin'],
    ['spark-4.0-ultra', 'spark'],
    ['SenseNova-V6', 'sensenova'],
    ['internlm3-8b-instruct', 'internlm'],
    ['skywork-o1', 'skywork'],
    ['xiaomi/mimo-v2-flash', 'xiaomimimo'],
    ['pangu-ultra', 'huawei'],
    ['meituan/longcat-flash', 'longcat'],
    ['ling-1t', 'ling'],
    ['kling-v2', 'kling'],
    ['kwaipilot/kat-coder', 'kwaipilot'],
    // 国际主流模型
    ['gpt-5.2', 'openai'],
    ['openai/o3-mini', 'openai'],
    ['o4-mini-high', 'openai'],
    ['gpt-4o-mini', 'openai'],
    ['codex-mini-latest', 'codex'],
    ['sora-2', 'sora'],
    ['anthropic/claude-sonnet-4-6', 'claude'],
    ['claude-opus-4-5', 'claude'],
    ['google/gemini-3-pro-preview', 'gemini'],
    ['gemma-3-27b-it', 'gemma'],
    ['x-ai/grok-4', 'grok'],
    ['meta-llama/llama-4-maverick', 'meta'],
    ['mistralai/mistral-large-2411', 'mistral'],
    ['codestral-latest', 'mistral'],
    ['cohere/command-a-03-2025', 'cohere'],
    ['perplexity/sonar-pro', 'perplexity'],
    ['microsoft/phi-4', 'microsoft'],
    ['amazon.nova-pro-v1:0', 'nova'],
    ['nvidia/llama-3.3-nemotron-super-49b', 'nvidia'],
    ['ai21/jamba-1.5-large', 'ai21'],
    ['black-forest-labs/flux-1.1-pro', 'flux'],
    ['midjourney-v7', 'midjourney'],
    ['suno-v4', 'suno'],
  ])('模型 "%s" 正确匹配品牌 "%s"', (modelId, expectedId) => {
    const logo = resolveModelLogo(modelId)
    expect(logo?.id).toBe(expectedId)
    expect(logo?.src).toBeTruthy()
  })

  it('未知自定义微调模型自动回退到所属服务商品牌 Logo', () => {
    expect(resolveModelLogo('my-private-v1', { providerName: '硅基流动', baseUrl: 'https://api.siliconflow.cn/v1' })?.id).toBe('siliconcloud')
    expect(resolveModelLogo('custom-ft', { baseUrl: 'https://openrouter.ai/api/v1' })?.id).toBe('openrouter')
    expect(resolveModelLogo('local-model', { baseUrl: 'http://127.0.0.1:11434/v1' })?.id).toBe('ollama')
    expect(resolveModelLogo('local-gguf', { baseUrl: 'http://localhost:1234/v1' })?.id).toBe('lmstudio')
    expect(resolveModelLogo('endpoint-custom', { baseUrl: 'https://ark.cn-beijing.volces.com/api/v3' })?.id).toBe('volcengine')
  })

  it('服务商名称随意（如 "111"）时，按其配置的首个模型自动推断品牌 Logo', () => {
    const logo = resolveProviderLogo({
      id: 'p1',
      name: '111',
      baseUrl: 'https://my-relay.example.com/v1',
      models: ['deepseek-v4.1-flash'],
    })
    expect(logo?.id).toBe('deepseek')
  })

  it('单色品牌 SVG（OpenAI / Grok / Ollama）标记 monochrome=true 以支持暗色反相', () => {
    expect(resolveModelLogo('gpt-5')?.monochrome).toBe(true)
    expect(resolveModelLogo('grok-4')?.monochrome).toBe(true)
    expect(resolveModelLogo('deepseek-v4.1-flash')?.monochrome).toBe(false)
    expect(resolveModelLogo('claude-sonnet-4-6')?.monochrome).toBe(false)
  })
})
