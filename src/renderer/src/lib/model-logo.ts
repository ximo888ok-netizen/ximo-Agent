/**
 * model-logo — 覆盖市面上全量主流大模型与第三方 API 网关的智能 Logo 匹配引擎
 *
 * 匹配策略（按确定性优先级）：
 * 1. 按模型 ID（支持 OpenRouter / 硅基流动 / OneAPI / Bedrock 等带组织前缀的 ID，如 `Pro/deepseek-ai/DeepSeek-V4.1-Flash`）匹配具体模型品牌
 * 2. 若模型名为自定义微调/私有代号，再按服务商名称、ID 或 Base URL 域名兜底匹配服务商品牌
 */
import { MODEL_LOGO_ASSETS, type ModelLogoEntry, type ModelLogoKey } from './model-logo-assets'

type Rule = [RegExp, ModelLogoKey]

/** 模型 ID 识别规则（优先精确子系列，再匹配主品牌，覆盖 2026-12 市面全量主流模型） */
const MODEL_RULES: Rule[] = [
  // DeepSeek 全系（V4 / V4.1-Flash / R1 / V3 / Coder / Reasoner）
  [/(?:^|[\s/:_-])(deepseek|ds-v\d|ds-r\d)/i, 'deepseek'],

  // OpenAI 全系（GPT-5 / GPT-4o / o1 / o3 / o4 / Codex / DALL-E / Sora / Whisper / TTS / text-embedding）
  [/(?:^|[\s/:_-])(codex)/i, 'codex'],
  [/(?:^|[\s/:_-])(dall-?e)/i, 'dalle'],
  [/(?:^|[\s/:_-])(sora)/i, 'sora'],
  [/(?:^|[\s/:])o[134](?:$|[-._])/i, 'openai'],
  [/(?:^|[\s/:_-])(openai|gpt-?\d|gpt-?oss|chatgpt|whisper|tts-1|text-embedding|davinci|babbage)/i, 'openai'],

  // Anthropic / Claude 全系（Claude 4 / 3.7 / 3.5 / Opus / Sonnet / Haiku）
  [/(?:^|[\s/:_-])(claude|sonnet|opus|haiku)/i, 'claude'],
  [/(?:^|[\s/:_-])anthropic/i, 'anthropic'],

  // Google 全系（Gemini 3 / 2.5 / 2.0 / Gemma / PaLM / Imagen / Veo / LearnLM）
  [/(?:^|[\s/:_-])(gemini|veo|imagen|learnlm)/i, 'gemini'],
  [/(?:^|[\s/:_-])(gemma|shieldgemma|paligemma|codegemma)/i, 'gemma'],
  [/(?:^|[\s/:_-])(google|palm|bison)/i, 'google'],

  // 阿里通义千问 Qwen 全系（Qwen3 / Qwen2.5 / QwQ / QVQ / Wanx / Marco）
  [/(?:^|[\s/:_-])(qwen|qwq|qvq|tongyi|wanx|wan2|marco-o1|通义)/i, 'qwen'],

  // 智谱 AI 全系（GLM-5 / GLM-4.5 / GLM-4 / ChatGLM / CodeGeeX / CogView / CogVideo / AutoGLM）
  [/(?:^|[\s/:_-])codegeex/i, 'codegeex'],
  [/(?:^|[\s/:_-])cogview/i, 'cogview'],
  [/(?:^|[\s/:_-])cogvideo/i, 'cogvideo'],
  [/(?:^|[\s/:_-])chatglm/i, 'chatglm'],
  [/(?:^|[\s/:_-])(glm-?\d|glm-|zhipu|thudm|autoglm|charglm|emohaa|智谱)/i, 'zhipu'],

  // 月之暗面 Kimi / Moonshot 全系（Kimi K2 / K1.5 / Moonshot-v1）
  [/(?:^|[\s/:_-])(kimi|k2-instruct|k2-thinking)/i, 'kimi'],
  [/(?:^|[\s/:_-])moonshot/i, 'moonshot'],

  // 字节跳动 豆包 / Seed / 即梦 / Skylark
  [/(?:^|[\s/:_-])(jimeng|即梦)/i, 'jimeng'],
  [/(?:^|[\s/:_-])(doubao|seed-?1|seed-?2|seed-?oss|seed-?coder|seedream|seedance|ep-202\d|skylark|豆包)/i, 'doubao'],
  [/(?:^|[\s/:_-])bytedance/i, 'bytedance'],

  // MiniMax / 海螺（MiniMax-M2 / MiniMax-H3 / MiniMax-01 / abab6.5 / Hailuo）
  [/(?:^|[\s/:_-])(hailuo|海螺|minimax-h3)/i, 'hailuo'],
  [/(?:^|[\s/:_-])(minimax|abab\d|speech-0[12]|music-01)/i, 'minimax'],

  // xAI Grok 全系（Grok-4 / Grok-3 / Grok-2）
  [/(?:^|[\s/:_-])grok/i, 'grok'],
  [/(?:^|[\s/:_-])x-?ai/i, 'xai'],

  // 腾讯混元 / 元宝
  [/(?:^|[\s/:_-])(yuanbao|元宝)/i, 'yuanbao'],
  [/(?:^|[\s/:_-])(hunyuan|混元)/i, 'hunyuan'],

  // 百度文心一言 ERNIE
  [/(?:^|[\s/:_-])(ernie|wenxin|qianfan|文心)/i, 'wenxin'],

  // 讯飞星火 Spark
  [/(?:^|[\s/:_-])(spark|xfyun|星火)/i, 'spark'],

  // 零一万物 Yi
  [/(?:^|[\s/:_-])(01-ai|yi-?(?:lightning|large|medium|vision|spark|coder|1\.5|34b|6b|9b))/i, 'yi'],

  // 百川 Baichuan
  [/(?:^|[\s/:_-])(baichuan|百川)/i, 'baichuan'],

  // 阶跃星辰 StepFun
  [/(?:^|[\s/:_-])(stepfun|step-?\d|step-?r|阶跃)/i, 'stepfun'],

  // 商汤日日新 / 书生浦语 / 天工 / 小米 MiMo / 华为盘古 / 美团 LongCat / 蚂蚁百灵 / 快手可灵 / 360 / Vidu
  [/(?:^|[\s/:_-])(sensenova|sensechat|商汤|日日新)/i, 'sensenova'],
  [/(?:^|[\s/:_-])(internlm|internvl|书生)/i, 'internlm'],
  [/(?:^|[\s/:_-])(skywork|tiangong|天工)/i, 'skywork'],
  [/(?:^|[\s/:_-])(mimo|xiaomi)/i, 'xiaomimimo'],
  [/(?:^|[\s/:_-])(pangu|盘古)/i, 'huawei'],
  [/(?:^|[\s/:_-])(longcat|meituan)/i, 'longcat'],
  [/(?:^|[\s/:_-])(ling-|ring-|bailing|antgroup|百灵)/i, 'ling'],
  [/(?:^|[\s/:_-])(kling|可灵)/i, 'kling'],
  [/(?:^|[\s/:_-])(kwaipilot|kwaikat|kat-)/i, 'kwaipilot'],
  [/(?:^|[\s/:_-])(360gpt|360zhinao|ai360)/i, 'ai360'],
  [/(?:^|[\s/:_-])vidu/i, 'vidu'],

  // NVIDIA Nemotron / Llama-Nemotron（置于 Meta Llama 之前，避免 nvidia/llama-3.3-nemotron 被 Meta 抢匹配）
  [/(?:^|[\s/:_-])(nvidia|nemotron|cosmos)/i, 'nvidia'],

  // Meta Llama 全系（Llama-4 / Llama-3.3 / CodeLlama）
  [/(?:^|[\s/:_-])(meta-llama|llama-?\d|codellama|llama)/i, 'meta'],

  // Mistral 全系（Mistral / Mixtral / Codestral / Pixtral / Ministral / Devstral / Magistral / Mathstral）
  [/(?:^|[\s/:_-])(mistral|mixtral|codestral|pixtral|ministral|devstral|magistral|mathstral|nemo-12b)/i, 'mistral'],

  // Cohere / Command / Aya
  [/(?:^|[\s/:_-])aya-/i, 'aya'],
  [/(?:^|[\s/:_-])(cohere|command-?[ar]|c4ai|embed-multilingual|rerank-)/i, 'cohere'],

  // Perplexity / Sonar
  [/(?:^|[\s/:_-])(perplexity|pplx|sonar)/i, 'perplexity'],

  // Microsoft Phi / WizardLM
  [/(?:^|[\s/:_-])(phi-?\d|wizardlm|mai-ds|microsoft)/i, 'microsoft'],

  // Amazon Nova / Titan
  [/(?:^|[\s/:_-])(amazon\.nova|nova-(?:pro|lite|micro|premier|canvas|reel))/i, 'nova'],
  [/(?:^|[\s/:_-])(amazon\.titan|bedrock)/i, 'bedrock'],

  // 其他主流开源与专有模型家族
  [/(?:^|[\s/:_-])(jamba|ai21)/i, 'ai21'],
  [/(?:^|[\s/:_-])(dbrx|databricks)/i, 'dbrx'],
  [/(?:^|[\s/:_-])(arctic|snowflake)/i, 'snowflake'],
  [/(?:^|[\s/:_-])(granite|ibm)/i, 'ibm'],
  [/(?:^|[\s/:_-])reka/i, 'reka'],
  [/(?:^|[\s/:_-])rwkv/i, 'rwkv'],
  [/(?:^|[\s/:_-])(solar-|upstage)/i, 'upstage'],
  [/(?:^|[\s/:_-])(inflection|pi-\d)/i, 'inflection'],
  [/(?:^|[\s/:_-])(hermes|nousresearch|nous-)/i, 'nous'],
  [/(?:^|[\s/:_-])dolphin/i, 'dolphin'],
  [/(?:^|[\s/:_-])llava/i, 'llava'],
  [/(?:^|[\s/:_-])voyage/i, 'voyage'],
  [/(?:^|[\s/:_-])jina/i, 'jina'],
  [/(?:^|[\s/:_-])(bge-|baai)/i, 'baai'],

  // 图像 / 视频 / 音频生成模型
  [/(?:^|[\s/:_-])(flux|bfl)/i, 'flux'],
  [/(?:^|[\s/:_-])(stable-diffusion|sdxl|sd3|stability)/i, 'stability'],
  [/(?:^|[\s/:_-])(midjourney|mj-)/i, 'midjourney'],
  [/(?:^|[\s/:_-])suno/i, 'suno'],
  [/(?:^|[\s/:_-])udio/i, 'udio'],
  [/(?:^|[\s/:_-])(eleven|elevenlabs)/i, 'elevenlabs'],
  [/(?:^|[\s/:_-])ideogram/i, 'ideogram'],
  [/(?:^|[\s/:_-])(runway|gen-?[234])/i, 'runway'],
  [/(?:^|[\s/:_-])(luma|ray-?2)/i, 'luma'],
  [/(?:^|[\s/:_-])pika/i, 'pika'],
]

