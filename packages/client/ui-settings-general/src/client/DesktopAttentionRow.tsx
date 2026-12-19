/** Desktop reminder switch; persistence and notification dispatch stay in Electron. */
import { useCallback } from 'react'
import { Switch } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { DesktopAttentionSnapshot, DesktopAttentionSource } from './desktop-attention-source.ts'
import type { DesktopAttentionKey } from '../types.ts'
import css from './DesktopAttentionRow.module.css'

/** Accepted switch category, shared observation and writer. */
export interface DesktopAttentionRowInjected {
  hooks: { attention: DesktopAttentionSource['store'] }
  category: DesktopAttentionKey
  set(key: DesktopAttentionKey, enabled: boolean): Promise<void>
}

/**
 * Render one Desktop reminder preference.
 * @param props - shared observation, category, writer and localized copy.
 * @returns the Notifications settings row.
 */
export function DesktopAttentionRow({ useAttention, category, set, t }:
  PropsRuntime<'settings.general.group.notifications.item'> & PropsLocale<'settings'> & InjectFace<DesktopAttentionRowInjected>) {
  const { preferences, failed, pending }: DesktopAttentionSnapshot = useAttention(value => value)
  const own = pending?.key === category
  const enabled = own ? pending.enabled : preferences?.[category] ?? true
  const changeEnabled = useCallback((next: boolean): void => { void set(category, next) }, [category, set])
  const title = t(`desktop.attention.${category}.title`)
  return <div className={css.row} role="group" aria-label={title}>
    <div className={css.rowText}>
      <div className={css.title}>{title}</div>
      <div className={css.description}>{t(`desktop.attention.${category}.description`)}</div>
      {failed && <div role="alert">{t('desktop.attention.saveError')}</div>}
    </div>
    <Switch checked={enabled} disabled={pending !== undefined} label={title} onChange={changeEnabled} />
  </div>
}
