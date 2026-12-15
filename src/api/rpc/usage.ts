import type { ReportRequest } from '../types/session.payloads.generated'
import { SESSION_PATH } from '../types/session.generated'
import type { TransportCore } from '../transport'

/** 设备用量报表。 */
export const usageRpc = {
  async usageReport(this: TransportCore,
    opts: ReportRequest = {},
  ): Promise<import('../types').UsageReportData> {
    const res = await this.fetch(this.url(SESSION_PATH.Report), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(opts),
    })
    const data = await res.json().catch(() => ({}))
    if (!res.ok || data.ok === false) {
      throw new Error(data.error || `usage report failed (${res.status})`)
    }
    const result = data.result ?? {}
    return result && typeof result === 'object' ? result : {}
  },
}
