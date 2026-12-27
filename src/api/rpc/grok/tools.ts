import { SESSION_PATH } from '../../types/session.generated'
import type { TransportCore } from '../../transport'
import { unwrapExtResult, postResult } from '../core'
import { newIdempotencyKey } from '../../idempotency'
import type { CustomModelConfig, CustomModelFilters } from '../../types'
import type { SettingsPatch, SettingsPayload } from '../../transport'
import { modelPatchBody } from '../tools'

export const toolsRpc = {
  /**
   * POST /api/extensions/grok/memory/flush → _x.ai/memory/flush. The agent answers with its
   * `MemoryFlushResponse` (disposition / through_turn), which is what the
   * /flush outcome line renders (TUI handle_memory_command_complete).
   * No transport deadline: the run is an LLM summary and the pager's /flush
   * waits for it without a cap, so a 30s cap here only produced a bogus
   * failure line while the flush was still running.
   */
  async memoryFlush(this: TransportCore, sessionId: string, idempotencyKey?: string) {
    return unwrapExtResult<Record<string, unknown>>(
      await postResult(this, SESSION_PATH.GrokMemoryFlush, { sessionId }, {
        timeoutMs: 0,
        idempotencyKey: idempotencyKey ?? newIdempotencyKey(),
      }),
    )
  },

  /**
   * POST /api/extensions/grok/memory/rewrite → _x.ai/memory/rewrite (the /remember note
   * rewriter). No transport deadline, like flush/dream: the rewrite is an LLM
   * call and the pager runs it through its no-deadline memory command helper.
   */
  async memoryRewrite(this: TransportCore, sessionId: string, rawText: string, contextSummary?: string, idempotencyKey?: string) {
    const res = await this.fetch(
      this.url(SESSION_PATH.GrokMemoryRewrite),
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sessionId,
          rawText,
          ...(contextSummary ? { contextSummary } : {}),
        }),
      },
      { timeoutMs: 0, idempotencyKey: idempotencyKey ?? newIdempotencyKey() },
    )
    const data = await res.json()
    if (!res.ok || data.ok === false) {
      throw new Error(data.error || `memory rewrite failed (${res.status})`)
    }
    return data
  },

  async listCustomModels(this: TransportCore): Promise<CustomModelConfig[]> {
    const res = await postJsonRpc(this, this.url(SESSION_PATH.GrokModelsList), {})
    return parseCustomModels(res)
  },

  /**
   * 读**指定** host 的自定义模型（跨 host 导入的源列表）。经 hub 中继
   * （forceRelay）指向那台 host——不按选中 host 的近路自动判定：问的是
   * 目标那台，不是正在使用的这台。非 hub 模式没有第二台 host，抛错，
   * 调用方据此禁用入口。
   */
  async listCustomModelsFromHost(this: TransportCore, hostId: string): Promise<CustomModelConfig[]> {
    const url = this.urlForHost(hostId, SESSION_PATH.GrokModelsList)
    if (!url) throw new Error('仅 Hub 模式支持读取其他 Host 的模型配置')
    const res = await this.fetch(
      url,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      },
      { forceRelay: true },
    )
    return parseCustomModels(res)
  },

  async upsertCustomModel(this: TransportCore, cfg: CustomModelConfig, idempotencyKey?: string) {
    const { id, ...values } = cfg
    const res = await this.fetch(this.url(SESSION_PATH.GrokModelsUpsert), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id, values }),
    }, { idempotencyKey: idempotencyKey ?? newIdempotencyKey() })
    const data = await res.json()
    if (!res.ok || data.ok === false) throw new Error(data.error || 'save custom model failed')
    return data
  },

  async deleteCustomModel(this: TransportCore, id: string, idempotencyKey?: string) {
    const res = await this.fetch(this.url(SESSION_PATH.GrokModelsDelete), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id }),
    }, { idempotencyKey: idempotencyKey ?? newIdempotencyKey() })
    const data = await res.json()
    if (!res.ok || data.ok === false) throw new Error(data.error || 'delete custom model failed')
    return data
  },

  /**
   * POST /api/extensions/grok/models/filters — 读 config.toml `[models]` 的目录过滤名单
   * （hidden_models / disabled_models）。
   */
  async listModelFilters(this: TransportCore): Promise<CustomModelFilters> {
    const res = await postJsonRpc(this, this.url(SESSION_PATH.GrokModelsFilters), {})
    return parseModelFilters(res)
  },

  /**
   * POST /api/extensions/grok/models/set-filters — 写目录过滤名单。省略的键保持原样（部分更
   * 新），空数组表示清空该名单（host 侧会删掉对应的键）。host 写完会重载
   * 模型目录，改动随即反映到模型列表。
   */
  async setModelFilters(this: TransportCore, filters: Partial<CustomModelFilters>, idempotencyKey?: string) {
    const res = await this.fetch(this.url(SESSION_PATH.GrokModelsSetFilters), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(filters),
    }, { idempotencyKey: idempotencyKey ?? newIdempotencyKey() })
    const data = await res.json()
    if (!res.ok || data.ok === false) throw new Error(data.error || 'save model filters failed')
    return data
  },

  async setDefaultModel(
    this: TransportCore,
    modelId: string,
    reasoningEffort?: string,
    sessionId?: string,
    contextWindow?: number,
    idempotencyKey?: string,
  ) {
    const res = await this.fetch(this.url(SESSION_PATH.GrokModelsSetDefault), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...modelPatchBody(modelId, reasoningEffort, contextWindow), ...(sessionId ? { sessionId } : {}) }),
    }, { idempotencyKey: idempotencyKey ?? newIdempotencyKey() })
    const data = await res.json()
    if (!res.ok || data.ok === false) throw new Error(data.error || 'set default model failed')
    return data
  },

  async settings(this: TransportCore): Promise<SettingsPayload> {
    const res = await this.fetch(this.url(SESSION_PATH.GrokSettings))
    const data = await res.json().catch(() => ({}))
    if (!res.ok || data.ok === false) {
      throw new Error(data.error || `settings failed (${res.status})`)
    }
    return readSettingsPayload(data)
  },

  async updateSettings(
    this: TransportCore,
    patch: SettingsPatch,
    idempotencyKey?: string,
  ): Promise<SettingsPayload> {
    const res = await this.fetch(this.url(SESSION_PATH.GrokSettings), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    }, { idempotencyKey: idempotencyKey ?? newIdempotencyKey() })
    const data = await res.json().catch(() => ({}))
    if (!res.ok || data.ok === false) {
      throw new Error(data.error || `update settings failed (${res.status})`)
    }
    return readSettingsPayload(data)
  },
}

