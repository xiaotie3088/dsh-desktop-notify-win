window.__ModuleLoader__.load({
  id: 'dsh-desktop-notify-win',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const ENDPOINT = '/dsh-desktop-notify/api/config'
    const SOUND_URL = '/dsh-desktop-notify/api/sound'
    const CONFIRM_PENDING = '/dsh-desktop-notify/api/confirm/pending'
    const CONFIRM_ACK = '/dsh-desktop-notify/api/confirm/ack'

    // The popup can only play canonical WAV, so decode whatever the user picked
    // in the browser, mix it to mono 44.1 kHz, and upload that. This also makes
    // mp3/m4a/ogg usable without shipping a converter.
    async function fileToWav(file) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext
      const OfflineCtx = window.OfflineAudioContext || window.webkitOfflineAudioContext
      if (!AudioCtx || !OfflineCtx) throw new Error('当前浏览器不支持音频转换')
      const raw = await file.arrayBuffer()
      const decoder = new AudioCtx()
      let decoded
      try {
        decoded = await decoder.decodeAudioData(raw.slice(0))
      } catch {
        throw new Error('无法解码这个文件，换 mp3 / wav / m4a 试试')
      } finally {
        if (decoder.close) decoder.close()
      }
      if (decoded.duration > 600) throw new Error('音频太长，请先剪到 10 分钟以内')
      const rate = 44100
      const frames = Math.max(1, Math.ceil(decoded.duration * rate))
      const offline = new OfflineCtx(1, frames, rate)
      const source = offline.createBufferSource()
      source.buffer = decoded
      source.connect(offline.destination)
      source.start(0)
      const rendered = await offline.startRendering()
      return encodeWav(rendered.getChannelData(0), rate)
    }

    function encodeWav(samples, rate) {
      const buffer = new ArrayBuffer(44 + samples.length * 2)
      const view = new DataView(buffer)
      const text = (offset, value) => {
        for (let index = 0; index < value.length; index += 1) view.setUint8(offset + index, value.charCodeAt(index))
      }
      text(0, 'RIFF')
      view.setUint32(4, 36 + samples.length * 2, true)
      text(8, 'WAVE')
      text(12, 'fmt ')
      view.setUint32(16, 16, true)
      view.setUint16(20, 1, true)
      view.setUint16(22, 1, true)
      view.setUint32(24, rate, true)
      view.setUint32(28, rate * 2, true)
      view.setUint16(32, 2, true)
      view.setUint16(34, 16, true)
      text(36, 'data')
      view.setUint32(40, samples.length * 2, true)
      let offset = 44
      for (let index = 0; index < samples.length; index += 1) {
        const value = Math.max(-1, Math.min(1, samples[index]))
        view.setInt16(offset, value < 0 ? value * 0x8000 : value * 0x7fff, true)
        offset += 2
      }
      return buffer
    }

    function toBase64(buffer) {
      const bytes = new Uint8Array(buffer)
      let binary = ''
      const chunk = 0x8000
      for (let index = 0; index < bytes.length; index += chunk) {
        binary += String.fromCharCode.apply(null, bytes.subarray(index, index + chunk))
      }
      return btoa(binary)
    }


    const page = { padding: '24px', maxWidth: '680px', display: 'grid', gap: '18px' }
    const row = { display: 'grid', gridTemplateColumns: '210px 1fr', alignItems: 'center', gap: '16px' }
    const labelStyle = { color: 'var(--dsw-alias-label-primary)', fontSize: '13px' }
    const hintStyle = { color: 'var(--dsw-alias-label-secondary)', fontSize: '12px', marginTop: '3px', lineHeight: 1.5 }
    const sectionStyle = {
      border: '1px solid var(--dsw-alias-border-l1)',
      borderRadius: '12px',
      padding: '16px',
      display: 'grid',
      gap: '14px',
      background: 'var(--dsw-alias-bg-layer-1, transparent)',
    }
    const inputStyle = {
      background: 'var(--dsw-alias-bg-layer-2)',
      color: 'var(--dsw-alias-label-primary)',
      border: '1px solid var(--dsw-alias-border-l1)',
      borderRadius: '8px',
      padding: '6px 8px',
      fontSize: '13px',
      width: '100%',
      boxSizing: 'border-box',
    }
    const primaryButton = {
      background: '#1f6beb',
      color: '#ffffff',
      border: '1px solid #1f6beb',
      borderRadius: '8px',
      padding: '8px 18px',
      fontSize: '13px',
      fontWeight: 600,
      cursor: 'pointer',
    }
    const secondaryButton = {
      background: 'transparent',
      color: 'var(--dsw-alias-label-primary)',
      border: '1px solid var(--dsw-alias-border-l1)',
      borderRadius: '8px',
      padding: '8px 16px',
      fontSize: '13px',
      cursor: 'pointer',
    }

    const PRESETS = [
      {
        id: 'classic',
        name: '经典深色',
        desc: '默认外观，蓝条深底',
        values: {
          style: 'solid',
          radius: 12,
          accent: '#1f6beb',
          background: '#202020',
          text: '#ffffff',
          opacity: 0.97,
          width: 400,
          corner: 'br',
          marginX: 16,
          marginY: 16,
        },
      },
      {
        id: 'glass',
        name: '透明玻璃',
        desc: '背后画面虚化透过，圆角柔和',
        values: {
          style: 'glass',
          radius: 16,
          accent: '#4c8dff',
          background: '#171a21',
          text: '#ffffff',
          opacity: 0.72,
          width: 400,
          corner: 'br',
          marginX: 16,
          marginY: 16,
        },
      },
      {
        id: 'light',
        name: '系统浅色',
        desc: '浅底深字，白天更清爽',
        values: {
          style: 'solid',
          radius: 12,
          accent: '#1f6beb',
          background: '#f2f2f2',
          text: '#1f1f1f',
          opacity: 0.98,
          width: 400,
          corner: 'br',
          marginX: 16,
          marginY: 16,
        },
      },
      {
        id: 'mono',
        name: '极简灰',
        desc: '低调，不抢注意力',
        values: {
          style: 'solid',
          radius: 10,
          accent: '#8a8a8a',
          background: '#2b2b2b',
          text: '#f2f2f2',
          opacity: 0.95,
          width: 380,
          corner: 'br',
          marginX: 16,
          marginY: 16,
        },
      },
      {
        id: 'contrast',
        name: '高对比',
        desc: '黑底黄条，强提醒',
        values: {
          style: 'solid',
          radius: 4,
          accent: '#ffd400',
          background: '#000000',
          text: '#ffffff',
          opacity: 1,
          width: 420,
          corner: 'br',
          marginX: 12,
          marginY: 12,
        },
      },
    ]

    function luminance(hex) {
      const match = /^#?([0-9a-f]{6})$/i.exec(String(hex || ''))
      if (!match) return 0
      const value = parseInt(match[1], 16)
      const r = (value >> 16) & 255
      const g = (value >> 8) & 255
      const b = value & 255
      return (r * 299 + g * 587 + b * 114) / 1000
    }

    function rgba(hex, alpha) {
      const match = /^#?([0-9a-f]{6})$/i.exec(String(hex || ''))
      if (!match) return 'rgba(32,32,32,' + alpha + ')'
      const value = parseInt(match[1], 16)
      return 'rgba(' + ((value >> 16) & 255) + ',' + ((value >> 8) & 255) + ',' + (value & 255) + ',' + alpha + ')'
    }

    function clamp(value, min, max) {
      const number = Number(value)
      if (!Number.isFinite(number)) return min
      return Math.min(max, Math.max(min, number))
    }

    function Section(props) {
      return h(
        'section',
        { style: sectionStyle },
        h(
          'div',
          null,
          h('div', { style: { color: 'var(--dsw-alias-label-primary)', fontSize: '14px', fontWeight: 600 } }, props.title),
          props.hint ? h('div', { style: hintStyle }, props.hint) : null,
        ),
        props.children,
      )
    }

    function Field(props) {
      return h(
        'div',
        { style: row },
        h(
          'div',
          null,
          h('div', { style: labelStyle }, props.title),
          props.desc ? h('div', { style: hintStyle }, props.desc) : null,
        ),
        h('div', null, props.children),
      )
    }

    function ColorField(props) {
      return h(
        'div',
        { style: { display: 'flex', gap: '8px', alignItems: 'center' } },
        h('input', {
          type: 'color',
          value: props.value,
          'aria-label': props.title,
          onChange: (event) => props.onChange(event.target.value),
          style: {
            width: '44px',
            height: '30px',
            padding: '0',
            border: '1px solid var(--dsw-alias-border-l1)',
            borderRadius: '6px',
            background: 'transparent',
            cursor: 'pointer',
          },
        }),
        h('input', {
          type: 'text',
          value: props.value,
          'aria-label': props.title,
          onChange: (event) => props.onChange(event.target.value),
          style: Object.assign({}, inputStyle, { width: '130px' }),
        }),
      )
    }

    function Segmented(props) {
      return h(
        'div',
        {
          style: {
            display: 'inline-flex',
            gap: '3px',
            padding: '3px',
            borderRadius: '9px',
            border: '1px solid var(--dsw-alias-border-l1)',
            background: 'var(--dsw-alias-bg-layer-2)',
          },
        },
        props.options.map((option) => {
          const active = props.value === option.value
          return h(
            'button',
            {
              key: option.value,
              type: 'button',
              'aria-pressed': active,
              onClick: () => props.onChange(option.value),
              style: {
                border: 'none',
                borderRadius: '7px',
                padding: '6px 14px',
                fontSize: '12.5px',
                fontWeight: active ? 600 : 500,
                cursor: 'pointer',
                color: active ? '#ffffff' : 'var(--dsw-alias-label-primary)',
                background: active ? '#1f6beb' : 'transparent',
              },
            },
            option.label,
          )
        }),
      )
    }

    function PresetCard(props) {
      const preset = props.preset
      const active = props.active
      const glass = preset.values.style === 'glass'
      return h(
        'button',
        {
          type: 'button',
          onClick: () => props.onPick(preset),
          'aria-pressed': active,
          style: {
            textAlign: 'left',
            padding: '10px 12px',
            borderRadius: '10px',
            border: active ? '2px solid var(--dsw-alias-brand-primary)' : '1px solid var(--dsw-alias-border-l1)',
            background: 'var(--dsw-alias-bg-layer-2)',
            cursor: 'pointer',
            display: 'grid',
            gap: '6px',
            font: 'inherit',
          },
        },
        h(
          'div',
          { style: { display: 'flex', alignItems: 'center', gap: '8px' } },
          h('span', {
            style: {
              width: '18px',
              height: '18px',
              borderRadius: '5px',
              border: '1px solid ' + preset.values.accent,
              background: glass
                ? 'linear-gradient(135deg, ' + rgba(preset.values.accent, 0.75) + ', ' + rgba(preset.values.background, 0.65) + '), linear-gradient(90deg, ' + preset.values.accent + ' 0 3px, transparent 3px)'
                : 'linear-gradient(90deg, ' + preset.values.accent + ' 0 4px, ' + preset.values.background + ' 4px 100%)',
              display: 'inline-block',
              flex: '0 0 auto',
            },
          }),
          h(
            'span',
            { style: { color: 'var(--dsw-alias-label-primary)', fontSize: '13px', fontWeight: active ? 600 : 500 } },
            preset.name,
          ),
        ),
        h('div', { style: { color: 'var(--dsw-alias-label-secondary)', fontSize: '11.5px', lineHeight: 1.45 } }, preset.desc),
      )
    }

    function VariantPill(props) {
      return h(
        'button',
        {
          type: 'button',
          'aria-pressed': props.active,
          onClick: props.onClick,
          style: {
            border: props.active ? '1px solid #1f6beb' : '1px solid var(--dsw-alias-border-l1)',
            color: props.active ? '#ffffff' : 'var(--dsw-alias-label-primary)',
            background: props.active ? '#1f6beb' : 'transparent',
            borderRadius: '999px',
            padding: '5px 12px',
            fontSize: '12px',
            cursor: 'pointer',
          },
        },
        props.label,
      )
    }

    function ToastPreview(props) {
      const settings = props.settings
      const boxRef = React.useRef(null)
      const cardRef = React.useRef(null)
      const [boxWidth, setBoxWidth] = React.useState(620)
      const [variant, setVariant] = React.useState('idle')
      const [replay, setReplay] = React.useState(0)

      React.useEffect(() => {
        const element = boxRef.current
        if (!element) return undefined
        const update = () => setBoxWidth(element.clientWidth || 620)
        update()
        let observer
        if (typeof ResizeObserver !== 'undefined') {
          observer = new ResizeObserver(update)
          observer.observe(element)
        }
        window.addEventListener('resize', update)
        return () => {
          if (observer) observer.disconnect()
          window.removeEventListener('resize', update)
        }
      }, [])

      const cardWidth = Math.max(240, Math.min(720, Number(settings.width) || 400))
      const scale = Math.max(0.2, Math.min(1, (boxWidth - 36) / cardWidth))
      const corner = settings.corner || 'br'
      const vertical = corner.charAt(0) === 'b' ? 'bottom' : 'top'
      const horizontal = corner.charAt(1) === 'r' ? 'right' : 'left'
      const glass = settings.style === 'glass'
      const radius = Math.round(clamp(settings.radius, 0, 24))
      const opacity = Math.max(0.5, Math.min(1, Number(settings.opacity) || 1))
      const animationMs = Math.round(clamp(settings.animationMs, 0, 600))
      const approvalButton = settings.approvalButton !== false
      const sub = luminance(settings.background) > 140 ? '#3c3c3c' : glass ? '#e2e2e2' : '#cdcdcd'
      const position = {}
      position[horizontal] = Math.max(0, Number(settings.marginX) || 0) + 'px'
      position[vertical] = Math.max(0, Number(settings.marginY) || 0) + 'px'

      React.useEffect(() => {
        const node = cardRef.current
        if (!node || animationMs <= 0 || typeof node.animate !== 'function') return undefined
        const direction = horizontal === 'right' ? 1 : -1
        const from = 'translateX(' + direction * 64 * scale + 'px) scale(' + scale + ')'
        const to = 'translateX(0px) scale(' + scale + ')'
        const animation = node.animate(
          [
            { transform: from, opacity: 0.05 },
            { transform: to, opacity: 1 },
          ],
          { duration: animationMs, easing: 'cubic-bezier(0.33, 1, 0.68, 1)', fill: 'both' },
        )
        return () => animation.cancel()
      }, [replay, animationMs, scale, horizontal, variant])

      const approval = variant === 'approval'
      const showButton = approval && approvalButton
      const title = approval ? 'DSH · 需要你确认' : 'DSH · 本轮完成'
      const body = approval ? '会话：整理本周计划\n「pwsh」在等授权。' : '会话：整理本周计划\n会话已空闲，切回去看看。'
      const buttonColor = luminance(settings.accent) > 165 ? '#141414' : '#ffffff'

      return h(
        'div',
        null,
        h(
          'div',
          { style: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap', marginBottom: '10px' } },
          h(VariantPill, { label: '本轮完成', active: !approval, onClick: () => setVariant('idle') }),
          h(VariantPill, { label: '授权确认', active: approval, onClick: () => setVariant('approval') }),
          h('span', { style: { color: 'var(--dsw-alias-label-secondary)', fontSize: '11.5px' } }, '只改变预览内容，不影响真实通知'),
        ),
        h(
          'div',
          { ref: boxRef, style: { position: 'relative', height: '240px', borderRadius: '12px', border: '1px solid var(--dsw-alias-border-l1)', overflow: 'hidden', background: '#12141a' } },
          h('div', { style: { position: 'absolute', inset: 0, background: 'linear-gradient(135deg, #22314c 0%, #4b2f4e 48%, #102b2d 100%)' } }),
          h('div', { style: { position: 'absolute', width: '190px', height: '190px', borderRadius: '50%', left: '4%', top: '-32%', background: '#4c8dff', opacity: 0.5, filter: 'blur(44px)' } }),
          h('div', { style: { position: 'absolute', width: '210px', height: '210px', borderRadius: '50%', right: '-2%', bottom: '-40%', background: '#c65cff', opacity: 0.38, filter: 'blur(50px)' } }),
          h('div', { style: { position: 'absolute', width: '160px', height: '160px', borderRadius: '50%', left: '48%', bottom: '-28%', background: '#2ad4a5', opacity: 0.3, filter: 'blur(46px)' } }),
          h(
            'div',
            { style: { position: 'absolute', top: '10px', left: '14px', color: 'rgba(255,255,255,0.62)', fontSize: '11.5px' } },
            '鼠标所在显示器（示意）',
          ),
          h(
            'div',
            {
              ref: cardRef,
              style: Object.assign(
                {
                  position: 'absolute',
                  width: cardWidth + 'px',
                  height: '112px',
                  background: rgba(settings.background, opacity),
                  borderRadius: radius + 'px',
                  border: '1px solid ' + (glass ? 'rgba(255,255,255,0.18)' : 'rgba(255,255,255,0.08)'),
                  boxShadow: glass ? '0 18px 48px rgba(0,0,0,0.38)' : '0 10px 30px rgba(0,0,0,0.32)',
                  WebkitBackdropFilter: glass ? 'blur(8px)' : 'none',
                  backdropFilter: glass ? 'blur(8px)' : 'none',
                  transform: 'scale(' + scale + ')',
                  transformOrigin: vertical + ' ' + horizontal,
                  overflow: 'hidden',
                  pointerEvents: 'none',
                  fontFamily: '"Microsoft YaHei UI", "Segoe UI", "Microsoft YaHei", system-ui, sans-serif',
                },
                position,
              ),
            },
            h('div', { style: { position: 'absolute', left: 0, top: 0, bottom: 0, width: '4px', background: settings.accent } }),
            glass
              ? h('div', { style: { position: 'absolute', inset: 0, background: 'linear-gradient(180deg, rgba(255,255,255,0.10) 0%, rgba(255,255,255,0.02) 38%, rgba(255,255,255,0) 100%)' } })
              : null,
            h(
              'div',
              { style: { position: 'absolute', left: '20px', right: showButton ? '116px' : '20px', top: '14px' } },
              h(
                'div',
                {
                  style: {
                    color: settings.text,
                    fontSize: '15px',
                    fontWeight: 600,
                    lineHeight: '20px',
                    whiteSpace: 'nowrap',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    textShadow: glass ? '0 1px 2px rgba(0,0,0,0.45)' : 'none',
                  },
                },
                title,
              ),
              h(
                'div',
                {
                  style: {
                    color: sub,
                    fontSize: '13px',
                    lineHeight: '18px',
                    marginTop: '4px',
                    whiteSpace: 'pre-line',
                    overflow: 'hidden',
                    display: '-webkit-box',
                    WebkitLineClamp: 2,
                    WebkitBoxOrient: 'vertical',
                    textShadow: glass ? '0 1px 2px rgba(0,0,0,0.45)' : 'none',
                  },
                },
                body,
              ),
            ),
            showButton
              ? h(
                  'div',
                  {
                    style: {
                      position: 'absolute',
                      right: '16px',
                      bottom: '14px',
                      width: '88px',
                      height: '30px',
                      borderRadius: '15px',
                      background: settings.accent,
                      border: '1px solid rgba(255,255,255,0.22)',
                      color: buttonColor,
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      fontSize: '12.5px',
                      fontWeight: 600,
                    },
                  },
                  '允许一次',
                )
              : null,
          ),
        ),
        h(
          'div',
          { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '12px', marginTop: '10px', flexWrap: 'wrap' } },
          h(
            'div',
            { style: hintStyle },
            Math.round(settings.durationMs / 1000) + ' 秒后自动消失 · ' + cardWidth + ' × 112 像素 · 圆角 ' + radius + 'px · ' + (glass ? '透明玻璃' : '纯色') + ' · 滑入 ' + (animationMs ? (animationMs / 1000).toFixed(2) + ' 秒' : '关闭'),
          ),
          h(
            'button',
            {
              type: 'button',
              onClick: () => setReplay((value) => value + 1),
              disabled: animationMs <= 0,
              style: Object.assign({}, secondaryButton, { padding: '5px 12px', fontSize: '12px', opacity: animationMs <= 0 ? 0.45 : 1 }),
            },
            '重播滑入',
          ),
        ),
      )
    }

    // The native card cannot settle an approval itself. It POSTs a one-shot
    // command to the Host, and this open Web GUI answers its own pending
    // approval (the same object the approval panel uses), then acknowledges.
    function installApprovalBridge(ctx) {
      const ui = ctx.get('uiSession')
      const status = ui && ui.sessionStatus
      if (!status || typeof status.getSnapshot !== 'function' || typeof status.subscribe !== 'function') return () => {}

      let stopped = false
      let running = null
      let timer = null
      const claimed = new Set()

      const pendingList = () => {
        const list = []
        const snapshot = status.getSnapshot()
        if (!snapshot || typeof snapshot.forEach !== 'function') return list
        snapshot.forEach((entry) => {
          const pending = entry && entry.pendingInteraction
          if (pending && pending.kind === 'approval' && pending.answerable) list.push(pending)
        })
        return list
      }

      const match = (command) =>
        pendingList().find((pending) => {
          if (command.sessionId && pending.sessionId !== command.sessionId) return false
          if (command.toolName && pending.toolName !== command.toolName) return false
          if (command.callId && pending.callId && pending.callId !== command.callId) return false
          return true
        })

      const acknowledge = async (id, answer, message) => {
        for (let attempt = 0; attempt < 2; attempt += 1) {
          try {
            await fetch(CONFIRM_ACK, {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ id, answer, message }),
              cache: 'no-store',
            })
            return
          } catch {
            // retry once; the card falls back to focusing the app on failure
          }
        }
      }

      const run = async () => {
        while (!stopped && pendingList().length > 0) {
          try {
            const response = await fetch(CONFIRM_PENDING, { cache: 'no-store' })
            if (response.ok) {
              const data = await response.json()
              const commands = Array.isArray(data.commands) ? data.commands : []
              for (const command of commands) {
                if (stopped || !command || typeof command.id !== 'string' || claimed.has(command.id)) continue
                const pending = match(command)
                if (!pending) {
                  if (pendingList().length === 0 || Date.now() - Number(command.at || 0) > 1200) {
                    claimed.add(command.id)
                    await acknowledge(command.id, 'failed', 'not-pending')
                  }
                  continue
                }
                claimed.add(command.id)
                try {
                  await pending.answer('allowed-once')
                  await acknowledge(command.id, 'allowed-once')
                } catch (error) {
                  await acknowledge(command.id, 'failed', String(error))
                }
              }
            }
          } catch {
            // Host route not up yet or page paused; try again next tick.
          }
          if (stopped || pendingList().length === 0) break
          await new Promise((resolve) => {
            timer = setTimeout(resolve, 500)
          })
          timer = null
        }
        running = null
      }

      const kick = () => {
        if (stopped || running) return
        if (pendingList().length === 0) return
        running = run().catch(() => {
          running = null
        })
      }

      let unsubscribe = () => {}
      try {
        unsubscribe = status.subscribe(kick)
        kick()
      } catch {
        // An older uiSession shape: keep the settings page, drop the bridge.
      }
      return () => {
        stopped = true
        try {
          unsubscribe()
        } catch {
          // already torn down
        }
        if (timer) clearTimeout(timer)
      }
    }

    function SettingsPage() {
      const [settings, setSettings] = React.useState(null)
      const [saved, setSaved] = React.useState(null)
      const [status, setStatus] = React.useState('')
      const [busy, setBusy] = React.useState(false)
      const [soundMeta, setSoundMeta] = React.useState({ exists: false, durationMs: 0 })
      const audioRef = React.useRef(null)

      React.useEffect(() => {
        let alive = true
        fetch(ENDPOINT, { cache: 'no-store' })
          .then((response) => response.json())
          .then((data) => {
            if (alive) {
              setSettings(data)
              setSaved(data)
            }
          })
          .catch(() => {
            if (alive) setStatus('读取设置失败，请刷新页面重试')
          })
        return () => {
          alive = false
        }
      }, [])

      React.useEffect(() => {
        let alive = true
        fetch(SOUND_URL + '?meta=1', { cache: 'no-store' })
          .then((response) => response.json())
          .then((data) => {
            if (alive) {
              setSoundMeta({ exists: Boolean(data.exists), durationMs: Number(data.durationMs) || 0 })
            }
          })
          .catch(() => {
            // The sound route falls back to the system sound when it is absent.
          })
        return () => {
          alive = false
        }
      }, [])

      React.useEffect(
        () => () => {
          if (audioRef.current) {
            try {
              audioRef.current.close()
            } catch {
              // already closed
            }
          }
        },
        [],
      )

      if (!settings) {
        return h(
          'div',
          { style: { padding: '24px', color: 'var(--dsw-alias-label-secondary)', fontSize: '13px' } },
          status || '加载中…',
        )
      }

      const patch = (next) => setSettings(Object.assign({}, settings, next))
      const dirty = saved ? JSON.stringify(saved) !== JSON.stringify(settings) : false
      const glass = settings.style === 'glass'
      const radiusValue = Math.round(clamp(settings.radius, 0, 24))
      const animationValue = Math.round(clamp(settings.animationMs, 0, 600))
      const approvalButton = settings.approvalButton !== false

      const post = async (payload) => {
        setBusy(true)
        try {
          const response = await fetch(ENDPOINT, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(payload),
          })
          if (!response.ok) throw new Error('HTTP ' + response.status)
          const data = await response.json()
          if (payload.action === 'test') {
            setStatus('已按页面上的当前值弹出测试通知。')
          } else {
            setSettings(data)
            setSaved(data)
            setStatus('已保存，新的通知样式立即生效，不用重启 DSH。')
          }
        } catch (error) {
          setStatus('操作失败：' + String(error))
        } finally {
          setBusy(false)
        }
      }

      const save = () => post({ action: 'save', settings })
      const test = () => post({ action: 'test', settings })

      const soundPreset = settings.soundPreset === 'custom' ? 'custom' : 'system'
      const soundSeconds = soundMeta.durationMs / 1000
      const soundStartValue = Math.min(Math.max(0, Number(settings.soundStart) || 0), Math.max(0, soundSeconds - 0.2))
      const soundLengthMax = Math.max(0.2, Math.min(30, soundSeconds - soundStartValue))
      const soundLengthValue = Math.min(Math.max(0.2, Number(settings.soundLength) || 1.6), soundLengthMax)

      const previewSound = async () => {
        try {
          if (!soundMeta.exists) throw new Error('还没有上传音频')
          setStatus('试听中…')
          const response = await fetch(SOUND_URL + '?t=' + Date.now(), { cache: 'no-store' })
          if (!response.ok) throw new Error('读取音频失败')
          const data = await response.arrayBuffer()
          const AudioCtx = window.AudioContext || window.webkitAudioContext
          if (!AudioCtx) throw new Error('当前浏览器不支持试听')
          if (!audioRef.current) audioRef.current = new AudioCtx()
          const audio = audioRef.current
          if (audio.state === 'suspended') await audio.resume()
          const decoded = await audio.decodeAudioData(data)
          const start = Math.min(soundStartValue, Math.max(0, decoded.duration - 0.1))
          const length = Math.max(0.1, Math.min(soundLengthValue, decoded.duration - start))
          const source = audio.createBufferSource()
          source.buffer = decoded
          source.connect(audio.destination)
          source.start(0, start, length)
          setStatus('试听 ' + length.toFixed(1) + ' 秒（从 ' + start.toFixed(1) + ' 秒开始）')
        } catch (error) {
          setStatus('试听失败：' + String(error))
        }
      }

      const uploadSound = async (event) => {
        const file = event.target.files && event.target.files[0]
        event.target.value = ''
        if (!file) return
        setBusy(true)
        setStatus('正在转换音频…')
        try {
          if (file.size > 40 * 1024 * 1024) throw new Error('文件太大（上限 40 MB）')
          const wav = await fileToWav(file)
          const response = await fetch(SOUND_URL, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ data: toBase64(wav) }),
          })
          const result = await response.json().catch(() => ({}))
          if (!response.ok || !result.ok) throw new Error(result.error || 'HTTP ' + response.status)
          const seconds = (Number(result.durationMs) || 0) / 1000
          setSoundMeta({ exists: true, durationMs: Number(result.durationMs) || 0 })
          patch({
            soundPreset: 'custom',
            soundStart: 0,
            soundLength: Math.round(Math.min(1.6, Math.max(0.2, seconds - 0.2)) * 10) / 10,
          })
          setStatus('已上传 ' + seconds.toFixed(1) + ' 秒音频，用下面的滑块截取要播的片段，再点保存。')
        } catch (error) {
          setStatus('上传失败：' + String(error))
        } finally {
          setBusy(false)
        }
      }

      const customSoundBlock = h(
        'div',
        { style: { display: 'grid', gap: '10px', borderTop: '1px dashed var(--dsw-alias-border-l1)', paddingTop: '12px' } },
        h(
          'div',
          { style: { display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' } },
          h(
            'label',
            { style: Object.assign({}, secondaryButton, { display: 'inline-flex', alignItems: 'center', cursor: 'pointer' }) },
            h('input', { type: 'file', accept: 'audio/*', onChange: uploadSound, style: { display: 'none' } }),
            soundMeta.exists ? '更换音频' : '选择音频文件',
          ),
          soundMeta.exists
            ? h('button', { type: 'button', style: secondaryButton, disabled: busy, onClick: previewSound }, '试听片段')
            : null,
          h('span', { style: hintStyle }, soundMeta.exists ? '原音频 ' + soundSeconds.toFixed(1) + ' 秒' : '支持 mp3 / wav / m4a / ogg，转换只在本机进行'),
        ),
        !soundMeta.exists
          ? h('div', { style: hintStyle }, '还没上传音频，现在会先播系统提示音。')
          : h(
              'div',
              { style: { display: 'grid', gap: '8px' } },
              h(
                'div',
                { style: { display: 'flex', gap: '10px', alignItems: 'center' } },
                h('span', { style: Object.assign({}, hintStyle, { marginTop: 0, width: '34px' }) }, '起始'),
                h('input', {
                  type: 'range',
                  min: 0,
                  max: Math.max(0.3, soundSeconds - 0.2),
                  step: 0.1,
                  value: soundStartValue,
                  onChange: (event) => {
                    const nextStart = Number(event.target.value)
                    const nextLength = Math.min(
                      Math.max(0.2, Number(settings.soundLength) || 1.6),
                      Math.max(0.2, soundSeconds - nextStart),
                    )
                    patch({ soundStart: nextStart, soundLength: Math.round(nextLength * 10) / 10 })
                  },
                  style: { width: '200px' },
                }),
                h('span', { style: hintStyle }, soundStartValue.toFixed(1) + ' 秒'),
              ),
              h(
                'div',
                { style: { display: 'flex', gap: '10px', alignItems: 'center' } },
                h('span', { style: Object.assign({}, hintStyle, { marginTop: 0, width: '34px' }) }, '长度'),
                h('input', {
                  type: 'range',
                  min: 0.2,
                  max: soundLengthMax,
                  step: 0.1,
                  value: soundLengthValue,
                  onChange: (event) => patch({ soundLength: Number(event.target.value) }),
                  style: { width: '200px' },
                }),
                h('span', { style: hintStyle }, soundLengthValue.toFixed(1) + ' 秒'),
              ),
              h(
                'div',
                { style: hintStyle },
                '只播放这一段：' + soundStartValue.toFixed(1) + ' 秒 → ' + (soundStartValue + soundLengthValue).toFixed(1) + ' 秒；改完记得保存。',
              ),
            ),
      )

      const isActivePreset = (preset) =>
        Object.keys(preset.values).every((key) => Number(settings[key]) === Number(preset.values[key]) || settings[key] === preset.values[key])

      const pickPreset = (preset) => {
        patch(preset.values)
        setStatus('已套用「' + preset.name + '」，点“保存”后生效。')
      }

      return h(
        'div',
        { style: page },
        h(
          'div',
          { style: { display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: '12px', flexWrap: 'wrap' } },
          h(
            'div',
            null,
            h('div', { style: { color: 'var(--dsw-alias-label-primary)', fontSize: '17px', fontWeight: 600 } }, '桌面通知'),
            h(
              'div',
              { style: Object.assign({}, hintStyle, { marginTop: '6px' }) },
              '会话完成、需要回答或确认时，在鼠标所在显示器的角落滑出一张卡片。选好样式再微调；授权通知可以直接在卡片上点「允许一次」。',
            ),
          ),
          h(
            'div',
            { style: { display: 'flex', gap: '8px', alignItems: 'center', flexShrink: 0 } },
            h('button', { type: 'button', style: primaryButton, disabled: busy, onClick: save }, dirty ? '保存修改' : '保存'),
            h('button', { type: 'button', style: secondaryButton, disabled: busy, onClick: test }, '测试通知'),
          ),
        ),
        h(
          'div',
          { style: { display: 'flex', gap: '10px', alignItems: 'center', flexWrap: 'wrap', minHeight: '18px' } },
          status ? h('span', { role: 'status', style: hintStyle }, status) : null,
          dirty ? h('span', { style: { color: 'var(--dsw-alias-brand-primary)', fontSize: '12px', fontWeight: 600 } }, '● 有未保存的修改') : null,
        ),
        h(
          Section,
          { title: '快速样式', hint: '会同时改质感、圆角、颜色和弹出位置；选中后还能继续微调。' },
          h(
            'div',
            { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))', gap: '10px' } },
            PRESETS.map((preset) =>
              h(PresetCard, {
                key: preset.id,
                preset: preset,
                active: isActivePreset(preset),
                onPick: pickPreset,
              }),
            ),
          ),
        ),
        h(
          Section,
          { title: '实时预览', hint: '跟着下面的设置即时变化；点「重播滑入」感受动画，真实卡片以弹窗为准。' },
          h(ToastPreview, { settings: settings }),
        ),
        h(
          Section,
          { title: '外观' },
          h(Field, { title: '卡片质感', desc: glass ? '取样弹窗背后的画面并虚化，再叠一层半透明底色' : '不透明底色，文字对比最稳' },
            h(Segmented, {
              value: settings.style,
              options: [
                { value: 'solid', label: '纯色' },
                { value: 'glass', label: '透明玻璃' },
              ],
              onChange: (value) => patch({ style: value }),
            })),
          h(Field, { title: '圆角', desc: '0 是直角，24 最圆；玻璃样式建议 14–18' },
            h('div', { style: { display: 'flex', gap: '10px', alignItems: 'center' } },
              h('input', {
                type: 'range',
                min: 0,
                max: 24,
                step: 1,
                value: radiusValue,
                onChange: (event) => patch({ radius: Number(event.target.value) }),
                style: { width: '180px' },
              }),
              h('span', { style: hintStyle }, radiusValue + ' px'))),
          h(Field, { title: '左侧色条', desc: '卡片左边那条竖线的颜色，用来区分提醒类型' },
            h(ColorField, {
              title: '左侧色条',
              value: settings.accent,
              onChange: (value) => patch({ accent: value }),
            })),
          h(Field, { title: '卡片底色', desc: '浅色底会自动换成深色小字' },
            h(ColorField, {
              title: '卡片底色',
              value: settings.background,
              onChange: (value) => patch({ background: value }),
            })),
          h(Field, { title: '文字颜色', desc: '标题和正文的颜色' },
            h(ColorField, {
              title: '文字颜色',
              value: settings.text,
              onChange: (value) => patch({ text: value }),
            })),
          h(Field, { title: '卡片宽度', desc: '240 – 720 像素，越宽字越舒展' },
            h('input', {
              type: 'number',
              min: 240,
              max: 720,
              step: 10,
              value: settings.width,
              onChange: (event) => patch({ width: Number(event.target.value) }),
              style: Object.assign({}, inputStyle, { width: '120px' }),
            })),
          h(Field, { title: '透明度', desc: glass ? '玻璃层的不透明度：0.5 更通透，1 更厚实' : '0.5 半透明，1 不透明；文字始终保持清晰' },
            h('div', { style: { display: 'flex', gap: '10px', alignItems: 'center' } },
              h('input', {
                type: 'range',
                min: 0.5,
                max: 1,
                step: 0.01,
                value: settings.opacity,
                onChange: (event) => patch({ opacity: Number(event.target.value) }),
                style: { width: '180px' },
              }),
              h('span', { style: hintStyle }, Number(settings.opacity).toFixed(2)))),
        ),
        h(
          Section,
          { title: '弹出与停留' },
          h(Field, { title: '滑入动画', desc: '从屏幕边缘滑入并淡入；0 为关闭，建议 200–300 毫秒' },
            h('div', { style: { display: 'flex', gap: '10px', alignItems: 'center' } },
              h('input', {
                type: 'range',
                min: 0,
                max: 600,
                step: 10,
                value: animationValue,
                onChange: (event) => patch({ animationMs: Number(event.target.value) }),
                style: { width: '180px' },
              }),
              h('span', { style: hintStyle }, animationValue ? (animationValue / 1000).toFixed(2) + ' 秒' : '关闭'))),
          h(Field, { title: '授权按钮', desc: '权限确认通知右下角显示「允许一次」，点一下直接批准；点卡片其他地方仍会切回 DSH' },
            h('label', { style: { display: 'flex', gap: '8px', alignItems: 'center', color: 'var(--dsw-alias-label-primary)', fontSize: '13px', cursor: 'pointer' } },
              h('input', {
                type: 'checkbox',
                checked: approvalButton,
                onChange: (event) => patch({ approvalButton: event.target.checked }),
              }),
              approvalButton ? '显示' : '不显示')),
          h(Field, { title: '显示多久', desc: '3 – 120 秒；鼠标移上去会暂停计时' },
            h('input', {
              type: 'number',
              min: 3,
              max: 120,
              step: 1,
              value: Math.round(settings.durationMs / 1000),
              onChange: (event) => patch({ durationMs: Number(event.target.value) * 1000 }),
              style: Object.assign({}, inputStyle, { width: '120px' }),
            })),
          h(Field, { title: '弹出位置', desc: '相对鼠标所在显示器的角' },
            h('select', {
              value: settings.corner,
              onChange: (event) => patch({ corner: event.target.value }),
              style: Object.assign({}, inputStyle, { width: '180px' }),
            },
              h('option', { value: 'br' }, '右下角'),
              h('option', { value: 'bl' }, '左下角'),
              h('option', { value: 'tr' }, '右上角'),
              h('option', { value: 'tl' }, '左上角'),
            )),
          h(Field, { title: '离屏幕边缘', desc: '边距越大，卡片离屏幕角越远' },
            h('div', { style: { display: 'flex', gap: '10px', alignItems: 'center' } },
              h('input', {
                type: 'number',
                min: 0,
                max: 400,
                value: settings.marginX,
                onChange: (event) => patch({ marginX: Number(event.target.value) }),
                style: Object.assign({}, inputStyle, { width: '90px' }),
              }),
              h('span', { style: hintStyle }, '水平'),
              h('input', {
                type: 'number',
                min: 0,
                max: 400,
                value: settings.marginY,
                onChange: (event) => patch({ marginY: Number(event.target.value) }),
                style: Object.assign({}, inputStyle, { width: '90px' }),
              }),
              h('span', { style: hintStyle }, '垂直'))),
        ),
        h(
          Section,
          { title: '提示音', hint: '默认是 Windows 系统提示音；也可以把自己的一段音频截成提示音，文件只存在本机。' },
          h(Field, { title: '提示音开关', desc: '弹出时响一声，开会时可以关掉' },
            h('label', { style: { display: 'flex', gap: '8px', alignItems: 'center', color: 'var(--dsw-alias-label-primary)', fontSize: '13px', cursor: 'pointer' } },
              h('input', {
                type: 'checkbox',
                checked: Boolean(settings.sound),
                onChange: (event) => patch({ sound: event.target.checked }),
              }),
              settings.sound ? '开' : '关')),
          settings.sound
            ? h(Field, { title: '音色', desc: '选「自定义音频」后播放你截取的片段；没上传或播放失败时自动回落到系统音' },
                h('div', { style: { display: 'grid', gap: '10px' } },
                  h(Segmented, {
                    value: soundPreset,
                    options: [
                      { value: 'system', label: '系统提示音' },
                      { value: 'custom', label: '自定义音频' },
                    ],
                    onChange: (value) => patch({ soundPreset: value }),
                  }),
                  soundPreset === 'custom' ? customSoundBlock : null,
                ))
            : null,
        ),
        h(
          'div',
          { style: hintStyle },
          '保存立即生效，不用重启 DSH；测试通知用页面上的当前值，可以先试再保存。授权确认只对仍然待处理的请求有效。',
        ),
      )
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        ctx.slots.inject('settings.section', () =>
          ctx.slots.register(
            { name: 'settings.section', id: 'desktop-notify', order: 30, label: '桌面通知' },
            SettingsPage,
          ),
        )
        try {
          ctx.inject(['uiSession'], (scope) => {
            scope.effect(() => installApprovalBridge(scope), 'desktop-notify: approval bridge')
          })
        } catch {
          // Approvals still show a card without the one-click bridge.
        }
      },
    }
  },
})
