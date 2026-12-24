/**
 * Browser half of dsh-system-notification.
 *
 * It creates simple system notifications from the DSH desktop page, listens
 * for the Host's notification requests over a same-origin SSE stream, and adds
 * the "System notifications" settings page: two fixed built-in feature
 * switches plus the read-only caller registry.
 *
 * The notification itself is the standard Web Notifications API. There is no
 * Electron main-process bridge and no auxiliary application. Clicking a
 * notification asks the page window to focus; the OS keeps ownership of the
 * notification centre, permission and presentation.
 */
window.__ModuleLoader__.load({
  id: '@local/dsh-system-notification',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useEffect, useState } = React

    /** Locale namespace and the fixed Host API prefix. */
    const NS = 'systemNotifications'
    const API_BASE = '/dsh-system-notification/api'

    /** Fixed built-in modules; the Host independently accepts only these ids. */
    const MODULE_ROWS = [
      { id: 'replyComplete', labelKey: 'module.replyComplete.label', descriptionKey: 'module.replyComplete.description' },
      { id: 'awaitingAttention', labelKey: 'module.awaitingAttention.label', descriptionKey: 'module.awaitingAttention.description' },
    ]

    /** Dictionaries are inlined so the client bundle needs no runtime imports. */
    const zh = {
      nav: '系统通知',
      title: '系统通知',
      intro: '本插件只决定何时发送通知，以及通知的标题和正文；通知的显示、权限与提醒方式由 macOS 接管。点击通知会激活 DeepSeek Harness 窗口。',
      modulesTitle: '内置功能',
      modulesNote: '内置功能固定在插件代码中，只能在这里启用或停用。两项目前默认启用。',
      'module.replyComplete.label': '模型回复全部输出完成时通知',
      'module.replyComplete.description': '模型的一轮回复正常结束后发送通知。',
      'module.awaitingAttention.label': '模型回复因授权/提问暂停时通知',
      'module.awaitingAttention.description': '工具请求授权，或模型提出问题并等待你回答时发送通知。',
      'module.enabled': '已启用',
      'module.disabled': '已停用',
      callersTitle: '已登记的调用方',
      callersNote: '其他 DSH Host 插件调用开放 API 时提供这些信息；此处只读显示。',
      callersEmpty: '尚无已登记的调用方。',
      loading: '正在读取…',
      loadFailed: '读取失败',
      toggleFailed: '切换失败',
      'notify.replyComplete.title': '模型回复已完成',
      'notify.replyComplete.body': '会话「{title}」的模型回复已全部输出完成。',
      'notify.replyComplete.bodyNoTitle': '模型回复已全部输出完成。',
      'notify.awaiting.approval.title': '需要你的授权',
      'notify.awaiting.approval.body': '会话「{title}」的模型回复已暂停，等待你授权。',
      'notify.awaiting.approval.bodyNoTitle': '模型回复已暂停，等待你授权。',
      'notify.awaiting.question.title': '需要你的回答',
      'notify.awaiting.question.body': '会话「{title}」的模型回复已暂停，等待你回答。',
      'notify.awaiting.question.bodyNoTitle': '模型回复已暂停，等待你回答。',
    }

    const en = {
      nav: 'System notifications',
      title: 'System notifications',
      intro: 'This plugin only decides when to notify and the title and text. macOS owns presentation, permission and alert style. Clicking a notification activates the DeepSeek Harness window.',
      modulesTitle: 'Built-in features',
      modulesNote: 'Built-in features are fixed in code and can only be enabled or disabled here. Both are enabled by default.',
      'module.replyComplete.label': 'Notify when a model reply finishes',
      'module.replyComplete.description': 'Sends a notification after a normal model turn finishes.',
      'module.awaitingAttention.label': 'Notify when a reply pauses for approval or a question',
      'module.awaitingAttention.description': 'Sends a notification when a tool asks for approval or the model asks a question and waits for your answer.',
      'module.enabled': 'Enabled',
      'module.disabled': 'Disabled',
      callersTitle: 'Registered callers',
      callersNote: 'Other DSH Host plugins supply this information when using the public API; it is displayed read-only here.',
      callersEmpty: 'No caller has registered yet.',
      loading: 'Loading…',
      loadFailed: 'Load failed',
      toggleFailed: 'Toggle failed',
      'notify.replyComplete.title': 'Model reply finished',
      'notify.replyComplete.body': 'All model output for “{title}” is complete.',
      'notify.replyComplete.bodyNoTitle': 'The model reply is complete.',
      'notify.awaiting.approval.title': 'Approval needed',
      'notify.awaiting.approval.body': 'The model reply in “{title}” is paused and waiting for your approval.',
      'notify.awaiting.approval.bodyNoTitle': 'The model reply is paused and waiting for your approval.',
      'notify.awaiting.question.title': 'Answer needed',
      'notify.awaiting.question.body': 'The model reply in “{title}” is paused and waiting for your answer.',
      'notify.awaiting.question.bodyNoTitle': 'The model reply is paused and waiting for your answer.',
    }

    /** Styles use only host theme tokens so light/dark follow the app. */
    const STYLE_TEXT = `
.dsn-section { display: flex; flex-direction: column; gap: 28px; width: 100%; min-width: 0; padding: 8px 0; color: var(--dsw-alias-label-primary); }
.dsn-header { display: flex; flex-direction: column; gap: 6px; min-width: 0; }
.dsn-title { margin: 0; font-size: 18px; line-height: 28px; font-weight: 500; }
.dsn-intro { margin: 0; font-size: 13px; line-height: 20px; color: var(--dsw-alias-label-tertiary); }
.dsn-group { display: flex; flex-direction: column; gap: 10px; min-width: 0; }
.dsn-group-head { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.dsn-group-title { margin: 0; font-size: 13px; line-height: 22px; font-weight: 500; color: var(--dsw-alias-label-primary); }
.dsn-group-note { margin: 0; font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-secondary); }
.dsn-card { min-width: 0; padding: 0 16px; border: .5px solid var(--dsw-alias-settings-card-stroke, var(--dsw-alias-border-l2)); border-radius: var(--dsw-radius-xl, 16px); background: var(--dsw-alias-settings-card-fill, var(--dsw-alias-bg-layer-2)); }
.dsn-module { display: flex; align-items: center; justify-content: space-between; gap: 24px; padding: 16px 0; border-bottom: .5px solid var(--dsw-alias-border-l2); }
.dsn-module:last-child { border-bottom: 0; }
.dsn-module-copy { min-width: 0; }
.dsn-module-label { font-size: 14px; line-height: 20px; }
.dsn-module-description { margin-top: 4px; font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-secondary); }
.dsn-switch { box-sizing: border-box; position: relative; flex: 0 0 auto; width: 36px; height: 20px; padding: 2px; border: 0; border-radius: 999px; corner-shape: round; background: var(--dsw-alias-border-l3); cursor: pointer; }
.dsn-switch[aria-checked="true"] { background: var(--dsw-alias-brand-primary); }
.dsn-switch:disabled { cursor: default; opacity: .5; }
.dsn-switch:focus-visible { outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary)); outline-offset: 2px; }
.dsn-switch-thumb { display: block; width: 16px; height: 16px; border-radius: 50%; corner-shape: round; background: var(--dsw-alias-label-primary-foreground); transition: transform 120ms ease; }
.dsn-switch[aria-checked="false"] .dsn-switch-thumb { background: var(--dsw-alias-switch-thumb); }
.dsn-switch[aria-checked="true"] .dsn-switch-thumb { transform: translateX(16px); }
.dsn-callers { list-style: none; margin: 0; padding: 0; }
.dsn-caller { display: flex; flex-direction: column; gap: 4px; min-width: 0; padding: 16px 0; border-bottom: .5px solid var(--dsw-alias-border-l2); }
.dsn-caller:last-child { border-bottom: 0; }
.dsn-caller-head { display: flex; align-items: baseline; flex-wrap: wrap; gap: 6px; min-width: 0; }
.dsn-caller-name { font-size: 14px; line-height: 20px; overflow-wrap: anywhere; }
.dsn-caller-version { font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-tertiary); }
.dsn-caller-id { align-self: flex-start; max-width: 100%; margin: 0; font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-tertiary); overflow-wrap: anywhere; }
.dsn-caller-description { margin: 0; font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-secondary); white-space: pre-wrap; overflow-wrap: anywhere; }
.dsn-empty, .dsn-message { margin: 0; padding: 16px 0; font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-tertiary); }
.dsn-error { margin: 0; font-size: 12px; line-height: 18px; color: var(--dsw-alias-state-error-primary); overflow-wrap: anywhere; }
@media (prefers-reduced-motion: reduce) { .dsn-switch-thumb { transition: none; } }
`

    /** Same-origin request against the plugin's owner-only Host route. */
    async function request(pathname, init) {
      const options = init === undefined ? {} : { ...init }
      if (options.body !== undefined) {
        options.headers = { ...(options.headers ?? {}), 'content-type': 'application/json' }
      }
      options.cache = 'no-store'
      const response = await fetch(API_BASE + pathname, options)
      let payload = null
      try {
        payload = await response.json()
      } catch {
        // Surface a useful HTTP error below.
      }
      if (!response.ok || payload?.ok !== true) {
        throw new Error(typeof payload?.error === 'string' ? payload.error : `HTTP ${response.status}`)
      }
      return payload.result
    }

    /**
     * Build the UI strings for one notification request. Custom callers send
     * their own title/text; fixed built-ins are localized at the display point.
     */
    function notificationCopy(message, t) {
      if (message.kind === 'custom') {
        if (typeof message.title !== 'string' || message.title === '') return null
        return { title: message.title, body: typeof message.body === 'string' ? message.body : '' }
      }
      if (message.kind === 'replyComplete') {
        const title = typeof message.sessionTitle === 'string' && message.sessionTitle !== ''
          ? t('notify.replyComplete.body', { title: message.sessionTitle })
          : t('notify.replyComplete.bodyNoTitle')
        return { title: t('notify.replyComplete.title'), body: title }
      }
      if (message.kind === 'awaitingAttention') {
        const key = message.reason === 'approval' ? 'approval' : 'question'
        const body = typeof message.sessionTitle === 'string' && message.sessionTitle !== ''
          ? t(`notify.awaiting.${key}.body`, { title: message.sessionTitle })
          : t(`notify.awaiting.${key}.bodyNoTitle`)
        return { title: t(`notify.awaiting.${key}.title`), body }
      }
      return null
    }

    /** The settings page: two fixed built-in modules + read-only caller list. */
    function SystemNotificationSettings({ t, api }) {
      const [state, setState] = useState(null)
      const [error, setError] = useState(null)
      const [pendingId, setPendingId] = useState(null)

      useEffect(() => {
        let active = true
        const refresh = async () => {
          try {
            const next = await api.getState()
            if (active) {
              setState(next)
              setError(null)
            }
          } catch (caught) {
            if (active) setError(caught instanceof Error ? caught.message : String(caught))
          }
        }
        void refresh()
        const timer = setInterval(() => {
          if (typeof document === 'undefined' || document.visibilityState === 'hidden') return
          void refresh()
        }, 2500)
        return () => {
          active = false
          clearInterval(timer)
        }
      }, [api])

      const toggle = async (id, enabled) => {
        setPendingId(id)
        try {
          const next = await api.setModule(id, enabled)
          setState(next)
          setError(null)
        } catch (caught) {
          setError(caught instanceof Error ? caught.message : String(caught))
        } finally {
          setPendingId(null)
        }
      }

      const modules = state?.modules ?? null
      const callers = Array.isArray(state?.callers) ? state.callers : []

      return h('div', { className: 'dsn-section' },
        h('header', { className: 'dsn-header' },
          h('h2', { className: 'dsn-title' }, t('title')),
          h('p', { className: 'dsn-intro' }, t('intro')),
        ),

        h('section', { className: 'dsn-group' },
          h('div', { className: 'dsn-group-head' },
            h('h3', { className: 'dsn-group-title' }, t('modulesTitle')),
            h('p', { className: 'dsn-group-note' }, t('modulesNote')),
          ),
          h('div', { className: 'dsn-card' },
            state === null && error === null
              ? h('p', { className: 'dsn-message' }, t('loading'))
              : MODULE_ROWS.map((row) => {
                const enabled = modules?.[row.id] === true
                return h('div', { className: 'dsn-module', key: row.id },
                  h('div', { className: 'dsn-module-copy' },
                    h('div', { className: 'dsn-module-label' }, t(row.labelKey)),
                    h('div', { className: 'dsn-module-description' }, t(row.descriptionKey)),
                  ),
                  h('button', {
                    type: 'button',
                    role: 'switch',
                    className: 'dsn-switch',
                    'aria-checked': enabled ? 'true' : 'false',
                    'aria-label': t(row.labelKey),
                    disabled: state === null || pendingId === row.id,
                    onClick: () => { void toggle(row.id, !enabled) },
                  }, h('span', { className: 'dsn-switch-thumb', 'aria-hidden': true })),
                )
              }),
          ),
          error !== null
            ? h('p', { className: 'dsn-error', role: 'alert' }, `${state === null ? t('loadFailed') : t('toggleFailed')}: ${error}`)
            : null,
        ),

        h('section', { className: 'dsn-group' },
          h('div', { className: 'dsn-group-head' },
            h('h3', { className: 'dsn-group-title' }, t('callersTitle')),
            h('p', { className: 'dsn-group-note' }, t('callersNote')),
          ),
          h('div', { className: 'dsn-card' },
            state === null
              ? null
              : callers.length === 0
                ? h('p', { className: 'dsn-empty' }, t('callersEmpty'))
                : h('ul', { className: 'dsn-callers' },
                  callers.map((caller) => h('li', { className: 'dsn-caller', key: caller.id },
                    h('div', { className: 'dsn-caller-head' },
                      h('span', { className: 'dsn-caller-name' }, caller.displayName),
                      h('span', { className: 'dsn-caller-version' }, `v${caller.version}`),
                    ),
                    h('code', { className: 'dsn-caller-id' }, caller.id),
                    h('p', { className: 'dsn-caller-description' }, caller.description),
                  )),
                ),
          ),
        ),
      )
    }

    /** Bell glyph for the settings navigation entry. */
    function SystemNotificationIcon({ size = 16, active = false }) {
      return h('svg', {
        width: size,
        height: size,
        viewBox: '0 0 24 24',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.8,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': true,
        style: { display: 'block', opacity: active ? 1 : 0.72 },
      },
        h('path', { d: 'M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9' }),
        h('path', { d: 'M10 21a2 2 0 0 0 4 0' }),
      )
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        const t = ctx.locale.bind(NS)
        ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'system-notification: locale')

        const style = document.createElement('style')
        style.textContent = STYLE_TEXT
        document.head.append(style)
        ctx.effect(() => () => style.remove(), 'system-notification: styles')

        const api = {
          getState: () => request('/state'),
          setModule: (id, enabled) => request('/module', { method: 'POST', body: JSON.stringify({ id, enabled }) }),
        }

        // Notification delivery: only the DSH desktop page is a supported target.
        // The Host publishes simple requests; this page creates the system
        // notification and asks its window to focus on click.
        ctx.effect(() => {
          if (typeof location === 'undefined' || location.protocol !== 'dsh-app:' || location.hostname !== 'app') return undefined
          if (typeof Notification === 'undefined' || typeof EventSource === 'undefined') return undefined

          const live = new Set()
          const source = new EventSource(API_BASE + '/events')
          source.onmessage = (event) => {
            let message
            try {
              message = JSON.parse(event.data)
            } catch {
              return
            }
            if (message?.type !== 'show') return
            const copy = notificationCopy(message, t)
            if (copy === null) return
            let notification
            try {
              notification = new Notification(copy.title, copy.body === '' ? undefined : { body: copy.body })
            } catch (error) {
              console.warn('system-notification: cannot create notification', error)
              return
            }
            live.add(notification)
            const forget = () => { live.delete(notification) }
            notification.onclose = forget
            notification.onerror = forget
            notification.onclick = () => {
              try {
                window.focus()
              } catch {
                // Focusing is best-effort; the OS still owns activation.
              }
              forget()
            }
          }
          return () => {
            source.close()
            live.clear()
          }
        }, 'system-notification: notification stream')

        ctx.slots.inject('settings.section', () => ctx.slots.register({
          name: 'settings.section',
          id: 'dsh-system-notification',
          order: 23,
          label: () => t('nav'),
          locale: NS,
          inject: () => ({ t, api }),
        }, SystemNotificationSettings))

        ctx.slots.inject('settings.section.icon', () => ctx.slots.register({
          name: 'settings.section.icon',
          id: 'dsh-system-notification',
        }, SystemNotificationIcon))
      },
    }
  },
})