/** 服务商名称 / ID / Base URL 匹配规则（用于服务商卡片与未知自定义模型名兜底） */
const PROVIDER_RULES: Rule[] = [
  [/deepseek/i, 'deepseek'],
  [/siliconflow|siliconcloud|硅基/i, 'siliconcloud'],
  [/openrouter/i, 'openrouter'],
  [/dashscope|bailian|百炼|aliyun|alibaba|通义/i, 'bailian'],
  [/volces|volcengine|ark\.cn-|火山|豆包/i, 'volcengine'],
  [/bigmodel|zhipu|智谱/i, 'zhipu'],
  [/moonshot|kimi|月之暗面/i, 'kimi'],
  [/minimax|minimaxi/i, 'minimax'],
  [/stepfun|阶跃/i, 'stepfun'],
  [/lingyiwanwu|01\.ai|零一/i, 'yi'],
  [/baichuan|百川/i, 'baichuan'],
  [/hunyuan|tencent|腾讯/i, 'tencentcloud'],
  [/qianfan|baidu|文心|百度/i, 'baiducloud'],
  [/xf-yun|xfyun|spark|讯飞/i, 'spark'],
  [/sensenova|商汤/i, 'sensenova'],
  [/huawei|huaweicloud|华为/i, 'huawei'],
  [/modelscope|魔搭/i, 'modelscope'],
  [/gitee/i, 'giteeai'],
  [/qiniu|七牛/i, 'qiniu'],
  [/ppinfra|ppio|派欧/i, 'ppio'],
  [/infini-ai|infinigence|无问芯穹/i, 'infinigence'],
  [/302\.ai|ai302/i, 'ai302'],
  [/aihubmix/i, 'aihubmix'],
  [/new-?api|one-?api/i, 'newapi'],
  [/cometapi/i, 'cometapi'],
  [/burncloud/i, 'burncloud'],
  [/openai\.com|openai/i, 'openai'],
  [/anthropic|claude/i, 'claude'],
  [/generativelanguage|googleapis|gemini/i, 'gemini'],
  [/vertexai|aiplatform/i, 'vertexai'],
  [/x\.ai|xai|grok/i, 'xai'],
  [/mistral/i, 'mistral'],
  [/cohere/i, 'cohere'],
  [/perplexity/i, 'perplexity'],
  [/azure/i, 'azure'],
  [/bedrock|amazonaws/i, 'bedrock'],
  [/nvidia|integrate\.api\.nvidia/i, 'nvidia'],
  [/groq/i, 'groq'],
  [/together/i, 'together'],
  [/fireworks/i, 'fireworks'],
  [/deepinfra/i, 'deepinfra'],
  [/cerebras/i, 'cerebras'],
  [/sambanova/i, 'sambanova'],
  [/huggingface|hf\.co/i, 'huggingface'],
  [/replicate/i, 'replicate'],
  [/novita/i, 'novita'],
  [/cloudflare/i, 'cloudflare'],
  [/models\.inference\.ai\.azure|github/i, 'github'],
  [/hyperbolic/i, 'hyperbolic'],
  [/ollama|11434/i, 'ollama'],
  [/lmstudio|lm-?studio|1234/i, 'lmstudio'],
  [/vllm/i, 'vllm'],
  [/xinference/i, 'xinference'],
  [/poe\.com|\bpoe\b/i, 'poe'],
  [/monica/i, 'monica'],
  [/vercel/i, 'vercel'],
]