/** /api/extensions/grok/settings 的应答：每张 config.toml 表按自己的 TOML 路径返回。
 *  只丢弃非对象值（`ok` 之类）；具体展示哪些表由设置面板决定。 */
function readSettingsPayload(data: unknown): SettingsPayload {
  const out: Record<string, unknown> = {}
  if (data && typeof data === 'object' && !Array.isArray(data)) {
    for (const [key, value] of Object.entries(data as Record<string, unknown>)) {
      if (value && typeof value === 'object' && !Array.isArray(value)) out[key] = value
    }
  }
  return out as SettingsPayload
}

/** POST 一个 `{}` 体的 host 本地端点（自定义模型配置族都是这个形状）。 */
async function postJsonRpc(
  core: TransportCore,
  url: string,
  body: Record<string, unknown>,
  idempotencyKey?: string,
): Promise<Response> {
  return core.fetch(
    url,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    },
    idempotencyKey ? { idempotencyKey } : undefined,
  )
}

/** 解析 `{ok, models}` 信封：失败抛出 host 自己的说法。 */
async function parseCustomModels(res: Response): Promise<CustomModelConfig[]> {
  const data = (await res.json().catch(() => ({}))) as {
    ok?: boolean
    error?: string
    models?: CustomModelConfig[]
  }
  if (!res.ok || data.ok === false) {
    throw new Error(data.error || `list custom models failed (${res.status})`)
  }
  return Array.isArray(data.models) ? data.models : []
}

/** 解析 `{ok, hidden, disabled}` 信封：缺字段/非字符串项按空名单处理。 */
async function parseModelFilters(res: Response): Promise<CustomModelFilters> {
  const data = (await res.json().catch(() => ({}))) as {
    ok?: boolean
    error?: string
    hidden?: unknown
    disabled?: unknown
  }
  if (!res.ok || data.ok === false) {
    throw new Error(data.error || `list model filters failed (${res.status})`)
  }
  const patterns = (v: unknown): string[] =>
    Array.isArray(v) ? v.filter((s): s is string => typeof s === 'string') : []
  return { hidden: patterns(data.hidden), disabled: patterns(data.disabled) }
}