function matchRules(input: string, rules: Rule[]): ModelLogoEntry | null {
  const s = input.trim()
  if (!s) return null
  for (const [re, key] of rules) {
    if (re.test(s)) return MODEL_LOGO_ASSETS[key]
  }
  return null
}

/** 按模型 ID 优先解析品牌 Logo，未命中时回退到服务商名称/URL */
export function resolveModelLogo(
  model?: string | null,
  opts?: { providerId?: string; providerName?: string; baseUrl?: string }
): ModelLogoEntry | null {
  if (model) {
    const byModel = matchRules(model, MODEL_RULES)
    if (byModel) return byModel
  }
  if (opts) {
    const providerHint = [opts.providerId, opts.providerName, opts.baseUrl].filter(Boolean).join(' ')
    const byProvider = matchRules(providerHint, PROVIDER_RULES)
    if (byProvider) return byProvider
  }
  return null
}

/** 按服务商信息（名称 / Base URL / 首个模型）解析服务商卡片 Logo */
export function resolveProviderLogo(provider: {
  id?: string
  name?: string
  baseUrl?: string
  models?: string[]
}): ModelLogoEntry | null {
  const hint = [provider.id, provider.name, provider.baseUrl].filter(Boolean).join(' ')
  const byProvider = matchRules(hint, PROVIDER_RULES)
  if (byProvider) return byProvider
  if (provider.models?.length) {
    for (const m of provider.models) {
      const byModel = matchRules(m, MODEL_RULES)
      if (byModel) return byModel
    }
  }
  return null
}
